import { useState, useMemo } from 'react';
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
  Receipt,
  Ban,
  Plus,
  Search,
  X,
  Check,
  Plane,
  Undo2,
  Calendar,
} from 'lucide-react';
import { format, isSameDay, isToday, isYesterday, startOfDay } from 'date-fns';
import { toast } from 'sonner';
import type { FinanceTransaction, FinanceCategory, FinanceGoal } from '@/hooks/useFinanceData';
import type { FinanceTrip } from '@/hooks/useFinanceTrips';
import { useFinanceData } from '@/hooks/useFinanceData';
import { formatCurrency, baseAmt, parseUkDate, formatUkDate } from '@/lib/financeUtils';
import { getForeignCurrencyDisplay } from '@/lib/fxRates';
import { deduplicateTransactions } from '@/lib/deduplication';
import {
  parseLocalDateOnly,
  tripTxNetBase,
  isTxExcludedFromTrip,
  computeTripOverspendByTxId,
} from '@/lib/tripEngine';

interface TripTransactionsListProps {
  trip: FinanceTrip;
  goal: FinanceGoal | null;
  tripTransactions: FinanceTransaction[];
  allTransactions: FinanceTransaction[];
  categories: FinanceCategory[];
  baseCurrency: string;
  selectedDateFilter?: Date | null;
  onClearDateFilter?: () => void;
  className?: string;
}

