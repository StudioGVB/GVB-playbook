import { useMemo, useState, useEffect } from 'react';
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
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
  Calculator,
  CheckCircle2,
  Clock,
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
import { computeTripPoolStats, computeTripPacingAdvice, parseLocalDateOnly } from '@/lib/tripEngine';
import { TripCategoryBreakdown } from '@/components/finance/TripCategoryBreakdown';
import { LogTripExpenseDialog } from '@/components/finance/LogTripExpenseDialog';
import { TripTransactionsList } from '@/components/finance/TripTransactionsList';

const QUICK_FX_CURRENCIES = [
  { code: 'EUR', label: 'EUR (€)', symbol: '€' },
  { code: 'GBP', label: 'GBP (£)', symbol: '£' },
  { code: 'USD', label: 'USD ($)', symbol: '$' },
  { code: 'CHF', label: 'CHF', symbol: 'CHF ' },
  { code: 'CZK', label: 'CZK', symbol: 'Kč ' },
  { code: 'PLN', label: 'PLN', symbol: 'zł ' },
  { code: 'SEK', label: 'SEK', symbol: 'kr ' },
  { code: 'NOK', label: 'NOK', symbol: 'kr ' },
  { code: 'DKK', label: 'DKK', symbol: 'kr ' },
  { code: 'JPY', label: 'JPY (¥)', symbol: '¥' },
  { code: 'THB', label: 'THB (฿)', symbol: '฿' },
  { code: 'AUD', label: 'AUD ($)', symbol: 'A$' },
];

const LAST_SYNC_STORAGE_KEY = 'gvb_last_bank_sync_at';

