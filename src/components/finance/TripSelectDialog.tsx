import React, { useState, useMemo } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Plane, Search, Check, X, Ban, Calendar } from 'lucide-react';
import { format } from 'date-fns';
import { formatCurrency, formatUkDate } from '@/lib/financeUtils';
import type { FinanceTransaction } from '@/hooks/useFinanceData';
import type { FinanceTrip } from '@/hooks/useFinanceTrips';
import {
  getTripStatus,
  isTxExcludedFromTrip,
  parseLocalDateOnly,
  resolveTripForTransaction,
} from '@/lib/tripEngine';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  transaction: FinanceTransaction | null;
  trips: FinanceTrip[];
  baseCurrency: string;
  onAssignTrip: (tx: FinanceTransaction, tripId: string | null, excludeFromTrip?: boolean) => Promise<void> | void;
}

export default function TripSelectDialog({
  open,
  onOpenChange,
  transaction,
  trips,
  baseCurrency,
  onAssignTrip,
}: Props) {
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);

  React.useEffect(() => {
    if (open) setSearch('');
  }, [open]);

  const resolvedTrip = useMemo(() => {
    if (!transaction) return null;
    return resolveTripForTransaction(transaction, trips);
  }, [transaction, trips]);

  const isExcluded = transaction ? isTxExcludedFromTrip(transaction) : false;

  const sortedTrips = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q
      ? trips.filter(t => t.name.toLowerCase().includes(q))
      : trips;

    // Sort: active first, then upcoming, then past (most recent first)
    const order = { active: 0, upcoming: 1, past: 2, undated: 3 };
    return [...list].sort((a, b) => {
      const sa = getTripStatus(a);
      const sb = getTripStatus(b);
      if (order[sa] !== order[sb]) return order[sa] - order[sb];
      return (b.start_date || '').localeCompare(a.start_date || '');
    });
  }, [trips, search]);

  if (!transaction) return null;

  const txAmountFormatted = formatCurrency(transaction.amount, transaction.currency || baseCurrency);

  const handleAction = async (tripId: string | null, exclude = false) => {
    setSaving(true);
    try {
      await onAssignTrip(transaction, tripId, exclude);
      onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md w-[95vw] sm:w-full max-h-[90vh] flex flex-col p-0 gap-0 overflow-hidden rounded-2xl shadow-2xl">
        {/* Header */}
        <DialogHeader className="p-4 sm:p-5 pb-3 border-b border-border/60 bg-sky-50/60 dark:bg-sky-950/30 text-left">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
              <Plane className="w-5 h-5" />
            </div>
            <div>
              <DialogTitle className="text-base sm:text-lg font-bold">Holiday / Trip Spend</DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground mt-0.5">
                Assign bookings or expenses to a holiday pool, or exclude home spend.
              </DialogDescription>
            </div>
          </div>

          {/* Transaction Summary Card */}
          <div className="mt-3 p-2.5 rounded-xl bg-white dark:bg-slate-800/80 border border-border/50 flex items-center justify-between gap-3 shadow-2xs">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                {transaction.description}
              </p>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                {formatUkDate(transaction.posted_at)}
              </p>
            </div>
            <div className="text-right shrink-0">
              <span className="text-sm font-bold font-mono text-slate-900 dark:text-slate-100">
                {txAmountFormatted}
              </span>
            </div>
          </div>
        </DialogHeader>

        {/* Search Bar */}
        {trips.length > 4 && (
          <div className="px-4 py-2 border-b border-border/40 bg-slate-50/30 dark:bg-slate-900/30">
            <div className="relative">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search trips..."
                className="pl-9 pr-8 h-9 text-xs rounded-lg"
              />
              {search && (
                <button
                  onClick={() => setSearch('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-muted-foreground hover:text-foreground"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Scrollable Trips List */}
        <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-1.5 min-h-[180px] max-h-[50vh]">
          {sortedTrips.length === 0 ? (
            <div className="text-center py-8 px-4 text-muted-foreground">
              <p className="text-xs">No trips found.</p>
            </div>
          ) : (
            sortedTrips.map(trip => {
              const isSelected = resolvedTrip?.id === trip.id;
              const status = getTripStatus(trip);
              const s = parseLocalDateOnly(trip.start_date);
              const e = parseLocalDateOnly(trip.end_date);

              return (
                <button
                  key={trip.id}
                  disabled={saving}
                  onClick={() => handleAction(isSelected ? null : trip.id, isSelected)}
                  className={`w-full text-left p-3 rounded-xl border transition-all flex items-center justify-between gap-3 cursor-pointer select-none active:scale-[0.99] ${
                    isSelected
                      ? 'border-sky-500/80 bg-sky-50/80 dark:bg-sky-950/30 text-sky-950 dark:text-sky-100 shadow-2xs font-medium'
                      : 'border-slate-100 hover:border-slate-200 dark:border-slate-800 hover:bg-slate-50/80 dark:hover:bg-slate-800/50'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-xs sm:text-sm font-semibold truncate text-slate-900 dark:text-slate-100">
                        {trip.name}
                      </span>
                      {status === 'active' && (
                        <Badge variant="secondary" className="text-[9px] px-1.5 py-0 bg-sky-100 text-sky-700 font-bold">
                          Active
                        </Badge>
                      )}
                      {status === 'upcoming' && (
                        <Badge variant="outline" className="text-[9px] px-1.5 py-0 text-slate-600">
                          Upcoming
                        </Badge>
                      )}
                      {status === 'past' && (
                        <Badge variant="secondary" className="text-[9px] px-1.5 py-0 text-slate-500">
                          Past
                        </Badge>
                      )}
                    </div>
                    {s && e && (
                      <div className="flex items-center gap-1 mt-0.5 text-[11px] text-muted-foreground">
                        <Calendar className="w-3 h-3" />
                        <span>
                          {format(s, 'd MMM')} – {format(e, 'd MMM yyyy')}
                        </span>
                      </div>
                    )}
                  </div>

                  <div
                    className={`w-5 h-5 rounded-full flex items-center justify-center transition-colors shrink-0 ${
                      isSelected
                        ? 'bg-sky-500 text-white'
                        : 'border border-slate-200 dark:border-slate-700 text-transparent'
                    }`}
                  >
                    <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Footer Actions */}
        <div className="p-3 sm:p-4 border-t border-border/60 bg-slate-50/60 dark:bg-slate-900/60 flex flex-col gap-2">
          {(resolvedTrip || (transaction as any).trip_id) && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={() => handleAction(null, true)}
              className="w-full text-xs text-destructive hover:text-destructive hover:bg-destructive/10 border-destructive/20 h-9"
            >
              <Ban className="w-3.5 h-3.5 mr-1.5" /> Not holiday spend (count in normal budget)
            </Button>
          )}
          {isExcluded && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={() => handleAction(null, false)}
              className="w-full text-xs text-sky-700 hover:bg-sky-50 border-sky-200 h-9"
            >
              <Plane className="w-3.5 h-3.5 mr-1.5" /> Restore auto-matching for trip dates
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onOpenChange(false)}
            className="w-full text-xs h-8 text-muted-foreground"
          >
            Cancel
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
