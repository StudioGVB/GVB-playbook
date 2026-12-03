import { useState, useMemo, useEffect, useRef } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Plus, ShoppingCart, Target, Wallet, Lock, ArrowRightLeft, Trash2, Palette, Plane, Car, Home, GraduationCap, Heart, Gift, Laptop, Baby, PiggyBank, Briefcase, UtensilsCrossed, Dumbbell, Music, Gamepad2, BookOpen, Sparkles, Pencil, AlertCircle, RotateCcw, AlertTriangle, ChevronRight, ChevronDown, HelpCircle, CheckCircle2, Milestone, ArrowUpRight, Check, Shield, Receipt, Archive, ArchiveRestore, ExternalLink, type LucideIcon } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import MonthlyPotBreakdownCard from '@/components/finance/MonthlyPotBreakdownCard';
import FinanceBalanceSheet from '@/pages/FinanceBalanceSheet';
import WeeklyPoolSavingsCard from '@/components/finance/WeeklyPoolSavingsCard';
import PotLinkedExpensesDialog from '@/components/finance/PotLinkedExpensesDialog';
import { format, startOfMonth, endOfMonth, parseISO, isSameMonth, startOfWeek, addWeeks, differenceInCalendarDays } from 'date-fns';
import { detectPaycheck, calculatePaycheckWaterfall, isPaycheckProcessed, markPaycheckProcessed, unmarkPaycheckProcessed, savePaycheckAllocationMeta, getPaycheckAllocationMeta } from '@/lib/paycheckEngine';
import { baseAmt, parseUkDate, getEffectiveTxMonthDate } from '@/lib/financeUtils';
import { evaluatePoolFeasibility } from '@/lib/feasibilityEngine';
import { computeEmergencyLadder } from '@/lib/emergencyLadderEngine';
import EmergencyLadderModal from '@/components/finance/EmergencyLadderModal';
import FeasibilityAlert from '@/components/finance/FeasibilityAlert';
import FeasibilityBreakdownDialog from '@/components/finance/FeasibilityBreakdownDialog';
import PurchaseTimingEvaluator from '@/components/finance/PurchaseTimingEvaluator';
import { useWeeklyBoosts } from '@/hooks/useWeeklyBoosts';
import { computeMonthlyPotSchedule, getGoalPacingMode } from '@/lib/potPacingEngine';
import {
  computeMonthDailyAllowancePlan,
  computeMonthStashSweepSummary,
} from '@/lib/dailyAllowanceEngine';
import {
  isGoalArchived,
  getGoalArchivedAt,
  getVisibleGoalDescription,
  mergeUserDescription,
} from '@/lib/goalArchive';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';


const POOL_ICON_KEYWORDS: [string[], LucideIcon][] = [
  [['travel', 'trip', 'holiday', 'vacation', 'flight', 'europe', 'asia', 'america'], Plane],
  [['car', 'vehicle', 'auto', 'drive'], Car],
  [['house', 'home', 'apartment', 'rent', 'mortgage', 'property', 'move'], Home],
  [['education', 'uni', 'course', 'study', 'school', 'tuition', 'learn'], GraduationCap],
  [['wedding', 'love', 'ring', 'engagement'], Heart],
  [['gift', 'present', 'christmas', 'birthday'], Gift],
  [['tech', 'laptop', 'computer', 'phone', 'gadget', 'device', 'pc', 'mac'], Laptop],
  [['baby', 'child', 'kid', 'family'], Baby],
  [['saving', 'buffer', 'rainy', 'fund', 'reserve'], PiggyBank],
  [['business', 'startup', 'invest', 'side hustle'], Briefcase],
  [['food', 'dining', 'restaurant', 'eat'], UtensilsCrossed],
  [['gym', 'fitness', 'health', 'sport'], Dumbbell],
  [['music', 'concert', 'festival', 'gig'], Music],
  [['game', 'gaming', 'console', 'play'], Gamepad2],
  [['book', 'read'], BookOpen],
];

function getPoolIcon(name: string): LucideIcon {
  const lower = name.toLowerCase();
  for (const [keywords, icon] of POOL_ICON_KEYWORDS) {
    if (keywords.some(kw => lower.includes(kw))) return icon;
  }
  return Sparkles;
}

const POOL_COLORS = [
  // Pinks & Roses
  '#ffaded', '#fbcfe8', '#f472b6', '#ec4899', '#db2777', '#be185d',
  // Purples, Lilacs & Violets
  '#f3e8ff', '#e9d5ff', '#c084fc', '#a855f7', '#da60ff', '#8b5cf6', '#7c3aed', '#6366f1',
  // Blues, Sky & Navy
  '#e0f2fe', '#bae6fd', '#38bdf8', '#0ea5e9', '#4558ff', '#2563eb', '#1d4ed8', '#1e3a8a',
  // Teals, Aquas & Cyans
  '#ccfbf1', '#5eead4', '#06b6d4', '#0891b2', '#0d9488', '#115e59',
  // Greens, Mints & Sages
  '#dcfce7', '#86efac', '#24af58', '#10b981', '#059669', '#15803d', '#84cc16', '#65a30d',
  // Yellows, Ambers & Oranges
  '#fef08a', '#facc15', '#eab308', '#ffb92c', '#f97316', '#ea580c', '#c2410c',
  // Corals, Warm Reds & Burgundy
  '#fda4af', '#fb7185', '#f87171', '#ef4444', '#dc2626', '#991b1b',
  // Neutrals, Warm Sand, Terracotta & Slate
  '#ffedd5', '#fed7aa', '#d4d4d8', '#a1a1aa', '#6b7280', '#475569', '#1e293b',
];
import { formatCurrency } from '@/lib/financeUtils';
import { useFinanceData, type FinanceGoal } from '@/hooks/useFinanceData';
import { useFinanceAssumptions } from '@/hooks/useFinanceAssumptions';
import { useFixedExpenses } from '@/hooks/useFixedExpenses';
import { useWeekTypes } from '@/hooks/useWeekTypes';
import { useFinanceTrips } from '@/hooks/useFinanceTrips';
import { computePolicySnapshot, computeTripSpent, computeTypicalWeeklyVariableSpend, computeWeekVariableSpend, evaluateMidMonthPotFeasibility, isInternalTransferTx, computeWeeksInMonth, isInAnyTrip } from '@/lib/policyEngine';
import { computeTripPoolStats } from '@/lib/tripEngine';
import { deduplicateTransactions } from '@/lib/deduplication';
import ErrorBoundary from '@/components/ErrorBoundary';
import { supabase } from '@/integrations/supabase/client';

type PoolId = string; // goal id or virtual id
const UNALLOCATED = '__unallocated__';
const EMERGENCY_VIRTUAL = '__emergency_virtual__';
const isVirtualPool = (id: PoolId) => id === UNALLOCATED || id === EMERGENCY_VIRTUAL;

export const isSystemStashGoal = (g?: { name?: string; is_stash?: boolean } | null) => {
  if (!g) return false;
  return (g as any).is_stash === true || /stash/i.test(g.name || '');
};

export const isSystemSavingsGoal = (g?: { name?: string; is_stash?: boolean; is_emergency?: boolean } | null) => {
  if (!g) return false;
  if ((g as any).is_stash === true || (g as any).is_emergency === true) return false;
  const name = (g.name || '').trim().toLowerCase();
  return (name === 'savings' || name === 'core savings') && !name.includes('stash') && !name.includes('emergency');
};

export const isProtectedSystemGoal = (g?: { name?: string; is_stash?: boolean; is_emergency?: boolean } | null) => {
  if (!g) return false;
  return isSystemStashGoal(g) || (g as any).is_emergency === true || /emergency/i.test(g.name || '');
};

interface CapOverflowInfo {
  goalId: string | null;
  isEmergencyVirtual?: boolean;
  goalName: string;
  currency: string;
  currentAssignedNative: number;
  currentTargetNative: number;
  deltaNative: number;
  newTargetNative: number;
  moveValBase: number;
  sourceLabel: string;
}

