import {
  addDays,
  differenceInCalendarDays,
  endOfMonth,
  endOfWeek,
  format,
  getDate,
  getDaysInMonth,
  isSameMonth,
  startOfDay,
  startOfMonth,
  startOfWeek,
} from 'date-fns';
import type { FinanceCategory, FinanceGoal, FinanceTransaction } from '@/hooks/useFinanceData';
import type { FinanceAssumptions } from '@/hooks/useFinanceAssumptions';
import type { FinanceTrip } from '@/hooks/useFinanceTrips';
import type { WeekType } from '@/hooks/useWeekTypes';
import { baseAmt, parseUkDate, getEffectiveTxMonthDate } from './financeUtils';
import { deduplicateTransactions } from './deduplication';
import { computeMonthlyPotSchedule } from './potPacingEngine';
import {
  computeEssentialVariableMonthly,
  computeWeekVariableSpend,
  isInternalTransferTx,
} from './policyEngine';
import { parseCoverMeta } from './overspendCover';
import { getActiveTripOnDate } from './tripEngine';

export interface ExtraIncomeSpreadItem {
  txId: string;
  name: string;
  streamName: string;
  amount: number;
  postedDate: Date;
  dayOfMonth: number;
  remainingDaysInMonth: number;
  dailyBoostAmount: number;
}

export interface VentureWeeklyDepositItem {
  txId: string;
  name: string;
  amount: number;
  postedDate: Date;
  effectiveDate: Date;
}

export interface MonthDailyAllowancePlan {
  monthKey: string;
  monthLabel: string;
  monthStart: Date;
  monthEnd: Date;
  daysInMonth: number;
  gammaMonthlyIncome: number;
  fixedBillsMonthly: number;
  variableEssentialsMonthly: number;
  potSavingsMonthly: number;
  baseFunMonthly: number;
  baseMonthlySpendCap: number; // Variable Essentials + Base Fun Money
  baseDailySpendCap: number;   // BaseSpendCap / daysInMonth
  baseDailyEssential: number;  // VariableEssentials / daysInMonth
  baseDailyFun: number;        // BaseFunMoney / daysInMonth
  ventureIncomeTotalInMonth: number;
  ventureDepositsInMonth: VentureWeeklyDepositItem[];
  extraIncomeTotal: number;    // ElevenLabs / Back Pocket Games / Etsy in this month
  extraIncomeItems: ExtraIncomeSpreadItem[];
  totalMonthlySpendCap: number; // BaseSpendCap + VentureTotal + ExtraIncomeTotal
  /** Array of length daysInMonth (index 0 = day 1 of month) */
  days: Array<{
    date: Date;
    dateKey: string;
    dayOfMonth: number;
    baseDailyCap: number;
    baseDailyEssential: number;
    baseDailyFun: number;
    extraDailyBoost: number; // From ElevenLabs / BPG / Etsy spread over remaining days in month
    totalDailyAllowance: number;
    totalDailyFun: number;
  }>;
}

export interface WeekMonthSegment {
  monthKey: string;
  monthLabel: string;
  shortMonthLabel: string;
  daysCount: number;
  baseDailyCap: number;
  extraDailyAvg: number;
  totalDailyAvg: number;
  segmentBaseAllowance: number;
  segmentExtraDripAllowance: number;
  segmentTotalAllowance: number;
  fixedBillsMonthly: number;
  potSavingsMonthly: number;
  gammaMonthlyIncome: number;
}

export interface WeekAllowanceFromDaysResult {
  weekStart: Date;
  weekEnd: Date;
  weekKey: string;
  isCrossMonthWeek: boolean;
  weeklyEssentialAllowance: number;
  weeklyBaseFunAllowance: number;
  weeklyBaseSpendCap: number;       // 7-day sum of Base Daily Cap (Essentials + Base Fun from Gamma)
  weeklyVentureBoost: number;       // Venture Advisory deposits funding this Mon-Sun week
  weeklyVentureItems: VentureWeeklyDepositItem[];
  queuedVentureForNextWeek: number; // Venture Advisory deposits landed this week, queued for next week
  queuedVentureItems: VentureWeeklyDepositItem[];
  weeklyExtraIncomeDrip: number;    // ElevenLabs / BPG / Etsy daily drips active during this week's 7 days
  weeklyExtraIncomeBoost: number;   // weeklyVentureBoost + weeklyExtraIncomeDrip
  weeklyTotalFunAllowance: number;  // weeklyBaseFunAllowance + weeklyVentureBoost + weeklyExtraIncomeDrip
  weeklyTotalSpendCap: number;      // weeklyEssentialAllowance + weeklyTotalFunAllowance
  /** Number of calendar days (0..7) in this Mon-Sun week covered by a trip */
  tripDaysCount: number;
  /** Number of normal home days (0..7) in this Mon-Sun week */
  homeDaysCount: number;
  /** Living allowance from holiday days that is paused & saved for Savings Stash */
  holidaySavedLivingAllowance: number;
  segments: WeekMonthSegment[];
  activeExtraIncomeItems: ExtraIncomeSpreadItem[];
  days: Array<{
    date: Date;
    dateKey: string;
    monthKey: string;
    isTripDay: boolean;
    baseDailyEssential: number;
    baseDailyFun: number;
    extraDailyBoost: number;
    totalDailyAllowance: number;
  }>;
}

