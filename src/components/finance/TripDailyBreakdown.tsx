import { useMemo } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { CalendarDays } from 'lucide-react';
import { format, differenceInCalendarDays, startOfDay, addDays, isSameDay, getDay } from 'date-fns';
import type { FinanceTransaction } from '@/hooks/useFinanceData';
import type { FinanceTrip } from '@/hooks/useFinanceTrips';
import { formatCurrency, parseUkDate } from '@/lib/financeUtils';
import { getTripActiveDates, getTripExcludedDateSet, getTripTransactions, parseLocalDateOnly, tripTxNetBase } from '@/lib/tripEngine';

interface TripDailyBreakdownProps {
  tripId: string;
  trip?: FinanceTrip;
  startDate: Date | string | null;
  endDate: Date | string | null;
  goalId?: string | null;
  poolTotal: number;
  transactions: FinanceTransaction[];
  allTrips?: FinanceTrip[];
  selectedDate?: Date | null;
  onSelectDate?: (date: Date | null) => void;
  className?: string;
  currency?: string;
}

const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

// Mon=0..Sun=6 indexing
const mondayIndex = (d: Date) => (getDay(d) + 6) % 7;

interface DayCell {
  date: Date;
  dayNum: number;
  spent: number;
  txCount: number;
  isFuture: boolean;
  isToday: boolean;
  inTrip: boolean;
  isExcluded: boolean;
}