export default function FinancePoolsPage() {
  const finance = useFinanceData();
  const { assumptions, loading: assumptionsLoading, update: updateAssumptions } = useFinanceAssumptions();
  const { expenses: fixedExpenses, loading: fixedExpensesLoading, monthlyTotalInternal: fixedMonthlyTotal, monthlyTotal: fixedMonthlyTotalAll } = useFixedExpenses();
  const { boosts, totalBoostThisWeek, addBoostBatch, loading: boostsLoading } = useWeeklyBoosts();
  const { weekTypeMap, loading: weekTypesLoading } = useWeekTypes();
  const { trips, loading: tripsLoading } = useFinanceTrips();
  const allDataReady = !finance.loading && !assumptionsLoading && !fixedExpensesLoading && !boostsLoading && !weekTypesLoading && !tripsLoading;
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const initialTab = searchParams.get('tab') || 'pools';

  // Archive / Remove Pool modal & archived section state
  const [removeModalGoal, setRemoveModalGoal] = useState<typeof finance.goals[0] | null>(null);
  const [removeModalActionMode, setRemoveModalActionMode] = useState<'archive' | 'delete'>('archive');
  const [removeSweepRemaining, setRemoveSweepRemaining] = useState<'stash' | 'unallocated'>('stash');
  const [removePoolBusy, setRemovePoolBusy] = useState(false);
  const [archivedSectionOpen, setArchivedSectionOpen] = useState(false);

  const [loadingTimedOut, setLoadingTimedOut] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      setLoadingTimedOut(true);
    }, 1500);
    return () => clearTimeout(timer);
  }, []);

  const isPageLoading = !allDataReady && finance.goals.length === 0 && !loadingTimedOut;

  // Map goal_id → trip pool stats (using unified tripEngine — zero double-deduction, proper currency conversion)
  const goalTripSpent = useMemo(() => {
    const map = new Map<string, {
      spent: number;             // totalSpent in goal native currency
      spentBase: number;         // totalSpent in base currency
      fundedNative: number;      // totalFundedBudget in goal native currency
      fundedBase: number;        // totalFundedBudget in base currency
      remainingNative: number;   // poolRemainingClamped in goal native currency
      remainingBase: number;     // poolRemainingClamped in base currency
      unsettledSpentBase: number;
      txCount: number;
      tripName: string;
    }>();
    trips.forEach(t => {
      if (!t.goal_id) return;
      const goal = finance.goals.find(g => g.id === t.goal_id) || null;
      const stats = computeTripPoolStats({
        trip: t,
        goal,
        transactions: finance.transactions,
        allTrips: trips,
        convertToBase: finance.convertToBase,
      });
      const oneInBase = finance.convertToBase(1, goal?.currency || 'GBP') || 1;
      map.set(t.goal_id, {
        spent: Math.round((stats.totalSpent / oneInBase) * 100) / 100,
        spentBase: stats.totalSpent,
        fundedNative: Math.round((stats.totalFundedBudget / oneInBase) * 100) / 100,
        fundedBase: stats.totalFundedBudget,
        remainingNative: Math.round((stats.poolRemainingClamped / oneInBase) * 100) / 100,
        remainingBase: stats.poolRemainingClamped,
        unsettledSpentBase: stats.unsettledSpent,
        txCount: stats.tripTransactions.length,
        tripName: t.name,
      });
    });
    return map;
  }, [trips, finance.goals, finance.transactions, finance.convertToBase]);

  // Map goal_id → direct pool expenses (assigned via goal_id or matching pool category)
  const goalDirectSpent = useMemo(() => {
    const map = new Map<string, { spentBase: number; spentNative: number; count: number; unlinkedTxIds: string[] }>();
    const catByLowerName = new Map<string, string>();
    finance.categories.forEach(c => {
      if (c.name) catByLowerName.set(c.name.trim().toLowerCase(), c.id);
    });

    finance.goals.forEach(g => {
      if (isProtectedSystemGoal(g)) return;
      const matchingCatId = catByLowerName.get((g.name || '').trim().toLowerCase());
      let spentBase = 0;
      let count = 0;
      const unlinkedTxIds: string[] = [];

      for (const tx of finance.transactions) {
        if (tx.amount >= 0 || tx.is_transfer) continue;
        if ((tx as any).transfer_status === 'confirmed' || (tx as any).transfer_status === 'auto_confirmed') continue;
        const isDirectGoal = (tx as any).goal_id === g.id;
        const isMatchingCat = Boolean(matchingCatId && tx.category_id === matchingCatId && !(tx as any).goal_id);
        if (!isDirectGoal && !isMatchingCat) continue;

        spentBase += Math.abs(baseAmt(tx));
        count += 1;
        if (isMatchingCat) unlinkedTxIds.push(tx.id);
      }

      if (count > 0) {
        const oneInBase = finance.convertToBase(1, g.currency) || 1;
        const spentNative = Math.round((spentBase / oneInBase) * 100) / 100;
        map.set(g.id, {
          spentBase: Math.round(spentBase * 100) / 100,
          spentNative,
          count,
          unlinkedTxIds,
        });
      }
    });
    return map;
  }, [finance.goals, finance.transactions, finance.categories, finance.convertToBase]);

  // Create pool dialog
  const [selectedGoalForExpenses, setSelectedGoalForExpenses] = useState<FinanceGoal | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newAmount, setNewAmount] = useState('');
  const [newCurrency, setNewCurrency] = useState('GBP');
  const [newColor, setNewColor] = useState(POOL_COLORS[0]);
  const [newPercentAllocation, setNewPercentAllocation] = useState('0');
  const [newStartDate, setNewStartDate] = useState('');
  const [newDeadline, setNewDeadline] = useState('');
  const [newFundMode, setNewFundMode] = useState<'payday' | 'weekly_budget'>('payday');
  const [newFundWeeks, setNewFundWeeks] = useState('3');
  const [newFundStartWhen, setNewFundStartWhen] = useState<'this_week' | 'next_week'>('this_week');
  const [newRefillWhenSpent, setNewRefillWhenSpent] = useState(false);
  // Move funds dialog
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveFrom, setMoveFrom] = useState<PoolId>('');
  const [moveTo, setMoveTo] = useState<PoolId>('');
  const [moveAmount, setMoveAmount] = useState('');
  // Capacity overflow dialog
  const [capOverflowOpen, setCapOverflowOpen] = useState(false);
  const [capOverflowData, setCapOverflowData] = useState<CapOverflowInfo | null>(null);
  const [customNewTarget, setCustomNewTarget] = useState<string>('');
  // Edit goal dialog
  const [editOpen, setEditOpen] = useState(false);
  const [editGoalId, setEditGoalId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editTarget, setEditTarget] = useState('');
  const [editAssigned, setEditAssigned] = useState('');
  const [editCurrency, setEditCurrency] = useState('GBP');
  const [editColor, setEditColor] = useState(POOL_COLORS[0]);
  const [editIsStash, setEditIsStash] = useState(false);
  const [editPercentAllocation, setEditPercentAllocation] = useState('0');
  const [editStartDate, setEditStartDate] = useState('');
  const [editDeadline, setEditDeadline] = useState('');
  const [editRefillWhenSpent, setEditRefillWhenSpent] = useState(false);

  // Feasibility breakdown dialog
  const [feasibilityDialogOpen, setFeasibilityDialogOpen] = useState(false);
  const [selectedFeasibilityGoal, setSelectedFeasibilityGoal] = useState<typeof finance.goals[0] | null>(null);
  const [selectedFeasibilityAssessment, setSelectedFeasibilityAssessment] = useState<any>(null);

  const openFeasibilityDialog = (goal: typeof finance.goals[0], assessment: any) => {
    setSelectedFeasibilityGoal(goal);
    setSelectedFeasibilityAssessment(assessment);
    setFeasibilityDialogOpen(true);
  };

  const baseCurrency = finance.settings?.base_currency || 'GBP';
  const fmt = (n: number) => formatCurrency(n, baseCurrency);
  const wtMap = useMemo(() => weekTypeMap(), [weekTypeMap]);

  // Auto-consolidate and guarantee fixed permanent system pots (Savings Stash & Savings)
  const systemPotsInitializedRef = useRef(false);
  useEffect(() => {
    if (finance.loading || !finance.hasLoadedOnce || systemPotsInitializedRef.current) return;

    const runInitSystemPots = async () => {
      systemPotsInitializedRef.current = true;

      // 1. Savings Stash (Fixed Pot)
      const stashes = finance.goals.filter(isSystemStashGoal);
      if (stashes.length > 1) {
        const primary = stashes[0];
        const duplicates = stashes.slice(1);
        const extraAssigned = duplicates.reduce((sum, d) => sum + (d.assigned_amount || 0), 0);
        await finance.updateGoal(primary.id, {
          name: 'Savings Stash',
          assigned_amount: (primary.assigned_amount || 0) + extraAssigned,
          is_stash: true,
        } as any);
        for (const dup of duplicates) {
          await finance.deleteGoal(dup.id);
        }
        toast.success(`Consolidated ${stashes.length} Savings Stashes into 1 pool`);
      } else if (stashes.length === 1) {
        const s = stashes[0];
        if (!(s as any).is_stash || s.name !== 'Savings Stash') {
          await finance.updateGoal(s.id, {
            name: 'Savings Stash',
            is_stash: true,
          } as any);
        }
      } else {
        await finance.addGoal({
          name: 'Savings Stash',
          description: 'Permanent pot for weekly budget surpluses and overspend coverage',
          target_amount: 1000,
          assigned_amount: 0,
          currency: baseCurrency,
          priority: 2,
          safety_mode: 'balanced',
          color: '#10b981',
          is_stash: true,
          percent_allocation: 0,
        } as any);
      }

      // 2. Emergency Fund (Fixed Pot - receives 10% of Gamma Salary)
      const emergencyGoals = finance.goals.filter(g => (g as any).is_emergency === true || g.name.toLowerCase().includes('emergency'));
      let primaryEmergencyGoal = emergencyGoals[0] || null;
      if (!primaryEmergencyGoal) {
        await finance.addGoal({
          name: 'Emergency Fund',
          description: 'Permanent safety reserve & 10% Gamma savings cushion',
          target_amount: 1000,
          assigned_amount: 0,
          currency: baseCurrency,
          priority: 1,
          safety_mode: 'balanced',
          color: '#ef4444',
          percent_allocation: 10,
        } as any);
      } else if (primaryEmergencyGoal.percent_allocation !== 10) {
        await finance.updateGoal(primaryEmergencyGoal.id, {
          percent_allocation: 10,
        } as any);
      }

      // 3. Migrate and remove any separate general "Savings" / "Core Savings" system pot into Emergency Fund
      const savingsGoals = finance.goals.filter(isSystemSavingsGoal);
      if (savingsGoals.length > 0 && primaryEmergencyGoal) {
        const savingsAssignedToRollOver = savingsGoals.reduce((sum, s) => sum + (s.assigned_amount || 0), 0);
        if (savingsAssignedToRollOver > 0) {
          await finance.updateGoal(primaryEmergencyGoal.id, {
            assigned_amount: (primaryEmergencyGoal.assigned_amount || 0) + savingsAssignedToRollOver,
          } as any);
        }
        for (const s of savingsGoals) {
          await finance.deleteGoal(s.id);
        }
      }
    };

    runInitSystemPots();
  }, [finance.goals, finance.loading, finance.hasLoadedOnce, baseCurrency]);

  // Auto-reconcile spending pools (e.g. Office Set Up) where expenses were assigned (e.g. £28 + £90 = £118)
  // against a funded target (e.g. £150), but assigned_amount was wiped to 0
  const reconciledPoolsRef = useRef<Set<string>>(new Set());
  const reconcileRanRef = useRef(false);

  useEffect(() => {
    if (!allDataReady || reconcileRanRef.current || finance.loading || !finance.hasLoadedOnce) return;

    const runReconcile = async () => {
      reconcileRanRef.current = true;
      let hasChanges = false;

      for (const g of finance.goals) {
        if (isProtectedSystemGoal(g) || isGoalArchived(g) || goalTripSpent.has(g.id)) continue;
        const spentInfo = goalDirectSpent.get(g.id);
        if (!spentInfo || spentInfo.spentNative <= 0) continue;

        const targetNative = g.target_amount || 0;
        const assignedNative = g.assigned_amount || 0;
        const expectedRemaining = Math.max(0, Math.round((targetNative - spentInfo.spentNative) * 100) / 100);
        const reconcileKey = `${g.id}_${spentInfo.spentNative}_${targetNative}`;

        if (reconciledPoolsRef.current.has(reconcileKey)) continue;
        reconciledPoolsRef.current.add(reconcileKey);

        // Link any category-matched transactions that were missing goal_id
        if (spentInfo.unlinkedTxIds.length > 0) {
          try {
            await supabase
              .from('finance_transactions')
              .update({ goal_id: g.id })
              .in('id', spentInfo.unlinkedTxIds);
            hasChanges = true;
          } catch (err) {
            console.error('Failed to link transactions to goal', err);
          }
        }
      }

      if (hasChanges) {
        await finance.refetch();
      }
    };

    runReconcile();
  }, [allDataReady, finance.loading, finance.hasLoadedOnce, finance.goals, goalDirectSpent, goalTripSpent]);

  const potSchedule = useMemo(() => {
    return computeMonthlyPotSchedule({
      goals: finance.goals,
      transactions: finance.transactions,
      categories: finance.categories,
      convertToBase: finance.convertToBase,
      referenceDate: startOfMonth(new Date()),
    });
  }, [finance.goals, finance.transactions, finance.categories, finance.convertToBase]);

  // Paycheck Detection (evaluated first so monthly pools anchor accurately to paid cycles)
  const detectedPaycheck = useMemo(
    () => detectPaycheck(finance.transactions, finance.categories),
    [finance.transactions, finance.categories]
  );

  const snapshot = useMemo(() => {
    if (!assumptions) return null;
    const now = new Date();
    // Only anchor pool policy snapshot to next month if next month's salary has actually landed
    const poolRefDate = detectedPaycheck?.isNextMonthPaycheck
      ? new Date(now.getFullYear(), now.getMonth() + 1, 15)
      : now;
    return computePolicySnapshot(
      assumptions, finance.accounts, finance.transactions, finance.categories,
      finance.goals, finance.convertToBase, fixedMonthlyTotal, undefined, wtMap, trips, fixedMonthlyTotalAll,
      poolRefDate,
    );
  }, [assumptions, finance.accounts, finance.transactions, finance.categories, finance.goals, finance.convertToBase, fixedMonthlyTotal, fixedMonthlyTotalAll, wtMap, trips, detectedPaycheck]);

  const totalCash = snapshot?.totalLiquidCash ?? 0;
  const weeksUntilIncome = snapshot?.weeksUntilIncome ?? 0;
  const isDrawdown = snapshot?.isDrawdownMode ?? false;

  const totalGoalAssigned = finance.goals.reduce((s, g) => s + (g.assigned_amount || 0), 0);
  // Use snapshot values for living/spending pool
  const livingRemainder = snapshot?.livingPool ?? 0;
  const targetSavings = snapshot?.targetSavings ?? 0;
  const spendablePool = snapshot?.spendablePool ?? 0;
  // Weekly budget from snapshot (single source of truth)
  const weeklyFromRemainder = snapshot?.baseWeeklyFun ?? 0;

  const essentialVariable = snapshot?.computedEssentialVariable ?? (assumptions as any)?.estimated_essential_variable ?? 0;
  const rawBufferMonths = assumptions?.buffer_months ?? 1;
  const actualMonthlySurvival = snapshot?.emergencySurvivalMonthly ?? snapshot?.survivalCostMonthly ?? (fixedMonthlyTotal + essentialVariable);

  const newPoolMidMonthAdvice = useMemo(() => {
    const rawAmt = parseFloat(newAmount) || 0;
    const totalAmountBase = finance.convertToBase(rawAmt, newCurrency);
    const numWeeks = Math.max(1, parseInt(newFundWeeks, 10) || 3);
    const weeklyTotalAllowance = (essentialVariable / 4.33) + weeklyFromRemainder + totalBoostThisWeek;
    const typicalWeeklySpend = computeTypicalWeeklyVariableSpend(
      finance.transactions,
      finance.categories,
      wtMap,
      trips,
      new Date(),
    ) || (essentialVariable / 4.33 + weeklyFromRemainder * 0.65);
    const thisWeekSpent = computeWeekVariableSpend(
      finance.transactions,
      finance.categories,
      startOfWeek(new Date(), { weekStartsOn: 1 }),
    );
    const thisWeekSpentTotal = (thisWeekSpent?.essentialSpent || 0) + (thisWeekSpent?.funSpent || 0);
    const dayOfWeek = new Date().getDay();
    const daysLeft = 7 - (dayOfWeek === 0 ? 7 : dayOfWeek) + 1;
    return evaluateMidMonthPotFeasibility({
      totalAmount: totalAmountBase,
      weeksCount: numWeeks,
      startWhen: newFundStartWhen,
      weeklyBudget: weeklyTotalAllowance,
      typicalWeeklySpend,
      thisWeekSpentSoFar: thisWeekSpentTotal,
      daysLeftThisWeek: daysLeft,
      fmt,
    });
  }, [newAmount, newCurrency, newFundWeeks, newFundStartWhen, essentialVariable, weeklyFromRemainder, totalBoostThisWeek, finance.transactions, finance.categories, finance.convertToBase, wtMap, trips, fmt]);

  // Target month should ONLY advance to next month if next month's salary has landed, or if calendar month has actually turned
  const targetMonthDate = useMemo(() => {
    const now = new Date();
    if (detectedPaycheck?.isNextMonthPaycheck) {
      return new Date(now.getFullYear(), now.getMonth() + 1, 1);
    }
    return now;
  }, [detectedPaycheck]);

  const targetMonthLabel = (detectedPaycheck?.isNextMonthPaycheck)
    ? detectedPaycheck.targetMonthName
    : format(targetMonthDate, 'MMMM yyyy');
  const isCurrentMonth = useMemo(() => isSameMonth(targetMonthDate, new Date()), [targetMonthDate]);

  const essentialCatIds = useMemo(() => new Set(
    finance.categories.filter(c => c.is_essential && c.type === 'variable').map(c => c.id)
  ), [finance.categories]);

  const effectiveFixedMonthly = fixedMonthlyTotalAll || fixedMonthlyTotal;

  // Helper to build the complete dynamic Living Budget Pot summary for any calendar month M
  // (Supports showing BOTH November Living Budget and December Living Budget during the end-of-month payday overlap,
  // and automatically retiring November as soon as the calendar turns to December 1st!)
  const buildLivingMonthSummary = useMemo(() => {
    const { cleaned: dedupedTxs } = deduplicateTransactions(finance.transactions);
    const catMap = new Map(finance.categories.map(c => [c.id, c]));

    return (mDate: Date) => {
      const mStart = startOfMonth(mDate);
      const mEnd = endOfMonth(mDate);
      const mLabel = format(mStart, 'MMMM yyyy');
      const mShortLabel = format(mStart, 'MMMM');
      const isThisCurrentCalMonth = isSameMonth(mStart, new Date());
      const isFutureCalMonth = mStart > endOfMonth(new Date());

      const plan = assumptions
        ? computeMonthDailyAllowancePlan({
            monthDate: mStart,
            assumptions,
            transactions: finance.transactions,
            categories: finance.categories,
            goals: finance.goals,
            convertToBase: finance.convertToBase,
            fixedExpensesMonthly: effectiveFixedMonthly,
            weekTypeMap: typeof wtMap === 'function' ? wtMap() : wtMap,
            trips,
          })
        : null;

      const stashSweeps = plan && isThisCurrentCalMonth
        ? computeMonthStashSweepSummary({
            monthPlan: plan,
            transactions: finance.transactions,
            categories: finance.categories,
            goals: finance.goals,
            trips,
            today: new Date(),
          })
        : null;

      const daysCount = plan?.daysInMonth ?? Math.max(1, differenceInCalendarDays(mEnd, mStart) + 1);

      // Check if a Gamma paycheck for this month has already been processed & allocated into the savings pots.
      // CRITICAL: Once the paycheck tops up the savings pots' `assigned_amount` in the database, a fresh
      // un-anchored calculation would see `remainingToSave` reduced by that amount!
      // By reading the persisted paycheck allocation breakdown for this month, we preserve the exact
      // amount transferred into each savings pot and show the per-pot transfer chips inside the Living Pot card!
      let persistedPotAllocations: Array<{ goalId: string; goalName: string; allocatedAmount: number }> = [];
      let persistedPotTotal = 0;

      for (const tx of dedupedTxs) {
        if (tx.amount < 1000 || tx.is_transfer) continue;
        const effDate = getEffectiveTxMonthDate(tx, catMap);
        if (effDate < mStart || effDate > mEnd) continue;
        const rawObj = (tx.raw as any) || {};
        const breakdownObj = rawObj.paycheck_allocation_breakdown;
        if (breakdownObj && Array.isArray(breakdownObj.goalAllocations) && breakdownObj.totalGoalAllocations > 0) {
          persistedPotAllocations = breakdownObj.goalAllocations.filter((a: any) => a.allocatedAmount > 0.01);
          persistedPotTotal = Number(breakdownObj.totalGoalAllocations) || 0;
          break;
        }
      }

      const rawGoalSavings = persistedPotTotal > 0 ? persistedPotTotal : (plan?.potSavingsMonthly ?? 0);
      const gammaIncome = plan?.gammaMonthlyIncome ?? (assumptions?.expected_monthly_income || 2400);
      const extraIncome = (plan?.ventureIncomeTotalInMonth ?? 0) + (plan?.extraIncomeTotal ?? 0);
      const totalIncome = gammaIncome + extraIncome;
      const fixedDedicated = plan?.fixedBillsMonthly ?? effectiveFixedMonthly;
      const essentialDedicated = plan?.variableEssentialsMonthly ?? essentialVariable;

      let fixedPaid = 0;
      let essentialSpent = 0;
      let funSpent = 0;

      // Only count actual transactions whose effective date falls inside this month (or raw date for non-Gamma spend)
      if (!isFutureCalMonth) {
        for (const tx of dedupedTxs) {
          if (tx.is_transfer || tx.is_reimbursable) continue;
          if (tx.transfer_status === 'confirmed' || tx.transfer_status === 'auto_confirmed') continue;
          if (isInternalTransferTx(tx)) continue;
          if ((tx as any).goal_id || (tx as any).is_travel_spend || (tx as any).trip_id) continue;

          const d = getEffectiveTxMonthDate(tx, catMap);
          if (d < mStart || d > mEnd) continue;

          const cat = catMap.get(tx.category_id || '');
          if (cat?.exclude_from_reports) continue;

          const amt = Math.abs(baseAmt(tx));

          if ((tx as any).is_refund && tx.amount > 0) {
            if (essentialCatIds.has(tx.category_id || '') || cat?.is_essential) {
              essentialSpent = Math.max(0, essentialSpent - amt);
            } else {
              funSpent = Math.max(0, funSpent - amt);
            }
            continue;
          }

          if (tx.amount >= 0) continue;
          if (cat?.type === 'income' || cat?.type === 'transfer') continue;

          const isFixed = Boolean((tx as any).fixed_expense_id || tx.is_fixed || cat?.type === 'fixed');
          if (isFixed) {
            const overage = Number((tx as any).fixed_overage_amount) || 0;
            const covered = (tx as any).fixed_covered_amount !== undefined
              ? Number((tx as any).fixed_covered_amount)
              : Math.max(0, amt - overage);
            fixedPaid += covered;
            if (overage > 0) {
              if (essentialCatIds.has(tx.category_id || '') || cat?.is_essential) {
                essentialSpent += overage;
              } else {
                funSpent += overage;
              }
            }
          } else if (essentialCatIds.has(tx.category_id || '') || cat?.is_essential) {
            essentialSpent += amt;
          } else {
            funSpent += amt;
          }
        }
      }

      const emergencyDedicated = Math.round(gammaIncome * 0.10 * 100) / 100;

      const maxForPots = isThisCurrentCalMonth
        ? Math.max(
            0,
            gammaIncome -
              Math.max(fixedDedicated, fixedPaid) -
              Math.max(essentialDedicated, essentialSpent) -
              emergencyDedicated -
              funSpent
          )
        : Math.max(0, gammaIncome - fixedDedicated - essentialDedicated - emergencyDedicated);

      const potSavingsDedicated = Math.min(rawGoalSavings, maxForPots);
      const funDedicated = Math.max(0, gammaIncome - fixedDedicated - essentialDedicated - emergencyDedicated - potSavingsDedicated) + extraIncome;
      const cardSpendCap = essentialDedicated + funDedicated;
      const dailyCardCap = daysCount > 0 ? cardSpendCap / daysCount : 0;
      const livingTarget = fixedDedicated + cardSpendCap;

      const sweptToStash = stashSweeps?.sweptToStashTotal ?? 0;
      const remFixed = Math.max(0, fixedDedicated - fixedPaid);
      const remEssentials = Math.max(0, essentialDedicated - essentialSpent);
      const remFun = Math.max(0, funDedicated - funSpent);
      const remCardSpendable = stashSweeps
        ? stashSweeps.remainingSpendableInMonth
        : Math.max(0, remEssentials + remFun - sweptToStash);
      const remLivingReserve = isFutureCalMonth
        ? livingTarget
        : (remFixed + remCardSpendable);
      const totalSpent = fixedPaid + essentialSpent + funSpent;

      return {
        monthDate: mStart,
        monthKey: format(mStart, 'yyyy-MM'),
        monthLabel: mLabel,
        shortMonthName: mShortLabel,
        daysInMonth: daysCount,
        isCurrentCalMonth: isThisCurrentCalMonth,
        isFutureCalMonth,
        gammaIncome,
        extraIncome,
        totalIncome,
        fixedDedicated,
        fixedPaid,
        remFixed,
        essentialDedicated,
        essentialSpent,
        remEssentials,
        emergencyDedicated,
        potSavingsDedicated,
        funDedicated,
        funSpent,
        remFun,
        cardSpendCap,
        dailyCardCap,
        livingTarget,
        sweptToStash,
        remCardSpendable,
        remLivingReserve,
        totalSpent,
        persistedPotAllocations,
      };
    };
  }, [assumptions, finance.transactions, finance.categories, finance.goals, finance.convertToBase, effectiveFixedMonthly, essentialVariable, wtMap, trips, essentialCatIds]);

  const currentCalMonthSummary = useMemo(
    () => buildLivingMonthSummary(new Date()),
    [buildLivingMonthSummary]
  );

  // When a late-month Gamma paycheck lands (e.g. Nov 30th for December), spawn the Next Month Living Budget pot
  // alongside the current month's pot until the current month finishes!
  const hasNextMonthFundedPot = Boolean(detectedPaycheck?.isNextMonthPaycheck);
  const nextCalMonthSummary = useMemo(() => {
    if (!hasNextMonthFundedPot) return null;
    const now = new Date();
    return buildLivingMonthSummary(new Date(now.getFullYear(), now.getMonth() + 1, 1));
  }, [hasNextMonthFundedPot, buildLivingMonthSummary]);

  // Active Living Pots to display:
  // - During normal month: [Current Month Living Pot]
  // - On end-of-month payday (e.g. Nov 30): [November Living Pot (finishing up), December Living Pot (newly funded)]
  // - On Dec 1st: November automatically disappears and only [December Living Pot] is shown!
  const activeLivingPotSummaries = useMemo(() => {
    const list = [currentCalMonthSummary];
    if (nextCalMonthSummary && nextCalMonthSummary.monthKey !== currentCalMonthSummary.monthKey) {
      list.push(nextCalMonthSummary);
    }
    return list;
  }, [currentCalMonthSummary, nextCalMonthSummary]);

  // Primary summary aliases for backwards compatibility
  const primaryLivingSummary = nextCalMonthSummary || currentCalMonthSummary;
  const monthlyGoalSavingsTarget = primaryLivingSummary.potSavingsDedicated;
  const daysInTargetMonth = primaryLivingSummary.daysInMonth;
  const monthlyTotalIncome = primaryLivingSummary.totalIncome;
  const fixedPaidSoFar = primaryLivingSummary.fixedPaid;
  const essentialSpentSoFar = primaryLivingSummary.essentialSpent;
  const funSpentSoFar = primaryLivingSummary.funSpent;
  const monthlyFunBudget = primaryLivingSummary.funDedicated;
  const monthlyCardSpendCap = primaryLivingSummary.cardSpendCap;
  const dailyCardSpendCap = primaryLivingSummary.dailyCardCap;
  const monthlyLivingTarget = primaryLivingSummary.livingTarget;
  const sweptToStashThisMonth = primaryLivingSummary.sweptToStash;
  const remainingFixedBills = primaryLivingSummary.remFixed;
  const remainingEssentials = primaryLivingSummary.remEssentials;
  const remainingFun = primaryLivingSummary.remFun;
  const remainingLivingReserve = primaryLivingSummary.remLivingReserve;
  const totalSpentSoFar = primaryLivingSummary.totalSpent;

  // Ring-fence BOTH the remaining days of the current month AND the newly landed next-month Living Budget
  // so a Nov 30th paycheck for December is 100% protected inside the December Living Pot!
  const livingReserveToProtect = useMemo(() => {
    return activeLivingPotSummaries.reduce((sum, s) => sum + s.remLivingReserve, 0);
  }, [activeLivingPotSummaries]);

  const nonEmergencyGoalTotalEarly = useMemo(() => {
    return finance.goals
      .filter(g => !(g as any).is_emergency && !g.name.toLowerCase().includes('emergency'))
      .reduce((s, g) => s + finance.convertToBase(g.assigned_amount || 0, g.currency), 0);
  }, [finance.goals, finance.convertToBase]);

  // Emergency buffer baseline
  const costPerEmergencyMonth = actualMonthlySurvival * 1.2;
  const bufferMonths = Math.max(1, rawBufferMonths);
  const emergencyFloor = bufferMonths * costPerEmergencyMonth;

  const [ladderDialogOpen, setLadderDialogOpen] = useState(false);

  const targetMonthsVal = parseInt(
    String((finance.settings?.fx_rates as any)?.target_buffer_months || localStorage.getItem('gvb_target_buffer_months') || '6')
  ) || 6;

  const ladderState = useMemo(() => {
    return computeEmergencyLadder({
      activeMonths: bufferMonths,
      targetMonths: targetMonthsVal,
      monthlySurvival: actualMonthlySurvival,
      totalLiquidCash: totalCash,
      goals: finance.goals,
      convertToBase: finance.convertToBase,
      monthlyLivingReserve: livingReserveToProtect,
      transactions: finance.transactions,
    });
  }, [bufferMonths, targetMonthsVal, actualMonthlySurvival, totalCash, finance.goals, finance.convertToBase, livingReserveToProtect, finance.transactions]);

  const handleLevelUpEmergencyMonth = async () => {
    if (!updateAssumptions) return;
    const nextVal = bufferMonths + 1;
    await updateAssumptions({
      buffer_months: nextVal,
    });
    toast.success(`🎉 Emergency reserve successfully increased to ${nextVal} months!`);
  };

  // Sub-breakdown of living/spending pool
  const fixedReserve = isDrawdown && weeksUntilIncome > 0
    ? (fixedMonthlyTotal / 4.33) * weeksUntilIncome
    : fixedMonthlyTotal;
  const essentialReserve = isDrawdown && weeksUntilIncome > 0
    ? (essentialVariable / 4.33) * weeksUntilIncome
    : essentialVariable;
  const funMoney = Math.max(0, spendablePool - fixedReserve - essentialReserve);

  // Identify existing Emergency Reserve goal if any
  const emergencyGoal = useMemo(() => {
    return finance.goals.find(g => (g as any).is_emergency === true || g.name.toLowerCase().includes('emergency'));
  }, [finance.goals]);

  // Real-time feasibility assessments for Create & Edit Pool dialogs
  const expectedMonthlyIncomeVal = (assumptions?.expected_monthly_income && assumptions.expected_monthly_income > 0)
    ? assumptions.expected_monthly_income
    : undefined;

  const activeFeasibilityAssessment = useMemo(() => {
    if (!selectedFeasibilityGoal) return null;
    return evaluatePoolFeasibility({
      targetAmount: finance.convertToBase(selectedFeasibilityGoal.target_amount || 0, selectedFeasibilityGoal.currency),
      currentAssigned: finance.convertToBase(selectedFeasibilityGoal.assigned_amount || 0, selectedFeasibilityGoal.currency),
      deadline: selectedFeasibilityGoal.deadline || null,
      startDate: selectedFeasibilityGoal.start_date || null,
      existingGoals: finance.goals,
      evaluatingGoalId: selectedFeasibilityGoal.id,
      transactions: finance.transactions,
      categories: finance.categories,
      fixedMonthlyExpenses: fixedMonthlyTotal,
      weeklyVariableBudget: essentialVariable / 4.33,
      expectedMonthlyIncome: expectedMonthlyIncomeVal,
      convertToBase: finance.convertToBase,
    });
  }, [selectedFeasibilityGoal, finance.goals, finance.transactions, finance.categories, fixedMonthlyTotal, essentialVariable, expectedMonthlyIncomeVal, finance.convertToBase]);

  const createFeasibility = useMemo(() => {
    const targetVal = finance.convertToBase(parseFloat(newName ? newAmount : '0') || 0, newCurrency);
    return evaluatePoolFeasibility({
      targetAmount: targetVal,
      currentAssigned: 0,
      deadline: newDeadline || null,
      startDate: newStartDate || null,
      existingGoals: finance.goals,
      transactions: finance.transactions,
      categories: finance.categories,
      fixedMonthlyExpenses: fixedMonthlyTotal,
      weeklyVariableBudget: essentialVariable / 4.33,
      expectedMonthlyIncome: expectedMonthlyIncomeVal,
      convertToBase: finance.convertToBase,
    });
  }, [newAmount, newCurrency, newDeadline, newStartDate, newName, finance.goals, finance.transactions, finance.categories, fixedMonthlyTotal, essentialVariable, assumptions, expectedMonthlyIncomeVal, finance.convertToBase]);

  const editingGoal = useMemo(() => {
    return editGoalId ? finance.goals.find(g => g.id === editGoalId) || null : null;
  }, [editGoalId, finance.goals]);
  const isEditingProtected = isProtectedSystemGoal(editingGoal);

  const editFeasibility = useMemo(() => {
    const targetVal = finance.convertToBase(parseFloat(editTarget) || 0, editCurrency);
    const goal = editingGoal;
    const assignedVal = goal ? finance.convertToBase(goal.assigned_amount || 0, goal.currency) : 0;

    return evaluatePoolFeasibility({
      targetAmount: targetVal,
      currentAssigned: assignedVal,
      deadline: editDeadline || null,
      startDate: editStartDate || null,
      existingGoals: finance.goals,
      evaluatingGoalId: editGoalId,
      transactions: finance.transactions,
      categories: finance.categories,
      fixedMonthlyExpenses: fixedMonthlyTotal,
      weeklyVariableBudget: essentialVariable / 4.33,
      expectedMonthlyIncome: expectedMonthlyIncomeVal,
      convertToBase: finance.convertToBase,
    });
  }, [editTarget, editCurrency, editDeadline, editStartDate, editGoalId, finance.goals, finance.transactions, finance.categories, fixedMonthlyTotal, essentialVariable, assumptions, expectedMonthlyIncomeVal, finance.convertToBase]);

  const emergencyGoalAssigned = useMemo(() => {
    if (!emergencyGoal) return 0;
    return finance.convertToBase(emergencyGoal.assigned_amount || 0, emergencyGoal.currency);
  }, [emergencyGoal, finance.convertToBase]);

  const baseOtherGoalTotal = useMemo(() => {
    return finance.goals
      .filter(g => !(g as any).is_emergency && !g.name.toLowerCase().includes('emergency') && !isSystemSavingsGoal(g) && !isGoalArchived(g))
      .reduce((s, g) => s + finance.convertToBase(g.assigned_amount || 0, g.currency), 0);
  }, [finance.goals, finance.convertToBase]);

  const unassignedCash = Math.max(0, totalCash - baseOtherGoalTotal);

  // Ring-fence Living & Monthly Budget Pool FIRST so next month's living is never starved
  // Once bills (like rent) are paid in the month, reserve only the remaining unpaid living expenses
  const livingPoolReserved = Math.min(unassignedCash, livingReserveToProtect);
  const cashAfterLivingReserve = Math.max(0, unassignedCash - livingPoolReserved);

  // Cash for emergency includes explicitly assigned emergency funds + all remaining safety-net cash after Living Pool reserve
  const cashForEmergency = Math.max(emergencyGoalAssigned, cashAfterLivingReserve);
  const currentEmergencyFunded = cashForEmergency;
  const emergencyShortfallAmt = Math.max(0, emergencyFloor - currentEmergencyFunded);
  const isEmergencyFull = emergencyShortfallAmt <= 0.01;

  const extraSavingsCash = 0;
  const livingPoolCash = livingPoolReserved;
  const unallocatedSurplusCash = 0;

  const otherGoalSegments = useMemo(() => {
    return finance.goals
      .filter(g => !(g as any).is_emergency && !g.name.toLowerCase().includes('emergency') && !isSystemSavingsGoal(g) && !isGoalArchived(g))
      .map(g => {
        const baseAmtVal = finance.convertToBase(g.assigned_amount || 0, g.currency);
        return {
          label: g.name,
          amount: baseAmtVal,
          color: g.color || '#4558ff',
        };
      })
      .filter(seg => seg.amount > 0.01);
  }, [finance.goals, finance.convertToBase]);

  const sortedNonEmergencyGoals = useMemo(() => {
    const nonEmergency = finance.goals.filter(
      g => !(g as any).is_emergency && !g.name.toLowerCase().includes('emergency') && !isSystemSavingsGoal(g) && !isGoalArchived(g)
    );
    return [...nonEmergency].sort((a, b) => {
      const aAssigned = a.assigned_amount || 0;
      const aTripInfo = goalTripSpent.get(a.id);
      const aDirectSpent = goalDirectSpent.get(a.id)?.spentNative || 0;
      const aRemaining = aTripInfo ? aTripInfo.remainingNative : aAssigned;
      const aEffective = a.refill_when_spent
        ? aRemaining
        : (aTripInfo ? aTripInfo.fundedNative : aAssigned + aDirectSpent);
      const aHit = a.target_amount > 0 && aEffective >= a.target_amount;

      const bAssigned = b.assigned_amount || 0;
      const bTripInfo = goalTripSpent.get(b.id);
      const bDirectSpent = goalDirectSpent.get(b.id)?.spentNative || 0;
      const bRemaining = bTripInfo ? bTripInfo.remainingNative : bAssigned;
      const bEffective = b.refill_when_spent
        ? bRemaining
        : (bTripInfo ? bTripInfo.fundedNative : bAssigned + bDirectSpent);
      const bHit = b.target_amount > 0 && bEffective >= b.target_amount;

      // 1. Completed / Fully funded goals go to the bottom (last)
      if (aHit !== bHit) {
        return aHit ? 1 : -1;
      }

      // 2. Fixed system pots (Savings Stash) stay visible at top of active pools
      const aIsStash = isSystemStashGoal(a);
      const bIsStash = isSystemStashGoal(b);
      if (aIsStash && !bIsStash) return -1;
      if (!aIsStash && bIsStash) return 1;

      // 3. Soonest due date first
      const aHasDeadline = !!a.deadline;
      const bHasDeadline = !!b.deadline;

      if (aHasDeadline && bHasDeadline) {
        const aDate = new Date(String(a.deadline).split('T')[0] + 'T00:00:00').getTime();
        const bDate = new Date(String(b.deadline).split('T')[0] + 'T00:00:00').getTime();
        return aDate - bDate;
      }

      // Pools with deadlines come before pools without deadlines
      if (aHasDeadline !== bHasDeadline) {
        return aHasDeadline ? -1 : 1;
      }

      return (a.priority || 99) - (b.priority || 99);
    });
  }, [finance.goals, goalTripSpent, goalDirectSpent]);

  const archivedNonEmergencyGoals = useMemo(() => {
    return finance.goals
      .filter(g => !(g as any).is_emergency && !g.name.toLowerCase().includes('emergency') && !isSystemSavingsGoal(g) && isGoalArchived(g))
      .sort((a, b) => {
        const aAt = getGoalArchivedAt(a) || a.deadline || a.updated_at || '';
        const bAt = getGoalArchivedAt(b) || b.deadline || b.updated_at || '';
        return bAt.localeCompare(aAt);
      });
  }, [finance.goals]);

  const assignedOtherGoalsTotal = otherGoalSegments.reduce((s, seg) => s + seg.amount, 0);

  // Stacked bar segments
  const goalSegments = otherGoalSegments;
  const assignedGoalsTotal = goalSegments.reduce((s, seg) => s + seg.amount, 0);

  // Build pool options for the move dialog
  const poolOptions: { id: PoolId; label: string; available: number; cap?: number }[] = useMemo(() => {
    const opts: { id: PoolId; label: string; available: number; cap?: number }[] = [];

    // Emergency Reserve pool option
    const emId = emergencyGoal ? emergencyGoal.id : EMERGENCY_VIRTUAL;
    const emAvailable = emergencyGoal ? Math.max(emergencyGoalAssigned, currentEmergencyFunded) : currentEmergencyFunded;
    opts.push({
      id: emId,
      label: 'Emergency Reserve (10% Gamma)',
      available: emAvailable,
      cap: emergencyFloor,
    });

    finance.goals.forEach(g => {
      if ((g as any).is_emergency || g.name.toLowerCase().includes('emergency') || isSystemSavingsGoal(g) || isGoalArchived(g)) return;
      const isStash = isSystemStashGoal(g);
      const extraLabel = isStash ? ' (Fixed Stash)' : '';
      const baseAvailable = finance.convertToBase(g.assigned_amount || 0, g.currency);
      opts.push({
        id: g.id,
        label: `${g.name}${extraLabel}`,
        available: baseAvailable,
        cap: finance.convertToBase(g.target_amount, g.currency),
      });
    });
    return opts;
  }, [finance.goals, extraSavingsCash, emergencyGoal, emergencyGoalAssigned, currentEmergencyFunded, emergencyFloor, finance.convertToBase]);

  const emergencyMonthsCovered = actualMonthlySurvival > 0 ? (currentEmergencyFunded / actualMonthlySurvival) : 0;
  const isEmergencyShort = emergencyShortfallAmt > 0.01;
  const emergencySegColor = (isEmergencyShort || emergencyMonthsCovered < 2) ? '#f43f5e' : emergencyMonthsCovered < 3 ? '#f59e0b' : '#10b981';

  const segments = [
    ...(currentEmergencyFunded > 0 ? [{ label: 'Emergency Reserve', amount: currentEmergencyFunded, color: emergencySegColor }] : []),
    ...(livingPoolReserved > 0.01 ? [{ label: 'Living Reserve', amount: livingPoolReserved, color: '#0ea5e9' }] : []),
    ...otherGoalSegments,
  ];
  const totalForBar = Math.max(totalCash, segments.reduce((s, seg) => s + seg.amount, 0)) || 1;

  const paycheckTx = detectedPaycheck?.transaction || null;

  const [paycheckAllocated, setPaycheckAllocated] = useState(false);
  const [revertSecondsLeft, setRevertSecondsLeft] = useState<number>(0);
  const [isReverting, setIsReverting] = useState(false);

  useEffect(() => {
    if (!paycheckTx) return;
    const isProc = isPaycheckProcessed(paycheckTx);
    setPaycheckAllocated(isProc);

    // If marked processed or snapshot cached locally, sync full breakdown to database so mobile & laptop stay 100% identical
    const localSnap = getPaycheckAllocationMeta(paycheckTx.id)?.breakdown;
    const isLocalProc = localStorage.getItem(`paycheck_processed_${paycheckTx.id}`) === 'true';
    const rawObj = (paycheckTx.raw as any) || {};
    if (
      (isLocalProc || localSnap) &&
      (!rawObj.paycheck_allocated || (localSnap && !rawObj.paycheck_allocation_breakdown))
    ) {
      finance.updateTransaction(paycheckTx.id, {
        raw: {
          ...rawObj,
          paycheck_allocated: true,
          allocated_at: rawObj.allocated_at || Date.now(),
          ...(localSnap && !rawObj.paycheck_allocation_breakdown
            ? { paycheck_allocation_breakdown: localSnap }
            : {}),
        },
      });
    }

    if (isProc) {
      const meta = getPaycheckAllocationMeta(paycheckTx.id);
      if (meta) {
        const elapsedSec = Math.floor((Date.now() - meta.allocatedAt) / 1000);
        const remainingSec = Math.max(0, 120 - elapsedSec);
        setRevertSecondsLeft(remainingSec);
      } else {
        setRevertSecondsLeft(0);
      }
    } else {
      setRevertSecondsLeft(0);
    }
  }, [paycheckTx]);

  // Live 1-second countdown interval when revertSecondsLeft > 0
  useEffect(() => {
    if (!paycheckAllocated || revertSecondsLeft <= 0 || !paycheckTx) return;

    const interval = setInterval(() => {
      const meta = getPaycheckAllocationMeta(paycheckTx.id);
      if (meta) {
        const elapsedSec = Math.floor((Date.now() - meta.allocatedAt) / 1000);
        const remainingSec = Math.max(0, 120 - elapsedSec);
        setRevertSecondsLeft(remainingSec);
      } else {
        setRevertSecondsLeft(0);
      }
    }, 1000);

    return () => clearInterval(interval);
  }, [paycheckAllocated, revertSecondsLeft, paycheckTx]);

  const waterfallBreakdown = useMemo(() => {
    if (!paycheckTx) return null;
    const pAmt = baseAmt(paycheckTx);
    return calculatePaycheckWaterfall(
      pAmt,
      emergencyFloor,
      currentEmergencyFunded,
      finance.goals,
      effectiveFixedMonthly,
      essentialVariable,
      finance.convertToBase,
      finance.transactions,
      targetMonthDate
    );
  }, [paycheckTx, emergencyFloor, currentEmergencyFunded, finance.goals, effectiveFixedMonthly, essentialVariable, finance.convertToBase, finance.transactions, targetMonthDate]);

  const handleExecutePaycheckAllocation = async () => {
    if (!paycheckTx || !waterfallBreakdown || paycheckAllocated) return;
    try {
      // 1. Top up emergency fund if needed
      if (waterfallBreakdown.emergencyTopUp > 0) {
        const emergencyGoal = finance.goals.find(g => (g as any).is_emergency === true || g.name.toLowerCase().includes('emergency'));
        if (emergencyGoal) {
          const oneInBase = finance.convertToBase(1, emergencyGoal.currency);
          const nativeTopUp = oneInBase === 0 ? waterfallBreakdown.emergencyTopUp : waterfallBreakdown.emergencyTopUp / oneInBase;
          await finance.updateGoal(emergencyGoal.id, {
            assigned_amount: (emergencyGoal.assigned_amount || 0) + nativeTopUp,
          } as any);
        } else {
          await finance.addGoal({
            name: 'Emergency Reserve',
            target_amount: emergencyFloor,
            currency: baseCurrency,
            priority: 1,
            safety_mode: 'balanced',
            assigned_amount: waterfallBreakdown.emergencyTopUp,
            color: '#ef6b6b',
          } as any);
        }
      }

      // 2. Fund goal pools with monthly targets
      for (const item of waterfallBreakdown.goalAllocations) {
        if (item.allocatedAmount <= 0) continue;
        const g = finance.goals.find(x => x.id === item.goalId);
        if (g) {
          const oneInBase = finance.convertToBase(1, g.currency);
          const nativeAdd = oneInBase === 0 ? item.allocatedAmount : item.allocatedAmount / oneInBase;
          await finance.updateGoal(g.id, {
            assigned_amount: (g.assigned_amount || 0) + nativeAdd,
          } as any);
        }
      }

      // 3. Save allocation metadata (for revert & permanent Living Pot display) & mark processed
      savePaycheckAllocationMeta(paycheckTx.id, waterfallBreakdown);
      markPaycheckProcessed(paycheckTx.id);
      await finance.updateTransaction(paycheckTx.id, {
        raw: {
          ...((paycheckTx.raw as any) || {}),
          paycheck_allocated: true,
          allocated_at: Date.now(),
          paycheck_allocation_breakdown: waterfallBreakdown,
        }
      });
      setPaycheckAllocated(true);
      setRevertSecondsLeft(120);

      toast.success(`Allocated ${fmt(paycheckTx.amount)} paycheck for ${detectedPaycheck?.targetMonthName || 'pools'}! 🚀 (Revert available for 2 mins)`);
    } catch (err) {
      console.error('Failed to allocate paycheck:', err);
      toast.error('Failed to allocate paycheck to pools');
    }
  };

  // Auto-allocate newly landed Gamma paycheck into active savings pots immediately upon landing
  // (with 2-minute revert window still available on the Paycheck banner)
  const autoAllocatedPaycheckRef = useRef<string | null>(null);
  useEffect(() => {
    if (!allDataReady || !paycheckTx || !waterfallBreakdown || paycheckAllocated) return;
    if (isPaycheckProcessed(paycheckTx)) return;
    if (autoAllocatedPaycheckRef.current === paycheckTx.id) return;
    autoAllocatedPaycheckRef.current = paycheckTx.id;
    handleExecutePaycheckAllocation();
  }, [allDataReady, paycheckTx, waterfallBreakdown, paycheckAllocated]);

  // Automatic Month-End Living Pot Retirement Sweep:
  // When a calendar month finishes (e.g. November ends and it is now December 1st+),
  // any unspent balance from the final partial week of the previous month is automatically
  // swept into Savings Stash once, and the previous month's Living Pot disappears!
  const retiredMonthSweepRef = useRef<string | null>(null);
  useEffect(() => {
    if (!allDataReady || finance.loading || !finance.hasLoadedOnce) return;
    const now = new Date();
    const prevMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const prevMonthKey = format(prevMonthDate, 'yyyy-MM');
    const sweepStorageKey = `gvb_living_pot_retired_${prevMonthKey}`;

    if (localStorage.getItem(sweepStorageKey) === 'true' || retiredMonthSweepRef.current === prevMonthKey) {
      return;
    }
    const stashGoal = finance.goals.find(isSystemStashGoal);
    if (!stashGoal) return;
    if (String(stashGoal.description || '').includes(`"retired_living_month":"${prevMonthKey}"`)) {
      localStorage.setItem(sweepStorageKey, 'true');
      return;
    }

    retiredMonthSweepRef.current = prevMonthKey;
    localStorage.setItem(sweepStorageKey, 'true');
  }, [allDataReady, finance.loading, finance.hasLoadedOnce, finance.goals]);

  const handleRevertPaycheckAllocation = async () => {
    if (!paycheckTx || isReverting) return;
    const meta = getPaycheckAllocationMeta(paycheckTx.id) || (
      (paycheckTx.raw as any)?.paycheck_allocation_breakdown
        ? { allocatedAt: Number((paycheckTx.raw as any)?.allocated_at) || Date.now(), breakdown: (paycheckTx.raw as any).paycheck_allocation_breakdown }
        : null
    );
    if (!meta) {
      toast.error('Allocation record expired or not found');
      return;
    }

    try {
      setIsReverting(true);
      const { breakdown } = meta;

      // 1. Revert emergency fund top-up
      if (breakdown.emergencyTopUp > 0) {
        const emergencyGoal = finance.goals.find(g => (g as any).is_emergency === true || g.name.toLowerCase().includes('emergency'));
        if (emergencyGoal) {
          const oneInBase = finance.convertToBase(1, emergencyGoal.currency);
          const nativeTopUp = oneInBase === 0 ? breakdown.emergencyTopUp : breakdown.emergencyTopUp / oneInBase;
          const current = emergencyGoal.assigned_amount || 0;
          await finance.updateGoal(emergencyGoal.id, {
            assigned_amount: Math.max(0, current - nativeTopUp),
          } as any);
        }
      }

      // 2. Revert goal allocations
      for (const item of breakdown.goalAllocations) {
        if (item.allocatedAmount <= 0) continue;
        const g = finance.goals.find(x => x.id === item.goalId);
        if (g) {
          const oneInBase = finance.convertToBase(1, g.currency);
          const nativeDeduct = oneInBase === 0 ? item.allocatedAmount : item.allocatedAmount / oneInBase;
          const current = g.assigned_amount || 0;
          await finance.updateGoal(g.id, {
            assigned_amount: Math.max(0, current - nativeDeduct),
          } as any);
        }
      }

      // 3. Unmark paycheck processed both locally and in Supabase
      unmarkPaycheckProcessed(paycheckTx.id);
      await finance.updateTransaction(paycheckTx.id, {
        raw: {
          ...((paycheckTx.raw as any) || {}),
          paycheck_allocated: false,
          allocated_at: null,
          paycheck_allocation_breakdown: null,
        }
      });
      setPaycheckAllocated(false);
      setRevertSecondsLeft(0);

      toast.success('Paycheck allocation reverted successfully!');
    } catch (err) {
      console.error('Failed to revert paycheck allocation:', err);
      toast.error('Failed to revert paycheck allocation');
    } finally {
      setIsReverting(false);
    }
  };

  const openRemovePoolDialog = (id: string, mode: 'archive' | 'delete' = 'archive') => {
    const target = finance.goals.find(g => g.id === id);
    if (!target) return;
    if (isProtectedSystemGoal(target)) {
      toast.error('Savings and Savings Stash are permanent core pots and cannot be archived or deleted');
      return;
    }
    const stashExists = finance.goals.some(isSystemStashGoal);
    setRemoveSweepRemaining(stashExists ? 'stash' : 'unallocated');
    setRemoveModalActionMode(mode);
    setRemoveModalGoal(target);
  };

  const handleConfirmArchivePool = async () => {
    if (!removeModalGoal || removePoolBusy) return;
    setRemovePoolBusy(true);
    try {
      const goal = removeModalGoal;
      const linkedTrip = trips.find(t => t.goal_id === goal.id) || null;
      const tripInfo = goalTripSpent.get(goal.id);

      // 1. If linked to a trip with unsettled expenses, lock them permanently to this pot before archiving
      if (linkedTrip && tripInfo && tripInfo.unsettledSpentBase > 0.01) {
        const stats = computeTripPoolStats(linkedTrip, goal, finance.transactions, trips, finance.convertToBase);
        if (stats.unsettledTransactions.length > 0) {
          const ids = stats.unsettledTransactions.map(t => t.id);
          const { error: txErr } = await supabase
            .from('finance_transactions')
            .update({
              trip_id: linkedTrip.id,
              goal_id: goal.id,
              is_travel_spend: true,
            } as any)
            .in('id', ids);
          if (txErr) {
            console.error('Failed to link unsettled trip transactions before archiving:', txErr);
          }
        }
      }

      // 2. If there is remaining unspent balance, optionally sweep it into Savings Stash
      const effectiveRemainingBase = tripInfo
        ? Math.max(0, tripInfo.remainingBase)
        : Math.max(0, finance.convertToBase(goal.assigned_amount || 0, goal.currency));

      let sweptMsg = '';
      if (effectiveRemainingBase > 0.01 && removeSweepRemaining === 'stash') {
        const stashGoal = finance.goals.find(isSystemStashGoal);
        if (stashGoal && stashGoal.id !== goal.id) {
          const oneStashInBase = finance.convertToBase(1, stashGoal.currency) || 1;
          const addNative = Math.round((effectiveRemainingBase / oneStashInBase) * 100) / 100;
          await finance.updateGoal(stashGoal.id, {
            assigned_amount: Math.round(((stashGoal.assigned_amount || 0) + addNative) * 100) / 100,
          } as any);
          sweptMsg = ` (${fmt(effectiveRemainingBase)} swept → ${stashGoal.name})`;
        }
      } else if (effectiveRemainingBase > 0.01) {
        sweptMsg = ` (${fmt(effectiveRemainingBase)} released back to unallocated cash)`;
      }

      // 3. Archive the pool (preserves goal_id, all linked expenses, and trip link)
      await finance.archiveGoal(goal.id, true, { zeroAssigned: true });
      toast.success(`Archived "${goal.name}" — history & linked expenses preserved!${sweptMsg}`);
      setRemoveModalGoal(null);
      setArchivedSectionOpen(true);
    } catch (err) {
      console.error('Failed to archive pool:', err);
      toast.error('Failed to archive pool');
    } finally {
      setRemovePoolBusy(false);
    }
  };

  const handleConfirmPermanentDeletePool = async () => {
    if (!removeModalGoal || removePoolBusy) return;
    setRemovePoolBusy(true);
    try {
      const name = removeModalGoal.name;
      await finance.deleteGoal(removeModalGoal.id);
      toast.success(`Permanently deleted "${name}"`);
      setRemoveModalGoal(null);
    } catch (err) {
      console.error('Failed to delete pool:', err);
      toast.error('Failed to delete pool');
    } finally {
      setRemovePoolBusy(false);
    }
  };

  const handleRestoreArchivedPool = async (goal: typeof finance.goals[0]) => {
    try {
      await finance.archiveGoal(goal.id, false);
      toast.success(`Restored "${goal.name}" back to active pools`);
    } catch (err) {
      console.error('Failed to restore pool:', err);
      toast.error('Failed to restore pool');
    }
  };

  const handleEditGoal = async () => {
    if (!editGoalId || !editName.trim() || !editTarget) return;
    const existingGoal = finance.goals.find(g => g.id === editGoalId);
    const isProtected = isProtectedSystemGoal(existingGoal);
    const isStash = isSystemStashGoal(existingGoal);
    const isSavings = isSystemSavingsGoal(existingGoal);

    // Fixed system pots maintain their identity and name
    const finalName = isProtected
      ? (isStash ? 'Savings Stash' : isSavings ? 'Savings' : (existingGoal?.name || editName.trim()))
      : editName.trim();
    const finalIsStash = isProtected ? isStash : (existingGoal as any)?.is_stash === true;

    const nextDescription = mergeUserDescription(
      existingGoal?.description,
      editDescription,
      isStash ? 'Cash surplus' : '',
    );
    const parsedAssigned = editAssigned.trim() !== '' ? Math.max(0, parseFloat(editAssigned) || 0) : (existingGoal?.assigned_amount || 0);
    if (parsedAssigned === 0) {
      localStorage.setItem(`gvb_pool_manual_zero_${editGoalId}`, 'true');
    } else {
      localStorage.removeItem(`gvb_pool_manual_zero_${editGoalId}`);
    }

    await finance.updateGoal(editGoalId, {
      name: finalName,
      description: nextDescription,
      target_amount: parseFloat(editTarget),
      assigned_amount: parsedAssigned,
      currency: editCurrency,
      color: editColor,
      is_stash: finalIsStash,
      percent_allocation: isSavings ? (parseFloat(editPercentAllocation) || 10) : (parseFloat(editPercentAllocation) || 0),
      start_date: editStartDate && editStartDate.trim() ? editStartDate.trim().split('T')[0] : null,
      deadline: editDeadline && editDeadline.trim() ? editDeadline.trim().split('T')[0] : null,
      refill_when_spent: editRefillWhenSpent,
    } as any);
    toast.success('Pool updated');
    setEditOpen(false);
    setEditGoalId(null);
  };

  const openEditDialog = (goal: typeof finance.goals[0]) => {
    setEditGoalId(goal.id);
    setEditName(goal.name);
    const isStashGoal = (goal as any).is_stash === true || /stash/i.test(goal.name);
    setEditDescription(getVisibleGoalDescription(goal, isStashGoal ? 'Cash surplus' : ''));
    const rawAssigned = goal.assigned_amount || 0;
    setEditTarget(String(goal.target_amount));
    setEditAssigned(String(Math.round(rawAssigned * 100) / 100));
    setEditCurrency(goal.currency);
    setEditColor(goal.color || POOL_COLORS[0]);
    setEditIsStash((goal as any).is_stash === true);
    setEditPercentAllocation(String(goal.percent_allocation || 0));
    setEditRefillWhenSpent(Boolean(goal.refill_when_spent));
    const rawStart = (goal as any).start_date;
    const rawDeadline = goal.deadline;
    setEditStartDate(rawStart ? String(rawStart).split('T')[0].split(' ')[0] : '');
    setEditDeadline(rawDeadline ? String(rawDeadline).split('T')[0].split(' ')[0] : '');
    setEditOpen(true);
  };

  const handleCreate = async () => {
    if (!newName.trim() || !newAmount) return;
    const totalAmt = parseFloat(newAmount);
    if (isNaN(totalAmt) || totalAmt <= 0) return;
    const isWeeklyFunded = newFundMode === 'weekly_budget';
    const weeksCount = Math.max(1, Math.min(12, parseInt(newFundWeeks, 10) || 3));

    const created = await finance.addGoal({
      name: newName.trim(),
      description: newDescription.trim() || (isWeeklyFunded ? `Funded mid-month over ${weeksCount} week${weeksCount > 1 ? 's' : ''}` : null),
      target_amount: totalAmt,
      assigned_amount: isWeeklyFunded ? totalAmt : 0,
      currency: newCurrency,
      priority: finance.goals.length + 1,
      safety_mode: 'balanced',
      color: newColor,
      percent_allocation: isWeeklyFunded ? 0 : (parseFloat(newPercentAllocation) || 0),
      start_date: isWeeklyFunded ? null : (newStartDate || null),
      deadline: isWeeklyFunded ? null : (newDeadline || null),
      refill_when_spent: newRefillWhenSpent,
    } as any);

    if (isWeeklyFunded && created && (created as any).id) {
      const targetGoalId = (created as any).id;
      const baseWeekStart = startOfWeek(new Date(), { weekStartsOn: 1 });
      const firstWeek = newFundStartWhen === 'next_week' ? addWeeks(baseWeekStart, 1) : baseWeekStart;
      const amtInBase = finance.convertToBase(totalAmt, newCurrency);
      const perWeekBase = Math.floor((amtInBase / weeksCount) * 100) / 100;
      const entries: { goalId: string; amount: number; weekStart: string; note?: string }[] = [];

      let allocatedSoFar = 0;
      for (let i = 0; i < weeksCount; i++) {
        const wkDate = addWeeks(firstWeek, i);
        const wkKey = format(wkDate, 'yyyy-MM-dd');
        const amt = i === weeksCount - 1
          ? Math.round((amtInBase - allocatedSoFar) * 100) / 100
          : perWeekBase;
        allocatedSoFar += amt;
        entries.push({
          goalId: targetGoalId,
          amount: -amt,
          weekStart: wkKey,
          note: `${newName.trim()} (Wk ${i + 1}/${weeksCount})`,
        });
      }
      await addBoostBatch(entries);
      toast.success(
        `Created "${newName.trim()}" and scheduled ${fmt(amtInBase / weeksCount)}/wk over ${weeksCount} week${weeksCount > 1 ? 's' : ''}! 🎉`,
        { duration: 7000 }
      );
    }

    setNewName('');
    setNewDescription('');
    setNewAmount('');
    setNewColor(POOL_COLORS[0]);
    setNewPercentAllocation('0');
    setNewStartDate('');
    setNewDeadline('');
    setNewFundMode('payday');
    setNewFundWeeks('3');
    setNewRefillWhenSpent(false);
    setCreateOpen(false);
  };

  const handleMoveFunds = async (bypassCapCheck = false) => {
    const rawVal = parseFloat(moveAmount);
    if (!moveFrom || !moveTo || moveFrom === moveTo || isNaN(rawVal) || rawVal <= 0) {
      toast.error('Please select two different pools and enter an amount');
      return;
    }

    // Check source has enough (with 1p floating-point rounding tolerance)
    const source = poolOptions.find(p => p.id === moveFrom);
    if (!source || rawVal > source.available + 0.01) {
      toast.error(`Not enough in "${source?.label}" — only ${fmt(source?.available ?? 0)} available`);
      return;
    }
    const isFullDrain = rawVal >= source.available - 0.01;
    const val = isFullDrain ? source.available : rawVal;

    // Helper: convert base-currency amount back to a goal's native currency
    const toGoalCurrency = (baseAmt: number, currency: string) => {
      const oneInBase = finance.convertToBase(1, currency);
      return oneInBase === 0 ? baseAmt : baseAmt / oneInBase;
    };

    const dest = poolOptions.find(p => p.id === moveTo);
    const destGoal = !isVirtualPool(moveTo) ? finance.goals.find(g => g.id === moveTo) : null;

    if (!bypassCapCheck) {
      if (destGoal) {
        const deltaNative = toGoalCurrency(val, destGoal.currency);
        const currentAssignedNative = destGoal.assigned_amount || 0;
        const newAssignedNative = currentAssignedNative + deltaNative;
        const targetNative = destGoal.target_amount || 0;

        if (newAssignedNative > targetNative + 0.001) {
          const calculatedNewTarget = Math.round(newAssignedNative * 100) / 100;
          setCapOverflowData({
            goalId: destGoal.id,
            goalName: destGoal.name,
            currency: destGoal.currency,
            currentAssignedNative,
            currentTargetNative: targetNative,
            deltaNative,
            newTargetNative: calculatedNewTarget,
            moveValBase: val,
            sourceLabel: source?.label || '',
          });
          setCustomNewTarget(String(calculatedNewTarget));
          setCapOverflowOpen(true);
          return;
        }
      } else if (moveTo === EMERGENCY_VIRTUAL || (emergencyGoal && moveTo === emergencyGoal.id)) {
        const currentEmAssigned = emergencyGoal ? (emergencyGoal.assigned_amount || 0) : currentEmergencyFunded;
        if (currentEmAssigned + val > emergencyFloor + 0.001) {
          const calculatedNewTarget = Math.round((currentEmAssigned + val) * 100) / 100;
          setCapOverflowData({
            goalId: emergencyGoal ? emergencyGoal.id : null,
            isEmergencyVirtual: !emergencyGoal,
            goalName: 'Emergency Reserve',
            currency: baseCurrency,
            currentAssignedNative: currentEmAssigned,
            currentTargetNative: emergencyFloor,
            deltaNative: val,
            newTargetNative: calculatedNewTarget,
            moveValBase: val,
            sourceLabel: source?.label || '',
          });
          setCustomNewTarget(String(calculatedNewTarget));
          setCapOverflowOpen(true);
          return;
        }
      }
    }

    // Execute: decrease source, increase destination
    const updates: Promise<any>[] = [];
    const destGoalObj = !isVirtualPool(moveTo) ? finance.goals.find(g => g.id === moveTo) : null;
    const isDestCoreSavings = isSystemSavingsGoal(destGoalObj);

    if (!isVirtualPool(moveFrom)) {
      const goal = finance.goals.find(g => g.id === moveFrom);
      if (goal) {
        const isSourceCoreSavings = isSystemSavingsGoal(goal);
        const effectiveDeductBase = isSourceCoreSavings
          ? Math.max(0, val - extraSavingsCash)
          : val;
        if (effectiveDeductBase > 0 || isFullDrain) {
          const deltaNative = toGoalCurrency(effectiveDeductBase, goal.currency);
          const nextAssigned = isFullDrain && !isSourceCoreSavings
            ? 0
            : Math.max(0, (goal.assigned_amount || 0) - deltaNative);
          if (nextAssigned <= 0.005) {
            localStorage.setItem(`gvb_pool_manual_zero_${goal.id}`, 'true');
          }
          updates.push(
            finance.updateGoal(goal.id, { assigned_amount: nextAssigned <= 0.005 ? 0 : nextAssigned } as any)
          );
        }
      }
    }
    // Virtual sources (Fun Money / Living Pool) have no DB update — they're derived.

    if (moveTo === EMERGENCY_VIRTUAL) {
      updates.push(
        finance.addGoal({
          name: 'Emergency Reserve',
          target_amount: emergencyFloor,
          currency: baseCurrency,
          priority: 1,
          safety_mode: 'balanced',
          assigned_amount: val,
          color: '#ef6b6b',
        } as any)
      );
    } else if (!isVirtualPool(moveTo) && !isDestCoreSavings) {
      const goal = finance.goals.find(g => g.id === moveTo);
      if (goal) {
        localStorage.removeItem(`gvb_pool_manual_zero_${goal.id}`);
        const deltaNative = toGoalCurrency(val, goal.currency);
        updates.push(
          finance.updateGoal(goal.id, { assigned_amount: (goal.assigned_amount || 0) + deltaNative } as any)
        );
      }
    }
    // Virtual destinations (like Fun Money) are derived — only source needs write.

    await Promise.all(updates);
    toast.success(`Moved ${fmt(val)} from ${source?.label} → ${dest?.label}`);
    setMoveOpen(false);
    setMoveFrom('');
    setMoveTo('');
    setMoveAmount('');
  };

  const handleConfirmCapOverflow = async () => {
    if (!capOverflowData) return;
    const targetVal = parseFloat(customNewTarget) || capOverflowData.newTargetNative;
    if (targetVal < capOverflowData.newTargetNative) {
      toast.error(`Goal amount must be at least ${formatCurrency(capOverflowData.newTargetNative, capOverflowData.currency)} to accommodate this transfer.`);
      return;
    }

    const { goalId, isEmergencyVirtual, goalName, currency } = capOverflowData;

    try {
      if (goalId) {
        await finance.updateGoal(goalId, {
          target_amount: targetVal,
        } as any);
      } else if (isEmergencyVirtual) {
        await finance.addGoal({
          name: 'Emergency Reserve',
          target_amount: targetVal,
          currency: baseCurrency,
          priority: 1,
          safety_mode: 'balanced',
          assigned_amount: 0,
          color: '#ef6b6b',
        } as any);
      }

      setCapOverflowOpen(false);
      await handleMoveFunds(true);
      toast.success(`Goal for ${goalName} updated to ${formatCurrency(targetVal, currency)}!`);
    } catch (err) {
      console.error(err);
      toast.error('Failed to update goal amount');
    }
  };

  if (isPageLoading) {
    return (
      <div className="space-y-6 w-full font-body">
        <h1 className="text-2xl sm:text-4xl font-display font-bold text-slate-900 tracking-tight">Money Pools</h1>
        <div className="text-muted-foreground animate-pulse">Loading...</div>
      </div>
    );
  }

  return (
    <ErrorBoundary>
      <div className="space-y-6 w-full font-body">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h1 className="text-2xl sm:text-4xl font-display font-bold text-slate-900 tracking-tight">Money Pools</h1>
          <p className="text-muted-foreground text-xs sm:text-sm">Every dollar has a job — allocate your cash into pools</p>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="gap-1.5 h-8 sm:h-9 text-xs"
          onClick={() => setMoveOpen(true)}
        >
          <ArrowRightLeft className="w-3.5 h-3.5" /> Move Funds
        </Button>
      </div>

      <Tabs defaultValue={initialTab} className="space-y-5">
        <div className="overflow-x-auto touch-scroll max-w-full">
          <TabsList className="bg-white/90 backdrop-blur-md p-1 rounded-xl inline-flex min-w-max h-auto shadow-xs border border-slate-200/80 gap-1">
            <TabsTrigger
              value="pools"
              className="px-3 py-1.5 rounded-lg font-display font-semibold text-xs text-slate-600 hover:text-slate-900 hover:bg-slate-100/70 data-[state=active]:bg-[#FF2EB8] data-[state=active]:text-white data-[state=active]:shadow-xs transition-all whitespace-nowrap"
            >
              Money Pools
            </TabsTrigger>
            <TabsTrigger
              value="balance-sheet"
              className="px-3 py-1.5 rounded-lg font-display font-semibold text-xs text-slate-600 hover:text-slate-900 hover:bg-slate-100/70 data-[state=active]:bg-[#FF2EB8] data-[state=active]:text-white data-[state=active]:shadow-xs transition-all whitespace-nowrap"
            >
              Balance Sheet & Net Worth
            </TabsTrigger>
            <TabsTrigger
              value="can-i-buy"
              className="px-3 py-1.5 rounded-lg font-display font-semibold text-xs text-slate-600 hover:text-slate-900 hover:bg-slate-100/70 data-[state=active]:bg-[#FF2EB8] data-[state=active]:text-white data-[state=active]:shadow-xs transition-all whitespace-nowrap"
            >
              Can I Buy This?
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="pools" className="space-y-6">
          {/* Paycheck Landed Auto-Allocation Banner */}
          {paycheckTx && waterfallBreakdown && detectedPaycheck && (!paycheckAllocated || revertSecondsLeft > 0) && (
            <Card className="bg-gradient-to-r from-emerald-50 via-white to-sky-50 border-2 border-emerald-300 shadow-[6px_6px_0px_0px_rgba(16,185,129,0.12)] font-body transition-all duration-300">
              <CardContent className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2">
                    <Badge className="bg-emerald-600 text-white font-display font-bold text-xs px-2.5 py-0.5 rounded-full">
                      🎉 {detectedPaycheck.isNextMonthPaycheck ? `${detectedPaycheck.targetMonthName} Paycheck Landed` : 'Paycheck Landed'}
                    </Badge>
                    <span className="text-xs text-slate-500 font-semibold">
                      {format(new Date(paycheckTx.posted_at), 'd MMM yyyy')} · {paycheckTx.merchant || paycheckTx.description || 'Income Deposit'}
                    </span>
                  </div>
                  <h2 className="text-2xl font-display font-black text-slate-900 tracking-tight">
                    +{fmt(paycheckTx.amount)} for {detectedPaycheck.targetMonthName}
                  </h2>
                  <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-slate-700">
                    <span className="bg-amber-100 text-amber-900 font-semibold px-2 py-0.5 rounded-md border border-amber-200">
                      1. Living Reserve: {fmt(waterfallBreakdown.totalLivingCostReserve)}
                    </span>
                    <span className="bg-rose-100 text-rose-900 font-semibold px-2 py-0.5 rounded-md border border-rose-200">
                      2. Emergency Top-up: {fmt(waterfallBreakdown.emergencyTopUp)}
                    </span>
                    <span className="bg-purple-100 text-purple-900 font-semibold px-2 py-0.5 rounded-md border border-purple-200">
                      3. Goal Pools: {fmt(waterfallBreakdown.totalGoalAllocations)}
                    </span>
                    <span className="bg-emerald-100 text-emerald-900 font-bold px-2 py-0.5 rounded-md border border-emerald-200">
                      4. Fun Money: {fmt(waterfallBreakdown.funMoneyLeftover)}
                    </span>
                  </div>
                </div>

                <div className="shrink-0 flex items-center gap-2">
                  {paycheckAllocated ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline" className="bg-emerald-100/70 text-emerald-800 border-emerald-300 font-display font-bold text-xs px-3 py-2 rounded-xl flex items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5 text-emerald-600" />
                        Allocated to Pools
                      </Badge>
                      {revertSecondsLeft > 0 && (
                        <Button
                          onClick={handleRevertPaycheckAllocation}
                          disabled={isReverting}
                          variant="outline"
                          className="bg-amber-50 hover:bg-amber-100 text-amber-900 border-2 border-amber-300 font-display font-bold text-xs px-3.5 py-2 rounded-xl flex items-center gap-1.5 transition-all hover:scale-105"
                          title="Click to revert pool allocations back to pre-allocation amounts"
                        >
                          <RotateCcw className={`w-3.5 h-3.5 text-amber-600 ${isReverting ? 'animate-spin' : ''}`} />
                          {isReverting ? 'Reverting...' : `Revert (${Math.floor(revertSecondsLeft / 60)}:${(revertSecondsLeft % 60).toString().padStart(2, '0')})`}
                        </Button>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="outline"
                        onClick={async () => {
                          markPaycheckProcessed(paycheckTx.id);
                          setPaycheckAllocated(true);
                          await finance.updateTransaction(paycheckTx.id, {
                            raw: {
                              ...((paycheckTx.raw as any) || {}),
                              paycheck_allocated: true,
                              allocated_at: Date.now(),
                            }
                          });
                          toast.success('Marked paycheck as already sorted! ✓');
                        }}
                        className="border-slate-300 text-slate-700 hover:bg-slate-100 text-xs font-semibold px-3 py-2 rounded-xl"
                      >
                        Already Sorted ✓
                      </Button>
                      <Button
                        onClick={handleExecutePaycheckAllocation}
                        className="bg-emerald-600 hover:bg-emerald-700 text-white font-display font-extrabold text-sm px-5 py-2.5 rounded-xl shadow-lg shadow-emerald-600/25 flex items-center gap-2 cursor-pointer transition-all hover:scale-105"
                      >
                        <Sparkles className="w-4 h-4" />
                        Auto-Allocate to Pools
                      </Button>
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          )}

          {/* Total Cash Hero */}

      <div className="bg-white rounded-3xl border-2 border-[#FF7AD1]/30 p-6 shadow-[6px_6px_0px_0px_rgba(255,46,184,0.1)]">
        <p className="text-[#FF2EB8] text-xs font-display font-bold uppercase tracking-[0.18em] mb-1">Total Across All Accounts</p>
        <p className="text-4xl sm:text-5xl font-display font-black text-slate-900 leading-tight">{fmt(totalCash)}</p>

        {/* Stacked bar */}
        <div className="mt-5 flex rounded-full overflow-hidden h-4 bg-muted/65 shadow-inner">
          {segments.map((seg, i) => {
            const pct = (seg.amount / totalForBar) * 100;
            if (pct < 0.5) return null;
            return (
              <div
                key={i}
                className="h-full transition-all relative group"
                style={{ width: `${pct}%`, backgroundColor: seg.color }}
                title={`${seg.label}: ${fmt(seg.amount)}`}
              />
            );
          })}
        </div>
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-xs font-semibold text-slate-600">
          {segments.filter(s => s.amount > 0).map((seg, i) => (
            <span key={i} className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: seg.color }} />
              {seg.label}: <span className="text-slate-900 font-bold">{fmt(seg.amount)}</span>
              {seg.label === 'Emergency' && totalCash < emergencyFloor && (
                <span className="text-rose-600 font-bold text-[11px] ml-0.5">
                  ({fmt(emergencyFloor - Math.min(totalCash, emergencyFloor))} short)
                </span>
              )}
            </span>
          ))}
        </div>
      </div>

      {/* Pools Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {/* Emergency Fund */}
        {(() => {
          const currentFunded = currentEmergencyFunded;
          const costPerMonth = (actualMonthlySurvival > 0 ? actualMonthlySurvival : 1000) * 1.2;
          const monthsCovered = costPerMonth > 0 ? (currentFunded / costPerMonth) : 0;

          // Achieved level based on actual funded cash
          const levelAchieved = Math.min(targetMonthsVal, Math.floor(monthsCovered));
          // User's active baseline level setting
          const activeLevelSetting = Math.min(targetMonthsVal, Math.max(1, bufferMonths));
          const currentLevelDisplay = Math.max(levelAchieved, activeLevelSetting);

          // Next level milestone to work towards
          const nextLevel = Math.min(targetMonthsVal, currentLevelDisplay + 1);
          const nextLevelFloor = nextLevel * costPerMonth;
          const currentLevelFloor = currentLevelDisplay * costPerMonth;

          // Continuous progress towards next level
          const pctTowardsNext = nextLevelFloor > 0
            ? Math.min(100, Math.max(0, (currentFunded / nextLevelFloor) * 100))
            : 100;
          const shortfallToNextLevel = Math.max(0, nextLevelFloor - currentFunded);

          // Headroom ready to level up
          const canLevelUpNow = (ladderState.canAffordNextMonthNow || currentFunded >= nextLevelFloor) && ladderState.nextMonth && nextLevel <= targetMonthsVal;

          // Visual theme based on months covered
          let cardStyle = 'bg-emerald-50/80 border-emerald-300 shadow-[4px_4px_0px_0px_rgba(16,185,129,0.15)]';
          let iconStyle = 'bg-emerald-100 text-emerald-600';
          let barStyle = 'bg-emerald-500';
          let badgeStyle = 'bg-emerald-100 text-emerald-700 border-emerald-200';

          if (monthsCovered < 1) {
            cardStyle = 'bg-rose-50/80 border-rose-300 shadow-[4px_4px_0px_0px_rgba(244,63,94,0.15)]';
            iconStyle = 'bg-rose-100 text-rose-600';
            barStyle = 'bg-rose-500';
            badgeStyle = 'bg-rose-100 text-rose-700 border-rose-200';
          } else if (monthsCovered < 2) {
            cardStyle = 'bg-amber-50/80 border-amber-300 shadow-[4px_4px_0px_0px_rgba(245,158,11,0.15)]';
            iconStyle = 'bg-amber-100 text-amber-700';
            barStyle = 'bg-amber-500';
            badgeStyle = 'bg-amber-100 text-amber-800 border-amber-300';
          }

          return (
            <div className={`${cardStyle} rounded-2xl border-2 p-5 transition-all flex flex-col justify-between hover:scale-[1.01]`}>
              <div>
                {/* Header: Level Identity */}
                <div className="flex items-start justify-between gap-2 mb-2">
                  <div className="flex items-center gap-3">
                    <div className={`w-11 h-11 rounded-xl ${iconStyle} flex items-center justify-center flex-shrink-0 shadow-2xs`}>
                      <Shield className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <h3 className="text-base font-bold text-slate-900">Emergency Fund</h3>
                        <Badge className={`${badgeStyle} border font-bold text-[10px] px-2 py-0.5 rounded-full`}>
                          Level {currentLevelDisplay} of {targetMonthsVal}
                        </Badge>
                      </div>
                      <button
                        type="button"
                        onClick={() => setLadderDialogOpen(true)}
                        className="mt-1 inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 hover:text-emerald-950 bg-emerald-100/70 hover:bg-emerald-200/70 border border-emerald-300/80 px-2 py-0.5 rounded-md transition-all cursor-pointer"
                        title="Click to view 6-Level Roadmap"
                      >
                        <Milestone className="w-3 h-3 text-emerald-700" />
                        Level {currentLevelDisplay} ({currentLevelDisplay} Mo Cushion) · View Ladder
                      </button>
                    </div>
                  </div>

                  <Badge className={`${badgeStyle} border font-display font-bold text-xs px-2.5 py-1 rounded-full shrink-0`}>
                    {monthsCovered.toFixed(1)} mo covered
                  </Badge>
                </div>

                {/* Primary Metric: Exact Saved Amount */}
                <div className="mt-3.5">
                  <div className="flex items-baseline justify-between flex-wrap gap-1">
                    <span className="text-3xl font-display font-black text-slate-900 tracking-tight">
                      {fmt(currentFunded)}
                    </span>
                    <span className="text-xs font-display font-medium text-slate-500">
                      Level {currentLevelDisplay} Floor: <strong className="text-slate-800 font-bold">{fmt(currentLevelFloor)}</strong>
                    </span>
                  </div>

                  {/* Next Milestone Progress Bar */}
                  <div className="mt-3 space-y-1.5">
                    <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
                      <span className="flex items-center gap-1">
                        <Target className="w-3.5 h-3.5 text-slate-500" />
                        {currentLevelDisplay >= targetMonthsVal
                          ? `Max Level ${targetMonthsVal} Achieved!`
                          : `Progress to Level ${nextLevel} (${nextLevel} Mo · ${fmt(nextLevelFloor)})`
                        }
                      </span>
                      <span className="font-bold text-slate-900">{pctTowardsNext.toFixed(0)}%</span>
                    </div>

                    <div className="w-full bg-slate-200/70 rounded-full h-2.5 overflow-hidden">
                      <div
                        className={`h-full transition-all rounded-full ${barStyle}`}
                        style={{ width: `${pctTowardsNext}%` }}
                      />
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-slate-500 pt-0.5">
                      <span>
                        {currentLevelDisplay >= targetMonthsVal ? (
                          <span className="text-emerald-700 font-bold">Rock-solid 6-month safety cushion achieved</span>
                        ) : shortfallToNextLevel > 0.01 ? (
                          <span className="font-semibold text-slate-600">{fmt(shortfallToNextLevel)} needed to reach Level {nextLevel}</span>
                        ) : (
                          <span className="text-emerald-700 font-bold">🎉 Level {nextLevel} target funded!</span>
                        )}
                      </span>
                      <span className="text-slate-400 font-medium">
                        {fmt(costPerMonth)}/mo cushion
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Lower Section: Level Status & Actions */}
              <div>
                <div className="mt-3 pt-2.5 border-t border-slate-200/60 flex items-center justify-between text-xs">
                  <span className="text-slate-600 font-semibold flex items-center gap-1">
                    <Sparkles className="w-3.5 h-3.5 text-emerald-600" />
                    Monthly Allocation (10% of Gamma):
                  </span>
                  <span className="font-extrabold text-emerald-700">
                    +{fmt(primaryLivingSummary.emergencyDedicated)}/mo ({fmt((primaryLivingSummary.emergencyDedicated / Math.max(1, primaryLivingSummary.daysInMonth)) * 7)}/wk)
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 mt-2 pt-2 border-t border-slate-200/60 font-medium">
                  {monthsCovered.toFixed(1)}mo covered • ({fmt(actualMonthlySurvival)} survival + 20% safety margin)
                </p>

                {/* Level Up / Expansion Action Box */}
                {ladderState.nextMonth && (
                  <div className="mt-2.5 pt-2.5 border-t border-slate-200/60">
                    {canLevelUpNow ? (
                      <div className="p-3 rounded-xl bg-emerald-100/90 border border-emerald-300 text-xs flex items-center justify-between gap-2 shadow-2xs">
                        <div className="space-y-0.5">
                          <span className="font-extrabold text-emerald-950 flex items-center gap-1.5 text-[11px]">
                            <Sparkles className="w-3.5 h-3.5 text-emerald-700" />
                            Level {ladderState.nextMonth} Ready (+{fmt(ladderState.additionalCostForNextMonth)})
                          </span>
                          <p className="text-[10px] text-emerald-800 font-medium leading-tight">
                            You have headroom to lock in Level {ladderState.nextMonth} without starving active pots.
                          </p>
                        </div>
                        <Button
                          size="sm"
                          onClick={handleLevelUpEmergencyMonth}
                          className="h-7 px-3 text-[11px] font-bold bg-emerald-700 hover:bg-emerald-800 text-white shrink-0 shadow-2xs gap-1 cursor-pointer"
                        >
                          <ArrowUpRight className="w-3.5 h-3.5" /> Level Up to Level {ladderState.nextMonth}
                        </Button>
                      </div>
                    ) : (
                      <div
                        onClick={() => setLadderDialogOpen(true)}
                        className="p-2.5 rounded-xl bg-white/70 border border-slate-200/80 text-xs cursor-pointer hover:bg-white transition-all flex items-start justify-between gap-2 group shadow-2xs"
                      >
                        <div className="space-y-0.5">
                          <span className="font-bold text-slate-900 flex items-center gap-1.5 text-[11px]">
                            <Lock className="w-3.5 h-3.5 text-slate-500" />
                            Next Milestone: Level {ladderState.nextMonth} (+{fmt(ladderState.additionalCostForNextMonth)})
                          </span>
                          <p className="text-[10px] text-slate-600 leading-tight">
                            {ladderState.isBlockedByActivePots ? (
                              <>
                                Protecting <strong>{ladderState.activeCompetingPots.length} active pots</strong>
                                {ladderState.projectedUnlockPotName ? ` (${ladderState.projectedUnlockPotName})` : ''}.
                                Unlocks as priority goals complete {ladderState.projectedUnlockDate ? `(~${ladderState.projectedUnlockDate})` : ''}.
                              </>
                            ) : (
                              <>Save towards Level {ladderState.nextMonth} or view full roadmap.</>
                            )}
                          </p>
                        </div>
                        <ChevronRight className="w-4 h-4 text-slate-400 shrink-0 mt-0.5 group-hover:translate-x-0.5 transition-transform" />
                      </div>
                    )}
                  </div>
                )}

                {/* Primary Card Actions */}
                <div className="flex gap-2 pt-2 mt-2 w-full">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 text-xs font-semibold gap-1.5 flex-1 border-slate-200/80 bg-white/80 hover:bg-white transition-colors"
                    onClick={() => {
                      const emId = emergencyGoal ? emergencyGoal.id : EMERGENCY_VIRTUAL;
                      const defaultSource = poolOptions.find(p => Boolean(p.available) && p.id !== emId)?.id || '';
                      setMoveFrom(defaultSource);
                      setMoveTo(emId);
                      setMoveAmount('');
                      setMoveOpen(true);
                    }}
                  >
                    <Plus className="w-3.5 h-3.5" /> Add funds
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 text-xs font-semibold gap-1 text-slate-700 bg-white/80 hover:bg-white border-slate-200/80 transition-colors"
                    onClick={() => setLadderDialogOpen(true)}
                  >
                    <Milestone className="w-3.5 h-3.5 text-slate-500" /> Roadmap
                  </Button>
                  {currentFunded > 0 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-8 text-xs font-semibold gap-1 text-slate-600 hover:text-slate-900 transition-colors"
                      onClick={() => {
                        const emId = emergencyGoal ? emergencyGoal.id : EMERGENCY_VIRTUAL;
                        setMoveFrom(emId);
                        setMoveTo('');
                        setMoveAmount('');
                        setMoveOpen(true);
                      }}
                    >
                      <ArrowRightLeft className="w-3 h-3" /> Move out
                    </Button>
                  )}
                </div>
              </div>
            </div>
          );
        })()}

        {/* Monthly Living & Spending Pot(s) (System Auto-Calculated Pot — supports overlap when next month's paycheck lands on the last working day of the month) */}
        {activeLivingPotSummaries.map((potSummary) => {
          const pctRemaining = potSummary.livingTarget > 0
            ? Math.min(100, Math.max(0, (potSummary.remLivingReserve / potSummary.livingTarget) * 100))
            : 0;

          const isLow = pctRemaining <= 15 && potSummary.remLivingReserve > 0;
          const isExhausted = potSummary.remLivingReserve <= 0.01;
          const isPreFundedNextMonth = potSummary.isFutureCalMonth;

          let cardBorder = isPreFundedNextMonth
            ? 'border-emerald-400/90 bg-gradient-to-b from-emerald-50/70 via-white to-sky-50/40 shadow-[4px_4px_0px_0px_rgba(16,185,129,0.18)]'
            : 'border-purple-300/80 bg-gradient-to-b from-purple-50/60 via-white to-sky-50/40 shadow-[4px_4px_0px_0px_rgba(168,85,247,0.15)]';
          let iconBg = isPreFundedNextMonth
            ? 'bg-gradient-to-tr from-emerald-600 to-teal-500 text-white'
            : 'bg-gradient-to-tr from-purple-600 to-[#FF2EB8] text-white';
          let barBg = isPreFundedNextMonth ? 'bg-emerald-500' : 'bg-purple-600';
          let badgeClass = isPreFundedNextMonth
            ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
            : 'bg-purple-100 text-purple-900 border-purple-300';

          if (!isPreFundedNextMonth && isExhausted) {
            cardBorder = 'border-rose-300 bg-rose-50/60 shadow-[4px_4px_0px_0px_rgba(244,63,94,0.15)]';
            iconBg = 'bg-rose-500 text-white';
            barBg = 'bg-rose-500';
            badgeClass = 'bg-rose-100 text-rose-800 border-rose-300';
          } else if (!isPreFundedNextMonth && isLow) {
            cardBorder = 'border-amber-300 bg-amber-50/60 shadow-[4px_4px_0px_0px_rgba(245,158,11,0.15)]';
            iconBg = 'bg-amber-500 text-white';
            barBg = 'bg-amber-500';
            badgeClass = 'bg-amber-100 text-amber-800 border-amber-300';
          }

          return (
            <div
              key={`living-pot-${potSummary.monthKey}`}
              className={`rounded-2xl border-2 p-5 transition-all hover:scale-[1.01] flex flex-col justify-between ${cardBorder}`}
            >
              <div>
                {/* Header with System Auto-Calculated Pot Badging */}
                <div className="flex items-start justify-between gap-2 mb-3">
                  <div className="flex items-center gap-3">
                    <div className={`w-10 h-10 rounded-xl ${iconBg} flex items-center justify-center flex-shrink-0 shadow-xs`}>
                      <Sparkles className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <h3 className="text-sm font-bold text-slate-900">{potSummary.monthLabel} Living Budget</h3>
                        <Badge className="bg-purple-100 text-purple-900 border-purple-300 font-bold text-[9px] px-1.5 py-0">
                          {isPreFundedNextMonth ? '🎉 Payday Pre-Allocated' : '🤖 Auto-Calculated Pot'}
                        </Badge>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-0.5 leading-tight">
                        {isPreFundedNextMonth
                          ? `Funded from Gamma Paycheck · Ready for 1 ${potSummary.shortMonthName}`
                          : activeLivingPotSummaries.length > 1
                          ? 'Finishing up current month · Leftover sweeps to Stash on the 1st'
                          : 'Fixed + Essentials + Emergency (10% Gamma) + Pots + Fun Money'}
                      </p>
                    </div>
                  </div>
                  <Badge className={`${badgeClass} border font-display font-bold text-[10px] px-2 py-0.5 rounded-full shrink-0`}>
                    {isPreFundedNextMonth ? '100% Dedicated' : `${pctRemaining.toFixed(0)}% remaining`}
                  </Badge>
                </div>

                {/* Balance & Progress */}
                <div className="mt-2">
                  <div className="flex items-baseline justify-between flex-wrap gap-1 mb-1.5">
                    <div>
                      <span className="text-2xl font-display font-black text-slate-900 tracking-tight">
                        {fmt(potSummary.remLivingReserve)}
                      </span>
                      <span className="text-xs text-slate-500 ml-1 font-semibold">
                        {isPreFundedNextMonth
                          ? `dedicated of ${fmt(potSummary.livingTarget)} spendable`
                          : `left of ${fmt(potSummary.livingTarget)} spendable`}
                      </span>
                    </div>
                    <span className="text-xs font-bold tabular-nums text-purple-700">
                      {fmt(potSummary.totalSpent)} spent
                    </span>
                  </div>

                  <div className="w-full bg-slate-200/70 rounded-full h-2.5 overflow-hidden">
                    <div
                      className={`h-full transition-all rounded-full ${barBg}`}
                      style={{ width: `${pctRemaining}%` }}
                    />
                  </div>
                  <p className="text-[10px] text-slate-400 mt-1">
                    Of {fmt(potSummary.totalIncome)} total income ({fmt(potSummary.emergencyDedicated)} to Emergency Fund · {fmt(potSummary.potSavingsDedicated)} moved to savings pots{potSummary.sweptToStash > 0.01 ? ` · ${fmt(potSummary.sweptToStash)} swept to Stash` : ''})
                  </p>
                </div>

                {/* 5-Step Dynamic Waterfall Breakdown + Monthly Card Spend Cap */}
                <div className="text-xs space-y-2 border-t border-purple-100 pt-3 mt-3">
                  <div className="flex justify-between items-center gap-2">
                    <span className="text-slate-500 font-semibold">1. Fixed Bills Dedicated:</span>
                    <span className="font-bold text-slate-800 text-right">
                      {potSummary.remFixed <= 0.01 && potSummary.fixedPaid > 0 ? (
                        <span className="text-emerald-700">£0.00 left of {fmt(potSummary.fixedDedicated)} ({fmt(potSummary.fixedPaid)} paid ✓)</span>
                      ) : isPreFundedNextMonth || potSummary.fixedPaid <= 0.01 ? (
                        `${fmt(potSummary.fixedDedicated)} reserved (${fmt(potSummary.fixedPaid)} paid so far)`
                      ) : (
                        `${fmt(potSummary.remFixed)} left of ${fmt(potSummary.fixedDedicated)} (${fmt(potSummary.fixedPaid)} paid)`
                      )}
                    </span>
                  </div>
                  <div className="flex justify-between items-center gap-2">
                    <span className="text-slate-500 font-semibold">2. Variable Essentials Dedicated:</span>
                    <span className="font-bold text-slate-800 text-right">
                      {potSummary.remEssentials <= 0.01 && potSummary.essentialSpent > 0 ? (
                        <span className="text-amber-700">£0.00 left of {fmt(potSummary.essentialDedicated)} ({fmt(potSummary.essentialSpent)} spent)</span>
                      ) : isPreFundedNextMonth || potSummary.essentialSpent <= 0.01 ? (
                        `${fmt(potSummary.essentialDedicated)} reserved (${fmt(potSummary.essentialSpent)} spent so far)`
                      ) : (
                        `${fmt(potSummary.remEssentials)} left of ${fmt(potSummary.essentialDedicated)} (${fmt(potSummary.essentialSpent)} spent)`
                      )}
                    </span>
                  </div>
                  <div className="flex justify-between items-center gap-2 bg-emerald-50/70 -mx-1.5 px-1.5 py-1 rounded-lg border border-emerald-200/80">
                    <span className="text-emerald-900 font-bold">3. Emergency Fund (10% of Gamma):</span>
                    <span className="font-extrabold text-emerald-700 text-right">
                      +{fmt(potSummary.emergencyDedicated)} saved ✓ ({fmt((potSummary.emergencyDedicated / potSummary.daysInMonth) * 7)}/wk)
                    </span>
                  </div>
                  <div className="bg-purple-50/70 -mx-1.5 px-1.5 py-1.5 rounded-lg border border-purple-100 space-y-1">
                    <div className="flex justify-between items-center gap-2">
                      <span className="text-purple-900 font-bold flex items-center gap-1">
                        4. Savings Pots Transferred:
                      </span>
                      <span className="font-extrabold text-purple-700 text-right">
                        {fmt(potSummary.potSavingsDedicated)} moved to pots ✓ ({fmt((potSummary.potSavingsDedicated / potSummary.daysInMonth) * 7)}/wk)
                      </span>
                    </div>
                    {potSummary.persistedPotAllocations && potSummary.persistedPotAllocations.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
                        {potSummary.persistedPotAllocations.map((alloc) => (
                          <span
                            key={alloc.goalId}
                            className="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-white text-purple-900 border border-purple-200/80 shadow-2xs"
                          >
                            ✓ {alloc.goalName}: <strong>+{fmt(alloc.allocatedAmount)}</strong>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="flex justify-between items-center gap-2">
                    <span className="text-slate-500 font-semibold">5. Base Fun Money Dedicated:</span>
                    <span className="font-extrabold text-[#FF2EB8] text-right">
                      {potSummary.remFun <= 0.01 && potSummary.funSpent > 0 ? (
                        <span className="text-amber-700">£0.00 left of {fmt(potSummary.funDedicated)} ({fmt(potSummary.funSpent)} spent)</span>
                      ) : isPreFundedNextMonth || potSummary.funSpent <= 0.01 ? (
                        `${fmt(potSummary.funDedicated)} reserved (${fmt(potSummary.funSpent)} spent so far)`
                      ) : (
                        `${fmt(potSummary.remFun)} left of ${fmt(potSummary.funDedicated)} (${fmt(potSummary.funSpent)} spent)`
                      )}
                    </span>
                  </div>
                  <div className="flex justify-between items-center gap-2 pt-1.5 border-t border-slate-200/70 text-[11px]">
                    <span className="text-slate-700 font-bold">
                      {potSummary.shortMonthName} Card Spend Cap (2 + 5):
                    </span>
                    <span className="font-display font-black text-slate-900 tabular-nums text-right">
                      {fmt(potSummary.cardSpendCap)} ({fmt(potSummary.dailyCardCap)}/day × {potSummary.daysInMonth}d)
                    </span>
                  </div>
                </div>
              </div>

              {/* Footer info */}
              <div className="pt-3 mt-3 border-t border-purple-100 flex items-center justify-between text-[11px] text-slate-500">
                <span className="font-medium text-purple-700">
                  {activeLivingPotSummaries.length > 1 && !isPreFundedNextMonth
                    ? 'Retires to Stash on the 1st'
                    : 'Non-deletable system pot'}
                </span>
                <span className="font-bold text-emerald-700">✓ 100% of {fmt(potSummary.totalIncome)} Income Allocated</span>
              </div>
            </div>
          );
        })}

        {/* Goal Pool Cards */}
        {sortedNonEmergencyGoals.map(goal => {
          const isCoreSavings = isSystemSavingsGoal(goal);
          const oneInBase = finance.convertToBase(1, goal.currency) || 1;
          const extraSavingsNative = isCoreSavings ? (extraSavingsCash / oneInBase) : 0;
          const rawAssigned = isCoreSavings ? extraSavingsNative : (goal.assigned_amount || 0);
          const tripInfo = goalTripSpent.get(goal.id);
          const tripSpent = tripInfo?.spentBase || 0;
          const directSpentInfo = goalDirectSpent.get(goal.id);
          const directSpentNative = directSpentInfo?.spentNative || 0;
          const directSpentBase = directSpentInfo?.spentBase || 0;

          const assigned = rawAssigned;

          const remaining = tripInfo ? tripInfo.remainingNative : assigned;
          const displayAmount = remaining;
          const refillWhenSpent = Boolean(goal.refill_when_spent);
          const effectiveFundedNative = refillWhenSpent
            ? displayAmount
            : (tripInfo ? tripInfo.fundedNative : assigned + directSpentNative);
          const pct = goal.target_amount > 0 ? Math.min((displayAmount / goal.target_amount) * 100, 100) : 0;
          const isHit = goal.target_amount > 0 && effectiveFundedNative >= goal.target_amount;
          const iconColor = goal.color || '#4558ff';
          const goalColor = isHit ? '#10b981' : iconColor;
          const GoalIcon = getPoolIcon(goal.name);
          const cardFeasibility = goal.deadline ? evaluatePoolFeasibility({
            targetAmount: finance.convertToBase(goal.target_amount || 0, goal.currency),
            currentAssigned: finance.convertToBase(effectiveFundedNative, goal.currency),
            deadline: goal.deadline || null,
            startDate: goal.start_date || null,
            existingGoals: finance.goals,
            evaluatingGoalId: goal.id,
            transactions: finance.transactions,
            categories: finance.categories,
            fixedMonthlyExpenses: fixedMonthlyTotal,
            weeklyVariableBudget: essentialVariable / 4.33,
            expectedMonthlyIncome: expectedMonthlyIncomeVal,
            convertToBase: finance.convertToBase,
          }) : null;

          return (
            <div
              key={goal.id}
              className={`rounded-2xl border-2 p-5 transition-all hover:scale-[1.01] flex flex-col justify-between ${
                isHit
                  ? 'bg-emerald-50/80 border-emerald-300 dark:bg-emerald-950/30 dark:border-emerald-800'
                  : 'bg-white'
              }`}
              style={{
                borderColor: isHit ? '#10b981' : `${goalColor}45`,
                boxShadow: isHit ? '4px 4px 0px 0px rgba(16,185,129,0.2)' : `4px 4px 0px 0px ${goalColor}12`,
              }}
            >
              <div className="space-y-4 w-full">
                {/* Header: icon + name */}
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <Popover>
                      <PopoverTrigger asChild>
                        <button
                          className="w-10 h-10 rounded-xl flex-shrink-0 cursor-pointer hover:ring-2 hover:ring-offset-2 ring-offset-background transition-all flex items-center justify-center"
                          style={{ backgroundColor: iconColor }}
                          title="Change color"
                        >
                          <GoalIcon className="w-5 h-5 text-white" />
                        </button>
                      </PopoverTrigger>
                      <PopoverContent className="w-[280px] p-3" align="start">
                        <div className="space-y-2">
                          <div className="flex items-center justify-between pb-1.5 border-b border-slate-100">
                            <span className="text-xs font-semibold text-slate-700">Choose Color</span>
                            <label className="relative cursor-pointer inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200/80 px-2 py-0.5 rounded-md border border-slate-200 transition-colors">
                              <Palette className="w-3 h-3 text-slate-500" />
                              <span>Custom</span>
                              <input
                                type="color"
                                value={iconColor.startsWith('#') && iconColor.length === 7 ? iconColor : '#4558ff'}
                                onChange={e => finance.updateGoal(goal.id, { color: e.target.value } as any)}
                                className="sr-only"
                              />
                              <span
                                className="w-3 h-3 rounded-full border border-black/15 inline-block"
                                style={{ backgroundColor: iconColor }}
                              />
                            </label>
                          </div>
                          <div className="grid grid-cols-7 gap-1.5 max-h-[180px] overflow-y-auto p-1 bg-slate-50/60 rounded-lg border border-slate-100">
                            {POOL_COLORS.map(c => {
                              const isSelected = c.toLowerCase() === iconColor.toLowerCase();
                              return (
                                <button
                                  key={c}
                                  type="button"
                                  className="w-7 h-7 rounded-md transition-all hover:scale-110 shadow-2xs border border-black/10 flex items-center justify-center shrink-0"
                                  style={{
                                    backgroundColor: c,
                                    outline: isSelected ? '2px solid hsl(var(--foreground))' : 'none',
                                    outlineOffset: 2,
                                  }}
                                  onClick={() => finance.updateGoal(goal.id, { color: c } as any)}
                                  title={c}
                                />
                              );
                            })}
                          </div>
                        </div>
                      </PopoverContent>
                    </Popover>
                    <div className="min-w-0 flex flex-col">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <h3 className="text-sm font-bold text-slate-900 truncate">{goal.name}</h3>
                        {tripInfo && <Badge variant="outline" className="text-[9px] px-1.5 py-0 border-sky-200 text-sky-600 bg-sky-50">Trip</Badge>}
                        {isHit && <Badge variant="outline" className="text-[9px] px-1.5 py-0 border-emerald-300 text-emerald-800 bg-emerald-100 font-bold">✓ {directSpentNative > 0 ? 'Funded' : 'Goal Hit!'}</Badge>}
                        {isSystemStashGoal(goal) && <Badge variant="secondary" className="text-[9px] px-1.5 py-0 bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold">Fixed Stash</Badge>}
                        {isSystemSavingsGoal(goal) && <Badge variant="secondary" className="text-[9px] px-1.5 py-0 bg-indigo-50 text-indigo-700 border border-indigo-200 font-semibold">Dynamic (Live Bank Cash)</Badge>}
                        {cardFeasibility && cardFeasibility.isFeasible && cardFeasibility.requiredMonthlyPace > 0 && !isHit && (
                          <Badge
                            variant="outline"
                            className="text-[9px] px-1.5 py-0 border-emerald-300 text-emerald-800 bg-emerald-100 font-bold hover:bg-emerald-200 transition-colors cursor-pointer"
                            onClick={(e) => {
                              e.stopPropagation();
                              openFeasibilityDialog(goal, cardFeasibility);
                            }}
                            title="Feasible — click to view cashflow math"
                          >
                            Feasible
                          </Badge>
                        )}
                        {cardFeasibility && !cardFeasibility.isFeasible && cardFeasibility.requiredMonthlyPace > 0 && !isHit && (
                          <Badge
                            variant="outline"
                            className="text-[9px] px-1.5 py-0 border-rose-300 text-rose-800 bg-rose-100 font-bold hover:bg-rose-200 transition-colors cursor-pointer"
                            onClick={(e) => {
                              e.stopPropagation();
                              openFeasibilityDialog(goal, cardFeasibility);
                            }}
                            title="Click to view why this goal is unfeasible and see solutions"
                          >
                            Unfeasible
                          </Badge>
                        )}
                      </div>
                      {(() => {
                        const isStashGoal = isSystemStashGoal(goal);
                        const isSavingsGoal = isSystemSavingsGoal(goal);
                        const rawDesc = (goal.description || '').trim();
                        const visibleDescription = isSavingsGoal
                          ? 'Live bank cash after Living Budget, Emergency Fund & Goal Pots'
                          : rawDesc.startsWith('{')
                          ? (() => {
                              try {
                                const parsed = JSON.parse(rawDesc);
                                return parsed?.user_description || (isStashGoal ? 'Surplus buffer & overspend absorber' : '');
                              } catch {
                                return isStashGoal ? 'Surplus buffer & overspend absorber' : '';
                              }
                            })()
                          : (rawDesc || (isStashGoal ? 'Surplus buffer & overspend absorber' : ''));
                        return visibleDescription ? (
                          <p className="text-[11px] text-slate-500 font-normal mt-0.5 line-clamp-2 leading-tight">
                            {visibleDescription}
                          </p>
                        ) : null;
                      })()}
                    </div>
                  </div>
                  <div className="flex items-center gap-0.5 flex-shrink-0">
                    <Button
                      variant="ghost" size="icon" className="h-8 w-8 rounded-lg text-slate-400 hover:text-[#FF2EB8] hover:bg-pink-50 transition-colors"
                      onClick={() => setSelectedGoalForExpenses(goal)}
                      title="View logged expenses & activity for this pot"
                    >
                      <Receipt className="w-3.5 h-3.5" />
                    </Button>
                    <Button
                      variant="ghost" size="icon" className="h-8 w-8 rounded-lg text-slate-400 hover:text-slate-950 hover:bg-slate-50 transition-colors"
                      onClick={() => openEditDialog(goal)}
                      title="Edit pool"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </Button>
                    {!isProtectedSystemGoal(goal) ? (
                      <>
                        <Button
                          variant="ghost" size="icon" className="h-8 w-8 rounded-lg text-slate-400 hover:text-amber-700 hover:bg-amber-50 transition-colors"
                          onClick={() => openRemovePoolDialog(goal.id, 'archive')}
                          title="Archive pool (keeps spending & trip history)"
                        >
                          <Archive className="w-3.5 h-3.5" />
                        </Button>
                        <Button
                          variant="ghost" size="icon" className="h-8 w-8 rounded-lg text-slate-400 hover:text-destructive hover:bg-red-50 transition-colors"
                          onClick={() => openRemovePoolDialog(goal.id, 'delete')}
                          title="Archive or delete pool"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </>
                    ) : (
                      <div className="h-8 w-8 flex items-center justify-center text-slate-300" title="Fixed permanent system pool (cannot be deleted)">
                        <Lock className="w-3.5 h-3.5" />
                      </div>
                    )}
                  </div>
                </div>

                {/* Amount + progress */}
                <div className="w-full">
                  <div className="flex items-baseline justify-between mb-2">
                    <div>
                      <span className="text-2xl font-black tracking-tight" style={{ color: goalColor }}>
                        {formatCurrency(finance.convertToBase(displayAmount, goal.currency), baseCurrency)}
                      </span>
                      <span className="text-xs text-slate-400 ml-1 font-semibold">
                        / {formatCurrency(finance.convertToBase(goal.target_amount, goal.currency), baseCurrency)}
                      </span>
                    </div>
                    <span className="text-xs font-bold tabular-nums" style={{ color: goalColor }}>
                      {pct.toFixed(0)}%
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-100 overflow-hidden shadow-inner">
                    <div className="h-full rounded-full transition-all" style={{ width: `${pct}%`, backgroundColor: goalColor }} />
                  </div>
                  {tripInfo && tripSpent > 0 && (
                    <p className="text-[11px] text-slate-600 font-medium mt-2">
                      {formatCurrency(tripInfo.fundedBase, baseCurrency)} funded −{' '}
                      <span className="text-sky-700 font-semibold">{formatCurrency(tripInfo.spentBase, baseCurrency)} spent</span>{' '}
                      ({tripInfo.txCount} {tripInfo.txCount === 1 ? 'item' : 'items'}) ={' '}
                      <span className="font-bold text-slate-900">{formatCurrency(tripInfo.remainingBase, baseCurrency)} left</span>
                      {tripInfo.unsettledSpentBase > 0.01 && (
                        <span className="ml-1 text-amber-600 font-semibold">· live</span>
                      )}
                    </p>
                  )}
                  {!tripInfo && directSpentBase > 0 && (
                    <p className="text-[11px] text-slate-600 font-medium mt-2">
                      {formatCurrency(finance.convertToBase(assigned + directSpentNative, goal.currency), baseCurrency)} funded −{' '}
                      <span className="text-rose-600 font-semibold">{formatCurrency(directSpentBase, baseCurrency)} spent</span>{' '}
                      ({directSpentInfo?.count} {directSpentInfo?.count === 1 ? 'item' : 'items'}) ={' '}
                      <span className="font-bold text-slate-900">{formatCurrency(finance.convertToBase(displayAmount, goal.currency), baseCurrency)} left</span>
                    </p>
                  )}
                </div>

                {/* Start date, Due date & required allocation stats */}
                <div className="text-xs space-y-1.5 border-t border-slate-100 pt-3 mt-1">
                  {goal.start_date && (
                    <div className="flex justify-between">
                      <span className="text-slate-500 font-semibold">Savings Start:</span>
                      <span className="font-bold text-indigo-600">
                        {format(new Date(String(goal.start_date).split('T')[0] + 'T00:00:00'), 'MMM d, yyyy')}
                        {new Date(String(goal.start_date).split('T')[0] + 'T00:00:00') > new Date() && ' (Upcoming)'}
                      </span>
                    </div>
                  )}
                  {goal.deadline ? (() => {
                    const dl = new Date(String(goal.deadline).split('T')[0] + 'T00:00:00');
                    const now = new Date();
                    const isFutureStart = !!goal.start_date && new Date(String(goal.start_date).split('T')[0] + 'T00:00:00') > now;
                    const daysRemaining = Math.ceil((dl.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
                    const isOverdue = daysRemaining < 0;
                    const daysLabel = isOverdue 
                      ? 'Overdue' 
                      : daysRemaining === 0 
                        ? 'Due today' 
                        : `${daysRemaining}d left`;
                    const daysRemainingClamped = Math.max(1, daysRemaining);
                    const targetVal = finance.convertToBase(goal.target_amount || 0, goal.currency);
                    const assignedVal = finance.convertToBase(effectiveFundedNative, goal.currency);
                    const remainingToSave = Math.max(0, targetVal - assignedVal);

                    const scheduledPlan = potSchedule.getGoalPlanForMonth(goal.id, targetMonthDate);
                    let weeklyRequired = 0;
                    if (remainingToSave <= 0.01) {
                      weeklyRequired = 0;
                    } else if (scheduledPlan) {
                      weeklyRequired = scheduledPlan.weeklyPace;
                    } else if (isFutureStart) {
                      const st = new Date(goal.start_date!);
                      const daysBetween = Math.max(1, Math.ceil((dl.getTime() - st.getTime()) / (1000 * 60 * 60 * 24)));
                      const weeksBetween = daysBetween / 7;
                      weeklyRequired = remainingToSave / weeksBetween;
                    } else {
                      const weeksRemaining = daysRemainingClamped / 7;
                      weeklyRequired = remainingToSave / weeksRemaining;
                    }
                    const monthlyRequired = remainingToSave <= 0.01
                      ? 0
                      : scheduledPlan
                      ? scheduledPlan.monthlyAmount
                      : Math.min(remainingToSave, weeklyRequired * 4.33);
                    
                    return (
                      <>
                        <div className="flex justify-between">
                          <span className="text-slate-500 font-semibold">Due Date:</span>
                          <span className="font-bold text-slate-800">
                            {format(dl, 'MMM d, yyyy')} ({daysLabel})
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-500 font-semibold">Weekly Pace:</span>
                          <span className="font-extrabold text-indigo-600">
                            {formatCurrency(weeklyRequired, baseCurrency)}/wk {isFutureStart && `(from ${format(new Date(goal.start_date!), 'MMM d')})`}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-500 font-semibold">Monthly Pace:</span>
                          <span className="font-extrabold text-[#FF2EB8]">
                            {formatCurrency(monthlyRequired, baseCurrency)}/mo
                            {scheduledPlan && scheduledPlan.pacingMode === 'dynamic' && scheduledPlan.isLighterThisMonth && (
                              <span className="text-[10px] font-semibold text-slate-500 ml-1" title="Lighter right now under Dynamic pacing while urgent goals finish first">
                                (ramps up later)
                              </span>
                            )}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-500 font-semibold">Left to Save:</span>
                          <span className="font-extrabold text-slate-700">
                            {formatCurrency(remainingToSave, baseCurrency)}
                          </span>
                        </div>
                      </>
                    );
                  })() : (() => {
                    const isStash = isSystemStashGoal(goal);
                    const isSavings = isSystemSavingsGoal(goal);
                    return (
                      <>
                        <div className="flex justify-between">
                          <span className="text-slate-500 font-semibold">
                            {isStash ? 'Funding Mode:' : isSavings ? 'Allocation Rule:' : 'Proportional Allocation:'}
                          </span>
                          <span className="font-bold text-slate-800">
                            {isStash ? 'Week-end Surplus Sweep' : isSavings ? '10% of Income' : `${goal.percent_allocation || 0}%`}
                          </span>
                        </div>
                        {isStash && (
                          <div className="flex justify-between">
                            <span className="text-slate-500 font-semibold">Protection:</span>
                            <span className="font-bold text-emerald-700">Absorbs Overspend First</span>
                          </div>
                        )}
                        {isSavings && (
                          <div className="flex justify-between">
                            <span className="text-slate-500 font-semibold">Core Purpose:</span>
                            <span className="font-bold text-indigo-700">Protected Wealth Growth</span>
                          </div>
                        )}
                      </>
                    );
                  })()}
                  {!isProtectedSystemGoal(goal) && (() => {
                    const tilePacingMode = getGoalPacingMode(goal);
                    const isFixedPace = tilePacingMode === 'fixed';
                    return (
                      <>
                        <div className="flex items-center justify-between pt-1">
                          <span className="text-slate-500 font-semibold">Saving Pace:</span>
                          <button
                            type="button"
                            onClick={async () => {
                              const nextMode = isFixedPace ? 'dynamic' : 'fixed';
                              await finance.updateGoal(goal.id, { safety_mode: nextMode } as any);
                              toast.success(
                                nextMode === 'fixed'
                                  ? `📏 ${goal.name}: locked to Fixed monthly (same steady amount every month)`
                                  : `✨ ${goal.name}: set to Dynamic (calculated over the top of fixed pots)`
                              );
                            }}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border transition-colors cursor-pointer ${
                              isFixedPace
                                ? 'bg-slate-100 text-slate-800 border-slate-300 hover:bg-slate-200'
                                : 'bg-pink-50 text-[#FF2EB8] border-pink-200 hover:bg-pink-100'
                            }`}
                            title={
                              isFixedPace
                                ? 'Fixed monthly: puts down the exact same rate every month. Click to switch to Dynamic.'
                                : 'Dynamic: flexes around fixed pots and ramps up as earlier goals finish. Click to lock to Fixed monthly.'
                            }
                          >
                            {isFixedPace ? '📏 Fixed monthly' : '✨ Dynamic'}
                          </button>
                        </div>
                        <div className="flex items-center justify-between pt-0.5">
                          <span className="text-slate-500 font-semibold">When Spent From:</span>
                          <button
                            type="button"
                            onClick={async () => {
                              const nextVal = !refillWhenSpent;
                              await finance.updateGoal(goal.id, { refill_when_spent: nextVal } as any);
                              toast.success(
                                nextVal
                                  ? `${goal.name}: set to auto-refill back to target on payday`
                                  : `${goal.name}: once hit, won't refill spent funds on payday`
                              );
                            }}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border transition-colors cursor-pointer ${
                              refillWhenSpent
                                ? 'bg-sky-50 text-sky-800 border-sky-200 hover:bg-sky-100'
                                : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                            }`}
                            title="Click to toggle whether spending from this pot triggers a payday refill"
                          >
                            <RotateCcw className="w-2.5 h-2.5" />
                            {refillWhenSpent ? 'Refill on payday' : 'Once hit, ignore'}
                          </button>
                        </div>
                      </>
                    );
                  })()}
                </div>

                {/* Unfeasible Shortfall Callout Banner with Click Handler */}
                {cardFeasibility && !cardFeasibility.isFeasible && cardFeasibility.requiredMonthlyPace > 0 && !isHit && (
                  <button
                    type="button"
                    onClick={() => openFeasibilityDialog(goal, cardFeasibility)}
                    className="w-full text-left p-2.5 rounded-xl bg-rose-50/90 hover:bg-rose-100/90 border border-rose-200/90 text-rose-900 transition-colors flex items-center justify-between text-xs cursor-pointer group shadow-2xs mt-2"
                  >
                    <div className="flex items-center gap-2 truncate">
                      <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                      <span className="truncate font-semibold text-[11px]">
                        Shortfall: <strong>{formatCurrency(cardFeasibility.shortfall, baseCurrency)}/mo</strong> needed
                      </span>
                    </div>
                    <span className="text-[10px] font-bold text-rose-700 underline group-hover:text-rose-900 shrink-0 ml-2 flex items-center gap-0.5">
                      See why & solutions <ChevronRight className="w-3 h-3" />
                    </span>
                  </button>
                )}

                {/* Actions */}
                <div className="flex gap-2 pt-1 w-full">
                  <Button
                    size="sm" variant="outline" className="h-8 text-xs font-semibold gap-1.5 flex-1 border-slate-200 hover:border-slate-300 hover:bg-slate-50 transition-colors"
                    onClick={() => {
                      const defaultSource = poolOptions.find(p => p.available > 0 && p.id !== goal.id)?.id || (funMoney > 0 ? UNALLOCATED : '');
                      setMoveFrom(defaultSource);
                      setMoveTo(goal.id);
                      setMoveAmount('');
                      setMoveOpen(true);
                    }}
                  >
                    <Plus className="w-3.5 h-3.5" /> Add funds
                  </Button>
                  {assigned > 0 && (
                    <Button
                      size="sm" variant="ghost" className="h-8 text-xs font-semibold gap-1 text-slate-500 hover:text-slate-900 transition-colors"
                      onClick={() => {
                        setMoveFrom(goal.id);
                        setMoveTo('');
                        setMoveAmount('');
                        setMoveOpen(true);
                      }}
                    >
                      <ArrowRightLeft className="w-3 h-3" /> Move out
                    </Button>
                  )}
                </div>
              </div>
            </div>
          );
        })}

        {/* Add Pool Card */}
        <div
          className="bg-white/45 rounded-2xl border-2 border-dashed border-[#FF2EB8]/30 hover:border-[#FF2EB8]/60 p-5 hover:bg-white/70 hover:scale-[1.01] transition-all flex flex-col items-center justify-center text-slate-500 hover:text-slate-900 cursor-pointer min-h-[170px]"
          onClick={() => setCreateOpen(true)}
        >
          <div className="w-12 h-12 rounded-full bg-[#FF2EB8]/10 flex items-center justify-center text-[#FF2EB8] mb-2 shadow-inner">
            <Plus className="w-6 h-6" />
          </div>
          <p className="text-sm font-bold tracking-tight">Add Pool</p>
        </div>
      </div>

      {/* Archived Pools Section (Completed trips & pots — history & linked expenses preserved) */}
      {archivedNonEmergencyGoals.length > 0 && (
        <div className="bg-white/80 backdrop-blur-sm rounded-3xl border-2 border-slate-200/80 shadow-xs overflow-hidden">
          <button
            type="button"
            onClick={() => setArchivedSectionOpen(prev => !prev)}
            className="w-full px-5 py-4 flex items-center justify-between gap-3 hover:bg-slate-50/80 transition-colors text-left cursor-pointer"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-600 flex items-center justify-center shrink-0">
                <Archive className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-sm font-display font-bold text-slate-800">Archived Pools</h3>
                  <Badge variant="secondary" className="bg-slate-100 text-slate-700 border border-slate-200 text-[10px] font-bold px-2 py-0">
                    {archivedNonEmergencyGoals.length}
                  </Badge>
                  {!archivedSectionOpen && (
                    <span className="text-xs text-slate-500 hidden sm:inline truncate">
                      {archivedNonEmergencyGoals.slice(0, 3).map(g => g.name).join(' · ')}
                      {archivedNonEmergencyGoals.length > 3 ? ` +${archivedNonEmergencyGoals.length - 3} more` : ''}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Completed trips &amp; pots — hidden from active saving targets while keeping all linked expenses &amp; trip totals intact.
                </p>
              </div>
            </div>
            <ChevronDown
              className={`w-4 h-4 text-slate-400 shrink-0 transition-transform duration-200 ${archivedSectionOpen ? 'rotate-180' : ''}`}
            />
          </button>

          {archivedSectionOpen && (
            <div className="px-5 pb-5 pt-2 border-t border-slate-100 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {archivedNonEmergencyGoals.map(goal => {
                const goalColor = goal.color || '#64748b';
                const IconComp = getPoolIcon(goal.name);
                const tripInfo = goalTripSpent.get(goal.id);
                const linkedTrip = trips.find(t => t.goal_id === goal.id) || null;
                const directInfo = goalDirectSpent.get(goal.id);
                const totalSpentBase = tripInfo
                  ? tripInfo.spentBase
                  : (directInfo?.spentBase || 0);
                const itemCount = tripInfo
                  ? tripInfo.txCount
                  : (directInfo?.count || 0);
                const targetBase = finance.convertToBase(goal.target_amount || 0, goal.currency);
                const archivedAtIso = getGoalArchivedAt(goal);
                let archivedDateLabel: string | null = null;
                if (archivedAtIso) {
                  try {
                    archivedDateLabel = format(parseISO(archivedAtIso), 'MMM d, yyyy');
                  } catch {
                    archivedDateLabel = null;
                  }
                }
                const visibleDesc = getVisibleGoalDescription(goal);

                return (
                  <div
                    key={goal.id}
                    className="bg-slate-50/70 rounded-2xl border border-slate-200/90 p-4 flex flex-col justify-between gap-3 hover:bg-white hover:border-slate-300 transition-all"
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div
                            className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 opacity-85"
                            style={{ backgroundColor: goalColor }}
                          >
                            <IconComp className="w-4 h-4 text-white" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <h4 className="font-bold text-sm text-slate-800 truncate">{goal.name}</h4>
                              <Badge variant="outline" className="text-[9px] px-1.5 py-0 h-4 bg-slate-100 text-slate-600 border-slate-300 font-bold uppercase">
                                Archived
                              </Badge>
                              {linkedTrip && (
                                <Badge variant="outline" className="text-[9px] px-1.5 py-0 h-4 bg-sky-50 text-sky-700 border-sky-200 font-bold">
                                  Trip
                                </Badge>
                              )}
                            </div>
                            {visibleDesc && (
                              <p className="text-[11px] text-slate-500 line-clamp-1 mt-0.5">{visibleDesc}</p>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-0.5 shrink-0">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 rounded-lg text-slate-400 hover:text-emerald-700 hover:bg-emerald-50"
                            onClick={() => handleRestoreArchivedPool(goal)}
                            title="Restore to active pools"
                          >
                            <ArchiveRestore className="w-3.5 h-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 rounded-lg text-slate-400 hover:text-destructive hover:bg-red-50"
                            onClick={() => openRemovePoolDialog(goal.id, 'delete')}
                            title="Permanently delete pool"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>

                      {/* Historical spending summary */}
                      <div className="rounded-xl bg-white border border-slate-200/70 p-3 space-y-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Total Spent</span>
                          <span className="text-base font-display font-black text-slate-900 tabular-nums">
                            {fmt(totalSpentBase)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-[11px] text-slate-500">
                          <span>
                            {itemCount} {itemCount === 1 ? 'linked expense' : 'linked expenses'}
                          </span>
                          {targetBase > 0 && (
                            <span className="tabular-nums">
                              Budget: <strong className="text-slate-700">{fmt(targetBase)}</strong>
                            </span>
                          )}
                        </div>
                        {archivedDateLabel && (
                          <p className="text-[10px] text-slate-400 pt-0.5">
                            Archived {archivedDateLabel}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 pt-0.5">
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 text-xs font-semibold gap-1.5 flex-1 bg-white border-slate-200 hover:border-[#FF2EB8]/40 hover:text-[#FF2EB8]"
                        onClick={() => setSelectedGoalForExpenses(goal)}
                      >
                        <Receipt className="w-3.5 h-3.5" />
                        View Expenses{itemCount > 0 ? ` (${itemCount})` : ''}
                      </Button>
                      {linkedTrip && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-8 text-xs font-semibold gap-1 text-sky-700 hover:text-sky-900 hover:bg-sky-50"
                          onClick={() => navigate(`/finance/travel?trip=${linkedTrip.id}`)}
                          title="Open trip summary"
                        >
                          <Plane className="w-3.5 h-3.5" />
                          Trip
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Month-by-Month Expected Pot Spending & Saving Breakdown */}
      <MonthlyPotBreakdownCard
        goals={finance.goals}
        transactions={finance.transactions}
        categories={finance.categories}
        trips={trips}
        convertToBase={finance.convertToBase}
        baseCurrency={baseCurrency}
        monthlyPotCapacity={
          Math.max(
            0,
            (expectedMonthlyIncomeVal || snapshot?.split.monthlyIncome || 0) -
              effectiveFixedMonthly -
              essentialVariable
          )
        }
        onSelectGoalExpenses={(goal) => setSelectedGoalForExpenses(goal)}
      />

      {/* Weekly Pool Savings Engine Card (Positioned Underneath Pools) */}
      <WeeklyPoolSavingsCard finance={finance} spendablePool={spendablePool} funMoney={funMoney} snapshot={snapshot} />
      </TabsContent>

        <TabsContent value="balance-sheet" className="space-y-6">
          <FinanceBalanceSheet />
        </TabsContent>

        <TabsContent value="can-i-buy" className="space-y-4">
          {assumptions && (
            <PurchaseTimingEvaluator
              finance={finance}
              assumptions={assumptions}
              fixedExpensesMonthly={fixedMonthlyTotal}
              fixedExpensesMonthlyAll={fixedMonthlyTotalAll}
              totalBoost={totalBoostThisWeek}
              weekTypeMap={typeof wtMap === 'function' ? (wtMap as any)() : wtMap}
              trips={trips}
            />
          )}
        </TabsContent>
      </Tabs>

      {/* Create Pool Dialog */}

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Create Pool</DialogTitle></DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="space-y-2">
              <Label>Pool Name</Label>
              <Input value={newName} onChange={e => setNewName(e.target.value)} placeholder="e.g. Lip Filler or Europe Trip" />
            </div>
            <div className="space-y-2">
              <Label>Description / Purpose (Optional)</Label>
              <Input value={newDescription} onChange={e => setNewDescription(e.target.value)} placeholder="What is this fund for?" />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Target Amount</Label>
                <Input type="number" value={newAmount} onChange={e => setNewAmount(e.target.value)} placeholder="100" />
              </div>
              <div className="space-y-2">
                <Label>Currency</Label>
                <Select value={newCurrency} onValueChange={setNewCurrency}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="GBP">GBP</SelectItem>
                    <SelectItem value="AUD">AUD</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Funding Method Toggle */}
            <div className="space-y-2">
              <Label>How do you want to fund this pool?</Label>
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-muted rounded-xl">
                <button
                  type="button"
                  onClick={() => setNewFundMode('payday')}
                  className={`py-2 px-3 rounded-lg text-xs font-semibold transition-all ${
                    newFundMode === 'payday' ? 'bg-white text-slate-900 shadow-xs' : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  📅 Monthly on Payday
                </button>
                <button
                  type="button"
                  onClick={() => setNewFundMode('weekly_budget')}
                  className={`py-2 px-3 rounded-lg text-xs font-semibold transition-all ${
                    newFundMode === 'weekly_budget' ? 'bg-white text-[#FF2EB8] shadow-xs' : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  ✨ Mid-Month (Weekly Budget)
                </button>
              </div>
            </div>

            {newFundMode === 'weekly_budget' ? (
              <div className="space-y-3 rounded-2xl bg-pink-50/70 border border-pink-200/80 p-3.5">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label className="text-xs">Spread Over</Label>
                    <Select value={newFundWeeks} onValueChange={setNewFundWeeks}>
                      <SelectTrigger className="bg-white"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {[1, 2, 3, 4, 5, 6, 8].map(n => {
                          const amt = parseFloat(newAmount) || 0;
                          return (
                            <SelectItem key={n} value={String(n)}>
                              {n} {n === 1 ? 'week' : 'weeks'} ({amt > 0 ? `${formatCurrency(amt / n, newCurrency)}/wk` : ''})
                            </SelectItem>
                          );
                        })}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Start Deductions</Label>
                    <Select value={newFundStartWhen} onValueChange={(v: any) => setNewFundStartWhen(v)}>
                      <SelectTrigger className="bg-white"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="this_week">Start This Week</SelectItem>
                        <SelectItem value="next_week">Start Next Monday</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                {parseFloat(newAmount) > 0 && (
                  <>
                    <p className="text-[11px] text-slate-600">
                      Fills this pool with <strong>{formatCurrency(parseFloat(newAmount), newCurrency)}</strong> straight away and automatically deducts{' '}
                      <strong className="text-[#FF2EB8]">
                        {formatCurrency(parseFloat(newAmount) / Math.max(1, parseInt(newFundWeeks, 10) || 3), newCurrency)}/week
                      </strong>{' '}
                      from your next {newFundWeeks} weekly budgets.
                    </p>
                    <div
                      className={`rounded-xl border p-3 transition-all ${
                        newPoolMidMonthAdvice.verdict === 'great_fit'
                          ? 'bg-emerald-50/90 border-emerald-200 text-emerald-950'
                          : newPoolMidMonthAdvice.verdict === 'adjust_weeks'
                          ? 'bg-amber-50/90 border-amber-200 text-amber-950'
                          : 'bg-rose-50/90 border-rose-200 text-rose-950'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-xs font-bold leading-snug">
                          {newPoolMidMonthAdvice.verdict === 'great_fit' ? '✅ ' : newPoolMidMonthAdvice.verdict === 'adjust_weeks' ? '💡 ' : '🗓️ '}
                          {newPoolMidMonthAdvice.headline}
                        </p>
                        <span className="shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-white/80 border border-black/5">
                          Typical spend: {fmt(newPoolMidMonthAdvice.typicalWeeklySpend)}/wk
                        </span>
                      </div>
                      <p className="text-[11px] mt-1 leading-relaxed opacity-90">
                        {newPoolMidMonthAdvice.reason}
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        {newPoolMidMonthAdvice.verdict === 'adjust_weeks' && (
                          <button
                            type="button"
                            onClick={() => {
                              if (newPoolMidMonthAdvice.recommendedWeeks) setNewFundWeeks(String(newPoolMidMonthAdvice.recommendedWeeks));
                              if (newPoolMidMonthAdvice.recommendedStartWhen) setNewFundStartWhen(newPoolMidMonthAdvice.recommendedStartWhen);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-amber-600 text-white px-2.5 py-1 text-[11px] font-semibold hover:bg-amber-700 transition-colors"
                          >
                            ✨ Apply suggestion (
                            {newPoolMidMonthAdvice.recommendedWeeks
                              ? `${newPoolMidMonthAdvice.recommendedWeeks} ${newPoolMidMonthAdvice.recommendedWeeks === 1 ? 'week' : 'weeks'}`
                              : ''}
                            {newPoolMidMonthAdvice.recommendedWeeks && newPoolMidMonthAdvice.recommendedStartWhen ? ' · ' : ''}
                            {newPoolMidMonthAdvice.recommendedStartWhen === 'next_week' ? 'Start Next Monday' : ''}
                            )
                          </button>
                        )}
                        {newPoolMidMonthAdvice.verdict === 'wait_for_payday' && (
                          <button
                            type="button"
                            onClick={() => setNewFundMode('payday')}
                            className="inline-flex items-center gap-1 rounded-lg bg-slate-900 text-white px-2.5 py-1 text-[11px] font-semibold hover:bg-slate-800 transition-colors"
                          >
                            🗓️ Save for Monthly Payday instead
                          </button>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            ) : (
              <>
                <div className="space-y-2">
                  <Label>Monthly Proportional Allocation (%)</Label>
                  <Input type="number" value={newPercentAllocation} onChange={e => setNewPercentAllocation(e.target.value)} placeholder="15" min="0" max="100" />
                  <p className="text-[10px] text-muted-foreground">Used if no due date is set.</p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label>Savings Start Date (Optional)</Label>
                    <Input type="date" value={newStartDate} onChange={e => setNewStartDate(e.target.value)} />
                    <p className="text-[10px] text-muted-foreground">Contributions begin on/after this date.</p>
                  </div>
                  <div className="space-y-2">
                    <Label>Target Date / Due Date (Optional)</Label>
                    <Input type="date" value={newDeadline} onChange={e => setNewDeadline(e.target.value)} />
                    <p className="text-[10px] text-muted-foreground">Calculates exact pace to hit goal in time.</p>
                  </div>
                </div>
              </>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>Color</Label>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-mono text-slate-500 uppercase">{newColor}</span>
                  <label className="relative cursor-pointer inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-700 hover:text-slate-900 bg-slate-100 hover:bg-slate-200/80 px-2 py-0.5 rounded-md border border-slate-200 transition-colors shadow-2xs">
                    <Palette className="w-3 h-3 text-slate-500" />
                    <span>Custom</span>
                    <input
                      type="color"
                      value={newColor.startsWith('#') && newColor.length === 7 ? newColor : '#4558ff'}
                      onChange={e => setNewColor(e.target.value)}
                      className="sr-only"
                    />
                    <span
                      className="w-3.5 h-3.5 rounded-full border border-black/15 shadow-2xs inline-block ml-0.5"
                      style={{ backgroundColor: newColor }}
                    />
                  </label>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5 p-2 bg-slate-50/70 rounded-xl border border-slate-200/70 max-h-[140px] overflow-y-auto">
                {POOL_COLORS.map(c => {
                  const isSelected = c.toLowerCase() === newColor.toLowerCase();
                  return (
                    <button
                      key={c}
                      type="button"
                      className="w-7 h-7 rounded-lg transition-all hover:scale-110 shadow-2xs border border-black/10 relative flex items-center justify-center shrink-0"
                      style={{
                        backgroundColor: c,
                        outline: isSelected ? '2px solid hsl(var(--foreground))' : 'none',
                        outlineOffset: 2,
                      }}
                      onClick={() => setNewColor(c)}
                      title={c}
                    />
                  );
                })}
              </div>
            </div>
            <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 p-3 gap-3">
              <div className="space-y-0.5">
                <Label className="text-xs font-bold text-slate-900">Auto-refill on payday if spent from</Label>
                <p className="text-[11px] text-slate-500 leading-snug">
                  {newRefillWhenSpent
                    ? 'On: If you spend from this pot before its due date, future paychecks will refill the spent amount too so the pot balance reaches the full target.'
                    : 'Off: Early spending still counts toward your goal (e.g. £300 target, £200 saved, £100 spent → £100 left in pot, and paychecks only add the remaining £100 to bring the pot to £200).'}
                </p>
              </div>
              <Switch checked={newRefillWhenSpent} onCheckedChange={setNewRefillWhenSpent} />
            </div>
            {newFundMode === 'payday' && newDeadline && parseFloat(newAmount) > 0 && (
              <FeasibilityAlert
                assessment={createFeasibility}
                currency={newCurrency}
                onApplyRecommendedDate={d => setNewDeadline(d)}
                onApplyRecommendedTarget={t => setNewAmount(String(t))}
              />
            )}
            <Button onClick={handleCreate} className="w-full">
              {newFundMode === 'weekly_budget' ? 'Create Pool & Schedule Weekly Deductions' : 'Create Pool'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Edit Pool Dialog */}
      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Edit Pool</DialogTitle></DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>Pool Name</Label>
                {isEditingProtected && (
                  <span className="text-[11px] font-semibold text-slate-500 flex items-center gap-1 bg-slate-100 px-2 py-0.5 rounded-md border border-slate-200">
                    <Lock className="w-3 h-3 text-slate-500" /> Fixed System Pot
                  </span>
                )}
              </div>
              <Input
                value={editName}
                onChange={e => setEditName(e.target.value)}
                disabled={isEditingProtected}
                className={isEditingProtected ? 'bg-slate-100 text-slate-600 font-semibold cursor-not-allowed select-none' : ''}
              />
              {isEditingProtected && (
                <p className="text-[11px] text-muted-foreground">
                  {isSystemStashGoal(editingGoal)
                    ? 'Savings Stash is your permanent fixed pot for weekly budget surpluses and overspend coverage.'
                    : 'Savings is your permanent fixed pot for 10% income savings.'}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label>Description / Purpose (Optional)</Label>
              <Input value={editDescription} onChange={e => setEditDescription(e.target.value)} placeholder="What is this fund for?" />
              <p className="text-[10px] text-muted-foreground">Included in AI financial summaries so your AI knows what the fund is for.</p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-2">
                <Label>Current Balance</Label>
                <Input type="number" step="0.01" value={editAssigned} onChange={e => setEditAssigned(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label>Target Amount</Label>
                <Input type="number" step="0.01" value={editTarget} onChange={e => setEditTarget(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label>Currency</Label>
                <Select value={editCurrency} onValueChange={setEditCurrency}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="GBP">GBP</SelectItem>
                    <SelectItem value="AUD">AUD</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-2">
              <Label>Monthly Proportional Allocation (%)</Label>
              <Input type="number" value={editPercentAllocation} onChange={e => setEditPercentAllocation(e.target.value)} min="0" max="100" />
              <p className="text-[10px] text-muted-foreground">Used if no due date is set.</p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Savings Start Date (Optional)</Label>
                <Input type="date" value={editStartDate} onChange={e => setEditStartDate(e.target.value)} />
                <p className="text-[10px] text-muted-foreground">Contributions begin on/after this date.</p>
              </div>
              <div className="space-y-2">
                <Label>Target Date / Due Date (Optional)</Label>
                <Input type="date" value={editDeadline} onChange={e => setEditDeadline(e.target.value)} />
                <p className="text-[10px] text-muted-foreground">Calculates exact pace to hit goal in time.</p>
              </div>
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>Color</Label>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-mono text-slate-500 uppercase">{editColor}</span>
                  <label className="relative cursor-pointer inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-700 hover:text-slate-900 bg-slate-100 hover:bg-slate-200/80 px-2 py-0.5 rounded-md border border-slate-200 transition-colors shadow-2xs">
                    <Palette className="w-3 h-3 text-slate-500" />
                    <span>Custom</span>
                    <input
                      type="color"
                      value={editColor.startsWith('#') && editColor.length === 7 ? editColor : '#4558ff'}
                      onChange={e => setEditColor(e.target.value)}
                      className="sr-only"
                    />
                    <span
                      className="w-3.5 h-3.5 rounded-full border border-black/15 shadow-2xs inline-block ml-0.5"
                      style={{ backgroundColor: editColor }}
                    />
                  </label>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5 p-2 bg-slate-50/70 rounded-xl border border-slate-200/70 max-h-[140px] overflow-y-auto">
                {POOL_COLORS.map(c => {
                  const isSelected = c.toLowerCase() === editColor.toLowerCase();
                  return (
                    <button
                      key={c}
                      type="button"
                      className="w-7 h-7 rounded-lg transition-all hover:scale-110 shadow-2xs border border-black/10 relative flex items-center justify-center shrink-0"
                      style={{
                        backgroundColor: c,
                        outline: isSelected ? '2px solid hsl(var(--foreground))' : 'none',
                        outlineOffset: 2,
                      }}
                      onClick={() => setEditColor(c)}
                      title={c}
                    />
                  );
                })}
              </div>
            </div>
            {!isEditingProtected && (
              <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 p-3 gap-3">
                <div className="space-y-0.5">
                  <Label className="text-xs font-bold text-slate-900">Auto-refill on payday if spent from</Label>
                  <p className="text-[11px] text-slate-500 leading-snug">
                    {editRefillWhenSpent
                      ? 'On: If you spend from this pot before its due date, future paychecks will refill the spent amount too so the pot balance reaches the full target.'
                      : 'Off: Early spending still counts toward your goal (e.g. £300 target, £200 saved, £100 spent → £100 left in pot, and paychecks only add the remaining £100 to bring the pot to £200).'}
                  </p>
                </div>
                <Switch checked={editRefillWhenSpent} onCheckedChange={setEditRefillWhenSpent} />
              </div>
            )}
            {editDeadline && parseFloat(editTarget) > 0 && (
              <FeasibilityAlert
                assessment={editFeasibility}
                currency={editCurrency}
                onApplyRecommendedDate={d => setEditDeadline(d)}
                onApplyRecommendedTarget={t => setEditTarget(String(t))}
              />
            )}
            <Button onClick={handleEditGoal} className="w-full">Save Changes</Button>
          </div>
        </DialogContent>
      </Dialog>


      <Dialog open={moveOpen} onOpenChange={setMoveOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ArrowRightLeft className="w-5 h-5" /> Move Funds Between Pools
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground">From</Label>
              <Select value={moveFrom} onValueChange={setMoveFrom}>
                <SelectTrigger>
                  <SelectValue placeholder="Select source pool" />
                </SelectTrigger>
                <SelectContent>
                  {poolOptions.filter(p => p.available > 0 && p.id !== moveTo).map(p => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.label} — {fmt(p.available)} available
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex justify-center">
              <div className="w-8 h-8 rounded-full bg-muted flex items-center justify-center">
                <ArrowRightLeft className="w-4 h-4 text-muted-foreground" />
              </div>
            </div>

            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground">To</Label>
              <Select value={moveTo} onValueChange={setMoveTo}>
                <SelectTrigger>
                  <SelectValue placeholder="Select destination pool" />
                </SelectTrigger>
                <SelectContent>
                  {poolOptions.filter(p => p.id !== moveFrom).map(p => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.label}
                      {p.cap !== undefined ? ` — ${fmt(p.available)}/${fmt(p.cap)}` : ` — ${fmt(p.available)}`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground">Amount</Label>
              <Input
                type="number"
                value={moveAmount}
                onChange={e => setMoveAmount(e.target.value)}
                placeholder="0.00"
              />
              {moveFrom && (
                <button
                  className="text-xs text-primary hover:underline"
                  onClick={() => {
                    const source = poolOptions.find(p => p.id === moveFrom);
                    if (source) {
                      setMoveAmount((Math.round(source.available * 100) / 100).toFixed(2));
                    }
                  }}
                >
                  Use max available
                </button>
              )}
            </div>

            {/* Preview */}
            {moveFrom && moveTo && moveAmount && parseFloat(moveAmount) > 0 && (
              <div className="p-3 rounded-lg bg-muted/50 border text-sm space-y-1">
                <p className="font-medium text-foreground">Preview</p>
                <p className="text-muted-foreground">
                  {poolOptions.find(p => p.id === moveFrom)?.label}: {fmt(Math.max(0, (poolOptions.find(p => p.id === moveFrom)?.available ?? 0) - parseFloat(moveAmount)))}
                  {' '}(was {fmt(poolOptions.find(p => p.id === moveFrom)?.available ?? 0)})
                </p>
                <p className="text-muted-foreground">
                  {poolOptions.find(p => p.id === moveTo)?.label}: {fmt((poolOptions.find(p => p.id === moveTo)?.available ?? 0) + parseFloat(moveAmount))}
                  {' '}(was {fmt(poolOptions.find(p => p.id === moveTo)?.available ?? 0)})
                </p>
              </div>
            )}

            <Button onClick={() => handleMoveFunds(false)} className="w-full" disabled={!moveFrom || !moveTo || !moveAmount}>
              Move {moveAmount ? fmt(parseFloat(moveAmount) || 0) : 'Funds'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Capacity Overflow Confirmation Modal */}
      <AlertDialog open={capOverflowOpen} onOpenChange={setCapOverflowOpen}>
        <AlertDialogContent className="sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-slate-900 font-display">
              <AlertCircle className="w-5 h-5 text-amber-500" /> Do you want to change your goal amount?
            </AlertDialogTitle>
            <AlertDialogDescription className="space-y-3 pt-2 text-slate-600 font-body text-sm">
              {capOverflowData && (
                <>
                  <p>
                    <strong>{capOverflowData.goalName}</strong> is currently at or near its target capacity of{' '}
                    <span className="font-semibold text-slate-900">{formatCurrency(capOverflowData.currentTargetNative, capOverflowData.currency)}</span>.
                  </p>
                  <p>
                    Transferring <strong>{formatCurrency(capOverflowData.deltaNative, capOverflowData.currency)}</strong> will bring the total saved in this pot to{' '}
                    <span className="font-semibold text-slate-900">{formatCurrency(capOverflowData.currentAssignedNative + capOverflowData.deltaNative, capOverflowData.currency)}</span>.
                  </p>
                  <div className="p-3 bg-amber-50/80 border border-amber-200/80 rounded-xl text-xs text-amber-900 font-medium leading-relaxed">
                    Would you like to increase your goal target amount to accommodate this transfer?
                  </div>
                  <div className="pt-1 space-y-1.5">
                    <Label className="text-xs font-semibold text-slate-700">New Goal Target ({capOverflowData.currency})</Label>
                    <Input
                      type="number"
                      step="any"
                      value={customNewTarget}
                      onChange={e => setCustomNewTarget(e.target.value)}
                      placeholder={String(capOverflowData.newTargetNative)}
                    />
                  </div>
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="mt-4 flex gap-2 justify-end">
            <AlertDialogCancel>No, Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={e => {
                e.preventDefault();
                handleConfirmCapOverflow();
              }}
              className="bg-[#FF2EB8] hover:bg-[#e026a2] text-white font-semibold"
            >
              Yes, Update Goal & Transfer
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Feasibility Breakdown Dialog */}
      <FeasibilityBreakdownDialog
        open={feasibilityDialogOpen}
        onOpenChange={setFeasibilityDialogOpen}
        goal={selectedFeasibilityGoal}
        assessment={activeFeasibilityAssessment || selectedFeasibilityAssessment}
        currency={baseCurrency}
        totalLiquidCash={totalCash}
        allGoals={finance.goals}
        onEditGoal={(g) => openEditDialog(g)}
        onMoveFunds={(g, suggestedAmt) => {
          const defaultSource = poolOptions.find(p => p.available > 0 && p.id !== g.id)?.id || (funMoney > 0 ? UNALLOCATED : '');
          setMoveFrom(defaultSource);
          setMoveTo(g.id);
          setMoveAmount(suggestedAmt ? String(Math.ceil(suggestedAmt)) : '');
          setMoveOpen(true);
        }}
        onApplyRecommendedDate={(goalId, dateStr) => {
          finance.updateGoal(goalId, { deadline: dateStr } as any);
          toast.success(`Target date extended to ${dateStr}`);
        }}
        onApplyRecommendedTarget={(goalId, targetVal) => {
          finance.updateGoal(goalId, { target_amount: targetVal } as any);
          toast.success(`Target amount adjusted to ${formatCurrency(targetVal, baseCurrency)}`);
        }}
        hasManualIncomeOverride={Boolean(assumptions?.expected_monthly_income && assumptions.expected_monthly_income > 0)}
        onUpdateExpectedIncome={async (val) => {
          await updateAssumptions({ expected_monthly_income: val });
          toast.success(`Expected monthly income updated to ${formatCurrency(val, baseCurrency)}/mo`);
        }}
        onResetExpectedIncome={async () => {
          await updateAssumptions({ expected_monthly_income: null });
          toast.success('Reset to 3-month dynamic transaction average');
        }}
        transactions={finance.transactions}
        categories={finance.categories}
        accounts={finance.accounts}
        onUpdateTransaction={finance.updateTransaction}
      />

      {/* Emergency Fund Growth Ladder Modal */}
      <EmergencyLadderModal
        open={ladderDialogOpen}
        onOpenChange={setLadderDialogOpen}
        ladderState={ladderState}
        currency={baseCurrency}
        onLevelUp={handleLevelUpEmergencyMonth}
        onUpdateTargetMonths={async (months: number) => {
          localStorage.setItem('gvb_target_buffer_months', String(months));
          try {
            await (finance as any).updateSettings?.({
              fx_rates: {
                ...((finance.settings?.fx_rates as any) || {}),
                target_buffer_months: months,
              },
            });
          } catch (e) {
            console.error('Failed to sync target_buffer_months', e);
          }
          toast.success(`Target goal updated to ${months} months!`);
        }}
      />

      {/* Linked Expenses Dialog */}
      <PotLinkedExpensesDialog
        open={!!selectedGoalForExpenses}
        onOpenChange={(open) => !open && setSelectedGoalForExpenses(null)}
        goal={selectedGoalForExpenses}
        transactions={finance.transactions}
        trips={trips}
        categories={finance.categories}
        accounts={finance.accounts}
        boosts={boosts}
        baseCurrency={baseCurrency}
        initialTimeRange="all"
      />

      {/* Smart Archive / Remove Pool Dialog */}
      <Dialog
        open={!!removeModalGoal}
        onOpenChange={(open) => {
          if (!open && !removePoolBusy) setRemoveModalGoal(null);
        }}
      >
        <DialogContent className="sm:max-w-md rounded-3xl p-6 font-body">
          {removeModalGoal && (() => {
            const goal = removeModalGoal;
            const alreadyArchived = isGoalArchived(goal);
            const linkedTrip = trips.find(t => t.goal_id === goal.id) || null;
            const tripInfo = goalTripSpent.get(goal.id);
            const directInfo = goalDirectSpent.get(goal.id);
            const totalSpentBase = tripInfo ? tripInfo.spentBase : (directInfo?.spentBase || 0);
            const itemCount = tripInfo ? tripInfo.txCount : (directInfo?.count || 0);
            const remainingBase = tripInfo
              ? Math.max(0, tripInfo.remainingBase)
              : Math.max(0, finance.convertToBase(goal.assigned_amount || 0, goal.currency));
            const hasUnsettledTrip = Boolean(linkedTrip && tripInfo && tripInfo.unsettledSpentBase > 0.01);
            const hasHistory = itemCount > 0 || totalSpentBase > 0.01 || Boolean(linkedTrip);
            const stashGoal = finance.goals.find(isSystemStashGoal) || null;
            const IconComp = getPoolIcon(goal.name);

            return (
              <div className="space-y-4">
                <DialogHeader className="text-left space-y-1.5">
                  <div className="flex items-center gap-2.5">
                    <div
                      className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                      style={{ backgroundColor: goal.color || '#64748b' }}
                    >
                      <IconComp className="w-5 h-5 text-white" />
                    </div>
                    <div className="min-w-0">
                      <DialogTitle className="text-lg font-display font-bold text-slate-900 truncate">
                        {alreadyArchived
                          ? `Permanently delete "${goal.name}"?`
                          : removeModalActionMode === 'archive'
                            ? `Archive "${goal.name}"?`
                            : `Archive or delete "${goal.name}"?`}
                      </DialogTitle>
                      <p className="text-xs text-slate-500">
                        {alreadyArchived
                          ? 'This action cannot be undone.'
                          : 'Choose how you want to remove this pool from your active grid.'}
                      </p>
                    </div>
                  </div>
                </DialogHeader>

                {/* Pool Activity / History Summary */}
                <div className="rounded-2xl bg-slate-50 border border-slate-200/80 p-3.5 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500 font-medium">Recorded spend</span>
                    <span className="font-bold text-slate-900 tabular-nums">
                      {fmt(totalSpentBase)} ({itemCount} {itemCount === 1 ? 'expense' : 'expenses'})
                    </span>
                  </div>
                  {linkedTrip && (
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500 font-medium">Linked trip</span>
                      <Badge variant="outline" className="bg-sky-50 text-sky-700 border-sky-200 text-[10px] font-bold">
                        <Plane className="w-3 h-3 mr-1" /> {linkedTrip.name}
                      </Badge>
                    </div>
                  )}
                  {!alreadyArchived && (
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500 font-medium">Current balance left</span>
                      <span className="font-bold text-slate-900 tabular-nums">{fmt(remainingBase)}</span>
                    </div>
                  )}
                </div>

                {!alreadyArchived ? (
                  <>
                    {/* Archive recommendation explanation */}
                    <div className="rounded-2xl bg-emerald-50/70 border border-emerald-200/90 p-3.5 space-y-1.5">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-900">
                        <Archive className="w-4 h-4 text-emerald-600 shrink-0" />
                        <span>Recommended: Archive (Keeps All History)</span>
                      </div>
                      <p className="text-xs text-emerald-800/90 leading-relaxed">
                        Hides <strong>{goal.name}</strong> from your active Money Pools and stops saving towards it, while keeping all{' '}
                        {itemCount > 0 ? <><strong>{itemCount}</strong> linked expenses</> : 'linked expenses'}
                        {linkedTrip ? <> and your <strong>{linkedTrip.name}</strong> trip totals</> : null}{' '}
                        fully intact. You can inspect receipts or restore it anytime.
                      </p>
                      {hasUnsettledTrip && (
                        <p className="text-[11px] text-emerald-900 font-medium pt-0.5">
                          We&apos;ll also automatically link {fmt(tripInfo!.unsettledSpentBase)} of unsettled trip spend to this pot before archiving.
                        </p>
                      )}
                    </div>

                    {/* Leftover balance handling when archiving */}
                    {remainingBase > 0.01 && (
                      <div className="rounded-2xl bg-amber-50/70 border border-amber-200/80 p-3.5 space-y-2">
                        <p className="text-xs font-bold text-amber-950">
                          What should happen to the remaining {fmt(remainingBase)}?
                        </p>
                        <div className="grid grid-cols-1 gap-1.5">
                          {stashGoal && (
                            <button
                              type="button"
                              onClick={() => setRemoveSweepRemaining('stash')}
                              className={`text-left px-3 py-2 rounded-xl border text-xs font-semibold transition-all flex items-center justify-between cursor-pointer ${
                                removeSweepRemaining === 'stash'
                                  ? 'bg-white border-amber-400 text-slate-900 ring-1 ring-amber-300'
                                  : 'bg-white/60 border-amber-200/60 text-slate-600 hover:bg-white'
                              }`}
                            >
                              <span>Sweep {fmt(remainingBase)} → {stashGoal.name}</span>
                              {removeSweepRemaining === 'stash' && <Check className="w-3.5 h-3.5 text-amber-700" />}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setRemoveSweepRemaining('unallocated')}
                            className={`text-left px-3 py-2 rounded-xl border text-xs font-semibold transition-all flex items-center justify-between cursor-pointer ${
                              removeSweepRemaining === 'unallocated'
                                ? 'bg-white border-amber-400 text-slate-900 ring-1 ring-amber-300'
                                : 'bg-white/60 border-amber-200/60 text-slate-600 hover:bg-white'
                            }`}
                          >
                            <span>Release {fmt(remainingBase)} back to Unallocated Cash</span>
                            {removeSweepRemaining === 'unallocated' && <Check className="w-3.5 h-3.5 text-amber-700" />}
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Primary Archive Action */}
                    <div className="space-y-2 pt-1">
                      <Button
                        type="button"
                        disabled={removePoolBusy}
                        onClick={handleConfirmArchivePool}
                        className="w-full h-10 bg-emerald-600 hover:bg-emerald-700 text-white font-display font-bold rounded-xl gap-2"
                      >
                        <Archive className="w-4 h-4" />
                        {removePoolBusy ? 'Archiving...' : 'Archive Pool (Keep History)'}
                      </Button>

                      {/* Secondary Permanent Delete Action */}
                      <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={removePoolBusy}
                          onClick={() => setRemoveModalGoal(null)}
                          className="text-xs text-slate-500"
                        >
                          Cancel
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={removePoolBusy}
                          onClick={handleConfirmPermanentDeletePool}
                          className="text-xs font-semibold text-rose-600 hover:text-rose-700 hover:bg-rose-50 gap-1.5"
                          title={hasHistory ? 'Deletes the pool permanently and unlinks its pot tag from expenses' : 'Deletes this pool permanently'}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          {hasHistory ? 'Delete Permanently (Loses Pot Link)' : 'Delete Permanently'}
                        </Button>
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="rounded-2xl bg-rose-50/80 border border-rose-200 p-3.5 text-xs text-rose-900 leading-relaxed">
                      <strong>Warning:</strong> Permanently deleting <strong>{goal.name}</strong> removes the pot record
                      {itemCount > 0 ? <> and unlinks its pot tag from <strong>{itemCount}</strong> historical expenses</> : ''}.
                      Keeping it archived preserves all spending history cleanly out of the way.
                    </div>
                    <div className="flex items-center justify-end gap-2 pt-1">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={removePoolBusy}
                        onClick={() => setRemoveModalGoal(null)}
                        className="rounded-xl text-xs font-semibold"
                      >
                        Keep Archived
                      </Button>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        disabled={removePoolBusy}
                        onClick={handleConfirmPermanentDeletePool}
                        className="rounded-xl text-xs font-bold gap-1.5"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        {removePoolBusy ? 'Deleting...' : 'Delete Permanently'}
                      </Button>
                    </div>
                  </>
                )}
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>
      </div>
    </ErrorBoundary>
  );
}
