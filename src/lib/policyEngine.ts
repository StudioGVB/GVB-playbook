import { FinanceTransaction, FinanceCategory, FinanceAccount, FinanceGoal } from '@/hooks/useFinanceData';
import { FinanceAssumptions } from '@/hooks/useFinanceAssumptions';
import type { FinanceTrip } from '@/hooks/useFinanceTrips';
import { startOfWeek, endOfWeek, subWeeks, addWeeks, differenceInCalendarDays, format, startOfMonth, endOfMonth, startOfDay, addDays } from 'date-fns';
import type { WeekType } from '@/hooks/useWeekTypes';
import { isExcludedSpendDate, weekOverlapsExclusion, baseAmt, parseUkDate, getEffectiveTxMonthDate } from './financeUtils';
import { calcTakeHome } from './ukTakeHome';
import { deduplicateTransactions } from './deduplication';
import { parseCoverMeta, planOverspendCover } from './overspendCover';
import { isGoalArchived } from './goalArchive';
import { computeMonthlyPotSchedule } from './potPacingEngine';
import {
  computeWeekAllowanceFromDays,
  type WeekAllowanceFromDaysResult,
} from './dailyAllowanceEngine';
import {
  parseLocalDateOnly,
  getActiveTripOnDate,
  getActiveTripAtDateTime,
  isTripActiveOnDate,
  isTripActiveAtDateTime,
  getTripActiveDates,
  isTxExcludedFromTrip,
  isTxInAnyTripSpend,
  computeTripPoolStats,
  computeTripOverspendByTxId,
  tripTxNetBase,
} from './tripEngine';


// ---- Trip helpers ----

/** Returns the trip active at the given date/time (respecting start/end times and excluded home days), or null */
export function getActiveTripOn(date: Date, trips: FinanceTrip[]): FinanceTrip | null {
  return getActiveTripAtDateTime(date, trips);
}

/** Returns true if the given calendar date falls on an active (non-excluded) day of ANY trip */
export function isInAnyTrip(date: Date, trips: FinanceTrip[]): boolean {
  return getActiveTripOnDate(date, trips) !== null;
}

/** Returns the trip that has at least one active (non-excluded) day in the week starting at weekStart, or null */
export function getTripInWeek(weekStart: Date, trips: FinanceTrip[]): FinanceTrip | null {
  const ws = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate());
  for (const t of trips) {
    if (!t.start_date || !t.end_date) continue;
    for (let i = 0; i < 7; i++) {
      if (isTripActiveOnDate(addDays(ws, i), t)) return t;
    }
  }
  return null;
}

/** Total active (non-excluded) weeks across all trip windows from `from` onwards */
export function computeRemainingTripWeeks(from: Date, trips: FinanceTrip[]): number {
  const fromDay = startOfDay(from);
  let totalDays = 0;
  for (const t of trips) {
    const activeDates = getTripActiveDates(t);
    for (const d of activeDates) {
      if (d >= fromDay) totalDays += 1;
    }
  }
  return totalDays / 7;
}

/** Sum of pool reserved (linked goal remaining balance) for all not-yet-finished trips */
export function computeTotalTripPoolReserved(
  trips: FinanceTrip[],
  goals: FinanceGoal[],
  transactions: FinanceTransaction[],
  now: Date,
  convertToBase: (amount: number, currency: string) => number = (a) => a,
): number {
  let total = 0;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  for (const t of trips) {
    const end = parseLocalDateOnly(t.end_date);
    if (!end || end < today) continue; // past trip — no reservation needed
    const goal = t.goal_id ? goals.find(g => g.id === t.goal_id) || null : null;
    const stats = computeTripPoolStats({
      trip: t,
      goal,
      transactions,
      allTrips: trips,
      convertToBase,
      now,
    });
    total += stats.poolRemainingClamped;
  }
  return total;
}

/**
 * Computes net spending for a trip in base currency.
 * Fixed: No longer rejects transactions with Postgres default `is_travel_spend === false`!
 * Uses explicit `raw.exclude_from_trip === true` for opt-out, deduplicates transactions,
 * excludes fixed bills / transfers / work claims, and nets friend paybacks / refunds.
 */
export function computeTripSpent(
  transactions: FinanceTransaction[],
  tripId: string,
  tripStart?: string | Date | null,
  tripEnd?: string | Date | null,
  linkedGoalId?: string | null,
  tripNotes?: string | null,
): number {
  const { cleaned } = deduplicateTransactions(transactions);
  const s = parseLocalDateOnly(tripStart);
  const e = parseLocalDateOnly(tripEnd);
  const syntheticTrip: FinanceTrip | null = s && e
    ? {
        id: tripId,
        user_id: '',
        name: '',
        start_date: format(s, 'yyyy-MM-dd'),
        end_date: format(e, 'yyyy-MM-dd'),
        goal_id: linkedGoalId || null,
        checklist: [],
        notes: tripNotes ?? null,
        created_at: '',
        updated_at: '',
      }
    : null;

  let total = 0;
  for (const tx of cleaned) {
    if (tx.is_transfer || tx.is_reimbursable || tx.is_fixed || (tx as any).fixed_expense_id) continue;
    if (tx.transfer_status === 'confirmed' || tx.transfer_status === 'auto_confirmed') continue;
    if (isInternalTransferTx(tx)) continue;
    if (isTxExcludedFromTrip(tx)) continue;

    const isRefundCredit = tx.amount > 0 && Boolean((tx as any).is_refund);
    if (tx.amount >= 0 && !isRefundCredit) continue;

    const txTripId = (tx as any).trip_id as string | null | undefined;
    const txGoalId = (tx as any).goal_id as string | null | undefined;

    if (txTripId && txTripId !== tripId) continue;

    const isExplicitForThisTrip = txTripId === tripId;
    const isLinkedGoalMatch = Boolean(linkedGoalId && txGoalId === linkedGoalId);
    // If assigned to a DIFFERENT non-trip pot, skip date-window auto-capture
    if (!isExplicitForThisTrip && txGoalId && !isLinkedGoalMatch) continue;

    let isDateMatch = false;
    if (!txTripId && !txGoalId && syntheticTrip) {
      const d = parseUkDate(tx.posted_at);
      isDateMatch = isTripActiveAtDateTime(d, syntheticTrip, tx.posted_at);
    }

    if (isExplicitForThisTrip || isLinkedGoalMatch || isDateMatch) {
      total += tripTxNetBase(tx);
    }
  }
  return Math.round(total * 100) / 100;
}

// ---- Core Policy Calculations ----

export interface OtherIncomeItem {
  name: string;
  amount: number;
  date: Date;
  weeksSpread: number;
  perWeek: number;
}

export interface IncomeStreamBreakdownItem {
  name: string;
  amount: number;
  count: number;
}

export interface ActualSpendingIncome {
  total: number;            // total actual deposits in the current month (matches Income page)
  gamma: number;            // Gamma salary deposits in this month/cycle
  gammaDate: Date | null;   // payday of latest Gamma pay
  cycleStart: Date;         // start of the active month/cycle
  nextPayday: Date | null;  // end of the active month/cycle
  isLate: boolean;          // true if falling back to previous month before payday lands
  venture: number;          // actual VA deposits in this month/cycle
  ventureLast4Weeks: number;
  otherWeeklyBonus: number; // kept at 0 for backwards compatibility (all streams included in total)
  otherItems: OtherIncomeItem[];
  streams: IncomeStreamBreakdownItem[];
}

export function computeWeeksInMonth(date: Date = new Date()): number {
  const mStart = startOfMonth(date);
  const mEnd = endOfMonth(date);
  const firstMonday = startOfWeek(mStart, { weekStartsOn: 1 });
  const lastMonday = startOfWeek(mEnd, { weekStartsOn: 1 });
  const weeks = Math.round(differenceInCalendarDays(lastMonday, firstMonday) / 7) + 1;
  return Math.max(4, Math.min(5, weeks));
}

export function isInternalTransferTx(tx: FinanceTransaction): boolean {
  const text = `${tx.merchant || ''} ${tx.description || ''} ${(tx as any).raw?.message || ''}`.toLowerCase().trim();
  const detailsType = String((tx as any).raw?.detailsType || '').toUpperCase();
  if (text.includes('batchbase') || text.includes('batch base')) return false;
  if (text.includes('venture') || text.includes('advisory')) return false;

  if (tx.is_transfer) return true;
  if (tx.transfer_status === 'confirmed' || tx.transfer_status === 'auto_confirmed') return true;
  if (detailsType === 'INTERBALANCE' || detailsType === 'CONVERSION' || detailsType === 'BALANCE_DEPOSIT') return true;

  return (
    text.includes('transfer from savings') ||
    text.includes('transfer to savings') ||
    text.includes('savings transfer') ||
    text.includes('internal transfer') ||
    /^pot_[0-9a-z]+/i.test((tx.description || '').trim()) ||
    /^(to|from) (gbp|aud|eur|usd|nzd|cad)\b/i.test((tx.description || '').trim()) ||
    text.startsWith('round up') ||
    text.startsWith('cover from ') ||
    text.startsWith('cover to ') ||
    text.startsWith('forward to ')
  );
}

/**
 * Actual monthly deposits model (matches the Income page):
 *  - Sums all actual earned income deposits in the current calendar month
 *    (Gamma Salary, Venture Advisory, Back Pocket Games, ElevenLabs, Etsy, etc.).
 *  - If no income/salary has landed yet at the very start of a new month, falls back
 *    to the previous calendar month until payday lands.
 */