function formatRelativeSync(ts: number | null, nowMs: number): string | null {
  if (!ts || !Number.isFinite(ts)) return null;
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 45) return 'Synced just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `Synced ${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `Synced ${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `Synced ${days}d ago`;
}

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
  const effectiveCurrency = (currency || finance.settings?.base_currency || 'GBP').toUpperCase();
  const fmt = (n: number) => formatCurrency(n, effectiveCurrency);

  const [syncingBanks, setSyncingBanks] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(() => {
    if (typeof window === 'undefined') return null;
    const raw = localStorage.getItem(LAST_SYNC_STORAGE_KEY);
    const num = raw ? Number(raw) : NaN;
    return Number.isFinite(num) ? num : null;
  });
  const [nowTick, setNowTick] = useState(() => Date.now());

  const [selectedDayFilter, setSelectedDayFilter] = useState<Date | null>(null);
  const [showAllDays, setShowAllDays] = useState(false);
  const [topUpOpen, setTopUpOpen] = useState(false);
  const [topUpAmount, setTopUpAmount] = useState('');
  const [toppingUp, setToppingUp] = useState(false);

  // Quick FX / "Can I afford this?" checker
  const defaultFxCurrency = useMemo(() => {
    const nameLower = `${trip.name} ${trip.notes || ''}`.toLowerCase();
    if (/euro|paris|rome|madrid|barcelona|lisbon|berlin|amsterdam|vienna|alps|italy|spain|france|germany|austria|greece|portugal/i.test(nameLower)) {
      return 'EUR';
    }
    if (/swiss|zurich|geneva|zermatt/i.test(nameLower)) return 'CHF';
    if (/usa|new york|nyc|miami|california|la |vegas/i.test(nameLower)) return 'USD';
    if (/japan|tokyo|kyoto/i.test(nameLower)) return 'JPY';
    if (/thailand|bangkok|phuket|bali/i.test(nameLower)) return 'THB';
    return effectiveCurrency === 'GBP' ? 'EUR' : effectiveCurrency;
  }, [trip.name, trip.notes, effectiveCurrency]);

  const [fxOpen, setFxOpen] = useState(false);
  const [fxAmount, setFxAmount] = useState('');
  const [fxCurrency, setFxCurrency] = useState<string>(defaultFxCurrency);

  useEffect(() => {
    setFxCurrency(defaultFxCurrency);
  }, [defaultFxCurrency]);

  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);

  const isWinterTheme = useMemo(() => {
    const text = (trip.name + ' ' + (trip.notes || '')).toLowerCase();
    return /winter|snow|ski|alps|iceland|lapland|chamonix|zermatt|xmas|christmas/i.test(text);
  }, [trip]);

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

  // Live Weekly Spending Allowance (stays quiet on standby while healthy; backs up trip excess if Trip Fund runs out)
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
      const ts = Date.now();
      setLastSyncedAt(ts);
      setNowTick(ts);
      try {
        localStorage.setItem(LAST_SYNC_STORAGE_KEY, String(ts));
      } catch {}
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
  const isPoolLow = Boolean(goal && stats.totalFundedBudget > 0 && stats.pctUsed >= 85);
  const isHeroWarning = isTodayOver || isPoolDepleted;
  const canTopUp = Boolean(goal && stashGoal && stashBalanceBase > 0);
  const projectedDiff = goal ? stats.projectedTotalEnd - stats.totalFundedBudget : 0;

  // Tomorrow's adaptive pace preview (if she stops spending for the rest of today)
  const tomorrowPacePreview = useMemo(() => {
    if (!goal || isPoolDepleted) return null;
    if (stats.daysLeftAfterToday <= 0) {
      return `Final day · ${fmt(stats.poolRemainingClamped)} left to enjoy`;
    }
    const tomorrowDaily = Math.max(0, stats.poolRemaining) / stats.daysLeftAfterToday;
    if (stats.todayLeft > 1.0) {
      return `Done for today? Tomorrow bumps to ${fmt(tomorrowDaily)}/day`;
    }
    if (stats.todayLeft < -0.5) {
      return `Rebalances to ${fmt(tomorrowDaily)}/day for your last ${stats.daysLeftAfterToday}d`;
    }
    return `On pace for ${fmt(tomorrowDaily)}/day tomorrow`;
  }, [goal, isPoolDepleted, stats.daysLeftAfterToday, stats.poolRemaining, stats.poolRemainingClamped, stats.todayLeft, effectiveCurrency]);

  // Quick Price / FX Checker computation
  const fxParsed = parseFloat(fxAmount);
  const fxValid = Number.isFinite(fxParsed) && fxParsed > 0;
  const fxBaseValue = fxValid
    ? Math.round(finance.convertToBase(fxParsed, fxCurrency) * 100) / 100
    : 0;
  const fxAfterToday = stats.todayLeft - fxBaseValue;
  const fxAfterPool = stats.poolRemaining - fxBaseValue;
  const fxTomorrowDaily =
    stats.daysLeftAfterToday > 0 && fxAfterPool > 0
      ? fxAfterPool / stats.daysLeftAfterToday
      : 0;

  // Weekly Backup prominence: prominent banner ONLY when pool is low/depleted/active excess; quiet strip when healthy
  const isBackupActive = Boolean(
    weeklyAllowanceInfo && (isPoolDepleted || weeklyAllowanceInfo.tripExcessSpent > 0),
  );
  const isBackupExhausted = Boolean(weeklyAllowanceInfo && weeklyAllowanceInfo.remaining < -0.005);
  const showProminentWeeklyBackup = Boolean(
    weeklyAllowanceInfo &&
      weeklyAllowanceInfo.totalBudget > 0 &&
      (isBackupActive || isBackupExhausted || isPoolLow),
  );

  const syncFreshnessLabel = formatRelativeSync(lastSyncedAt, nowTick);

  // Pacing pill styling inside Hero
  const heroPacingPill = useMemo(() => {
    if (!pacingAdvice) return null;
    const map = {
      celebrate: { bg: 'bg-fuchsia-500/90 text-white', Icon: Sparkles },
      good: { bg: 'bg-emerald-500/90 text-white', Icon: TrendingDown },
      neutral: { bg: 'bg-white/20 text-white', Icon: Gauge },
      caution: { bg: 'bg-amber-950/35 text-amber-100', Icon: Flame },
      warn: { bg: 'bg-amber-950/40 text-amber-100', Icon: AlertTriangle },
      danger: { bg: 'bg-rose-950/45 text-rose-100', Icon: AlertTriangle },
    }[pacingAdvice.tone];
    return { ...map, badge: pacingAdvice.badge, headline: pacingAdvice.headline };
  }, [pacingAdvice]);

  return (
    <div className="space-y-4 sm:space-y-5 max-w-5xl mx-auto pb-8">
      {/* ═══ COMPACT HEADER WITH SYNC FRESHNESS ═══ */}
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
            <p className="text-[11px] sm:text-xs text-slate-500 flex items-center gap-1.5 mt-0.5 flex-wrap">
              <span className="inline-flex items-center gap-1">
                <CalendarIcon className="w-3 h-3 shrink-0 text-sky-500" />
                {startLocal && format(startLocal, 'd MMM')} – {endLocal && format(endLocal, 'd MMM')}
              </span>
              <span className="text-slate-300">·</span>
              <span>{stats.daysRemaining}d left</span>
              {goal && (
                <>
                  <span className="text-slate-300 hidden sm:inline">·</span>
                  <span className="truncate hidden sm:inline text-sky-700 font-semibold">{goal.name}</span>
                </>
              )}
              {syncFreshnessLabel && (
                <>
                  <span className="text-slate-300 hidden sm:inline">·</span>
                  <span className="hidden sm:inline-flex items-center gap-1 text-emerald-600 font-medium">
                    <Clock className="w-2.5 h-2.5" /> {syncFreshnessLabel}
                  </span>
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
            title={syncFreshnessLabel || 'Sync latest transactions from Monzo, Wise & Up'}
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

      {/* ═══ HERO CARD: TODAY'S BUDGET + INTEGRATED PACING + TOMORROW PREVIEW ═══ */}
      <div
        className={`relative overflow-hidden rounded-3xl p-4 sm:p-6 text-white shadow-md ${
          isHeroWarning
            ? 'bg-gradient-to-br from-amber-500 via-orange-500 to-amber-600'
            : 'bg-gradient-to-br from-sky-500 via-sky-600 to-blue-700'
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
          {/* Top Eyebrow Row with Integrated Pacing Badge */}
          <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
            <span className="text-[10px] sm:text-xs font-bold uppercase tracking-widest text-white/85 flex items-center gap-1.5">
              <Sun className="w-3.5 h-3.5" />{' '}
              {isPoolDepleted
                ? weeklyAllowanceInfo && weeklyAllowanceInfo.remaining > 0
                  ? 'Weekly Backup Active'
                  : 'Trip Fund Empty'
                : "Today's Holiday Budget"}
            </span>

            {heroPacingPill ? (() => {
              const PillIcon = heroPacingPill.Icon;
              return (
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider backdrop-blur-xs shrink-0 ${heroPacingPill.bg}`}
                >
                  <PillIcon className="w-3 h-3 shrink-0" />
                  {heroPacingPill.badge}
                </span>
              );
            })() : goal ? (
              <span className="rounded-full bg-white/15 backdrop-blur-xs px-2.5 py-0.5 text-[10px] font-bold text-white/95 truncate max-w-[160px]">
                Auto · {goal.name}
              </span>
            ) : null}
          </div>

          {/* Primary Figure */}
          {goal ? (
            <>
              <div className="flex items-baseline gap-2.5 flex-wrap">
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

              {/* Clean Translucent Progress Bar + Tomorrow's Pace Preview */}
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
                <div className="flex items-center justify-between text-[11px] sm:text-xs text-white/90 font-medium tabular-nums gap-2 flex-wrap">
                  <span>
                    {isPoolDepleted && weeklyAllowanceInfo && weeklyAllowanceInfo.remaining > 0 ? (
                      stats.overspentAmount > 0.01 ? (
                        <>
                          Trip Fund empty · <strong className="text-white">{fmt(stats.overspentAmount)}</strong> excess tapping weekly allowance
                        </>
                      ) : (
                        <>Trip Fund at £0 · next trip spend taps weekly allowance</>
                      )
                    ) : isPoolOver ? (
                      <>Trip Fund &amp; weekly backup exhausted · Stash covers excess</>
                    ) : (
                      <>
                        Spent <strong className="text-white">{fmt(stats.spentToday)}</strong> of {fmt(stats.dailyBudgetForToday)} today
                      </>
                    )}
                  </span>
                  <span className="text-white/95 font-semibold shrink-0">
                    {isPoolOver
                      ? `−${fmt(stats.overspentAmount)} over pool`
                      : tomorrowPacePreview || `${fmt(stats.poolRemainingClamped)} left`}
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

          {/* Thumb-Friendly 3-Button Action Row */}
          <div className="grid grid-cols-3 gap-2 mt-4 pt-3.5 border-t border-white/15">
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
                  <span className="truncate">Log Cash</span>
                </Button>
              }
            />

            <Button
              size="sm"
              type="button"
              onClick={() => setFxOpen(v => !v)}
              className={`w-full h-10 rounded-xl font-bold text-xs sm:text-sm gap-1.5 border backdrop-blur-xs transition-all ${
                fxOpen
                  ? 'bg-slate-900/80 text-white border-white/40 hover:bg-slate-900'
                  : 'bg-white/15 hover:bg-white/25 text-white border-white/25'
              }`}
            >
              <Calculator className="w-4 h-4 shrink-0" />
              <span className="truncate">Check Price</span>
            </Button>

            {canTopUp ? (
              <Button
                size="sm"
                type="button"
                onClick={() => setTopUpOpen(true)}
                className="w-full h-10 rounded-xl bg-white/15 hover:bg-white/25 text-white border border-white/25 font-bold text-xs sm:text-sm gap-1.5 backdrop-blur-xs"
              >
                <PiggyBank className="w-4 h-4 shrink-0" />
                <span className="truncate">Top Up</span>
              </Button>
            ) : (
              <Button
                size="sm"
                type="button"
                onClick={() => navigate(`/travel/trips?trip=${trip.id}`)}
                className="w-full h-10 rounded-xl bg-white/15 hover:bg-white/25 text-white border border-white/25 font-bold text-xs sm:text-sm gap-1.5 backdrop-blur-xs"
              >
                <Plane className="w-4 h-4 shrink-0" />
                <span className="truncate">Trip Plan</span>
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* ═══ 1-TAP QUICK PRICE / FX CHECKER (COLLAPSIBLE) ═══ */}
      {fxOpen && (
        <Card className="rounded-2xl border-sky-200/90 bg-white dark:bg-card shadow-sm overflow-hidden">
          <CardContent className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-bold uppercase tracking-widest text-sky-700 flex items-center gap-1.5">
                <Calculator className="w-3.5 h-3.5" /> Quick Price &amp; FX Check
              </p>
              <button
                type="button"
                onClick={() => setFxOpen(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
                title="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <Input
                type="number"
                inputMode="decimal"
                step="0.01"
                placeholder="Enter price (e.g. 45)"
                value={fxAmount}
                onChange={e => setFxAmount(e.target.value)}
                autoFocus
                className="col-span-2 h-10 rounded-xl text-sm font-bold tabular-nums"
              />
              <Select value={fxCurrency} onValueChange={setFxCurrency}>
                <SelectTrigger className="h-10 rounded-xl text-xs font-bold">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {QUICK_FX_CURRENCIES.map(c => (
                    <SelectItem key={c.code} value={c.code}>
                      {c.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {fxValid ? (
              <div
                className={`rounded-xl p-3 border flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                  !goal
                    ? 'bg-slate-50 border-slate-200'
                    : fxAfterPool < -0.005
                      ? 'bg-rose-50/80 border-rose-200'
                      : fxAfterToday < -0.005
                        ? 'bg-amber-50/80 border-amber-200'
                        : 'bg-emerald-50/80 border-emerald-200'
                }`}
              >
                <div className="space-y-0.5 min-w-0">
                  <p className="text-sm font-black text-slate-900 tabular-nums">
                    {fxCurrency !== effectiveCurrency ? (
                      <>
                        {formatCurrency(fxParsed, fxCurrency)} ={' '}
                        <span className="text-sky-700">{fmt(fxBaseValue)}</span>
                      </>
                    ) : (
                      fmt(fxBaseValue)
                    )}
                  </p>
                  {goal && (
                    <p className="text-xs font-semibold tabular-nums">
                      {fxAfterPool < -0.005 ? (
                        <span className="text-rose-700">
                          Empties your Trip Fund ({fmt(Math.abs(fxAfterPool))} taps weekly backup)
                        </span>
                      ) : fxAfterToday >= -0.005 ? (
                        <span className="text-emerald-700 inline-flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                          Fits today&apos;s budget · leaves {fmt(fxAfterToday)} for today
                        </span>
                      ) : (
                        <span className="text-amber-800">
                          {fmt(Math.abs(fxAfterToday))} over today&apos;s pace
                          {stats.daysLeftAfterToday > 0 &&
                            ` · rebalances to ${fmt(fxTomorrowDaily)}/day for last ${stats.daysLeftAfterToday}d`}
                        </span>
                      )}
                    </p>
                  )}
                </div>

                <Button
                  size="sm"
                  variant="ghost"
                  type="button"
                  onClick={() => setFxAmount('')}
                  className="h-7 px-2.5 text-xs text-slate-500 hover:text-slate-900 shrink-0"
                >
                  Clear
                </Button>
              </div>
            ) : (
              <p className="text-[11px] text-slate-400">
                Enter any foreign or GBP price to see how it affects today&apos;s budget before tapping your card.
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {/* ═══ PROMINENT WEEKLY BACKUP CARD (ONLY WHEN LOW OR ACTIVE) ═══ */}
      {showProminentWeeklyBackup && weeklyAllowanceInfo && (
        <div
          className={`rounded-2xl border p-3.5 sm:p-4 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            isBackupExhausted
              ? 'border-rose-300/90 bg-rose-50/80 dark:bg-rose-950/30'
              : 'border-amber-300/90 bg-amber-50/75 dark:bg-amber-950/30'
          }`}
        >
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                isBackupExhausted
                  ? 'bg-rose-500/15 text-rose-700'
                  : 'bg-amber-500/15 text-amber-700'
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
                    : `left of ${fmt(weeklyAllowanceInfo.totalBudget)} weekly backup`}
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider shrink-0 ${
                    isBackupExhausted
                      ? 'bg-rose-600 text-white'
                      : isBackupActive
                        ? 'bg-amber-500 text-white'
                        : 'bg-amber-200 text-amber-900'
                  }`}
                >
                  {isBackupExhausted ? 'Over Limit' : isBackupActive ? 'Backup Active' : 'Pool Low'}
                </span>
              </div>
              <p className="text-[11px] sm:text-xs text-slate-600 mt-0.5 leading-snug">
                {isBackupExhausted
                  ? `Trip Fund & weekly backup used up — Savings Stash will cover the overage at week's end.`
                  : isBackupActive
                    ? `Trip Fund empty — ${weeklyAllowanceInfo.tripExcessSpent > 0 ? `${fmt(weeklyAllowanceInfo.tripExcessSpent)} excess this week is drawing` : 'any extra trip spend will draw'} from here. Anything left sweeps to Stash Sunday night.`
                    : `Trip Fund is nearly empty (${Math.round(stats.pctUsed)}% used) — your weekly allowance is ready as backup.`}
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
      )}

      {/* ═══ ROW 2: 4 COMPACT BENTO KPI CARDS ═══ */}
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

      {/* ═══ ROW 3: LIVE TRIP SPEND FEED (BROUGHT HIGHER FOR INSTANT VISIBILITY) ═══ */}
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

      {/* ═══ ROW 4: 2-COLUMN DAILY BURN + SPENDING BREAKDOWN ═══ */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Daily Burn (tap a day to filter the feed above) */}
        <Card className="lg:col-span-6 rounded-2xl border-slate-200/90 bg-white dark:bg-card shadow-2xs">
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
                Tap a day to filter your spend feed above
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
                      <div className="w-14 flex-shrink-0">
                        <p className="text-xs font-semibold leading-tight text-slate-400 line-through">
                          {format(d.date, 'EEE d')}
                        </p>
                        <p className="text-[10px] text-slate-400 leading-tight mt-0.5">Home</p>
                      </div>
                      <div className="flex-1 flex items-center">
                        <span className="text-[10px] font-medium text-slate-400 italic">
                          Excluded — normal weekly budget
                        </span>
                      </div>
                      <div className="w-16 text-right flex-shrink-0">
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
                    <div className="w-14 flex-shrink-0">
                      <p className={`text-xs font-bold leading-tight ${d.isToday ? 'text-sky-600' : 'text-slate-800 dark:text-foreground'}`}>
                        {format(d.date, 'EEE d')}
                      </p>
                      <p className="text-[10px] text-slate-400 leading-tight mt-0.5">
                        {d.isExcluded ? 'Home' : d.isToday ? 'Today' : `Day ${d.dayNum}`}
                      </p>
                    </div>

                    <div className="flex-1 relative h-6 rounded-lg bg-slate-100 dark:bg-muted/40 overflow-hidden">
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

                    <div className="w-16 text-right flex-shrink-0">
                      <p className={`text-xs font-bold tabular-nums leading-tight ${overBudget ? 'text-amber-600' : 'text-slate-900 dark:text-foreground'}`}>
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

        {/* Spending Breakdown */}
        <TripCategoryBreakdown
          tripId={trip.id}
          trip={trip}
          transactions={transactions}
          allTrips={trips}
          categories={categories}
          currency={effectiveCurrency}
          className="lg:col-span-6 rounded-2xl border-slate-200/90 bg-white dark:bg-card shadow-2xs"
        />
      </div>

      {/* ═══ QUIET STANDBY WEEKLY ALLOWANCE STRIP (WHEN TRIP FUND IS HEALTHY) ═══ */}
      {!showProminentWeeklyBackup && weeklyAllowanceInfo && weeklyAllowanceInfo.totalBudget > 0 && (
        <button
          type="button"
          onClick={() => navigate('/finance/budget')}
          className="w-full rounded-2xl border border-slate-200/80 bg-slate-50/70 hover:bg-slate-100/70 px-4 py-2.5 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer"
        >
          <span className="flex items-center gap-2 min-w-0 text-xs text-slate-600">
            <Wallet className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span className="truncate">
              <strong className="text-slate-800 tabular-nums">{fmt(weeklyAllowanceInfo.remaining)}</strong> weekly allowance on standby · sweeps to Stash Sunday if untouched
            </span>
          </span>
          <span className="text-[11px] font-bold text-slate-500 inline-flex items-center gap-1 shrink-0">
            Budget <ArrowRight className="w-3 h-3" />
          </span>
        </button>
      )}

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