export function TripTransactionsList({
  trip,
  goal,
  tripTransactions,
  allTransactions,
  categories,
  baseCurrency,
  selectedDateFilter,
  onClearDateFilter,
  className,
}: TripTransactionsListProps) {
  const finance = useFinanceData();
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const [linkSearch, setLinkSearch] = useState('');
  const [busyTxId, setBusyTxId] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  const fmt = (n: number) => formatCurrency(n, baseCurrency);
  const catMap = useMemo(() => new Map(categories.map(c => [c.id, c])), [categories]);
  const tripStart = useMemo(() => parseLocalDateOnly(trip.start_date), [trip.start_date]);

  const tripExcessMap = useMemo(
    () =>
      computeTripOverspendByTxId({
        transactions: tripTransactions,
        trips: [trip],
        goals: goal ? [goal] : [],
        convertToBase: finance.convertToBase,
        alreadyDeduplicated: true,
      }),
    [tripTransactions, trip, goal, finance.convertToBase],
  );

  const visibleTxs = useMemo(() => {
    if (!selectedDateFilter) return tripTransactions;
    return tripTransactions.filter(tx =>
      isSameDay(startOfDay(parseUkDate(tx.posted_at)), startOfDay(selectedDateFilter)),
    );
  }, [tripTransactions, selectedDateFilter]);

  // Group transactions by calendar day (newest first)
  const grouped = useMemo(() => {
    const groups: Array<{ key: string; label: string; isPreTrip: boolean; total: number; txs: FinanceTransaction[] }> = [];
    const byKey = new Map<string, typeof groups[number]>();

    const slice = showAll || selectedDateFilter ? visibleTxs : visibleTxs.slice(0, 20);
    for (const tx of slice) {
      const d = startOfDay(parseUkDate(tx.posted_at));
      const key = format(d, 'yyyy-MM-dd');
      const isPreTrip = Boolean(tripStart && d < tripStart);
      let label = isToday(d)
        ? `Today · ${format(d, 'EEE d MMM')}`
        : isYesterday(d)
        ? `Yesterday · ${format(d, 'EEE d MMM')}`
        : format(d, 'EEE d MMM yyyy');
      if (isPreTrip) {
        label = `Pre-trip · ${format(d, 'd MMM yyyy')}`;
      }

      let group = byKey.get(key);
      if (!group) {
        group = { key, label, isPreTrip, total: 0, txs: [] };
        byKey.set(key, group);
        groups.push(group);
      }
      group.txs.push(tx);
      group.total += tripTxNetBase(tx);
    }

    return groups;
  }, [visibleTxs, showAll, selectedDateFilter, tripStart]);

  // Candidate transactions for "Link Pre-Trip Booking" (non-transfer expenses not already in this trip)
  const linkCandidates = useMemo(() => {
    if (!linkDialogOpen) return [];
    const currentIds = new Set(tripTransactions.map(t => t.id));
    const { cleaned } = deduplicateTransactions(allTransactions);
    const q = linkSearch.trim().toLowerCase();

    return cleaned
      .filter(tx => {
        if (currentIds.has(tx.id)) return false;
        if (tx.is_transfer || tx.is_reimbursable || tx.is_fixed) return false;
        if (tx.transfer_status === 'confirmed' || tx.transfer_status === 'auto_confirmed') return false;
        if (tx.amount >= 0 && !(tx as any).is_refund) return false;
        if (q) {
          const text = `${tx.description || ''} ${tx.merchant || ''} ${formatUkDate(tx.posted_at)}`.toLowerCase();
          if (!text.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => parseUkDate(b.posted_at).getTime() - parseUkDate(a.posted_at).getTime())
      .slice(0, 40);
  }, [linkDialogOpen, allTransactions, tripTransactions, linkSearch]);

  const safeRawObj = (raw: any): Record<string, any> => {
    if (!raw) return {};
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? { ...parsed } : {};
      } catch {
        return {};
      }
    }
    return typeof raw === 'object' ? { ...raw } : {};
  };

  const handleExcludeFromTrip = async (tx: FinanceTransaction) => {
    setBusyTxId(tx.id);
    try {
      const prevGoalId = (tx as any).goal_id as string | null | undefined;
      const wasSettledToTripGoal = Boolean(goal && trip.goal_id && prevGoalId === trip.goal_id);

      const nextRaw = { ...safeRawObj(tx.raw), exclude_from_trip: true };
      const txOk = await finance.updateTransaction(tx.id, {
        trip_id: null,
        is_travel_spend: false,
        ...(wasSettledToTripGoal ? { goal_id: null } : {}),
        raw: nextRaw,
      } as any);
      if (!txOk) return;

      // Only refund the trip pot AFTER the transaction has been cleanly unlinked in DB
      if (wasSettledToTripGoal && goal) {
        const netBase = tripTxNetBase(tx);
        const oneInBase = finance.convertToBase(1, goal.currency || baseCurrency) || 1;
        const refundNative = Math.round((netBase / oneInBase) * 100) / 100;
        await finance.updateGoal(goal.id, {
          assigned_amount: Math.max(0, Math.round(((goal.assigned_amount || 0) + refundNative) * 100) / 100),
        } as any);
      }

      toast.success(`Excluded "${tx.description}" from ${trip.name}`);
    } finally {
      setBusyTxId(null);
    }
  };

  const handleAttachToTrip = async (tx: FinanceTransaction) => {
    setBusyTxId(tx.id);
    try {
      const nextRaw = safeRawObj(tx.raw);
      delete nextRaw.exclude_from_trip;

      const txOk = await finance.updateTransaction(tx.id, {
        trip_id: trip.id,
        is_travel_spend: true,
        raw: nextRaw,
      } as any);
      if (!txOk) return;
      toast.success(`Added "${tx.description}" to ${trip.name}`);
    } finally {
      setBusyTxId(null);
    }
  };

  return (
    <Card className={className}>
      <CardContent className="p-4 sm:p-5 space-y-3.5">
        {/* Header */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <Receipt className="w-3.5 h-3.5 text-sky-500 shrink-0" />
            <p className="text-[11px] font-bold uppercase tracking-widest text-slate-500 truncate">
              Trip Spend
            </p>
            <Badge variant="secondary" className="text-[10px] px-1.5 py-0 bg-sky-500/10 text-sky-700 dark:text-sky-300 shrink-0">
              {visibleTxs.length}
            </Badge>
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={() => setLinkDialogOpen(true)}
            className="h-7 px-2.5 text-[11px] font-semibold gap-1 rounded-xl border-sky-200 text-sky-700 hover:bg-sky-50 shrink-0"
          >
            <Plus className="w-3 h-3" /> Link Booking
          </Button>
        </div>

        {/* Active day filter pill (clean separate bar when filtering) */}
        {selectedDateFilter && onClearDateFilter && (
          <div className="flex items-center justify-between rounded-xl bg-sky-50 border border-sky-200/70 px-3 py-1.5">
            <span className="text-[11px] font-semibold text-sky-800 flex items-center gap-1.5">
              <Calendar className="w-3 h-3 text-sky-600" />
              Filtered: {format(selectedDateFilter, 'EEE d MMM')}
            </span>
            <button
              type="button"
              onClick={onClearDateFilter}
              className="text-[11px] font-bold text-sky-700 hover:text-sky-900 inline-flex items-center gap-0.5 cursor-pointer"
            >
              Clear <X className="w-3 h-3" />
            </button>
          </div>
        )}

        {/* Feed body */}
        {visibleTxs.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 p-5 text-center space-y-1">
            <Plane className="w-5 h-5 text-slate-300 mx-auto" />
            <p className="text-xs font-semibold text-slate-600">
              {selectedDateFilter
                ? `No trip spend on ${format(selectedDateFilter, 'EEE d MMM')}.`
                : 'No card transactions recorded yet.'}
            </p>
            <p className="text-[11px] text-slate-400">
              Card spend during your trip deducts automatically once synced, or tap "Link Booking" for pre-trip bookings.
            </p>
          </div>
        ) : (
          <div className="space-y-3.5">
            {grouped.map(group => (
              <div key={group.key} className="space-y-1">
                <div className="flex items-center justify-between px-2.5 py-1 rounded-lg bg-slate-100/80 dark:bg-muted/50 text-[11px] font-semibold">
                  <span className={group.isPreTrip ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-600 dark:text-foreground/80'}>
                    {group.label}
                  </span>
                  <span className="tabular-nums font-bold text-slate-900 dark:text-foreground">
                    {fmt(group.total)}
                  </span>
                </div>

                <div className="divide-y divide-slate-100 dark:divide-border/50">
                  {group.txs.map(tx => {
                    const cat = tx.category_id ? catMap.get(tx.category_id) : null;
                    const isRefund = tx.amount > 0 && Boolean((tx as any).is_refund);
                    const isSettled = Boolean(trip.goal_id && (tx as any).goal_id === trip.goal_id);
                    const isExplicitTag = (tx as any).trip_id === trip.id;
                    const amtBase = Math.abs(baseAmt(tx));
                    const foreignDisplay = getForeignCurrencyDisplay(tx, baseCurrency);
                    const paybackCovered = Number((tx as any).payback_covered_base) || 0;
                    const hasPartialPayback = Boolean((tx as any).is_paired_payback_expense && paybackCovered > 0.01);
                    const excessInfo = tripExcessMap.get(tx.id);
                    const excessAmt = excessInfo && excessInfo.excessAmount > 0.01 ? excessInfo.excessAmount : 0;

                    return (
                      <div
                        key={tx.id}
                        className="flex items-center justify-between gap-2 py-2.5 px-1 hover:bg-slate-50/80 dark:hover:bg-muted/30 rounded-xl transition-colors"
                      >
                        <div className="min-w-0 flex-1">
                          {/* Line 1: Clean single-line merchant/description */}
                          <p className="text-[13px] sm:text-sm font-semibold text-slate-900 dark:text-foreground truncate">
                            {tx.description}
                          </p>

                          {/* Line 2: Category + compact status pills */}
                          <div className="flex items-center flex-wrap gap-1.5 mt-0.5 text-[11px] text-slate-500 min-w-0">
                            {cat && (
                              <span className="inline-flex items-center gap-1 truncate max-w-[130px]">
                                {cat.color && (
                                  <span
                                    className="w-2 h-2 rounded-full shrink-0"
                                    style={{ backgroundColor: cat.color }}
                                  />
                                )}
                                <span className="truncate">{cat.name}</span>
                              </span>
                            )}
                            {isRefund && (
                              <span className="inline-flex items-center gap-0.5 rounded-full px-1.5 py-0 text-[9px] font-bold bg-emerald-100 text-emerald-700 shrink-0">
                                <Undo2 className="w-2.5 h-2.5" /> Refund
                              </span>
                            )}
                            {hasPartialPayback && (
                              <span
                                className="inline-flex items-center rounded-full px-1.5 py-0 text-[9px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200/80 shrink-0 tabular-nums"
                                title={`Friend paid back ${fmt(paybackCovered)} — only your net share counts`}
                              >
                                Net (−{fmt(paybackCovered)} payback)
                              </span>
                            )}
                            {excessAmt > 0 && (
                              <span
                                className="inline-flex items-center rounded-full px-1.5 py-0 text-[9px] font-bold bg-amber-100 text-amber-800 border border-amber-200/80 shrink-0 tabular-nums"
                                title="Trip Fund exhausted — spilled over into Weekly Backup"
                              >
                                {excessAmt < amtBase - 0.01 ? `${fmt(excessAmt)} → Weekly backup` : 'Weekly backup'}
                              </span>
                            )}
                            {isSettled ? (
                              <span className="inline-flex items-center gap-0.5 rounded-full px-1.5 py-0 text-[9px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200/80 shrink-0">
                                <Check className="w-2.5 h-2.5" /> Settled
                              </span>
                            ) : isExplicitTag ? (
                              <span className="inline-flex items-center rounded-full px-1.5 py-0 text-[9px] font-semibold border border-sky-200 text-sky-700 bg-sky-50/70 shrink-0">
                                Tagged
                              </span>
                            ) : (
                              <span className="inline-flex items-center rounded-full px-1.5 py-0 text-[9px] font-medium bg-slate-100 text-slate-500 shrink-0">
                                Auto
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <div className="text-right">
                            <p
                              className={`text-[13px] sm:text-sm font-bold tabular-nums leading-tight ${
                                isRefund ? 'text-emerald-600' : 'text-slate-900 dark:text-foreground'
                              }`}
                            >
                              {isRefund ? `+${fmt(amtBase)}` : fmt(amtBase)}
                            </p>
                            {foreignDisplay && (
                              <p className="text-[10px] text-slate-400 tabular-nums leading-tight mt-0.5">
                                {formatCurrency(foreignDisplay.amount, foreignDisplay.currency)} {foreignDisplay.currency}
                              </p>
                            )}
                          </div>

                          <Button
                            variant="ghost"
                            size="icon"
                            disabled={busyTxId === tx.id}
                            onClick={() => handleExcludeFromTrip(tx)}
                            className="h-8 w-8 rounded-xl text-slate-400 hover:text-destructive hover:bg-destructive/10 shrink-0"
                            title="Not holiday spend (move back to normal budget)"
                          >
                            <Ban className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}

            {!selectedDateFilter && visibleTxs.length > 20 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setShowAll(v => !v)}
                className="w-full text-xs text-sky-600 hover:text-sky-700"
              >
                {showAll ? 'Show less' : `Show all ${visibleTxs.length} transactions`}
              </Button>
            )}
          </div>
        )}
      </CardContent>

      {/* Link Pre-Trip Booking Dialog */}
      <Dialog open={linkDialogOpen} onOpenChange={setLinkDialogOpen}>
        <DialogContent className="max-w-md w-[95vw] sm:w-full max-h-[88vh] flex flex-col p-0 gap-0 overflow-hidden rounded-2xl">
          <DialogHeader className="p-4 pb-3 border-b bg-sky-50/50 dark:bg-sky-950/30 text-left">
            <DialogTitle className="text-base font-bold flex items-center gap-2">
              <Plane className="w-4 h-4 text-sky-600" /> Link Expense to {trip.name}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Attach pre-trip flights, hotels, trains, or any excluded expense to this holiday pool.
            </DialogDescription>
            <div className="relative mt-2">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={linkSearch}
                onChange={e => setLinkSearch(e.target.value)}
                placeholder="Search flights, hotel, Airbnb, date..."
                className="pl-9 h-9 text-xs"
              />
            </div>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto p-3 space-y-1.5 max-h-[55vh]">
            {linkCandidates.length === 0 ? (
              <p className="text-xs text-muted-foreground text-center py-8">
                No matching transactions found.
              </p>
            ) : (
              linkCandidates.map(tx => {
                const excludedPreviously = isTxExcludedFromTrip(tx);
                return (
                  <button
                    key={tx.id}
                    disabled={busyTxId === tx.id}
                    onClick={() => handleAttachToTrip(tx)}
                    className="w-full text-left p-2.5 rounded-xl border border-border/70 hover:border-sky-400 hover:bg-sky-50/40 transition-all flex items-center justify-between gap-2.5 cursor-pointer"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold truncate">{tx.description}</p>
                      <p className="text-[11px] text-muted-foreground">
                        {formatUkDate(tx.posted_at)}
                        {excludedPreviously && ' · previously excluded'}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-xs font-bold tabular-nums">
                        {fmt(Math.abs(baseAmt(tx)))}
                      </span>
                      <span className="w-6 h-6 rounded-full bg-sky-500/15 text-sky-600 flex items-center justify-center">
                        <Plus className="w-3.5 h-3.5" />
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