export function computeActualSpendingIncome(
  transactions: FinanceTransaction[],
  categories: FinanceCategory[],
  now: Date = new Date(),
): ActualSpendingIncome {
  const DAY = 86400000;
  const catById = new Map(categories.map(c => [c.id, c]));

  const resolveStreamName = (tx: FinanceTransaction): { streamName: string; kind: 'gamma' | 'venture' | 'other' } | null => {
    if (tx.amount <= 0 || tx.is_reimbursable || (tx as any).is_refund || (tx as any).is_kiri_payback) return null;
    const cat = tx.category_id ? catById.get(tx.category_id) : undefined;
    const isExcessPayback = Boolean((tx as any).has_payback_excess_income);
    const isExplicitIncome = cat?.type === 'income' || isExcessPayback;
    if (!isExplicitIncome && isInternalTransferTx(tx)) return null;
    if (cat && cat.type !== 'income' && !isExcessPayback) return null;
    if (isExcessPayback && (!cat || cat.type !== 'income')) {
      return { streamName: 'Payback Surplus', kind: 'other' };
    }

    const catName = cat?.name?.trim() || '';
    const catLower = catName.toLowerCase();
    const text = `${tx.merchant || ''} ${tx.description || ''}`.toLowerCase();

    if (
      (text.includes('gamma') && (!text.includes('gamma network') || Math.abs(baseAmt(tx)) >= 500)) ||
      catLower.includes('gamma') ||
      catLower.includes('salary')
    ) {
      return { streamName: 'Gamma Salary', kind: 'gamma' };
    }
    if (
      text.includes('venture') ||
      text.includes('batchbase') ||
      text.includes('batch base') ||
      text.includes('advisory') ||
      catLower.includes('venture') ||
      catLower.includes('batchbase') ||
      catLower.includes('advisory')
    ) {
      return { streamName: 'Venture Advisory', kind: 'venture' };
    }
    if (text.includes('back pocket') || text.includes('bpg') || catLower.includes('back pocket')) {
      return { streamName: 'Back Pocket Games', kind: 'other' };
    }
    if (text.includes('eleven') || text.includes('11labs') || catLower.includes('eleven')) {
      return { streamName: 'ElevenLabs', kind: 'other' };
    }
    if (text.includes('etsy') || catLower.includes('etsy')) {
      return { streamName: 'Etsy', kind: 'other' };
    }

    if (isExplicitIncome) {
      // Generic unsorted "Income" category is ignored until tagged to a specific stream
      if (catLower === 'income') return null;
      return { streamName: catName, kind: 'other' };
    }

    return null;
  };

  const { cleaned: dedupedTxs } = deduplicateTransactions(transactions);
  const allClassified = dedupedTxs
    .map(tx => {
      const info = resolveStreamName(tx);
      if (!info) return null;
      const rawDate = parseUkDate(tx.posted_at);
      // Gamma salary is always paid on the last working day of Month M (>= 24th) to fund Month M+1.
      // Attribute any Gamma salary paid on/after the 24th to the 1st of Month M+1 so it funds
      // next month's budget (starting the first week of Month M+1) without altering Month M.
      const effectiveDate = (info.kind === 'gamma' && baseAmt(tx) >= 1000 && rawDate.getDate() >= 24)
        ? new Date(rawDate.getFullYear(), rawDate.getMonth() + 1, 1, 0, 0, 0, 0)
        : rawDate;
      return { tx, ...info, date: effectiveDate, rawDate };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  const curMonthStart = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
  const curMonthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);

  let monthItems = allClassified.filter(x => x.date >= curMonthStart && x.date <= curMonthEnd);
  let isLate = false;
  let cycleStart = curMonthStart;
  let cycleEnd = curMonthEnd;
  let nextPayday = new Date(now.getFullYear(), now.getMonth() + 1, 0);

  // Fallback if no Gamma pay is mapped to the current month yet
  const hasCurrentMonthGamma = monthItems.some(x => x.kind === 'gamma' && baseAmt(x.tx) >= 1000);
  if (!hasCurrentMonthGamma) {
    const prevMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0, 0);
    const prevMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
    const prevItems = allClassified.filter(x => x.date >= prevMonthStart && x.date <= prevMonthEnd);
    const curSum = monthItems.reduce((s, x) => s + baseAmt(x.tx), 0);
    const prevSum = prevItems.reduce((s, x) => s + baseAmt(x.tx), 0);
    if (prevItems.length > 0 && (prevItems.some(x => x.kind === 'gamma') || prevSum > curSum)) {
      monthItems = prevItems;
      isLate = true;
      cycleStart = prevMonthStart;
      cycleEnd = prevMonthEnd;
      nextPayday = new Date(now.getFullYear(), now.getMonth(), 0);
    }
  }

  // Ensure at most one monthly Gamma salary (>= £1,000) is counted per budget month
  const gammaSalaryItems = monthItems
    .filter(x => x.kind === 'gamma' && baseAmt(x.tx) >= 1000)
    .sort((a, b) => b.rawDate.getTime() - a.rawDate.getTime());
  if (gammaSalaryItems.length > 1) {
    const keepGammaTxId = gammaSalaryItems[0].tx.id;
    monthItems = monthItems.filter(
      x => !(x.kind === 'gamma' && baseAmt(x.tx) >= 1000 && x.tx.id !== keepGammaTxId)
    );
  }

  let gamma = 0;
  let gammaDate: Date | null = null;
  let venture = 0;
  const streamMap = new Map<string, { amount: number; count: number }>();

  const refWeekEnd = endOfWeek(now, { weekStartsOn: 1 });
  const lastWeekStartOfMonth = startOfWeek(cycleEnd, { weekStartsOn: 1 });
  const otherItems: OtherIncomeItem[] = [];
  let otherWeeklyBonus = 0;

  for (const item of monthItems) {
    const amt = baseAmt(item.tx);
    if (item.kind === 'gamma') {
      gamma += amt;
      if (!gammaDate || item.date > gammaDate) gammaDate = item.date;
    } else {
      if (item.kind === 'venture') {
        venture += amt;
      }
      // Pacing other income (including Venture Advisory, BPG, ElevenLabs, Etsy, etc.) across remaining days in the month:
      const txDay = startOfDay(item.date);
      const txMonthEnd = endOfMonth(txDay);
      const daysRemainingInMonth = Math.max(1, differenceInCalendarDays(txMonthEnd, txDay) + 1);
      const dailyBonus = amt / daysRemainingInMonth;

      // In the week being viewed (Monday–Sunday), how many days fall within [txDay, txMonthEnd]?
      const weekMonday = startOfWeek(now, { weekStartsOn: 1 });
      let daysCoveredThisWeek = 0;
      for (let d = 0; d < 7; d++) {
        const curDay = addDays(weekMonday, d);
        if (curDay >= txDay && curDay <= txMonthEnd) {
          daysCoveredThisWeek++;
        }
      }

      if (daysCoveredThisWeek > 0) {
        const perWeek = dailyBonus * daysCoveredThisWeek;
        otherWeeklyBonus += perWeek;
        otherItems.push({
          name: item.streamName || item.tx.merchant || item.tx.description || 'Extra income',
          amount: amt,
          date: item.date,
          weeksSpread: Math.max(1, Math.ceil(daysRemainingInMonth / 7)),
          perWeek,
        });
      }
    }

    // Track streams that have landed up to the viewed week (or Gamma salary)
    if (item.kind === 'gamma' || item.date <= refWeekEnd) {
      const existing = streamMap.get(item.streamName) || { amount: 0, count: 0 };
      existing.amount += amt;
      existing.count += 1;
      streamMap.set(item.streamName, existing);
    }
  }

  // Baseline monthly income for the waterfall (Fixed Bills -> Variable Essentials -> Saving Goals -> Base Fun)
  // is strictly Gamma Salary. Other income streams get added to weeks left in month (divided equally by left weeks in month).
  const total = gamma > 0 ? gamma : 0;

  const streams: IncomeStreamBreakdownItem[] = Array.from(streamMap.entries())
    .map(([name, data]) => ({ name, amount: data.amount, count: data.count }))
    .sort((a, b) => b.amount - a.amount);

  return {
    total,
    gamma,
    gammaDate,
    cycleStart,
    nextPayday,
    isLate,
    venture,
    ventureLast4Weeks: venture,
    otherWeeklyBonus,
    otherItems,
    streams,
  };
}

export interface PolicySnapshot {
  // Totals
  totalLiquidCash: number;
  emergencyFloor: number;
  totalGoalAllocations: number;
  livingPool: number;
  targetSavings: number;
  spendablePool: number;

  // Drawdown
  isDrawdownMode: boolean;
  weeksUntilIncome: number;
  weeklyGross: number;
  weeklyFixedCosts: number;
  weeklyEssentialBudget: number;
  baseWeeklyFun: number;

  // Weekly adjustments
  boostAmount: number;
  rollover: number;
  essentialSpentThisWeek: number;
  essentialOverspend: number;
  funOverspend: number;
  spentThisWeek: number;
  remainingEssentials: number;
  remainingWeeklyFun: number;

  // Derived
  availableSavings: number;
  bufferMonths: number;
  currentBufferMonths: number;
  computedEssentialVariable: number;
  survivalCostMonthly: number;
  emergencySurvivalMonthly: number;

  // Rolling average metadata
  normalWeeksUsed: number;
  excludedWeeksCount: number;

  // Runway projection
  projectedEndBalance: number;
  actualWeeklyBurn: number;
  totalWeeklyBurn: number;
  runwayWeeks: number;
  runwayWithEmergencyWeeks: number;
  incomeStartDate: Date | null;
  weeksUntilIncomeStart: number | null;

  // Carry-forward debt
  carryForwardDebt: number;

  // Travel mode (aggregated across all trips)
  isTravelWeek: boolean;
  activeTrip: FinanceTrip | null;
  upcomingTrips: FinanceTrip[];
  // Legacy single-window compat (derived from active trip when present)
  travelStartDate: Date | null;
  travelEndDate: Date | null;
  travelPoolAmount: number;
  travelPoolSpent: number;
  travelPoolRemaining: number;

  // Legacy compat
  weeklyFunBudget: number;
  baseBudgetBeforeRollover: number;
  split: MoneySplit;
  weekAllowancePlan?: WeekAllowanceFromDaysResult;
}

/** @deprecated single-trip helper kept for backwards compat — always returns false */
export function isDateInTravelWindow(_date: Date, _assumptions: FinanceAssumptions): boolean {
  return false;
}

/** @deprecated use computeTripSpent(transactions, tripId) instead */
export function computeTravelPoolSpent(
  _transactions: FinanceTransaction[],
  _assumptions: FinanceAssumptions,
): number {
  return 0;
}

