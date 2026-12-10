import { useMemo, useState, useEffect, useRef } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';

import { useFinanceData } from '@/hooks/useFinanceData';
import { useFinanceAssumptions } from '@/hooks/useFinanceAssumptions';
import { useFixedExpenses, toWeekly, FREQ_TO_WEEKLY } from '@/hooks/useFixedExpenses';
import { useFixedExpensePayments } from '@/hooks/useFixedExpensePayments';
import { useWeeklyBoosts } from '@/hooks/useWeeklyBoosts';
import { useWeekTypes } from '@/hooks/useWeekTypes';
import { useFinanceTrips } from '@/hooks/useFinanceTrips';
import { computePolicySnapshot, computeActualSpendingIncome, computeWeekVariableSpend, computeTypicalWeeklyVariableSpend, evaluateMidMonthPotFeasibility, isInternalTransferTx, getTripInWeek } from '@/lib/policyEngine';
import { isTxInAnyTripSpend, computePoolAndTripSpendInRange, computeTripPoolStats, type PoolFundedSummaryItem } from '@/lib/tripEngine';
import { classifyIncomeTxForMonth } from '@/lib/dailyAllowanceEngine';
import { deduplicateTransactions } from '@/lib/deduplication';
import { parseCoverMeta, planOverspendCover, planUnderspendRepay, type CoverMeta, type CoverStep } from '@/lib/overspendCover';
import { isGoalArchived } from '@/lib/goalArchive';
import { formatCurrency, baseAmt, parseUkDate } from '@/lib/financeUtils';
import { getForeignCurrencyDisplay } from '@/lib/fxRates';
import { subDays, startOfDay, startOfWeek, endOfWeek, endOfMonth, addMonths, differenceInDays, format, addWeeks, subWeeks, isSameWeek, addDays } from 'date-fns';
import { Lock, ShoppingCart, PartyPopper, Zap, X, Info, TrendingDown, Calendar as CalendarIcon, Shield, Target, ChevronDown, History, Clock, Check, Plane, ChevronLeft, ChevronRight, RefreshCw, Sparkles, Loader2, PieChart as PieChartIcon } from 'lucide-react';
import { PieChart, Pie, Cell, Tooltip as RechartsTooltip, ResponsiveContainer } from 'recharts';
import { toast } from 'sonner';
import { MetricCard } from '@/components/finance/MetricCard';
import { DonutChart } from '@/components/finance/DonutChart';
import { MultiSegmentDonut } from '@/components/finance/MultiSegmentDonut';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogDescription } from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { useNavigate } from 'react-router-dom';
import { cn } from '@/lib/utils';
import FinancialReportExporterModal from '@/components/finance/FinancialReportExporterModal';




const BRAND_MAP = [
  // Transport
  { match: /\bbolt(\.eu|\.com)?\b/i, name: 'Bolt', category: 'transport' },
  { match: /\buber(?!\s*eats)\b/i, name: 'Uber', category: 'transport' },
  { match: /\blyft\b/i, name: 'Lyft', category: 'transport' },
  { match: /\btfl\b|transport for london/i, name: 'TfL', category: 'transport' },
  { match: /\btfgm\b|beenetwork/i, name: 'TfGM (Manchester)', category: 'transport' },
  { match: /national\s*rail|trainline|lner|avanti|northern rail/i, name: 'National Rail', category: 'transport' },
  // Supermarkets
  { match: /sainsbury/i, name: "Sainsbury's", category: 'supermarkets' },
  { match: /tesco/i, name: 'Tesco', category: 'supermarkets' },
  { match: /\basda\b/i, name: 'Asda', category: 'supermarkets' },
  { match: /\baldi\b/i, name: 'Aldi', category: 'supermarkets' },
  { match: /\blidl\b/i, name: 'Lidl', category: 'supermarkets' },
  { match: /waitrose/i, name: 'Waitrose', category: 'supermarkets' },
  { match: /\bco[- ]?op\b|cooperative/i, name: 'Co-op', category: 'supermarkets' },
  { match: /marks\s*&?\s*spencer|\bm&s\b/i, name: 'M&S', category: 'supermarkets' },
  { match: /morrisons/i, name: 'Morrisons', category: 'supermarkets' },
  { match: /iceland/i, name: 'Iceland', category: 'supermarkets' },
  // Pharmacies
  { match: /\bboots\b/i, name: 'Boots', category: 'pharmacies' },
  { match: /super\s*drug/i, name: 'Superdrug', category: 'pharmacies' },
  { match: /lloyds\s*pharm/i, name: 'Lloyds Pharmacy', category: 'pharmacies' },
  { match: /well\s*pharmacy/i, name: 'Well Pharmacy', category: 'pharmacies' },
  { match: /day\s*lewis/i, name: 'Day Lewis', category: 'pharmacies' },
  { match: /rowlands/i, name: 'Rowlands', category: 'pharmacies' },
  // Eating out
  { match: /deliveroo/i, name: 'Deliveroo', category: 'eatingout' },
  { match: /just\s*eat/i, name: 'Just Eat', category: 'eatingout' },
  { match: /uber\s*eats/i, name: 'Uber Eats', category: 'eatingout' },
  { match: /gousto/i, name: 'Gousto', category: 'eatingout' },
  { match: /hellofresh/i, name: 'HelloFresh', category: 'eatingout' },
  { match: /wetherspoon/i, name: 'Wetherspoons', category: 'eatingout' },
  { match: /pret\s*a\s*manger|\bpret\b/i, name: 'Pret A Manger', category: 'eatingout' },
  { match: /greggs/i, name: 'Greggs', category: 'eatingout' },
  { match: /mcdonald/i, name: "McDonald's", category: 'eatingout' },
  { match: /starbucks/i, name: 'Starbucks', category: 'eatingout' },
  { match: /costa\s*coffee|\bcosta\b/i, name: 'Costa', category: 'eatingout' },
  { match: /caff[eè]?\s*nero|\bnero\b/i, name: 'Caffè Nero', category: 'eatingout' },
  { match: /leno\s*ex\s*machina/i, name: 'Leno Ex Machina', category: 'eatingout' },
  { match: /freemount/i, name: 'Freemount', category: 'eatingout' },
  { match: /slemani/i, name: 'Slemani Restaurant', category: 'eatingout' },
];

const NOISE = /\b(london|manchester|manches|watford|leeds|birmingham|liverpool|glasgow|edinburgh|bristol|cardiff|nottingham|notting|uk|gbr|ltd|limited|plc|tickets?|purchase|payment|contactless|visa|mastercard|ref|txn|the)\b/gi;