export interface MonthStashSweepSummary {
  sweptToStashTotal: number;
  closedWeeksInMonth: Array<{
    weekKey: string;
    daysInThisMonth: number;
    allowanceInMonth: number;
    spentInMonth: number;
    sweptToStash: number;
  }>;
  activeAndFutureAllowanceInMonth: number;
  activeWeekSpentInMonth: number;
  remainingSpendableInMonth: number;
}

/**
 * Starting with Venture Advisory deposits landing on or after Mon Dec 7, 2026
 * (first deposit: Thu Dec 10, 2026), weekly Venture pay funds the FOLLOWING Monday–Sunday
 * budget week in full so Monday morning always starts with the complete weekly budget.
 * Historical deposits before Dec 7, 2026 keep their original week so past closed weeks never shift.
 */
const VENTURE_NEXT_WEEK_CUTOFF = new Date(2026, 11, 7, 0, 0, 0, 0); // Mon Dec 7, 2026

export function getVentureEffectiveBudgetDate(postedDate: Date): Date {
  const postedDay = startOfDay(postedDate);
  if (postedDay >= VENTURE_NEXT_WEEK_CUTOFF) {
    return addDays(startOfWeek(postedDay, { weekStartsOn: 1 }), 7);
  }
  return postedDay;
}

/**
 * Classifies an income transaction into one of 3 distinct cadences:
 * 1. 'gamma': Base monthly Gamma salary (~£2,400), shifted to Month M+1 if paid on/after the 24th of Month M.
 * 2. 'venture': Weekly Venture Advisory / Batchbase pay (~£70/wk). From Dec 7, 2026 onward, deposits (typically
 *               Thursdays) fund the following Mon–Sun week in full. Prior deposits stay in the week they landed.
 * 3. 'extra': Irregular side income (ElevenLabs, Back Pocket Games, Etsy, etc.), divided across
 *             the remaining days left in the calendar month from the day it lands.
 */
export function classifyIncomeTxForMonth(
  tx: FinanceTransaction,
  catById: Map<string, FinanceCategory>,
): {
  kind: 'gamma' | 'venture' | 'extra';
  streamName: string;
  amount: number;
  rawDate: Date;
  effectiveMonthDate: Date;
} | null {
  if (tx.amount <= 0 || tx.is_reimbursable || (tx as any).is_refund || (tx as any).is_kiri_payback) {
    return null;
  }
  const cat = tx.category_id ? catById.get(tx.category_id) : undefined;
  const isExplicitIncome = cat?.type === 'income';
  if (!isExplicitIncome && isInternalTransferTx(tx)) return null;
  if (cat && cat.type !== 'income') return null;

  const catName = cat?.name?.trim() || '';
  const catLower = catName.toLowerCase();
  const text = `${tx.merchant || ''} ${tx.description || ''}`.toLowerCase();

  // Exclude peer reimbursements / Kiri paybacks
  if (text.includes('kiri') || text.includes('smyth')) return null;

  const amt = Math.abs(baseAmt(tx));
  const rawDate = parseUkDate(tx.posted_at);

  const isGamma =
    ((text.includes('gamma') && (!text.includes('gamma network') || amt >= 500)) ||
      catLower.includes('gamma') ||
      catLower.includes('salary')) &&
    amt >= 1000;

  if (isGamma) {
    // Gamma salary paid on/after the 24th of Month M funds Month M+1 (e.g. paid Nov 30 -> funds December)
    const effectiveMonthDate =
      rawDate.getDate() >= 24
        ? new Date(rawDate.getFullYear(), rawDate.getMonth() + 1, 1, 0, 0, 0, 0)
        : rawDate;
    return {
      kind: 'gamma',
      streamName: 'Gamma Salary',
      amount: amt,
      rawDate,
      effectiveMonthDate,
    };
  }

  // Weekly Venture Advisory (~£70/wk): from Dec 7, 2026 onward, funds the following Mon–Sun week in full
  if (
    text.includes('venture') ||
    text.includes('batchbase') ||
    text.includes('batch base') ||
    text.includes('advisory') ||
    catLower.includes('venture') ||
    catLower.includes('batchbase') ||
    catLower.includes('advisory')
  ) {
    return {
      kind: 'venture',
      streamName: 'Venture Advisory',
      amount: amt,
      rawDate,
      effectiveMonthDate: getVentureEffectiveBudgetDate(rawDate),
    };
  }

  // Irregular / Side Income (ElevenLabs, Back Pocket Games, Etsy): spread across remaining days left in the month
  let streamName = '';
  if (
    text.includes('eleven') ||
    text.includes('11labs') ||
    catLower.includes('eleven')
  ) {
    streamName = 'ElevenLabs';
  } else if (
    text.includes('back pocket') ||
    text.includes('bpg') ||
    catLower.includes('back pocket')
  ) {
    streamName = 'Back Pocket Games';
  } else if (text.includes('etsy') || catLower.includes('etsy')) {
    streamName = 'Etsy';
  } else if (isExplicitIncome && catLower !== 'income') {
    streamName = catName;
  } else {
    return null;
  }

  return {
    kind: 'extra',
    streamName,
    amount: amt,
    rawDate,
    effectiveMonthDate: rawDate,
  };
}