/** Compute rolling average of essential spending over last N normal weeks, returned as monthly */
export function computeEssentialVariableMonthly(
  transactions: FinanceTransaction[],
  categories: FinanceCategory[],
  weekTypeMap?: Map<string, WeekType>,
  trips: FinanceTrip[] = [],
  referenceDate: Date = new Date(),
): { monthly: number; normalWeeksUsed: number; excludedWeeksCount: number } {
  const now = startOfWeek(referenceDate, { weekStartsOn: 1 });
  const catMap = new Map(categories.map(c => [c.id, c]));
  const essentialCatIds = new Set(
    categories
      .filter(c => c.is_essential && c.type === 'variable')
      .map(c => c.id),
  );

  if (essentialCatIds.size === 0) return { monthly: 0, normalWeeksUsed: 0, excludedWeeksCount: 0 };

  // Collect last 12 weeks of data prior to `now`, pick last 4 normal ones
  const weeklyTotals: { weekKey: string; total: number; isNormal: boolean }[] = [];
  let excludedCount = 0;

  for (let w = 1; w <= 12; w++) {
    const ws = startOfWeek(subWeeks(now, w), { weekStartsOn: 1 });
    const we = startOfWeek(subWeeks(now, w - 1), { weekStartsOn: 1 });
    const weekKey = format(ws, 'yyyy-MM-dd');
    const resolveWeekType = (key: string): WeekType => {
      if (!weekTypeMap) return 'normal';
      if (typeof (weekTypeMap as any).get === 'function') return (weekTypeMap as any).get(key) || 'normal';
      if (typeof (weekTypeMap as any) === 'function') {
        try {
          const map = (weekTypeMap as any)();
          return map?.get?.(key) || 'normal';
        } catch { return 'normal'; }
      }
      return 'normal';
    };
    const wType = resolveWeekType(weekKey);
    const overlapsExclusion = weekOverlapsExclusion(ws, we);
    const overlapsTrip = trips.some(t => {
      if (!t.start_date || !t.end_date) return false;
      const ts = parseUkDate(t.start_date);
      const te = parseUkDate(t.end_date);
      return ws < te && we > ts;
    });

    const isNormal = wType === 'normal' && !overlapsExclusion && !overlapsTrip;
    if (!isNormal) excludedCount++;

    let weekTotal = 0;
    for (const tx of transactions) {
      if (tx.is_transfer || tx.is_reimbursable) continue;
      if (tx.transfer_status === 'confirmed' || tx.transfer_status === 'auto_confirmed' || isInternalTransferTx(tx)) continue;
      if ((tx as any).goal_id || (tx as any).is_travel_spend || (tx as any).trip_id) continue;
      if (isTxInAnyTripSpend(tx, trips)) continue;
      if (!tx.category_id || !essentialCatIds.has(tx.category_id)) continue;
      const cat = catMap.get(tx.category_id);
      if (cat?.exclude_from_reports || cat?.type === 'income' || cat?.type === 'transfer') continue;
      const isFixedBill = Boolean(tx.is_fixed || (tx as any).fixed_expense_id || cat?.type === 'fixed');
      const overageAmt = Number((tx as any).fixed_overage_amount) || 0;
      if (isFixedBill && overageAmt <= 0) continue;
      const d = parseUkDate(tx.posted_at);
      if (isExcludedSpendDate(d)) continue;
      if (d >= ws && d < we) {
        if ((tx as any).is_refund && tx.amount > 0) {
          weekTotal -= Math.abs(baseAmt(tx));
        } else if (tx.amount < 0) {
          weekTotal += isFixedBill ? overageAmt : Math.abs(baseAmt(tx));
        }
      }
    }
    weeklyTotals.push({ weekKey, total: Math.max(0, weekTotal), isNormal });
  }

  const normalWeeks = weeklyTotals.filter(w => w.isNormal);
  const last4Normal = normalWeeks.slice(0, 4);
  
  if (last4Normal.length === 0) return { monthly: 0, normalWeeksUsed: 0, excludedWeeksCount: excludedCount };

  const weeklyAvg = last4Normal.reduce((s, w) => s + w.total, 0) / last4Normal.length;
  return { monthly: weeklyAvg * 4.33, normalWeeksUsed: last4Normal.length, excludedWeeksCount: excludedCount };
}

