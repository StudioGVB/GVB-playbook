import { useMemo, useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import {
  Plane,
  Calendar as CalendarIcon,
  Sun,
  ArrowRight,
  BarChart3,
  Plus,
  Palmtree,
  Snowflake,
  RefreshCw,
  AlertTriangle,
  PiggyBank,
  Link2,
  Receipt,
  LayoutDashboard,
  ChevronDown,
  ChevronUp,
  X,
  TrendingDown,
  TrendingUp,
  Wallet,
  Sparkles,
  Flame,
  Gauge,
} from 'lucide-react';
import { format, isSameDay, startOfWeek } from 'date-fns';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import type { FinanceTrip } from '@/hooks/useFinanceTrips';
import { useFinanceData, type FinanceTransaction, type FinanceGoal, type FinanceCategory } from '@/hooks/useFinanceData';
import { useFinanceTrips } from '@/hooks/useFinanceTrips';
import { useFinanceAssumptions } from '@/hooks/useFinanceAssumptions';
import { useFixedExpenses } from '@/hooks/useFixedExpenses';
import { useWeeklyBoosts } from '@/hooks/useWeeklyBoosts';
import { useWeekTypes } from '@/hooks/useWeekTypes';
import { formatCurrency } from '@/lib/financeUtils';
import { deduplicateTransactions } from '@/lib/deduplication';
import { computePolicySnapshot, computeWeekVariableSpend } from '@/lib/policyEngine';
import { computeTripPoolStats, computeTripPacingAdvice, parseLocalDateOnly, parseTripScheduleMeta } from '@/lib/tripEngine';
import { TripCategoryBreakdown } from '@/components/finance/TripCategoryBreakdown';
import { LogTripExpenseDialog } from '@/components/finance/LogTripExpenseDialog';
import { TripTransactionsList } from '@/components/finance/TripTransactionsList';

interface TravelHomeProps {
  trip: FinanceTrip;
  goal: FinanceGoal | null;
  transactions: FinanceTransaction[];
  categories?: FinanceCategory[];
  onExitToBudget: () => void;
  currency?: string;
}

export function TravelHome({
  trip,
  goal,
  transactions,
  categories = [],
  onExitToBudget,
  currency,
}: TravelHomeProps) {
  const navigate = useNavigate();
  const finance = useFinanceData();
  const { trips } = useFinanceTrips();
  const { assumptions } = useFinanceAssumptions();
  const { monthlyTotalInternal: fixedExpensesMonthly, monthlyTotal: fixedExpensesMonthlyAll } = useFixedExpenses();
  const { totalBoostThisWeek } = useWeeklyBoosts();
  const { weekTypeMap: wtMap } = useWeekTypes();
  const effectiveCurrency = currency || finance.settings?.base_currency || 'GBP';
  const fmt = (n: number) => formatCurrency(n, effectiveCurrency);

  const [syncingBanks, setSyncingBanks] = useState(false);
  const [selectedDayFilter, setSelectedDayFilter] = useState<Date | null>(null);
  const [showAllDays, setShowAllDays] = useState(false);
  const [topUpOpen, setTopUpOpen] = useState(false);
  const [topUpAmount, setTopUpAmount] = useState('');
  const [toppingUp, setToppingUp] = useState(false);

  const scheduleMeta = useMemo(() => parseTripScheduleMeta(trip.notes), [trip.notes]);

  const isWinterTheme = useMemo(() => {
    const text = (trip.name + ' ' + (scheduleMeta.user_notes || '')).toLowerCase();
    return /winter|snow|ski|alps|iceland|lapland|chamonix|zermatt/i.test(text);
  }, [trip.name, scheduleMeta.user_notes]);

  const dedupedTransactions = useMemo(
    () => deduplicateTransactions(transactions).cleaned,
    [transactions],
  );

  const stats = useMemo(
    () =>
      computeTripPoolStats({
        trip,
        goal,
        transactions: dedupedTransactions,
        allTrips: trips,
        convertToBase: finance.convertToBase,
      }),
    [trip, goal, dedupedTransactions, trips, finance.convertToBase],
  );

  // Live Weekly Spending Allowance (stays on standby while away; backs up trip excess if Trip Fund runs out)
  const weeklyAllowanceInfo = useMemo(() => {
    if (!assumptions) return null;
    const now = new Date();
    const weekStart = startOfWeek(now, { weekStartsOn: 1 });
    try {
      const snap = computePolicySnapshot(
        assumptions,
        finance.accounts,
        dedupedTransactions,
        categories.length > 0 ? categories : finance.categories,
        finance.goals,
        finance.convertToBase,
        fixedExpensesMonthly,
        totalBoostThisWeek,
        typeof wtMap === 'function' ? wtMap() : wtMap,
        trips,
        fixedExpensesMonthlyAll,
        now,
      );
      const weekSpend = computeWeekVariableSpend(
        dedupedTransactions,
        categories.length > 0 ? categories : finance.categories,
        weekStart,
        trips,
        finance.goals,
        finance.convertToBase,
      );
      const totalBudget = Math.round((snap.weeklyEssentialBudget + snap.weeklyFunBudget) * 100) / 100;
      const totalSpent = Math.round(weekSpend.totalSpent * 100) / 100;
      const remaining = Math.round((totalBudget - totalSpent) * 100) / 100;
      return {
        totalBudget,
        totalSpent,
        remaining,
        tripExcessSpent: weekSpend.tripExcessSpent,
        pctUsed: totalBudget > 0 ? Math.min(100, Math.max(0, (totalSpent / totalBudget) * 100)) : 0,
      };
    } catch {
      return null;
    }
  }, [
    assumptions,
    finance.accounts,
    dedupedTransactions,
    categories,
    finance.categories,
    finance.goals,
    finance.convertToBase,
    fixedExpensesMonthly,
    fixedExpensesMonthlyAll,
    totalBoostThisWeek,
    wtMap,
    trips,
  ]);

  const pacingAdvice = useMemo(
    () =>
      computeTripPacingAdvice({
        stats,
        weeklyBackupRemaining: Math.max(0, weeklyAllowanceInfo?.remaining ?? 0),
        fmt,
      }),
    [stats, weeklyAllowanceInfo?.remaining, effectiveCurrency],
  );

  const stashGoal = useMemo(() => {
    const stashes = finance.goals.filter(
      g => (g as any).is_stash === true || (g.name || '').toLowerCase().includes('stash'),
    );
    const hasMeta = (g: any) =>
      typeof g.description === 'string' &&
      (g.description.includes('last_settled_week') || g.description.includes('closed_weeks'));
    return (
      stashes.find(hasMeta) ||
      stashes.find(g => (g.assigned_amount || 0) > 0) ||
      stashes.find(g => g.currency === effectiveCurrency) ||
      stashes[0] ||
      null
    );
  }, [finance.goals, effectiveCurrency]);
  const stashBalanceBase = stashGoal
    ? finance.convertToBase(stashGoal.assigned_amount || 0, stashGoal.currency || effectiveCurrency)
    : 0;

  const startLocal = parseLocalDateOnly(trip.start_date);
  const endLocal = parseLocalDateOnly(trip.end_date);

  const handleSyncBanks = async () => {
    setSyncingBanks(true);
    try {
      const tasks: Promise<any>[] = [];
      if (finance.syncUpTransactions && finance.accounts.some(a => a.provider === 'up')) {
        tasks.push(finance.syncUpTransactions({ skipAutoCategorize: true }));
      }
      if (finance.syncWiseTransactions && finance.accounts.some(a => a.provider === 'wise')) {
        tasks.push(finance.syncWiseTransactions(undefined, { skipAutoCategorize: true }));
      }
      if (finance.syncMonzoTransactions && finance.accounts.some(a => a.provider === 'monzo')) {
        tasks.push(finance.syncMonzoTransactions(undefined, { skipAutoCategorize: true }));
      }
      await Promise.allSettled(tasks);
      await finance.categorizeTransactions();
      await finance.refetch();
      toast.success('Banks synced! Holiday spend updated.');
    } catch (err) {
      console.error('Holiday bank sync error:', err);
      toast.error('Failed to sync banks. Please try again.');
    } finally {
      setSyncingBanks(false);
    }
  };

  const handleTopUpFromStash = async () => {
    if (!goal || !stashGoal) return;
    const val = parseFloat(topUpAmount);
    if (isNaN(val) || val <= 0) {
      toast.error('Enter an amount to move');
      return;
    }
    if (val > stashBalanceBase + 0.01) {
      toast.error(`Only ${fmt(stashBalanceBase)} available in ${stashGoal.name}`);
      return;
    }
    setToppingUp(true);
    try {
      const stashRate = finance.convertToBase(1, stashGoal.currency || effectiveCurrency) || 1;
      const goalRate = finance.convertToBase(1, goal.currency || effectiveCurrency) || 1;
      const deductStashNative = Math.round((val / stashRate) * 100) / 100;
      const addGoalNative = Math.round((val / goalRate) * 100) / 100;

      const results = await Promise.all([
        finance.updateGoal(stashGoal.id, {
          assigned_amount: Math.max(0, Math.round(((stashGoal.assigned_amount || 0) - deductStashNative) * 100) / 100),
        } as any),
        finance.updateGoal(goal.id, {
          assigned_amount: Math.round(((goal.assigned_amount || 0) + addGoalNative) * 100) / 100,
        } as any),
      ]);
      if (results.some(ok => !ok)) {
        toast.error('Could not complete transfer — please refresh and check balances.');
        return;
      }
      toast.success(`Moved ${fmt(val)} from ${stashGoal.name} → ${goal.name}`);
      setTopUpAmount('');
      setTopUpOpen(false);
    } finally {
      setToppingUp(false);
    }
  };

  // For long trips (> 8 days), show a focused 7-day window around today until expanded
  const visibleDays = useMemo(() => {
    if (showAllDays || stats.dailyBreakdown.length <= 8) return stats.dailyBreakdown;
    const todayIdx = stats.dailyBreakdown.findIndex(d => d.isToday);
    const center = todayIdx >= 0 ? todayIdx : 0;
    const startIdx = Math.max(0, Math.min(stats.dailyBreakdown.length - 7, center - 3));
    return stats.dailyBreakdown.slice(startIdx, startIdx + 7);
  }, [stats.dailyBreakdown, showAllDays]);

  const isTodayOver = Boolean(goal) && stats.todayLeft < -0.005;
  const isPoolOver = Boolean(goal) && stats.poolRemaining < -0.005;
  const isPoolDepleted = Boolean(goal && stats.totalFundedBudget > 0 && stats.poolRemaining <= 0.005);
  const isHeroWarning = isTodayOver || isPoolDepleted;
  const canTopUp = Boolean(goal && stashGoal && stashBalanceBase > 0);
  const projectedDiff = goal ? stats.projectedTotalEnd - stats.totalFundedBudget : 0;

  return (
    <div className="space-y-4 sm:space-y-5 max-w-5xl mx-auto pb-8">
      {/* ═══ COMPACT SINGLE-ROW HEADER ═══ */}
      <div className="flex items-start sm:items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-sky-500/15 border border-sky-200/80 flex items-center justify-center shrink-0 text-sky-600">
            {isWinterTheme ? (
              <Snowflake className="w-4 h-4 sm:w-5 sm:h-5" />
            ) : (
              <Palmtree className="w-4 h-4 sm:w-5 sm:h-5" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <h1 className="text-lg sm:text-2xl font-black tracking-tight text-slate-900 dark:text-foreground truncate">
                {trip.name}
              </h1>
              <span className="rounded-full bg-sky-100 text-sky-700 px-2 py-0.5 text-[10px] font-bold shrink-0">
                Day {stats.dayIndex}/{stats.totalDays}
              </span>
            </div>
            <p className="text-[11px] sm:text-xs text-slate-500 flex items-center gap-1 mt-0.5 truncate">
              <CalendarIcon className="w-3 h-3 shrink-0 text-sky-500" />
              <span>
                {startLocal && format(startLocal, 'd MMM')}
                {scheduleMeta.start_time ? ` (${scheduleMeta.start_time})` : ''}
                {' – '}
                {endLocal && format(endLocal, 'd MMM')}
                {scheduleMeta.end_time ? ` (${scheduleMeta.end_time})` : ''}
              </span>
              <span className="text-slate-300">·</span>
              <span>
                {stats.daysRemaining}d left
              </span>
              {stats.excludedDaysCount > 0 && (
                <>
                  <span className="text-slate-300 hidden sm:inline">·</span>
                  <span className="hidden sm:inline text-slate-400">
                    {stats.excludedDaysCount} home
                  </span>
                </>
              )}
              {goal && (
                <>
                  <span className="text-slate-300 hidden sm:inline">·</span>
                  <span className="truncate hidden sm:inline text-sky-700 font-medium">{goal.name}</span>
                </>
              )}
            </p>
          </div>
        </div>

        {/* Sleek compact pill controls */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleSyncBanks}
            disabled={syncingBanks}
            className="h-8 px-2.5 sm:px-3 rounded-xl bg-white dark:bg-card border border-slate-200/90 shadow-2xs inline-flex items-center gap-1.5 text-[11px] sm:text-xs font-bold text-sky-700 hover:bg-sky-50 active:scale-95 transition-all disabled:opacity-50 cursor-pointer"
            title="Sync latest transactions from Monzo, Wise & Up"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncingBanks ? 'animate-spin' : ''}`} />
            <span>{syncingBanks ? 'Syncing' : 'Sync'}</span>
          </button>
          <button
            type="button"
            onClick={onExitToBudget}
            className="h-8 px-2.5 sm:px-3 rounded-xl bg-white dark:bg-card border border-slate-200/90 shadow-2xs inline-flex items-center gap-1 text-[11px] sm:text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-50 active:scale-95 transition-all cursor-pointer"
            title="Switch to normal Home dashboard"
          >
            <span className="hidden sm:inline">Normal</span>
            <span className="sm:hidden">Home</span>
            <ArrowRight className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Warning banner if no pool is linked yet */}
      {!goal && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50/90 p-3.5 flex items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <p className="text-xs text-amber-900 leading-snug">
              No holiday pool linked to <strong>{trip.name}</strong> — spending is tracked here and counts against your Weekly Budget until you link a pool.
            </p>
          </div>
          <Button
            size="sm"
            onClick={() => navigate(`/travel/trips?trip=${trip.id}`)}
            className="gap-1 text-xs bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-xl h-8 px-3 shrink-0"
          >
            <Link2 className="w-3.5 h-3.5" /> Link
          </Button>
        </div>
      )}

      {/* ═══ HERO CARD: TODAY'S BUDGET + QUICK ACTIONS ═══ */}
      <div
        className={`relative overflow-hidden rounded-3xl p-4 sm:p-6 text-white shadow-md ${
          isHeroWarning
            ? 'bg-gradient-to-br from-amber-500 via-orange-500 to-amber-600'
            : 'bg-gradient-to-br from-sky-500 via-sky-600 to-blue-600'
        }`}
      >
        {/* Subtle single corner accent silhouette */}
        <div className="pointer-events-none select-none absolute -top-6 -right-6 opacity-[0.12]">
          {isWinterTheme ? (
            <Snowflake className="w-36 h-36 sm:w-44 sm:h-44" />
          ) : (
            <Plane className="w-36 h-36 sm:w-44 sm:h-44 rotate-12" />
          )}
        </div>

        <div className="relative z-10">
          {/* Top Eyebrow Row */}
          <div className="flex items-center justify-between gap-2 mb-2">
            <span className="text-[10px] sm:text-xs font-bold uppercase tracking-widest text-white/85 flex items-center gap-1.5">
              <Sun className="w-3.5 h-3.5" />{' '}
              {isPoolDepleted
                ? weeklyAllowanceInfo && weeklyAllowanceInfo.remaining > 0
                  ? 'Weekly Backup Active'
                  : 'Trip Fund Empty'
                : "Today's Holiday Budget"}
            </span>
            {goal && (
              <span className="rounded-full bg-white/15 backdrop-blur-xs px-2.5 py-0.5 text-[10px] font-bold text-white/95 truncate max-w-[160px]">
                Auto · {goal.name}
              </span>
            )}
          </div>

          {/* Primary Figure */}
          {goal ? (
            <>
              <div className="flex items-baseline gap-2 flex-wrap">
                <span className="text-4xl sm:text-5xl font-black tabular-nums tracking-tight leading-none">
                  {isPoolDepleted && weeklyAllowanceInfo && weeklyAllowanceInfo.remaining > 0
                    ? fmt(weeklyAllowanceInfo.remaining)
                    : isPoolOver
                      ? `−${fmt(stats.overspentAmount)}`
                      : isTodayOver
                        ? `−${fmt(Math.abs(stats.todayLeft))}`
                        : fmt(stats.todayLeft)}
                </span>
                <span className="text-xs sm:text-sm font-semibold text-white/85">
                  {isPoolDepleted && weeklyAllowanceInfo && weeklyAllowanceInfo.remaining > 0
                    ? 'weekly backup left'
                    : isPoolOver
                      ? 'over trip fund'
                      : isTodayOver
                        ? 'over today’s pace'
                        : 'left for today'}
                </span>
              </div>

              {/* Clean Translucent Progress Bar */}
              <div className="mt-3.5 space-y-1.5">
                <div className="h-2 w-full rounded-full bg-white/25 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-white transition-all duration-300"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.max(
                          0,
                          isPoolDepleted && weeklyAllowanceInfo
                            ? weeklyAllowanceInfo.pctUsed
                            : stats.todayPctUsed,
                        ),
                      )}%`,
                    }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] sm:text-xs text-white/85 font-medium tabular-nums gap-2">
                  <span>
                    {isPoolDepleted && weeklyAllowanceInfo && weeklyAllowanceInfo.remaining > 0 ? (
                      stats.overspentAmount > 0.01 ? (
                        <>
                          Trip Fund empty · <strong className="text-white">{fmt(stats.overspentAmount)}</strong> excess tapping weekly allowance
                        </>
                      ) : (
                        <>
                          Trip Fund at £0 · next trip spend taps weekly allowance
                        </>
                      )
                    ) : isPoolOver ? (
                      <>
                        Trip Fund & weekly backup exhausted · Stash covers excess
                      </>
                    ) : (
                      <>
                        Spent <strong className="text-white">{fmt(stats.spentToday)}</strong> of {fmt(stats.dailyBudgetForToday)}
                      </>
                    )}
                  </span>
                  <span className="shrink-0">
                    {isPoolOver ? `−${fmt(stats.overspentAmount)} pool` : `${fmt(stats.poolRemainingClamped)} left`}
                  </span>
                </div>
              </div>
            </>
          ) : (
            <div className="mt-1">
              <div className="flex items-baseline gap-2 flex-wrap">
                <span className="text-4xl sm:text-5xl font-black tabular-nums tracking-tight leading-none">
                  {fmt(stats.spentToday)}
                </span>
                <span className="text-xs sm:text-sm font-semibold text-white/85">spent today</span>
              </div>
              <p className="text-xs text-white/80 mt-2">
                {fmt(stats.totalSpent)} spent across this trip so far.
              </p>
            </div>
          )}

          {/* Thumb-Friendly Action Row */}
          <div className="grid grid-cols-2 gap-2 mt-4 pt-3.5 border-t border-white/15">
            <LogTripExpenseDialog
              tripId={trip.id}
              tripName={trip.name}
              categories={categories}
              trigger={
                <Button
                  size="sm"
                  className={`w-full h-10 rounded-xl font-bold text-xs sm:text-sm gap-1.5 shadow-xs ${
                    isHeroWarning
                      ? 'bg-white text-orange-600 hover:bg-orange-50'
                      : 'bg-white text-sky-700 hover:bg-sky-50'
                  }`}
                >
                  <Plus className="w-4 h-4 shrink-0" />
                  <span className="truncate">Log Cash / Split</span>
                </Button>
              }
            />

            {canTopUp ? (
              <Button
                size="sm"
                type="button"
                onClick={() => setTopUpOpen(true)}
                className="w-full h-10 rounded-xl bg-white/15 hover:bg-white/25 text-white border border-white/25 font-bold text-xs sm:text-sm gap-1.5 backdrop-blur-xs"
              >
                <PiggyBank className="w-4 h-4 shrink-0" />
                <span className="truncate">Top Up Pool</span>
              </Button>
            ) : (
              <Button
                size="sm"
                type="button"
                onClick={() => navigate(`/travel/trips?trip=${trip.id}`)}
                className="w-full h-10 rounded-xl bg-white/15 hover:bg-white/25 text-white border border-white/25 font-bold text-xs sm:text-sm gap-1.5 backdrop-blur-xs"
              >
                <Plane className="w-4 h-4 shrink-0" />
                <span className="truncate">Trip Details</span>
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* ═══ TRIP PACING ADVISOR (SLOW DOWN vs GO CRAZY) ═══ */}
      {pacingAdvice && (() => {
        const toneStyles = {
          celebrate: {
            wrapper: 'border-fuchsia-200/90 bg-gradient-to-r from-fuchsia-50/90 via-pink-50/80 to-emerald-50/70',
            iconBg: 'bg-fuchsia-500/15 text-fuchsia-600',
            badge: 'bg-fuchsia-600 text-white',
            title: 'text-slate-900',
            Icon: Sparkles,
          },
          good: {
            wrapper: 'border-emerald-200/90 bg-emerald-50/80',
            iconBg: 'bg-emerald-500/15 text-emerald-700',
            badge: 'bg-emerald-600 text-white',
            title: 'text-emerald-950',
            Icon: TrendingDown,
          },
          neutral: {
            wrapper: 'border-sky-200/90 bg-sky-50/75',
            iconBg: 'bg-sky-500/15 text-sky-700',
            badge: 'bg-sky-600 text-white',
            title: 'text-slate-900',
            Icon: Gauge,
          },
          caution: {
            wrapper: 'border-amber-200/90 bg-amber-50/80',
            iconBg: 'bg-amber-500/15 text-amber-700',
            badge: 'bg-amber-500 text-white',
            title: 'text-amber-950',
            Icon: Flame,
          },
          warn: {
            wrapper: 'border-orange-300/90 bg-orange-50/85',
            iconBg: 'bg-orange-500/15 text-orange-700',
            badge: 'bg-orange-600 text-white',
            title: 'text-orange-950',
            Icon: AlertTriangle,
          },
          danger: {
            wrapper: 'border-rose-300/90 bg-rose-50/85',
            iconBg: 'bg-rose-500/15 text-rose-700',
            badge: 'bg-rose-600 text-white',
            title: 'text-rose-950',
            Icon: AlertTriangle,
          },
        }[pacingAdvice.tone];
        const ToneIcon = toneStyles.Icon;

        return (
          <div className={`rounded-2xl border p-3.5 sm:p-4 shadow-2xs flex items-start gap-3 ${toneStyles.wrapper}`}>
            <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${toneStyles.iconBg}`}>
              <ToneIcon className="w-4 h-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider shrink-0 ${toneStyles.badge}`}>
                  {pacingAdvice.badge}
                </span>
                <p className={`text-xs sm:text-sm font-extrabold leading-snug ${toneStyles.title}`}>
                  {pacingAdvice.headline}
                </p>
              </div>
              <p className="text-[11px] sm:text-xs text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
                {pacingAdvice.message}
              </p>
            </div>
          </div>
        );
      })()}

      {/* ═══ ROW 2: 4 COMPACT BENTO KPI CARDS (MATCHES FINANCEDASHBOARD) ═══ */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
        {/* 1. Pool Remaining */}
        <div className="rounded-2xl border border-slate-200/90 bg-white dark:bg-card p-3.5 sm:p-4 shadow-2xs min-w-0 flex flex-col justify-between">
          <div>
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block truncate">
              Pool Left
            </span>
            <p
              className={`text-xl sm:text-2xl font-black tabular-nums tracking-tight mt-1 truncate ${
                isPoolOver ? 'text-amber-600' : 'text-slate-900 dark:text-foreground'
              }`}
            >
              {goal
                ? isPoolOver
                  ? `−${fmt(stats.overspentAmount)}`
                  : fmt(stats.poolRemaining)
                : 'No Pool'}
            </p>
          </div>
          <div className="mt-2.5 space-y-1.5">
            {goal && (
              <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${
                    isPoolOver ? 'bg-amber-500' : 'bg-sky-500'
                  }`}
                  style={{ width: `${Math.min(100, Math.max(0, stats.pctUsed))}%` }}
                />
              </div>
            )}
            <span className="text-[10px] sm:text-[11px] font-semibold text-slate-500 block truncate tabular-nums">
              {goal ? `of ${fmt(stats.totalFundedBudget)} funded` : 'Link pool to track'}
            </span>
          </div>
        </div>

        {/* 2. Total Spent */}
        <div className="rounded-2xl border border-slate-200/90 bg-white dark:bg-card p-3.5 sm:p-4 shadow-2xs min-w-0 flex flex-col justify-between">
          <div>
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block truncate">
              Total Spent
            </span>
            <p className="text-xl sm:text-2xl font-black tabular-nums tracking-tight text-slate-900 dark:text-foreground mt-1 truncate">
              {fmt(stats.totalSpent)}
            </p>
          </div>
          <div className="mt-2">
            <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[10px] sm:text-[11px] font-semibold text-slate-600 max-w-full truncate tabular-nums">
              {stats.preTripSpent > 0
                ? `${fmt(stats.preTripSpent)} pre · ${fmt(stats.onTripSpent)} away`
                : goal
                  ? `${Math.round(stats.pctUsed)}% of pool used`
                  : `${stats.tripTransactions.length} transactions`}
            </span>
          </div>
        </div>

        {/* 3. Daily Burn vs Target */}
        <div className="rounded-2xl border border-slate-200/90 bg-white dark:bg-card p-3.5 sm:p-4 shadow-2xs min-w-0 flex flex-col justify-between">
          <div>
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block truncate">
              Daily Burn
            </span>
            <p className="text-xl sm:text-2xl font-black tabular-nums tracking-tight text-sky-600 mt-1 truncate">
              {fmt(stats.dailyBurnRate)}
              <span className="text-xs font-semibold text-slate-400">/d</span>
            </p>
          </div>
          <div className="mt-2">
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] sm:text-[11px] font-bold max-w-full truncate tabular-nums ${
                stats.pacingDelta > 0 && goal
                  ? 'bg-amber-100 text-amber-800'
                  : 'bg-emerald-50 text-emerald-700'
              }`}
            >
              {goal ? `Target ${fmt(stats.dailyBudgetEven)}/d` : `${stats.dayIndex}d elapsed`}
            </span>
          </div>
        </div>

        {/* 4. Projected End */}
        <div className="rounded-2xl border border-slate-200/90 bg-white dark:bg-card p-3.5 sm:p-4 shadow-2xs min-w-0 flex flex-col justify-between">
          <div>
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block truncate">
              Projected End
            </span>
            <p className="text-xl sm:text-2xl font-black tabular-nums tracking-tight text-slate-900 dark:text-foreground mt-1 truncate">
              {fmt(stats.projectedTotalEnd)}
            </p>
          </div>
          <div className="mt-2">
            {goal ? (
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] sm:text-[11px] font-bold max-w-full truncate tabular-nums ${
                  projectedDiff > 0
                    ? 'bg-amber-100 text-amber-800'
                    : 'bg-emerald-50 text-emerald-700'
                }`}
              >
                {projectedDiff > 0 ? (
                  <>
                    <TrendingUp className="w-3 h-3 shrink-0" /> Over {fmt(projectedDiff)}
                  </>
                ) : (
                  <>
                    <TrendingDown className="w-3 h-3 shrink-0" /> Under {fmt(Math.abs(projectedDiff))}
                  </>
                )}
              </span>
            ) : (
              <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-500">
                At current pace
              </span>
            )}
          </div>
        </div>
      </div>

      {/* ═══ WEEKLY SPENDING ALLOWANCE (STANDBY / BACKUP) ═══ */}
      {weeklyAllowanceInfo && weeklyAllowanceInfo.totalBudget > 0 && (() => {
        const isBackupActive = isPoolDepleted || weeklyAllowanceInfo.tripExcessSpent > 0;
        const isBackupExhausted = weeklyAllowanceInfo.remaining < -0.005;
        return (
          <div
            className={`rounded-2xl border p-3.5 sm:p-4 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
              isBackupExhausted
                ? 'border-rose-300/90 bg-rose-50/80 dark:bg-rose-950/30'
                : isBackupActive
                  ? 'border-amber-300/90 bg-amber-50/75 dark:bg-amber-950/30'
                  : 'border-slate-200/90 bg-slate-50/70 dark:bg-card'
            }`}
          >
            <div className="flex items-start sm:items-center gap-3 min-w-0">
              <div
                className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                  isBackupExhausted
                    ? 'bg-rose-500/15 text-rose-700'
                    : isBackupActive
                      ? 'bg-amber-500/15 text-amber-700'
                      : 'bg-slate-200/70 text-slate-600'
                }`}
              >
                <Wallet className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-foreground tabular-nums">
                    {isBackupExhausted
                      ? `−${fmt(Math.abs(weeklyAllowanceInfo.remaining))} over`
                      : fmt(weeklyAllowanceInfo.remaining)}
                  </span>
                  <span className="text-xs font-semibold text-slate-500 truncate">
                    {isBackupExhausted
                      ? `your ${fmt(weeklyAllowanceInfo.totalBudget)} weekly allowance`
                      : isBackupActive
                        ? `left of ${fmt(weeklyAllowanceInfo.totalBudget)} weekly allowance`
                        : `weekly allowance${weeklyAllowanceInfo.totalSpent > 0 ? ` (${fmt(weeklyAllowanceInfo.totalSpent)} used)` : ''}`}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider shrink-0 ${
                      isBackupExhausted
                        ? 'bg-rose-600 text-white'
                        : isBackupActive
                          ? 'bg-amber-500 text-white'
                          : 'bg-slate-200/80 text-slate-600'
                    }`}
                  >
                    {isBackupExhausted ? 'Over Limit' : isBackupActive ? 'Backup Active' : 'On Standby'}
                  </span>
                </div>
                <p className="text-[11px] sm:text-xs text-slate-500 mt-0.5 leading-snug">
                  {isBackupExhausted
                    ? `Trip Fund & weekly backup used up (${fmt(weeklyAllowanceInfo.totalSpent)} spent this week) — Savings Stash will cover the overage at week's end.`
                    : isBackupActive
                      ? `Trip Fund empty — ${weeklyAllowanceInfo.tripExcessSpent > 0 ? `${fmt(weeklyAllowanceInfo.tripExcessSpent)} excess this week is drawing` : 'any extra trip spend will draw'} from here. Anything left sweeps to Savings Stash Sunday night.`
                      : `Not used day-to-day while away · Sweeps to Savings Stash Sunday night if untouched (backs you up if Trip Fund runs out).`}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => navigate('/finance/budget')}
              className="h-8 px-3 rounded-xl bg-white dark:bg-card border border-slate-200/90 text-[11px] sm:text-xs font-bold text-slate-700 hover:text-slate-900 hover:bg-slate-50 inline-flex items-center justify-center gap-1 shrink-0 transition-colors cursor-pointer"
            >
              <span>Weekly Budget</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          </div>
        );
      })()}

      {/* ═══ ROW 3: DAILY BURN BREAKDOWN (TAP A DAY TO FILTER) ═══ */}
      <Card className="rounded-2xl border-slate-200/90 bg-white dark:bg-card shadow-2xs">
        <CardContent className="p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2 mb-1">
            <p className="text-[11px] font-bold uppercase tracking-widest text-slate-500 flex items-center gap-1.5">
              <BarChart3 className="w-3.5 h-3.5 text-sky-500" /> Daily Burn
            </p>
            {stats.dailyBudgetEven > 0 && (
              <Badge variant="outline" className="text-[10px] border-sky-200 text-sky-700 bg-sky-50/70 tabular-nums">
                Target {fmt(stats.dailyBudgetEven)}/d
              </Badge>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 mb-3">
            <p className="text-[11px] text-slate-400">
              Tap a day to filter the spend feed below
            </p>
            {selectedDayFilter && (
              <button
                type="button"
                onClick={() => setSelectedDayFilter(null)}
                className="inline-flex items-center gap-1 rounded-full bg-sky-100 text-sky-800 px-2 py-0.5 text-[10px] font-bold hover:bg-sky-200 transition-colors cursor-pointer"
              >
                {format(selectedDayFilter, 'EEE d')} <X className="w-2.5 h-2.5" />
              </button>
            )}
          </div>

          <div className="space-y-1">
            {visibleDays.map(d => {
              const dayKey = format(d.date, 'yyyy-MM-dd');
              if (d.isExcluded && d.spent === 0) {
                return (
                  <div
                    key={dayKey}
                    className="w-full flex items-center gap-2 sm:gap-3 py-1.5 px-2 rounded-xl border border-dashed border-slate-200 bg-slate-50/60 dark:bg-muted/20 opacity-75"
                  >
                    <div className="w-14 sm:w-20 flex-shrink-0">
                      <p className="text-xs font-semibold leading-tight text-slate-400 line-through">
                        {format(d.date, 'EEE d')}
                      </p>
                      <p className="text-[10px] text-slate-400 leading-tight mt-0.5">
                        Home
                      </p>
                    </div>
                    <div className="flex-1 flex items-center">
                      <span className="text-[10px] font-medium text-slate-400 italic">
                        Excluded — counts toward normal weekly budget
                      </span>
                    </div>
                    <div className="w-16 sm:w-20 text-right flex-shrink-0">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        Paused
                      </span>
                    </div>
                  </div>
                );
              }
              const pct = stats.maxDaySpend > 0 ? (Math.max(0, d.spent) / stats.maxDaySpend) * 100 : 0;
              const overBudget = d.spent > stats.dailyBudgetEven && stats.dailyBudgetEven > 0;
              const isSelected = Boolean(selectedDayFilter && isSameDay(selectedDayFilter, d.date));
              return (
                <button
                  type="button"
                  key={dayKey}
                  onClick={() => setSelectedDayFilter(isSelected ? null : d.date)}
                  className={`w-full flex items-center gap-2 sm:gap-3 py-1.5 px-2 rounded-xl transition-colors text-left cursor-pointer active:scale-[0.99] ${
                    isSelected
                      ? 'bg-sky-50 ring-1 ring-sky-400/60'
                      : d.isToday
                        ? 'bg-sky-50/50 hover:bg-sky-50'
                        : 'hover:bg-slate-50'
                  } ${d.isFuture && d.spent === 0 ? 'opacity-45' : ''}`}
                >
                  <div className="w-14 sm:w-20 flex-shrink-0">
                    <p className={`text-xs font-bold leading-tight ${d.isToday ? 'text-sky-600' : 'text-slate-800 dark:text-foreground'}`}>
                      {format(d.date, 'EEE d')}
                    </p>
                    <p className="text-[10px] text-slate-400 leading-tight mt-0.5">
                      {d.isExcluded ? 'Home' : d.isToday ? 'Today' : `Day ${d.dayNum}`}
                    </p>
                  </div>

                  <div className="flex-1 relative h-6 sm:h-7 rounded-lg bg-slate-100 dark:bg-muted/40 overflow-hidden">
                    <div
                      className={`absolute inset-y-0 left-0 rounded-lg transition-all ${
                        overBudget
                          ? 'bg-amber-400/80'
                          : d.isToday
                            ? 'bg-sky-500/80'
                            : 'bg-emerald-400/75'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                    {stats.maxDaySpend > 0 && stats.dailyBudgetEven > 0 && (
                      <div
                        className="absolute inset-y-0 w-0.5 bg-slate-500/35"
                        style={{ left: `${Math.min(100, (stats.dailyBudgetEven / stats.maxDaySpend) * 100)}%` }}
                      />
                    )}
                  </div>

                  <div className="w-16 sm:w-20 text-right flex-shrink-0">
                    <p className={`text-xs sm:text-sm font-bold tabular-nums leading-tight ${overBudget ? 'text-amber-600' : 'text-slate-900 dark:text-foreground'}`}>
                      {d.isFuture && d.spent === 0 ? '—' : fmt(d.spent)}
                    </p>
                    {d.txCount > 0 && (
                      <p className="text-[10px] text-slate-400 leading-tight mt-0.5">
                        {d.txCount} tx
                      </p>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {stats.dailyBreakdown.length > 8 && (
            <button
              type="button"
              onClick={() => setShowAllDays(v => !v)}
              className="mt-2.5 w-full py-1.5 rounded-xl text-[11px] font-bold text-sky-600 hover:bg-sky-50 transition-colors inline-flex items-center justify-center gap-1 cursor-pointer"
            >
              {showAllDays ? (
                <>
                  Show fewer days <ChevronUp className="w-3.5 h-3.5" />
                </>
              ) : (
                <>
                  Show all {stats.dailyBreakdown.length} days <ChevronDown className="w-3.5 h-3.5" />
                </>
              )}
            </button>
          )}
        </CardContent>
      </Card>

      {/* ═══ ROW 4: LIVE TRIP SPEND FEED ═══ */}
      <TripTransactionsList
        trip={trip}
        goal={goal}
        tripTransactions={stats.tripTransactions}
        allTransactions={transactions}
        categories={categories}
        baseCurrency={effectiveCurrency}
        selectedDateFilter={selectedDayFilter}
        onClearDateFilter={() => setSelectedDayFilter(null)}
        className="rounded-2xl border-slate-200/90 bg-white dark:bg-card shadow-2xs"
      />

      {/* ═══ ROW 5: CATEGORY BREAKDOWN ═══ */}
      <TripCategoryBreakdown
        tripId={trip.id}
        trip={trip}
        transactions={transactions}
        allTrips={trips}
        categories={categories}
        currency={effectiveCurrency}
        className="rounded-2xl border-slate-200/90 bg-white dark:bg-card shadow-2xs"
      />

      {/* ═══ COMPACT BOTTOM SHORTCUT STRIP ═══ */}
      <div className="grid grid-cols-3 gap-2">
        <button
          type="button"
          onClick={() => navigate(`/travel/trips?trip=${trip.id}`)}
          className="rounded-2xl border border-slate-200/90 bg-white dark:bg-card py-2.5 px-2 flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-1.5 text-[11px] sm:text-xs font-semibold text-slate-700 hover:bg-slate-50 active:scale-95 transition-all shadow-2xs cursor-pointer"
        >
          <Plane className="w-3.5 h-3.5 text-sky-500 shrink-0" />
          <span className="truncate">Trip Plan</span>
        </button>
        <button
          type="button"
          onClick={() => navigate('/finance/transactions')}
          className="rounded-2xl border border-slate-200/90 bg-white dark:bg-card py-2.5 px-2 flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-1.5 text-[11px] sm:text-xs font-semibold text-slate-700 hover:bg-slate-50 active:scale-95 transition-all shadow-2xs cursor-pointer"
        >
          <Receipt className="w-3.5 h-3.5 text-sky-500 shrink-0" />
          <span className="truncate">All Activity</span>
        </button>
        <button
          type="button"
          onClick={onExitToBudget}
          className="rounded-2xl border border-slate-200/90 bg-white dark:bg-card py-2.5 px-2 flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-1.5 text-[11px] sm:text-xs font-semibold text-slate-700 hover:bg-slate-50 active:scale-95 transition-all shadow-2xs cursor-pointer"
        >
          <LayoutDashboard className="w-3.5 h-3.5 text-sky-500 shrink-0" />
          <span className="truncate">Normal Home</span>
        </button>
      </div>

      {/* Quick Top-Up Pool Dialog */}
      <Dialog open={topUpOpen} onOpenChange={setTopUpOpen}>
        <DialogContent className="max-w-sm w-[94vw] rounded-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <PiggyBank className="w-5 h-5 text-sky-600" /> Top Up {goal?.name}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Move extra funds from <strong>{stashGoal?.name}</strong> ({fmt(stashBalanceBase)} available) into your holiday pool.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 pt-1">
            <Input
              type="number"
              inputMode="decimal"
              step="1"
              placeholder="Amount (e.g. 50)"
              value={topUpAmount}
              onChange={e => setTopUpAmount(e.target.value)}
            />
            <div className="flex gap-1.5">
              {[25, 50, 100].map(preset => (
                <Button
                  key={preset}
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={preset > stashBalanceBase}
                  onClick={() => setTopUpAmount(String(preset))}
                  className="flex-1 text-xs rounded-xl"
                >
                  +{fmt(preset)}
                </Button>
              ))}
            </div>
            <Button
              onClick={handleTopUpFromStash}
              disabled={toppingUp || !topUpAmount}
              className="w-full h-10 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-bold"
            >
              {toppingUp ? 'Moving…' : 'Move to Holiday Pool'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