export function TripDailyBreakdown({
  tripId,
  trip,
  startDate,
  endDate,
  goalId,
  poolTotal,
  transactions,
  allTrips,
  selectedDate,
  onSelectDate,
  className,
  currency = 'GBP',
}: TripDailyBreakdownProps) {
  const fmt = (n: number) => formatCurrency(n, currency);
  const symbol = currency === 'GBP' ? '£' : currency === 'EUR' ? '€' : '$';
  const fmtCompact = (n: number) => {
    if (n === 0) return '';
    if (n >= 1000) return `${symbol}${(n / 1000).toFixed(1)}k`;
    return `${symbol}${Math.round(n)}`;
  };

  const data = useMemo(() => {
    const start = parseLocalDateOnly(startDate);
    const end = parseLocalDateOnly(endDate);
    if (!start || !end) return null;
    const today = startOfDay(new Date());

    const syntheticTrip: FinanceTrip = trip || {
      id: tripId,
      user_id: '',
      name: '',
      start_date: format(start, 'yyyy-MM-dd'),
      end_date: format(end, 'yyyy-MM-dd'),
      goal_id: goalId || null,
      checklist: [],
      notes: null,
      created_at: '',
      updated_at: '',
    };

    const excludedSet = getTripExcludedDateSet(syntheticTrip);
    const activeDates = getTripActiveDates(syntheticTrip);
    const spanDays = Math.max(1, differenceInCalendarDays(end, start) + 1);
    const totalDays = Math.max(1, activeDates.length || spanDays);
    const excludedDaysCount = Math.max(0, spanDays - activeDates.length);
    const dailyEven = poolTotal / totalDays;

    const tripTxs = getTripTransactions(syntheticTrip, transactions, allTrips || [syntheticTrip]);

    // Build calendar grid: pad start to Monday, end to Sunday
    const padStart = mondayIndex(start);
    const gridStart = addDays(start, -padStart);
    const padEnd = 6 - mondayIndex(end);
    const gridEnd = addDays(end, padEnd);
    const totalGridDays = differenceInCalendarDays(gridEnd, gridStart) + 1;

    const cells: DayCell[] = [];
    let signedTotalSpent = 0;
    let activeDayCounter = 0;
    for (let i = 0; i < totalGridDays; i++) {
      const d = addDays(gridStart, i);
      const inTrip = d >= start && d <= end;
      const isExcluded = inTrip && excludedSet.has(format(d, 'yyyy-MM-dd'));
      if (inTrip && !isExcluded) activeDayCounter += 1;
      const dayNum = inTrip && !isExcluded ? activeDayCounter : 0;
      const dayTxs = inTrip
        ? tripTxs.filter(tx => isSameDay(startOfDay(parseUkDate(tx.posted_at)), d))
        : [];
      const rawSigned = Math.round(dayTxs.reduce((s, tx) => s + tripTxNetBase(tx), 0) * 100) / 100;
      const spent = Math.max(0, rawSigned);
      if (inTrip) signedTotalSpent += rawSigned;
      cells.push({
        date: d,
        dayNum,
        spent,
        txCount: dayTxs.length,
        isFuture: d > today,
        isToday: isSameDay(d, today),
        inTrip,
        isExcluded,
      });
    }

    const totalSpent = Math.max(0, Math.round(signedTotalSpent * 100) / 100);

    // Split into week-rows
    const weeks: DayCell[][] = [];
    for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));

    const maxDaySpend = Math.max(dailyEven, ...cells.map(c => c.spent));
    return { weeks, dailyEven, maxDaySpend, totalSpent, totalDays, excludedDaysCount };
  }, [tripId, trip, startDate, endDate, goalId, poolTotal, transactions, allTrips]);

  if (!data) return null;

  return (
    <Card className={className}>
      <CardContent className="p-4 sm:p-5">
        <div className="flex items-center justify-between mb-3 sm:mb-4 flex-wrap gap-2">
          <p className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground flex items-center gap-1.5">
            <CalendarDays className="w-3.5 h-3.5 text-sky-500" /> Daily Breakdown
          </p>
          <div className="flex items-center gap-2">
            {onSelectDate && (
              <span className="text-[10px] text-muted-foreground hidden sm:inline">Tap a day to filter feed</span>
            )}
            <Badge variant="outline" className="text-[10px]">Target {fmt(data.dailyEven)}/day</Badge>
          </div>
        </div>

        {/* Weekday header */}
        <div className="grid grid-cols-7 gap-1 sm:gap-1.5 mb-1.5">
          {WEEKDAY_LABELS.map(l => (
            <div key={l} className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/60 text-center">
              {l}
            </div>
          ))}
        </div>

        {/* Calendar grid */}
        <div className="space-y-1 sm:space-y-1.5">
          {data.weeks.map((week, wi) => (
            <div key={wi} className="grid grid-cols-7 gap-1 sm:gap-1.5">
              {week.map((c, ci) => {
                if (!c.inTrip) {
                  return <div key={ci} className="aspect-square rounded-md bg-muted/20" />;
                }
                if (c.isExcluded && c.spent === 0) {
                  return (
                    <div
                      key={ci}
                      title={`${format(c.date, 'EEE d MMM')} — Excluded (Home day)`}
                      className="aspect-square rounded-md border border-dashed border-muted-foreground/30 bg-muted/30 flex flex-col p-1 sm:p-1.5 text-left opacity-70"
                    >
                      <span className="text-[10px] sm:text-[11px] font-semibold leading-none text-muted-foreground line-through">
                        {format(c.date, 'd')}
                      </span>
                      <span className="mt-auto text-[8px] sm:text-[9px] font-semibold uppercase tracking-wider text-muted-foreground/80 leading-tight">
                        Home
                      </span>
                    </div>
                  );
                }
                const overBudget = c.spent > data.dailyEven && data.dailyEven > 0;
                const heightPct = data.maxDaySpend > 0 ? (c.spent / data.maxDaySpend) * 100 : 0;
                const isSelected = Boolean(selectedDate && isSameDay(selectedDate, c.date));
                return (
                  <button
                    type="button"
                    key={ci}
                    onClick={() => onSelectDate?.(isSelected ? null : c.date)}
                    className={`aspect-square rounded-md border relative overflow-hidden flex flex-col p-1 sm:p-1.5 text-left transition-all ${
                      onSelectDate ? 'cursor-pointer hover:border-sky-400 active:scale-95' : 'cursor-default'
                    } ${
                      isSelected
                        ? 'border-sky-600 ring-2 ring-sky-500/30 bg-sky-50/50 dark:bg-sky-950/30'
                        : c.isExcluded
                        ? 'border-dashed border-muted-foreground/40 bg-muted/25'
                        : c.isToday
                        ? 'border-sky-500 border-2'
                        : c.isFuture
                        ? 'border-border/40 bg-muted/10'
                        : 'border-border bg-card'
                    }`}
                  >
                    {/* Spend fill from bottom */}
                    {c.spent > 0 && (
                      <div
                        className={`absolute inset-x-0 bottom-0 ${
                          overBudget ? 'bg-orange-500/25' :
                          c.isToday ? 'bg-sky-500/25' :
                          'bg-emerald-500/20'
                        }`}
                        style={{ height: `${heightPct}%` }}
                      />
                    )}
                    {/* Date label */}
                    <div className="relative flex items-start justify-between w-full">
                      <span className={`text-[10px] sm:text-[11px] font-bold leading-none ${
                        c.isToday ? 'text-sky-600' :
                        c.isFuture ? 'text-muted-foreground/50' :
                        'text-foreground'
                      }`}>
                        {format(c.date, 'd')}
                      </span>
                      {c.txCount > 0 && (
                        <span className="text-[8px] text-muted-foreground leading-none mt-0.5">
                          {c.txCount}
                        </span>
                      )}
                    </div>
                    {/* Spend amount */}
                    <div className="relative mt-auto">
                      {c.spent > 0 ? (
                        <p className={`text-[9px] sm:text-[10px] font-bold tabular-nums leading-tight ${
                          overBudget ? 'text-orange-600 dark:text-orange-400' : 'text-foreground'
                        }`}>
                          {fmtCompact(c.spent)}
                        </p>
                      ) : !c.isFuture ? (
                        <p className="text-[10px] text-muted-foreground/40 leading-tight">—</p>
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>
          ))}
        </div>

        {/* Footer summary */}
        <div className="flex items-center justify-between mt-4 pt-3 border-t text-[11px] flex-wrap gap-1">
          <span className="text-muted-foreground">On-trip total</span>
          <span className="font-bold tabular-nums">
            {fmt(data.totalSpent)}{' '}
            <span className="text-muted-foreground font-normal">
              over {data.totalDays} {data.totalDays === 1 ? 'day' : 'days'}
              {data.excludedDaysCount > 0 ? ` (${data.excludedDaysCount} home excluded)` : ''}
            </span>
          </span>
        </div>
      </CardContent>
    </Card>
  );
}