export function computePolicySnapshot(
  assumptions: FinanceAssumptions,
  accounts: FinanceAccount[],
  transactions: FinanceTransaction[],
  categories: FinanceCategory[],
  goals: FinanceGoal[],
  convertToBase: (amount: number, currency: string) => number,
  fixedExpensesMonthly?: number,
  weeklyBoostAmount?: number,
  weekTypeMap?: Map<string, WeekType>,
  trips: FinanceTrip[] = [],
  fixedExpensesMonthlyAll?: number,
  referenceDate: Date = new Date(),
): PolicySnapshot {
  const now = referenceDate;
  const weekStart = startOfWeek(now, { weekStartsOn: 1 });

  // Essential variable: rolling average of normal weeks prior to the reference week
  const essentialResult = computeEssentialVariableMonthly(transactions, categories, weekTypeMap, trips, weekStart);
  const computedEssentialVariable = essentialResult.monthly;
  // Use the higher of manual estimate or computed actual
  const essentialVariable = Math.max(
    assumptions.estimated_essential_variable ?? 0,
    computedEssentialVariable,
  );
  
  // Survival cost = actual fixed bills + extra bills this month + essential variable
  const monthPrefix = format(now, 'yyyy-MM');
  const extraFixedThisMonth = transactions.reduce((sum, tx) => {
    const extra = Number((tx as any).extra_fixed_bill_amount) || 0;
    if (extra <= 0) return sum;
    return format(getEffectiveTxMonthDate(tx, categories), 'yyyy-MM') === monthPrefix ? sum + extra : sum;
  }, 0);
  const fixedMonthly = (fixedExpensesMonthly ?? 0) + extraFixedThisMonth;
  const survivalCostMonthly = fixedMonthly + essentialVariable;
  // Emergency floor should cover ALL bills you must pay if income stops —
  // including rent even if it's currently paid from an external account.
  const emergencySurvivalMonthly = ((fixedExpensesMonthlyAll ?? (fixedExpensesMonthly ?? 0)) + extraFixedThisMonth) + essentialVariable;
  const emergencyFloor = emergencySurvivalMonthly * assumptions.buffer_months * 1.2; // 20% contingency
  
  const totalLiquidCash = accounts
    .filter(acc => !(acc as any).exclude_from_totals)
    .reduce((sum, acc) => sum + convertToBase(acc.balance, acc.currency), 0);
  const availableSavings = Math.max(totalLiquidCash - emergencyFloor, 0);
  // assigned_amount already reflects deductions made by handlePoolAssign,
  // so we just sum non-emergency goal pots directly — emergency reserve is tracked via emergencyFloor.
  const isEmergencyGoal = (g: FinanceGoal) =>
    (g as any).is_emergency === true || g.name.toLowerCase().includes('emergency');
  const totalGoalAllocations = goals
    .filter(g => !isEmergencyGoal(g) && !isGoalArchived(g))
    .reduce((s, g) => s + convertToBase(g.assigned_amount || 0, g.currency), 0);

  // Target savings
  const targetSavings = assumptions.target_savings ?? 0;

  // Spending income is anchored to weekStart (the Monday of the active week) so that a
  // last-working-day Gamma paycheck for Month M+1 never changes the final week of Month M mid-week.
  const actualIncome = computeActualSpendingIncome(transactions, categories, weekStart);
  const monthlyIncome = (actualIncome.total > 0)
    ? actualIncome.total
    : ((assumptions.expected_monthly_income && assumptions.expected_monthly_income > 0)
        ? assumptions.expected_monthly_income
        : 2400);
  const isDrawdownMode = monthlyIncome === 0;

  // Core pools
  const livingPool = Math.max(0, totalLiquidCash - emergencyFloor - totalGoalAllocations);
  const spendablePool = Math.max(0, livingPool - targetSavings);

  // Daily rate pacing across month boundaries:
  // For each of the 7 days in this Monday-Sunday week, determine which month it belongs to,
  // compute that month's daily rates (Monthly / DaysInMonth), plus any extra non-Gamma income
  // distributed across the remaining days left in that month, and sum the 7 days.
  const effectiveFixedMonthly = fixedExpensesMonthlyAll ?? (fixedExpensesMonthly ?? 0);
  const weekAllowancePlan = computeWeekAllowanceFromDays({
    weekStartInput: weekStart,
    assumptions,
    transactions,
    categories,
    goals,
    convertToBase,
    fixedExpensesMonthly: effectiveFixedMonthly,
    weekTypeMap,
    trips,
  });

  const monthCache = new Map<string, { dailyFixed: number; monthSplit: MoneySplit }>();
  const getDailyFixedForDate = (date: Date) => {
    const mKey = format(date, 'yyyy-MM');
    if (monthCache.has(mKey)) return monthCache.get(mKey)!;
    const mStart = startOfMonth(date);
    const mEnd = endOfMonth(date);
    const daysInMonth = Math.max(1, differenceInCalendarDays(mEnd, mStart) + 1);
    const monthSplit = computeMoneySplit(
      assumptions,
      transactions,
      categories,
      goals,
      convertToBase,
      effectiveFixedMonthly,
      monthlyIncome,
      weekTypeMap,
      trips,
      mStart,
    );
    const entry = {
      dailyFixed: monthSplit.mandatoryAmount / daysInMonth,
      monthSplit,
    };
    monthCache.set(mKey, entry);
    return entry;
  };

  let weeklyFixedCosts = 0;
  for (let d = 0; d < 7; d++) {
    const dayDate = addDays(weekStart, d);
    weeklyFixedCosts += getDailyFixedForDate(dayDate).dailyFixed;
  }

  let weeklyEssentialBudget = weekAllowancePlan.weeklyEssentialAllowance;
  let baseWeeklyFun = weekAllowancePlan.weeklyBaseFunAllowance;

  let split: MoneySplit;
  if (isDrawdownMode) {
    const drawdownGoalSavings = computeRequiredGoalSavingsMonthly(goals, convertToBase, weekStart, 0, transactions);
    baseWeeklyFun = spendablePool > 0 ? (spendablePool / 30.44) * 7 : 0;
    split = {
      mandatoryPercent: 0, mandatoryAmount: fixedMonthly,
      baseSavingsPercent: 0, baseSavingsAmount: 0,
      goalSavingsPercent: 0, goalSavingsAmount: drawdownGoalSavings,
      funPercent: 100, funAmount: baseWeeklyFun * 4.33,
      weeklyFunAmount: baseWeeklyFun,
      monthlyIncome: 0,
    };
  } else {
    split = getDailyFixedForDate(now).monthSplit;
    split.weeklyFunAmount = baseWeeklyFun;
  }

  let weeklyGross = weeklyFixedCosts + weeklyEssentialBudget + baseWeeklyFun;
  let weeksUntilIncome = weeklyGross > 0 ? spendablePool / weeklyGross : 0;

  // Apply weekly boost + extra income distributed across the remaining days of the month
  const boostAmount = weeklyBoostAmount ?? 0;
  let weeklyFunBudget =
    baseWeeklyFun +
    boostAmount +
    (!isDrawdownMode ? weekAllowancePlan.weeklyExtraIncomeBoost : 0);

  const spentThisWeek = computeWeeklyFunSpend(transactions, categories, weekStart, undefined, trips, goals, convertToBase);

  // ===== Travel mode (multi-trip union) =====
  const activeTrip = getActiveTripOn(now, trips);
  const isTravelWeek = activeTrip !== null;
  const todayLocal = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const upcomingTrips = trips
    .filter(t => {
      const end = parseLocalDateOnly(t.end_date);
      return Boolean(t.start_date && end && end >= todayLocal);
    })
    .sort((a, b) => (a.start_date || '').localeCompare(b.start_date || ''));

  // Active-trip pool numbers via unified tripEngine (proper currency conversion, zero double-deduction)
  const activeGoal = activeTrip?.goal_id ? goals.find(g => g.id === activeTrip.goal_id) || null : null;
  const activeTripStats = activeTrip
    ? computeTripPoolStats({
        trip: activeTrip,
        goal: activeGoal,
        transactions,
        allTrips: trips,
        convertToBase,
        now,
      })
    : null;
  const travelPoolAmount = activeTripStats?.totalFundedBudget || 0;
  const travelPoolSpent = activeTripStats?.totalSpent || 0;
  const travelPoolRemaining = activeTripStats?.poolRemainingClamped || 0;
  const travelStartDate = parseLocalDateOnly(activeTrip?.start_date);
  const travelEndDate = parseLocalDateOnly(activeTrip?.end_date);

  // NOTE: Weekly spending allowance is NEVER paused or zeroed on vacation days.
  // Trip spending draws from the Trip Fund first; once exhausted, excess spills over into
  // Weekly Spending Allowance. Whatever remains unspent at week's end sweeps into Savings Stash.

  // Last week performance & overspend deduction:
  // Evaluate last week's budget at lastWeekStart using the same 7-day daily sum
  const lastWeekStart = subWeeks(weekStart, 1);
  const lastWeekSpendSummary = computeWeekVariableSpend(transactions, categories, lastWeekStart, trips, goals, convertToBase);
  const lastWeekFunSpent = lastWeekSpendSummary.funSpent;
  const lastWeekEssentialSpent = lastWeekSpendSummary.essentialSpent;

  const lastWeekAllowancePlan = computeWeekAllowanceFromDays({
    weekStartInput: lastWeekStart,
    assumptions,
    transactions,
    categories,
    goals,
    convertToBase,
    fixedExpensesMonthly: effectiveFixedMonthly,
    weekTypeMap,
    trips,
  });
  const lastWeekEssentialBudget = lastWeekAllowancePlan.weeklyEssentialAllowance;
  const lastWeekBaseFun = lastWeekAllowancePlan.weeklyTotalFunAllowance;

  const lastWeekKey = format(lastWeekStart, 'yyyy-MM-dd');
  const stashes = goals.filter(g => (g as any).is_stash === true || (g.name || '').toLowerCase().includes('stash'));
  const stashGoal = stashes.find(g => (g.assigned_amount || 0) > 0) || stashes[0] || null;
  const stashMeta = parseCoverMeta((stashGoal as any)?.description);
  const effectiveLastWeekBudget = lastWeekEssentialBudget + lastWeekBaseFun;

  const lastWeekOverspend = Math.max(
    0,
    Math.round(((lastWeekEssentialSpent + lastWeekFunSpent) - effectiveLastWeekBudget) * 100) / 100,
  );

  // Carry-forward debt: only applies to the current active week and can NEVER exceed live lastWeekOverspend.
  // Never retroactively deduct carry-forward debt from past weeks!
  const currentWeekKey = format(weekStart, 'yyyy-MM-dd');
  const todayWeekKey = format(startOfWeek(new Date(), { weekStartsOn: 1 }), 'yyyy-MM-dd');
  const isViewingCurrentWeek = currentWeekKey === todayWeekKey;
  const debtAppliesThisWeek = isViewingCurrentWeek && assumptions.last_debt_week === currentWeekKey;
  const storedDebt = debtAppliesThisWeek ? Math.min(assumptions.carry_forward_debt ?? 0, lastWeekOverspend) : 0;

  let preSettleDebt = 0;
  if (isViewingCurrentWeek && !debtAppliesThisWeek && lastWeekOverspend > 0) {
    const plan = planOverspendCover({
      overspend: lastWeekOverspend,
      stash: (stashGoal as any) || null,
      nextWeekFun: baseWeeklyFun,
      goals: goals as any,
      trips: trips as any,
      meta: stashMeta,
      now,
    });
    preSettleDebt = plan.nextWeekDeduction + plan.leftoverDebt;
  }

  const rawCarryDebt = lastWeekOverspend <= 0
    ? 0
    : (debtAppliesThisWeek ? storedDebt : preSettleDebt);
  const currentStashAvailable = Math.max(0, (stashGoal as any)?.assigned_amount || 0);
  const stashAlreadyApplied = !debtAppliesThisWeek || stashMeta.last_settled_week === lastWeekKey;
  const unabsorbedDebt = stashAlreadyApplied
    ? Math.max(0, rawCarryDebt)
    : Math.max(0, rawCarryDebt - currentStashAvailable);
  const carryForwardDebt = isViewingCurrentWeek ? unabsorbedDebt : 0;
  const effectiveDebt = carryForwardDebt;

  // Deduct remaining unabsorbed overspend (only if stash was insufficient) from this week's fun budget
  weeklyFunBudget = Math.max(0, weeklyFunBudget - effectiveDebt);

  // Underspent rollover is NOT added to weeklyFunBudget (it is swept into Savings Stash by auto-settle)
  const rollover = Math.max(0, (lastWeekEssentialBudget + lastWeekBaseFun) - (lastWeekEssentialSpent + lastWeekFunSpent));

  // Bidirectional overspend: each category's excess eats into the other
  const essentialSpentThisWeek = computeWeeklyEssentialSpend(transactions, categories, weekStart, undefined, trips, goals, convertToBase);
  const essentialOverspend = Math.max(0, essentialSpentThisWeek - weeklyEssentialBudget);
  const funOverspend = Math.max(0, spentThisWeek - weeklyFunBudget);

  // Remaining fun = budget - spent - essential overspend (clamped to 0)
  const remainingWeeklyFun = weeklyFunBudget - spentThisWeek - essentialOverspend;
  // Remaining essentials = budget - spent - fun overspend
  const remainingEssentials = weeklyEssentialBudget - essentialSpentThisWeek - funOverspend;

  const currentBufferMonths = emergencySurvivalMonthly > 0 ? totalLiquidCash / emergencySurvivalMonthly : Infinity;

  // Runway projection: piecewise across the union of all trip windows
  const fullWeeklyBurn = weeklyFixedCosts + weeklyEssentialBudget + baseWeeklyFun;
  const fixedOnlyBurn = weeklyFixedCosts;
  const totalWeeklyBurn = isTravelWeek ? fixedOnlyBurn : fullWeeklyBurn;

  // Total weeks remaining across ALL future/active trip windows
  const travelWeeksRemaining = computeRemainingTripWeeks(now, trips);

  // Actual spend pace: rolling 4-week average of ALL real spend (fixed+essential+fun)
  const rollingActualWeeklySpend = computeRollingWeeklySpend(transactions, categories, weekStart, 4);

  // This-week pace (annualized)
  const dayOfWeek = Math.max(1, (now.getDay() || 7)); // 1=Mon, 7=Sun
  const fractionOfWeekElapsed = Math.max(0.15, dayOfWeek / 7);
    const thisWeekVariablePace = (spentThisWeek + essentialSpentThisWeek) / fractionOfWeekElapsed;
    const thisWeekPace = thisWeekVariablePace + weeklyFixedCosts;

  // Blend rolling average with this week's pace (more weight to rolling for stability)
  const actualWeeklyBurn = rollingActualWeeklySpend > 0
    ? rollingActualWeeklySpend * 0.7 + thisWeekPace * 0.3
    : thisWeekPace;

  const burnForProjection = Math.max(totalWeeklyBurn, actualWeeklyBurn);

  // Weeks until income kicks in (job start). If no job start set, fall back to
  // the pool-derived weeksUntilIncome so downstream math still works.
  const incomeStartDate = assumptions.income_start_date ? new Date(assumptions.income_start_date) : null;
  const weeksUntilIncomeStart = incomeStartDate
    ? Math.max(0, (incomeStartDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24 * 7))
    : null;

  // Project ending balance at the moment income actually starts (not when the
  // spendable pool runs dry — that's runway, a different question).
  const projectionWeeks = weeksUntilIncomeStart ?? weeksUntilIncome;
  const projectedEndBalance = isDrawdownMode
    ? totalLiquidCash - (burnForProjection * projectionWeeks)
    : totalLiquidCash;

  // Runway: includes Emergency Reserve + unallocated cash, strictly excluding all
  // non-emergency savings pots (Euro pot, Xmas & Gifts, etc.).
  // Uses survival burn (fixed bills + essentials, with travel weeks burning fixed-only).
  const runwayCash = Math.max(0, totalLiquidCash - totalGoalAllocations);
  const survivalWeeklyBurn = weeklyFixedCosts + weeklyEssentialBudget;
  let runwayWeeks: number;
  if (travelWeeksRemaining > 0 && survivalWeeklyBurn > 0) {
    const travelPhaseSpend = travelWeeksRemaining * fixedOnlyBurn;
    if (runwayCash <= travelPhaseSpend) {
      runwayWeeks = fixedOnlyBurn > 0 ? runwayCash / fixedOnlyBurn : 0;
    } else {
      const remainder = runwayCash - travelPhaseSpend;
      runwayWeeks = travelWeeksRemaining + (remainder / survivalWeeklyBurn);
    }
  } else {
    const effectiveBurn = Math.max(survivalWeeklyBurn, 1);
    runwayWeeks = runwayCash / effectiveBurn;
  }

  const runwayWithEmergencyWeeks = runwayWeeks;


  return {
    totalLiquidCash,
    emergencyFloor,
    totalGoalAllocations,
    livingPool,
    targetSavings,
    spendablePool,
    isDrawdownMode,
    weeksUntilIncome,
    weeklyGross,
    weeklyFixedCosts,
    weeklyEssentialBudget,
    baseWeeklyFun,
    boostAmount,
    rollover,
    essentialSpentThisWeek,
    essentialOverspend,
    funOverspend,
    spentThisWeek,
    remainingWeeklyFun,
    remainingEssentials,
    availableSavings,
    bufferMonths: assumptions.buffer_months,
    currentBufferMonths: isFinite(currentBufferMonths) ? currentBufferMonths : 999,
    computedEssentialVariable,
    survivalCostMonthly,
    emergencySurvivalMonthly,
    normalWeeksUsed: essentialResult.normalWeeksUsed,
    excludedWeeksCount: essentialResult.excludedWeeksCount,
    projectedEndBalance,
    actualWeeklyBurn,
    totalWeeklyBurn,
    runwayWeeks,
    runwayWithEmergencyWeeks,
    incomeStartDate,
    weeksUntilIncomeStart,
    carryForwardDebt: effectiveDebt,
    isTravelWeek,
    activeTrip,
    upcomingTrips,
    travelStartDate,
    travelEndDate,
    travelPoolAmount,
    travelPoolSpent,
    travelPoolRemaining,
    // Legacy compat
    weeklyFunBudget,
    baseBudgetBeforeRollover: baseWeeklyFun + boostAmount,
    split,
    weekAllowancePlan,
  };
}

