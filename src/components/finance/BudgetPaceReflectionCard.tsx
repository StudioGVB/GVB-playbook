import { useMemo } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  Calendar,
  CheckCircle2,
  AlertTriangle,
  TrendingUp,
  TrendingDown,
  Plane,
  PiggyBank,
  Sparkles,
} from 'lucide-react';
import {
  startOfWeek,
  endOfWeek,
  subWeeks,
  addDays,
  startOfMonth,
  endOfMonth,
  subMonths,
  format,
} from 'date-fns';
import type {
  FinanceAccount,
  FinanceCategory,
  FinanceGoal,
  FinanceTransaction,
} from '@/hooks/useFinanceData';
import type { FinanceAssumptions } from '@/hooks/useFinanceAssumptions';
import type { FinanceTrip } from '@/hooks/useFinanceTrips';
import type { WeekType } from '@/hooks/useWeekTypes';
import type { WeeklyBoost } from '@/hooks/useWeeklyBoosts';
import {
  computePolicySnapshot,
  computeWeekVariableSpend,
  getTripInWeek,
  isInternalTransferTx,
} from '@/lib/policyEngine';
import { computeMonthDailyAllowancePlan } from '@/lib/dailyAllowanceEngine';
import { computeTripOverspendByTxId, isTxInAnyTripSpend } from '@/lib/tripEngine';
import { parseCoverMeta } from '@/lib/overspendCover';
import { deduplicateTransactions } from '@/lib/deduplication';
import { baseAmt, formatCurrency, getEffectiveTxMonthDate } from '@/lib/financeUtils';

interface BudgetPaceReflectionCardProps {
  assumptions: FinanceAssumptions | null;
  accounts: FinanceAccount[];
  transactions: FinanceTransaction[];
  categories: FinanceCategory[];
  goals: FinanceGoal[];
  trips: FinanceTrip[];
  boosts: WeeklyBoost[];
  weekTypeMap: Map<string, WeekType>;
  fixedExpensesMonthly: number;
  fixedExpensesMonthlyAll: number;
  convertToBase: (amount: number, currency: string) => number;
  baseCurrency: string;
}

interface WeekRow {
  weekKey: string;
  label: string;
  rangeLabel: string;
  allocated: number;
  spent: number;
  essentialSpent: number;
  funSpent: number;
  diff: number; // allocated - spent (>0 = saved / underspent, <0 = overspent)
  isHoliday: boolean;
  tripName?: string;
  hasData: boolean;
}

interface MonthRow {
  monthKey: string;
  label: string;
  fullLabel: string;
  allocated: number;
  spent: number;
  essentialSpent: number;
  funSpent: number;
  diff: number; // allocated - spent (>0 = saved / underspent, <0 = overspent)
  hasData: boolean;
}

