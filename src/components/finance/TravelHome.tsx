import { useMemo, useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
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
  Wallet,
  Sun,
  ArrowRight,
  BarChart3,
  Plus,
  Palmtree,
  Snowflake,
  Sparkles,
  RefreshCw,
  AlertTriangle,
  PiggyBank,
  Link2,
} from 'lucide-react';
import { format, isSameDay } from 'date-fns';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import type { FinanceTrip } from '@/hooks/useFinanceTrips';
import { useFinanceData, type FinanceTransaction, type FinanceGoal, type FinanceCategory } from '@/hooks/useFinanceData';
import { useFinanceTrips } from '@/hooks/useFinanceTrips';
import { formatCurrency } from '@/lib/financeUtils';
import { computeTripPoolStats, parseLocalDateOnly } from '@/lib/tripEngine';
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

// Decorative Palm Tree Watermark SVG
function PalmTreeWatermark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 100 100" fill="currentColor" className={className}>
      <path d="M50 90 Q 48 50 40 25 C 42 22 58 22 60 25 Q 52 50 50 90 Z" />
      <path d="M40 25 C 25 15 5 20 0 35 C 15 35 30 30 40 25 Z" />
      <path d="M60 25 C 75 15 95 20 100 35 C 85 35 70 30 60 25 Z" />
      <path d="M45 22 C 35 5 15 0 0 5 C 10 15 25 20 45 22 Z" />
      <path d="M55 22 C 65 5 85 0 100 5 C 90 15 75 20 55 22 Z" />
      <path d="M50 20 C 50 0 50 -10 50 -10 C 45 5 45 15 50 20 Z" />
    </svg>
  );
}

// Decorative Snowflake Watermark SVG
function SnowflakeWatermark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className={className}>
      <line x1="12" y1="2" x2="12" y2="22" />
      <line x1="2" y1="12" x2="22" y2="12" />
      <line x1="4.93" y1="4.93" x2="19.07" y2="19.07" />
      <line x1="4.93" y1="19.07" x2="19.07" y2="4.93" />
      <polygon points="12 6 10 4 14 4" fill="currentColor" />
      <polygon points="12 18 10 20 14 20" fill="currentColor" />
      <polygon points="6 12 4 10 4 14" fill="currentColor" />
      <polygon points="18 12 20 10 20 14" fill="currentColor" />
    </svg>
  );
}