// ---- Decision Engine ----

export type DecisionVerdict = 'yes' | 'yes_savings' | 'not_recommended' | 'hard_no';

export interface DecisionResult {
  verdict: DecisionVerdict;
  amountFromWeeklyFun: number;
  amountFromEssentials?: number;
  amountFromSavings: number;
  remainingWeeklyFunAfter: number;
  remainingEssentialsAfter?: number;
  emergencyMonthsAfter: number;
  breaksEmergencyFloor: boolean;
  newWeeklyBudget?: number;
}

export function evaluateExpense(
  snapshot: PolicySnapshot,
  expense: number,
  allowSavings: boolean,
  monthlySurvivalCost: number,
  isEssential: boolean = false,
): DecisionResult {
  const cashAfter = snapshot.totalLiquidCash - expense;
  const emergencyMonthsAfter = monthlySurvivalCost > 0
    ? cashAfter / monthlySurvivalCost
    : Infinity;
  const breaksEmergencyFloor = cashAfter < snapshot.emergencyFloor;

  let newWeeklyBudget: number | undefined;
  if (snapshot.isDrawdownMode && snapshot.weeksUntilIncome > 0) {
    const newSpendablePool = Math.max(0, snapshot.spendablePool - expense);
    newWeeklyBudget = newSpendablePool / snapshot.weeksUntilIncome;
  }

  const remainingEssentials = Math.max(0, snapshot.remainingEssentials ?? 0);
  const remainingFun = Math.max(0, snapshot.remainingWeeklyFun ?? 0);

  if (isEssential) {
    // 1. Fits within remaining essentials budget
    if (expense <= remainingEssentials) {
      return {
        verdict: 'yes',
        amountFromEssentials: expense,
        amountFromWeeklyFun: 0,
        amountFromSavings: 0,
        remainingEssentialsAfter: remainingEssentials - expense,
        remainingWeeklyFunAfter: remainingFun,
        emergencyMonthsAfter: isFinite(emergencyMonthsAfter) ? emergencyMonthsAfter : 999,
        breaksEmergencyFloor,
        newWeeklyBudget,
      };
    }

    // 2. Exceeds essentials but covered by remaining fun money
    const shortfall = expense - remainingEssentials;
    if (shortfall <= remainingFun) {
      return {
        verdict: 'yes',
        amountFromEssentials: remainingEssentials,
        amountFromWeeklyFun: shortfall,
        amountFromSavings: 0,
        remainingEssentialsAfter: 0,
        remainingWeeklyFunAfter: remainingFun - shortfall,
        emergencyMonthsAfter: isFinite(emergencyMonthsAfter) ? emergencyMonthsAfter : 999,
        breaksEmergencyFloor,
        newWeeklyBudget,
      };
    }

    // 3. Exceeds essentials + fun, but covered by savings
    if (
      allowSavings &&
      (shortfall - remainingFun) <= snapshot.availableSavings &&
      !breaksEmergencyFloor
    ) {
      return {
        verdict: 'yes_savings',
        amountFromEssentials: remainingEssentials,
        amountFromWeeklyFun: remainingFun,
        amountFromSavings: shortfall - remainingFun,
        remainingEssentialsAfter: 0,
        remainingWeeklyFunAfter: 0,
        emergencyMonthsAfter: isFinite(emergencyMonthsAfter) ? emergencyMonthsAfter : 999,
        breaksEmergencyFloor,
        newWeeklyBudget,
      };
    }
  } else {
    // Discretionary / Fun expense
    if (expense <= remainingFun) {
      return {
        verdict: 'yes',
        amountFromEssentials: 0,
        amountFromWeeklyFun: expense,
        amountFromSavings: 0,
        remainingEssentialsAfter: remainingEssentials,
        remainingWeeklyFunAfter: remainingFun - expense,
        emergencyMonthsAfter: isFinite(emergencyMonthsAfter) ? emergencyMonthsAfter : 999,
        breaksEmergencyFloor,
        newWeeklyBudget,
      };
    }

    if (
      allowSavings &&
      expense <= (remainingFun + snapshot.availableSavings) &&
      !breaksEmergencyFloor
    ) {
      const fromFun = remainingFun;
      const fromSavings = expense - fromFun;
      return {
        verdict: 'yes_savings',
        amountFromEssentials: 0,
        amountFromWeeklyFun: fromFun,
        amountFromSavings: fromSavings,
        remainingEssentialsAfter: remainingEssentials,
        remainingWeeklyFunAfter: 0,
        emergencyMonthsAfter: isFinite(emergencyMonthsAfter) ? emergencyMonthsAfter : 999,
        breaksEmergencyFloor,
        newWeeklyBudget,
      };
    }
  }

  if (breaksEmergencyFloor) {
    return {
      verdict: 'hard_no',
      amountFromEssentials: 0,
      amountFromWeeklyFun: 0,
      amountFromSavings: 0,
      remainingEssentialsAfter: remainingEssentials,
      remainingWeeklyFunAfter: remainingFun,
      emergencyMonthsAfter: isFinite(emergencyMonthsAfter) ? emergencyMonthsAfter : 999,
      breaksEmergencyFloor: true,
      newWeeklyBudget,
    };
  }

  return {
    verdict: 'not_recommended',
    amountFromEssentials: 0,
    amountFromWeeklyFun: 0,
    amountFromSavings: 0,
    remainingEssentialsAfter: remainingEssentials,
    remainingWeeklyFunAfter: remainingFun,
    emergencyMonthsAfter: isFinite(emergencyMonthsAfter) ? emergencyMonthsAfter : 999,
    breaksEmergencyFloor,
    newWeeklyBudget,
  };
}

// ---- Money Split Engine ----

export interface MoneySplit {
  mandatoryPercent: number;
  mandatoryAmount: number;
  baseSavingsPercent: number;
  baseSavingsAmount: number;
  goalSavingsPercent: number;
  goalSavingsAmount: number;
  funPercent: number;
  funAmount: number;
  weeklyFunAmount: number;
  monthlyIncome: number;
}

/**
 * Calculates the required monthly savings across all active goals/pools with deadlines or percentages.
 */
export function computeRequiredGoalSavingsMonthly(
  goals: FinanceGoal[],
  convertToBase: (amount: number, currency: string) => number,
  now: Date = new Date(),
  monthlyIncome: number = 0,
  transactions: FinanceTransaction[] = [],
): number {
  const monthStartAnchor = startOfMonth(now);
  const schedule = computeMonthlyPotSchedule({
    goals: goals || [],
    transactions: transactions || [],
    convertToBase: convertToBase || ((amt: number) => amt),
    referenceDate: monthStartAnchor,
  });
  let scheduledMonthlyTotal = 0;
  for (const g of (goals || [])) {
    const lower = (g.name || '').trim().toLowerCase();
    if (
      (g as any)?.is_stash ||
      (g as any)?.is_emergency ||
      lower.includes('stash') ||
      lower.includes('emergency') ||
      lower === 'savings' ||
      lower === 'core savings'
    ) {
      continue;
    }
    const plan = schedule.getGoalPlanForMonth(g.id, monthStartAnchor);
    if (plan && !plan.isFutureStart && plan.monthlyAmount > 0) {
      const monthlyPace = Math.min(plan.remainingToSaveBase, plan.monthlyAmount);
      scheduledMonthlyTotal += monthlyPace;
    }
  }
  if (scheduledMonthlyTotal > 0) {
    return scheduledMonthlyTotal;
  }

  const anchorNow = monthStartAnchor;
  const spentByGoalBase = new Map<string, number>();
  for (const tx of (transactions || [])) {
    const goalId = (tx as any)?.goal_id;
    const amt = Number(tx?.amount) || 0;
    if (!goalId || amt >= 0 || tx?.is_transfer) continue;
    const hasBaseAmt = typeof (tx as any)?.base_amount === 'number' && !Number.isNaN((tx as any).base_amount);
    const baseVal = hasBaseAmt
      ? Math.abs((tx as any).base_amount)
      : Math.abs(convertToBase ? convertToBase(amt, tx?.currency || 'GBP') : amt);
    spentByGoalBase.set(goalId, (spentByGoalBase.get(goalId) || 0) + baseVal);
  }

  let poolSavingsMonthly = 0;
  const daysInThisMonth = Math.max(1, differenceInCalendarDays(endOfMonth(now), monthStartAnchor) + 1);
  for (const g of (goals || [])) {
    if (isGoalArchived(g)) continue;
    const lower = (g.name || '').trim().toLowerCase();
    if (
      (g as any)?.is_stash ||
      (g as any)?.is_emergency ||
      lower.includes('stash') ||
      lower.includes('emergency') ||
      lower === 'savings' ||
      lower === 'core savings'
    ) {
      continue;
    }
    const goalStart = parseLocalDateOnly(g.start_date);
    if (goalStart && goalStart > endOfMonth(now)) continue;
    const targetBase = convertToBase ? convertToBase(g.target_amount || 0, g.currency) : (g.target_amount || 0);
    const assignedBase = convertToBase ? convertToBase(g.assigned_amount || 0, g.currency) : (g.assigned_amount || 0);
    const spentBase = spentByGoalBase.get(g.id) || 0;
    const refillWhenSpent = Boolean((g as any)?.refill_when_spent);
    const effectiveFundedBase = refillWhenSpent ? assignedBase : (assignedBase + spentBase);
    const remainingBase = Math.max(0, targetBase - effectiveFundedBase);

    // Rule: If pot has reached or exceeded target amount, it receives £0.00 even if deadline is upcoming
    if (remainingBase <= 0.01) continue;

    if (g.deadline) {
      const dl = parseLocalDateOnly(g.deadline) || new Date(g.deadline);
      const daysLeft = Math.max(1, Math.ceil((dl.getTime() - anchorNow.getTime()) / (1000 * 60 * 60 * 24)));
      const monthlyTarget = Math.min(remainingBase, (remainingBase / daysLeft) * daysInThisMonth);
      poolSavingsMonthly += monthlyTarget;
    } else if (g.percent_allocation && g.percent_allocation > 0 && monthlyIncome > 0) {
      poolSavingsMonthly += Math.min(remainingBase, (g.percent_allocation / 100) * monthlyIncome);
    }
  }
  return poolSavingsMonthly;
}