/**
 * Computes the complete daily allowance schedule for a single calendar month M:
 * 1. Gamma Salary (~£2,400, paid on Nov 30th for December)
 * 2. - Fixed Bills (~£1,000)
 * 3. - Variable Essentials (~£300)
 * 4. - Monthly Savings Pots (~£800 scheduled for Month M)
 * 5. = Base Fun Money (~£300)
 * 6. Base Monthly Spend Cap = Variable Essentials + Base Fun Money (~£600)
 * 7. Base Daily Rate = Base Monthly Spend Cap / DaysInMonth(M) (~£600 / 31 = £19.35/day)
 * 8. Other Side Income (ElevenLabs, Back Pocket Games, Etsy) in Month M is divided by
 *    the remaining days left in Month M from the date it lands through the end of Month M.
 * 9. Weekly Venture Advisory (£70/wk) is tracked separately and added directly to the week it lands.
 */
export function computeMonthDailyAllowancePlan(params: {
  monthDate: Date;
  assumptions: FinanceAssumptions;
  transactions: FinanceTransaction[];
  categories: FinanceCategory[];
  goals: FinanceGoal[];
  convertToBase: (amount: number, currency: string) => number;
  fixedExpensesMonthly: number;
  weekTypeMap?: Map<string, WeekType>;
  trips?: FinanceTrip[];
}): MonthDailyAllowancePlan {
  const {
    monthDate,
    assumptions,
    transactions,
    categories,
    goals,
    convertToBase,
    fixedExpensesMonthly,
    weekTypeMap,
    trips = [],
  } = params;

  const mStart = startOfMonth(monthDate);
  const mEnd = endOfMonth(monthDate);
  const monthKey = format(mStart, 'yyyy-MM');
  const monthLabel = format(mStart, 'MMMM yyyy');
  const daysInMonth = getDaysInMonth(mStart);

  const catById = new Map(categories.map(c => [c.id, c]));
  const { cleaned: dedupedTxs } = deduplicateTransactions(transactions);

  // 1. Identify Gamma Salary, Weekly Venture Advisory deposits, and Other Side Income (ElevenLabs/BPG/Etsy)
  const gammaCandidates: Array<{ amount: number; rawDate: Date; txId: string }> = [];
  const allGammaCandidates: Array<{ amount: number; rawDate: Date; txId: string }> = [];
  const ventureDepositsInMonth: VentureWeeklyDepositItem[] = [];
  const extraIncomeItems: ExtraIncomeSpreadItem[] = [];

  for (const tx of dedupedTxs) {
    const info = classifyIncomeTxForMonth(tx, catById);
    if (!info) continue;

    if (info.kind === 'gamma') {
      allGammaCandidates.push({
        amount: info.amount,
        rawDate: info.rawDate,
        txId: tx.id,
      });
      if (info.effectiveMonthDate >= mStart && info.effectiveMonthDate <= mEnd) {
        gammaCandidates.push({
          amount: info.amount,
          rawDate: info.rawDate,
          txId: tx.id,
        });
      }
    } else if (info.kind === 'venture') {
      const effectiveDate = startOfDay(info.effectiveMonthDate);
      if (effectiveDate >= mStart && effectiveDate <= mEnd) {
        ventureDepositsInMonth.push({
          txId: tx.id,
          name: tx.merchant || tx.description || 'Venture Advisory',
          amount: info.amount,
          postedDate: startOfDay(info.rawDate),
          effectiveDate,
        });
      }
    } else if (info.kind === 'extra') {
      if (info.rawDate >= mStart && info.rawDate <= mEnd) {
        const dayOfMonth = Math.max(1, Math.min(daysInMonth, getDate(info.rawDate)));
        const remainingDaysInMonth = Math.max(1, daysInMonth - dayOfMonth + 1);
        const dailyBoostAmount = info.amount / remainingDaysInMonth;
        extraIncomeItems.push({
          txId: tx.id,
          name: tx.merchant || tx.description || info.streamName,
          streamName: info.streamName,
          amount: info.amount,
          postedDate: startOfDay(info.rawDate),
          dayOfMonth,
          remainingDaysInMonth,
          dailyBoostAmount,
        });
      }
    }
  }

  // Pick the primary Gamma paycheck if landed for this month; otherwise use the most recent actual Gamma salary deposit (~£2,400)
  gammaCandidates.sort((a, b) => b.rawDate.getTime() - a.rawDate.getTime());
  allGammaCandidates.sort((a, b) => b.rawDate.getTime() - a.rawDate.getTime());
  const expectedGamma =
    allGammaCandidates.length > 0
      ? allGammaCandidates[0].amount
      : assumptions.expected_monthly_income && assumptions.expected_monthly_income > 0
      ? assumptions.expected_monthly_income
      : 2400;
  const gammaMonthlyIncome =
    gammaCandidates.length > 0 ? gammaCandidates[0].amount : expectedGamma;

  // 2. Fixed Bills for Month M (committed fixed bills + any extra fixed bill overages in Month M)
  const extraFixedInMonth = dedupedTxs.reduce((sum, tx) => {
    const extra = Number((tx as any).extra_fixed_bill_amount) || 0;
    if (extra <= 0) return sum;
    return format(getEffectiveTxMonthDate(tx, categories), 'yyyy-MM') === monthKey ? sum + extra : sum;
  }, 0);
  const fixedBillsMonthly = Math.max(0, (fixedExpensesMonthly || 0) + extraFixedInMonth);

  // 3. Variable Essentials for Month M
  const refForEssentials = isSameMonth(monthDate, new Date()) ? new Date() : mEnd;
  const essentialResult = computeEssentialVariableMonthly(
    dedupedTxs,
    categories,
    weekTypeMap,
    trips,
    startOfWeek(refForEssentials, { weekStartsOn: 1 }),
  );
  const variableEssentialsMonthly = Math.max(
    assumptions.estimated_essential_variable ?? 0,
    essentialResult.monthly,
  );

  // 4. Savings Pots for Month M
  // Check if Month M's Gamma paycheck has already topped up the savings pots (persisted in tx.raw.paycheck_allocation_breakdown
  // or localStorage). Once the pots' `assigned_amount` is incremented on payday, we must lock Month M's pot deduction
  // to that allocated amount so Month M doesn't think the pots need less and dump the difference into Fun Money!
  let persistedPaycheckPotTotal = 0;
  if (gammaCandidates.length > 0) {
    const primaryGammaTx = dedupedTxs.find(t => t.id === gammaCandidates[0].txId);
    const rawSnap = (primaryGammaTx?.raw as any)?.paycheck_allocation_breakdown;
    if (rawSnap && Number(rawSnap.totalGoalAllocations) > 0) {
      persistedPaycheckPotTotal = Number(rawSnap.totalGoalAllocations);
    }
  }

  // CRITICAL: Always anchor the monthly pot schedule to `mStart` (the 1st of Month M) so that
  // Month M's full 30/31-day pot savings requirement is deducted from Month M's £2,400 Gamma salary!
  const potSchedule = computeMonthlyPotSchedule({
    goals,
    transactions: dedupedTxs,
    categories,
    convertToBase,
    referenceDate: mStart,
  });

  let scheduledPotSavings = persistedPaycheckPotTotal;
  if (scheduledPotSavings <= 0) {
    const targetPoint = potSchedule.months.find(m => m.monthKey === monthKey);
    if (targetPoint) {
      scheduledPotSavings = targetPoint.total;
    } else if (potSchedule.months.length > 0 && potSchedule.months[0].monthKey > monthKey) {
      // When next month's paycheck has already landed in the final days of the current month (e.g. Nov 28th for Dec),
      // potSchedule.months has already shifted its first entry to next month (Dec = £846.64).
      // Lock the current month's pot deduction to that active monthly schedule total so the final days of the month
      // never drop potSavingsMonthly to £0.00 or inflate the current week's Safe to Spend!
      scheduledPotSavings = potSchedule.months[0].total;
    } else {
      for (const g of goals) {
        const lower = (g.name || '').trim().toLowerCase();
        if ((g as any).is_stash || (g as any).is_emergency) continue;
        if (lower.includes('stash') || lower.includes('emergency') || lower === 'savings' || lower === 'core savings') {
          continue;
        }
        const plan = potSchedule.getGoalPlanForMonth(g.id, mStart);
        if (plan && !plan.isFutureStart && plan.monthlyAmount > 0) {
          scheduledPotSavings += Math.min(plan.remainingToSaveBase, plan.monthlyAmount);
        }
      }
    }
  }

  // 4b. Emergency Fund: 10% of Gamma Salary goes directly into Emergency Fund each month
  const emergencyFromGammaMonthly = Math.round(gammaMonthlyIncome * 0.10 * 100) / 100;
  const incomeAfterFixedEssentialsAndEmergency = Math.max(
    0,
    gammaMonthlyIncome - fixedBillsMonthly - variableEssentialsMonthly - emergencyFromGammaMonthly,
  );
  const potSavingsMonthly = Math.min(scheduledPotSavings, incomeAfterFixedEssentialsAndEmergency);

  // 5. Fun Money = Gamma - Fixed Bills - Variable Essentials - 10% Emergency Fund - Pot Savings
  const baseFunMonthly = Math.max(0, incomeAfterFixedEssentialsAndEmergency - potSavingsMonthly);

  // 6. Monthly Base Spend Cap on Card = Variable Essentials + Base Fun Money
  const baseMonthlySpendCap = variableEssentialsMonthly + baseFunMonthly;

  // 7. Base Daily Total = Base Spend Cap / DaysInMonth
  const baseDailySpendCap = daysInMonth > 0 ? baseMonthlySpendCap / daysInMonth : 0;
  const baseDailyEssential = daysInMonth > 0 ? variableEssentialsMonthly / daysInMonth : 0;
  const baseDailyFun = daysInMonth > 0 ? baseFunMonthly / daysInMonth : 0;

  // 8. Build day-by-day array with Extra Income (ElevenLabs, BPG, Etsy) distributed across remaining days in the month
  const ventureIncomeTotalInMonth = ventureDepositsInMonth.reduce((sum, item) => sum + item.amount, 0);
  const extraIncomeTotal = extraIncomeItems.reduce((sum, item) => sum + item.amount, 0);
  const days: MonthDailyAllowancePlan['days'] = [];

  for (let d = 1; d <= daysInMonth; d++) {
    const curDate = new Date(mStart.getFullYear(), mStart.getMonth(), d, 0, 0, 0, 0);
    const dateKey = format(curDate, 'yyyy-MM-dd');

    // Sum daily boost from all irregular extra income items (ElevenLabs, BPG, Etsy) that landed on or before day `d` in this month
    let extraDailyBoost = 0;
    for (const item of extraIncomeItems) {
      if (d >= item.dayOfMonth) {
        extraDailyBoost += item.dailyBoostAmount;
      }
    }

    days.push({
      date: curDate,
      dateKey,
      dayOfMonth: d,
      baseDailyCap: baseDailySpendCap,
      baseDailyEssential,
      baseDailyFun,
      extraDailyBoost,
      totalDailyAllowance: baseDailySpendCap + extraDailyBoost,
      totalDailyFun: baseDailyFun + extraDailyBoost,
    });
  }

  return {
    monthKey,
    monthLabel,
    monthStart: mStart,
    monthEnd: mEnd,
    daysInMonth,
    gammaMonthlyIncome,
    fixedBillsMonthly,
    variableEssentialsMonthly,
    potSavingsMonthly,
    baseFunMonthly,
    baseMonthlySpendCap,
    baseDailySpendCap,
    baseDailyEssential,
    baseDailyFun,
    ventureIncomeTotalInMonth,
    ventureDepositsInMonth,
    extraIncomeTotal,
    extraIncomeItems,
    totalMonthlySpendCap: baseMonthlySpendCap + ventureIncomeTotalInMonth + extraIncomeTotal,
    days,
  };
}

