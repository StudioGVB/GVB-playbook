import { useMemo, useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog';
import { Plane, Calendar as CalendarIcon, Wallet, TrendingDown, Check, Trash2, Plus, Pencil, Receipt, History as HistoryIcon, Eye, Sparkles, Clock, Home as HomeIcon, X, Flame, Gauge, AlertTriangle } from 'lucide-react';
import { format, differenceInCalendarDays, addDays, startOfWeek } from 'date-fns';
import { useFinanceData } from '@/hooks/useFinanceData';
import { useFinanceAssumptions } from '@/hooks/useFinanceAssumptions';
import { useFixedExpenses } from '@/hooks/useFixedExpenses';
import { useWeeklyBoosts } from '@/hooks/useWeeklyBoosts';
import { useWeekTypes } from '@/hooks/useWeekTypes';
import { useFinanceTrips, type FinanceTrip, type TripChecklistItem } from '@/hooks/useFinanceTrips';
import { useIsMobile } from '@/hooks/use-mobile';
import { computePolicySnapshot, computeWeekVariableSpend } from '@/lib/policyEngine';
import { buildTripNotesWithSchedule, computeTripPoolStats, computeTripPacingAdvice, getTripStatus, parseLocalDateOnly, parseTripScheduleMeta } from '@/lib/tripEngine';
import { isGoalArchived } from '@/lib/goalArchive';
import { formatCurrency } from '@/lib/financeUtils';
import { cn } from '@/lib/utils';
import { TripDailyBreakdown } from '@/components/finance/TripDailyBreakdown';
import { TripCategoryBreakdown } from '@/components/finance/TripCategoryBreakdown';
import { LogTripExpenseDialog } from '@/components/finance/LogTripExpenseDialog';
import { BulkReconcileDialog } from '@/components/finance/BulkReconcileDialog';
import { TripTransactionsList } from '@/components/finance/TripTransactionsList';
import { TripSettleCard } from '@/components/finance/TripSettleCard';
import { toast } from 'sonner';
import type { DateRange } from 'react-day-picker';

const DEFAULT_CHECKLIST: TripChecklistItem[] = [
  { label: 'Travel pool funded', done: false },
  { label: 'Pause non-essential subscriptions', done: false },
  { label: 'Notify bank of travel', done: false },
  { label: 'Set up roaming / travel SIM', done: false },
  { label: 'Schedule fixed bill payments', done: false },
];

export default function FinanceTravel() {
  const finance = useFinanceData();
  const isMobile = useIsMobile();
  const [searchParams] = useSearchParams();
  const requestedTripId = searchParams.get('trip');
  const { assumptions, loading: assumptionsLoading } = useFinanceAssumptions();
  const { monthlyTotalInternal: fixedExpensesMonthly, monthlyTotal: fixedExpensesMonthlyAll } = useFixedExpenses();
  const { totalBoostThisWeek } = useWeeklyBoosts();
  const { weekTypeMap } = useWeekTypes();
  const { trips, loading: tripsLoading, createTrip, updateTrip, deleteTrip } = useFinanceTrips();

  const [activeTabId, setActiveTabId] = useState<string | null>(null);

  const baseCurrency = finance.settings?.base_currency || 'GBP';
  const isBaseGbp = baseCurrency === 'GBP';
  const fxRates = (finance.settings?.fx_rates || {}) as Record<string, number>;
  const audToGbp = fxRates['AUD_GBP'] || 0.52;
  const gbpToAud = fxRates['GBP_AUD'] || 1.92;
  const fmt = (n: number) => formatCurrency(n, baseCurrency);
  const fmtGbp = (n: number) => isBaseGbp ? formatCurrency(n * gbpToAud, 'AUD') : formatCurrency(n * audToGbp, 'GBP');
  const secondaryLabel = isBaseGbp ? 'AUD' : 'GBP';
  const fxMultiplier = isBaseGbp ? gbpToAud : audToGbp;

  const wtMap = useMemo(() => weekTypeMap(), [weekTypeMap]);
  const snapshot = useMemo(() => {
    if (!assumptions) return null;
    return computePolicySnapshot(
      assumptions, finance.accounts, finance.transactions,
      finance.categories, finance.goals, finance.convertToBase,
      fixedExpensesMonthly, totalBoostThisWeek, wtMap, trips, fixedExpensesMonthlyAll,
    );
  }, [assumptions, finance.accounts, finance.transactions, finance.categories, finance.goals, finance.convertToBase, fixedExpensesMonthly, fixedExpensesMonthlyAll, totalBoostThisWeek, wtMap, trips]);

  // Partition trips using safe local calendar dates
  const pastTrips = useMemo(
    () =>
      trips
        .filter(t => getTripStatus(t) === 'past')
        .sort((a, b) => (b.end_date || '').localeCompare(a.end_date || '')),
    [trips],
  );
  const currentTrips = useMemo(
    () => trips.filter(t => getTripStatus(t) !== 'past'),
    [trips],
  );

  // Precompute quick summaries for past trips (so unsettled past trips are surfaced immediately!)
  const pastTripSummaries = useMemo(() => {
    const map = new Map<string, ReturnType<typeof computeTripPoolStats>>();
    for (const t of pastTrips) {
      const g = t.goal_id ? finance.goals.find(gl => gl.id === t.goal_id) || null : null;
      map.set(
        t.id,
        computeTripPoolStats({
          trip: t,
          goal: g,
          transactions: finance.transactions,
          allTrips: trips,
          convertToBase: finance.convertToBase,
        }),
      );
    }
    return map;
  }, [pastTrips, finance.goals, finance.transactions, trips, finance.convertToBase]);

  const hasUnsettledPastTrip = useMemo(
    () => pastTrips.some(t => pastTripSummaries.get(t.id)?.needsSettlement),
    [pastTrips, pastTripSummaries],
  );

  const [showPast, setShowPast] = useState(false);

  // Auto-open past trips section if there are no current trips, an unsettled past trip needs review, or a past trip was deep-linked
  useEffect(() => {
    const requestedIsPast = Boolean(requestedTripId && pastTrips.some(t => t.id === requestedTripId));
    if (currentTrips.length === 0 || hasUnsettledPastTrip || requestedIsPast) {
      setShowPast(true);
    }
  }, [currentTrips.length, hasUnsettledPastTrip, requestedTripId, pastTrips]);

  // Honor ?trip= deep link whenever trips load or param changes
  useEffect(() => {
    if (requestedTripId && trips.some(t => t.id === requestedTripId)) {
      setActiveTabId(requestedTripId);
    }
  }, [requestedTripId, trips]);

  // Pick a default tab once trips load
  useEffect(() => {
    if (!activeTabId && trips.length > 0) {
      if (requestedTripId && trips.some(t => t.id === requestedTripId)) {
        setActiveTabId(requestedTripId);
        return;
      }
      const active = currentTrips.find(t => getTripStatus(t) === 'active');
      const upcoming = currentTrips
        .filter(t => getTripStatus(t) === 'upcoming')
        .sort((a, b) => (a.start_date || '').localeCompare(b.start_date || ''))[0];
      const unsettledPast = pastTrips.find(t => pastTripSummaries.get(t.id)?.needsSettlement);
      setActiveTabId(active?.id || upcoming?.id || currentTrips[0]?.id || unsettledPast?.id || pastTrips[0]?.id || null);
    }
  }, [trips, currentTrips, pastTrips, pastTripSummaries, activeTabId, requestedTripId]);

  const handleNewTrip = async () => {
    const created = await createTrip(`Trip ${trips.length + 1}`);
    if (created) setActiveTabId(created.id);
  };

  if (finance.loading || assumptionsLoading || tripsLoading || !snapshot || !assumptions) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-bold">Travel</h1>
        <div className="text-muted-foreground animate-pulse">Loading...</div>
      </div>
    );
  }

  const selectedTrip = trips.find(t => t.id === activeTabId) || currentTrips[0] || pastTrips[0] || null;
  const isViewingPastTrip = selectedTrip ? getTripStatus(selectedTrip) === 'past' : false;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-sky-500/10 flex items-center justify-center shrink-0">
            <Plane className="w-5 h-5 text-sky-500" />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-foreground">Travel & Holidays</h1>
            <p className="text-muted-foreground text-xs sm:text-sm">
              {currentTrips.length === 0 ? 'No upcoming trips' : `${currentTrips.length} active/upcoming`}
              {pastTrips.length > 0 && ` · ${pastTrips.length} past`}
              {snapshot.activeTrip && ` · 🏖 ${snapshot.activeTrip.name} in progress`}
            </p>
          </div>
        </div>
        <Button onClick={handleNewTrip} size="sm" className="gap-1.5">
          <Plus className="w-3.5 h-3.5" /> New trip
        </Button>
      </div>

      {/* Unsettled Past Trip Alert Banner */}
      {hasUnsettledPastTrip && !isViewingPastTrip && (
        <Card className="border-2 border-amber-300 bg-amber-50/70 dark:bg-amber-950/20">
          <CardContent className="p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <Sparkles className="w-4 h-4 text-amber-600 shrink-0" />
              <p className="text-xs sm:text-sm text-amber-950 dark:text-amber-100">
                You have a past holiday with <strong>unsettled card spend</strong> ready to deduct from its travel pool.
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              className="border-amber-400 text-amber-900 hover:bg-amber-100 text-xs font-bold shrink-0"
              onClick={() => {
                const target = pastTrips.find(t => pastTripSummaries.get(t.id)?.needsSettlement);
                if (target) setActiveTabId(target.id);
              }}
            >
              Review & Settle →
            </Button>
          </CardContent>
        </Card>
      )}

      {trips.length === 0 ? (
        <Card>
          <CardContent className="p-8 sm:p-10 text-center space-y-3">
            <div className="w-14 h-14 rounded-2xl bg-sky-500/10 flex items-center justify-center mx-auto">
              <Plane className="w-7 h-7 text-sky-500" />
            </div>
            <h3 className="text-lg font-bold">No trips yet</h3>
            <p className="text-sm text-muted-foreground max-w-md mx-auto">
              Create a trip to set dates, link a money pool as your travel budget, and switch into Holiday Mode automatically when you depart.
            </p>
            <Button onClick={handleNewTrip} className="gap-1.5">
              <Plus className="w-4 h-4" /> Create your first trip
            </Button>
          </CardContent>
        </Card>
      ) : (
        <Tabs value={selectedTrip?.id || ''} onValueChange={setActiveTabId} className="space-y-4">
          {/* Active & Upcoming Trips Tab Strip */}
          {currentTrips.length > 0 && (
            <div className="overflow-x-auto touch-scroll max-w-full">
              <TabsList className="inline-flex min-w-max gap-1 h-auto p-1 justify-start">
                {currentTrips.map(t => {
                  const status = getTripStatus(t);
                  return (
                    <TabsTrigger key={t.id} value={t.id} className="gap-1.5 whitespace-nowrap">
                      <Plane className="w-3 h-3" />
                      {t.name}
                      {status === 'active' && <span className="w-1.5 h-1.5 rounded-full bg-sky-500 animate-pulse" />}
                      {status === 'upcoming' && <span className="text-[10px] text-muted-foreground">soon</span>}
                    </TabsTrigger>
                  );
                })}
                {isViewingPastTrip && selectedTrip && (
                  <TabsTrigger value={selectedTrip.id} className="gap-1.5 whitespace-nowrap bg-slate-200/70">
                    <HistoryIcon className="w-3 h-3" />
                    {selectedTrip.name} (Past)
                  </TabsTrigger>
                )}
              </TabsList>
            </div>
          )}

          {/* Render the selected trip panel (works for active, upcoming, undated, AND past trips!) */}
          {selectedTrip && (
            <TabsContent value={selectedTrip.id} className="space-y-5 mt-0">
              <TripPanel
                trip={selectedTrip}
                allTrips={trips}
                isMobile={isMobile}
                onUpdate={(updates, silent) => updateTrip(selectedTrip.id, updates, silent)}
                onDelete={() => { deleteTrip(selectedTrip.id); setActiveTabId(null); }}
                goals={finance.goals}
                fixedExpensesMonthly={fixedExpensesMonthly}
                snapshot={snapshot}
                transactions={finance.transactions}
                categories={finance.categories}
                convertToBase={finance.convertToBase}
                fmt={fmt}
                fmtGbp={fmtGbp}
                audToGbp={fxMultiplier}
                baseCurrency={baseCurrency}
                secondaryLabel={secondaryLabel}
              />
            </TabsContent>
          )}
        </Tabs>
      )}

      {/* Past Trips Directory — FULLY CLICKABLE & VIEWABLE! */}
      {pastTrips.length > 0 && (
        <Card>
          <button
            onClick={() => setShowPast(v => !v)}
            className="w-full flex items-center justify-between p-4 text-left hover:bg-muted/40 transition-colors rounded-lg cursor-pointer"
          >
            <div className="flex items-center gap-2">
              <HistoryIcon className="w-4 h-4 text-muted-foreground" />
              <span className="text-sm font-semibold">Past trips ({pastTrips.length})</span>
              {hasUnsettledPastTrip && (
                <Badge className="bg-amber-100 text-amber-800 border-amber-300 text-[10px]">
                  Needs settle
                </Badge>
              )}
            </div>
            <span className="text-xs text-muted-foreground">{showPast ? 'Hide' : 'Show'}</span>
          </button>
          {showPast && (
            <CardContent className="pt-0 space-y-2">
              {pastTrips.map(t => {
                const s = parseLocalDateOnly(t.start_date);
                const e = parseLocalDateOnly(t.end_date);
                const summary = pastTripSummaries.get(t.id);
                const isSelected = selectedTrip?.id === t.id;
                return (
                  <div
                    key={t.id}
                    className={cn(
                      'flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3 rounded-xl border transition-all',
                      isSelected
                        ? 'border-sky-400 bg-sky-50/60 dark:bg-sky-950/30'
                        : 'border-border/60 hover:bg-muted/30',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTabId(t.id);
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                      className="min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="text-sm font-bold truncate">{t.name}</p>
                        {isSelected && (
                          <Badge variant="secondary" className="text-[10px] bg-sky-100 text-sky-700">
                            Viewing
                          </Badge>
                        )}
                        {summary?.needsSettlement && (
                          <Badge className="text-[10px] bg-amber-100 text-amber-800 border border-amber-300">
                            {fmt(summary.unsettledSpent)} unsettled
                          </Badge>
                        )}
                      </div>
                      <p className="text-[11px] text-muted-foreground mt-0.5">
                        {s && format(s, 'd MMM yyyy')}
                        {e && ` – ${format(e, 'd MMM yyyy')}`}
                        {summary && ` · ${fmt(summary.totalSpent)} spent`}
                        {summary && summary.hasLinkedPool && ` (${fmt(summary.totalFundedBudget)} pool)`}
                      </p>
                    </button>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <Button
                        variant={isSelected ? 'secondary' : 'outline'}
                        size="sm"
                        className="text-xs gap-1 h-8"
                        onClick={() => {
                          setActiveTabId(t.id);
                          window.scrollTo({ top: 0, behavior: 'smooth' });
                        }}
                      >
                        <Eye className="w-3.5 h-3.5" />
                        {summary?.needsSettlement ? 'Review & Settle' : 'View Report'}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-xs text-destructive hover:text-destructive h-8"
                        onClick={() => {
                          if (confirm(`Delete trip "${t.name}"? This cannot be undone.`)) {
                            deleteTrip(t.id);
                            if (activeTabId === t.id) setActiveTabId(null);
                          }
                        }}
                      >
                        Delete
                      </Button>
                    </div>
                  </div>
                );
              })}
            </CardContent>
          )}
        </Card>
      )}
    </div>
  );
}