export function computeMoneySplit(
  assumptions: FinanceAssumptions,
  transactions: FinanceTransaction[],
  categories: FinanceCategory[],
  goals: FinanceGoal[],
  convertToBase: (amount: number, currency: string) => number,
  fixedExpensesMonthly?: number,
  overrideMonthlyIncome?: number,
  weekTypeMap?: Map<string, WeekType>,
  trips: FinanceTrip[] = [],
  referenceDate: Date = new Date(),
): MoneySplit {
  const now = startOfWeek(referenceDate, { weekStartsOn: 1 });

  // 1. Calculate effective net monthly income (Net Salary via PAYE Tax/NI + Venture Advisory £70/wk)
  const salaryTakeHome = calcTakeHome({
    grossAnnual: assumptions.gross_annual_salary || 0,
    pensionPercent: assumptions.pension_percent || 0,
    studentLoanPlan: null, // Gabriella has no student loan
  }).netMonthly;
  const ventureSideMonthly = (70 * 52) / 12; // ~£303.33/mo
  const baseNetIncome = salaryTakeHome > 0 ? salaryTakeHome + ventureSideMonthly : 0;
  void baseNetIncome;
  
  const actualDeposits = computeActualSpendingIncome(transactions, categories, referenceDate).total;
  const monthlyIncome = (overrideMonthlyIncome && overrideMonthlyIncome > 0)
    ? overrideMonthlyIncome
    : (actualDeposits > 0
        ? actualDeposits
        : ((assumptions.expected_monthly_income && assumptions.expected_monthly_income > 0)
            ? assumptions.expected_monthly_income
            : 2400));

  // 2. Committed fixed bills + any extra bills/overages (6-week meds, extra phone data, subscriptions) this month
  const refMonthPrefix = format(referenceDate, 'yyyy-MM');
  const extraFixedInRefMonth = transactions.reduce((sum, tx) => {
    const extra = Number((tx as any).extra_fixed_bill_amount) || 0;
    if (extra <= 0) return sum;
    return format(getEffectiveTxMonthDate(tx, categories), 'yyyy-MM') === refMonthPrefix ? sum + extra : sum;
  }, 0);
  let monthlyMandatory = (fixedExpensesMonthly ?? 0) + extraFixedInRefMonth;
  if (!fixedExpensesMonthly) {
    const threeMonthsAgo = new Date(now);
    threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);
    const mandatoryCategories = categories.filter(c => c.type === 'fixed');
    const mandatoryCatIds = new Set(mandatoryCategories.map(c => c.id));
    let mandatorySpend = 0;
    const relevantTxs = transactions.filter(tx => {
      const d = parseUkDate(tx.posted_at);
      return d >= threeMonthsAgo && d <= referenceDate;
    });
    for (const tx of relevantTxs) {
      if (tx.is_transfer || tx.is_reimbursable) continue;
      if (tx.amount < 0 && (tx.is_fixed || (tx as any).fixed_expense_id || (tx.category_id && mandatoryCatIds.has(tx.category_id)))) {
        mandatorySpend += Math.abs(baseAmt(tx));
      }
    }
    const daysCovered = Math.max(1, (referenceDate.getTime() - threeMonthsAgo.getTime()) / (1000 * 60 * 60 * 24));
    monthlyMandatory = mandatorySpend / (daysCovered / 30.44);
  }

  const effectiveIncome = monthlyIncome;
  const mandatoryPercent = effectiveIncome > 0 ? (monthlyMandatory / effectiveIncome) * 100 : 0;

  // 3. Essential variable spending (using same weekTypeMap, trips, and referenceDate as computePolicySnapshot)
  const essentialResult = computeEssentialVariableMonthly(transactions, categories, weekTypeMap, trips, now);
  const essentialVariable = Math.max(
    assumptions.estimated_essential_variable ?? 0,
    essentialResult.monthly,
  );

  const incomeAfterEssentials = Math.max(0, effectiveIncome - monthlyMandatory - essentialVariable);

  // 4. Emergency Fund (10% of Gamma Salary)
  const actualIncomeInfo = computeActualSpendingIncome(transactions, categories, referenceDate);
  const gammaMonthlyForEmergency = actualIncomeInfo.gamma > 0
    ? actualIncomeInfo.gamma
    : ((assumptions.expected_monthly_income && assumptions.expected_monthly_income > 0)
        ? assumptions.expected_monthly_income
        : effectiveIncome);
  const baseSavingsAmount = Math.min(
    incomeAfterEssentials,
    Math.round(gammaMonthlyForEmergency * 0.10 * 100) / 100,
  );
  const baseSavingsPercent = effectiveIncome > 0 ? (baseSavingsAmount / effectiveIncome) * 100 : 10;
  const incomeAfterEmergency = Math.max(0, incomeAfterEssentials - baseSavingsAmount);

  // 5. Goal Pool Savings: Active goal pools with deadlines or percentages
  const poolSavingsMonthly = computeRequiredGoalSavingsMonthly(goals, convertToBase, referenceDate, effectiveIncome, transactions);
  const goalSavingsAmount = Math.min(poolSavingsMonthly, incomeAfterEmergency);
  const goalSavingsPercent = effectiveIncome > 0 ? (goalSavingsAmount / effectiveIncome) * 100 : 0;

  // 6. Fun Money = WHAT IS LEFT OVER after Fixed Bills, Essentials, 10% Emergency Fund, and Goal Pots
  const mStart = startOfMonth(referenceDate);
  const mEnd = endOfMonth(referenceDate);
  const daysInMonth = Math.max(1, differenceInCalendarDays(mEnd, mStart) + 1);
  const incomeAfterPots = Math.max(0, incomeAfterEmergency - goalSavingsAmount);
  const weeklyFunAmount = (incomeAfterPots / daysInMonth) * 7;
  const funAmount = incomeAfterPots;
  const funPercent = effectiveIncome > 0 ? (funAmount / effectiveIncome) * 100 : 0;

  return {
    mandatoryPercent,
    mandatoryAmount: monthlyMandatory,
    baseSavingsPercent,
    baseSavingsAmount,
    goalSavingsPercent,
    goalSavingsAmount,
    funPercent,
    funAmount,
    weeklyFunAmount,
    monthlyIncome: effectiveIncome,
  };
}

// ---- Helpers ----

export interface WeekVariableSpendSummary {
  essentialSpent: number;
  funSpent: number;
  totalSpent: number;
  tripExcessSpent: number;
  daily: { essential: number; fun: number; total: number }[];
  byCategory: Map<string, number>;
  txns: FinanceTransaction[];
}

/**
 * Single source of truth for variable spending in any Monday–Sunday week.
 * Used across Home, Weekly Budget, Spending History, Monday Weekly Review, and Policy Engine.
 */