/**
 * Computes the 7-day weekly spending allowance (Monday–Sunday) by:
 * 1. Summing the Base Daily Allowance of each of the 7 calendar days (handling split months, e.g. 3d Nov + 4d Dec).
 * 2. Adding any Venture Advisory weekly payment (£70) that landed inside this Mon–Sun week directly to this week.
 * 3. Adding any ElevenLabs / Back Pocket Games / Etsy daily drips active on those 7 days (Amount / RemainingDaysInMonth).
 */
export function computeWeekAllowanceFromDays(params: {
  weekStartInput: Date;
  assumptions: FinanceAssumptions;
  transactions: FinanceTransaction[];
  categories: FinanceCategory[];
  goals: FinanceGoal[];
  convertToBase: (amount: number, currency: string) => number;
  fixedExpensesMonthly: number;
  weekTypeMap?: Map<string, WeekType>;
  trips?: FinanceTrip[];
}): WeekAllowanceFromDaysResult {
  const {
    weekStartInput,
    assumptions,
    transactions,
    categories,
    goals,
    convertToBase,
    fixedExpensesMonthly,
    weekTypeMap,
    trips = [],
  } = params;

  const ws = startOfWeek(weekStartInput, { weekStartsOn: 1 });
  const we = endOfWeek(ws, { weekStartsOn: 1 });
  const weekKey = format(ws, 'yyyy-MM-dd');

  // Cache month plans for the 1 or 2 calendar months touched by this 7-day week
  const monthPlans = new Map<string, MonthDailyAllowancePlan>();
  const getPlan = (d: Date): MonthDailyAllowancePlan => {
    const mKey = format(d, 'yyyy-MM');
    let plan = monthPlans.get(mKey);
    if (!plan) {
      plan = computeMonthDailyAllowancePlan({
        monthDate: d,
        assumptions,
        transactions,
        categories,
        goals,
        convertToBase,
        fixedExpensesMonthly,
        weekTypeMap,
        trips,
      });
      monthPlans.set(mKey, plan);
    }
    return plan;
  };

  let weeklyEssentialAllowance = 0;
  let weeklyBaseFunAllowance = 0;
  let weeklyExtraIncomeDrip = 0;
  let tripDaysCount = 0;
  let holidaySavedLivingAllowance = 0;
  const days: WeekAllowanceFromDaysResult['days'] = [];
  const segmentMap = new Map<
    string,
    {
      monthKey: string;
      monthLabel: string;
      shortMonthLabel: string;
      daysCount: number;
      baseCapSum: number;
      extraSum: number;
      totalSum: number;
      fixedBillsMonthly: number;
      potSavingsMonthly: number;
      gammaMonthlyIncome: number;
    }
  >();
  const activeExtraItemsMap = new Map<string, ExtraIncomeSpreadItem>();

  for (let i = 0; i < 7; i++) {
    const curDate = addDays(ws, i);
    const plan = getPlan(curDate);
    const dayOfMonth = getDate(curDate);
    const isTripDay = getActiveTripOnDate(curDate, trips) !== null;
    const dayEntry = plan.days[dayOfMonth - 1] || {
      date: curDate,
      dateKey: format(curDate, 'yyyy-MM-dd'),
      dayOfMonth,
      baseDailyCap: plan.baseDailySpendCap,
      baseDailyEssential: plan.baseDailyEssential,
      baseDailyFun: plan.baseDailyFun,
      extraDailyBoost: 0,
      totalDailyAllowance: plan.baseDailySpendCap,
      totalDailyFun: plan.baseDailyFun,
    };

    if (isTripDay) {
      tripDaysCount += 1;
    }

    // Vacation days keep their full daily allowance inside Weekly Spending (never paused or hidden).
    // While within your Trip Fund, weekly spending stays untouched and sweeps into Savings Stash
    // once the week finishes; if your Trip Fund runs out while away, excess taps into this allowance.
    weeklyEssentialAllowance += dayEntry.baseDailyEssential;
    weeklyBaseFunAllowance += dayEntry.baseDailyFun;
    weeklyExtraIncomeDrip += dayEntry.extraDailyBoost;

    for (const item of plan.extraIncomeItems) {
      if (dayOfMonth >= item.dayOfMonth) {
        activeExtraItemsMap.set(item.txId, item);
      }
    }

    days.push({
      date: curDate,
      dateKey: dayEntry.dateKey,
      monthKey: plan.monthKey,
      isTripDay,
      baseDailyEssential: dayEntry.baseDailyEssential,
      baseDailyFun: dayEntry.baseDailyFun,
      extraDailyBoost: dayEntry.extraDailyBoost,
      totalDailyAllowance: dayEntry.totalDailyAllowance,
    });

    const existingSeg = segmentMap.get(plan.monthKey);
    const segBaseCap = dayEntry.baseDailyCap;
    const segExtra = dayEntry.extraDailyBoost;
    const segTotal = dayEntry.totalDailyAllowance;
    if (existingSeg) {
      existingSeg.daysCount += 1;
      existingSeg.baseCapSum += segBaseCap;
      existingSeg.extraSum += segExtra;
      existingSeg.totalSum += segTotal;
    } else {
      segmentMap.set(plan.monthKey, {
        monthKey: plan.monthKey,
        monthLabel: plan.monthLabel,
        shortMonthLabel: format(curDate, 'MMM'),
        daysCount: 1,
        baseCapSum: segBaseCap,
        extraSum: segExtra,
        totalSum: segTotal,
        fixedBillsMonthly: plan.fixedBillsMonthly,
        potSavingsMonthly: plan.potSavingsMonthly,
        gammaMonthlyIncome: plan.gammaMonthlyIncome,
      });
    }
  }

  const homeDaysCount = 7 - tripDaysCount;

  // Venture Advisory weekly payments:
  // Deposits on/after Dec 7, 2026 (starting Thu Dec 10) have effectiveDate = next Monday,
  // so they fund the FOLLOWING Mon–Sun week in full from Monday morning.
  const wsStart = startOfDay(ws);
  const weeklyVentureMap = new Map<string, VentureWeeklyDepositItem>();
  for (const plan of monthPlans.values()) {
    for (const vItem of plan.ventureDepositsInMonth) {
      if (vItem.effectiveDate >= wsStart && vItem.effectiveDate <= we) {
        weeklyVentureMap.set(vItem.txId, vItem);
      }
    }
  }
  const weeklyVentureItems = Array.from(weeklyVentureMap.values());
  const weeklyVentureBoost = weeklyVentureItems.reduce((sum, item) => sum + item.amount, 0);

  // Also detect any Venture deposit that physically landed during this Mon–Sun week
  // and is queued to fund NEXT week's budget (so the UI can reassure the user it was captured)
  const catByIdForQueue = new Map(categories.map(c => [c.id, c]));
  const { cleaned: dedupedForQueue } = deduplicateTransactions(transactions);
  const queuedVentureItems: VentureWeeklyDepositItem[] = [];
  for (const tx of dedupedForQueue) {
    const info = classifyIncomeTxForMonth(tx, catByIdForQueue);
    if (!info || info.kind !== 'venture') continue;
    const postedDay = startOfDay(info.rawDate);
    const effectiveDay = startOfDay(info.effectiveMonthDate);
    if (postedDay >= wsStart && postedDay <= we && effectiveDay > we) {
      queuedVentureItems.push({
        txId: tx.id,
        name: tx.merchant || tx.description || 'Venture Advisory',
        amount: info.amount,
        postedDate: postedDay,
        effectiveDate: effectiveDay,
      });
    }
  }
  const queuedVentureForNextWeek = queuedVentureItems.reduce((sum, item) => sum + item.amount, 0);

  const segments: WeekMonthSegment[] = Array.from(segmentMap.values()).map(seg => ({
    monthKey: seg.monthKey,
    monthLabel: seg.monthLabel,
    shortMonthLabel: seg.shortMonthLabel,
    daysCount: seg.daysCount,
    baseDailyCap: seg.daysCount > 0 ? seg.baseCapSum / seg.daysCount : 0,
    extraDailyAvg: seg.daysCount > 0 ? seg.extraSum / seg.daysCount : 0,
    totalDailyAvg: seg.daysCount > 0 ? seg.totalSum / seg.daysCount : 0,
    segmentBaseAllowance: seg.baseCapSum,
    segmentExtraDripAllowance: seg.extraSum,
    segmentTotalAllowance: seg.totalSum,
    fixedBillsMonthly: seg.fixedBillsMonthly,
    potSavingsMonthly: seg.potSavingsMonthly,
    gammaMonthlyIncome: seg.gammaMonthlyIncome,
  }));

  const weeklyBaseSpendCap = weeklyEssentialAllowance + weeklyBaseFunAllowance;
  const weeklyExtraIncomeBoost = weeklyVentureBoost + weeklyExtraIncomeDrip;
  const weeklyTotalFunAllowance = weeklyBaseFunAllowance + weeklyExtraIncomeBoost;
  const weeklyTotalSpendCap = weeklyEssentialAllowance + weeklyTotalFunAllowance;

  return {
    weekStart: ws,
    weekEnd: we,
    weekKey,
    isCrossMonthWeek: segments.length > 1,
    weeklyEssentialAllowance,
    weeklyBaseFunAllowance,
    weeklyBaseSpendCap,
    weeklyVentureBoost,
    weeklyVentureItems,
    queuedVentureForNextWeek,
    queuedVentureItems,
    weeklyExtraIncomeDrip,
    weeklyExtraIncomeBoost,
    weeklyTotalFunAllowance,
    weeklyTotalSpendCap,
    tripDaysCount,
    homeDaysCount,
    holidaySavedLivingAllowance: Math.round(holidaySavedLivingAllowance * 100) / 100,
    segments,
    activeExtraIncomeItems: Array.from(activeExtraItemsMap.values()),
    days,
  };
}

