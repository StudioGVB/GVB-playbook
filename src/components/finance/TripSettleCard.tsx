import { useState, useMemo } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { CheckCircle2, Wallet, PiggyBank, AlertTriangle, Loader2, Sparkles, Archive } from 'lucide-react';
import { format, startOfWeek } from 'date-fns';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { useFinanceData, type FinanceGoal } from '@/hooks/useFinanceData';
import type { FinanceTrip } from '@/hooks/useFinanceTrips';
import {
  buildTripNotesWithSchedule,
  computeTripOverspendByTxId,
  type TripPoolStats,
} from '@/lib/tripEngine';
import { formatCurrency, parseUkDate } from '@/lib/financeUtils';
import { isGoalArchived } from '@/lib/goalArchive';
import { parseCoverMeta } from '@/lib/overspendCover';

interface TripSettleCardProps {
  trip: FinanceTrip;
  goal: FinanceGoal | null;
  stats: TripPoolStats;
  baseCurrency: string;
  onUpdateTrip?: (updates: Partial<FinanceTrip>, silent?: boolean) => Promise<void>;
}

export function TripSettleCard({ trip, goal, stats, baseCurrency, onUpdateTrip }: TripSettleCardProps) {
  const finance = useFinanceData();
  const [settling, setSettling] = useState(false);

  const fmt = (n: number) => formatCurrency(n, baseCurrency);

  const stashes = finance.goals.filter(
    g => (g as any).is_stash === true || (g.name || '').toLowerCase().includes('stash'),
  );
  const hasMeta = (g: any) =>
    typeof g.description === 'string' &&
    (g.description.includes('last_settled_week') || g.description.includes('closed_weeks'));
  const stashGoal =
    stashes.find(hasMeta) ||
    stashes.find(g => (g.assigned_amount || 0) > 0) ||
    stashes.find(g => g.currency === baseCurrency) ||
    stashes[0] ||
    null;

  // Detect whether any week containing trip overspend has ALREADY been closed in Sunday weekly settlement.
  // If so, Weekly Allowance / Stash already accounted for that excess — never double-deduct Stash!
  const excessAlreadySettledInWeekly = useMemo(() => {
    if (!goal || stats.overspentAmount <= 0.01 || !stashGoal) return false;
    const closedWeeks = parseCoverMeta(stashGoal.description).closed_weeks || {};
    const excessMap = computeTripOverspendByTxId({
      transactions: stats.tripTransactions,
      trips: [trip],
      goals: [goal],
      convertToBase: finance.convertToBase,
      alreadyDeduplicated: true,
    });
    for (const info of excessMap.values()) {
      if (info.excessAmount <= 0.01) continue;
      const wsKey = format(startOfWeek(parseUkDate(info.tx.posted_at), { weekStartsOn: 1 }), 'yyyy-MM-dd');
      if (closedWeeks[wsKey]) return true;
    }
    return false;
  }, [goal, stats.overspentAmount, stats.tripTransactions, stashGoal, trip, finance.convertToBase]);

  // Only show if linked to a pool
  if (!goal) return null;
  const archived = isGoalArchived(goal);
  const hasUnsettled = stats.unsettledTransactions.length > 0;
  const isPastWithLeftover = stats.status === 'past' && stats.poolRemaining > 0.01;
  const isPastReadyToArchive = stats.status === 'past' && !hasUnsettled && !isPastWithLeftover && !archived;

  if (!hasUnsettled && !isPastWithLeftover && !isPastReadyToArchive) {
    if (stats.status === 'past' && archived) {
      return (
        <div className="flex items-center justify-between gap-2 px-4 py-2.5 rounded-2xl bg-slate-50 border border-slate-200/80 text-xs text-slate-600">
          <span className="flex items-center gap-2 font-medium">
            <Archive className="w-3.5 h-3.5 text-slate-500" />
            <span>
              <strong>{goal.name}</strong> pool is archived — all trip expenses &amp; spending history remain linked.
            </span>
          </span>
        </div>
      );
    }
    return null;
  }

  const toGoalNative = (amtBase: number, targetGoal: FinanceGoal) => {
    const oneInBase = finance.convertToBase(1, targetGoal.currency || baseCurrency) || 1;
    return Math.round((amtBase / oneInBase) * 100) / 100;
  };

  const persistSettledOverspend = async (overspendBase: number) => {
    const nextNotes = buildTripNotesWithSchedule(
      trip.notes,
      { settled_overspend_base: overspendBase > 0.005 ? overspendBase : 0 },
      { start_date: trip.start_date, end_date: trip.end_date },
    );
    if (onUpdateTrip) {
      await onUpdateTrip({ notes: nextNotes }, true);
    } else {
      await supabase
        .from('finance_trips' as any)
        .update({ notes: nextNotes } as any)
        .eq('id', trip.id);
    }
  };

  /**
   * Permanently stamps trip_id, goal_id, and is_travel_spend=true onto unsettled transactions,
   * and updates goal.assigned_amount (with optional leftover sweep or overspend cover via Savings Stash).
   */
  const handleSettle = async (mode: 'keep_leftover' | 'sweep_to_stash' | 'cover_from_stash') => {
    setSettling(true);
    try {
      // 1. Stamp unsettled trip transactions permanently in DB
      if (stats.unsettledTransactions.length > 0) {
        const ids = stats.unsettledTransactions.map(t => t.id);
        const { error } = await supabase
          .from('finance_transactions')
          .update({
            trip_id: trip.id,
            goal_id: goal.id,
            is_travel_spend: true,
          } as any)
          .in('id', ids);
        if (error) {
          toast.error('Failed to link trip transactions: ' + error.message);
          return;
        }
      }

      // 2. Compute new goal assigned_amount after deducting unsettledSpent
      const remainingAfterUnsettledBase = Math.max(0, stats.poolRemaining);
      const overspendBase = stats.overspentAmount;

      if (mode === 'sweep_to_stash' && stashGoal && remainingAfterUnsettledBase > 0) {
        // Set trip pot to £0 and sweep leftover into Savings Stash
        const ok1 = await finance.updateGoal(goal.id, { assigned_amount: 0 } as any);
        if (!ok1) return;
        localStorage.setItem(`gvb_pool_manual_zero_${goal.id}`, 'true');
        const sweepStashNative = toGoalNative(remainingAfterUnsettledBase, stashGoal);
        const ok2 = await finance.updateGoal(stashGoal.id, {
          assigned_amount: Math.round(((stashGoal.assigned_amount || 0) + sweepStashNative) * 100) / 100,
        } as any);
        if (!ok2) return;
        await persistSettledOverspend(0);
        toast.success(
          `Settled ${trip.name}! Deducted ${fmt(stats.unsettledSpent)} and swept ${fmt(remainingAfterUnsettledBase)} leftover → ${stashGoal.name}`,
        );
      } else if (mode === 'cover_from_stash' && stashGoal && overspendBase > 0) {
        const ok1 = await finance.updateGoal(goal.id, { assigned_amount: 0 } as any);
        if (!ok1) return;
        localStorage.setItem(`gvb_pool_manual_zero_${goal.id}`, 'true');
        const deductStashNative = toGoalNative(overspendBase, stashGoal);
        const ok2 = await finance.updateGoal(stashGoal.id, {
          assigned_amount: Math.max(0, Math.round(((stashGoal.assigned_amount || 0) - deductStashNative) * 100) / 100),
        } as any);
        if (!ok2) return;
        // Stash topped up the pot to cover the overspend, so settled_overspend_base resets to 0
        await persistSettledOverspend(0);
        toast.success(
          `Settled ${trip.name}! Covered ${fmt(overspendBase)} overspend from ${stashGoal.name}`,
        );
      } else {
        // Keep exact remaining balance in the trip pot (or £0 if overspent, recording settled_overspend_base
        // so the excess stays accurately counted in Weekly Budget without inventing fake pot funding)
        const nextGoalNative = toGoalNative(remainingAfterUnsettledBase, goal);
        const ok = await finance.updateGoal(goal.id, { assigned_amount: nextGoalNative } as any);
        if (!ok) return;
        if (nextGoalNative <= 0.005) {
          localStorage.setItem(`gvb_pool_manual_zero_${goal.id}`, 'true');
        }
        await persistSettledOverspend(overspendBase);
        toast.success(
          overspendBase > 0.01
            ? `Settled ${trip.name}! Pot set to £0 and ${fmt(overspendBase)} excess kept in Weekly Budget`
            : `Settled ${trip.name}! Permanently deducted ${fmt(stats.unsettledSpent)} from ${goal.name} (${fmt(remainingAfterUnsettledBase)} remaining)`,
        );
      }

      await finance.refetch();
    } finally {
      setSettling(false);
    }
  };

  const handleArchivePool = async () => {
    setSettling(true);
    try {
      const ok = await finance.archiveGoal(goal.id, true, { zeroAssigned: true });
      if (ok) {
        toast.success(`Archived "${goal.name}" — all trip expenses and history remain linked!`);
      }
    } finally {
      setSettling(false);
    }
  };

  if (isPastReadyToArchive) {
    return (
      <Card className="border-2 border-slate-200/90 bg-slate-50/70 dark:bg-slate-900/30">
        <CardContent className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-slate-200/70 text-slate-700 flex items-center justify-center shrink-0">
              <Archive className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-foreground">
                Trip Complete — Archive &ldquo;{goal.name}&rdquo; Pool?
              </h3>
              <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                Removes <strong>{goal.name}</strong> from your active Money Pools grid while keeping all {stats.tripTransactions.length} trip expenses ({fmt(stats.totalSpent)} spent) linked in your history.
              </p>
            </div>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={settling}
            onClick={handleArchivePool}
            className="gap-1.5 border-slate-300 bg-white hover:bg-slate-100 text-slate-800 font-semibold shrink-0"
          >
            {settling ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Archive className="w-3.5 h-3.5" />}
            Archive Pool (Keep History)
          </Button>
        </CardContent>
      </Card>
    );
  }

  const isOverspent = stats.overspentAmount > 0.01;

  return (
    <Card
      className={
        isOverspent
          ? 'border-2 border-amber-300 bg-amber-50/70 dark:bg-amber-950/20'
          : 'border-2 border-emerald-300 bg-emerald-50/60 dark:bg-emerald-950/20'
      }
    >
      <CardContent className="p-4 sm:p-5 space-y-3">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="flex items-start gap-2.5 min-w-0">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                isOverspent ? 'bg-amber-500/15 text-amber-700' : 'bg-emerald-500/15 text-emerald-700'
              }`}
            >
              {isOverspent ? <AlertTriangle className="w-5 h-5" /> : <Sparkles className="w-5 h-5" />}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm sm:text-base font-bold text-foreground">
                  {stats.status === 'past' ? 'Wrap Up & Settle Trip Pool' : 'Sync Deductions to Pot'}
                </h3>
                {hasUnsettled && (
                  <Badge variant="secondary" className="text-[10px] bg-white/80 text-slate-700 border">
                    {stats.unsettledTransactions.length} unsettled {stats.unsettledTransactions.length === 1 ? 'tx' : 'txs'} · {fmt(stats.unsettledSpent)}
                  </Badge>
                )}
              </div>
              <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                {hasUnsettled ? (
                  <>
                    Permanently deduct <strong className="text-foreground">{fmt(stats.unsettledSpent)}</strong> from{' '}
                    <strong className="text-foreground">{goal.name}</strong> and lock these transactions to {trip.name}.
                    {isOverspent ? (
                      excessAlreadySettledInWeekly ? (
                        <> You finished <strong className="text-amber-700">{fmt(stats.overspentAmount)} over</strong> your pool — already accounted for in your weekly budget settlement (zero double-charge).</>
                      ) : (
                        <> You finished <strong className="text-amber-700">{fmt(stats.overspentAmount)} over</strong> your pool — the excess is currently drawing from your Weekly Budget backup.</>
                      )
                    ) : (
                      <> You&apos;ll have <strong className="text-emerald-700">{fmt(stats.poolRemaining)}</strong> left over.</>
                    )}
                  </>
                ) : (
                  <>
                    All transactions are settled! <strong className="text-emerald-700">{fmt(stats.poolRemaining)}</strong> is still sitting in{' '}
                    <strong className="text-foreground">{goal.name}</strong>.
                  </>
                )}
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-2 pt-1">
          {hasUnsettled && !isOverspent && (
            <Button
              size="sm"
              disabled={settling}
              onClick={() => handleSettle('keep_leftover')}
              className="gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
            >
              {settling ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
              Deduct {fmt(stats.unsettledSpent)} & Keep {fmt(stats.poolRemaining)} in Pot
            </Button>
          )}

          {stashGoal && stats.poolRemaining > 0.01 && (
            <Button
              size="sm"
              variant={hasUnsettled ? 'outline' : 'default'}
              disabled={settling}
              onClick={() => handleSettle('sweep_to_stash')}
              className={
                hasUnsettled
                  ? 'gap-1.5 border-emerald-300 text-emerald-800 hover:bg-emerald-100/70 font-semibold'
                  : 'gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold'
              }
            >
              {settling ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PiggyBank className="w-3.5 h-3.5" />}
              {hasUnsettled ? `Settle & Sweep ${fmt(stats.poolRemaining)} → Stash` : `Sweep ${fmt(stats.poolRemaining)} → ${stashGoal.name}`}
            </Button>
          )}

          {isOverspent && (
            <>
              <Button
                size="sm"
                disabled={settling}
                onClick={() => handleSettle('keep_leftover')}
                className="gap-1.5 bg-amber-600 hover:bg-amber-700 text-white font-semibold"
              >
                {settling ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wallet className="w-3.5 h-3.5" />}
                {excessAlreadySettledInWeekly
                  ? 'Settle & Set Pot to £0'
                  : `Settle Pot to £0 (Keep ${fmt(stats.overspentAmount)} in Weekly Backup)`}
              </Button>
              {stashGoal && !excessAlreadySettledInWeekly && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={settling}
                  onClick={() => handleSettle('cover_from_stash')}
                  className="gap-1.5 border-amber-300 text-amber-900 hover:bg-amber-100/70 font-semibold"
                >
                  {settling ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PiggyBank className="w-3.5 h-3.5" />}
                  Cover {fmt(stats.overspentAmount)} from Stash Instead
                </Button>
              )}
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