export function computeWeekVariableSpend(
  txs: FinanceTransaction[],
  categories: FinanceCategory[],
  weekStartInput: Date,
  trips: FinanceTrip[] = [],
  goals: FinanceGoal[] = [],
  convertToBase?: (amount: number, currency: string) => number,
): WeekVariableSpendSummary {
  const ws = startOfWeek(weekStartInput, { weekStartsOn: 1 });
  const we = endOfWeek(ws, { weekStartsOn: 1 });
  const catMap = new Map(categories.map(c => [c.id, c]));
  const essentialCatIds = new Set(
    categories.filter(c => c.is_essential && c.type === 'variable').map(c => c.id),
  );

  let essentialSpent = 0;
  let funSpent = 0;
  let tripExcessSpent = 0;
  const daily = Array.from({ length: 7 }, () => ({ essential: 0, fun: 0, total: 0 }));
  const byCategory = new Map<string, number>();
  const matchedTxns: FinanceTransaction[] = [];

  // Filter out any settlement duplicates (Amazon, weekend-to-Monday clearing, same-day double records)
  const { cleaned: dedupedTxs } = deduplicateTransactions(txs);

  // Compute exact per-transaction spillover for any trip that has exhausted its Trip Fund
  const tripExcessMap =
    trips.length > 0 && goals.length > 0
      ? computeTripOverspendByTxId({
          transactions: dedupedTxs,
          trips,
          goals,
          convertToBase,
          alreadyDeduplicated: true,
        })
      : new Map();

  const weekKey = format(ws, 'yyyy-MM-dd');
  const hasExplicitKiriTxInWeek = dedupedTxs.some(tx => {
    const d = parseUkDate(tx.posted_at);
    if (d < ws || d > we) return false;
    const raw = `${tx.description || ''} ${tx.merchant || ''} ${JSON.stringify((tx as any).raw || '')}`.toLowerCase();
    return raw.includes('kiri') || raw.includes('smyth');
  });
  let fallback21PaybackApplied = false;

  for (const tx of dedupedTxs) {
    const d = parseUkDate(tx.posted_at);
    if (d < ws || d > we) continue;
    if (isTxInAnyTripSpend(tx, trips)) {
      // Trip spend draws from the Trip Fund first. Only once the Trip Fund runs out
      // does the excess portion spill over into Weekly Spending Allowance.
      const excess = tripExcessMap.get(tx.id);
      if (excess && Math.abs(excess.excessAmount) > 0.004) {
        const dayIdx = Math.min(6, Math.max(0, differenceInCalendarDays(d, ws)));
        const catId = tx.category_id || '__uncategorised';
        const amt = Math.abs(baseAmt(tx));
        funSpent += excess.excessAmount;
        tripExcessSpent += excess.excessAmount;
        daily[dayIdx].fun = Math.max(0, daily[dayIdx].fun + excess.excessAmount);
        daily[dayIdx].total = daily[dayIdx].essential + daily[dayIdx].fun;
        byCategory.set(catId, Math.max(0, (byCategory.get(catId) || 0) + excess.excessAmount));
        if (excess.excessAmount > 0) {
          matchedTxns.push({
            ...tx,
            base_amount: -excess.excessAmount,
            is_trip_excess: true,
            trip_excess_name: excess.trip.name,
            original_base_amount: amt,
          } as any);
        }
      }
      continue;
    }

    const rawTxText = `${tx.description || ''} ${tx.merchant || ''} ${JSON.stringify((tx as any).raw || '')}`.toLowerCase().trim();
    const amt = Math.abs(baseAmt(tx));
    const catId = tx.category_id || '__uncategorised';
    const cat = catMap.get(catId);
    const isEssential = essentialCatIds.has(catId);
    const dayIdx = Math.min(6, Math.max(0, differenceInCalendarDays(d, ws)));

    const isExplicitKiri =
      tx.amount > 0 &&
      !tx.is_transfer &&
      (rawTxText.includes('kiri') ||
        rawTxText.includes('smyth') ||
        (tx as any).is_kiri_payback === true);

    const isFallback21WisePayback =
      !hasExplicitKiriTxInWeek &&
      !fallback21PaybackApplied &&
      weekKey === '2026-11-09' &&
      Math.abs(amt - 21) <= 1.25;

    const isKiriOrPeerPayback = isExplicitKiri || isFallback21WisePayback;
    if (isFallback21WisePayback) {
      fallback21PaybackApplied = true;
    }

    if (isKiriOrPeerPayback) {
      if (isEssential) {
        essentialSpent -= amt;
        daily[dayIdx].essential = Math.max(0, daily[dayIdx].essential - amt);
      } else {
        funSpent -= amt;
        daily[dayIdx].fun = Math.max(0, daily[dayIdx].fun - amt);
      }
      daily[dayIdx].total = daily[dayIdx].essential + daily[dayIdx].fun;
      byCategory.set(catId, Math.max(0, (byCategory.get(catId) || 0) - amt));
      continue;
    }

    if (tx.is_transfer || tx.is_reimbursable || tx.transfer_status === 'confirmed' || tx.transfer_status === 'auto_confirmed') continue;
    if (isInternalTransferTx(tx)) continue;
    if ((tx as any).goal_id) continue;
    if ((tx as any).is_travel_spend || (tx as any).trip_id) continue;

    if (cat?.exclude_from_reports) continue;
    if (cat?.type === 'transfer' || cat?.type === 'income') continue;

    const isFixedBill = Boolean(tx.is_fixed || (tx as any).fixed_expense_id || cat?.type === 'fixed');
    const fixedOverage = Number((tx as any).fixed_overage_amount) || 0;
    if (isFixedBill && fixedOverage <= 0) continue;

    if ((tx as any).is_refund && tx.amount > 0) {
      if (isEssential) {
        essentialSpent -= amt;
        daily[dayIdx].essential = Math.max(0, daily[dayIdx].essential - amt);
      } else {
        funSpent -= amt;
        daily[dayIdx].fun = Math.max(0, daily[dayIdx].fun - amt);
      }
      daily[dayIdx].total = daily[dayIdx].essential + daily[dayIdx].fun;
      byCategory.set(catId, Math.max(0, (byCategory.get(catId) || 0) - amt));
      continue;
    }

    if (tx.amount >= 0) continue;
    if (rawTxText.startsWith('from ') || rawTxText.startsWith('received ')) {
      continue;
    }

    const effectiveAmt = isFixedBill ? fixedOverage : amt;

    if (isEssential) {
      essentialSpent += effectiveAmt;
      daily[dayIdx].essential += effectiveAmt;
    } else {
      funSpent += effectiveAmt;
      daily[dayIdx].fun += effectiveAmt;
    }
    daily[dayIdx].total = daily[dayIdx].essential + daily[dayIdx].fun;
    byCategory.set(catId, (byCategory.get(catId) || 0) + effectiveAmt);
    matchedTxns.push(
      isFixedBill
        ? ({
            ...tx,
            base_amount: -effectiveAmt,
            is_fixed_overage: true,
            original_base_amount: amt,
          } as any)
        : tx
    );
  }

  // Cross-bucket refund offset so a payback/refund in one bucket reduces total variable spend even if that bucket is < 0
  if (essentialSpent < 0) {
    funSpent += essentialSpent;
    essentialSpent = 0;
  }
  if (funSpent < 0) {
    essentialSpent += funSpent;
    funSpent = 0;
  }

  essentialSpent = Math.max(0, essentialSpent);
  funSpent = Math.max(0, funSpent);

  return {
    essentialSpent,
    funSpent,
    totalSpent: essentialSpent + funSpent,
    tripExcessSpent: Math.max(0, Math.round(tripExcessSpent * 100) / 100),
    daily,
    byCategory,
    txns: matchedTxns,
  };
}

function computeWeeklyFunSpend(
  txs: FinanceTransaction[],
  categories: FinanceCategory[],
  weekStart: Date,
  _weekEnd?: Date,
  trips: FinanceTrip[] = [],
  goals: FinanceGoal[] = [],
  convertToBase?: (amount: number, currency: string) => number,
): number {
  return computeWeekVariableSpend(txs, categories, weekStart, trips, goals, convertToBase).funSpent;
}

function computeWeeklyEssentialSpend(
  txs: FinanceTransaction[],
  categories: FinanceCategory[],
  weekStart: Date,
  _weekEnd?: Date,
  trips: FinanceTrip[] = [],
  goals: FinanceGoal[] = [],
  convertToBase?: (amount: number, currency: string) => number,
): number {
  return computeWeekVariableSpend(txs, categories, weekStart, trips, goals, convertToBase).essentialSpent;
}

/** Compute rolling average weekly spend over last N complete weeks (ALL non-transfer spend) */
function computeRollingWeeklySpend(
  txs: FinanceTransaction[],
  categories: FinanceCategory[],
  currentWeekStart: Date,
  weeksBack: number = 4,
  trips: FinanceTrip[] = [],
): number {
  const weeklyTotals: number[] = [];
  const { cleaned: dedupedTxs } = deduplicateTransactions(txs);

  for (let w = 1; w <= weeksBack; w++) {
    const ws = startOfWeek(subWeeks(currentWeekStart, w), { weekStartsOn: 1 });
    const we = startOfWeek(subWeeks(currentWeekStart, w - 1), { weekStartsOn: 1 });

    // Skip weeks that overlap a hard-coded exclusion window or a trip window
    if (weekOverlapsExclusion(ws, we)) continue;
    const overlapsTrip = trips.some(t => {
      if (!t.start_date || !t.end_date) return false;
      const ts = parseUkDate(t.start_date);
      const te = parseUkDate(t.end_date);
      return ws < te && we > ts;
    });
    if (overlapsTrip) continue;

    let weekTotal = 0;
    for (const tx of dedupedTxs) {
      if (tx.amount >= 0) continue;
      if (tx.is_transfer || tx.is_reimbursable || tx.transfer_status === 'confirmed' || tx.transfer_status === 'auto_confirmed') continue;
      if (isInternalTransferTx(tx)) continue;
      if ((tx as any).goal_id) continue;
      if ((tx as any).is_travel_spend || (tx as any).trip_id) continue;
      if (isTxInAnyTripSpend(tx, trips)) continue;
      const cat = categories.find(c => c.id === tx.category_id);
      if (cat?.exclude_from_reports) continue;
      if (cat?.type === 'transfer' || cat?.type === 'income') continue;
      const d = parseUkDate(tx.posted_at);
      if (isExcludedSpendDate(d)) continue;
      if (d >= ws && d < we) {
        weekTotal += Math.abs(baseAmt(tx));
      }
    }
    weeklyTotals.push(weekTotal);
  }

  if (weeklyTotals.length === 0) return 0;
  return weeklyTotals.reduce((s, v) => s + v, 0) / weeklyTotals.length;
}

export interface MidMonthPotAdvice {
  verdict: 'great_fit' | 'adjust_weeks' | 'wait_for_payday';
  headline: string;
  reason: string;
  weeksLeftInMonth: number;
  typicalWeeklySpend: number;
  typicalWeeklyCushion: number;
  perWeek: number;
  projectedWeeklyBudget: number;
  expectedWeeklyShortfall: number;
  recommendedWeeks?: number;
  recommendedStartWhen?: 'this_week' | 'next_week';
  suggestMonthlyPayday?: boolean;
}

/**
 * Computes the user's typical weekly variable spending (essentials + fun) over the last 4 normal completed weeks.
 */
export function computeTypicalWeeklyVariableSpend(
  transactions: FinanceTransaction[],
  categories: FinanceCategory[],
  weekTypeMap?: Map<string, WeekType>,
  trips: FinanceTrip[] = [],
  referenceDate: Date = new Date(),
): number {
  const thisWeekStart = startOfWeek(referenceDate, { weekStartsOn: 1 });
  const normalTotals: number[] = [];

  for (let w = 1; w <= 10 && normalTotals.length < 4; w++) {
    const ws = startOfWeek(subWeeks(thisWeekStart, w), { weekStartsOn: 1 });
    const we = endOfWeek(ws, { weekStartsOn: 1 });
    const weekKey = format(ws, 'yyyy-MM-dd');
    const wt = weekTypeMap?.get(weekKey) || 'normal';
    if (wt !== 'normal') continue;
    if (weekOverlapsExclusion(ws, we)) continue;
    const overlapsTrip = trips.some(t => {
      if (!t.start_date || !t.end_date) return false;
      const ts = parseUkDate(t.start_date);
      const te = parseUkDate(t.end_date);
      return ws <= te && we >= ts;
    });
    if (overlapsTrip) continue;

    const spend = computeWeekVariableSpend(transactions, categories, ws, trips);
    const total = spend.essentialSpent + spend.funSpent;
    if (total > 0) {
      normalTotals.push(total);
    }
  }

  if (normalTotals.length === 0) return 0;
  return normalTotals.reduce((s, v) => s + v, 0) / normalTotals.length;
}