/**
 * Computes how much of a calendar month's spending cap has already been swept into
 * Savings Stash from completed weeks, so that:
 * 1. Past weeks' unspent allowance NEVER shows as "left to spend" in the Monthly total.
 * 2. Remaining spendable money in the month strictly reflects the active week's remaining allowance
 *    (for the days of the active week that fall in this month) plus any future weeks' days in this month.
 */
export function computeMonthStashSweepSummary(params: {
  monthPlan: MonthDailyAllowancePlan;
  transactions: FinanceTransaction[];
  categories: FinanceCategory[];
  goals: FinanceGoal[];
  trips?: FinanceTrip[];
  convertToBase?: (amount: number, currency: string) => number;
  today?: Date;
}): MonthStashSweepSummary {
  const {
    monthPlan,
    transactions,
    categories,
    goals,
    trips = [],
    convertToBase,
    today = new Date(),
  } = params;

  const currentWeekStart = startOfWeek(today, { weekStartsOn: 1 });
  const stashes = goals.filter(
    g => (g as any).is_stash === true || (g.name || '').toLowerCase().includes('stash'),
  );
  const stashGoal = stashes.find(g => (g.assigned_amount || 0) > 0) || stashes[0] || null;
  const stashMeta = parseCoverMeta((stashGoal as any)?.description);

  // Group all days in this month by their Monday weekStart key
  const daysByWeek = new Map<string, { weekStart: Date; weekEnd: Date; days: MonthDailyAllowancePlan['days'] }>();
  for (const dayObj of monthPlan.days) {
    const ws = startOfWeek(dayObj.date, { weekStartsOn: 1 });
    const we = endOfWeek(ws, { weekStartsOn: 1 });
    const wkKey = format(ws, 'yyyy-MM-dd');
    const existing = daysByWeek.get(wkKey);
    if (existing) {
      existing.days.push(dayObj);
    } else {
      daysByWeek.set(wkKey, { weekStart: ws, weekEnd: we, days: [dayObj] });
    }
  }

  let sweptToStashTotal = 0;
  let activeAndFutureAllowanceInMonth = 0;
  let activeWeekSpentInMonth = 0;
  let remainingSpendableInMonth = 0;
  const closedWeeksInMonth: MonthStashSweepSummary['closedWeeksInMonth'] = [];

  for (const [wkKey, grp] of daysByWeek.entries()) {
    // Include any Venture Advisory deposits whose effective budget date falls in this week portion of the month
    const ventureInThisWeekPortion = monthPlan.ventureDepositsInMonth
      .filter(v => grp.days.some(d => format(d.date, 'yyyy-MM-dd') === format(v.effectiveDate, 'yyyy-MM-dd')))
      .reduce((s, v) => s + v.amount, 0);

    const allowanceInMonth =
      grp.days.reduce((s, d) => s + d.totalDailyAllowance, 0) + ventureInThisWeekPortion;
    const isPastClosedWeek = grp.weekStart < currentWeekStart;
    const isActiveWeek = format(grp.weekStart, 'yyyy-MM-dd') === format(currentWeekStart, 'yyyy-MM-dd');

    if (isPastClosedWeek) {
      const weekSummary = computeWeekVariableSpend(transactions, categories, grp.weekStart, trips, goals, convertToBase);
      const closedRecord = stashMeta.closed_weeks?.[wkKey];
      const fractionOfWeekInMonth = grp.days.length / 7;

      const spentInMonth = grp.days.reduce((sum, d) => {
        const dayIdx = Math.min(6, Math.max(0, differenceInCalendarDays(d.date, grp.weekStart)));
        return sum + (weekSummary.daily[dayIdx]?.total || 0);
      }, 0);

      let sweptForMonthPortion = Math.max(0, allowanceInMonth - spentInMonth);
      if (closedRecord && typeof closedRecord.netDifference === 'number' && closedRecord.netDifference > 0) {
        if (grp.days.length === 7) {
          sweptForMonthPortion = Math.max(0, closedRecord.netDifference);
        } else {
          sweptForMonthPortion = Math.max(0, closedRecord.netDifference * fractionOfWeekInMonth);
        }
      }

      sweptToStashTotal += sweptForMonthPortion;
      closedWeeksInMonth.push({
        weekKey: wkKey,
        daysInThisMonth: grp.days.length,
        allowanceInMonth,
        spentInMonth,
        sweptToStash: sweptForMonthPortion,
      });
    } else if (isActiveWeek) {
      activeAndFutureAllowanceInMonth += allowanceInMonth;
      const weekSummary = computeWeekVariableSpend(transactions, categories, grp.weekStart, trips, goals, convertToBase);
      activeWeekSpentInMonth = grp.days.reduce((sum, d) => {
        const dayIdx = Math.min(6, Math.max(0, differenceInCalendarDays(d.date, grp.weekStart)));
        return sum + (weekSummary.daily[dayIdx]?.total || 0);
      }, 0);
      // In the active week, remaining spendable for this month's portion is clamped to >= 0
      // so an overspend in the active week doesn't create negative remaining spendable
      remainingSpendableInMonth += Math.max(0, allowanceInMonth - activeWeekSpentInMonth);
    } else {
      // Future week in this month
      activeAndFutureAllowanceInMonth += allowanceInMonth;
      remainingSpendableInMonth += allowanceInMonth;
    }
  }

  return {
    sweptToStashTotal,
    closedWeeksInMonth,
    activeAndFutureAllowanceInMonth,
    activeWeekSpentInMonth,
    remainingSpendableInMonth,
  };
}