export function TravelHome({ trip, goal, transactions, categories = [], onExitToBudget, currency }: TravelHomeProps) {
  const navigate = useNavigate();
  const finance = useFinanceData();
  const { trips } = useFinanceTrips();
  const effectiveCurrency = currency || finance.settings?.base_currency || 'GBP';
  const fmt = (n: number) => formatCurrency(n, effectiveCurrency);

  const [syncingBanks, setSyncingBanks] = useState(false);
  const [selectedDayFilter, setSelectedDayFilter] = useState<Date | null>(null);
  const [topUpOpen, setTopUpOpen] = useState(false);
  const [topUpAmount, setTopUpAmount] = useState('');
  const [toppingUp, setToppingUp] = useState(false);

  const isWinterTheme = useMemo(() => {
    const text = (trip.name + ' ' + (trip.notes || '')).toLowerCase();
    return /winter|snow|ski|alps|iceland|lapland|chamonix|zermatt/i.test(text);
  }, [trip]);

  const stats = useMemo(
    () =>
      computeTripPoolStats({
        trip,
        goal,
        transactions,
        allTrips: trips,
        convertToBase: finance.convertToBase,
      }),
    [trip, goal, transactions, trips, finance.convertToBase],
  );

  const stashGoal = useMemo(
    () =>
      finance.goals.find(
        g => (g as any).is_stash === true || (g.name || '').toLowerCase().includes('stash'),
      ) || null,
    [finance.goals],
  );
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
    } finally {
      setSyncingBanks(false);
    }
  };

  const handleTopUpFromStash = async () => {
    if (!goal || !stashGoal) return;
    const val = parseFloat(topUpAmount);
    if (!val || val <= 0) {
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

      await Promise.all([
        finance.updateGoal(stashGoal.id, {
          assigned_amount: Math.max(0, Math.round(((stashGoal.assigned_amount || 0) - deductStashNative) * 100) / 100),
        } as any),
        finance.updateGoal(goal.id, {
          assigned_amount: Math.round(((goal.assigned_amount || 0) + addGoalNative) * 100) / 100,
        } as any),
      ]);
      toast.success(`Moved ${fmt(val)} from ${stashGoal.name} → ${goal.name}`);
      setTopUpAmount('');
      setTopUpOpen(false);
    } finally {
      setToppingUp(false);
    }
  };

  const isTodayOver = stats.todayLeft < 0;
  const isPoolOver = stats.poolRemaining < 0;

  return (
    <div className="relative overflow-hidden space-y-4 sm:space-y-5 max-w-5xl mx-auto px-3 sm:px-4 py-3.5 sm:py-4 rounded-3xl bg-gradient-to-br from-sky-500/[0.08] via-sky-500/[0.02] to-amber-500/[0.03] border border-sky-500/20 shadow-sm">
      {/* Light Opacity Background Decorations Layer */}
      <div className="absolute inset-0 pointer-events-none z-0 overflow-hidden select-none">
        {isWinterTheme ? (
          <>
            <SnowflakeWatermark className="absolute -top-8 -left-8 w-56 h-56 text-sky-500 opacity-20 transform -rotate-12" />
            <SnowflakeWatermark className="absolute top-1/3 -right-12 w-72 h-72 text-sky-600 opacity-15 transform rotate-45" />
            <SnowflakeWatermark className="absolute -bottom-10 left-10 w-64 h-64 text-sky-400 opacity-20 transform rotate-12" />
          </>
        ) : (
          <>
            <PalmTreeWatermark className="absolute -top-12 -right-10 w-72 h-72 text-sky-500 opacity-20 transform rotate-12" />
            <PalmTreeWatermark className="absolute top-1/3 -left-20 w-80 h-80 text-sky-600 opacity-15 transform -rotate-45" />
            <PalmTreeWatermark className="absolute -bottom-14 right-10 w-80 h-80 text-amber-500 opacity-20 transform rotate-6" />
          </>
        )}
      </div>

      {/* Main Content */}
      <div className="relative z-10 space-y-4 sm:space-y-5">
        {/* Top Notification Banner Strip */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3 sm:px-5 rounded-2xl bg-gradient-to-r from-sky-500/15 via-sky-500/10 to-background/60 backdrop-blur-md border border-sky-500/30 text-foreground shadow-xs">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-sky-500/20 flex items-center justify-center flex-shrink-0 text-sky-600 dark:text-sky-300 font-bold text-base">
              {isWinterTheme ? <Snowflake className="w-4 h-4 text-sky-500" /> : <Palmtree className="w-4 h-4 text-sky-500" />}
            </div>
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-bold tracking-tight flex items-center gap-1.5 flex-wrap">
                <span>Holiday Mode Active</span>
                <Badge variant="outline" className="text-[10px] border-sky-500/30 text-sky-600 dark:text-sky-400 bg-sky-500/10 gap-1">
                  <Sparkles className="w-3 h-3 text-sky-500" /> Auto-Deducting Pool
                </Badge>
              </p>
              <p className="text-[11px] text-muted-foreground truncate hidden sm:block">
                Card spending during <span className="font-semibold text-foreground">{trip.name}</span> automatically deducts from your holiday pool & stays isolated from regular living spend.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Button
              size="sm"
              variant="outline"
              onClick={handleSyncBanks}
              disabled={syncingBanks}
              className="flex-1 sm:flex-initial gap-1.5 text-xs font-bold border-sky-500/40 hover:bg-sky-500/15 text-sky-700 dark:text-sky-300 bg-background/90 h-8"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingBanks ? 'animate-spin' : ''}`} />
              {syncingBanks ? 'Syncing…' : 'Sync Banks'}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={onExitToBudget}
              className="flex-1 sm:flex-initial gap-1 text-xs font-bold border-slate-300/70 hover:bg-background text-foreground bg-background/80 h-8"
            >
              Standard <ArrowRight className="w-3 h-3" />
            </Button>
          </div>
        </div>

        {/* Trip Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-2xl bg-sky-500/15 flex items-center justify-center border border-sky-500/30 shadow-xs shrink-0">
              <Plane className="w-5 h-5 sm:w-6 sm:h-6 text-sky-500" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-xl sm:text-2xl font-black tracking-tight truncate">
                  {trip.name}
                </h1>
                <Badge className="bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30 text-[11px] shrink-0">
                  Day {stats.dayIndex} of {stats.totalDays}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground flex items-center gap-1.5 mt-0.5 flex-wrap">
                <CalendarIcon className="w-3 h-3 shrink-0" />
                {startLocal && format(startLocal, 'MMM d')} → {endLocal && format(endLocal, 'MMM d, yyyy')}
                <span className="text-muted-foreground/70">· {stats.daysRemaining} day{stats.daysRemaining !== 1 ? 's' : ''} remaining</span>
              </p>
            </div>
          </div>

          {/* Quick Actions */}
          <div className="flex items-center gap-2 shrink-0">
            <LogTripExpenseDialog
              tripId={trip.id}
              tripName={trip.name}
              categories={categories}
              trigger={
                <Button size="sm" className="flex-1 sm:flex-initial gap-1.5 bg-sky-500 hover:bg-sky-600 text-white font-bold shadow-xs h-9">
                  <Plus className="w-3.5 h-3.5" /> Log Cash / Split
                </Button>
              }
            />
            {goal && stashGoal && stashBalanceBase > 0 && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setTopUpOpen(true)}
                className="flex-1 sm:flex-initial gap-1.5 bg-background/90 border-sky-200 text-sky-700 hover:bg-sky-50 font-semibold h-9"
              >
                <PiggyBank className="w-3.5 h-3.5" /> Top Up
              </Button>
            )}
          </div>
        </div>

        {/* Warning banner if no pool is linked yet */}
        {!goal && (
          <Card className="border-amber-300 bg-amber-50/80 dark:bg-amber-950/30">
            <CardContent className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <p className="text-xs text-amber-900 dark:text-amber-200">
                  No Money Pool is linked to <strong>{trip.name}</strong> yet — link your holiday pot so your balance deducts automatically!
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => navigate('/travel/trips')}
                className="gap-1.5 text-xs border-amber-400 text-amber-900 hover:bg-amber-100 shrink-0"
              >
                <Link2 className="w-3.5 h-3.5" /> Link Travel Pool
              </Button>
            </CardContent>
          </Card>
        )}

        {/* HERO: Today's Spend (Fixed math — no double subtraction!) */}
        <Card className={`border-2 bg-card/95 backdrop-blur-md shadow-sm ${isTodayOver ? 'border-amber-400/60' : 'border-sky-500/30'}`}>
          <CardContent className="p-5 sm:p-7">
            <div className="flex items-center justify-between mb-2">
              <p className={`text-xs font-bold uppercase tracking-widest flex items-center gap-1.5 ${isTodayOver ? 'text-amber-600' : 'text-sky-600 dark:text-sky-400'}`}>
                <Sun className="w-3.5 h-3.5" /> Today's Holiday Budget
              </p>
              <Badge variant="secondary" className="text-[10px] bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30 font-bold">
                Day {stats.dayIndex}/{stats.totalDays}
              </Badge>
            </div>

            {goal ? (
              <>
                <div className="flex items-baseline gap-2 mb-1 flex-wrap">
                  <span className={`text-4xl sm:text-6xl font-black tabular-nums ${isTodayOver ? 'text-amber-600' : 'text-sky-600 dark:text-sky-400'}`}>
                    {isTodayOver ? `−${fmt(Math.abs(stats.todayLeft))}` : fmt(stats.todayLeft)}
                  </span>
                  <span className="text-xs sm:text-sm font-semibold text-muted-foreground">
                    {isTodayOver ? 'over today’s pace' : 'left for today'}
                  </span>
                </div>
                <p className="text-xs sm:text-sm text-muted-foreground mb-3.5">
                  Spent <strong className="text-foreground">{fmt(stats.spentToday)}</strong> of{' '}
                  <strong className="text-foreground">{fmt(stats.dailyBudgetForToday)}</strong> today's target allowance
                </p>
                <Progress value={stats.todayPctUsed} className="h-2.5 bg-sky-500/20" />
              </>
            ) : (
              <div>
                <div className="flex items-baseline gap-2 mb-1">
                  <span className="text-4xl sm:text-5xl font-black tabular-nums text-sky-600">
                    {fmt(stats.spentToday)}
                  </span>
                  <span className="text-xs sm:text-sm font-semibold text-muted-foreground">spent today</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {fmt(stats.totalSpent)} total spent on this trip so far.
                </p>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Trip Pool Overview */}
        <Card className="bg-card/95 backdrop-blur-md border-border/80">
          <CardContent className="p-4 sm:p-6">
            <div className="flex items-center justify-between mb-3 gap-2">
              <p className="text-xs font-bold uppercase tracking-widest text-muted-foreground flex items-center gap-1.5">
                <Wallet className="w-3.5 h-3.5 text-sky-500" /> Trip Pool Overview
              </p>
              {goal && (
                <Badge variant="outline" className="text-[10px] border-sky-200 text-sky-700 bg-sky-50">
                  {goal.name}
                </Badge>
              )}
            </div>

            <div className="flex items-baseline gap-2 mb-1 flex-wrap">
              <span className={`text-3xl sm:text-4xl font-black tabular-nums ${isPoolOver ? 'text-amber-600' : 'text-foreground'}`}>
                {isPoolOver ? `−${fmt(stats.overspentAmount)}` : fmt(stats.poolRemaining)}
              </span>
              <span className="text-xs sm:text-sm text-muted-foreground">
                {isPoolOver
                  ? `over your ${fmt(stats.totalFundedBudget)} pool`
                  : `of ${fmt(stats.totalFundedBudget)} remaining`}
              </span>
            </div>

            <p className="text-xs text-muted-foreground mb-3">
              <strong className="text-foreground">{fmt(stats.totalSpent)}</strong> spent total
              {stats.preTripSpent > 0 && (
                <> ({fmt(stats.preTripSpent)} pre-trip · {fmt(stats.onTripSpent)} while away)</>
              )}
              {' '}· {stats.daysRemaining} day{stats.daysRemaining !== 1 ? 's' : ''} left
            </p>
            <Progress value={Math.min(100, stats.pctUsed)} className="h-2" />

            {/* 4-metric Pacing Strip */}
            <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="rounded-xl border bg-muted/30 p-2.5 sm:p-3">
                <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Daily Target</p>
                <p className="text-base sm:text-lg font-bold tabular-nums mt-0.5">
                  {fmt(stats.dailyBudgetEven)}
                  <span className="text-[11px] text-muted-foreground font-normal">/d</span>
                </p>
              </div>
              <div className="rounded-xl border bg-muted/30 p-2.5 sm:p-3">
                <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Avg Burn</p>
                <p className="text-base sm:text-lg font-bold tabular-nums text-sky-600 mt-0.5">
                  {fmt(stats.dailyBurnRate)}
                  <span className="text-[11px] text-muted-foreground font-normal">/d</span>
                </p>
              </div>
              <div className="rounded-xl border bg-muted/30 p-2.5 sm:p-3">
                <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">
                  {stats.pacingDelta > 0 ? 'Over Pace' : 'Under Pace'}
                </p>
                <p className={`text-base sm:text-lg font-bold tabular-nums mt-0.5 ${stats.pacingDelta > 0 ? 'text-orange-500' : 'text-emerald-600'}`}>
                  {stats.pacingDelta > 0 ? '+' : '−'}{fmt(Math.abs(stats.pacingDelta))}
                </p>
              </div>
              <div className="rounded-xl border bg-muted/30 p-2.5 sm:p-3">
                <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Projected End</p>
                <p className={`text-base sm:text-lg font-bold tabular-nums mt-0.5 ${stats.projectedTotalEnd > stats.totalFundedBudget && goal ? 'text-orange-500' : 'text-emerald-600'}`}>
                  {fmt(stats.projectedTotalEnd)}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Daily Breakdown Timeline (Tap a day to filter the feed!) */}
        <Card className="bg-card/95 backdrop-blur-md border-border/80">
          <CardContent className="p-4 sm:p-6">
            <div className="flex items-center justify-between mb-3 sm:mb-4 gap-2 flex-wrap">
              <p className="text-xs font-bold uppercase tracking-widest text-muted-foreground flex items-center gap-1.5">
                <BarChart3 className="w-3.5 h-3.5 text-sky-500" /> Daily Burn Breakdown
              </p>
              <Badge variant="outline" className="text-[10px]">
                Target {fmt(stats.dailyBudgetEven)}/day · Tap day to filter
              </Badge>
            </div>
            <div className="space-y-1.5">
              {stats.dailyBreakdown.map(d => {
                const pct = stats.maxDaySpend > 0 ? (Math.max(0, d.spent) / stats.maxDaySpend) * 100 : 0;
                const overBudget = d.spent > stats.dailyBudgetEven && stats.dailyBudgetEven > 0;
                const isSelected = Boolean(selectedDayFilter && isSameDay(selectedDayFilter, d.date));
                return (
                  <button
                    type="button"
                    key={d.dayNum}
                    onClick={() => setSelectedDayFilter(isSelected ? null : d.date)}
                    className={`w-full flex items-center gap-2.5 sm:gap-3 py-1.5 px-2 rounded-xl transition-colors text-left cursor-pointer ${
                      isSelected
                        ? 'bg-sky-500/15 ring-1 ring-sky-500/40'
                        : 'hover:bg-muted/40'
                    } ${d.isFuture ? 'opacity-45' : ''}`}
                  >
                    <div className="w-16 sm:w-20 flex-shrink-0">
                      <p className={`text-xs font-semibold ${d.isToday ? 'text-sky-600' : 'text-foreground'}`}>
                        {format(d.date, 'EEE d')}
                      </p>
                      <p className="text-[10px] text-muted-foreground">Day {d.dayNum}</p>
                    </div>
                    <div className="flex-1 relative h-6 rounded-md bg-muted/40 overflow-hidden">
                      <div
                        className={`absolute inset-y-0 left-0 rounded-md transition-all ${
                          overBudget ? 'bg-orange-500/60' : d.isToday ? 'bg-sky-500/60' : 'bg-emerald-500/50'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                      {stats.maxDaySpend > 0 && stats.dailyBudgetEven > 0 && (
                        <div
                          className="absolute inset-y-0 w-px bg-foreground/30"
                          style={{ left: `${(stats.dailyBudgetEven / stats.maxDaySpend) * 100}%` }}
                        />
                      )}
                    </div>
                    <div className="w-20 sm:w-24 text-right flex-shrink-0">
                      <p className={`text-xs sm:text-sm font-bold tabular-nums ${overBudget ? 'text-orange-600' : ''}`}>
                        {d.isFuture && d.spent === 0 ? '—' : fmt(d.spent)}
                      </p>
                      {d.txCount > 0 && (
                        <p className="text-[10px] text-muted-foreground">{d.txCount} tx</p>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </CardContent>
        </Card>

        {/* Live Trip Spend Feed (NEW — full visibility & 1-tap exclude/link!) */}
        <TripTransactionsList
          trip={trip}
          goal={goal}
          tripTransactions={stats.tripTransactions}
          allTransactions={transactions}
          categories={categories}
          baseCurrency={effectiveCurrency}
          selectedDateFilter={selectedDayFilter}
          onClearDateFilter={() => setSelectedDayFilter(null)}
          className="bg-card/95 backdrop-blur-md border-border/80"
        />

        {/* Pie Chart Category Breakdown */}
        <TripCategoryBreakdown
          tripId={trip.id}
          trip={trip}
          transactions={transactions}
          allTrips={trips}
          categories={categories}
          currency={effectiveCurrency}
          className="bg-card/95 backdrop-blur-md border-border/80"
        />

        {/* Shortcuts (Mobile-friendly responsive grid) */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <Button variant="outline" size="sm" className="bg-card/90 h-9 text-xs font-semibold" onClick={() => navigate('/travel/trips')}>
            Manage Trip & Checklist
          </Button>
          <Button variant="outline" size="sm" className="bg-card/90 h-9 text-xs font-semibold" onClick={() => navigate('/finance/transactions')}>
            All Transactions
          </Button>
          <Button variant="outline" size="sm" className="bg-card/90 h-9 text-xs font-semibold" onClick={onExitToBudget}>
            Standard Dashboard
          </Button>
        </div>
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
                  className="flex-1 text-xs"
                >
                  +{fmt(preset)}
                </Button>
              ))}
            </div>
            <Button
              onClick={handleTopUpFromStash}
              disabled={toppingUp || !topUpAmount}
              className="w-full bg-sky-600 hover:bg-sky-700 text-white font-bold"
            >
              {toppingUp ? 'Moving…' : 'Move to Holiday Pool'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