/**
 * Evaluates whether a mid-month pot deduction across upcoming weekly budgets is realistic
 * given (1) how many weeks remain before payday and (2) the user's typical weekly spending.
 */
export function evaluateMidMonthPotFeasibility(params: {
  totalAmount: number;
  weeksCount: number;
  startWhen: 'this_week' | 'next_week';
  weeklyBudget: number;
  typicalWeeklySpend: number;
  thisWeekSpentSoFar?: number;
  daysLeftThisWeek?: number;
  fmt: (n: number) => string;
  now?: Date;
}): MidMonthPotAdvice {
  const safeFmt = typeof (params as any).fmt === 'function'
    ? (params as any).fmt
    : typeof (params as any).formatCurrency === 'function'
    ? (params as any).formatCurrency
    : ((n: number) => `£${Math.round(n).toLocaleString()}`);
  const fmt = safeFmt;

  const totalAmount = Number(params.totalAmount || 0);
  const weeksCount = Math.max(1, Number(params.weeksCount ?? (params as any).selectedWeeks ?? 1));
  const startWhen = params.startWhen || 'this_week';
  const weeklyBudget = Number(params.weeklyBudget ?? (params as any).weeklyTotalBudget ?? 0);
  const typicalWeeklySpend = Number(params.typicalWeeklySpend || 0);
  const thisWeekSpentSoFar = Number(params.thisWeekSpentSoFar ?? 0);
  const daysLeftThisWeek = Number(params.daysLeftThisWeek ?? 7);
  const now = params.now || new Date();

  const baseWeekStart = startOfWeek(now, { weekStartsOn: 1 });
  const firstWeek = startWhen === 'next_week' ? addWeeks(baseWeekStart, 1) : baseWeekStart;

  // Gamma pays on the last working day of the month (~28th-31st).
  // Count how many weekly cycles starting from `firstWeek` begin on or before the 27th of the current month.
  const paydayCutoff = new Date(now.getFullYear(), now.getMonth(), 27, 23, 59, 59, 999);
  let weeksLeftInMonth = 0;
  for (let i = 0; i < 6; i++) {
    const wk = addWeeks(baseWeekStart, i);
    if (wk <= paydayCutoff) {
      weeksLeftInMonth++;
    }
  }
  const availableWeeksFromStart = Math.max(
    0,
    startWhen === 'next_week' ? weeksLeftInMonth - 1 : weeksLeftInMonth
  );

  const effectiveTypical = typicalWeeklySpend > 0 ? typicalWeeklySpend : weeklyBudget * 0.78;
  const typicalWeeklyCushion = Math.max(0, weeklyBudget - effectiveTypical);
  // Allow a small mindful flex (~£12/wk) beyond raw cushion before warning of overspend
  const comfortableWeeklyCap = Math.max(10, typicalWeeklyCushion + 12);

  const perWeek = weeksCount > 0 ? totalAmount / weeksCount : totalAmount;
  const projectedWeeklyBudget = Math.max(0, weeklyBudget - perWeek);
  const expectedWeeklyShortfall = Math.max(0, effectiveTypical - projectedWeeklyBudget);

  // Check if this week specifically has enough room left when starting this week
  const thisWeekRemaining = Math.max(0, weeklyBudget - thisWeekSpentSoFar);
  const expectedRestOfWeekSpend = (effectiveTypical / 7) * Math.max(0, daysLeftThisWeek - 1);
  const thisWeekSafeRoom = Math.max(0, thisWeekRemaining - expectedRestOfWeekSpend * 0.75);
  const thisWeekTooTight = startWhen === 'this_week' && perWeek > thisWeekSafeRoom && daysLeftThisWeek < 6;

  // Minimum weeks needed so perWeek <= comfortableWeeklyCap
  const minWeeksForSpend = comfortableWeeklyCap > 0
    ? Math.ceil(totalAmount / comfortableWeeklyCap)
    : 99;

  // 1. Not enough time left in the month OR even spreading across all remaining weeks in the month would cause overspend
  if (
    availableWeeksFromStart <= 0 ||
    minWeeksForSpend > Math.max(weeksLeftInMonth, 1)
  ) {
    const maxAffordableMidMonth = Math.round(comfortableWeeklyCap * Math.max(1, availableWeeksFromStart));
    const reason =
      availableWeeksFromStart <= 0
        ? `Payday is almost here — there aren't enough weeks left in ${format(now, 'MMMM')} to spread ${fmt(totalAmount)} across weekly budgets. Save this for your Monthly Payday split instead.`
        : `You have ${availableWeeksFromStart} week${availableWeeksFromStart === 1 ? '' : 's'} left before payday and typically spend ~${fmt(effectiveTypical)}/wk (out of your ${fmt(weeklyBudget)}/wk budget). Taking ${fmt(totalAmount)} mid-month would leave you ~${fmt(Math.max(1, totalAmount / availableWeeksFromStart - typicalWeeklyCushion))}/wk short of your normal spending${maxAffordableMidMonth >= 20 ? ` (max comfortable mid-month pot right now is ~${fmt(maxAffordableMidMonth)})` : ''}. Save it for your Monthly Payday allocation instead!`;

    return {
      verdict: 'wait_for_payday',
      headline: 'Better to save this for Monthly Payday',
      reason,
      weeksLeftInMonth: availableWeeksFromStart,
      typicalWeeklySpend: effectiveTypical,
      typicalWeeklyCushion,
      perWeek,
      projectedWeeklyBudget,
      expectedWeeklyShortfall,
      suggestMonthlyPayday: true,
    };
  }

  // 2. Fits before payday if we adjust the number of weeks or start week!
  if (weeksCount > availableWeeksFromStart) {
    const perWeekInRemaining = totalAmount / availableWeeksFromStart;
    if (perWeekInRemaining <= comfortableWeeklyCap) {
      return {
        verdict: 'adjust_weeks',
        headline: `Only ${availableWeeksFromStart} week${availableWeeksFromStart === 1 ? '' : 's'} left this month — spread over ${availableWeeksFromStart} wk${availableWeeksFromStart === 1 ? '' : 's'}`,
        reason: `Spreading over ${weeksCount} weeks would spill into next month's pay cycle. You can comfortably fit ${fmt(totalAmount)} into the ${availableWeeksFromStart} week${availableWeeksFromStart === 1 ? '' : 's'} left this month at ${fmt(perWeekInRemaining)}/wk.`,
        weeksLeftInMonth: availableWeeksFromStart,
        typicalWeeklySpend: effectiveTypical,
        typicalWeeklyCushion,
        perWeek,
        projectedWeeklyBudget,
        expectedWeeklyShortfall,
        recommendedWeeks: availableWeeksFromStart,
        recommendedStartWhen: startWhen,
      };
    } else {
      return {
        verdict: 'wait_for_payday',
        headline: 'Not enough weeks left this month — save for Monthly Payday',
        reason: `There ${availableWeeksFromStart === 1 ? 'is only 1 week' : `are only ${availableWeeksFromStart} weeks`} left before payday, and taking ${fmt(perWeekInRemaining)}/wk would push your budget below your typical ${fmt(effectiveTypical)}/wk spend. Best to fund this on Payday!`,
        weeksLeftInMonth: availableWeeksFromStart,
        typicalWeeklySpend: effectiveTypical,
        typicalWeeklyCushion,
        perWeek,
        projectedWeeklyBudget,
        expectedWeeklyShortfall,
        suggestMonthlyPayday: true,
      };
    }
  }

  if (perWeek > comfortableWeeklyCap && minWeeksForSpend <= availableWeeksFromStart) {
    const recPerWeek = totalAmount / minWeeksForSpend;
    return {
      verdict: 'adjust_weeks',
      headline: `Tight at ${fmt(perWeek)}/wk — spread over ${minWeeksForSpend} weeks instead`,
      reason: `Based on your typical spend of ~${fmt(effectiveTypical)}/wk, taking ${fmt(perWeek)}/wk leaves only ${fmt(projectedWeeklyBudget)}/wk and could make you overspend. Spreading over ${minWeeksForSpend} weeks (${fmt(recPerWeek)}/wk) fits your normal habits.`,
      weeksLeftInMonth: availableWeeksFromStart,
      typicalWeeklySpend: effectiveTypical,
      typicalWeeklyCushion,
      perWeek,
      projectedWeeklyBudget,
      expectedWeeklyShortfall,
      recommendedWeeks: minWeeksForSpend,
      recommendedStartWhen: startWhen,
    };
  }

  if (thisWeekTooTight && weeksLeftInMonth - 1 >= weeksCount) {
    return {
      verdict: 'adjust_weeks',
      headline: `This week is already tight — start Next Monday instead`,
      reason: `You only have ${fmt(thisWeekRemaining)} left for the rest of this week. Starting Next Monday gives you a fresh week and still finishes before payday.`,
      weeksLeftInMonth: availableWeeksFromStart,
      typicalWeeklySpend: effectiveTypical,
      typicalWeeklyCushion,
      perWeek,
      projectedWeeklyBudget,
      expectedWeeklyShortfall,
      recommendedWeeks: weeksCount,
      recommendedStartWhen: 'next_week',
    };
  }

  // 3. Great fit!
  return {
    verdict: 'great_fit',
    headline: `Easy mid-month fit (${availableWeeksFromStart} wk${availableWeeksFromStart === 1 ? '' : 's'} left this month)`,
    reason: `You typically spend ~${fmt(effectiveTypical)}/wk out of your ${fmt(weeklyBudget)}/wk budget. Taking ${fmt(perWeek)}/wk for ${weeksCount} week${weeksCount === 1 ? '' : 's'} leaves you ${fmt(projectedWeeklyBudget)}/wk — comfortably within your usual habits.`,
    weeksLeftInMonth: availableWeeksFromStart,
    typicalWeeklySpend: effectiveTypical,
    typicalWeeklyCushion,
    perWeek,
    projectedWeeklyBudget,
    expectedWeeklyShortfall: 0,
  };
}