const canonicaliseMerchant = (rawInput: string): string => {
  const raw = (rawInput || '').trim();
  if (!raw) return 'Unknown';
  for (const b of BRAND_MAP) if (b.match.test(raw)) return b.name;
  let cleaned = raw
    .replace(/[.,/\\|*#]+/g, ' ')
    .replace(/\b\d{4,}\b/g, ' ')
    .replace(/\b[a-z]{2,4}\d+[a-z0-9]*/gi, ' ')
    .replace(NOISE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) cleaned = raw;
  const words = cleaned.split(' ').slice(0, 3).join(' ');
  return words.toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
};

const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export default function FinanceBudget() {
  const finance = useFinanceData();
  const { assumptions, loading: assumptionsLoading, update: updateAssumptions } = useFinanceAssumptions();
  const { expenses: fixedExpenses, loading: fixedExpensesLoading, monthlyTotalInternal: fixedExpensesMonthly, monthlyTotal: fixedExpensesMonthlyAll } = useFixedExpenses();
  const { boosts, loading: boostsLoading, totalBoostThisWeek, addBoost, addBoostBatch, removeBoost } = useWeeklyBoosts();
  const { getWeekType, weekTypeMap, loading: weekTypesLoading } = useWeekTypes();
  const { trips, loading: tripsLoading } = useFinanceTrips();
  const { isPaidThisPeriod, markPaid, unmarkPaid, totalPaidThisMonth } = useFixedExpensePayments();
  const navigate = useNavigate();

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadingTimedOut, setLoadingTimedOut] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setLoadingTimedOut(true), 1500);
    return () => clearTimeout(timer);
  }, []);

  const handleRefreshTransactions = async () => {
    setIsRefreshing(true);
    try {
      const tasks: Promise<any>[] = [];
      if (finance.syncUpTransactions) {
        tasks.push(finance.syncUpTransactions({ skipAutoCategorize: true }));
      }
      if (finance.syncWiseTransactions) {
        tasks.push(finance.syncWiseTransactions(undefined, { skipAutoCategorize: true }));
      }
      if (finance.syncMonzoTransactions && finance.accounts.some(a => a.provider === 'monzo')) {
        tasks.push(finance.syncMonzoTransactions(undefined, { skipAutoCategorize: true }));
      }
      await Promise.allSettled(tasks);
      if (finance.categorizeTransactions) {
        await finance.categorizeTransactions();
      }
      await finance.refetch();
      toast.success('Recalculated latest weekly spending & transactions! ✨');
    } catch (err) {
      console.error('Failed to refresh transactions:', err);
      toast.error('Failed to recalculate transactions');
    } finally {
      setIsRefreshing(false);
    }
  };

  const hasTransactionsLoaded = !finance.loading || loadingTimedOut;
  const allDataReady =
    ((!finance.loading && !assumptionsLoading && !fixedExpensesLoading && !boostsLoading && !weekTypesLoading && !tripsLoading) || loadingTimedOut) &&
    hasTransactionsLoaded;
  // Background DB mutations (auto-settler) MUST NEVER run on the 1.5s loadingTimedOut fallback while transactions/goals are still empty
  const trulyReadyForMutations =
    !finance.loading &&
    finance.hasLoadedOnce &&
    !assumptionsLoading &&
    !fixedExpensesLoading &&
    !boostsLoading &&
    !weekTypesLoading &&
    !tripsLoading;

  const toGoalNative = (baseAmount: number, goalCurrency?: string | null) => {
    const oneInBase = finance.convertToBase(1, goalCurrency || baseCurrency) || 1;
    return Math.round((baseAmount / oneInBase) * 100) / 100;
  };

  const handleAddBoost = async (goalId: string, amount: number, note?: string, silent = false): Promise<boolean> => {
    const ok = await addBoost(goalId, amount, note, undefined, silent);
    if (!ok) return false;
    const goal = finance.goals.find(g => g.id === goalId);
    if (goal) {
      const currentAssigned = goal.assigned_amount || 0;
      const nativeDelta = toGoalNative(amount, goal.currency);
      const newAssigned = Math.max(0, Math.round((currentAssigned - nativeDelta) * 100) / 100);
      await finance.updateGoal(goalId, { assigned_amount: newAssigned } as any);
    }
    return true;
  };

  const handleRemoveBoost = async (boostId: string) => {
    const boost = boosts.find(b => b.id === boostId);
    const ok = await removeBoost(boostId);
    if (!ok) return;
    if (boost) {
      const goal = finance.goals.find(g => g.id === boost.goal_id);
      if (goal) {
        const currentAssigned = goal.assigned_amount || 0;
        const nativeDelta = toGoalNative(boost.amount, goal.currency);
        await finance.updateGoal(goal.id, {
          assigned_amount: Math.max(0, Math.round((currentAssigned + nativeDelta) * 100) / 100),
        } as any);
      }
    }
    toast.success(boost && boost.amount < 0 ? 'Returned weekly deduction back to budget' : 'Boost removed');
  };

  const handleFundPotFromWeeks = async (params: {
    mode: 'new' | 'existing';
    potName?: string;
    existingGoalId?: string;
    totalAmount: number;
    weeksCount: number;
    startWhen: 'this_week' | 'next_week';
    color?: string;
    saveForMonthlyPayday?: boolean;
  }) => {
    const { mode, potName, existingGoalId, totalAmount, weeksCount, startWhen, color, saveForMonthlyPayday } = params;
    const baseCur = (finance.settings?.base_currency || 'GBP').toUpperCase();
    let targetGoalId = existingGoalId || '';
    let targetGoalName = potName?.trim() || 'Savings Pot';
    let prevExistingAssigned: number | null = null;
    let prevExistingTarget: number | null = null;

    if (saveForMonthlyPayday) {
      const nextMonthDeadline = format(endOfMonth(addMonths(new Date(), 1)), 'yyyy-MM-dd');
      if (mode === 'new') {
        const created = await finance.addGoal({
          name: targetGoalName,
          description: 'Scheduled for Monthly Payday allocation',
          target_amount: totalAmount,
          assigned_amount: 0,
          currency: baseCur,
          priority: finance.goals.length + 1,
          safety_mode: 'balanced',
          color: color || '#FF2EB8',
          deadline: nextMonthDeadline,
        } as any);
        if (!created) return;
      } else if (existingGoalId) {
        const existing = finance.goals.find(g => g.id === existingGoalId);
        if (!existing) return;
        targetGoalName = existing.name;
        const nativeAdd = toGoalNative(totalAmount, existing.currency);
        const newTarget = Math.round(((existing.target_amount || 0) + nativeAdd) * 100) / 100;
        const updatedOk = await finance.updateGoal(existing.id, {
          target_amount: newTarget,
          deadline: existing.deadline || nextMonthDeadline,
        } as any);
        if (!updatedOk) return;
      }
      toast.success(
        `Saved "${targetGoalName}" (${formatCurrency(totalAmount, baseCur)}) for your next Monthly Payday split — your weekly budget stays untouched! 🗓️`,
        { duration: 7000 }
      );
      return;
    }

    if (mode === 'new') {
      const created = await finance.addGoal({
        name: targetGoalName,
        description: `Funded mid-month over ${weeksCount} week${weeksCount > 1 ? 's' : ''}`,
        target_amount: totalAmount,
        assigned_amount: totalAmount,
        currency: baseCur,
        priority: finance.goals.length + 1,
        safety_mode: 'balanced',
        color: color || '#FF2EB8',
      } as any);
      if (!created || !(created as any).id) return;
      targetGoalId = (created as any).id;
    } else if (existingGoalId) {
      const existing = finance.goals.find(g => g.id === existingGoalId);
      if (!existing) return;
      targetGoalName = existing.name;
      prevExistingAssigned = existing.assigned_amount || 0;
      prevExistingTarget = existing.target_amount || 0;
      const nativeAdd = toGoalNative(totalAmount, existing.currency);
      const newAssigned = Math.round((prevExistingAssigned + nativeAdd) * 100) / 100;
      const newTarget = Math.max(prevExistingTarget, newAssigned);
      const updatedOk = await finance.updateGoal(existing.id, {
        assigned_amount: newAssigned,
        target_amount: newTarget,
      } as any);
      if (!updatedOk) return;
    }

    const baseWeekStart = startOfWeek(new Date(), { weekStartsOn: 1 });
    const firstWeek = startWhen === 'next_week' ? addWeeks(baseWeekStart, 1) : baseWeekStart;
    const perWeekBase = Math.floor((totalAmount / weeksCount) * 100) / 100;
    const entries: { goalId: string; amount: number; weekStart: string; note?: string }[] = [];

    let allocatedSoFar = 0;
    for (let i = 0; i < weeksCount; i++) {
      const wkDate = addWeeks(firstWeek, i);
      const wkKey = format(wkDate, 'yyyy-MM-dd');
      const amt = i === weeksCount - 1
        ? Math.round((totalAmount - allocatedSoFar) * 100) / 100
        : perWeekBase;
      allocatedSoFar += amt;
      entries.push({
        goalId: targetGoalId,
        amount: -amt,
        weekStart: wkKey,
        note: `${targetGoalName} (Wk ${i + 1}/${weeksCount})`,
      });
    }

    const ok = await addBoostBatch(entries);
    if (ok) {
      toast.success(
        `Saved ${formatCurrency(totalAmount, baseCur)} into "${targetGoalName}" — taking ${formatCurrency(totalAmount / weeksCount, baseCur)}/wk over ${weeksCount} week${weeksCount > 1 ? 's' : ''}! 🎉`,
        { duration: 7000 }
      );
    } else {
      // Roll back assigned_amount so failed weekly deductions never leave phantom funded cash
      if (mode === 'new' && targetGoalId) {
        await finance.updateGoal(targetGoalId, { assigned_amount: 0 } as any);
      } else if (existingGoalId && prevExistingAssigned !== null && prevExistingTarget !== null) {
        await finance.updateGoal(existingGoalId, {
          assigned_amount: prevExistingAssigned,
          target_amount: prevExistingTarget,
        } as any);
      }
    }
  };

  const wtMap = useMemo(() => weekTypeMap(), [weekTypeMap]);

  const [selectedDate, setSelectedDate] = useState(() => new Date());

  const today = useMemo(() => new Date(), []);
  const currentWeekStart = useMemo(() => startOfWeek(today, { weekStartsOn: 1 }), [today]);
  const isCurrentWeek = useMemo(() => isSameWeek(selectedDate, today, { weekStartsOn: 1 }), [selectedDate, today]);
  
  const weekStart = useMemo(() => startOfWeek(selectedDate, { weekStartsOn: 1 }), [selectedDate]);
  const weekEnd = useMemo(() => endOfWeek(selectedDate, { weekStartsOn: 1 }), [selectedDate]);
  const isFutureWeek = useMemo(() => weekStart > currentWeekStart, [weekStart, currentWeekStart]);
  const isPastWeek = !isCurrentWeek && !isFutureWeek;
  const daysUntilWeekStarts = useMemo(
    () => (isFutureWeek ? Math.max(1, differenceInDays(startOfDay(weekStart), startOfDay(today))) : 0),
    [isFutureWeek, weekStart, today],
  );

  const weekStartKey = useMemo(() => format(weekStart, 'yyyy-MM-dd'), [weekStart]);

  const weekBoostEntries = useMemo(() => {
    return boosts.filter(b => b.week_start === weekStartKey);
  }, [boosts, weekStartKey]);

  const boostAmount = useMemo(() => {
    return weekBoostEntries.reduce((sum, b) => sum + b.amount, 0);
  }, [weekBoostEntries]);

  const baseCurrency = (finance.settings?.base_currency || 'GBP').toUpperCase();
  const fxRates = {
    AUD_GBP: 0.52,
    GBP_AUD: 1.92,
    EUR_GBP: 0.85,
    GBP_EUR: 1.18,
    USD_GBP: 0.78,
    GBP_USD: 1.28,
    ...((finance.settings?.fx_rates || {}) as Record<string, number>),
  };
  const audToGbp = fxRates['AUD_GBP'] || 0.52;
  const fmt = (n: number) => formatCurrency(n, baseCurrency);
  const fmtGbp = (n: number) => formatCurrency(baseCurrency === 'GBP' ? n : n * audToGbp, 'GBP');

  // Savings Stash: find existing goal named "Savings Stash" or marked with is_stash
  const stashGoal = useMemo(() => {
    const stashes = finance.goals.filter(g => (g as any).is_stash === true || g.name.toLowerCase().includes('stash'));
    const hasMeta = (g: any) =>
      typeof g.description === 'string' &&
      (g.description.includes('last_settled_week') || g.description.includes('closed_weeks'));
    return stashes.find(hasMeta)
      || stashes.find(g => (g.assigned_amount || 0) > 0)
      || stashes.find(g => g.currency === baseCurrency)
      || stashes[0];
  }, [finance.goals, baseCurrency]);
  const stashBalance = stashGoal ? finance.convertToBase(stashGoal.assigned_amount || 0, stashGoal.currency) : 0;

  const referenceDateForEngine = useMemo(() => {
    return isCurrentWeek ? today : weekStart;
  }, [isCurrentWeek, today, weekStart]);

  const { cleaned: dedupedTransactions } = useMemo(
    () => deduplicateTransactions(finance.transactions),
    [finance.transactions]
  );

  const snapshot = useMemo(() => {
    if (!assumptions || !allDataReady) return null;
    return computePolicySnapshot(
      assumptions, finance.accounts, dedupedTransactions,
      finance.categories, finance.goals, finance.convertToBase,
      fixedExpensesMonthly, boostAmount, wtMap, trips, fixedExpensesMonthlyAll,
      referenceDateForEngine
    );
  }, [assumptions, allDataReady, finance.accounts, dedupedTransactions, finance.categories, finance.goals, finance.convertToBase, fixedExpensesMonthly, fixedExpensesMonthlyAll, boostAmount, wtMap, trips, referenceDateForEngine]);

  // Emergency Fund Goal: find existing goal marked with is_emergency or named "Emergency"
  const emergencyGoal = useMemo(() => finance.goals.find(g => (g as any).is_emergency === true || g.name.toLowerCase().includes('emergency')), [finance.goals]);

  // Pull from stash INTO this week's fun budget (uses existing boost system)
  const handleStashWithdraw = async () => {
    if (!stashGoal || stashBalance <= 0) return;
    const amount = Math.min(50, stashBalance);
    const ok = await handleAddBoost(stashGoal.id, amount, 'Stash top-up', true);
    if (ok) {
      toast.success(`Added ${fmt(amount)} from Savings Stash to this week's budget`);
    }
  };

  const now = selectedDate;
  const dayOfWeek = isCurrentWeek 
    ? differenceInDays(today, weekStart) + 1 
    : (selectedDate < today ? 7 : 0);
  const daysLeft = isCurrentWeek 
    ? Math.max(1, 8 - dayOfWeek) 
    : (selectedDate < today ? 0 : 7);

  const currentWeekType = getWeekType(selectedDate);

  // Auto-settle previous week's performance into Savings Stash
  const settleRef = useRef<string | null>(null);

  useEffect(() => {
    if (!snapshot || !trulyReadyForMutations || !assumptions) return;
    const todayWeekStart = startOfWeek(today, { weekStartsOn: 1 });
    const thisWeekKey = format(todayWeekStart, 'yyyy-MM-dd');
    const prevWeekStart = startOfWeek(subDays(todayWeekStart, 1), { weekStartsOn: 1 });
    const prevWeekKey = format(prevWeekStart, 'yyyy-MM-dd');
    const SETTLE_VERSION = 18;

    const prevWeekSpend = computeWeekVariableSpend(
      dedupedTransactions,
      finance.categories,
      prevWeekStart,
      trips,
      finance.goals,
      finance.convertToBase,
    );
    const prevEssentialSpent = prevWeekSpend.essentialSpent;
    const prevFunSpent = prevWeekSpend.funSpent;
    const prevWeekBoost = boosts
      .filter(b => b.week_start === prevWeekKey)
      .reduce((sum, b) => sum + b.amount, 0);
    const prevWeekSnapshot = computePolicySnapshot(
      assumptions,
      finance.accounts,
      dedupedTransactions,
      finance.categories,
      finance.goals,
      finance.convertToBase,
      fixedExpensesMonthly,
      prevWeekBoost,
      wtMap,
      trips,
      fixedExpensesMonthlyAll,
      prevWeekStart,
    );

    // Strictly match last week's displayed budget: last week's Essentials + last week's Weekly Fun Budget.
    // On holiday weeks, the full weekly allowance stays live in Weekly Spending (acting as backup if the
    // Trip Fund runs out), and whatever remains unspent at week's end sweeps cleanly into Savings Stash.
    const meta: CoverMeta = parseCoverMeta(stashGoal?.description);
    const closedPrev = meta.closed_weeks?.[prevWeekKey];
    const isCurrentVersionSettled =
      meta.last_settled_week === prevWeekKey &&
      meta.settled_version === SETTLE_VERSION;

    // If last week was already settled under the current SETTLE_VERSION, lock to its original budget fields!
    // Never recompute last week's budget dynamically from live cash or today's debt.
    const isReSettle = Boolean(closedPrev && isCurrentVersionSettled);
    const totalBudget = isReSettle && closedPrev
      ? closedPrev.totalBudget
      : (prevWeekSnapshot.weeklyEssentialBudget + prevWeekSnapshot.weeklyFunBudget);
    const totalSpent = Math.round((prevEssentialSpent + prevFunSpent) * 100) / 100;
    const netDifference = Math.round((totalBudget - totalSpent) * 100) / 100;

    // Fast-exit if last week is already settled under the current version and spending has not changed
    if (isReSettle && closedPrev) {
      const spendingDiff = Math.round((totalSpent - closedPrev.totalSpent) * 100) / 100;
      if (Math.abs(spendingDiff) <= 0.02 && assumptions.last_debt_week === thisWeekKey) {
        // Spending is identical: no transactions synced late or were recategorized.
        // Return immediately with ZERO mutations — prevents refresh jumps!
        settleRef.current = `${prevWeekKey}_stable`;
        return;
      }
    }

    const localKey = `stash_settled_v${SETTLE_VERSION}_${prevWeekKey}`;

    const deltaMatches =
      isCurrentVersionSettled &&
      assumptions.last_debt_week === thisWeekKey &&
      closedPrev !== undefined &&
      Math.abs((closedPrev.totalSpent ?? 0) - totalSpent) <= 0.02 &&
      Math.abs((closedPrev.netDifference ?? 0) - netDifference) <= 0.02;

    const settleKey = `${prevWeekKey}_v${SETTLE_VERSION}_${totalSpent.toFixed(2)}_${netDifference.toFixed(2)}`;
    if (settleRef.current === settleKey) return;
    if (deltaMatches) {
      settleRef.current = settleKey;
      localStorage.setItem(localKey, 'true');
      return;
    }

    const isFirstSettleForWeek = meta.last_settled_week !== prevWeekKey || meta.settled_version !== SETTLE_VERSION;

    const doSettle = async () => {
      settleRef.current = settleKey;
      let newBorrowed = { ...(meta.borrowed || {}) };
      let steps: CoverStep[] = [];
      let carryDebt = 0;
      const potDeltas: Record<string, number> = {};

      // 1. Reverse any previous settlement effects for prevWeekKey (Stash delta + pot borrows/repays)
      //    so late transactions or recategorizations re-evaluate cleanly with ZERO hallucinated money.
      let prevRecordedStashDelta = 0;
      if (meta.last_settled_week === prevWeekKey) {
        if (typeof meta.last_settled_stash_delta === 'number') {
          prevRecordedStashDelta = meta.last_settled_stash_delta;
          // Legacy guard: older re-settle code wrote 0 when overspent instead of negative stash step
          if (prevRecordedStashDelta === 0 && meta.last_cover?.week === prevWeekKey) {
            const legacyStashTaken = meta.last_cover.steps?.find(s => s.source === 'stash')?.amount || 0;
            if (legacyStashTaken > 0) prevRecordedStashDelta = -legacyStashTaken;
          }
        } else if (meta.last_cover?.week === prevWeekKey) {
          prevRecordedStashDelta = -(meta.last_cover.steps?.find(s => s.source === 'stash')?.amount || 0);
        }

        if (meta.last_cover?.week === prevWeekKey && Array.isArray(meta.last_cover.steps)) {
          for (const prevStep of meta.last_cover.steps) {
            if (prevStep.source === 'pot' && prevStep.goalId) {
              potDeltas[prevStep.goalId] = (potDeltas[prevStep.goalId] || 0) + prevStep.amount;
              newBorrowed[prevStep.goalId] = Math.max(0, Math.round(((newBorrowed[prevStep.goalId] || 0) - prevStep.amount) * 100) / 100);
              if (newBorrowed[prevStep.goalId] <= 0) delete newBorrowed[prevStep.goalId];
            } else if (prevStep.source === 'repay' && prevStep.goalId) {
              potDeltas[prevStep.goalId] = (potDeltas[prevStep.goalId] || 0) - prevStep.amount;
              newBorrowed[prevStep.goalId] = Math.round(((newBorrowed[prevStep.goalId] || 0) + prevStep.amount) * 100) / 100;
            }
          }
        }
      }

      const currentStashBase = stashGoal
        ? Math.round(finance.convertToBase(stashGoal.assigned_amount || 0, stashGoal.currency || baseCurrency) * 100) / 100
        : 0;
      // Unclamped pre-settle balance preserves exact conservation of money even if user manually withdrew from Stash
      const rawPreSettleStashBase = Math.round((currentStashBase - prevRecordedStashDelta) * 100) / 100;
      let nextStashBase = currentStashBase;

      const buildRestoredGoalsBase = () =>
        finance.goals.map(g => {
          const baseBal = finance.convertToBase(g.assigned_amount || 0, g.currency || baseCurrency);
          const restoredBase = potDeltas[g.id] ? Math.max(0, baseBal + potDeltas[g.id]) : baseBal;
          return { ...g, assigned_amount: Math.round(restoredBase * 100) / 100 };
        });

      const runCoverPlan = (overspendBase: number, availableStashBase: number) => {
        const restoredStash = stashGoal
          ? { ...stashGoal, assigned_amount: availableStashBase }
          : null;
        const plan = planOverspendCover({
          overspend: overspendBase,
          stash: (restoredStash as any) || null,
          nextWeekFun: snapshot.baseWeeklyFun,
          goals: buildRestoredGoalsBase() as any,
          trips: trips as any,
          meta: { ...meta, borrowed: newBorrowed },
          now: new Date(),
        });
        steps = plan.steps;
        carryDebt = plan.nextWeekDeduction + plan.leftoverDebt;
        let stashTaken = 0;
        for (const s of plan.steps) {
          if (s.source === 'stash') {
            stashTaken += s.amount;
          }
          if (s.source === 'pot' && s.goalId) {
            potDeltas[s.goalId] = (potDeltas[s.goalId] || 0) - s.amount;
            newBorrowed[s.goalId] = Math.round(((newBorrowed[s.goalId] || 0) + s.amount) * 100) / 100;
          }
        }
        nextStashBase = Math.max(0, Math.round((availableStashBase - stashTaken) * 100) / 100);
      };

      if (netDifference >= 0) {
        // UNDERSPENT: 100% of weekly underspend sweeps straight into Savings Stash.
        const desiredStashBase = Math.round((rawPreSettleStashBase + netDifference) * 100) / 100;
        if (desiredStashBase >= 0) {
          nextStashBase = desiredStashBase;
        } else {
          // User already spent/moved more from Stash than the reduced underspend left behind;
          // pull Stash to £0 and cover the exact remaining shortfall via normal cover plan (zero phantom money).
          runCoverPlan(Math.abs(desiredStashBase), 0);
        }
      } else {
        // OVERSPENT: Stash -> next week (capped) -> pots lowest priority first -> leftover debt.
        // If user already spent part of a reversed sweep (rawPreSettleStashBase < 0), include that shortfall.
        const effectiveOverspend = Math.round((Math.abs(netDifference) + Math.max(0, -rawPreSettleStashBase)) * 100) / 100;
        const availablePreSettleStash = Math.max(0, rawPreSettleStashBase);
        runCoverPlan(effectiveOverspend, availablePreSettleStash);
      }

      // Exact cumulative net change applied to Stash by this week's settlement (conservation-of-money invariant)
      const actualStashChangeBase = Math.round((nextStashBase - currentStashBase) * 100) / 100;
      const recordedStashDelta = Math.round((prevRecordedStashDelta + actualStashChangeBase) * 100) / 100;

      const nextStashAmountNative = stashGoal
        ? Math.max(0, toGoalNative(nextStashBase, stashGoal.currency || baseCurrency))
        : Math.max(0, nextStashBase);

      // Keep all unspent weekly savings in Savings Stash across month boundaries
      // so Gabriella has 100% manual control to allocate Stash towards future weekly boosts or savings pots.
      const sweptMonthKey = meta.last_swept_month;
      const lastMonthSweep = meta.last_month_sweep || null;

      // Stash balance + metadata (settle marker, version, stash delta, closed_weeks lock, borrowed ledger, last cover summary) — always written
      const newMeta: CoverMeta = {
        ...meta,
        user_description: meta.user_description || 'Cash surplus',
        last_settled_week: prevWeekKey,
        settled_version: SETTLE_VERSION,
        last_settled_stash_delta: recordedStashDelta,
        last_swept_month: sweptMonthKey,
        last_month_sweep: lastMonthSweep,
        closed_weeks: {
          ...(meta.closed_weeks || {}),
          [prevWeekKey]: {
            essentialBudget: isReSettle && closedPrev
              ? closedPrev.essentialBudget
              : Math.round(prevWeekSnapshot.weeklyEssentialBudget * 100) / 100,
            baseFunBudget: isReSettle && closedPrev
              ? closedPrev.baseFunBudget
              : Math.round((prevWeekSnapshot.weeklyFunBudget - prevWeekBoost) * 100) / 100,
            boost: isReSettle && closedPrev
              ? closedPrev.boost
              : Math.round(prevWeekBoost * 100) / 100,
            totalBudget: Math.round(totalBudget * 100) / 100,
            essentialSpent: Math.round(prevEssentialSpent * 100) / 100,
            funSpent: Math.round(prevFunSpent * 100) / 100,
            totalSpent: Math.round(totalSpent * 100) / 100,
            netDifference,
          },
        },
        borrowed: newBorrowed,
        last_cover: steps.length > 0 || carryDebt > 0.01
          ? { week: prevWeekKey, overspend: Math.abs(Math.min(0, netDifference)), steps, leftoverDebt: carryDebt }
          : null,
      };
      let stashSaved = false;
      if (stashGoal) {
        stashSaved = await finance.updateGoal(stashGoal.id, {
          assigned_amount: nextStashAmountNative,
          is_stash: true,
          description: JSON.stringify(newMeta),
        } as any);
      } else {
        const createdStash = await finance.addGoal({
          name: 'Savings Stash', target_amount: 9999, currency: baseCurrency, priority: 3,
          safety_mode: 'balanced', assigned_amount: nextStashAmountNative, color: '#10b981', is_stash: true,
          description: JSON.stringify(newMeta),
        } as any);
        stashSaved = Boolean(createdStash);
      }

      if (!stashSaved) {
        settleRef.current = null;
        return;
      }

      // Apply pot changes only after Stash ledger succeeded (prevents desync on network failure)
      for (const [goalId, delta] of Object.entries(potDeltas)) {
        if (Math.abs(delta) < 0.01) continue;
        const g = finance.goals.find(x => x.id === goalId);
        if (g) {
          const nativeDelta = toGoalNative(delta, g.currency);
          await finance.updateGoal(goalId, {
            assigned_amount: Math.max(0, Math.round(((g.assigned_amount || 0) + nativeDelta) * 100) / 100),
          } as any);
        }
      }

      const prevCarryDebt = assumptions.last_debt_week === thisWeekKey ? (assumptions.carry_forward_debt || 0) : 0;

      // Debt for this week (engine only uses stored debt once a settle has run for this week)
      await updateAssumptions({ carry_forward_debt: carryDebt, last_debt_week: thisWeekKey }, true);

      // Summary toast
      const isPrevTravelWeek = Boolean(getTripInWeek(prevWeekStart, trips));
      if (isFirstSettleForWeek) {
        if (netDifference < 0) {
          const parts = steps.map(s => `${fmt(s.amount)} ${s.source === 'next_week' ? 'from next week' : `from ${s.name}`}`);
          const left = carryDebt - (steps.find(s => s.source === 'next_week')?.amount || 0);
          toast.warning(`Overspent ${fmt(Math.abs(netDifference))} last week → covered ${parts.join(', ')}${left > 0.01 ? ` · ${fmt(left)} still carried` : ''}`, { duration: 10000 });
        } else if (netDifference > 0) {
          if (isPrevTravelWeek) {
            toast.success(`Holiday week! Added ${fmt(netDifference)} unspent living allowance to Savings Stash 🏖️💰`);
          } else {
            toast.success(`Underspent ${fmt(netDifference)} last week → ${fmt(netDifference)} added to Savings Stash 💰`);
          }
        }
      } else if (isReSettle) {
        const parts: string[] = [];
        if (Math.abs(actualStashChangeBase) >= 0.01) {
          parts.push(`${actualStashChangeBase >= 0 ? '+' : '−'}${fmt(Math.abs(actualStashChangeBase))} Savings Stash`);
        }
        for (const [goalId, delta] of Object.entries(potDeltas)) {
          if (Math.abs(delta) < 0.01) continue;
          const g = finance.goals.find(x => x.id === goalId);
          parts.push(`${delta >= 0 ? '+' : '−'}${fmt(Math.abs(delta))} ${g?.name || 'Pot'}`);
        }
        const carryDiff = Math.round((carryDebt - prevCarryDebt) * 100) / 100;
        if (carryDebt > 0.01 && Math.abs(carryDiff) >= 0.01) {
          parts.push(`${fmt(carryDebt)} carried to this week`);
        } else if (prevCarryDebt > 0.01 && carryDebt <= 0.01) {
          parts.push('cleared carried debt');
        }
        if (parts.length > 0) {
          toast.info(`Updated last week's wrap-up: ${parts.join(' · ')}`, { duration: 7000 });
        }
      }

      localStorage.setItem(localKey, 'true');
    };

    doSettle();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot, trulyReadyForMutations, today, stashGoal?.id, stashGoal?.description]);

  // Fixed expenses normalized to weekly
  const fixedWeeklyItems = useMemo(() => {
    return fixedExpenses.map(e => ({
      name: e.name,
      weekly: toWeekly(e.amount, e.frequency),
      frequency: e.frequency,
    }));
  }, [fixedExpenses]);

  // Build category map
  const catMap = useMemo(() => new Map(finance.categories.map(c => [c.id, c])), [finance.categories]);

  // Dynamically derive expected weekly Venture Advisory pay from most recent actual Venture deposit
  const expectedWeeklyVenture = useMemo(() => {
    const ventureDeposits: Array<{ date: Date; amount: number }> = [];
    for (const tx of dedupedTransactions) {
      const info = classifyIncomeTxForMonth(tx, catMap);
      if (info && info.kind === 'venture' && info.amount > 0) {
        ventureDeposits.push({ date: info.rawDate, amount: info.amount });
      }
    }
    if (ventureDeposits.length === 0) return 0;
    ventureDeposits.sort((a, b) => b.date.getTime() - a.date.getTime());
    return Math.round(ventureDeposits[0].amount * 100) / 100;
  }, [dedupedTransactions, catMap]);

  // Essential categories from is_essential flag
  const essentialCatIds = useMemo(() => new Set(
    finance.categories.filter(c => c.is_essential && c.type === 'variable').map(c => c.id)
  ), [finance.categories]);

  // Categorize transactions from last 28 days + unified weekly variable spend
  const { essentials, funCategories, allVariableCategories, essentialSpentThisWeek, funSpentThisWeek, tripExcessSpentThisWeek, thisWeekByCategory, thisWeekTxns, dailySpendingStacked } = useMemo(() => {
    const cutoff = startOfDay(subDays(weekEnd, 28));
    const transactions = dedupedTransactions;

    const weekSummary = computeWeekVariableSpend(
      transactions,
      finance.categories,
      weekStart,
      trips,
      finance.goals,
      finance.convertToBase,
    );

    const spendTxns = transactions.filter(tx => {
      if (tx.amount >= 0 || tx.is_transfer || tx.is_reimbursable) return false;
      if (tx.transfer_status === 'confirmed' || tx.transfer_status === 'auto_confirmed') return false;
      if (isInternalTransferTx(tx)) return false;
      if ((tx as any).goal_id || (tx as any).is_travel_spend || (tx as any).trip_id) return false;
      if (isTxInAnyTripSpend(tx, trips)) return false;
      const d = parseUkDate(tx.posted_at);
      if (d < cutoff || d > weekEnd) return false;
      const cat = catMap.get(tx.category_id || '');
      if (cat?.exclude_from_reports) return false;
      if (cat?.type === 'income' || cat?.type === 'transfer') return false;
      const isFixedBill = Boolean(tx.is_fixed || (tx as any).fixed_expense_id || cat?.type === 'fixed');
      const overage = Number((tx as any).fixed_overage_amount) || 0;
      if (isFixedBill && overage <= 0) return false;
      return true;
    });

    const grouped = new Map<string, { name: string; color: string | null; total: number; isEssential: boolean; catId: string }>();
    for (const tx of spendTxns) {
      const catId = tx.category_id || '__uncategorised';
      const cat = catMap.get(catId);
      const isEssential = essentialCatIds.has(catId);
      const isFixedBill = Boolean(tx.is_fixed || (tx as any).fixed_expense_id || cat?.type === 'fixed');
      const effectiveAmt = isFixedBill
        ? (Number((tx as any).fixed_overage_amount) || 0)
        : Math.abs(baseAmt(tx));
      const existing = grouped.get(catId);
      if (existing) {
        existing.total += effectiveAmt;
      } else {
        grouped.set(catId, {
          name: cat?.name || 'Uncategorised',
          color: cat?.color || null,
          total: effectiveAmt,
          isEssential,
          catId,
        });
      }
    }

    // Ensure every category with spend this week is represented
    for (const [catId, spentAmt] of weekSummary.byCategory.entries()) {
      if (!grouped.has(catId) && spentAmt > 0) {
        const cat = catMap.get(catId);
        grouped.set(catId, {
          name: cat?.name || 'Uncategorised',
          color: cat?.color || null,
          total: spentAmt,
          isEssential: essentialCatIds.has(catId),
          catId,
        });
      }
    }

    const items = Array.from(grouped.values()).map(g => ({
      ...g,
      weeklyAvg: g.total / 4,
    }));

    const essentials = items.filter(i => i.isEssential).sort((a, b) => b.weeklyAvg - a.weeklyAvg);
    const funCategories = items.filter(i => !i.isEssential).sort((a, b) => b.weeklyAvg - a.weeklyAvg);

    const thisWeekByCategory = weekSummary.byCategory;
    const essentialSpentThisWeek = weekSummary.essentialSpent;
    const funSpentThisWeek = weekSummary.funSpent;
    const tripExcessSpentThisWeek = weekSummary.tripExcessSpent;
    const thisWeekTxns = weekSummary.txns;
    const dailySpendingStacked = weekSummary.daily;

    const allVariableCategories = [...essentials, ...funCategories].sort((a, b) => {
      const aSpent = thisWeekByCategory.get(a.catId) || 0;
      const bSpent = thisWeekByCategory.get(b.catId) || 0;
      return bSpent - aSpent;
    });

    return {
      essentials,
      funCategories,
      allVariableCategories,
      essentialSpentThisWeek,
      funSpentThisWeek,
      tripExcessSpentThisWeek,
      thisWeekByCategory,
      thisWeekTxns,
      dailySpendingStacked,
    };
  }, [dedupedTransactions, finance.categories, finance.goals, finance.convertToBase, weekStart, weekEnd, trips, catMap, essentialCatIds]);

  const weekPoolSpend = useMemo(() => {
    return computePoolAndTripSpendInRange({
      transactions: dedupedTransactions,
      trips,
      goals: finance.goals,
      startDate: weekStart,
      endDate: weekEnd,
      convertToBase: finance.convertToBase,
      alreadyDeduplicated: true,
    });
  }, [dedupedTransactions, trips, finance.goals, weekStart, weekEnd, finance.convertToBase]);

  const dailyPoolStacked = useMemo(() => {
    return Array.from({ length: 7 }, (_, i) => {
      const dateKey = format(addDays(weekStart, i), 'yyyy-MM-dd');
      const bucket = weekPoolSpend.byDayKey.get(dateKey);
      return {
        trip: bucket?.tripTotal ?? 0,
        pot: bucket?.potTotal ?? 0,
        total: bucket?.total ?? 0,
        entries: bucket?.entries ?? [],
      };
    });
  }, [weekStart, weekPoolSpend]);

  const [selectedCategory, setSelectedCategory] = useState<any | null>(null);
  const [selectedDayIndex, setSelectedDayIndex] = useState<number | null>(null);
  const [selectedPoolSummary, setSelectedPoolSummary] = useState<PoolFundedSummaryItem | null>(null);

  const selectedDayDate = useMemo(() => {
    if (selectedDayIndex === null) return null;
    return addDays(weekStart, selectedDayIndex);
  }, [selectedDayIndex, weekStart]);

  const selectedDayTxns = useMemo(() => {
    if (!selectedDayDate) return [];
    const targetStr = format(selectedDayDate, 'yyyy-MM-dd');
    return thisWeekTxns
      .filter(tx => format(parseUkDate(tx.posted_at), 'yyyy-MM-dd') === targetStr)
      .sort((a, b) => parseUkDate(b.posted_at).getTime() - parseUkDate(a.posted_at).getTime());
  }, [selectedDayDate, thisWeekTxns]);

  const selectedDayTotal = useMemo(() => {
    return selectedDayTxns.reduce((sum, tx) => sum + Math.abs(baseAmt(tx)), 0);
  }, [selectedDayTxns]);

  const selectedDayPoolBucket = useMemo(() => {
    if (!selectedDayDate) return null;
    return weekPoolSpend.byDayKey.get(format(selectedDayDate, 'yyyy-MM-dd')) || null;
  }, [selectedDayDate, weekPoolSpend]);

  const handleMovePoolTxToNormalBudget = async (tx: any) => {
    await finance.updateTransaction(tx.id, {
      trip_id: null,
      goal_id: null,
      is_travel_spend: false,
      raw: {
        ...((tx.raw as any) || {}),
        exclude_from_trip: true,
      },
    } as any);
    toast.success('Moved back into your normal weekly & monthly living budget');
  };

  const categoryMerchantBreakdown = useMemo(() => {
    if (!selectedCategory || !thisWeekTxns) return [] as { name: string; total: number }[];
    const map = new Map<string, number>();
    for (const tx of thisWeekTxns) {
      const catId = tx.category_id || '__uncategorised';
      if (catId !== selectedCategory.catId) continue;
      const key = canonicaliseMerchant(tx.merchant || tx.description || '');
      map.set(key, (map.get(key) || 0) + Math.abs(baseAmt(tx)));
    }
    return Array.from(map.entries())
      .map(([name, total]) => ({ name, total }))
      .sort((a, b) => b.total - a.total);
  }, [selectedCategory, thisWeekTxns]);

  // Upcoming bills
  const upcomingBills = useMemo(() => {
    return fixedExpenses.map(e => {
      const freq = e.frequency;
      let nextDueLabel: string = freq;
      let dueSoon = false;
      const paid = isPaidThisPeriod(e.id, e.frequency);
      if (freq === 'weekly') { nextDueLabel = 'Every week'; dueSoon = true; }
      else if (freq === 'fortnightly') { nextDueLabel = 'Every 2 weeks'; dueSoon = true; }
      else if (freq === 'monthly') {
        const dueDay = (e as any).due_day || 1;
        const thisMonth = new Date(now.getFullYear(), now.getMonth(), dueDay);
        const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, dueDay);
        const next = thisMonth >= startOfDay(now) ? thisMonth : nextMonth;
        const daysUntil = differenceInDays(next, startOfDay(now));
        nextDueLabel = daysUntil <= 0 ? 'Due today' : `In ${daysUntil} day${daysUntil > 1 ? 's' : ''}`;
        dueSoon = daysUntil <= 7;
      } else if (freq === 'quarterly') { nextDueLabel = 'Quarterly'; }
      else if (freq === 'yearly') { nextDueLabel = 'Yearly'; }
      return { ...e, nextDueLabel, dueSoon, paid };
    });
  }, [fixedExpenses, now, isPaidThisPeriod]);

  // Compute effective fun spent after boost offset (greedy: largest category first)
  const effectiveFunByCategory = useMemo(() => {
    const sorted = [...funCategories].sort((a, b) => {
      const aSpent = thisWeekByCategory.get(a.catId) || 0;
      const bSpent = thisWeekByCategory.get(b.catId) || 0;
      return bSpent - aSpent;
    });
    let boostRemaining = Math.max(0, boostAmount);
    const result = new Map<string, number>();
    for (const cat of sorted) {
      const actual = thisWeekByCategory.get(cat.catId) || 0;
      const offset = Math.min(boostRemaining, actual);
      result.set(cat.catId, Math.max(0, actual - offset));
      boostRemaining -= offset;
    }
    return result;
  }, [funCategories, thisWeekByCategory, boostAmount]);

  if (!allDataReady) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-bold text-foreground">Weekly Budget</h1>
        <div className="text-muted-foreground animate-pulse">Loading...</div>
      </div>
    );
  }

  if (!snapshot) return null;

  const weekLabel = `${format(weekStart, 'EEE d MMM')} – ${format(weekEnd, 'EEE d MMM')}`;
  const _dailyPace = daysLeft > 0 ? snapshot.remainingWeeklyFun / daysLeft : snapshot.remainingWeeklyFun;
  const dailyPaceLine = (snapshot.weeklyEssentialBudget + snapshot.weeklyFunBudget) / 7;
  const maxDailySpend = Math.max(
    ...dailySpendingStacked.map((d, i) => d.essential + d.fun + (dailyPoolStacked[i]?.total ?? 0)),
    dailyPaceLine,
    1
  );
  // Boost is already added to snapshot.weeklyFunBudget by the engine — don't also subtract it from spend
  const effectiveFunSpent = funSpentThisWeek;
  const funPercentSpent = snapshot.weeklyFunBudget > 0 ? Math.min((effectiveFunSpent / snapshot.weeklyFunBudget) * 100, 100) : 0;
  const essentialWeeklyBudget = snapshot.weeklyEssentialBudget;
  const essentialRemaining = snapshot.remainingEssentials;
  // Use raw budget-minus-spent to avoid double-counting from bidirectional overspend cross-subtraction
  // Same spent figures as the KPI tiles + pulse bar so every number on the page reconciles
  const combinedSafeToSpend = (snapshot.weeklyFunBudget + essentialWeeklyBudget) - (essentialSpentThisWeek + effectiveFunSpent);
  const combinedDailyPace = daysLeft > 0 ? combinedSafeToSpend / daysLeft : combinedSafeToSpend;
  const isOverBudget = combinedSafeToSpend < 0;
  const overAmount = Math.abs(combinedSafeToSpend);
  const nextMonday = addWeeks(weekStart, 1);
  const daysUntilReset = isCurrentWeek ? daysLeft : 0;

  // === Week Pulse segments (Variable spending only: Essentials + Fun) ===
  const totalWeeklyBudget = essentialWeeklyBudget + snapshot.weeklyFunBudget;
  const totalWeeklySpent = essentialSpentThisWeek + effectiveFunSpent;
  const weekNetDifference = totalWeeklyBudget - totalWeeklySpent;

  // Future weeks: show expected budget (including upcoming Thursday Venture Advisory pay) vs confirmed real budget
  const receivedVentureThisWeek = snapshot.weekAllowancePlan?.weeklyVentureBoost ?? 0;
  const hasPendingVenture = isFutureWeek && receivedVentureThisWeek <= 0.01 && expectedWeeklyVenture > 0.01;
  const pendingExpectedVenture = hasPendingVenture ? expectedWeeklyVenture : 0;
  const expectedVenturePayDate = subDays(weekStart, 4); // Thursday before weekStart funds this Mon–Sun week
  const expectedWeeklyBudget = Math.round((totalWeeklyBudget + pendingExpectedVenture) * 100) / 100;
  const expectedDailyPace = expectedWeeklyBudget / 7;

  // Weekly Income Breakdown Pie Chart slices (exact sources funding this week's allowance)
  const weeklyIncomePieSlices: Array<{
    name: string;
    value: number;
    color: string;
    pending?: boolean;
    sublabel?: string;
  }> = [];
  if (snapshot.weekAllowancePlan) {
    const plan = snapshot.weekAllowancePlan;
    if (plan.weeklyBaseSpendCap > 0.01) {
      weeklyIncomePieSlices.push({
        name: 'Gamma Salary',
        value: Math.round(plan.weeklyBaseSpendCap * 100) / 100,
        color: '#FF2EB8',
        sublabel: 'Base weekly cap',
      });
    }
    if (plan.weeklyVentureBoost > 0.01) {
      weeklyIncomePieSlices.push({
        name: 'Venture Advisory',
        value: Math.round(plan.weeklyVentureBoost * 100) / 100,
        color: '#0ea5e9',
        sublabel: 'Received weekly pay',
      });
    } else if (pendingExpectedVenture > 0.01) {
      weeklyIncomePieSlices.push({
        name: 'Venture Advisory',
        value: Math.round(pendingExpectedVenture * 100) / 100,
        color: '#7dd3fc',
        pending: true,
        sublabel: `Est. ${format(expectedVenturePayDate, 'EEE d MMM')}`,
      });
    }
    if (plan.weeklyExtraIncomeDrip > 0.01) {
      // Exact per-stream contribution across the 7 days of this week
      const streamTotals = new Map<string, number>();
      for (const d of plan.days) {
        const dom = d.date.getDate();
        for (const item of plan.activeExtraIncomeItems) {
          if (format(item.postedDate, 'yyyy-MM') === d.monthKey && dom >= item.dayOfMonth) {
            streamTotals.set(item.streamName, (streamTotals.get(item.streamName) || 0) + item.dailyBoostAmount);
          }
        }
      }
      const streamPalette = ['#10b981', '#8b5cf6', '#14b8a6', '#f97316', '#6366f1'];
      if (streamTotals.size > 0) {
        let idx = 0;
        for (const [streamName, rawAmt] of Array.from(streamTotals.entries()).sort((a, b) => b[1] - a[1])) {
          const val = Math.round(rawAmt * 100) / 100;
          if (val <= 0.01) continue;
          weeklyIncomePieSlices.push({
            name: streamName,
            value: val,
            color: streamPalette[idx % streamPalette.length],
            sublabel: 'Side income drip',
          });
          idx += 1;
        }
      } else {
        weeklyIncomePieSlices.push({
          name: 'Side Income',
          value: Math.round(plan.weeklyExtraIncomeDrip * 100) / 100,
          color: '#10b981',
          sublabel: 'Monthly drip',
        });
      }
    }
    if (boostAmount > 0.01) {
      weeklyIncomePieSlices.push({
        name: 'Stash Boost',
        value: Math.round(boostAmount * 100) / 100,
        color: '#f59e0b',
        sublabel: 'Manual top-up',
      });
    }
  }
  const weeklyIncomePieTotal = Math.round(
    weeklyIncomePieSlices.reduce((sum, s) => sum + s.value, 0) * 100,
  ) / 100;

  const pulseSegments = [
    { label: 'Essentials spent', value: essentialSpentThisWeek, color: '#0ea5e9' },
    { label: 'Fun spent', value: effectiveFunSpent, color: '#FF2EB8' },
  ];
  const pulseUsed = pulseSegments.reduce((s, x) => s + x.value, 0);
  const pulseRemaining = Math.max(0, totalWeeklyBudget - pulseUsed);
  const pulseDenom = Math.max(totalWeeklyBudget, pulseUsed, 1);

  // Insight state
  const insightTone: 'good' | 'warn' | 'bad' = isFutureWeek
    ? 'good'
    : isPastWeek
      ? (weekNetDifference >= 0 ? 'good' : 'bad')
      : (isOverBudget ? 'bad' : snapshot.carryForwardDebt > 0 ? 'warn' : 'good');

  const insightTitle = isFutureWeek
    ? (hasPendingVenture ? 'Upcoming Week · Awaiting Venture Pay' : 'Upcoming Week · Budget Pending')
    : isPastWeek
      ? (weekNetDifference > 0
          ? `Week Closed: Underspent by +${fmt(weekNetDifference)}`
          : weekNetDifference < 0
            ? `Week Closed: Overspent by −${fmt(Math.abs(weekNetDifference))}`
            : 'Week Closed: Landed On Target')
      : (isOverBudget
          ? `You're ${fmt(overAmount)} over this week`
          : snapshot.carryForwardDebt > 0
            ? `Carried from last week: −${fmt(snapshot.carryForwardDebt)}`
            : "You're on track");

  const insightSubtitle = isFutureWeek
    ? (hasPendingVenture
        ? `Expected ${fmt(expectedWeeklyBudget)} (${fmt(expectedDailyPace)}/d) · ${fmt(totalWeeklyBudget)} confirmed until ~${fmt(pendingExpectedVenture)} Venture pay lands`
        : `Starts ${format(weekStart, 'EEEE d MMM')} · Planned pace is ${fmt(dailyPaceLine)}/day across 7 days`)
    : isPastWeek
      ? (weekNetDifference > 0
          ? `Leftover ${fmt(weekNetDifference)} was automatically assigned into Savings Stash 💰`
          : weekNetDifference < 0
            ? `${fmt(Math.abs(weekNetDifference))} was automatically deducted from Savings Stash 📉`
            : 'Spending landed exactly on budget (zero net change to Savings Stash) 🎯')
      : (isOverBudget
          ? `Resets in ${daysUntilReset} day${daysUntilReset !== 1 ? 's' : ''} · overspend will be deducted next week`
          : snapshot.carryForwardDebt > 0
            ? "Fun Money budget reduced this week to settle the gap"
            : `Spending pace is ${fmt(combinedDailyPace)}/day — within budget`);

  const handleCoverFromStash = async () => {
    if (!stashGoal) return;
    const debt = snapshot?.carryForwardDebt || assumptions?.carry_forward_debt || 0;
    if (debt <= 0) return;
    const currentStashBal = stashGoal.assigned_amount || 0;
    const takeFromStash = Math.min(debt, currentStashBal);
    const newStashBal = Math.max(0, Math.round((currentStashBal - takeFromStash) * 100) / 100);
    const remainingDebt = Math.max(0, Math.round((debt - takeFromStash) * 100) / 100);

    // Deduct from stash
    await finance.updateGoal(stashGoal.id, {
      assigned_amount: newStashBal,
    } as any);

    // Update assumptions debt
    await updateAssumptions({
      carry_forward_debt: remainingDebt,
      last_debt_week: remainingDebt > 0 ? format(startOfWeek(today, { weekStartsOn: 1 }), 'yyyy-MM-dd') : (null as any),
    }, true);

    if (remainingDebt === 0) {
      toast.success(`Covered ${fmt(takeFromStash)} from Savings Stash! Full weekly budget restored 💰`);
    } else {
      toast.success(`Covered ${fmt(takeFromStash)} from Savings Stash · ${fmt(remainingDebt)} remaining on weekly budget`);
    }
  };

  const handleForgiveCarriedDebt = async () => {
    await updateAssumptions({ carry_forward_debt: 0, last_debt_week: null as any }, true);
    toast.success('Carried overspend cleared! Your full weekly budget has been restored.');
  };

  return (
    <div className="space-y-6 sm:space-y-8 w-full font-body">
      {/* Utility bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white/70 backdrop-blur-sm sm:bg-transparent p-3 sm:p-0 rounded-2xl border sm:border-0 border-pink-100 shadow-sm sm:shadow-none">
        {/* Week navigation */}
        <div className="flex items-center justify-between sm:justify-start gap-2 sm:gap-3 w-full sm:w-auto">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setSelectedDate(prev => subWeeks(prev, 1))}
            className="h-8 w-8 hover:bg-[#FF7AD1]/15 hover:text-[#FF2EB8] rounded-xl transition-all shrink-0"
            title="Previous Week"
          >
            <ChevronLeft className="w-4 h-4" />
          </Button>
          
          <div className="text-center sm:text-left flex-1 sm:flex-initial min-w-[130px]">
            <p className="text-[9px] font-bold uppercase tracking-[0.2em] text-[#FF2EB8]">Weekly Budget</p>
            <p className="text-xs sm:text-sm font-bold text-slate-800 tabular-nums">{weekLabel}</p>
          </div>

          <Button
            variant="ghost"
            size="icon"
            onClick={() => setSelectedDate(prev => addWeeks(prev, 1))}
            className="h-8 w-8 hover:bg-[#FF7AD1]/15 hover:text-[#FF2EB8] rounded-xl transition-all shrink-0"
            title="Next Week"
          >
            <ChevronRight className="w-4 h-4" />
          </Button>

          {!isCurrentWeek && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setSelectedDate(new Date())}
              className="text-[9px] h-6 px-2 rounded-lg border-pink-200/60 bg-pink-50/50 text-[#FF2EB8] hover:bg-[#FF2EB8] hover:text-white hover:border-transparent transition-all font-semibold shrink-0"
            >
              Today
            </Button>
          )}
        </div>

        {/* Action Controls (Refresh, Exporter, Badges, History) */}
        <div className="flex items-center justify-between sm:justify-end gap-2 w-full sm:w-auto pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-100">
          <Button
            variant="outline"
            size="sm"
            onClick={handleRefreshTransactions}
            disabled={isRefreshing}
            className="h-7 sm:h-8 px-2.5 sm:px-3 text-xs font-semibold rounded-xl border-pink-200/80 bg-pink-50/40 text-[#FF2EB8] hover:bg-[#FF2EB8] hover:text-white transition-all gap-1.5 shadow-none"
            title="Recalculate latest transactions and weekly spend"
          >
            <RefreshCw className={cn("w-3.5 h-3.5", isRefreshing && "animate-spin")} />
            <span>{isRefreshing ? 'Recalculating...' : 'Refresh'}</span>
          </Button>

          <div className="flex items-center gap-1.5">
            <FinancialReportExporterModal />
            {currentWeekType !== 'normal' && (
              <Badge variant="secondary" className="text-[10px]">
                {currentWeekType === 'travel' ? '🏖 Holiday' : '⚡ Exception'}
              </Badge>
            )}
            <Button
              variant="ghost"
              size="sm"
              className="gap-1.5 h-7 sm:h-8 px-2 sm:px-2.5 text-xs text-muted-foreground hover:text-slate-800 rounded-xl"
              onClick={() => navigate('/finance/history')}
            >
              <History className="w-3.5 h-3.5" />
              <span className="hidden xs:inline">History</span>
            </Button>
          </div>
        </div>
      </div>

      {/* Travel Mode Banner (active trip or partial holiday week) */}
      {(snapshot.isTravelWeek || (snapshot.weekAllowancePlan?.tripDaysCount ?? 0) > 0) && (() => {
        const tripDaysInWeek = snapshot.weekAllowancePlan?.tripDaysCount ?? 0;
        const homeDaysInWeek = snapshot.weekAllowancePlan?.homeDaysCount ?? 7;
        const weekTrip = snapshot.activeTrip || getTripInWeek(weekStart, trips);
        const weekTripGoal = weekTrip?.goal_id
          ? finance.goals.find(g => g.id === weekTrip.goal_id) || null
          : null;
        const weekTripStats = weekTrip
          ? computeTripPoolStats({
              trip: weekTrip,
              goal: weekTripGoal,
              transactions: dedupedTransactions,
              allTrips: trips,
              convertToBase: finance.convertToBase,
              now: today,
            })
          : null;
        const poolTotal = weekTripStats?.totalFundedBudget ?? snapshot.travelPoolAmount;
        const poolSpent = weekTripStats?.totalSpent ?? snapshot.travelPoolSpent;
        const poolRemaining = weekTripStats?.poolRemainingClamped ?? snapshot.travelPoolRemaining;
        const isPoolExhausted = (poolTotal > 0 && poolRemaining <= 0.005) || tripExcessSpentThisWeek > 0;

        return (
          <Card className={cn(
            "border-2 shadow-none",
            isPoolExhausted
              ? "border-amber-300/80 bg-amber-50/70 dark:bg-amber-950/30"
              : "border-sky-300/70 bg-sky-50/70 dark:bg-sky-950/30"
          )}>
            <CardContent className="p-3.5 sm:p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className={cn(
                  "w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0",
                  isPoolExhausted ? "bg-amber-500/15" : "bg-sky-500/15"
                )}>
                  <Plane className={cn("w-4 h-4", isPoolExhausted ? "text-amber-600" : "text-sky-600")} />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-bold text-foreground">
                    {weekTrip?.name || 'Holiday'} · {homeDaysInWeek === 0 ? 'Full Holiday Week' : `${tripDaysInWeek}d away · ${homeDaysInWeek}d home`}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {isPoolExhausted
                      ? `Trip Fund empty (${fmt(poolSpent)} of ${fmt(poolTotal)} used). ${
                          tripExcessSpentThisWeek > 0
                            ? `${fmt(tripExcessSpentThisWeek)} excess this week is tapping into your weekly spending allowance.`
                            : 'Any further trip spend will tap into your weekly spending allowance.'
                        }`
                      : `Trip Fund: ${fmt(poolRemaining)} of ${fmt(poolTotal)} left (${fmt(poolSpent)} spent). Your full weekly allowance stays live as backup — anything unspent sweeps to Stash when the week ends.`}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto">
                {isCurrentWeek && snapshot.isTravelWeek && (
                  <Button size="sm" className="flex-1 sm:flex-initial gap-1.5 bg-sky-500 hover:bg-sky-600 text-white text-xs font-bold" onClick={() => navigate('/')}>
                    <Plane className="w-3.5 h-3.5" /> Holiday Hub
                  </Button>
                )}
                <Button variant="outline" size="sm" className="flex-1 sm:flex-initial gap-1.5 text-xs" onClick={() => navigate(weekTrip ? `/travel/trips?trip=${weekTrip.id}` : '/travel/trips')}>
                  Manage Trip
                </Button>
              </div>
            </CardContent>
          </Card>
        );
      })()}

      {/* === EDITORIAL HERO === */}
      <div className="text-center pt-3 sm:pt-6 pb-2">
        <span className={cn(
          "text-[10px] sm:text-[11px] font-bold uppercase tracking-[0.2em]",
          isFutureWeek
            ? "text-muted-foreground/70"
            : isPastWeek
              ? (weekNetDifference >= 0 ? "text-emerald-600" : "text-amber-700")
              : (isOverBudget ? "text-amber-700" : "text-muted-foreground/70")
        )}>
          {isFutureWeek
            ? (hasPendingVenture ? 'Upcoming Week · Expected Budget' : 'Upcoming Week · Pending')
            : isPastWeek
              ? (weekNetDifference > 0 ? 'Week Closed · Underspent' : weekNetDifference < 0 ? 'Week Closed · Overspent' : 'Week Closed · On Target')
              : (isOverBudget
                  ? 'Slightly Over Budget This Week'
                  : 'Safe to Spend This Week')}
        </span>
        <h1 className={cn(
          "text-4xl xs:text-5xl sm:text-6xl md:text-7xl font-display font-black mt-2.5 sm:mt-4 mb-2 sm:mb-3 tracking-tight tabular-nums break-words",
          isFutureWeek
            ? "text-[#FF2EB8]"
            : isPastWeek
              ? (weekNetDifference >= 0 ? "text-emerald-600" : "text-amber-700")
              : (isOverBudget ? "text-amber-700" : "text-[#FF2EB8]")
        )}>
          {isFutureWeek
            ? fmt(expectedWeeklyBudget)
            : isPastWeek
              ? (weekNetDifference >= 0 ? `+${fmt(weekNetDifference)}` : `−${fmt(Math.abs(weekNetDifference))}`)
              : (isOverBudget ? `−${fmt(overAmount)}` : fmt(combinedSafeToSpend))}
        </h1>
        <p className="text-xs sm:text-base text-muted-foreground max-w-md mx-auto px-2">
          {isFutureWeek ? (
            hasPendingVenture ? (
              <>
                <span className="text-foreground font-semibold tabular-nums">{fmt(totalWeeklyBudget)}</span>{' '}
                real until{' '}
                <span className="text-sky-600 font-semibold tabular-nums">~{fmt(pendingExpectedVenture)}</span>{' '}
                Venture Advisory pay lands{' '}
                <span className="text-muted-foreground/80">(est. {format(expectedVenturePayDate, 'EEE d MMM')})</span>
                <span className="block text-[11px] sm:text-xs text-muted-foreground/80 mt-1">
                  Expected <span className="font-semibold text-foreground tabular-nums">{fmt(expectedDailyPace)}/day</span> across 7 days · Starts in {daysUntilWeekStarts} day{daysUntilWeekStarts !== 1 ? 's' : ''}
                </span>
              </>
            ) : (
              <>
                Planned budget of{' '}
                <span className="text-foreground font-semibold tabular-nums">{fmt(dailyPaceLine)}/day</span>
                {' '}across 7 days · Starts in{' '}
                <span className="text-foreground font-semibold">{daysUntilWeekStarts} day{daysUntilWeekStarts !== 1 ? 's' : ''}</span>
              </>
            )
          ) : isPastWeek ? (
            weekNetDifference > 0 ? (
                <>Auto-saved <span className="font-semibold text-emerald-600 tabular-nums">{fmt(weekNetDifference)}</span> straight into Savings Stash 💰</>
              ) : weekNetDifference < 0 ? (
                <>Auto-deducted <span className="font-semibold text-amber-700 tabular-nums">{fmt(Math.abs(weekNetDifference))}</span> from Savings Stash 📉</>
              ) : (
                <>Balanced budget · Zero net change to Savings Stash 🎯</>
              )
            ) : isOverBudget ? (
              <>No stress at all — your Savings Stash automatically covers this <span className="font-semibold text-amber-700 tabular-nums">{fmt(overAmount)}</span> so your goals stay on track.</>
            ) : snapshot.isTravelWeek && snapshot.travelPoolRemaining > 0 && tripExcessSpentThisWeek <= 0 ? (
              <>
                On standby while you're away — your <span className="font-semibold text-sky-600">Trip Fund</span> covers daily trip spend. Anything untouched sweeps to <span className="font-semibold text-emerald-600">Savings Stash</span> Sunday night.
              </>
            ) : (
              <>
                You can spend{' '}
                <span className="text-emerald-600 font-semibold tabular-nums">{fmt(combinedDailyPace)}/day</span>
                {' '}for{' '}
                <span className="text-foreground font-semibold">{daysLeft} more day{daysLeft !== 1 ? 's' : ''}</span>
              </>
            )}
          </p>

          {/* Thin progress */}
          <div className="mt-6 sm:mt-8 max-w-xs mx-auto px-4 sm:px-0">
            <div className="h-1.5 w-full bg-muted/60 rounded-full overflow-hidden">
              <div
                className={cn(
                  "h-full rounded-full transition-all",
                  isFutureWeek
                    ? "bg-muted-foreground/30"
                    : isPastWeek
                      ? (weekNetDifference >= 0 ? "bg-emerald-500" : "bg-amber-500")
                      : (isOverBudget ? "bg-amber-500" : "bg-emerald-500")
                )}
                style={{ width: `${isFutureWeek ? 0 : isPastWeek ? 100 : Math.min(100, (dayOfWeek / 7) * 100)}%` }}
              />
            </div>
            <div className="flex justify-between mt-2.5 text-[9px] sm:text-[10px] font-bold text-muted-foreground/60 uppercase tracking-widest">
              <span>{isFutureWeek ? `Starts ${format(weekStart, 'EEE d MMM')}` : isPastWeek ? format(weekStart, 'd MMM') + ' – ' + format(weekEnd, 'd MMM') : format(now, 'EEEE')}</span>
              <span>{isFutureWeek ? 'Pending (0/7d)' : isPastWeek ? 'Week Complete (7/7d)' : `${daysLeft} Day${daysLeft !== 1 ? 's' : ''} Left`}</span>
            </div>
          </div>
        </div>

      {/* === BILLS & POTS PROTECTED VERIFICATION BAR === */}
      {snapshot.weekAllowancePlan && snapshot.weekAllowancePlan.segments.length > 0 && (() => {
        const primarySeg = snapshot.weekAllowancePlan.segments[snapshot.weekAllowancePlan.segments.length - 1];
        return (
          <div className="rounded-2xl border border-emerald-200/90 bg-emerald-50/70 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-semibold text-emerald-900">
              <span className="inline-flex items-center gap-1.5">
                <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>
                  {primarySeg.monthLabel} Waterfall ({fmt(primarySeg.gammaMonthlyIncome)} Gamma):
                </span>
              </span>
              <span className="inline-flex items-center gap-1 text-slate-700">
                <Lock className="w-3 h-3 text-rose-500" />
                Fixed Bills Reserved: <strong className="text-slate-900 tabular-nums">{fmt(primarySeg.fixedBillsMonthly)}</strong>
              </span>
              <span className="inline-flex items-center gap-1 text-slate-700">
                <Target className="w-3 h-3 text-purple-600" />
                Savings Pots Locked: <strong className="text-purple-800 tabular-nums">{fmt(primarySeg.potSavingsMonthly)}</strong>
              </span>
            </div>
            <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-800 bg-amber-100/80 border border-amber-300/70 px-2.5 py-0.5 rounded-full">
              💰 Stash Pool: {fmt(stashBalance)} (Locked from weekly cap)
            </span>
          </div>
        );
      })()}

      {/* === KPI STRIP (3 colorful bento tiles) === */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
        <div className="bg-white rounded-2xl border-2 border-[#FF7AD1]/40 p-4 sm:p-5 shadow-[4px_4px_0px_0px_rgba(255,46,184,0.15)]">
          <div className="flex items-center justify-between gap-1 mb-2 flex-wrap">
            <p className="text-[#FF2EB8] text-[10px] font-display font-bold uppercase tracking-[0.15em]">
              {hasPendingVenture ? 'Expected Weekly Budget' : 'Weekly Budget'}
            </p>
            <div className="flex items-center gap-1">
              {hasPendingVenture && (
                <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-sky-50 text-sky-700 border border-sky-200 tabular-nums">
                  {fmt(totalWeeklyBudget)} real
                </span>
              )}
              {snapshot.weekAllowancePlan?.isCrossMonthWeek && (
                <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-pink-50 text-[#FF2EB8] border border-pink-200">
                  Split Month Week
                </span>
              )}
            </div>
          </div>
          <p className="text-slate-900 font-display font-black tabular-nums text-2xl sm:text-3xl leading-none">
            {fmt(isFutureWeek ? expectedWeeklyBudget : totalWeeklyBudget)}
          </p>
          <p className="text-[11px] text-slate-500 mt-1.5 font-medium">
            {fmt(essentialWeeklyBudget)} essentials · {fmt(snapshot.weeklyFunBudget + pendingExpectedVenture)} fun
          </p>

          {/* 3-Line Weekly Allowance Receipt */}
          {snapshot.weekAllowancePlan && (
            <div className="mt-2.5 pt-2.5 border-t border-slate-100 space-y-1 text-[11px]">
              {/* Line 1: Base Card Allowance from Gamma (7 days) */}
              <div className="flex items-center justify-between text-slate-600">
                <span className="truncate pr-2">
                  {snapshot.weekAllowancePlan.isCrossMonthWeek
                    ? snapshot.weekAllowancePlan.segments
                        .map(seg => `${seg.daysCount}d ${seg.shortMonthLabel} (${fmt(seg.baseDailyCap)}/d)`)
                        .join(' + ')
                    : `Base Cap (7d × ${fmt(snapshot.weekAllowancePlan.weeklyBaseSpendCap / 7)}/d)`}
                </span>
                <span className="font-bold text-slate-900 tabular-nums shrink-0">
                  {fmt(snapshot.weekAllowancePlan.weeklyBaseSpendCap)}
                </span>
              </div>

              {/* Line 2: Weekly Venture Advisory (from prior Thursday, funding this full week) */}
              {snapshot.weekAllowancePlan.weeklyVentureBoost > 0.01 && (
                <div className="flex items-center justify-between text-sky-700 font-semibold">
                  <span className="truncate pr-2">
                    + Weekly Venture Advisory
                    {snapshot.weekAllowancePlan.weeklyVentureItems.length === 1 &&
                      snapshot.weekAllowancePlan.weeklyVentureItems[0].postedDate <
                        snapshot.weekAllowancePlan.weekStart && (
                        <span className="font-normal text-sky-600/80 ml-1">
                          (from {format(snapshot.weekAllowancePlan.weeklyVentureItems[0].postedDate, 'EEE d MMM')})
                        </span>
                      )}
                  </span>
                  <span className="tabular-nums shrink-0">
                    +{fmt(snapshot.weekAllowancePlan.weeklyVentureBoost)}
                  </span>
                </div>
              )}

              {/* Expected Venture Advisory (future week where Thursday deposit hasn't landed yet) */}
              {hasPendingVenture && (
                <div className="flex items-center justify-between text-sky-600/90 font-medium border border-dashed border-sky-200 bg-sky-50/60 rounded-lg px-2 py-1">
                  <span className="truncate pr-2">
                    + Expected Venture{' '}
                    <span className="text-[10px] text-sky-500">
                      (est. {format(expectedVenturePayDate, 'EEE d MMM')})
                    </span>
                  </span>
                  <span className="tabular-nums shrink-0 font-bold">
                    ~+{fmt(pendingExpectedVenture)}
                  </span>
                </div>
              )}

              {/* Note if a Venture deposit landed this week and is queued for next week's budget */}
              {snapshot.weekAllowancePlan.queuedVentureForNextWeek > 0.01 && (
                <div className="flex items-center justify-between text-slate-400 text-[10px] font-medium">
                  <span className="truncate pr-2">
                    → Venture landed (queued for next week)
                  </span>
                  <span className="tabular-nums shrink-0">
                    +{fmt(snapshot.weekAllowancePlan.queuedVentureForNextWeek)} Mon
                  </span>
                </div>
              )}

              {/* Line 3: Other Side Income (ElevenLabs / BPG / Etsy divided by remaining days in month) */}
              {snapshot.weekAllowancePlan.weeklyExtraIncomeDrip > 0.01 && (() => {
                const byStream = new Map<string, number>();
                for (const item of snapshot.weekAllowancePlan.activeExtraIncomeItems) {
                  byStream.set(item.streamName, (byStream.get(item.streamName) || 0) + item.dailyBoostAmount);
                }
                const streamSummary = Array.from(byStream.entries())
                  .map(([name, dailySum]) => `${name} +${fmt(dailySum)}/d`)
                  .join(', ');
                return (
                  <div className="flex items-center justify-between text-emerald-700 font-semibold">
                    <span className="truncate pr-2" title={streamSummary}>
                      + Side Income ({streamSummary})
                    </span>
                    <span className="tabular-nums shrink-0">
                      +{fmt(snapshot.weekAllowancePlan.weeklyExtraIncomeDrip)}
                    </span>
                  </div>
                );
              })()}

              {/* Line 4: Manual Stash Boost or Mid-Month Pot Deduction */}
              {Math.abs(boostAmount) > 0.01 && (
                <div
                  className={cn(
                    "flex items-center justify-between font-semibold",
                    boostAmount > 0 ? "text-amber-700" : "text-[#FF2EB8]"
                  )}
                >
                  <span>{boostAmount > 0 ? '+ Manual Stash Boost' : '− Mid-Month Pot Save'}</span>
                  <span className="tabular-nums shrink-0">
                    {boostAmount > 0 ? `+${fmt(boostAmount)}` : `−${fmt(Math.abs(boostAmount))}`}
                  </span>
                </div>
              )}

              {/* Line 5: Unabsorbed Last-Week Overspend Deduction (only if Stash was empty) */}
              {snapshot.carryForwardDebt > 0.01 && (
                <div className="flex items-center justify-between text-rose-600 font-semibold">
                  <span>− Last Week Overspend</span>
                  <span className="tabular-nums shrink-0">
                    −{fmt(snapshot.carryForwardDebt)}
                  </span>
                </div>
              )}
            </div>
          )}
        </div>
        <div className={cn(
          "bg-white rounded-2xl border-2 p-4 sm:p-5",
          (isPastWeek ? weekNetDifference < 0 : !isFutureWeek && isOverBudget)
            ? "border-amber-400/50 shadow-[4px_4px_0px_0px_rgba(245,158,11,0.15)]"
            : "border-[#22C55E]/40 shadow-[4px_4px_0px_0px_rgba(34,197,94,0.15)]"
        )}>
          <p className={cn(
            "text-[10px] font-display font-bold uppercase tracking-[0.15em] mb-2",
            (isPastWeek ? weekNetDifference < 0 : !isFutureWeek && isOverBudget) ? "text-amber-800" : "text-[#166534]"
          )}>
            {isFutureWeek ? 'Pending Spend' : isPastWeek ? 'Total Spent' : 'Spent So Far'}
          </p>
          <p className={cn(
            "font-display font-black tabular-nums text-2xl sm:text-3xl leading-none",
            (isPastWeek ? weekNetDifference < 0 : !isFutureWeek && isOverBudget) ? 'text-amber-800' : 'text-slate-900'
          )}>
            {fmt(essentialSpentThisWeek + effectiveFunSpent)}
          </p>
          <p className="text-[11px] text-slate-500 mt-1.5 font-medium">
            {isFutureWeek
              ? `Starts in ${daysUntilWeekStarts}d · 0 of 7 days`
              : isPastWeek
                ? '7 of 7 days complete'
                : `Day ${dayOfWeek} of 7`}
          </p>
        </div>
        <div className="bg-white rounded-2xl border-2 border-[#FF2EB8]/40 p-4 sm:p-5 shadow-[4px_4px_0px_0px_rgba(255,46,184,0.15)]">
          <p className="text-[#FF2EB8] text-[10px] font-display font-bold uppercase tracking-[0.15em] mb-2">
            {isPastWeek ? 'Avg Daily Spend' : 'Daily Pace'}
          </p>
          <p className="text-slate-900 font-display font-black tabular-nums text-2xl sm:text-3xl leading-none">
            {fmt(isFutureWeek ? expectedDailyPace : isPastWeek ? (essentialSpentThisWeek + effectiveFunSpent) / 7 : dailyPaceLine)}
          </p>
          <p className="text-[11px] text-slate-500 mt-1.5 font-medium">
            {hasPendingVenture
              ? `expected / day (${fmt(dailyPaceLine)} real)`
              : isFutureWeek
                ? 'planned / day'
                : isPastWeek
                  ? 'actual avg / day'
                  : 'target / day'}
          </p>
        </div>
      </div>

      {/* === WEEK PULSE === */}
      <div>
        <div className="flex items-center justify-between mb-2.5">
          <p className="text-[10px] font-bold uppercase tracking-[0.15em] text-muted-foreground/70">Week Pulse</p>
          <p className="text-[10px] text-muted-foreground/60 tabular-nums">
            {fmt(pulseUsed)} of {fmt(totalWeeklyBudget)} committed
          </p>
        </div>
        <div className="flex w-full h-2.5 rounded-full overflow-hidden bg-muted/50">
          {pulseSegments.map((s, i) => s.value > 0 && (
            <div
              key={i}
              className="h-full transition-all"
              style={{ width: `${(s.value / pulseDenom) * 100}%`, backgroundColor: s.color }}
              title={`${s.label}: ${fmt(s.value)}`}
            />
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 mt-3 text-[10px] text-muted-foreground">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {pulseSegments.map((s, i) => (
              <div key={i} className="flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-sm" style={{ backgroundColor: s.color }} />
                <span>{s.label}</span>
                <span className="tabular-nums font-semibold text-foreground/80">{fmt(s.value)}</span>
              </div>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-sm bg-muted/70" />
            <span>Remaining</span>
            <span className="tabular-nums font-semibold text-foreground/80">{fmt(pulseRemaining)}</span>
          </div>
        </div>
      </div>

      {/* === CONTEXTUAL INSIGHT === */}
      <Card className={cn(
        "border shadow-sm",
        insightTone === 'bad' && "border-amber-500/25 bg-amber-500/[0.04]",
        insightTone === 'warn' && "border-amber-500/25 bg-amber-500/[0.03]",
        insightTone === 'good' && "border-border bg-card",
      )}>
        <CardContent className="p-4 sm:p-5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 sm:gap-4 min-w-0">
            <div className={cn(
              "w-9 h-9 sm:w-10 sm:h-10 rounded-full flex items-center justify-center flex-shrink-0",
              insightTone === 'good' && "bg-emerald-50 dark:bg-emerald-500/10",
              insightTone === 'warn' && "bg-amber-500/10",
              insightTone === 'bad' && "bg-amber-500/10",
            )}>
              {insightTone === 'good' && <Check className="w-4 h-4 sm:w-5 sm:h-5 text-emerald-600" />}
              {insightTone === 'warn' && <History className="w-4 h-4 sm:w-5 sm:h-5 text-amber-600" />}
              {insightTone === 'bad' && <Sparkles className="w-4 h-4 sm:w-5 sm:h-5 text-amber-600" />}
            </div>
            <div className="min-w-0 flex-1">
              <p className={cn(
                "text-sm font-semibold truncate",
                insightTone === 'good' && "text-foreground",
                insightTone === 'warn' && "text-amber-700 dark:text-amber-400",
                insightTone === 'bad' && "text-amber-800",
              )}>{insightTitle}</p>
              <p className="text-xs text-muted-foreground line-clamp-2 sm:line-clamp-none">{insightSubtitle}</p>
            </div>
          </div>
          {isCurrentWeek && snapshot.carryForwardDebt > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap shrink-0">
              {stashBalance > 0 && (
                <Button
                  size="sm"
                  onClick={handleCoverFromStash}
                  className="text-xs h-7 px-3 rounded-lg bg-[#FF2EB8] hover:bg-[#E026A2] text-white font-semibold cursor-pointer shadow-xs"
                >
                  Pay from Stash ({fmt(stashBalance)})
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={handleForgiveCarriedDebt}
                className="text-xs h-7 px-2.5 rounded-lg border-amber-300 text-amber-900 bg-amber-50 hover:bg-amber-100 font-semibold shrink-0 cursor-pointer"
              >
                Reset & Restore
              </Button>
            </div>
          )}
          <Badge variant="outline" className="text-[10px] whitespace-nowrap hidden sm:inline-flex">
            {isFutureWeek ? `Starts in ${daysUntilWeekStarts}d` : isPastWeek ? 'Closed' : `Resets in ${daysUntilReset}d`}
          </Badge>
        </CardContent>
      </Card>

      {/* === DETAIL DRILL-DOWNS (Essentials / Fun / Bills) === */}
      <div>
        <p className="text-[10px] font-bold uppercase tracking-[0.15em] text-muted-foreground/75 mb-3">Pool Breakdown</p>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <MetricCard
            label={isFutureWeek ? "Pending Spend" : isPastWeek ? "Total Spent" : "Spent This Week"}
            value={fmt(essentialSpentThisWeek + effectiveFunSpent)}
            icon={Zap}
            delta={`of ${fmt(totalWeeklyBudget)}`}
            deltaType="neutral"
            subtitle={<span>{isFutureWeek ? `Starts in ${daysUntilWeekStarts}d` : isPastWeek ? "7 of 7 days complete" : `Day ${dayOfWeek} of 7`} · <span className="text-muted-foreground/50">{fmtGbp(essentialSpentThisWeek + effectiveFunSpent)}</span></span>}
            valueClassName="text-foreground"
            className="bg-white border-2 border-slate-200 shadow-[4px_4px_0px_0px_rgba(15,23,42,0.04)]"
          />
          <MetricCard
            label="Runway"
            value={(() => {
              const rw = Math.floor(snapshot.runwayWeeks);
              const runwayMonths = Math.floor(rw / 4.33);
              const remainderWeeks = Math.max(0, rw - Math.round(runwayMonths * 4.33));
              return runwayMonths > 0
                ? `~${runwayMonths}mo ${remainderWeeks > 0 ? remainderWeeks + 'w' : ''}`
                : `~${rw}w`;
            })()}
            icon={Shield}
            delta={`Until ${format(addWeeks(now, Math.floor(snapshot.runwayWeeks)), 'MMMM do')}`}
            deltaType="neutral"
            subtitle="Incl. emergency · ex. saving pots"
            className="bg-white border-2 border-pink-200 shadow-[4px_4px_0px_0px_rgba(255,46,184,0.06)]"
          />
          <MetricCard
            label="Fixed Bills (Monthly)"
            value={fmt(snapshot.weeklyFixedCosts * 4.33)}
            icon={Lock}
            delta="/month"
            deltaType="neutral"
            subtitle={<span className="text-[#FF2EB8] font-semibold hover:underline">View in Monthly Report →</span>}
            valueClassName="text-slate-700"
            className="bg-white border-2 border-slate-200 shadow-[4px_4px_0px_0px_rgba(15,23,42,0.04)] cursor-pointer hover:border-[#FF2EB8]/40 transition-all"
            onAction={() => navigate('/finance/monthly')}
          />
          {snapshot.isTravelWeek ? (
            <MetricCard
              label="Travel Pool"
              value={fmt(snapshot.travelPoolRemaining)}
              icon={Plane}
              delta={`/${fmt(snapshot.travelPoolAmount)}`}
              deltaType="neutral"
              subtitle={<span>{fmt(snapshot.travelPoolSpent)} spent · <span className="text-muted-foreground/50">{fmtGbp(snapshot.travelPoolRemaining)} left</span></span>}
              valueClassName="text-sky-500"
              className="bg-white border-2 border-sky-200 shadow-[4px_4px_0px_0px_rgba(14,165,233,0.06)]"
              onAction={() => navigate('/travel/trips')}
            />
          ) : (
            <MetricCard
              label="Weekly Safe to Spend"
              value={fmt(combinedSafeToSpend)}
              icon={PartyPopper}
              delta={`/${fmt(totalWeeklyBudget)}`}
              deltaType="neutral"
              subtitle={
                <span className="flex flex-col gap-0.5">
                  <span>{fmt(essentialSpentThisWeek + effectiveFunSpent)} spent · <span className="text-muted-foreground/50">{fmtGbp(combinedSafeToSpend)} left</span></span>
                  {snapshot.carryForwardDebt > 0 && (
                    <span className="text-[10px] text-destructive/80">
                      −{fmt(snapshot.carryForwardDebt)} last week overspend
                    </span>
                  )}
                </span>
              }
              valueClassName={combinedSafeToSpend < 0 ? "text-destructive" : "text-[#FF2EB8]"}
              className="bg-white border-2 border-pink-200 shadow-[4px_4px_0px_0px_rgba(255,46,184,0.06)]"
              onAction={handleStashWithdraw}
              actionDisabled={stashBalance <= 0}
            />
          )}
        </div>
      </div>






      {/* === DAILY SPENDING TIMELINE + INCOME BREAKDOWN PIE CHART === */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      <Card className="lg:col-span-7">
        <CardContent className="p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <CalendarIcon className="w-3.5 h-3.5 text-muted-foreground" />
              <p className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
                Daily Spending — {isFutureWeek ? 'Upcoming Week' : isPastWeek ? 'Selected Week' : 'This Week'}
              </p>
            </div>
            {weekPoolSpend.totalPoolSpend > 0 && (
              <span className="inline-flex items-center gap-1 text-[10px] font-bold text-sky-700 bg-sky-50 border border-dashed border-sky-300 px-2 py-0.5 rounded-full tabular-nums">
                <Plane className="w-2.5 h-2.5" />
                +{fmt(weekPoolSpend.totalPoolSpend)} from pools (excl. from weekly cap)
              </span>
            )}
          </div>
          <div className="flex items-end gap-1 h-28">
            {dailySpendingStacked.map((day, i) => {
              const isToday = isCurrentWeek && i === dayOfWeek - 1;
              const isFuture = isFutureWeek || (isCurrentWeek && i >= dayOfWeek);
              const isTripDay = Boolean(snapshot.weekAllowancePlan?.days?.[i]?.isTripDay);
              const livingTotal = day.essential + day.fun;
              const poolDay = dailyPoolStacked[i] || { trip: 0, pot: 0, total: 0, entries: [] };
              const hasPoolSpend = poolDay.total > 0;
              const combinedTotal = livingTotal + poolDay.total;

              const essentialHeight = maxDailySpend > 0 ? (day.essential / maxDailySpend) * 100 : 0;
              const funHeight = maxDailySpend > 0 ? (day.fun / maxDailySpend) * 100 : 0;
              const tripHeight = maxDailySpend > 0 ? (poolDay.trip / maxDailySpend) * 100 : 0;
              const potHeight = maxDailySpend > 0 ? (poolDay.pot / maxDailySpend) * 100 : 0;
              const isSelected = selectedDayIndex === i;

              const tooltipParts = [`Click to view transactions for ${DAY_LABELS[i]}`];
              if (isTripDay) tooltipParts.push('Holiday day (Trip Fund primary)');
              if (livingTotal > 0) tooltipParts.push(`Weekly budget: ${fmt(livingTotal)}`);
              if (poolDay.trip > 0) tooltipParts.push(`Trip pool: ${fmt(poolDay.trip)} (excluded)`);
              if (poolDay.pot > 0) tooltipParts.push(`Savings pot: ${fmt(poolDay.pot)} (excluded)`);

              return (
                <div
                  key={i}
                  onClick={() => setSelectedDayIndex(i)}
                  className={cn(
                    "flex-1 flex flex-col items-center gap-1 cursor-pointer rounded-xl p-1 transition-all hover:bg-slate-100 group relative",
                    isSelected && "bg-slate-100 ring-2 ring-primary/50"
                  )}
                  title={tooltipParts.join(' · ')}
                >
                  <div className="min-h-[22px] flex flex-col items-center justify-end leading-none gap-0.5">
                    {hasPoolSpend && (
                      <span
                        className={cn(
                          "text-[8.5px] tabular-nums font-bold px-1 py-0.5 rounded border border-dashed leading-none whitespace-nowrap",
                          poolDay.trip > 0
                            ? "text-sky-700 bg-sky-50 border-sky-300"
                            : "text-indigo-700 bg-indigo-50 border-indigo-300"
                        )}
                      >
                        {poolDay.trip > 0 ? '✈' : '🎯'} {fmt(poolDay.total)}
                      </span>
                    )}
                    {livingTotal > 0 && (
                      <span className="text-[9px] tabular-nums font-semibold text-muted-foreground group-hover:text-foreground">
                        {fmt(livingTotal)}
                      </span>
                    )}
                  </div>
                  <div className="w-full flex flex-col items-stretch justify-end" style={{ height: '64px' }}>
                    {isFuture && !hasPoolSpend ? (
                      <div className="w-full rounded-t bg-muted/40" style={{ height: '8%' }} />
                    ) : (
                      <>
                        {/* Hatched Pool Spend on top (visually separated from solid living spend) */}
                        {poolDay.pot > 0 && (
                          <div
                            className={cn(
                              "w-full rounded-t transition-all group-hover:brightness-105 border border-dashed border-indigo-500/80",
                              (poolDay.trip <= 0 && livingTotal > 0) && "mb-0.5"
                            )}
                            style={{
                              height: `${Math.max(potHeight, 8)}%`,
                              backgroundImage: 'repeating-linear-gradient(-45deg, rgba(99,102,241,0.75), rgba(99,102,241,0.75) 4px, rgba(224,231,255,0.95) 4px, rgba(224,231,255,0.95) 8px)',
                            }}
                          />
                        )}
                        {poolDay.trip > 0 && (
                          <div
                            className={cn(
                              "w-full transition-all group-hover:brightness-105 border border-dashed border-sky-500/85",
                              poolDay.pot <= 0 && "rounded-t",
                              livingTotal > 0 && "mb-0.5"
                            )}
                            style={{
                              height: `${Math.max(tripHeight, 8)}%`,
                              backgroundImage: 'repeating-linear-gradient(-45deg, rgba(14,165,233,0.78), rgba(14,165,233,0.78) 4px, rgba(224,242,254,0.95) 4px, rgba(224,242,254,0.95) 8px)',
                            }}
                          />
                        )}
                        {/* Fun (solid pink) */}
                        {day.fun > 0 && (
                          <div
                            className="w-full rounded-t transition-all group-hover:brightness-110"
                            style={{
                              height: `${Math.max(funHeight, 4)}%`,
                              backgroundColor: '#FF2EB8',
                            }}
                          />
                        )}
                        {/* Essential (solid blue) */}
                        {day.essential > 0 && (
                          <div
                            className={`w-full transition-all group-hover:brightness-110 ${day.fun <= 0 ? 'rounded-t' : ''}`}
                            style={{
                              height: `${Math.max(essentialHeight, 4)}%`,
                              backgroundColor: '#0ea5e9',
                            }}
                          />
                        )}
                        {combinedTotal === 0 && (
                          <div className="w-full rounded-t bg-muted/30 group-hover:bg-muted/50" style={{ height: '2%' }} />
                        )}
                      </>
                    )}
                  </div>
                  <span className={`text-[9px] font-medium inline-flex items-center gap-0.5 ${isToday ? 'text-primary font-bold' : isTripDay ? 'text-sky-600 font-semibold' : 'text-muted-foreground'}`}>
                    {DAY_LABELS[i]}{isTripDay && <span className="text-[8px] leading-none">✈</span>}
                  </span>
                </div>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[10px] text-muted-foreground">
            <div className="flex items-center gap-1">
              <div className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: '#0ea5e9' }} />
              <span>Essentials</span>
            </div>
            <div className="flex items-center gap-1">
              <div className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: '#FF2EB8' }} />
              <span>Fun</span>
            </div>
            {(weekPoolSpend.totalTripSpend > 0 || (snapshot.weekAllowancePlan?.tripDaysCount ?? 0) > 0) && (
              <div className="flex items-center gap-1">
                <div
                  className="w-2.5 h-2.5 rounded-sm border border-dashed border-sky-500"
                  style={{
                    backgroundImage: 'repeating-linear-gradient(-45deg, rgba(14,165,233,0.78), rgba(14,165,233,0.78) 2px, rgba(224,242,254,0.95) 2px, rgba(224,242,254,0.95) 4px)',
                  }}
                />
                <span className="text-sky-700 font-medium">Trip Pool (excl.)</span>
              </div>
            )}
            {weekPoolSpend.totalPotSpend > 0 && (
              <div className="flex items-center gap-1">
                <div
                  className="w-2.5 h-2.5 rounded-sm border border-dashed border-indigo-500"
                  style={{
                    backgroundImage: 'repeating-linear-gradient(-45deg, rgba(99,102,241,0.75), rgba(99,102,241,0.75) 2px, rgba(224,231,255,0.95) 2px, rgba(224,231,255,0.95) 4px)',
                  }}
                />
                <span className="text-indigo-700 font-medium">Savings Pot (excl.)</span>
              </div>
            )}
            <div className="ml-auto flex items-center gap-1.5">
              <div className="w-3 h-0.5 bg-muted-foreground/40 rounded" />
              <span>Pace: {fmt(isFutureWeek ? expectedDailyPace : dailyPaceLine)}/day</span>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* === WEEKLY INCOME BREAKDOWN PIE CHART === */}
      <Card className="lg:col-span-5">
        <CardContent className="p-4 flex flex-col justify-between h-full gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <PieChartIcon className="w-3.5 h-3.5 text-[#FF2EB8]" />
              <p className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
                Income Breakdown
              </p>
            </div>
            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-pink-50 text-[#FF2EB8] border border-pink-200/80 tabular-nums">
              {hasPendingVenture ? `Est. ${fmt(weeklyIncomePieTotal)}` : fmt(weeklyIncomePieTotal)}
            </span>
          </div>

          {weeklyIncomePieSlices.length > 0 ? (
            <div className="flex items-center gap-3 sm:gap-4">
              <div className="relative w-[132px] h-[132px] shrink-0">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={weeklyIncomePieSlices}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={38}
                      outerRadius={58}
                      paddingAngle={weeklyIncomePieSlices.length > 1 ? 2.5 : 0}
                      stroke="none"
                    >
                      {weeklyIncomePieSlices.map((slice, idx) => (
                        <Cell
                          key={`${slice.name}-${idx}`}
                          fill={slice.color}
                          fillOpacity={slice.pending ? 0.65 : 1}
                          stroke={slice.pending ? '#0284c7' : 'none'}
                          strokeDasharray={slice.pending ? '3 2' : undefined}
                          strokeWidth={slice.pending ? 1.25 : 0}
                        />
                      ))}
                    </Pie>
                    <RechartsTooltip
                      formatter={(val: number, name: string) => {
                        const pct = weeklyIncomePieTotal > 0 ? Math.round((val / weeklyIncomePieTotal) * 100) : 0;
                        return [`${fmt(val)} (${pct}%)`, name];
                      }}
                      contentStyle={{
                        borderRadius: '10px',
                        border: '1px solid #e2e8f0',
                        fontSize: '11px',
                        fontWeight: 600,
                        padding: '6px 10px',
                      }}
                    />
                  </PieChart>
                </ResponsiveContainer>
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
                  <span className="text-xs font-black tabular-nums text-slate-900 leading-tight">
                    {fmt(weeklyIncomePieTotal)}
                  </span>
                  <span className="text-[9px] font-semibold text-muted-foreground uppercase tracking-wider">
                    {hasPendingVenture ? 'expected' : 'weekly'}
                  </span>
                </div>
              </div>

              <div className="flex-1 min-w-0 space-y-2">
                {weeklyIncomePieSlices.map((slice, idx) => {
                  const pct = weeklyIncomePieTotal > 0 ? Math.round((slice.value / weeklyIncomePieTotal) * 100) : 0;
                  return (
                    <div key={`${slice.name}-${idx}`} className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={cn(
                            "w-2.5 h-2.5 rounded-full shrink-0",
                            slice.pending && "border border-dashed border-sky-600"
                          )}
                          style={{ backgroundColor: slice.color }}
                        />
                        <div className="min-w-0">
                          <p className="font-semibold text-slate-800 truncate leading-tight">
                            {slice.name}
                            {slice.pending && (
                              <span className="ml-1 text-[9px] font-bold text-sky-600 uppercase">est.</span>
                            )}
                          </p>
                          {slice.sublabel && (
                            <p className="text-[10px] text-muted-foreground truncate leading-tight">
                              {slice.sublabel}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="text-right shrink-0 tabular-nums">
                        <p className="font-bold text-slate-900 leading-tight">
                          {slice.pending ? `~${fmt(slice.value)}` : fmt(slice.value)}
                        </p>
                        <p className="text-[10px] text-muted-foreground leading-tight">{pct}%</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="py-8 text-center text-xs text-muted-foreground">
              No income sources recorded for this week.
            </div>
          )}

          {(hasPendingVenture || boostAmount < -0.01 || snapshot.carryForwardDebt > 0.01) && (
            <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-1 text-[10px] text-muted-foreground">
              {hasPendingVenture && (
                <span>
                  <strong className="text-slate-700 tabular-nums">{fmt(totalWeeklyBudget)}</strong> real ·{' '}
                  <strong className="text-sky-600 tabular-nums">~{fmt(pendingExpectedVenture)}</strong> pending Venture
                </span>
              )}
              {boostAmount < -0.01 && (
                <span className="text-[#FF2EB8] font-semibold tabular-nums">
                  −{fmt(Math.abs(boostAmount))} mid-month pot save
                </span>
              )}
              {snapshot.carryForwardDebt > 0.01 && (
                <span className="text-rose-600 font-semibold tabular-nums">
                  −{fmt(snapshot.carryForwardDebt)} carried debt
                </span>
              )}
            </div>
          )}
        </CardContent>
      </Card>
      </div>

      {/* === HOW THIS IS CALCULATED === */}
      {(() => {
        const s = snapshot.split;
        const essentialsMonthly = essentialWeeklyBudget * 4.33;
        const row = (label: string, val: string, sub?: string, cls = 'text-slate-900') => (
          <div className="flex items-start justify-between gap-4 py-2">
            <div><p className="text-sm font-semibold text-slate-800">{label}</p>{sub && <p className="text-[11px] text-slate-500">{sub}</p>}</div>
            <p className={cn('text-sm font-bold tabular-nums shrink-0', cls)}>{val}</p>
          </div>
        );
        return (
          <Collapsible>
            <div className="bg-white rounded-2xl border border-pink-200/60 p-4 sm:p-5">
              <CollapsibleTrigger className="w-full flex items-center justify-between text-left">
                <span className="text-xs font-bold uppercase tracking-[0.15em] text-[#FF2EB8]">How this is calculated</span>
                <ChevronDown className="w-4 h-4 text-slate-400" />
              </CollapsibleTrigger>
              <CollapsibleContent className="mt-3 divide-y divide-slate-100">
                {(() => {
                  const ai = computeActualSpendingIncome(finance.transactions, finance.categories, referenceDateForEngine);
                  return (
                    <>
                      {row(
                        'Baseline monthly income (Gamma + VA)',
                        `+${fmt(s.monthlyIncome)}`,
                        ai.isLate
                          ? `⚠️ Pay not landed yet — using last month (${format(ai.cycleStart, 'MMM yyyy')}) as a guide`
                          : `${format(ai.cycleStart, 'd MMM')} → ${ai.nextPayday ? format(ai.nextPayday, 'd MMM') : '—'}`,
                        'text-emerald-600'
                      )}
                      {ai.gamma > 0 && (
                        <div className="flex justify-between pl-4 py-1 text-[11px] text-slate-500">
                          <span>Gamma Salary {ai.gammaDate ? `(paid ${format(ai.gammaDate, 'd MMM')})` : ''}</span>
                          <span className="tabular-nums">{fmt(ai.gamma)}</span>
                        </div>
                      )}
                      {ai.venture > 0 && (
                        <div className="flex justify-between pl-4 py-1 text-[11px] text-slate-500">
                          <span>Venture Advisory</span>
                          <span className="tabular-nums">{fmt(ai.venture)}</span>
                        </div>
                      )}
                      {row('Fixed bills', `−${fmt(s.mandatoryAmount)}`, 'All fixed expenses (including externally-paid)', 'text-rose-600')}
                      {row('Variable essentials', `−${fmt(essentialsMonthly)}`, 'Higher of your estimate or normal-week average', 'text-rose-600')}
                      {row('Saving goals', `−${fmt(s.goalSavingsAmount)}`, 'Pools with deadlines: remaining ÷ weeks left (capped at remaining balance)', 'text-rose-600')}
                      {row('Base fun money (monthly)', `=${fmt(s.funAmount)}`, `÷ 4.33 = ${fmt(snapshot.baseWeeklyFun)}/wk base weekly fun`)}
                      {ai.otherItems.length > 0 && (
                        <div className="py-2">
                          <div className="flex items-start justify-between gap-4">
                            <div>
                              <p className="text-sm font-semibold text-slate-800">Extra side income (paced over month)</p>
                              <p className="text-[11px] text-slate-500">Each extra payment is divided by the weeks left in the month</p>
                            </div>
                            <p className="text-sm font-bold tabular-nums text-emerald-600">+{fmt(ai.otherWeeklyBonus)}/wk</p>
                          </div>
                          <div className="mt-1 space-y-0.5">
                            {ai.otherItems.map((o, i) => (
                              <div key={i} className="flex justify-between pl-4 py-0.5 text-[11px] text-slate-500">
                                <span>
                                  {o.name} ({fmt(o.amount)} on {format(o.date, 'd MMM')} ÷ {o.weeksSpread} {o.weeksSpread === 1 ? 'wk' : 'wks'} left)
                                </span>
                                <span className="tabular-nums text-emerald-600 font-semibold">+{fmt(o.perWeek)}/wk</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                      {row(
                        'Weekly budget',
                        fmt(totalWeeklyBudget),
                        `${fmt(essentialWeeklyBudget)} essentials + ${fmt(snapshot.baseWeeklyFun)} base fun${ai.otherWeeklyBonus > 0 ? ` + ${fmt(ai.otherWeeklyBonus)} paced extra income` : ''}${boostAmount ? ` + ${fmt(boostAmount)} boost` : ''}${snapshot.carryForwardDebt ? ` − ${fmt(snapshot.carryForwardDebt)} carried debt` : ''}`
                      )}
                    </>
                  );
                })()}
              </CollapsibleContent>
            </div>
          </Collapsible>
        );
      })()}

      {/* === WEEKLY SPENDING === */}
      <Card className="border-border/60">
        <CardContent className="p-5 space-y-5">
          <div className="flex items-center gap-2">
            <span className="w-1 h-4 rounded-full bg-[#FF2EB8]" />
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Weekly Spending · This Week
            </p>
          </div>

          {/* Hero: Left to Spend */}
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 sm:gap-4">
            <div>
              <p className="text-[10px] sm:text-[11px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">Left to Spend</p>
              <p className={`text-2xl sm:text-3xl font-black tracking-tight tabular-nums ${combinedSafeToSpend < 0 ? 'text-amber-700' : 'text-foreground'}`}>
                {combinedSafeToSpend < 0 ? `−${fmt(Math.abs(combinedSafeToSpend))}` : fmt(combinedSafeToSpend)}
              </p>
            </div>
            <div className="text-left sm:text-right text-xs font-medium text-muted-foreground tabular-nums space-y-0.5">
              <div>{fmt(essentialSpentThisWeek + funSpentThisWeek)} of {fmt(totalWeeklyBudget)}</div>
              {snapshot.boostAmount > 0 && <div className="text-emerald-600 font-semibold">+{fmt(snapshot.boostAmount)} boosts</div>}
              {snapshot.carryForwardDebt > 0 && <div className="text-amber-700 font-semibold">−{fmt(snapshot.carryForwardDebt)} last week overspend</div>}
            </div>
          </div>

          {/* Where it's going */}
          {allVariableCategories.length > 0 && (
            <div className="pt-4 border-t border-border/50">
              <div className="flex flex-col md:flex-row items-center justify-between gap-6">
                <div className="w-full flex justify-center md:hidden pb-2">
                  <MultiSegmentDonut
                    segments={allVariableCategories.map((cat) => ({
                      color: cat.color || '#FF2EB8',
                      value: thisWeekByCategory.get(cat.catId) || 0,
                      label: cat.name,
                    }))}
                    total={totalWeeklyBudget}
                    size={120}
                    centerTop={fmt(essentialSpentThisWeek + funSpentThisWeek)}
                    centerBottom={`/ ${fmt(totalWeeklyBudget)}`}
                  />
                </div>
                <div className="flex flex-col gap-2.5 w-full md:flex-1 min-w-0">
                  {allVariableCategories.map((cat) => {
                    const actualSpent = thisWeekByCategory.get(cat.catId) || 0;
                    return (
                      <button
                        key={cat.catId}
                        onClick={() => setSelectedCategory(cat)}
                        className="flex items-center gap-2.5 w-full text-left p-1.5 -m-1 rounded-lg hover:bg-muted/40 transition-colors"
                      >
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: cat.color || '#FF2EB8' }}
                        />
                        <span className="text-xs font-medium text-muted-foreground truncate">{cat.name}</span>
                        <span className="text-xs font-semibold tabular-nums ml-auto text-foreground">{fmt(actualSpent)}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="hidden md:block shrink-0">
                  <MultiSegmentDonut
                    segments={allVariableCategories.map((cat) => ({
                      color: cat.color || '#FF2EB8',
                      value: thisWeekByCategory.get(cat.catId) || 0,
                      label: cat.name,
                    }))}
                    total={totalWeeklyBudget}
                    size={120}
                    centerTop={fmt(essentialSpentThisWeek + funSpentThisWeek)}
                    centerBottom={`/ ${fmt(totalWeeklyBudget)}`}
                  />
                </div>
              </div>

              <p className="text-[10px] font-medium text-muted-foreground/80 pt-4 mt-4 border-t border-border/40">
                Based on last <span className="font-semibold text-foreground/80">{snapshot.normalWeeksUsed}</span> normal week{snapshot.normalWeeksUsed !== 1 ? 's' : ''}
                {snapshot.excludedWeeksCount > 0 && ` · ${snapshot.excludedWeeksCount} travel/exception week${snapshot.excludedWeeksCount !== 1 ? 's' : ''} excluded`}
              </p>
            </div>
          )}

          {/* Separate Pool / Trip Spend Section (Visually distinct & excluded from Weekly Budget) */}
          {weekPoolSpend.byPool.length > 0 && (
            <div className="pt-4 mt-2 border-t border-dashed border-sky-200/90 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <span
                    className="w-3 h-3 rounded-sm border border-dashed border-sky-500 shrink-0"
                    style={{
                      backgroundImage: 'repeating-linear-gradient(-45deg, rgba(14,165,233,0.78), rgba(14,165,233,0.78) 2px, rgba(224,242,254,0.95) 2px, rgba(224,242,254,0.95) 4px)',
                    }}
                  />
                  <p className="text-[11px] font-bold uppercase tracking-wider text-sky-800">
                    Funded from Pools {isFutureWeek ? 'Scheduled That Week' : isPastWeek ? 'That Week' : 'This Week'}
                  </p>
                  <Badge variant="outline" className="text-[9px] px-1.5 py-0 border-dashed border-sky-300 bg-sky-50/80 text-sky-700 font-semibold">
                    Excluded from weekly budget
                  </Badge>
                </div>
                <span className="text-xs font-black tabular-nums text-sky-900">
                  {fmt(weekPoolSpend.totalPoolSpend)}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {weekPoolSpend.byPool.map((pool) => {
                  const isTrip = pool.kind === 'trip';
                  return (
                    <button
                      key={pool.poolKey}
                      type="button"
                      onClick={() => setSelectedPoolSummary(pool)}
                      className={cn(
                        "flex items-center justify-between gap-3 p-3 rounded-xl border border-dashed text-left transition-all cursor-pointer",
                        isTrip
                          ? "bg-sky-50/60 border-sky-300/90 hover:bg-sky-50 hover:border-sky-400"
                          : "bg-indigo-50/60 border-indigo-300/90 hover:bg-indigo-50 hover:border-indigo-400"
                      )}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div
                          className={cn(
                            "w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border border-dashed",
                            isTrip
                              ? "bg-sky-100/80 border-sky-300 text-sky-700"
                              : "bg-indigo-100/80 border-indigo-300 text-indigo-700"
                          )}
                        >
                          {isTrip ? <Plane className="w-4 h-4" /> : <Target className="w-4 h-4" />}
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-slate-900 truncate">
                            {pool.poolName}
                          </p>
                          <p className="text-[10px] text-slate-500 truncate">
                            {pool.txCount} {pool.txCount === 1 ? 'expense' : 'expenses'}
                            {pool.poolRemainingBase !== null ? ` · ${fmt(pool.poolRemainingBase)} left in pool` : ''}
                          </p>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <span className={cn("text-xs font-black tabular-nums block", isTrip ? "text-sky-800" : "text-indigo-800")}>
                          {fmt(pool.totalSpentInRange)}
                        </span>
                        <span className="text-[9px] font-semibold text-slate-400">
                          View →
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </CardContent>
      </Card>




      {/* === ACTIVE BOOSTS === */}
      {boosts.filter(b => b.week_start === weekStartKey).length > 0 && (
        <Card>
          <CardContent className="p-4 space-y-2">
            <div className="flex items-center gap-2">
              <Zap className="w-3.5 h-3.5 text-primary" />
              <p className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Active Boosts</p>
            </div>
            {boosts.filter(b => b.week_start === weekStartKey).map(b => {
              const goalName = finance.goals.find(g => g.id === b.goal_id)?.name || 'Unknown';
              return (
                <div key={b.id} className="flex items-center justify-between text-sm bg-primary/5 border border-primary/15 rounded-lg px-3 py-2">
                  <div className="flex items-center gap-2">
                    <Zap className="w-3.5 h-3.5 text-primary" />
                    <span className="font-semibold text-primary">+{fmt(b.amount)}</span>
                    <span className="text-muted-foreground text-xs">from {goalName}</span>
                  </div>
                  <button onClick={() => handleRemoveBoost(b.id)} className="p-1 rounded-md hover:bg-muted">
                    <X className="w-3 h-3 text-muted-foreground" />
                  </button>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {/* === RUNWAY CALCULATION (Collapsible at bottom) === */}
      <Collapsible>
        <Card className="border-muted">
          <CollapsibleTrigger className="w-full">
            <div className="flex items-center justify-between p-4">
              <div className="flex items-center gap-2">
                <Info className="w-3.5 h-3.5 text-muted-foreground" />
                <p className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
                  Budget Derivation
                </p>
              </div>
              <ChevronDown className="w-4 h-4 text-muted-foreground transition-transform duration-200 [[data-state=open]>&]:rotate-180" />
            </div>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="px-4 pb-4 space-y-1.5 text-xs tabular-nums">
              {snapshot.isDrawdownMode ? (
                <>
                  <WaterfallRow label="Total Cash" value={fmt(snapshot.totalLiquidCash)} />
                  <WaterfallRow label="Emergency Fund" value={fmt(snapshot.emergencyFloor)} prefix="−" muted />
                  {snapshot.totalGoalAllocations > 0 && (
                    <WaterfallRow label="Goal Allocations" value={fmt(snapshot.totalGoalAllocations)} prefix="−" muted />
                  )}
                  <div className="border-t border-border/50 my-1.5" />
                  <WaterfallRow label="Living Pool" value={fmt(snapshot.livingPool)} bold />
                  {snapshot.targetSavings > 0 && (
                    <WaterfallRow label="Target Savings" value={fmt(snapshot.targetSavings)} prefix="−" muted />
                  )}
                  <div className="border-t border-border/50 my-1.5" />
                  <WaterfallRow label="Spendable Pool" value={fmt(snapshot.spendablePool)} bold accent />
                  <div className="border-t border-border/50 my-1.5" />
                  <WaterfallRow label="Weekly Burn" value={fmt(snapshot.weeklyGross)} bold />
                  <WaterfallRow label="Fixed Bills /wk" value={fmt(snapshot.weeklyFixedCosts)} muted />
                  <WaterfallRow label="Essentials /wk" value={fmt(snapshot.weeklyEssentialBudget)} muted />
                  <WaterfallRow label="Fun Money /wk" value={fmt(snapshot.baseWeeklyFun)} muted />
                  <div className="border-t border-border/50 my-1.5" />
                  <WaterfallRow label={`Runway`} value={`${Math.round(snapshot.runwayWeeks)} weeks`} bold />
                </>
              ) : (
                <>
                  <WaterfallRow label="Monthly Income" value={fmt(snapshot.split.monthlyIncome)} />
                  <WaterfallRow label={`Fixed Bills (${snapshot.split.mandatoryPercent.toFixed(0)}%)`} value={fmt(snapshot.split.mandatoryAmount)} prefix="−" muted />
                  <WaterfallRow label="Emergency Fund (10% Gamma)" value={fmt(snapshot.split.baseSavingsAmount)} prefix="−" muted />
                  {snapshot.split.goalSavingsAmount > 0 && (
                    <WaterfallRow label={`Goal Savings (${snapshot.split.goalSavingsPercent.toFixed(0)}%)`} value={fmt(snapshot.split.goalSavingsAmount)} prefix="−" muted />
                  )}
                  <WaterfallRow label="Essentials (Variable)" value={fmt(snapshot.computedEssentialVariable)} prefix="−" muted />
                  <div className="border-t border-border/50 my-1.5" />
                  <WaterfallRow label="Weekly Fun" value={fmt(snapshot.baseWeeklyFun)} bold accent />
                </>
              )}
            </div>
          </CollapsibleContent>
        </Card>
      </Collapsible>

      {/* === WEEKLY RULES EXPLAINED === */}
      <Card className="border-2 border-[#FF7AD1]/30 bg-white/60 backdrop-blur-sm shadow-[4px_4px_0px_0px_rgba(255,46,184,0.08)] rounded-3xl overflow-hidden mt-6">
        <CardContent className="p-6">
          <div className="flex items-center gap-2 mb-4">
            <Info className="w-5 h-5 text-[#FF2EB8]" />
            <h3 className="font-display font-black text-lg text-slate-800">How your Weekly Budget works:</h3>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-sm">
            <div className="space-y-4">
              <div className="flex gap-3">
                <div className="w-8 h-8 rounded-xl bg-purple-100 flex items-center justify-center shrink-0">
                  <ShoppingCart className="w-4 h-4 text-purple-600" />
                </div>
                <div>
                  <h4 className="font-bold text-slate-850">1. Unified Weekly Budget</h4>
                  <p className="text-xs text-slate-500 mt-0.5">
                    All discretionary & variable spending flows into one clean weekly safe-to-spend allowance.
                  </p>
                </div>
              </div>
              
              <div className="flex gap-3">
                <div className="w-8 h-8 rounded-xl bg-amber-100 flex items-center justify-center shrink-0">
                  <TrendingDown className="w-4 h-4 text-amber-600" />
                </div>
                <div>
                  <h4 className="font-bold text-slate-850">2. Auto-Savings & Overspend Adjustment</h4>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Underspending at week-end automatically sweeps into your Emergency Reserve or Savings Stash. Any overspend carries forward to adjust next week's allowance.
                  </p>
                </div>
              </div>
            </div>

            <div className="space-y-4">
              <div className="flex gap-3">
                <div className="w-8 h-8 rounded-xl bg-pink-100 flex items-center justify-center shrink-0">
                  <Zap className="w-4 h-4 text-[#FF2EB8]" />
                </div>
                <div>
                  <h4 className="font-bold text-slate-850">3. Stash & Goal Boosts</h4>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Pull funds from your Savings Stash or goals anytime to boost your current week's spending room.
                  </p>
                </div>
              </div>

              <div className="flex gap-3">
                <div className="w-8 h-8 rounded-xl bg-sky-100 flex items-center justify-center shrink-0">
                  <Plane className="w-4 h-4 text-sky-600" />
                </div>
                <div>
                  <h4 className="font-bold text-slate-850">4. Travel Mode Pause</h4>
                  <p className="text-xs text-slate-500 mt-0.5">
                    During travel weeks, day-to-day budgets are paused and spending pulls directly from your specific Travel Pool.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Boost button */}
      {finance.goals.length > 0 && (
        <BoostDialog goals={finance.goals} fmt={fmt} onAddBoost={handleAddBoost} />
      )}

      {/* Category merchant breakdown dialog */}
      <Dialog open={!!selectedCategory} onOpenChange={() => setSelectedCategory(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {selectedCategory && (
                <span className="w-3 h-3 rounded-full" style={{ backgroundColor: selectedCategory.color || '#8B5CF6' }} />
              )}
              {selectedCategory?.name} · merchants
            </DialogTitle>
            <DialogDescription>
              Total spent this week: {selectedCategory ? fmt(thisWeekByCategory.get(selectedCategory.catId) || 0) : fmt(0)}
            </DialogDescription>
          </DialogHeader>
          <ScrollArea className="max-h-[60vh] -mr-4 pr-4">
            <div className="space-y-1">
              {categoryMerchantBreakdown.length === 0 ? (
                <p className="text-sm text-muted-foreground">No matching transactions this week.</p>
              ) : (
                categoryMerchantBreakdown.map((item, i) => (
                  <div
                    key={i}
                    className="flex items-center justify-between py-2 px-3 rounded-md bg-muted/40 hover:bg-muted/60 transition-colors"
                  >
                    <span className="text-sm font-medium text-foreground truncate pr-4">{item.name}</span>
                    <span className="text-sm font-black tabular-nums whitespace-nowrap">{fmt(item.total)}</span>
                  </div>
                ))
              )}
            </div>
          </ScrollArea>
        </DialogContent>
      </Dialog>

      {/* Day Transactions Dialog */}
      <Dialog open={selectedDayIndex !== null} onOpenChange={(open) => { if (!open) setSelectedDayIndex(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center justify-between pr-4 gap-2 flex-wrap">
              <span className="flex items-center gap-2 text-base font-bold">
                <CalendarIcon className="w-4 h-4 text-primary" />
                {selectedDayDate && format(selectedDayDate, 'EEEE, d MMMM')}
              </span>
              <div className="flex items-center gap-1.5">
                <Badge variant="secondary" className="font-bold font-mono text-xs px-2.5 py-0.5">
                  {fmt(selectedDayTotal)}
                </Badge>
                {selectedDayPoolBucket && selectedDayPoolBucket.total > 0 && (
                  <Badge variant="outline" className="font-bold font-mono text-xs px-2 py-0.5 border-dashed border-sky-400 bg-sky-50 text-sky-800">
                    ✈ {fmt(selectedDayPoolBucket.total)}
                  </Badge>
                )}
              </div>
            </DialogTitle>
            <DialogDescription>
              {selectedDayTxns.length === 0 && (!selectedDayPoolBucket || selectedDayPoolBucket.entries.length === 0)
                ? 'No spending transactions recorded on this day.'
                : `${selectedDayTxns.length} weekly budget tx${selectedDayTxns.length === 1 ? '' : 's'}${selectedDayPoolBucket && selectedDayPoolBucket.entries.length > 0 ? ` · ${selectedDayPoolBucket.entries.length} pool-funded tx${selectedDayPoolBucket.entries.length === 1 ? '' : 's'}` : ''}`}
            </DialogDescription>
          </DialogHeader>

          <ScrollArea className="max-h-[60vh] -mr-4 pr-4">
            <div className="space-y-4 py-2">
              {/* Section 1: Counted Against Weekly Budget */}
              {selectedDayTxns.length === 0 && (!selectedDayPoolBucket || selectedDayPoolBucket.entries.length === 0) ? (
                <div className="text-center py-6 text-slate-400 text-sm">
                  No spending recorded for this day.
                </div>
              ) : (
                <>
                  {selectedDayTxns.length > 0 ? (
                    <div className="space-y-2">
                      {selectedDayPoolBucket && selectedDayPoolBucket.entries.length > 0 && (
                        <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-500 px-1">
                          <span>Counted in Weekly Budget</span>
                          <span className="tabular-nums text-slate-700">{fmt(selectedDayTotal)}</span>
                        </div>
                      )}
                      {selectedDayTxns.map((tx) => {
                        const cat = catMap.get(tx.category_id || '');
                        const isEssential = essentialCatIds.has(tx.category_id || '');
                        const amt = Math.abs(baseAmt(tx));
                        const foreign = getForeignCurrencyDisplay(tx, baseCurrency);
                        return (
                          <div
                            key={tx.id}
                            className="flex items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-100 hover:border-slate-200 transition-colors"
                          >
                            <div className="flex flex-col gap-1 min-w-0 pr-3">
                              <span className="text-sm font-semibold text-slate-900 truncate">
                                {tx.merchant || tx.description || 'Expense'}
                              </span>
                              <div className="flex items-center gap-1.5 flex-wrap text-[11px] mt-0.5">
                                <Select
                                  value={tx.category_id || '__uncategorised'}
                                  onValueChange={async (newCatId) => {
                                    const targetCatId = newCatId === '__uncategorised' ? null : newCatId;
                                    await finance.updateTransaction(tx.id, { category_id: targetCatId } as any);
                                    toast.success('Category updated');
                                  }}
                                >
                                  <SelectTrigger className="h-6.5 text-[11px] border border-slate-200 bg-white shadow-none px-2 rounded-lg gap-1 focus:ring-1">
                                    <div className="flex items-center gap-1.5 truncate max-w-[150px]">
                                      {cat ? (
                                        <>
                                          <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: cat.color || '#888' }} />
                                          <span className="truncate font-medium text-slate-700">{cat.name}</span>
                                        </>
                                      ) : (
                                        <span className="text-slate-400 font-medium">Uncategorised</span>
                                      )}
                                    </div>
                                  </SelectTrigger>
                                  <SelectContent className="max-h-56 z-[100]">
                                    <SelectItem value="__uncategorised">
                                      <span className="text-slate-400 font-medium">Uncategorised</span>
                                    </SelectItem>
                                    {finance.categories.map((c) => (
                                      <SelectItem key={c.id} value={c.id}>
                                        <div className="flex items-center gap-2">
                                          <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: c.color || '#888' }} />
                                          <span className="font-medium">{c.name}</span>
                                        </div>
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                                <span
                                  className={`inline-block px-2 py-0.5 rounded-full font-bold text-[10px] uppercase ${
                                    (tx as any).is_trip_excess
                                      ? 'bg-amber-100 text-amber-800'
                                      : isEssential
                                        ? 'bg-purple-100 text-purple-700'
                                        : 'bg-emerald-100 text-emerald-700'
                                  }`}
                                >
                                  {(tx as any).is_trip_excess
                                    ? `✈️ Trip Excess${(tx as any).trip_excess_name ? ` · ${(tx as any).trip_excess_name}` : ''}`
                                    : isEssential
                                      ? 'Essential'
                                      : 'Fun'}
                                </span>
                              </div>
                            </div>
                            <div className="text-right flex flex-col items-end shrink-0">
                              <span className="text-sm font-bold tabular-nums text-slate-900">
                                {fmt(amt)}
                              </span>
                              {(tx as any).is_trip_excess && (tx as any).original_base_amount > amt + 0.01 && (
                                <span className="text-[10px] font-medium text-amber-700 tabular-nums">
                                  excess of {fmt((tx as any).original_base_amount)}
                                </span>
                              )}
                              {foreign && (
                                <span className="text-[11px] font-medium text-slate-500 tabular-nums">
                                  {formatCurrency(foreign.amount, foreign.currency)} {foreign.currency}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="px-3 py-2 rounded-xl bg-slate-50 border border-slate-100 text-xs text-slate-500 flex items-center justify-between">
                      <span>Weekly Living Budget impact on this day</span>
                      <span className="font-bold text-emerald-700 tabular-nums">{fmt(0)} ✓</span>
                    </div>
                  )}

                  {/* Section 2: Funded from Trip / Savings Pool (Excluded from Weekly Budget) */}
                  {selectedDayPoolBucket && selectedDayPoolBucket.entries.length > 0 && (
                    <div className="space-y-2 pt-2 border-t border-dashed border-sky-200">
                      <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-sky-800 px-1">
                        <span className="flex items-center gap-1.5">
                          <Plane className="w-3 h-3 text-sky-600" />
                          Funded from Pool · Not deducted from weekly cap
                        </span>
                        <span className="tabular-nums">{fmt(selectedDayPoolBucket.total)}</span>
                      </div>
                      {selectedDayPoolBucket.entries.map((entry) => {
                        const tx = entry.tx;
                        const isTrip = entry.kind === 'trip';
                        const isRefund = entry.amountBase < 0;
                        const foreign = getForeignCurrencyDisplay(tx, baseCurrency);
                        return (
                          <div
                            key={tx.id}
                            className={cn(
                              "flex items-center justify-between p-3 rounded-xl border border-dashed transition-colors",
                              isTrip
                                ? "bg-sky-50/70 border-sky-300/90"
                                : "bg-indigo-50/70 border-indigo-300/90"
                            )}
                          >
                            <div className="flex flex-col gap-1 min-w-0 pr-3">
                              <span className="text-sm font-semibold text-slate-900 truncate">
                                {tx.merchant || tx.description || 'Pool Expense'}
                              </span>
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span
                                  className={cn(
                                    "inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-bold text-[10px]",
                                    isTrip
                                      ? "bg-sky-100 text-sky-800 border border-sky-200"
                                      : "bg-indigo-100 text-indigo-800 border border-indigo-200"
                                  )}
                                >
                                  {isTrip ? '✈' : '🎯'} {entry.poolName}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleMovePoolTxToNormalBudget(tx)}
                                  className="text-[10px] font-semibold text-slate-500 hover:text-[#FF2EB8] underline underline-offset-2 transition-colors cursor-pointer"
                                  title="Detach from this trip/pool so it counts in your normal weekly & monthly living budget instead"
                                >
                                  Count in weekly budget instead
                                </button>
                              </div>
                            </div>
                            <div className="text-right flex flex-col items-end shrink-0">
                              <span className={cn("text-sm font-bold tabular-nums", isRefund ? "text-emerald-700" : isTrip ? "text-sky-900" : "text-indigo-900")}>
                                {isRefund ? `−${fmt(Math.abs(entry.amountBase))}` : fmt(entry.amountBase)}
                              </span>
                              {foreign && (
                                <span className="text-[11px] font-medium text-slate-500 tabular-nums">
                                  {formatCurrency(foreign.amount, foreign.currency)} {foreign.currency}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </div>
          </ScrollArea>
        </DialogContent>
      </Dialog>

      {/* Weekly Pool Spend Drill-Down Dialog */}
      <Dialog open={!!selectedPoolSummary} onOpenChange={(open) => { if (!open) setSelectedPoolSummary(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center justify-between pr-4 gap-2">
              <span className="flex items-center gap-2 text-base font-bold">
                {selectedPoolSummary?.kind === 'trip' ? (
                  <Plane className="w-4 h-4 text-sky-600" />
                ) : (
                  <Target className="w-4 h-4 text-indigo-600" />
                )}
                {selectedPoolSummary?.poolName}
              </span>
              <Badge variant="outline" className="font-bold font-mono text-xs px-2.5 py-0.5 border-dashed border-sky-400 bg-sky-50 text-sky-800">
                {selectedPoolSummary ? fmt(selectedPoolSummary.totalSpentInRange) : fmt(0)}
              </Badge>
            </DialogTitle>
            <DialogDescription>
              Funded directly from this pool · £0.00 deducted from your weekly budget
              {selectedPoolSummary?.poolRemainingBase != null
                ? ` · ${fmt(selectedPoolSummary.poolRemainingBase)} remaining in pool`
                : ''}
            </DialogDescription>
          </DialogHeader>
          <ScrollArea className="max-h-[60vh] -mr-4 pr-4">
            <div className="space-y-2 py-2">
              {selectedPoolSummary?.entries.map((entry) => {
                const tx = entry.tx;
                const isTrip = entry.kind === 'trip';
                const isRefund = entry.amountBase < 0;
                const foreign = getForeignCurrencyDisplay(tx, baseCurrency);
                return (
                  <div
                    key={tx.id}
                    className={cn(
                      "flex items-center justify-between p-3 rounded-xl border border-dashed",
                      isTrip ? "bg-sky-50/70 border-sky-300/90" : "bg-indigo-50/70 border-indigo-300/90"
                    )}
                  >
                    <div className="min-w-0 pr-3">
                      <p className="text-sm font-semibold text-slate-900 truncate">
                        {tx.merchant || tx.description || 'Pool Expense'}
                      </p>
                      <div className="flex items-center gap-2 mt-0.5">
                        <span className="text-[11px] text-slate-500">
                          {format(parseUkDate(tx.posted_at), 'EEE, d MMM')}
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            await handleMovePoolTxToNormalBudget(tx);
                            setSelectedPoolSummary(null);
                          }}
                          className="text-[10px] font-semibold text-slate-500 hover:text-[#FF2EB8] underline underline-offset-2 cursor-pointer"
                        >
                          Move to weekly budget
                        </button>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <span className={cn("text-sm font-bold tabular-nums block", isRefund ? "text-emerald-700" : "text-slate-900")}>
                        {isRefund ? `−${fmt(Math.abs(entry.amountBase))}` : fmt(entry.amountBase)}
                      </span>
                      {foreign && (
                        <span className="text-[11px] text-slate-500 tabular-nums">
                          {formatCurrency(foreign.amount, foreign.currency)} {foreign.currency}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </ScrollArea>
        </DialogContent>
      </Dialog>

    </div>
  );
}

// --- Sub-components ---

function RunwayRow({ label, value, muted, bold, className }: {
  label: string; value: string; muted?: boolean; bold?: boolean; className?: string;
}) {
  return (
    <div className={`flex justify-between items-center ${bold ? 'font-semibold text-foreground' : ''} ${muted ? 'text-muted-foreground' : ''} ${className || ''}`}>
      <span className="text-xs">{label}</span>
      <span className={`text-xs tabular-nums ${bold ? 'font-bold' : 'font-medium'}`}>{value}</span>
    </div>
  );
}


function WaterfallRow({ label, value, prefix, muted, bold, accent }: {
  label: string; value: string; prefix?: string; muted?: boolean; bold?: boolean; accent?: boolean;
}) {
  return (
    <div className={`flex justify-between items-center ${bold ? 'font-semibold' : ''} ${muted ? 'text-muted-foreground' : ''}`}>
      <span>{prefix ? `${prefix} ` : ''}{label}</span>
      {value && (
        <span className={accent ? 'text-primary font-bold' : ''}>
          {prefix && value ? `${prefix}${value}` : value}
        </span>
      )}
    </div>
  );
}

function BoostDialog({ goals, fmt, onAddBoost }: {
  goals: ReturnType<typeof useFinanceData>['goals'];
  fmt: (n: number) => string;
  onAddBoost: (goalId: string, amount: number, note?: string) => Promise<boolean | void>;
}) {
  const [open, setOpen] = useState(false);
  const [selectedGoal, setSelectedGoal] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');

  const goalsWithFunds = goals.filter(g => !isGoalArchived(g) && g.assigned_amount > 0);

  const handleSubmit = async () => {
    const amt = parseFloat(amount);
    if (!selectedGoal || isNaN(amt) || amt <= 0) return;
    const goal = goals.find(g => g.id === selectedGoal);
    if (goal && amt > goal.assigned_amount) return;
    const ok = await onAddBoost(selectedGoal, amt, note || undefined);
    if (ok === false) return;
    setOpen(false);
    setAmount('');
    setNote('');
    setSelectedGoal('');
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="border-dashed gap-1.5 h-8 text-xs">
          <Zap className="w-3.5 h-3.5" /> Boost from a Goal
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Boost This Week's Budget</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 pt-2">
          <p className="text-sm text-muted-foreground">
            Pull extra money from a savings goal into this week's spending budget.
          </p>
          <div className="space-y-2">
            <label className="text-xs font-medium text-muted-foreground">From Goal</label>
            <Select value={selectedGoal} onValueChange={setSelectedGoal}>
              <SelectTrigger><SelectValue placeholder="Select a goal" /></SelectTrigger>
              <SelectContent>
                {goalsWithFunds.length > 0 ? goalsWithFunds.map(g => (
                  <SelectItem key={g.id} value={g.id}>
                    {g.name} ({fmt(g.assigned_amount)} available)
                  </SelectItem>
                )) : goals.map(g => (
                  <SelectItem key={g.id} value={g.id}>{g.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <label className="text-xs font-medium text-muted-foreground">Amount</label>
            <Input type="number" value={amount} onChange={e => setAmount(e.target.value)} placeholder="e.g. 100" />
          </div>
          <div className="space-y-2">
            <label className="text-xs font-medium text-muted-foreground">Note (optional)</label>
            <Input value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. extra this week" />
          </div>
          <Button onClick={handleSubmit} className="w-full">Add Boost</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function WeeklyPotFundDialog({
  goals,
  fmt,
  currentWeeklyBudget,
  typicalWeeklySpend,
  thisWeekSpentSoFar,
  daysLeftThisWeek,
  onFundPot,
}: {
  goals: ReturnType<typeof useFinanceData>['goals'];
  fmt: (n: number) => string;
  currentWeeklyBudget: number;
  typicalWeeklySpend: number;
  thisWeekSpentSoFar: number;
  daysLeftThisWeek: number;
  onFundPot: (params: {
    mode: 'new' | 'existing';
    potName?: string;
    existingGoalId?: string;
    totalAmount: number;
    weeksCount: number;
    startWhen: 'this_week' | 'next_week';
    color?: string;
    saveForMonthlyPayday?: boolean;
  }) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'new' | 'existing'>('new');
  const [potName, setPotName] = useState('');
  const [existingGoalId, setExistingGoalId] = useState('');
  const [totalAmount, setTotalAmount] = useState('100');
  const [weeksCount, setWeeksCount] = useState('3');
  const [startWhen, setStartWhen] = useState<'this_week' | 'next_week'>('this_week');
  const [submitting, setSubmitting] = useState(false);

  const nonEmergencyGoals = goals.filter(
    g => !(g as any).is_emergency && !g.name.toLowerCase().includes('emergency')
  );

  const parsedTotal = Math.max(0, parseFloat(totalAmount) || 0);
  const parsedWeeks = Math.max(1, Math.min(12, parseInt(weeksCount, 10) || 1));
  const perWeek = parsedWeeks > 0 ? parsedTotal / parsedWeeks : 0;
  const projectedWeeklyBudget = Math.max(0, currentWeeklyBudget - perWeek);

  const advice = useMemo(
    () =>
      evaluateMidMonthPotFeasibility({
        totalAmount: parsedTotal,
        weeksCount: parsedWeeks,
        startWhen,
        weeklyBudget: currentWeeklyBudget,
        typicalWeeklySpend,
        thisWeekSpentSoFar,
        daysLeftThisWeek,
        fmt,
      }),
    [parsedTotal, parsedWeeks, startWhen, currentWeeklyBudget, typicalWeeklySpend, thisWeekSpentSoFar, daysLeftThisWeek, fmt]
  );

  const handleSubmit = async (saveForMonthlyPayday = false) => {
    if (parsedTotal <= 0) return;
    if (mode === 'new' && !potName.trim()) {
      toast.error('Please enter a name for your new pot');
      return;
    }
    if (mode === 'existing' && !existingGoalId) {
      toast.error('Please select a pot to top up');
      return;
    }
    setSubmitting(true);
    try {
      await onFundPot({
        mode,
        potName: potName.trim(),
        existingGoalId,
        totalAmount: parsedTotal,
        weeksCount: parsedWeeks,
        startWhen,
        saveForMonthlyPayday,
      });
      setOpen(false);
      setPotName('');
      setTotalAmount('100');
      setWeeksCount('3');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          size="sm"
          className="h-8 text-xs font-semibold gap-1.5 bg-[#FF2EB8] hover:bg-[#e0249f] text-white rounded-xl shadow-2xs"
        >
          <Sparkles className="w-3.5 h-3.5" /> Fund a Pot from Weekly Budgets
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#FF2EB8]" />
            Fund a Pot Mid-Month from Weekly Budgets
          </DialogTitle>
          <DialogDescription>
            Create a new savings pot (or top up an existing one) and spread the cost across your upcoming weekly budgets — or let the advisor tell you if it's better to wait for payday.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 pt-1">
          {/* Mode toggle */}
          <div className="grid grid-cols-2 gap-1.5 p-1 bg-muted rounded-xl">
            <button
              type="button"
              onClick={() => setMode('new')}
              className={cn(
                "py-1.5 px-3 rounded-lg text-xs font-semibold transition-all",
                mode === 'new' ? "bg-white text-[#FF2EB8] shadow-xs" : "text-muted-foreground hover:text-foreground"
              )}
            >
              ✨ Create New Pot
            </button>
            <button
              type="button"
              onClick={() => setMode('existing')}
              className={cn(
                "py-1.5 px-3 rounded-lg text-xs font-semibold transition-all",
                mode === 'existing' ? "bg-white text-[#FF2EB8] shadow-xs" : "text-muted-foreground hover:text-foreground"
              )}
            >
              🐷 Top Up Existing Pot
            </button>
          </div>

          {mode === 'new' ? (
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-foreground">New Pot Name</label>
              <Input
                value={potName}
                onChange={e => setPotName(e.target.value)}
                placeholder="e.g. Lip Filler"
              />
            </div>
          ) : (
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-foreground">Select Existing Pot</label>
              <Select value={existingGoalId} onValueChange={setExistingGoalId}>
                <SelectTrigger><SelectValue placeholder="Choose a pot" /></SelectTrigger>
                <SelectContent>
                  {nonEmergencyGoals.map(g => (
                    <SelectItem key={g.id} value={g.id}>
                      {g.name} ({fmt(g.assigned_amount || 0)} / {fmt(g.target_amount || 0)})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-foreground">Total Amount</label>
              <Input
                type="number"
                min="1"
                step="1"
                value={totalAmount}
                onChange={e => setTotalAmount(e.target.value)}
                placeholder="e.g. 100"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-foreground">Spread Over</label>
              <Select value={weeksCount} onValueChange={setWeeksCount}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {[1, 2, 3, 4, 5, 6, 8].map(n => (
                    <SelectItem key={n} value={String(n)}>
                      {n} {n === 1 ? 'week' : 'weeks'} ({fmt(parsedTotal / n)}/wk)
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-foreground">When should deductions start?</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setStartWhen('this_week')}
                className={cn(
                  "p-2.5 rounded-xl border text-left transition-all",
                  startWhen === 'this_week'
                    ? "border-[#FF2EB8] bg-pink-50/60 text-slate-900"
                    : "border-border hover:bg-muted/50 text-muted-foreground"
                )}
              >
                <p className="text-xs font-bold text-foreground">Start This Week</p>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Uses this week + next {Math.max(0, parsedWeeks - 1)} wk{parsedWeeks - 1 === 1 ? '' : 's'}
                </p>
              </button>
              <button
                type="button"
                onClick={() => setStartWhen('next_week')}
                className={cn(
                  "p-2.5 rounded-xl border text-left transition-all",
                  startWhen === 'next_week'
                    ? "border-[#FF2EB8] bg-pink-50/60 text-slate-900"
                    : "border-border hover:bg-muted/50 text-muted-foreground"
                )}
              >
                <p className="text-xs font-bold text-foreground">Start Next Monday</p>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Keep this week untouched
                </p>
              </button>
            </div>
          </div>

          {/* === INTUITIVE SMART ADVISOR === */}
          {parsedTotal > 0 && (
            <div
              className={cn(
                "rounded-2xl border p-3.5 space-y-2 transition-all",
                advice.verdict === 'great_fit' && "bg-emerald-50/80 border-emerald-200 text-emerald-950",
                advice.verdict === 'adjust_weeks' && "bg-amber-50/90 border-amber-200 text-amber-950",
                advice.verdict === 'wait_for_payday' && "bg-rose-50/90 border-rose-200 text-rose-950"
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <p className="text-xs font-display font-bold flex items-center gap-1.5">
                  <span>
                    {advice.verdict === 'great_fit'
                      ? '✅'
                      : advice.verdict === 'adjust_weeks'
                      ? '💡'
                      : '🗓️'}
                  </span>
                  <span>{advice.headline}</span>
                </p>
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-white/80 border border-black/10 shrink-0 tabular-nums">
                  Typical spend: ~{fmt(advice.typicalWeeklySpend)}/wk
                </span>
              </div>
              <p className="text-[11px] leading-relaxed opacity-90">{advice.reason}</p>

              {advice.verdict === 'adjust_weeks' && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    if (advice.recommendedWeeks) setWeeksCount(String(advice.recommendedWeeks));
                    if (advice.recommendedStartWhen) setStartWhen(advice.recommendedStartWhen);
                  }}
                  className="w-full h-7 text-xs font-semibold bg-white hover:bg-amber-100/70 border-amber-300 text-amber-900"
                >
                  ✨ Apply suggestion:{' '}
                  {advice.recommendedStartWhen === 'next_week' && startWhen !== 'next_week'
                    ? 'Start Next Monday'
                    : `Spread over ${advice.recommendedWeeks} weeks (${fmt(parsedTotal / (advice.recommendedWeeks || 1))}/wk)`}
                </Button>
              )}
            </div>
          )}

          {/* Live impact preview */}
          <div className="rounded-2xl bg-pink-50/70 border border-pink-200/80 p-3.5 space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-600 font-medium">Weekly deduction ({parsedWeeks} {parsedWeeks === 1 ? 'wk' : 'wks'}):</span>
              <span className="font-display font-black text-[#FF2EB8] tabular-nums">−{fmt(perWeek)} / week</span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-600 font-medium">New weekly budget after deduction:</span>
              <span className="font-display font-bold text-slate-900 tabular-nums">{fmt(projectedWeeklyBudget)} / week</span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-600 font-medium">Your typical weekly spending:</span>
              <span className="font-semibold text-slate-700 tabular-nums">~{fmt(advice.typicalWeeklySpend)} / week</span>
            </div>
          </div>

          {advice.verdict === 'wait_for_payday' ? (
            <div className="space-y-2">
              <Button
                type="button"
                onClick={() => handleSubmit(true)}
                disabled={submitting || parsedTotal <= 0}
                className="w-full bg-[#FF2EB8] hover:bg-[#e0249f] text-white font-semibold"
              >
                {submitting
                  ? 'Saving...'
                  : `🗓️ Save for Monthly Payday (${fmt(parsedTotal)} filled when paid)`}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => handleSubmit(false)}
                disabled={submitting || parsedTotal <= 0}
                className="w-full text-xs text-muted-foreground hover:text-foreground h-8"
              >
                Take {fmt(perWeek)}/wk from my weekly budgets anyway
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              <Button
                type="button"
                onClick={() => handleSubmit(false)}
                disabled={submitting || parsedTotal <= 0}
                className="w-full bg-[#FF2EB8] hover:bg-[#e0249f] text-white font-semibold"
              >
                {submitting
                  ? 'Saving...'
                  : `Save ${fmt(parsedTotal)} (${fmt(perWeek)}/wk for ${parsedWeeks} wk${parsedWeeks === 1 ? '' : 's'})`}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => handleSubmit(true)}
                disabled={submitting || parsedTotal <= 0}
                className="w-full text-xs text-muted-foreground hover:text-foreground h-7"
              >
                Or save for Monthly Payday instead (keep weekly budget untouched)
              </Button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