export default function BudgetPaceReflectionCard({
  assumptions,
  accounts,
  transactions,
  categories,
  goals,
  trips,
  boosts,
  weekTypeMap,
  fixedExpensesMonthly,
  fixedExpensesMonthlyAll,
  convertToBase,
  baseCurrency,
}: BudgetPaceReflectionCardProps) {
  const fmt = (n: number) =>
    formatCurrency(n, baseCurrency, { minimumFractionDigits: 0, maximumFractionDigits: 0 });
  const fmtExact = (n: number) =>
    formatCurrency(n, baseCurrency, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const {
    last4Weeks,
    prior3Months,
    currentWeekLive,
    fourWeekTotals,
    threeMonthTotals,
    combinedSummary,
  } = useMemo(() => {
    const now = new Date();
    const currentWeekStart = startOfWeek(now, { weekStartsOn: 1 });
    const { cleaned: dedupedTxs } = deduplicateTransactions(transactions);

    const catMap = new Map(categories.map(c => [c.id, c]));
    const essentialCatIds = new Set(
      categories.filter(c => c.is_essential && c.type === 'variable').map(c => c.id),
    );

    // Canonical Savings Stash for locked closed_weeks budgets
    const stashes = goals.filter(
      g => (g as any).is_stash === true || (g.name || '').toLowerCase().includes('stash'),
    );
    const hasMeta = (g: any) =>
      typeof g.description === 'string' &&
      (g.description.includes('last_settled_week') || g.description.includes('closed_weeks'));
    const stashGoal =
      stashes.find(hasMeta) ||
      stashes.find(g => (g.assigned_amount || 0) > 0) ||
      stashes[0] ||
      null;
    const coverMeta = parseCoverMeta(stashGoal?.description);

    // Boost sum per week_start
    const boostByWeek = new Map<string, number>();
    for (const b of boosts) {
      boostByWeek.set(b.week_start, (boostByWeek.get(b.week_start) || 0) + (Number(b.amount) || 0));
    }

    // Helper to compute a single Mon–Sun week
    const buildWeekRow = (ws: Date, isCurrentInProgress = false): WeekRow => {
      const we = endOfWeek(ws, { weekStartsOn: 1 });
      const weekKey = format(ws, 'yyyy-MM-dd');
      const weekBoost = boostByWeek.get(weekKey) || 0;
      const closedRecord = coverMeta.closed_weeks?.[weekKey];
      const weekTrip = getTripInWeek(ws, trips);

      const spend = computeWeekVariableSpend(
        dedupedTxs,
        categories,
        ws,
        trips,
        goals,
        convertToBase,
      );

      let allocated = 0;
      if (!isCurrentInProgress && closedRecord && closedRecord.totalBudget > 0) {
        allocated = closedRecord.totalBudget;
      } else if (assumptions) {
        try {
          const snap = computePolicySnapshot(
            assumptions,
            accounts,
            dedupedTxs,
            categories,
            goals,
            convertToBase,
            fixedExpensesMonthly,
            weekBoost,
            weekTypeMap,
            trips,
            fixedExpensesMonthlyAll,
            isCurrentInProgress ? now : ws,
          );
          allocated = Math.max(0, snap.weeklyEssentialBudget + snap.weeklyFunBudget);
        } catch {
          allocated = 0;
        }
      }

      const spent = Math.round(spend.totalSpent * 100) / 100;
      const allocRounded = Math.round(allocated * 100) / 100;
      const diff = Math.round((allocRounded - spent) * 100) / 100;
      const sameMonth = ws.getMonth() === we.getMonth();
      const rangeLabel = sameMonth
        ? `${format(ws, 'd')}–${format(we, 'd MMM')}`
        : `${format(ws, 'd MMM')}–${format(we, 'd MMM')}`;

      return {
        weekKey,
        label: format(ws, 'd MMM'),
        rangeLabel,
        allocated: allocRounded,
        spent,
        essentialSpent: Math.round(spend.essentialSpent * 100) / 100,
        funSpent: Math.round(spend.funSpent * 100) / 100,
        diff,
        isHoliday: Boolean(weekTrip),
        tripName: weekTrip?.name,
        hasData: spent > 0 || allocRounded > 0,
      };
    };

    // 1. Current live week (shown as a small pill in header so finished 4 weeks stay apples-to-apples)
    const currentWeekLive = buildWeekRow(currentWeekStart, true);

    // 2. Last 4 completed Mon–Sun weeks (most recent first)
    const last4Weeks: WeekRow[] = [1, 2, 3, 4].map(offset =>
      buildWeekRow(subWeeks(currentWeekStart, offset), false),
    );

    const w4Allocated = last4Weeks.reduce((s, w) => s + w.allocated, 0);
    const w4Spent = last4Weeks.reduce((s, w) => s + w.spent, 0);
    const w4Diff = Math.round((w4Allocated - w4Spent) * 100) / 100;
    const w4UnderCount = last4Weeks.filter(w => w.diff >= -0.01).length;

    // 3. Prior 3 completed calendar months BEFORE the 4-week window (most recent first)
    // ISO-8601 Thursday of the oldest of the 4 weeks determines its dominant month,
    // ensuring zero overlap and zero skipped months regardless of day-of-month.
    const oldest4WeekStart = subWeeks(currentWeekStart, 4);
    const fourWeekDominantMonth = startOfMonth(addDays(oldest4WeekStart, 3));

    const tripExcessMap = computeTripOverspendByTxId({
      transactions: dedupedTxs,
      trips,
      goals,
      convertToBase,
      alreadyDeduplicated: true,
    });

    const isFixedTx = (tx: FinanceTransaction): boolean => {
      if ((tx as any).fixed_expense_id || tx.is_fixed) return true;
      const cat = catMap.get(tx.category_id || '');
      return cat?.type === 'fixed';
    };

    const prior3Months: MonthRow[] = [1, 2, 3].map(monthsBack => {
      const mDate = startOfMonth(subMonths(fourWeekDominantMonth, monthsBack));
      const mEnd = endOfMonth(mDate);
      const monthKey = format(mDate, 'yyyy-MM');

      // Allocated variable spend cap (Essentials + Base Fun + Venture + Extra Income) — matches Monthly Report
      let allocated = 0;
      if (assumptions) {
        try {
          const plan = computeMonthDailyAllowancePlan({
            monthDate: mDate,
            assumptions,
            transactions: dedupedTxs,
            categories,
            goals,
            convertToBase,
            fixedExpensesMonthly: fixedExpensesMonthlyAll,
            weekTypeMap,
            trips,
          });
          allocated = Math.max(0, plan.totalMonthlySpendCap);
        } catch {
          allocated = 0;
        }
      }

      // Actual variable spend (Essentials + Fun + Trip Excess + Fixed Overages - Refunds) — matches Monthly Report
      let essentialSpent = 0;
      let funSpent = 0;
      let monthTxCount = 0;

      for (const tx of dedupedTxs) {
        if (tx.is_reimbursable) continue;
        const d = getEffectiveTxMonthDate(tx, catMap);
        if (d < mDate || d > mEnd) continue;
        monthTxCount++;

        if (
          isInternalTransferTx(tx) ||
          tx.is_transfer ||
          tx.transfer_status === 'confirmed' ||
          tx.transfer_status === 'auto_confirmed'
        ) {
          continue;
        }

        const cat = catMap.get(tx.category_id || '');
        if (cat?.exclude_from_reports) continue;

        if (isTxInAnyTripSpend(tx, trips)) {
          const excess = tripExcessMap.get(tx.id);
          if (excess && Math.abs(excess.excessAmount) > 0.004) {
            funSpent = Math.max(0, funSpent + excess.excessAmount);
          }
          continue;
        }

        if ((tx as any).is_refund && tx.amount > 0) {
          const amt = Math.abs(baseAmt(tx));
          if (essentialCatIds.has(tx.category_id || '')) {
            essentialSpent = Math.max(0, essentialSpent - amt);
          } else {
            funSpent = Math.max(0, funSpent - amt);
          }
          continue;
        }

        if (tx.amount >= 0) continue;
        if ((tx as any).goal_id || (tx as any).is_travel_spend || (tx as any).trip_id) continue;
        if (cat?.type === 'income' || cat?.type === 'transfer') continue;

        const amt = Math.abs(baseAmt(tx));
        if (isFixedTx(tx)) {
          const overage = Number((tx as any).fixed_overage_amount) || 0;
          if (overage > 0) {
            if (essentialCatIds.has(tx.category_id || '')) essentialSpent += overage;
            else funSpent += overage;
          }
          continue;
        }

        if (essentialCatIds.has(tx.category_id || '')) {
          essentialSpent += amt;
        } else {
          funSpent += amt;
        }
      }

      const spent = Math.round((essentialSpent + funSpent) * 100) / 100;
      const allocRounded = Math.round(allocated * 100) / 100;
      const hasData = monthTxCount > 0 && (spent > 0 || allocRounded > 0);
      const diff = hasData ? Math.round((allocRounded - spent) * 100) / 100 : 0;

      return {
        monthKey,
        label: format(mDate, 'MMM yyyy'),
        fullLabel: format(mDate, 'MMMM yyyy'),
        allocated: allocRounded,
        spent,
        essentialSpent: Math.round(essentialSpent * 100) / 100,
        funSpent: Math.round(funSpent * 100) / 100,
        diff,
        hasData,
      };
    });

    const activeMonths = prior3Months.filter(m => m.hasData);
    const m3Allocated = activeMonths.reduce((s, m) => s + m.allocated, 0);
    const m3Spent = activeMonths.reduce((s, m) => s + m.spent, 0);
    const m3Diff = Math.round((m3Allocated - m3Spent) * 100) / 100;
    const m3UnderCount = activeMonths.filter(m => m.diff >= -0.01).length;
    const m3AvgDiff = activeMonths.length > 0 ? m3Diff / activeMonths.length : 0;

    const totalPeriods = last4Weeks.length + activeMonths.length;
    const totalUnderPeriods = w4UnderCount + m3UnderCount;
    const combinedDiff = Math.round((w4Diff + m3Diff) * 100) / 100;
    const combinedAllocated = w4Allocated + m3Allocated;
    const combinedSpent = w4Spent + m3Spent;

    return {
      last4Weeks,
      prior3Months,
      currentWeekLive,
      fourWeekTotals: {
        allocated: w4Allocated,
        spent: w4Spent,
        diff: w4Diff,
        underCount: w4UnderCount,
      },
      threeMonthTotals: {
        allocated: m3Allocated,
        spent: m3Spent,
        diff: m3Diff,
        avgDiff: m3AvgDiff,
        underCount: m3UnderCount,
        activeCount: activeMonths.length,
      },
      combinedSummary: {
        diff: combinedDiff,
        allocated: combinedAllocated,
        spent: combinedSpent,
        totalPeriods,
        totalUnderPeriods,
      },
    };
  }, [
    assumptions,
    accounts,
    transactions,
    categories,
    goals,
    trips,
    boosts,
    weekTypeMap,
    fixedExpensesMonthly,
    fixedExpensesMonthlyAll,
    convertToBase,
  ]);

  if (!assumptions) return null;

  const isConsistentlySaving = combinedSummary.diff >= 20;
  const isConsistentlyOver = combinedSummary.diff <= -20;

  const verdictBadge = isConsistentlySaving
    ? {
        label: `Consistently Saving Extra · +${fmt(combinedSummary.diff)}`,
        cls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
        icon: CheckCircle2,
      }
    : isConsistentlyOver
    ? {
        label: `Trending Over Budget · −${fmt(Math.abs(combinedSummary.diff))}`,
        cls: 'bg-rose-50 text-rose-700 border-rose-200',
        icon: AlertTriangle,
      }
    : {
        label: 'Tracking Right On Budget',
        cls: 'bg-sky-50 text-sky-700 border-sky-200',
        icon: Sparkles,
      };
  const VerdictIcon = verdictBadge.icon;

  return (
    <Card className="rounded-3xl border-slate-200/80 shadow-sm bg-white overflow-hidden">
      <CardHeader className="p-5 sm:p-6 pb-4 border-b border-slate-100">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="p-1.5 rounded-lg bg-emerald-100 text-emerald-700 shrink-0">
                <PiggyBank className="w-4 h-4" />
              </span>
              <CardTitle className="text-base sm:text-lg font-display font-bold text-slate-900">
                Spending vs. Allocated — Recent Pace
              </CardTitle>
              <Badge
                variant="outline"
                className={`text-[11px] font-bold px-2.5 py-0.5 flex items-center gap-1 ${verdictBadge.cls}`}
              >
                <VerdictIcon className="w-3 h-3" />
                {verdictBadge.label}
              </Badge>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Last 4 completed weeks + prior 3 months · shows extra saved (or overspent) vs. your living budget
            </p>
          </div>

          {/* Live in-progress current week pill */}
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200/80 text-xs self-start lg:self-auto shrink-0">
            <span className="w-2 h-2 rounded-full bg-violet-500 animate-pulse" />
            <span className="text-slate-500 font-medium">This week so far:</span>
            <span className="font-display font-bold text-slate-900 tabular-nums">
              {fmtExact(currentWeekLive.spent)}
            </span>
            <span className="text-slate-400">/</span>
            <span className="text-slate-600 font-semibold tabular-nums">
              {fmtExact(currentWeekLive.allocated)}
            </span>
          </div>
        </div>
      </CardHeader>

      <CardContent className="p-5 sm:p-6 space-y-6">
        {/* Top 3-Tile Consistency Summary Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {/* Tile 1: Last 4 Weeks */}
          <div
            className={`p-4 rounded-2xl border ${
              fourWeekTotals.diff >= 0
                ? 'bg-emerald-50/50 border-emerald-200/70'
                : 'bg-rose-50/50 border-rose-200/70'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                Last 4 Weeks Net
              </span>
              <span className="text-[11px] font-semibold text-slate-600">
                {fourWeekTotals.underCount}/4 under
              </span>
            </div>
            <div className="mt-1.5 flex items-baseline gap-1.5">
              <span
                className={`text-xl font-display font-black tabular-nums ${
                  fourWeekTotals.diff >= 0 ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                {fourWeekTotals.diff >= 0
                  ? `+${fmtExact(fourWeekTotals.diff)}`
                  : `−${fmtExact(Math.abs(fourWeekTotals.diff))}`}
              </span>
              <span className="text-[11px] font-medium text-slate-500">
                {fourWeekTotals.diff >= 0 ? 'extra saved' : 'overspent'}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
              Spent <strong>{fmt(fourWeekTotals.spent)}</strong> of {fmt(fourWeekTotals.allocated)} allocated
            </p>
          </div>

          {/* Tile 2: Prior 3 Months */}
          <div
            className={`p-4 rounded-2xl border ${
              threeMonthTotals.diff >= 0
                ? 'bg-emerald-50/50 border-emerald-200/70'
                : 'bg-rose-50/50 border-rose-200/70'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                Prior 3 Months Net
              </span>
              <span className="text-[11px] font-semibold text-slate-600">
                {threeMonthTotals.underCount}/{threeMonthTotals.activeCount} under
              </span>
            </div>
            <div className="mt-1.5 flex items-baseline gap-1.5">
              <span
                className={`text-xl font-display font-black tabular-nums ${
                  threeMonthTotals.diff >= 0 ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                {threeMonthTotals.diff >= 0
                  ? `+${fmt(threeMonthTotals.diff)}`
                  : `−${fmt(Math.abs(threeMonthTotals.diff))}`}
              </span>
              <span className="text-[11px] font-medium text-slate-500">
                ({threeMonthTotals.avgDiff >= 0 ? '+' : '−'}
                {fmt(Math.abs(threeMonthTotals.avgDiff))}/mo avg)
              </span>
            </div>
            <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
              Spent <strong>{fmt(threeMonthTotals.spent)}</strong> of {fmt(threeMonthTotals.allocated)} allocated
            </p>
          </div>

          {/* Tile 3: Combined ~4-Month Verdict */}
          <div className="p-4 rounded-2xl border border-slate-200/80 bg-slate-50/70">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                Combined ~4-Mo Pace
              </span>
              <span className="text-[11px] font-semibold text-violet-700">
                {combinedSummary.totalUnderPeriods}/{combinedSummary.totalPeriods} on target
              </span>
            </div>
            <div className="mt-1.5 flex items-baseline gap-1.5">
              <span
                className={`text-xl font-display font-black tabular-nums ${
                  combinedSummary.diff >= 0 ? 'text-slate-900' : 'text-rose-700'
                }`}
              >
                {combinedSummary.diff >= 0
                  ? `+${fmt(combinedSummary.diff)}`
                  : `−${fmt(Math.abs(combinedSummary.diff))}`}
              </span>
              <span className="text-[11px] font-medium text-slate-500">
                {combinedSummary.diff >= 0 ? 'above plan' : 'over plan'}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 mt-1">
              {combinedSummary.diff >= 0
                ? 'Extra savings on top of scheduled pots'
                : 'Net variable spend above living allowance'}
            </p>
          </div>
        </div>

        {/* Two-Column Breakdown: Last 4 Weeks | Prior 3 Months */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* LEFT: LAST 4 WEEKS */}
          <div className="rounded-2xl border border-slate-200/80 bg-slate-50/40 p-4 sm:p-5 space-y-3.5">
            <div className="flex items-center justify-between border-b border-slate-200/70 pb-2.5">
              <div>
                <h3 className="text-xs font-display font-bold uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-violet-600" />
                  Last 4 Completed Weeks
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Weekly living spend vs. weekly budget
                </p>
              </div>
              <Badge
                variant="outline"
                className={`text-[11px] font-bold tabular-nums ${
                  fourWeekTotals.diff >= 0
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-rose-50 text-rose-700 border-rose-200'
                }`}
              >
                {fourWeekTotals.diff >= 0
                  ? `+${fmtExact(fourWeekTotals.diff)} saved`
                  : `−${fmtExact(Math.abs(fourWeekTotals.diff))} over`}
              </Badge>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {last4Weeks.map((w, idx) => {
                const isUnder = w.diff >= -0.01;
                const maxScale = Math.max(w.allocated, w.spent, 1);
                const spentPct = Math.min(100, (w.spent / maxScale) * 100);
                const allocMarkerPct = Math.min(100, (w.allocated / maxScale) * 100);

                return (
                  <div
                    key={w.weekKey}
                    className={`p-4 rounded-2xl bg-white border shadow-2xs flex flex-col justify-between min-h-[168px] transition-all ${
                      idx === 0
                        ? 'border-violet-200/90 ring-1 ring-violet-100'
                        : 'border-slate-200/80'
                    }`}
                  >
                    {/* Top row: Date + badges */}
                    <div className="flex items-start justify-between gap-1.5">
                      <div className="min-w-0">
                        <span className="text-xs font-display font-bold text-slate-900 block truncate">
                          {w.rangeLabel}
                        </span>
                        {idx === 0 && (
                          <span className="text-[10px] font-semibold text-violet-600">
                            Most recent
                          </span>
                        )}
                      </div>
                      {w.isHoliday && (
                        <Badge
                          variant="outline"
                          className="text-[9px] px-1.5 py-0 bg-sky-50 text-sky-700 border-sky-200 flex items-center gap-0.5 shrink-0"
                          title={w.tripName || 'Holiday week'}
                        >
                          <Plane className="w-2.5 h-2.5" />
                          Trip
                        </Badge>
                      )}
                    </div>

                    {/* Center hero: Saved / Over amount */}
                    <div className="my-2.5">
                      <div
                        className={`text-xl font-display font-black tabular-nums leading-tight flex items-center gap-1 ${
                          isUnder ? 'text-emerald-600' : 'text-rose-600'
                        }`}
                      >
                        {isUnder ? (
                          <TrendingDown className="w-4 h-4 shrink-0" />
                        ) : (
                          <TrendingUp className="w-4 h-4 shrink-0" />
                        )}
                        <span>
                          {isUnder
                            ? `+${fmtExact(Math.abs(w.diff))}`
                            : `−${fmtExact(Math.abs(w.diff))}`}
                        </span>
                      </div>
                      <span
                        className={`text-[10px] font-bold uppercase tracking-wider ${
                          isUnder ? 'text-emerald-700/80' : 'text-rose-700/80'
                        }`}
                      >
                        {isUnder ? 'saved vs budget' : 'over budget'}
                      </span>
                    </div>

                    {/* Bottom: Progress bar + figures */}
                    <div className="space-y-1.5">
                      <div className="relative h-2 rounded-full bg-slate-100 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all ${
                            isUnder ? 'bg-emerald-500' : 'bg-rose-500'
                          }`}
                          style={{ width: `${spentPct}%` }}
                        />
                        {!isUnder && w.allocated > 0 && (
                          <div
                            className="absolute top-0 bottom-0 w-0.5 bg-slate-900/80"
                            style={{ left: `${allocMarkerPct}%` }}
                            title={`Allocated budget: ${fmtExact(w.allocated)}`}
                          />
                        )}
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
                        <span>
                          <strong className="text-slate-800">{fmtExact(w.spent)}</strong> /{' '}
                          {fmtExact(w.allocated)}
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-400 tabular-nums">
                        Ess {fmt(w.essentialSpent)} · Fun {fmt(w.funSpent)}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* RIGHT: PRIOR 3 MONTHS */}
          <div className="rounded-2xl border border-slate-200/80 bg-slate-50/40 p-4 sm:p-5 space-y-3.5">
            <div className="flex items-center justify-between border-b border-slate-200/70 pb-2.5">
              <div>
                <h3 className="text-xs font-display font-bold uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-pink-600" />
                  Prior 3 Months (Monthly View)
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Full-month variable spend vs. monthly allowance
                </p>
              </div>
              <Badge
                variant="outline"
                className={`text-[11px] font-bold tabular-nums ${
                  threeMonthTotals.diff >= 0
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-rose-50 text-rose-700 border-rose-200'
                }`}
              >
                {threeMonthTotals.diff >= 0
                  ? `+${fmt(threeMonthTotals.diff)} saved`
                  : `−${fmt(Math.abs(threeMonthTotals.diff))} over`}
              </Badge>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {prior3Months.map((m, idx) => {
                if (!m.hasData) {
                  return (
                    <div
                      key={m.monthKey}
                      className="p-4 rounded-2xl bg-white/70 border border-dashed border-slate-200 flex flex-col justify-between min-h-[168px] text-xs text-slate-400"
                    >
                      <span className="font-display font-bold text-slate-500">{m.fullLabel}</span>
                      <span className="text-[11px]">No tracked spending data</span>
                    </div>
                  );
                }

                const isUnder = m.diff >= -0.01;
                const maxScale = Math.max(m.allocated, m.spent, 1);
                const spentPct = Math.min(100, (m.spent / maxScale) * 100);
                const allocMarkerPct = Math.min(100, (m.allocated / maxScale) * 100);
                const pctOfBudget = m.allocated > 0 ? Math.round((m.spent / m.allocated) * 100) : 0;

                return (
                  <div
                    key={m.monthKey}
                    className={`p-4 rounded-2xl bg-white border shadow-2xs flex flex-col justify-between min-h-[168px] transition-all ${
                      idx === 0
                        ? 'border-pink-200/90 ring-1 ring-pink-100/80'
                        : 'border-slate-200/80'
                    }`}
                  >
                    {/* Top row: Month + % used */}
                    <div className="flex items-start justify-between gap-1.5">
                      <div className="min-w-0">
                        <span className="text-xs font-display font-bold text-slate-900 block truncate">
                          {m.fullLabel}
                        </span>
                        {idx === 0 && (
                          <span className="text-[10px] font-semibold text-pink-600">
                            Most recent
                          </span>
                        )}
                      </div>
                      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 tabular-nums shrink-0">
                        {pctOfBudget}% used
                      </span>
                    </div>

                    {/* Center hero: Saved / Over */}
                    <div className="my-2.5">
                      <div
                        className={`text-xl font-display font-black tabular-nums leading-tight flex items-center gap-1 ${
                          isUnder ? 'text-emerald-600' : 'text-rose-600'
                        }`}
                      >
                        {isUnder ? (
                          <TrendingDown className="w-4 h-4 shrink-0" />
                        ) : (
                          <TrendingUp className="w-4 h-4 shrink-0" />
                        )}
                        <span>
                          {isUnder
                            ? `+${fmt(Math.abs(m.diff))}`
                            : `−${fmt(Math.abs(m.diff))}`}
                        </span>
                      </div>
                      <span
                        className={`text-[10px] font-bold uppercase tracking-wider ${
                          isUnder ? 'text-emerald-700/80' : 'text-rose-700/80'
                        }`}
                      >
                        {isUnder ? 'saved that month' : 'over allowance'}
                      </span>
                    </div>

                    {/* Bottom: Progress bar + figures */}
                    <div className="space-y-1.5">
                      <div className="relative h-2 rounded-full bg-slate-100 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all ${
                            isUnder ? 'bg-emerald-500' : 'bg-rose-500'
                          }`}
                          style={{ width: `${spentPct}%` }}
                        />
                        {!isUnder && m.allocated > 0 && (
                          <div
                            className="absolute top-0 bottom-0 w-0.5 bg-slate-900/80"
                            style={{ left: `${allocMarkerPct}%` }}
                            title={`Monthly allowance: ${fmt(m.allocated)}`}
                          />
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 tabular-nums">
                        <strong className="text-slate-800">{fmt(m.spent)}</strong> of{' '}
                        {fmt(m.allocated)}
                      </div>
                      <div className="text-[10px] text-slate-400 tabular-nums">
                        Ess {fmt(m.essentialSpent)} · Fun {fmt(m.funSpent)}
                      </div>
                    </div>
                  </div>
                );
              })}

              {/* 4th Square Tile: Overall Consistency Takeaway */}
              <div
                className={`p-4 rounded-2xl border flex flex-col justify-between min-h-[168px] ${
                  combinedSummary.diff >= 20
                    ? 'bg-emerald-50/70 border-emerald-200/80'
                    : combinedSummary.diff <= -20
                    ? 'bg-rose-50/70 border-rose-200/80'
                    : 'bg-white border-slate-200/80'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    Overall Pace
                  </span>
                  <VerdictIcon
                    className={`w-4 h-4 shrink-0 ${
                      combinedSummary.diff >= 20
                        ? 'text-emerald-600'
                        : combinedSummary.diff <= -20
                        ? 'text-rose-600'
                        : 'text-sky-600'
                    }`}
                  />
                </div>
                <div className="my-2">
                  <span
                    className={`text-xl font-display font-black tabular-nums block ${
                      combinedSummary.diff >= 0 ? 'text-emerald-700' : 'text-rose-700'
                    }`}
                  >
                    {combinedSummary.diff >= 0
                      ? `+${fmt(combinedSummary.diff)}`
                      : `−${fmt(Math.abs(combinedSummary.diff))}`}
                  </span>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    {combinedSummary.totalUnderPeriods}/{combinedSummary.totalPeriods} periods under
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 leading-snug">
                  {combinedSummary.diff >= 20
                    ? 'Consistently saving extra on top of scheduled pots.'
                    : combinedSummary.diff <= -20
                    ? 'Variable spend has run above your living allowance.'
                    : 'Spending is matching your living budget closely.'}
                </p>
              </div>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