// ---- Per-trip panel ----

interface TripPanelProps {
  trip: FinanceTrip;
  allTrips: FinanceTrip[];
  isMobile: boolean;
  onUpdate: (updates: Partial<FinanceTrip>, silent?: boolean) => Promise<void>;
  onDelete: () => void;
  goals: ReturnType<typeof useFinanceData>['goals'];
  fixedExpensesMonthly: number;
  snapshot: NonNullable<ReturnType<typeof computePolicySnapshot>>;
  transactions: ReturnType<typeof useFinanceData>['transactions'];
  categories: ReturnType<typeof useFinanceData>['categories'];
  convertToBase: (amount: number, currency: string) => number;
  fmt: (n: number) => string;
  fmtGbp: (n: number) => string;
  audToGbp: number;
  baseCurrency?: string;
  secondaryLabel?: string;
}

function TripPanel({
  trip,
  allTrips,
  isMobile,
  onUpdate,
  onDelete,
  goals,
  fixedExpensesMonthly,
  snapshot,
  transactions,
  categories,
  convertToBase,
  fmt,
  fmtGbp,
  audToGbp,
  baseCurrency = 'GBP',
  secondaryLabel = 'AUD',
}: TripPanelProps) {
  const [nameDraft, setNameDraft] = useState(trip.name);
  const [editingName, setEditingName] = useState(false);
  const [newChecklistItem, setNewChecklistItem] = useState('');
  const [selectedDayFilter, setSelectedDayFilter] = useState<Date | null>(null);

  useEffect(() => {
    setNameDraft(trip.name);
    setSelectedDayFilter(null);
  }, [trip.id, trip.name]);

  const tripStart = parseLocalDateOnly(trip.start_date);
  const tripEnd = parseLocalDateOnly(trip.end_date);
  const scheduleMeta = useMemo(() => parseTripScheduleMeta(trip.notes), [trip.notes]);
  const excludedDateSet = useMemo(() => new Set(scheduleMeta.excluded_dates), [scheduleMeta.excluded_dates]);

  const spanDates = useMemo(() => {
    if (!tripStart || !tripEnd || tripEnd < tripStart) return [] as Date[];
    const count = differenceInCalendarDays(tripEnd, tripStart) + 1;
    // Guard against accidentally massive ranges
    const safeCount = Math.min(count, 366);
    const list: Date[] = [];
    for (let i = 0; i < safeCount; i++) list.push(addDays(tripStart, i));
    return list;
  }, [trip.start_date, trip.end_date]);

  const tripRange: DateRange | undefined = useMemo(() => {
    if (!tripStart || !tripEnd) return undefined;
    return { from: tripStart, to: tripEnd };
  }, [trip.start_date, trip.end_date]);

  const handleRangeChange = async (range: DateRange | undefined) => {
    if (!range?.from) return;
    const nextStart = format(range.from, 'yyyy-MM-dd');
    const nextEnd = range.to ? format(range.to, 'yyyy-MM-dd') : nextStart;
    const nextNotes = buildTripNotesWithSchedule(trip.notes, {}, { start_date: nextStart, end_date: nextEnd });
    await onUpdate({
      start_date: nextStart,
      end_date: nextEnd,
      notes: nextNotes,
    }, true);
    toast.success('Trip dates saved');
  };

  const handleTimeChange = async (field: 'start_time' | 'end_time', rawVal: string) => {
    const val = rawVal.trim() ? rawVal.trim() : null;
    const candidateStart = field === 'start_time' ? val : scheduleMeta.start_time;
    const candidateEnd = field === 'end_time' ? val : scheduleMeta.end_time;
    if (
      trip.start_date &&
      trip.end_date &&
      trip.start_date.slice(0, 10) === trip.end_date.slice(0, 10) &&
      candidateStart &&
      candidateEnd &&
      candidateEnd < candidateStart
    ) {
      toast.error('Return time must be after leave time on a single-day trip');
      return;
    }
    const nextNotes = buildTripNotesWithSchedule(
      trip.notes,
      { [field]: val },
      { start_date: trip.start_date, end_date: trip.end_date },
    );
    await onUpdate({ notes: nextNotes }, true);
  };

  const handleToggleExcludedDate = async (dateKey: string) => {
    const currentlyExcluded = excludedDateSet.has(dateKey);
    if (!currentlyExcluded && spanDates.length > 0 && scheduleMeta.excluded_dates.length >= spanDates.length - 1) {
      toast.error('Keep at least 1 active away day in your trip');
      return;
    }
    const nextExcluded = currentlyExcluded
      ? scheduleMeta.excluded_dates.filter(d => d !== dateKey)
      : [...scheduleMeta.excluded_dates, dateKey].sort();
    const nextNotes = buildTripNotesWithSchedule(
      trip.notes,
      { excluded_dates: nextExcluded },
      { start_date: trip.start_date, end_date: trip.end_date },
    );
    await onUpdate({ notes: nextNotes }, true);
  };

  const handleClearExcludedDates = async () => {
    const nextNotes = buildTripNotesWithSchedule(
      trip.notes,
      { excluded_dates: [] },
      { start_date: trip.start_date, end_date: trip.end_date },
    );
    await onUpdate({ notes: nextNotes }, true);
  };

  const handleSaveName = async () => {
    if (!nameDraft.trim() || nameDraft === trip.name) { setEditingName(false); return; }
    await onUpdate({ name: nameDraft.trim() }, true);
    setEditingName(false);
  };

  const handlePoolChange = async (goalId: string) => {
    await onUpdate({ goal_id: goalId === '__none__' ? null : goalId }, true);
    toast.success('Pool linked to trip');
  };

  const checklist = (trip.checklist?.length ? trip.checklist : DEFAULT_CHECKLIST) as TripChecklistItem[];

  const toggleChecklistItem = async (idx: number) => {
    const next = checklist.map((it, i) => i === idx ? { ...it, done: !it.done } : it);
    await onUpdate({ checklist: next }, true);
  };
  const addChecklistItem = async () => {
    if (!newChecklistItem.trim()) return;
    const next = [...checklist, { label: newChecklistItem.trim(), done: false }];
    await onUpdate({ checklist: next }, true);
    setNewChecklistItem('');
  };
  const removeChecklistItem = async (idx: number) => {
    const next = checklist.filter((_, i) => i !== idx);
    await onUpdate({ checklist: next }, true);
  };

  const linkedGoal = trip.goal_id ? goals.find(g => g.id === trip.goal_id) || null : null;

  const stats = useMemo(
    () =>
      computeTripPoolStats({
        trip,
        goal: linkedGoal,
        transactions,
        allTrips,
        convertToBase,
      }),
    [trip, linkedGoal, transactions, allTrips, convertToBase],
  );

  const tripDays = tripStart && tripEnd ? stats.totalDays : 0;
  const tripWeeks = tripDays / 7;
  const isActive = stats.status === 'active';
  const isUpcoming = stats.status === 'upcoming';
  const isPast = stats.status === 'past';

  const poolAmount = stats.totalFundedBudget;
  const poolSpent = stats.totalSpent;
  const poolRemaining = stats.poolRemainingClamped;
  const poolPctUsed = stats.pctUsed;

  const fixedBillsDuringTrip = (fixedExpensesMonthly / 4.33) * tripWeeks;
  const totalTripBudget = poolAmount + fixedBillsDuringTrip;
  const perDayRemaining = stats.dailyBudgetForToday;
  const baselinePerDay = stats.dailyBudgetEven;
  const perDayDelta = perDayRemaining - baselinePerDay;
  const normalWeeklyBurn = snapshot.weeklyFixedCosts + (snapshot.weeklyEssentialBudget || 0);
  const fixedOnlyBurn = snapshot.weeklyFixedCosts;
  const savedByNotEssentialFun = (normalWeeklyBurn - fixedOnlyBurn) * tripWeeks;
  const checklistDone = checklist.filter(i => i.done).length;

  return (
    <>
      {/* Trip header */}
      <Card className="overflow-hidden">
        {/* Title strip */}
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-border bg-muted/30 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 flex-1 min-w-[200px]">
            {editingName ? (
              <>
                <Input
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') handleSaveName(); if (e.key === 'Escape') { setNameDraft(trip.name); setEditingName(false); } }}
                  autoFocus
                  className="h-9 text-base font-bold max-w-[280px]"
                />
                <Button size="sm" onClick={handleSaveName}>Save</Button>
              </>
            ) : (
              <>
                <h2 className="text-lg sm:text-xl font-black tracking-tight">{trip.name}</h2>
                <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => setEditingName(true)}>
                  <Pencil className="w-3.5 h-3.5" />
                </Button>
                {isActive && (
                  <Badge className="bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30 gap-1.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-sky-500 animate-pulse" />
                    In progress
                  </Badge>
                )}
                {isUpcoming && (
                  <Badge variant="outline" className="bg-background">
                    In {stats.daysUntilTrip}d
                  </Badge>
                )}
                {isPast && <Badge variant="secondary">Complete</Badge>}
              </>
            )}
          </div>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="ghost" size="sm" className="gap-1.5 text-muted-foreground hover:text-destructive">
                <Trash2 className="w-3.5 h-3.5" /> Delete trip
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete "{trip.name}"?</AlertDialogTitle>
                <AlertDialogDescription>
                  This will remove the trip and untag any transactions assigned to it. The linked money pool will not be affected.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={onDelete}>Delete</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>

        {/* Two-column meta grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-border">
          {/* Trip dates, times & excluded home days */}
          <div className="p-4 sm:p-6 space-y-3">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-sky-500/10 flex items-center justify-center">
                <CalendarIcon className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
              </div>
              <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Trip schedule</p>
            </div>
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" className={cn('justify-start text-left font-semibold w-full h-11 text-xs sm:text-sm', !tripRange && 'text-muted-foreground font-normal')}>
                  <CalendarIcon className="mr-2 h-4 w-4 text-muted-foreground shrink-0" />
                  {tripRange?.from ? (
                    tripRange.to ? (
                      <span className="tabular-nums truncate">{format(tripRange.from, 'LLL d, y')} → {format(tripRange.to, 'LLL d, y')}</span>
                    ) : (
                      format(tripRange.from, 'LLL d, y')
                    )
                  ) : (
                    <span>Pick start and end dates</span>
                  )}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <Calendar
                  mode="range"
                  selected={tripRange}
                  onSelect={handleRangeChange}
                  numberOfMonths={isMobile ? 1 : 2}
                  initialFocus
                  className={cn('p-3 pointer-events-auto')}
                />
              </PopoverContent>
            </Popover>

            {tripStart && tripEnd && (
              <>
                {/* Optional Leave / Return times */}
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                      <Clock className="w-3 h-3 text-sky-500" />
                      Leave time
                    </label>
                    <div className="relative flex items-center">
                      <Input
                        type="time"
                        value={scheduleMeta.start_time || ''}
                        onChange={(e) => handleTimeChange('start_time', e.target.value)}
                        className="h-9 text-xs font-semibold tabular-nums pr-7"
                      />
                      {scheduleMeta.start_time && (
                        <button
                          type="button"
                          onClick={() => handleTimeChange('start_time', '')}
                          title="Clear leave time"
                          className="absolute right-2 text-muted-foreground hover:text-foreground"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                      <Clock className="w-3 h-3 text-sky-500" />
                      Return time
                    </label>
                    <div className="relative flex items-center">
                      <Input
                        type="time"
                        value={scheduleMeta.end_time || ''}
                        onChange={(e) => handleTimeChange('end_time', e.target.value)}
                        className="h-9 text-xs font-semibold tabular-nums pr-7"
                      />
                      {scheduleMeta.end_time && (
                        <button
                          type="button"
                          onClick={() => handleTimeChange('end_time', '')}
                          title="Clear return time"
                          className="absolute right-2 text-muted-foreground hover:text-foreground"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Exclude home days picker */}
                {spanDates.length > 1 && (
                  <div className="space-y-2 pt-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <Popover>
                        <PopoverTrigger asChild>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-8 text-xs font-semibold gap-1.5 border-dashed"
                          >
                            <HomeIcon className="w-3.5 h-3.5 text-muted-foreground" />
                            <span>Exclude home days</span>
                            {scheduleMeta.excluded_dates.length > 0 && (
                              <Badge variant="secondary" className="h-4 px-1.5 text-[10px] font-bold ml-0.5">
                                {scheduleMeta.excluded_dates.length}
                              </Badge>
                            )}
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-[300px] sm:w-[340px] p-3.5 space-y-3" align="start">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <p className="text-xs font-bold text-foreground">Days back home</p>
                              <p className="text-[11px] text-muted-foreground leading-snug mt-0.5">
                                Tap any days you're home — they stay in your normal weekly budget and won't count as trip days.
                              </p>
                            </div>
                            {scheduleMeta.excluded_dates.length > 0 && (
                              <button
                                type="button"
                                onClick={handleClearExcludedDates}
                                className="text-[11px] font-semibold text-sky-600 hover:underline shrink-0"
                              >
                                Clear
                              </button>
                            )}
                          </div>

                          <div className="grid grid-cols-4 sm:grid-cols-5 gap-1.5 max-h-[240px] overflow-y-auto pr-0.5">
                            {spanDates.map((d) => {
                              const key = format(d, 'yyyy-MM-dd');
                              const isExcluded = excludedDateSet.has(key);
                              return (
                                <button
                                  type="button"
                                  key={key}
                                  onClick={() => handleToggleExcludedDate(key)}
                                  className={cn(
                                    'rounded-lg border px-1.5 py-1.5 text-center transition-all cursor-pointer flex flex-col items-center justify-center',
                                    isExcluded
                                      ? 'border-dashed border-amber-400 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                                      : 'border-border bg-card hover:border-sky-400 hover:bg-sky-50/50 dark:hover:bg-sky-950/30 text-foreground',
                                  )}
                                >
                                  <span className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground leading-none">
                                    {format(d, 'EEE')}
                                  </span>
                                  <span className={cn('text-xs font-bold tabular-nums leading-tight mt-0.5', isExcluded && 'line-through')}>
                                    {format(d, 'd MMM')}
                                  </span>
                                  <span className={cn('text-[8px] font-bold uppercase tracking-wider mt-0.5 leading-none', isExcluded ? 'text-amber-700 dark:text-amber-400' : 'text-sky-600')}>
                                    {isExcluded ? 'Home' : 'Away'}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        </PopoverContent>
                      </Popover>

                      {scheduleMeta.excluded_dates.length > 0 && (
                        <button
                          type="button"
                          onClick={handleClearExcludedDates}
                          className="text-[11px] font-medium text-muted-foreground hover:text-foreground"
                        >
                          Reset home days
                        </button>
                      )}
                    </div>

                    {scheduleMeta.excluded_dates.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {scheduleMeta.excluded_dates.map((key) => {
                          const d = parseLocalDateOnly(key);
                          return (
                            <span
                              key={key}
                              className="inline-flex items-center gap-1 rounded-full border border-dashed border-amber-400/70 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300"
                            >
                              {d ? format(d, 'EEE d MMM') : key}
                              <button
                                type="button"
                                onClick={() => handleToggleExcludedDate(key)}
                                className="hover:text-foreground ml-0.5"
                                title="Include day in trip again"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* Summary strip */}
                <div className="flex items-center gap-3 flex-wrap text-xs text-muted-foreground pt-0.5">
                  <span>
                    <span className="font-black text-foreground tabular-nums text-sm">{tripDays}</span>{' '}
                    {stats.excludedDaysCount > 0 ? 'away days' : 'days'}
                  </span>
                  <span className="text-border">·</span>
                  <span>
                    <span className="font-black text-foreground tabular-nums text-sm">{tripWeeks.toFixed(1)}</span> weeks
                  </span>
                  {stats.excludedDaysCount > 0 && (
                    <>
                      <span className="text-border">·</span>
                      <span className="text-amber-700 dark:text-amber-400 font-semibold">
                        {stats.excludedDaysCount} home excluded
                      </span>
                    </>
                  )}
                </div>

                {(scheduleMeta.start_time || scheduleMeta.end_time) && (
                  <p className="text-[11px] text-muted-foreground leading-snug">
                    {scheduleMeta.start_time && `Before ${scheduleMeta.start_time} on ${format(tripStart, 'EEE d MMM')}`}
                    {scheduleMeta.start_time && scheduleMeta.end_time && ' and '}
                    {scheduleMeta.end_time && `after ${scheduleMeta.end_time} on ${format(tripEnd, 'EEE d MMM')}`}
                    {' '}stays in your normal weekly budget.
                  </p>
                )}
              </>
            )}
          </div>

          {/* Pool linkage */}
          <div className="p-4 sm:p-6 space-y-3">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                <Wallet className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              </div>
              <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Travel pool</p>
            </div>
            <Select value={trip.goal_id || '__none__'} onValueChange={handlePoolChange}>
              <SelectTrigger className="w-full h-11 font-semibold">
                <SelectValue placeholder="Link a money pool…" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">No pool linked</SelectItem>
                {goals
                  .filter(g => !isGoalArchived(g) || g.id === trip.goal_id)
                  .map(g => (
                    <SelectItem key={g.id} value={g.id}>
                      {g.name}{isGoalArchived(g) ? ' (Archived)' : ''} — {fmt(convertToBase(g.assigned_amount || 0, g.currency || baseCurrency))}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              Pick a money pool from your Pools page — spending during your trip dates automatically deducts from it.
            </p>
          </div>
        </div>
      </Card>

      {/* Settlement / Deduction Sync Card (for past trips or active trips with unsettled spend) */}
      {(isPast || isActive) && (
        <TripSettleCard
          trip={trip}
          goal={linkedGoal}
          stats={stats}
          baseCurrency={baseCurrency}
          onUpdateTrip={onUpdate}
        />
      )}

      {tripStart && tripEnd && (
        <>
          {/* ============ PAST TRIP — "What did I actually spend?" ============ */}
          {isPast && (
            <>
              {/* Total spent hero */}
              <Card className="overflow-hidden border-emerald-500/20 bg-gradient-to-br from-emerald-500/[0.08] via-emerald-500/[0.03] to-transparent">
                <CardContent className="p-5 sm:p-6 space-y-4">
                  <div className="flex items-start justify-between gap-4 flex-wrap">
                    <div className="space-y-1">
                      <p className="text-[10px] font-bold uppercase tracking-widest text-emerald-700 dark:text-emerald-400">
                        Total spent on this holiday
                      </p>
                      <p className="text-4xl sm:text-6xl font-black tabular-nums text-emerald-600 leading-none">
                        {fmt(poolSpent)}
                      </p>
                      <p className="text-xs sm:text-sm text-muted-foreground tabular-nums">
                        {fmtGbp(poolSpent)} · over {tripDays} days
                        {stats.preTripSpent > 0 && ` (${fmt(stats.preTripSpent)} pre-trip · ${fmt(stats.onTripSpent)} away)`}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <BulkReconcileDialog
                        tripId={trip.id}
                        tripName={trip.name}
                        tripStart={trip.start_date}
                        tripEnd={trip.end_date}
                      />
                      <LogTripExpenseDialog tripId={trip.id} tripName={trip.name} categories={categories} />
                    </div>
                  </div>

                  {/* Breakdown chips */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3 border-t border-emerald-500/15">
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground/70 mb-1">Holiday Spend</p>
                      <p className="text-xl font-black tabular-nums text-sky-600">{fmt(poolSpent)}</p>
                      <p className="text-[10px] text-muted-foreground mt-0.5">{stats.tripTransactions.length} transactions</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground/70 mb-1">Fixed bills during trip</p>
                      <p className="text-xl font-black tabular-nums text-red-500">{fmt(fixedBillsDuringTrip)}</p>
                      <p className="text-[10px] text-muted-foreground mt-0.5">{tripWeeks.toFixed(1)} wks × {fmt(snapshot.weeklyFixedCosts)}/wk</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground/70 mb-1">Daily average (away)</p>
                      <p className="text-xl font-black tabular-nums text-foreground">{fmt(stats.onTripSpent / Math.max(1, tripDays))}</p>
                      <p className="text-[10px] text-muted-foreground mt-0.5">Per day on the ground</p>
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* Pool vs spent variance */}
              {linkedGoal && poolAmount > 0 && (
                <Card>
                  <CardContent className="p-4 sm:p-5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Wallet className="w-4 h-4 text-muted-foreground" />
                        <p className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Pool vs actual ({linkedGoal.name})</p>
                      </div>
                      <Badge variant="outline" className="text-[10px]">
                        {stats.needsSettlement ? 'Unsettled' : 'Settled ✓'}
                      </Badge>
                    </div>
                    <div className="grid grid-cols-3 gap-3 text-sm">
                      <div>
                        <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Budgeted</p>
                        <p className="text-base sm:text-lg font-bold tabular-nums">{fmt(poolAmount)}</p>
                      </div>
                      <div>
                        <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Spent</p>
                        <p className="text-base sm:text-lg font-bold tabular-nums">{fmt(poolSpent)}</p>
                      </div>
                      <div>
                        <p className="text-[10px] text-muted-foreground uppercase tracking-wider">
                          {stats.overspentAmount > 0 ? 'Over by' : 'Left over'}
                        </p>
                        <p className={cn('text-base sm:text-lg font-bold tabular-nums', stats.overspentAmount > 0 ? 'text-destructive' : 'text-emerald-600')}>
                          {fmt(stats.overspentAmount > 0 ? stats.overspentAmount : poolRemaining)}
                        </p>
                      </div>
                    </div>
                    <div className="h-2 bg-muted rounded-full overflow-hidden">
                      <div
                        className={cn('h-full', stats.overspentAmount > 0 ? 'bg-destructive' : 'bg-emerald-500')}
                        style={{ width: `${Math.min(poolPctUsed, 100)}%` }}
                      />
                    </div>
                  </CardContent>
                </Card>
              )}

              {/* Daily breakdown + feed + categories */}
              <TripDailyBreakdown
                tripId={trip.id}
                trip={trip}
                startDate={tripStart}
                endDate={tripEnd}
                poolTotal={stats.groundBudget}
                transactions={transactions}
                allTrips={allTrips}
                selectedDate={selectedDayFilter}
                onSelectDate={setSelectedDayFilter}
                currency={baseCurrency}
              />
              <TripTransactionsList
                trip={trip}
                goal={linkedGoal}
                tripTransactions={stats.tripTransactions}
                allTransactions={transactions}
                categories={categories}
                baseCurrency={baseCurrency}
                selectedDateFilter={selectedDayFilter}
                onClearDateFilter={() => setSelectedDayFilter(null)}
              />
              <TripCategoryBreakdown
                tripId={trip.id}
                trip={trip}
                startDate={trip.start_date}
                endDate={trip.end_date}
                transactions={transactions}
                allTrips={allTrips}
                categories={categories}
                currency={baseCurrency}
              />
            </>
          )}

          {/* ============ ACTIVE TRIP — "How am I tracking right now?" ============ */}
          {isActive && (
            <>
              {/* Pool hero (live) */}
              <Card className="overflow-hidden border-sky-500/20 bg-gradient-to-br from-sky-500/[0.08] via-sky-500/[0.03] to-transparent">
                <CardContent className="p-5 sm:p-6">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                    <div className="space-y-1">
                      <p className="text-[10px] font-bold uppercase tracking-widest text-sky-700 dark:text-sky-400">Travel Pool</p>
                      <p className="text-4xl sm:text-5xl font-black tabular-nums text-sky-600 leading-none">{fmt(poolAmount)}</p>
                      <p className="text-xs sm:text-sm text-muted-foreground tabular-nums">{fmtGbp(poolAmount)}</p>
                      <p className="text-xs text-muted-foreground pt-1">
                        {linkedGoal ? `From: ${linkedGoal.name}` : 'Link a pool above to set a budget'}
                      </p>
                      <div className="pt-2 flex gap-2 flex-wrap">
                        <LogTripExpenseDialog tripId={trip.id} tripName={trip.name} categories={categories} />
                        <BulkReconcileDialog
                          tripId={trip.id}
                          tripName={trip.name}
                          tripStart={trip.start_date}
                          tripEnd={trip.end_date}
                          trigger={<Button size="sm" variant="ghost" className="gap-1.5"><Receipt className="w-3.5 h-3.5" /> Bulk paste</Button>}
                        />
                      </div>
                    </div>
                    {linkedGoal && poolAmount > 0 && (
                      <div className="flex items-start gap-5 sm:gap-6 pt-3 sm:pt-0 border-t sm:border-t-0 border-sky-200/60 flex-wrap">
                        <div className="sm:text-right space-y-1">
                          <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground/70">Remaining</p>
                          <p className={cn('text-2xl font-black tabular-nums', stats.overspentAmount > 0 ? 'text-amber-600' : 'text-foreground')}>
                            {stats.overspentAmount > 0 ? `−${fmt(stats.overspentAmount)}` : fmt(poolRemaining)}
                          </p>
                          <p className="text-xs text-muted-foreground tabular-nums">{poolPctUsed.toFixed(0)}% used ({fmt(poolSpent)})</p>
                        </div>
                        <div className="sm:text-right space-y-1 pl-5 sm:pl-6 border-l border-border/60">
                          <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground/70">Left today</p>
                          <p className={cn('text-2xl font-black tabular-nums', stats.todayLeft < -0.005 ? 'text-amber-600' : 'text-emerald-600')}>
                            {stats.todayLeft < -0.005 ? `−${fmt(Math.abs(stats.todayLeft))}` : fmt(stats.todayLeft)}
                          </p>
                          <p className="text-xs text-muted-foreground tabular-nums">
                            of {fmt(perDayRemaining)}/d · {stats.daysRemaining}d left
                            {Math.abs(perDayDelta) > 0.5 && (
                              <span className={cn('ml-1', perDayDelta > 0 ? 'text-emerald-600' : 'text-destructive')}>
                                ({perDayDelta > 0 ? '+' : ''}{fmt(perDayDelta)})
                              </span>
                            )}
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>

              {/* Pacing Advisor (matches Holiday Hub on Home) */}
              {(() => {
                const weekSpend = computeWeekVariableSpend(
                  transactions,
                  categories,
                  startOfWeek(new Date(), { weekStartsOn: 1 }),
                  allTrips,
                  goals,
                  convertToBase,
                );
                const weeklyBudgetTotal = (snapshot.weeklyEssentialBudget || 0) + (snapshot.weeklyFunBudget || 0);
                const weeklyBackupRemaining = Math.max(0, Math.round((weeklyBudgetTotal - weekSpend.totalSpent) * 100) / 100);
                const advice = computeTripPacingAdvice({
                  stats,
                  weeklyBackupRemaining,
                  fmt,
                });
                if (!advice) return null;
                const styles = {
                  celebrate: { wrapper: 'border-fuchsia-200/90 bg-fuchsia-50/70', badge: 'bg-fuchsia-600 text-white', Icon: Sparkles },
                  good: { wrapper: 'border-emerald-200/90 bg-emerald-50/70', badge: 'bg-emerald-600 text-white', Icon: TrendingDown },
                  neutral: { wrapper: 'border-sky-200/90 bg-sky-50/70', badge: 'bg-sky-600 text-white', Icon: Gauge },
                  caution: { wrapper: 'border-amber-200/90 bg-amber-50/75', badge: 'bg-amber-500 text-white', Icon: Flame },
                  warn: { wrapper: 'border-orange-300/90 bg-orange-50/80', badge: 'bg-orange-600 text-white', Icon: AlertTriangle },
                  danger: { wrapper: 'border-rose-300/90 bg-rose-50/80', badge: 'bg-rose-600 text-white', Icon: AlertTriangle },
                }[advice.tone];
                const AdviceIcon = styles.Icon;
                return (
                  <div className={cn('rounded-2xl border p-3.5 sm:p-4 flex items-start gap-3', styles.wrapper)}>
                    <AdviceIcon className="w-4 h-4 mt-0.5 shrink-0 text-foreground/80" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className={cn('rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider shrink-0', styles.badge)}>
                          {advice.badge}
                        </span>
                        <p className="text-xs sm:text-sm font-extrabold text-foreground leading-snug">{advice.headline}</p>
                      </div>
                      <p className="text-xs text-muted-foreground mt-1 leading-relaxed">{advice.message}</p>
                    </div>
                  </div>
                );
              })()}

              {/* In-trip tracker */}
              <Card className="border-sky-500/30 bg-sky-500/[0.03]">
                <CardContent className="p-4 sm:p-5 space-y-3">
                  <div className="flex items-center gap-2">
                    <TrendingDown className="w-4 h-4 text-sky-500" />
                    <p className="text-[11px] font-bold uppercase tracking-widest text-sky-700 dark:text-sky-400">Trip in progress</p>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div>
                      <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Day</p>
                      <p className="text-xl font-black tabular-nums">{stats.dayIndex} / {stats.totalDays}</p>
                    </div>
                    <div>
                      <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Spent today</p>
                      <p className="text-xl font-black tabular-nums">{fmt(stats.spentToday)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Daily burn</p>
                      <p className="text-xl font-black tabular-nums text-sky-600">{fmt(stats.dailyBurnRate)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Projected end</p>
                      <p className={cn('text-xl font-black tabular-nums', stats.projectedTotalEnd > poolAmount && linkedGoal ? 'text-destructive' : 'text-emerald-600')}>
                        {fmt(stats.projectedTotalEnd)}
                      </p>
                    </div>
                  </div>
                </CardContent>
              </Card>

              <TripDailyBreakdown
                tripId={trip.id}
                trip={trip}
                startDate={tripStart}
                endDate={tripEnd}
                poolTotal={stats.groundBudget}
                transactions={transactions}
                allTrips={allTrips}
                selectedDate={selectedDayFilter}
                onSelectDate={setSelectedDayFilter}
                currency={baseCurrency}
              />
              <TripTransactionsList
                trip={trip}
                goal={linkedGoal}
                tripTransactions={stats.tripTransactions}
                allTransactions={transactions}
                categories={categories}
                baseCurrency={baseCurrency}
                selectedDateFilter={selectedDayFilter}
                onClearDateFilter={() => setSelectedDayFilter(null)}
              />
              <TripCategoryBreakdown
                tripId={trip.id}
                trip={trip}
                startDate={trip.start_date}
                endDate={trip.end_date}
                transactions={transactions}
                allTrips={allTrips}
                categories={categories}
                currency={baseCurrency}
              />
            </>
          )}

          {/* ============ UPCOMING TRIP — "Am I ready?" ============ */}
          {isUpcoming && (
            <>
              {/* Countdown + funding hero */}
              <Card className="overflow-hidden border-sky-500/20 bg-gradient-to-br from-sky-500/[0.08] via-sky-500/[0.03] to-transparent">
                <CardContent className="p-5 sm:p-6">
                  <div className="flex items-start justify-between gap-4 flex-wrap">
                    <div className="space-y-1">
                      <p className="text-[10px] font-bold uppercase tracking-widest text-sky-700 dark:text-sky-400">Departing in</p>
                      <p className="text-4xl sm:text-6xl font-black tabular-nums text-sky-600 leading-none">{stats.daysUntilTrip}<span className="text-xl sm:text-2xl text-muted-foreground ml-1">days</span></p>
                      <p className="text-xs sm:text-sm text-muted-foreground pt-1">
                        {tripDays} day trip · {tripWeeks.toFixed(1)} weeks away from normal spend
                      </p>
                    </div>
                    <div className="sm:text-right space-y-1">
                      <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground/70">Travel pool left</p>
                      <p className={cn('text-3xl font-black tabular-nums', stats.overspentAmount > 0 ? 'text-destructive' : 'text-emerald-600')}>{fmt(poolRemaining)}</p>
                      {poolAmount > 0 && (
                        <p className="text-xs text-muted-foreground tabular-nums">
                          Pre-trip spent {fmt(poolSpent)} of {fmt(poolAmount)}
                        </p>
                      )}
                      <p className="text-xs text-muted-foreground tabular-nums">{fmtGbp(poolRemaining)} left</p>
                      {poolAmount > 0 && tripDays > 0 && (
                        <p className="text-xs text-muted-foreground pt-1">{fmt(baselinePerDay)}/day on the ground</p>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* KPI strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <Card className="border-emerald-500/20">
                  <CardContent className="p-4 space-y-1">
                    <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Spend / day</p>
                    <p className="text-2xl font-black tabular-nums text-emerald-600">{poolAmount > 0 ? fmt(baselinePerDay) : '—'}</p>
                    <p className="text-[10px] text-muted-foreground">Ground pool ÷ {tripDays}d</p>
                  </CardContent>
                </Card>
                <Card className="border-sky-500/20">
                  <CardContent className="p-4 space-y-1">
                    <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Spend / day ({secondaryLabel})</p>
                    <p className="text-2xl font-black tabular-nums text-sky-600">{poolAmount > 0 ? fmtGbp(baselinePerDay) : '—'}</p>
                    <p className="text-[10px] text-muted-foreground">At {audToGbp.toFixed(2)} {baseCurrency}→{secondaryLabel}</p>
                  </CardContent>
                </Card>
                <Card className={cn(linkedGoal && linkedGoal.target_amount > 0 && poolAmount < convertToBase(linkedGoal.target_amount, linkedGoal.currency || baseCurrency) ? 'border-amber-500/30' : 'border-emerald-500/20')}>
                  <CardContent className="p-4 space-y-1">
                    <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Pool funded</p>
                    {linkedGoal && linkedGoal.target_amount > 0 ? (() => {
                      const targetBase = convertToBase(linkedGoal.target_amount, linkedGoal.currency || baseCurrency);
                      return (
                        <>
                          <p className={cn('text-2xl font-black tabular-nums', poolAmount >= targetBase ? 'text-emerald-600' : 'text-amber-500')}>
                            {Math.min(100, Math.round((poolAmount / Math.max(1, targetBase)) * 100))}%
                          </p>
                          <p className="text-[10px] text-muted-foreground">
                            {poolAmount >= targetBase ? 'Fully funded 🎉' : `${fmt(targetBase - poolAmount)} to go`}
                          </p>
                        </>
                      );
                    })() : (
                      <>
                        <p className="text-2xl font-black tabular-nums text-muted-foreground">—</p>
                        <p className="text-[10px] text-muted-foreground">Set a goal target</p>
                      </>
                    )}
                  </CardContent>
                </Card>
                <Card className={cn(checklistDone === checklist.length ? 'border-emerald-500/20' : 'border-muted')}>
                  <CardContent className="p-4 space-y-1">
                    <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Readiness</p>
                    <p className={cn('text-2xl font-black tabular-nums', checklistDone === checklist.length ? 'text-emerald-600' : 'text-foreground')}>
                      {Math.round((checklistDone / Math.max(1, checklist.length)) * 100)}%
                    </p>
                    <p className="text-[10px] text-muted-foreground">{checklistDone} of {checklist.length} done</p>
                  </CardContent>
                </Card>
              </div>

              {/* Pre-trip bookings & linked expenses */}
              <TripTransactionsList
                trip={trip}
                goal={linkedGoal}
                tripTransactions={stats.tripTransactions}
                allTransactions={transactions}
                categories={categories}
                baseCurrency={baseCurrency}
              />

              {/* Total cost preview */}
              <Card>
                <CardContent className="p-4 sm:p-5 space-y-4">
                  <div className="flex items-center gap-2">
                    <TrendingDown className="w-4 h-4 text-muted-foreground" />
                    <p className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Estimated trip cost</p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-border">
                    <div className="pb-3 sm:pb-0 sm:pr-5">
                      <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground/70 mb-1.5">Travel pool</p>
                      <p className="text-2xl font-black tabular-nums text-sky-600">{fmt(poolAmount)}</p>
                    </div>
                    <div className="py-3 sm:py-0 sm:px-5">
                      <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground/70 mb-1.5">Fixed bills during trip</p>
                      <p className="text-2xl font-black tabular-nums text-red-500">{fmt(fixedBillsDuringTrip)}</p>
                      <p className="text-[10px] text-muted-foreground/70 mt-0.5">{tripWeeks.toFixed(1)} wks × {fmt(snapshot.weeklyFixedCosts)}/wk</p>
                    </div>
                    <div className="pt-3 sm:pt-0 sm:pl-5">
                      <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground/70 mb-1.5">Total trip cost</p>
                      <p className="text-2xl font-black tabular-nums text-foreground">{fmt(totalTripBudget)}</p>
                      <p className="text-[10px] text-emerald-600 mt-0.5">Saving ~{fmt(savedByNotEssentialFun)} vs normal</p>
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* Pre-trip checklist */}
              <Card>
                <CardContent className="p-4 sm:p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Check className="w-4 h-4 text-muted-foreground" />
                      <p className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Pre-trip checklist</p>
                    </div>
                    <Badge variant="secondary" className="text-[10px]">{checklistDone} / {checklist.length}</Badge>
                  </div>
                  <div className="space-y-1.5">
                    {checklist.map((item, idx) => (
                      <div key={idx} className="flex items-center gap-3 group">
                        <Checkbox checked={item.done} onCheckedChange={() => toggleChecklistItem(idx)} />
                        <span className={cn('flex-1 text-sm', item.done && 'line-through text-muted-foreground')}>
                          {item.label}
                        </span>
                        <Button
                          variant="ghost" size="icon"
                          className="h-7 w-7 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity"
                          onClick={() => removeChecklistItem(idx)}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    ))}
                  </div>
                  <div className="flex gap-2 pt-2 border-t border-border">
                    <Input
                      placeholder="Add checklist item…"
                      value={newChecklistItem}
                      onChange={(e) => setNewChecklistItem(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') addChecklistItem(); }}
                      className="flex-1 h-9 text-sm"
                    />
                    <Button size="sm" variant="outline" onClick={addChecklistItem} disabled={!newChecklistItem.trim()} className="h-9">
                      <Plus className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </>
          )}
        </>
      )}
    </>
  );
}
