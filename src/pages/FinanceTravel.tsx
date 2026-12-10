import { useMemo, useState, useEffect } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import {
  Plane,
  Calendar as CalendarIcon,
  Wallet,
  TrendingDown,
  Check,
  Trash2,
  Plus,
  Pencil,
  Receipt,
  History as HistoryIcon,
  Eye,
  Sparkles,
  Clock,
  Home as HomeIcon,
  X,
  Flame,
  Gauge,
  AlertTriangle,
  SlidersHorizontal,
  ArrowLeft,
  ArrowRight,
  Snowflake,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { format, differenceInCalendarDays, addDays, startOfWeek } from 'date-fns';
import { useFinanceData } from '@/hooks/useFinanceData';
import { useFinanceAssumptions } from '@/hooks/useFinanceAssumptions';
import { useFixedExpenses } from '@/hooks/useFixedExpenses';
import { useWeeklyBoosts } from '@/hooks/useWeeklyBoosts';
import { useWeekTypes } from '@/hooks/useWeekTypes';
import { useFinanceTrips, type FinanceTrip, type TripChecklistItem } from '@/hooks/useFinanceTrips';
import { useIsMobile } from '@/hooks/use-mobile';
import { computePolicySnapshot, computeWeekVariableSpend } from '@/lib/policyEngine';
import {
  buildTripNotesWithSchedule,
  computeTripPoolStats,
  computeTripPacingAdvice,
  getTripStatus,
  parseLocalDateOnly,
  parseTripScheduleMeta,
} from '@/lib/tripEngine';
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

function formatCompactDateSpan(start: Date | null, end: Date | null): string {
  if (!start) return 'Dates TBC';
  if (!end || start.getTime() === end.getTime()) return format(start, 'd MMM yyyy');
  if (start.getFullYear() === end.getFullYear() && start.getMonth() === end.getMonth()) {
    return `${format(start, 'd')} – ${format(end, 'd MMM yyyy')}`;
  }
  if (start.getFullYear() === end.getFullYear()) {
    return `${format(start, 'd MMM')} – ${format(end, 'd MMM yyyy')}`;
  }
  return `${format(start, 'd MMM yyyy')} – ${format(end, 'd MMM yyyy')}`;
}

export default function FinanceTravel() {
  const finance = useFinanceData();
  const navigate = useNavigate();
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
  const fmtSecondary = (n: number) =>
    isBaseGbp ? formatCurrency(n * gbpToAud, 'AUD') : formatCurrency(n * audToGbp, 'GBP');
  const secondaryLabel = isBaseGbp ? 'AUD' : 'GBP';
  const fxMultiplier = isBaseGbp ? gbpToAud : audToGbp;

  const wtMap = useMemo(() => weekTypeMap(), [weekTypeMap]);
  const snapshot = useMemo(() => {
    if (!assumptions) return null;
    return computePolicySnapshot(
      assumptions,
      finance.accounts,
      finance.transactions,
      finance.categories,
      finance.goals,
      finance.convertToBase,
      fixedExpensesMonthly,
      totalBoostThisWeek,
      wtMap,
      trips,
      fixedExpensesMonthlyAll,
    );
  }, [
    assumptions,
    finance.accounts,
    finance.transactions,
    finance.categories,
    finance.goals,
    finance.convertToBase,
    fixedExpensesMonthly,
    fixedExpensesMonthlyAll,
    totalBoostThisWeek,
    wtMap,
    trips,
  ]);

  // Partition trips using safe local calendar dates
  const pastTrips = useMemo(
    () =>
      trips
        .filter(t => getTripStatus(t) === 'past')
        .sort((a, b) => (b.end_date || '').localeCompare(a.end_date || '')),
    [trips],
  );
  const currentTrips = useMemo(
    () =>
      trips
        .filter(t => getTripStatus(t) !== 'past')
        .sort((a, b) => {
          const sa = getTripStatus(a) === 'active' ? 0 : 1;
          const sb = getTripStatus(b) === 'active' ? 0 : 1;
          if (sa !== sb) return sa - sb;
          return (a.start_date || '9999').localeCompare(b.start_date || '9999');
        }),
    [trips],
  );

  // Precompute summaries for past trips (to surface unsettled past trips immediately)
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
      setActiveTabId(
        active?.id ||
          upcoming?.id ||
          currentTrips[0]?.id ||
          unsettledPast?.id ||
          pastTrips[0]?.id ||
          null,
      );
    }
  }, [trips, currentTrips, pastTrips, pastTripSummaries, activeTabId, requestedTripId]);

  const handleNewTrip = async () => {
    const created = await createTrip(`Trip ${trips.length + 1}`);
    if (created) setActiveTabId(created.id);
  };

  if (finance.loading || assumptionsLoading || tripsLoading || !snapshot || !assumptions) {
    return (
      <div className="space-y-4 max-w-5xl mx-auto">
        <div className="h-8 w-44 rounded-lg bg-muted animate-pulse" />
        <div className="h-48 rounded-3xl bg-muted animate-pulse" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[1, 2, 3, 4].map(i => (
            <div key={i} className="h-24 rounded-2xl bg-muted animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  const selectedTrip =
    trips.find(t => t.id === activeTabId) || currentTrips[0] || pastTrips[0] || null;
  const isViewingPastTrip = selectedTrip ? getTripStatus(selectedTrip) === 'past' : false;

  return (
    <div className="space-y-5 max-w-5xl mx-auto pb-10">
      {/* ═══ HEADER ═══ */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-2xl bg-[#FF2EB8]/10 border border-[#FF2EB8]/20 flex items-center justify-center shrink-0">
            <Plane className="w-5 h-5 text-[#FF2EB8]" />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl sm:text-2xl font-black tracking-tight text-foreground">
              Trips
            </h1>
            <p className="text-muted-foreground text-xs sm:text-sm truncate">
              {currentTrips.length === 0 ? 'No upcoming trips' : `${currentTrips.length} active/upcoming`}
              {pastTrips.length > 0 && ` · ${pastTrips.length} past`}
              {snapshot.activeTrip && ` · Currently away on ${snapshot.activeTrip.name}`}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button asChild variant="outline" size="sm" className="rounded-xl h-9 text-xs font-semibold gap-1.5">
            <Link to="/travel">
              <ArrowLeft className="w-3.5 h-3.5" /> Overview
            </Link>
          </Button>
          <Button
            onClick={handleNewTrip}
            size="sm"
            className="rounded-xl h-9 text-xs font-bold gap-1.5 bg-[#FF2EB8] hover:bg-[#e622a3] text-white shadow-xs"
          >
            <Plus className="w-3.5 h-3.5" /> New trip
          </Button>
        </div>
      </div>

      {/* ═══ UNSETTLED PAST TRIP ALERT ═══ */}
      {hasUnsettledPastTrip && !isViewingPastTrip && (
        <div className="rounded-2xl border border-amber-300/90 bg-amber-50/80 dark:bg-amber-950/20 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shadow-2xs">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-xl bg-amber-500/15 flex items-center justify-center shrink-0">
              <Sparkles className="w-3.5 h-3.5 text-amber-600" />
            </div>
            <p className="text-xs sm:text-sm text-amber-950 dark:text-amber-100">
              You have a past holiday with <strong>unsettled card spend</strong> ready to deduct from its travel pool.
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="rounded-xl border-amber-400 bg-white text-amber-900 hover:bg-amber-100 text-xs font-bold h-8 px-3 shrink-0"
            onClick={() => {
              const target = pastTrips.find(t => pastTripSummaries.get(t.id)?.needsSettlement);
              if (target) setActiveTabId(target.id);
            }}
          >
            Review &amp; Settle →
          </Button>
        </div>
      )}

      {trips.length === 0 ? (
        <div className="relative overflow-hidden rounded-3xl p-8 sm:p-10 bg-gradient-to-br from-slate-900 via-sky-950 to-indigo-950 text-white text-center space-y-3 shadow-md">
          <div className="w-12 h-12 rounded-2xl bg-white/10 flex items-center justify-center mx-auto">
            <Plane className="w-6 h-6 text-sky-300" />
          </div>
          <h3 className="text-xl font-black tracking-tight">No trips yet</h3>
          <p className="text-xs sm:text-sm text-white/75 max-w-md mx-auto">
            Create a trip to set dates, link a money pool as your travel budget, and switch into Holiday Mode automatically when you depart.
          </p>
          <Button
            onClick={handleNewTrip}
            className="rounded-xl bg-white text-slate-900 hover:bg-slate-100 font-bold gap-1.5"
          >
            <Plus className="w-4 h-4" /> Create your first trip
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          {/* ═══ SLEEK TRIP SWITCHER PILLS ═══ */}
          {(currentTrips.length > 0 || isViewingPastTrip) && (
            <div className="flex items-center gap-2 overflow-x-auto pb-1 touch-scroll">
              {currentTrips.map(t => {
                const status = getTripStatus(t);
                const isSelected = selectedTrip?.id === t.id;
                const s = parseLocalDateOnly(t.start_date);
                const daysUntil =
                  status === 'upcoming' && s
                    ? Math.max(0, differenceInCalendarDays(s, new Date(new Date().setHours(0, 0, 0, 0))))
                    : null;

                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setActiveTabId(t.id)}
                    className={cn(
                      'inline-flex items-center gap-2 rounded-2xl px-3.5 py-2 text-xs font-bold whitespace-nowrap transition-all cursor-pointer border shrink-0',
                      isSelected
                        ? status === 'active'
                          ? 'bg-sky-600 text-white border-sky-600 shadow-xs'
                          : 'bg-slate-900 text-white border-slate-900 shadow-xs'
                        : 'bg-white dark:bg-card text-slate-700 dark:text-foreground border-slate-200/90 hover:border-slate-300 hover:bg-slate-50',
                    )}
                  >
                    {status === 'active' ? (
                      <span className="w-2 h-2 rounded-full bg-emerald-300 animate-pulse shrink-0" />
                    ) : (
                      <Plane
                        className={cn(
                          'w-3.5 h-3.5 shrink-0',
                          isSelected ? 'text-[#FF2EB8]' : 'text-slate-400',
                        )}
                      />
                    )}
                    <span>{t.name}</span>
                    {status === 'active' && (
                      <span
                        className={cn(
                          'rounded-full px-1.5 py-0 text-[10px] font-bold',
                          isSelected ? 'bg-white/20 text-white' : 'bg-sky-100 text-sky-700',
                        )}
                      >
                        Live
                      </span>
                    )}
                    {status === 'upcoming' && daysUntil !== null && (
                      <span
                        className={cn(
                          'rounded-full px-1.5 py-0 text-[10px] font-bold tabular-nums',
                          isSelected
                            ? 'bg-white/15 text-sky-200'
                            : daysUntil <= 10
                              ? 'bg-[#FF2EB8]/10 text-[#FF2EB8]'
                              : 'bg-slate-100 text-slate-500',
                        )}
                      >
                        {daysUntil === 0 ? 'Today' : `${daysUntil}d`}
                      </span>
                    )}
                    {status === 'undated' && (
                      <span
                        className={cn(
                          'rounded-full px-1.5 py-0 text-[10px] font-semibold',
                          isSelected ? 'bg-white/15 text-white/80' : 'bg-slate-100 text-slate-400',
                        )}
                      >
                        TBC
                      </span>
                    )}
                  </button>
                );
              })}

              {isViewingPastTrip && selectedTrip && (
                <button
                  type="button"
                  onClick={() => setActiveTabId(selectedTrip.id)}
                  className="inline-flex items-center gap-2 rounded-2xl px-3.5 py-2 text-xs font-bold whitespace-nowrap bg-emerald-700 text-white border border-emerald-700 shadow-xs shrink-0 cursor-pointer"
                >
                  <HistoryIcon className="w-3.5 h-3.5 text-emerald-200" />
                  <span>{selectedTrip.name}</span>
                  <span className="rounded-full bg-white/15 px-1.5 py-0 text-[10px]">Past</span>
                </button>
              )}
            </div>
          )}

          {/* ═══ SELECTED TRIP PANEL ═══ */}
          {selectedTrip && (
            <div className="space-y-4">
              <TripPanel
                trip={selectedTrip}
                allTrips={trips}
                isMobile={isMobile}
                onUpdate={(updates, silent) => updateTrip(selectedTrip.id, updates, silent)}
                onDelete={() => {
                  deleteTrip(selectedTrip.id);
                  setActiveTabId(null);
                }}
                onOpenHolidayHub={() => navigate('/')}
                goals={finance.goals}
                fixedExpensesMonthly={fixedExpensesMonthly}
                snapshot={snapshot}
                transactions={finance.transactions}
                categories={finance.categories}
                convertToBase={finance.convertToBase}
                fmt={fmt}
                fmtSecondary={fmtSecondary}
                fxMultiplier={fxMultiplier}
                baseCurrency={baseCurrency}
                secondaryLabel={secondaryLabel}
              />
            </div>
          )}
        </div>
      )}

      {/* ═══ PAST TRIPS PASSPORT DIRECTORY ═══ */}
      {pastTrips.length > 0 && (
        <Card className="rounded-2xl border-slate-200/90 shadow-2xs overflow-hidden">
          <button
            type="button"
            onClick={() => setShowPast(v => !v)}
            className="w-full flex items-center justify-between p-4 sm:px-5 text-left hover:bg-slate-50/70 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2.5">
              <div className="w-7 h-7 rounded-lg bg-slate-100 flex items-center justify-center">
                <HistoryIcon className="w-3.5 h-3.5 text-slate-600" />
              </div>
              <span className="text-sm font-black tracking-tight text-slate-900 dark:text-foreground">
                Past Trips ({pastTrips.length})
              </span>
              {hasUnsettledPastTrip && (
                <Badge className="bg-amber-100 text-amber-800 border-amber-300 text-[10px] hover:bg-amber-100">
                  Needs settle
                </Badge>
              )}
            </div>
            <span className="text-xs font-semibold text-slate-500 inline-flex items-center gap-1">
              {showPast ? (
                <>
                  Hide <ChevronUp className="w-3.5 h-3.5" />
                </>
              ) : (
                <>
                  Show <ChevronDown className="w-3.5 h-3.5" />
                </>
              )}
            </span>
          </button>

          {showPast && (
            <CardContent className="pt-0 px-4 sm:px-5 pb-4 space-y-2">
              {pastTrips.map(t => {
                const s = parseLocalDateOnly(t.start_date);
                const e = parseLocalDateOnly(t.end_date);
                const summary = pastTripSummaries.get(t.id);
                const isSelected = selectedTrip?.id === t.id;
                const linkedG = t.goal_id ? finance.goals.find(g => g.id === t.goal_id) : null;
                const archived = Boolean(linkedG && isGoalArchived(linkedG));

                return (
                  <div
                    key={t.id}
                    className={cn(
                      'flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3 rounded-xl border transition-all',
                      isSelected
                        ? 'border-emerald-400 bg-emerald-50/50 dark:bg-emerald-950/20'
                        : 'border-slate-200/80 hover:border-sky-300 hover:bg-slate-50/70',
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
                        <p className="text-sm font-bold text-slate-900 dark:text-foreground truncate">
                          {t.name}
                        </p>
                        {isSelected && (
                          <span className="rounded-full bg-emerald-100 text-emerald-700 px-2 py-0 text-[10px] font-bold">
                            Viewing
                          </span>
                        )}
                        {summary?.needsSettlement ? (
                          <span className="rounded-full bg-amber-100 text-amber-800 px-2 py-0 text-[10px] font-bold tabular-nums">
                            {fmt(summary.unsettledSpent)} unsettled
                          </span>
                        ) : archived ? (
                          <span className="rounded-full bg-slate-100 text-slate-500 px-2 py-0 text-[10px] font-semibold">
                            Archived
                          </span>
                        ) : (
                          <span className="rounded-full bg-emerald-50 text-emerald-700 px-2 py-0 text-[10px] font-bold">
                            Settled ✓
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                        {formatCompactDateSpan(s, e)}
                        {summary && ` · ${fmt(summary.totalSpent)} spent`}
                        {summary && summary.hasLinkedPool && ` (${fmt(summary.totalFundedBudget)} pool)`}
                      </p>
                    </button>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <Button
                        variant={isSelected ? 'secondary' : 'outline'}
                        size="sm"
                        className="rounded-xl text-xs font-semibold gap-1 h-8"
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
                        className="rounded-xl text-xs text-slate-400 hover:text-destructive h-8"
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
  onOpenHolidayHub: () => void;
  goals: ReturnType<typeof useFinanceData>['goals'];
  fixedExpensesMonthly: number;
  snapshot: NonNullable<ReturnType<typeof computePolicySnapshot>>;
  transactions: ReturnType<typeof useFinanceData>['transactions'];
  categories: ReturnType<typeof useFinanceData>['categories'];
  convertToBase: (amount: number, currency: string) => number;
  fmt: (n: number) => string;
  fmtSecondary: (n: number) => string;
  fxMultiplier: number;
  baseCurrency?: string;
  secondaryLabel?: string;
}

function TripPanel({
  trip,
  allTrips,
  isMobile,
  onUpdate,
  onDelete,
  onOpenHolidayHub,
  goals,
  fixedExpensesMonthly,
  snapshot,
  transactions,
  categories,
  convertToBase,
  fmt,
  fmtSecondary,
  fxMultiplier,
  baseCurrency = 'GBP',
  secondaryLabel = 'AUD',
}: TripPanelProps) {
  const [nameDraft, setNameDraft] = useState(trip.name);
  const [editingName, setEditingName] = useState(false);
  const [newChecklistItem, setNewChecklistItem] = useState('');
  const [selectedDayFilter, setSelectedDayFilter] = useState<Date | null>(null);
  const needsInitialSetup = !trip.start_date || !trip.end_date || !trip.goal_id;
  const [settingsOpen, setSettingsOpen] = useState(needsInitialSetup);

  useEffect(() => {
    setNameDraft(trip.name);
    setSelectedDayFilter(null);
    setSettingsOpen(!trip.start_date || !trip.end_date || !trip.goal_id);
  }, [trip.id]);

  useEffect(() => {
    setNameDraft(trip.name);
  }, [trip.name]);

  const tripStart = parseLocalDateOnly(trip.start_date);
  const tripEnd = parseLocalDateOnly(trip.end_date);
  const scheduleMeta = useMemo(() => parseTripScheduleMeta(trip.notes), [trip.notes]);
  const excludedDateSet = useMemo(() => new Set(scheduleMeta.excluded_dates), [scheduleMeta.excluded_dates]);

  const spanDates = useMemo(() => {
    if (!tripStart || !tripEnd || tripEnd < tripStart) return [] as Date[];
    const count = differenceInCalendarDays(tripEnd, tripStart) + 1;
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
    const nextNotes = buildTripNotesWithSchedule(
      trip.notes,
      {},
      { start_date: nextStart, end_date: nextEnd },
    );
    await onUpdate(
      {
        start_date: nextStart,
        end_date: nextEnd,
        notes: nextNotes,
      },
      true,
    );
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
    if (!nameDraft.trim() || nameDraft === trip.name) {
      setEditingName(false);
      return;
    }
    await onUpdate({ name: nameDraft.trim() }, true);
    setEditingName(false);
  };

  const handlePoolChange = async (goalId: string) => {
    await onUpdate({ goal_id: goalId === '__none__' ? null : goalId }, true);
    toast.success(goalId === '__none__' ? 'Pool unlinked' : 'Pool linked to trip');
  };

  const checklist = (trip.checklist?.length ? trip.checklist : DEFAULT_CHECKLIST) as TripChecklistItem[];

  const toggleChecklistItem = async (idx: number) => {
    const next = checklist.map((it, i) => (i === idx ? { ...it, done: !it.done } : it));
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
  const isUndated = stats.status === 'undated';

  const poolAmount = stats.totalFundedBudget;
  const poolSpent = stats.totalSpent;
  const poolRemaining = stats.poolRemainingClamped;
  const poolPctUsed = stats.pctUsed;
  const goalTargetBase = linkedGoal
    ? convertToBase(linkedGoal.target_amount || 0, linkedGoal.currency || baseCurrency)
    : 0;
  const fundedPct =
    linkedGoal && goalTargetBase > 0
      ? Math.min(100, Math.round((poolAmount / goalTargetBase) * 100))
      : linkedGoal && poolAmount > 0
        ? 100
        : 0;

  const fixedBillsDuringTrip = (fixedExpensesMonthly / 4.33) * tripWeeks;
  const totalTripBudget = poolAmount + fixedBillsDuringTrip;
  const perDayRemaining = stats.dailyBudgetForToday;
  const baselinePerDay = stats.dailyBudgetEven;
  const perDayDelta = perDayRemaining - baselinePerDay;
  const normalWeeklyBurn = snapshot.weeklyFixedCosts + (snapshot.weeklyEssentialBudget || 0);
  const fixedOnlyBurn = snapshot.weeklyFixedCosts;
  const savedByNotEssentialFun = (normalWeeklyBurn - fixedOnlyBurn) * tripWeeks;
  const checklistDone = checklist.filter(i => i.done).length;
  const checklistPct = Math.round((checklistDone / Math.max(1, checklist.length)) * 100);
  const isWinter = /winter|snow|ski|alps|iceland|lapland|chamonix|zermatt|xmas|christmas/i.test(trip.name);

  // Weekly backup remaining for active trip pacing advice
  const activePacingAdvice = useMemo(() => {
    if (!isActive) return null;
    const weekSpend = computeWeekVariableSpend(
      transactions,
      categories,
      startOfWeek(new Date(), { weekStartsOn: 1 }),
      allTrips,
      goals,
      convertToBase,
    );
    const weeklyBudgetTotal = (snapshot.weeklyEssentialBudget || 0) + (snapshot.weeklyFunBudget || 0);
    const weeklyBackupRemaining = Math.max(
      0,
      Math.round((weeklyBudgetTotal - weekSpend.totalSpent) * 100) / 100,
    );
    return computeTripPacingAdvice({ stats, weeklyBackupRemaining, fmt });
  }, [isActive, transactions, categories, allTrips, goals, convertToBase, snapshot, stats, fmt]);

  return (
    <>
      {/* ═══ 1. UNIFIED HERO BANNER (HERO-FIRST!) ═══ */}
      <div
        className={cn(
          'relative overflow-hidden rounded-3xl p-5 sm:p-7 text-white shadow-md',
          isActive
            ? stats.todayLeft < -0.005 || stats.overspentAmount > 0.01
              ? 'bg-gradient-to-br from-amber-500 via-orange-500 to-amber-600'
              : 'bg-gradient-to-br from-sky-500 via-sky-600 to-blue-700'
            : isPast
              ? 'bg-gradient-to-br from-slate-900 via-emerald-950 to-teal-950'
              : 'bg-gradient-to-br from-slate-900 via-sky-950 to-indigo-950',
        )}
      >
        {/* Subtle watermark */}
        <div className="pointer-events-none select-none absolute -top-8 -right-8 opacity-[0.1]">
          {isWinter ? (
            <Snowflake className="w-48 h-48 sm:w-56 sm:h-56" />
          ) : (
            <Plane className="w-48 h-48 sm:w-56 sm:h-56 rotate-12" />
          )}
        </div>
        {!isActive && (
          <div className="pointer-events-none absolute -bottom-20 -left-16 w-64 h-64 rounded-full bg-[#FF2EB8]/20 blur-3xl" />
        )}

        <div className="relative z-10 space-y-5">
          {/* Top Row: Title + Badges + Main Hero Figure */}
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="space-y-2 min-w-0 flex-1">
              {/* Status & schedule pills */}
              <div className="flex items-center gap-2 flex-wrap">
                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-widest',
                    isActive
                      ? 'bg-white/20 text-white'
                      : isPast
                        ? 'bg-emerald-500/80 text-white'
                        : 'bg-[#FF2EB8]/90 text-white',
                  )}
                >
                  {isActive && (
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-300 animate-pulse" />
                  )}
                  {isActive
                    ? `Live · Day ${stats.dayIndex} of ${stats.totalDays}`
                    : isPast
                      ? 'Completed Holiday'
                      : isUpcoming
                        ? stats.daysUntilTrip === 0
                          ? 'Departing Today'
                          : `In ${stats.daysUntilTrip} day${stats.daysUntilTrip === 1 ? '' : 's'}`
                        : 'Dates TBC'}
                </span>

                {linkedGoal && (
                  <span className="rounded-full bg-white/15 backdrop-blur-xs px-2.5 py-0.5 text-[10px] font-semibold text-white/95">
                    {linkedGoal.name}
                    {isGoalArchived(linkedGoal) ? ' (Archived)' : ''}
                  </span>
                )}

                {scheduleMeta.start_time && (
                  <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-medium text-sky-200 inline-flex items-center gap-1">
                    <Clock className="w-2.5 h-2.5" /> Leave {scheduleMeta.start_time}
                  </span>
                )}

                {scheduleMeta.end_time && (
                  <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-medium text-sky-200 inline-flex items-center gap-1">
                    <Clock className="w-2.5 h-2.5" /> Back {scheduleMeta.end_time}
                  </span>
                )}

                {stats.excludedDaysCount > 0 && (
                  <span className="rounded-full bg-amber-400/20 text-amber-200 px-2 py-0.5 text-[10px] font-semibold">
                    {stats.excludedDaysCount} home day{stats.excludedDaysCount === 1 ? '' : 's'} excluded
                  </span>
                )}
              </div>

              {/* Trip name + inline rename */}
              <div className="flex items-center gap-2 min-w-0">
                {editingName ? (
                  <div className="flex items-center gap-2 flex-wrap">
                    <Input
                      value={nameDraft}
                      onChange={e => setNameDraft(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') handleSaveName();
                        if (e.key === 'Escape') {
                          setNameDraft(trip.name);
                          setEditingName(false);
                        }
                      }}
                      autoFocus
                      className="h-9 text-base font-bold max-w-[260px] bg-white text-slate-900 border-0"
                    />
                    <Button
                      size="sm"
                      onClick={handleSaveName}
                      className="h-9 rounded-xl bg-white text-slate-900 hover:bg-slate-100 font-bold"
                    >
                      Save
                    </Button>
                  </div>
                ) : (
                  <>
                    <h2 className="text-2xl sm:text-4xl font-black tracking-tight leading-tight truncate">
                      {trip.name}
                    </h2>
                    <button
                      type="button"
                      onClick={() => setEditingName(true)}
                      title="Rename trip"
                      className="w-7 h-7 rounded-lg bg-white/10 hover:bg-white/20 flex items-center justify-center text-white/80 hover:text-white transition-colors shrink-0 cursor-pointer"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
              </div>

              {/* Dates & duration line */}
              <p className="text-xs sm:text-sm text-white/80 flex items-center gap-2 flex-wrap">
                <span className="inline-flex items-center gap-1.5">
                  <CalendarIcon className="w-3.5 h-3.5 text-sky-300" />
                  {formatCompactDateSpan(tripStart, tripEnd)}
                </span>
                {tripDays > 0 && (
                  <>
                    <span className="text-white/40">·</span>
                    <span className="font-semibold text-white">
                      {tripDays} {stats.excludedDaysCount > 0 ? 'away ' : ''}day{tripDays === 1 ? '' : 's'}
                    </span>
                    <span className="text-white/40">·</span>
                    <span className="text-white/75">{tripWeeks.toFixed(1)} wks</span>
                  </>
                )}
              </p>
            </div>

            {/* Right Main Figure */}
            <div className="sm:text-right shrink-0 flex sm:flex-col items-baseline sm:items-end justify-between sm:justify-start gap-1.5 pt-3 sm:pt-0 border-t sm:border-t-0 border-white/15">
              {isPast ? (
                <>
                  <span className="text-[10px] font-bold uppercase tracking-widest text-emerald-200/90">
                    Total Spent
                  </span>
                  <span className="text-4xl sm:text-5xl font-black tabular-nums leading-none">
                    {fmt(poolSpent)}
                  </span>
                  <span className="text-xs text-white/75 tabular-nums hidden sm:inline">
                    {fmtSecondary(poolSpent)}
                    {stats.preTripSpent > 0 && ` · ${fmt(stats.preTripSpent)} pre-trip`}
                  </span>
                </>
              ) : isActive ? (
                <>
                  <span className="text-[10px] font-bold uppercase tracking-widest text-white/80">
                    {linkedGoal ? 'Left Today' : 'Spent Today'}
                  </span>
                  <span className="text-4xl sm:text-5xl font-black tabular-nums leading-none">
                    {linkedGoal
                      ? stats.todayLeft < -0.005
                        ? `−${fmt(Math.abs(stats.todayLeft))}`
                        : fmt(stats.todayLeft)
                      : fmt(stats.spentToday)}
                  </span>
                  <span className="text-xs text-white/85 tabular-nums hidden sm:inline">
                    {linkedGoal
                      ? `of ${fmt(perDayRemaining)}/d · ${
                          stats.overspentAmount > 0
                            ? `−${fmt(stats.overspentAmount)} over pool`
                            : `${fmt(poolRemaining)} pool left`
                        }`
                      : `${fmt(poolSpent)} total spent`}
                  </span>
                </>
              ) : (
                <>
                  <span className="text-[10px] font-bold uppercase tracking-widest text-sky-200/90">
                    {linkedGoal ? 'Travel Pool Left' : 'Countdown'}
                  </span>
                  <span className="text-4xl sm:text-5xl font-black tabular-nums leading-none text-emerald-300">
                    {linkedGoal
                      ? stats.overspentAmount > 0
                        ? `−${fmt(stats.overspentAmount)}`
                        : fmt(poolRemaining)
                      : isUpcoming
                        ? `${stats.daysUntilTrip}d`
                        : '—'}
                  </span>
                  <span className="text-xs text-white/75 tabular-nums hidden sm:inline">
                    {linkedGoal
                      ? `${fmtSecondary(poolRemaining)} left${
                          baselinePerDay > 0 ? ` · ${fmt(baselinePerDay)}/day away` : ''
                        }`
                      : 'Link a pool below to set budget'}
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Progress Bar inside Hero (when linked pool exists) */}
          {linkedGoal && poolAmount > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs gap-2 flex-wrap tabular-nums">
                <span className="text-white/90 font-semibold">
                  {isUpcoming ? (
                    goalTargetBase > 0 ? (
                      <>
                        {fmt(poolAmount)} of {fmt(goalTargetBase)} funded{' '}
                        <span className="text-emerald-300 font-bold">({fundedPct}%)</span>
                      </>
                    ) : (
                      <>{fmt(poolAmount)} funded</>
                    )
                  ) : (
                    <>
                      {fmt(poolSpent)} spent of {fmt(poolAmount)} pool ({Math.round(poolPctUsed)}%)
                    </>
                  )}
                </span>
                <span className="text-sky-200 font-bold">
                  {isUpcoming && stats.preTripSpent > 0
                    ? `${fmt(stats.preTripSpent)} pre-trip · ${fmt(Math.max(0, stats.groundBudget))} ground`
                    : isUpcoming && baselinePerDay > 0
                      ? `${fmt(baselinePerDay)}/day on the ground`
                      : isActive
                        ? `${stats.daysRemaining}d left`
                        : stats.overspentAmount > 0
                          ? `${fmt(stats.overspentAmount)} over pool`
                          : `${fmt(poolRemaining)} left over`}
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-white/20 overflow-hidden">
                <div
                  className={cn(
                    'h-full rounded-full transition-all duration-500',
                    isUpcoming
                      ? fundedPct >= 100
                        ? 'bg-emerald-400'
                        : 'bg-gradient-to-r from-[#FF2EB8] to-sky-300'
                      : stats.overspentAmount > 0
                        ? 'bg-amber-300'
                        : 'bg-white',
                  )}
                  style={{
                    width: `${Math.min(100, Math.max(3, isUpcoming ? fundedPct : poolPctUsed))}%`,
                  }}
                />
              </div>
            </div>
          )}

          {/* Hero Action Footer */}
          <div className="pt-3.5 border-t border-white/15 flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 flex-wrap">
              <Button
                type="button"
                size="sm"
                onClick={() => setSettingsOpen(v => !v)}
                className={cn(
                  'rounded-xl h-8 px-3 text-xs font-bold gap-1.5 transition-all',
                  settingsOpen
                    ? 'bg-white text-slate-900 hover:bg-slate-100'
                    : 'bg-white/15 hover:bg-white/25 text-white border border-white/20',
                )}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                {settingsOpen ? 'Hide Schedule & Pool' : 'Schedule & Pool'}
              </Button>

              {isActive && (
                <Button
                  type="button"
                  size="sm"
                  onClick={onOpenHolidayHub}
                  className="rounded-xl h-8 px-3 text-xs font-bold gap-1.5 bg-white text-sky-700 hover:bg-sky-50 shadow-xs"
                >
                  <Plane className="w-3.5 h-3.5" /> Holiday Hub
                </Button>
              )}

              <LogTripExpenseDialog
                tripId={trip.id}
                tripName={trip.name}
                categories={categories}
                trigger={
                  <Button
                    type="button"
                    size="sm"
                    className="rounded-xl h-8 px-3 text-xs font-bold gap-1.5 bg-white/15 hover:bg-white/25 text-white border border-white/20"
                  >
                    <Plus className="w-3.5 h-3.5" /> Log Expense
                  </Button>
                }
              />

              {(isActive || isPast) && (
                <BulkReconcileDialog
                  tripId={trip.id}
                  tripName={trip.name}
                  tripStart={trip.start_date}
                  tripEnd={trip.end_date}
                  trigger={
                    <Button
                      type="button"
                      size="sm"
                      className="rounded-xl h-8 px-3 text-xs font-semibold gap-1.5 bg-white/10 hover:bg-white/20 text-white/90 border border-white/15"
                    >
                      <Receipt className="w-3.5 h-3.5" /> Bulk Paste
                    </Button>
                  }
                />
              )}
            </div>

            <AlertDialog>
              <AlertDialogTrigger asChild>
                <button
                  type="button"
                  title="Delete trip"
                  className="h-8 px-2.5 rounded-xl bg-white/5 hover:bg-rose-500/30 text-white/70 hover:text-white text-xs font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Delete</span>
                </button>
              </AlertDialogTrigger>
              <AlertDialogContent className="rounded-2xl">
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete &ldquo;{trip.name}&rdquo;?</AlertDialogTitle>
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
        </div>
      </div>

      {/* ═══ 2. COLLAPSIBLE SCHEDULE & POOL DRAWER ═══ */}
      {settingsOpen && (
        <Card className="rounded-2xl border-slate-200/90 shadow-2xs overflow-hidden">
          <div className="px-4 sm:px-5 py-2.5 border-b border-slate-100 bg-slate-50/70 flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-widest text-slate-500 flex items-center gap-1.5">
              <SlidersHorizontal className="w-3.5 h-3.5 text-sky-500" />
              Trip Schedule &amp; Pool Setup
            </span>
            {!isUndated && (
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                className="text-xs font-bold text-sky-600 hover:text-sky-800 cursor-pointer"
              >
                Done
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-slate-100">
            {/* Schedule column */}
            <div className="p-4 sm:p-5 space-y-3">
              <div className="flex items-center gap-2">
                <div className="w-6 h-6 rounded-lg bg-sky-500/10 flex items-center justify-center">
                  <CalendarIcon className="w-3.5 h-3.5 text-sky-600" />
                </div>
                <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
                  Dates, Times &amp; Home Days
                </p>
              </div>

              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    className={cn(
                      'justify-start text-left font-semibold w-full h-10 rounded-xl text-xs sm:text-sm',
                      !tripRange && 'text-muted-foreground font-normal',
                    )}
                  >
                    <CalendarIcon className="mr-2 h-4 w-4 text-muted-foreground shrink-0" />
                    {tripRange?.from ? (
                      tripRange.to ? (
                        <span className="tabular-nums truncate">
                          {format(tripRange.from, 'LLL d, y')} → {format(tripRange.to, 'LLL d, y')}
                        </span>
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
                    className="p-3 pointer-events-auto"
                  />
                </PopoverContent>
              </Popover>

              {tripStart && tripEnd && (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <label className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                        <Clock className="w-3 h-3 text-sky-500" /> Leave time
                      </label>
                      <div className="relative flex items-center">
                        <Input
                          type="time"
                          value={scheduleMeta.start_time || ''}
                          onChange={e => handleTimeChange('start_time', e.target.value)}
                          className="h-9 rounded-xl text-xs font-semibold tabular-nums pr-7"
                        />
                        {scheduleMeta.start_time && (
                          <button
                            type="button"
                            onClick={() => handleTimeChange('start_time', '')}
                            title="Clear leave time"
                            className="absolute right-2 text-muted-foreground hover:text-foreground cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                        <Clock className="w-3 h-3 text-sky-500" /> Return time
                      </label>
                      <div className="relative flex items-center">
                        <Input
                          type="time"
                          value={scheduleMeta.end_time || ''}
                          onChange={e => handleTimeChange('end_time', e.target.value)}
                          className="h-9 rounded-xl text-xs font-semibold tabular-nums pr-7"
                        />
                        {scheduleMeta.end_time && (
                          <button
                            type="button"
                            onClick={() => handleTimeChange('end_time', '')}
                            title="Clear return time"
                            className="absolute right-2 text-muted-foreground hover:text-foreground cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {spanDates.length > 1 && (
                    <div className="space-y-2 pt-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <Popover>
                          <PopoverTrigger asChild>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-8 rounded-xl text-xs font-semibold gap-1.5 border-dashed"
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
                          <PopoverContent className="w-[300px] sm:w-[340px] p-3.5 space-y-3 rounded-2xl" align="start">
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <p className="text-xs font-bold text-foreground">Days back home</p>
                                <p className="text-[11px] text-muted-foreground leading-snug mt-0.5">
                                  Tap any days you&apos;re home — they stay in your normal weekly budget and won&apos;t count as trip days.
                                </p>
                              </div>
                              {scheduleMeta.excluded_dates.length > 0 && (
                                <button
                                  type="button"
                                  onClick={handleClearExcludedDates}
                                  className="text-[11px] font-semibold text-sky-600 hover:underline shrink-0 cursor-pointer"
                                >
                                  Clear
                                </button>
                              )}
                            </div>

                            <div className="grid grid-cols-4 sm:grid-cols-5 gap-1.5 max-h-[240px] overflow-y-auto pr-0.5">
                              {spanDates.map(d => {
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
                                        : 'border-border bg-card hover:border-sky-400 hover:bg-sky-50/50 text-foreground',
                                    )}
                                  >
                                    <span className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground leading-none">
                                      {format(d, 'EEE')}
                                    </span>
                                    <span
                                      className={cn(
                                        'text-xs font-bold tabular-nums leading-tight mt-0.5',
                                        isExcluded && 'line-through',
                                      )}
                                    >
                                      {format(d, 'd MMM')}
                                    </span>
                                    <span
                                      className={cn(
                                        'text-[8px] font-bold uppercase tracking-wider mt-0.5 leading-none',
                                        isExcluded ? 'text-amber-700' : 'text-sky-600',
                                      )}
                                    >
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
                            className="text-[11px] font-medium text-muted-foreground hover:text-foreground cursor-pointer"
                          >
                            Reset home days
                          </button>
                        )}
                      </div>

                      {scheduleMeta.excluded_dates.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {scheduleMeta.excluded_dates.map(key => {
                            const d = parseLocalDateOnly(key);
                            return (
                              <span
                                key={key}
                                className="inline-flex items-center gap-1 rounded-full border border-dashed border-amber-400/70 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold text-amber-800"
                              >
                                {d ? format(d, 'EEE d MMM') : key}
                                <button
                                  type="button"
                                  onClick={() => handleToggleExcludedDate(key)}
                                  className="hover:text-foreground ml-0.5 cursor-pointer"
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

                  {(scheduleMeta.start_time || scheduleMeta.end_time) && (
                    <p className="text-[11px] text-muted-foreground leading-snug">
                      {scheduleMeta.start_time &&
                        `Before ${scheduleMeta.start_time} on ${format(tripStart, 'EEE d MMM')}`}
                      {scheduleMeta.start_time && scheduleMeta.end_time && ' and '}
                      {scheduleMeta.end_time &&
                        `after ${scheduleMeta.end_time} on ${format(tripEnd, 'EEE d MMM')}`}{' '}
                      stays in your normal weekly budget.
                    </p>
                  )}
                </>
              )}
            </div>

            {/* Pool linkage column */}
            <div className="p-4 sm:p-5 space-y-3">
              <div className="flex items-center gap-2">
                <div className="w-6 h-6 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                  <Wallet className="w-3.5 h-3.5 text-emerald-600" />
                </div>
                <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
                  Linked Travel Pool
                </p>
              </div>
              <Select value={trip.goal_id || '__none__'} onValueChange={handlePoolChange}>
                <SelectTrigger className="w-full h-10 rounded-xl font-semibold text-xs sm:text-sm">
                  <SelectValue placeholder="Link a money pool…" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">No pool linked</SelectItem>
                  {goals
                    .filter(g => !isGoalArchived(g) || g.id === trip.goal_id)
                    .map(g => (
                      <SelectItem key={g.id} value={g.id}>
                        {g.name}
                        {isGoalArchived(g) ? ' (Archived)' : ''} —{' '}
                        {fmt(convertToBase(g.assigned_amount || 0, g.currency || baseCurrency))}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                Pick a money pool from your Pools page — card spend during your trip dates automatically deducts from it instead of your weekly allowance.
              </p>
            </div>
          </div>
        </Card>
      )}

      {/* ═══ 3. ACTIVE TRIP PACING ADVISOR ═══ */}
      {isActive && activePacingAdvice && (() => {
        const styles = {
          celebrate: { wrapper: 'border-fuchsia-200/90 bg-fuchsia-50/75', badge: 'bg-fuchsia-600 text-white', Icon: Sparkles },
          good: { wrapper: 'border-emerald-200/90 bg-emerald-50/75', badge: 'bg-emerald-600 text-white', Icon: TrendingDown },
          neutral: { wrapper: 'border-sky-200/90 bg-sky-50/75', badge: 'bg-sky-600 text-white', Icon: Gauge },
          caution: { wrapper: 'border-amber-200/90 bg-amber-50/80', badge: 'bg-amber-500 text-white', Icon: Flame },
          warn: { wrapper: 'border-orange-300/90 bg-orange-50/85', badge: 'bg-orange-600 text-white', Icon: AlertTriangle },
          danger: { wrapper: 'border-rose-300/90 bg-rose-50/85', badge: 'bg-rose-600 text-white', Icon: AlertTriangle },
        }[activePacingAdvice.tone];
        const AdviceIcon = styles.Icon;
        return (
          <div className={cn('rounded-2xl border p-3.5 sm:p-4 flex items-start gap-3 shadow-2xs', styles.wrapper)}>
            <AdviceIcon className="w-4 h-4 mt-0.5 shrink-0 text-foreground/80" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className={cn('rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider shrink-0', styles.badge)}>
                  {activePacingAdvice.badge}
                </span>
                <p className="text-xs sm:text-sm font-extrabold text-foreground leading-snug">
                  {activePacingAdvice.headline}
                </p>
              </div>
              <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                {activePacingAdvice.message}
              </p>
            </div>
          </div>
        );
      })()}

      {/* ═══ 4. SETTLEMENT / ARCHIVE CARD ═══ */}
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
          {/* ═══ UPCOMING TRIP VIEW ═══ */}
          {isUpcoming && (
            <>
              {/* 4-KPI Bento Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-2xl border border-slate-200/90 bg-white dark:bg-card p-4 shadow-2xs flex flex-col justify-between">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Spend / Day
                  </span>
                  <p className="text-2xl font-black tabular-nums text-emerald-600 mt-1">
                    {poolAmount > 0 ? fmt(baselinePerDay) : '—'}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    Ground pool ÷ {tripDays}d
                  </p>
                </div>

                <div className="rounded-2xl border border-slate-200/90 bg-white dark:bg-card p-4 shadow-2xs flex flex-col justify-between">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Daily ({secondaryLabel})
                  </span>
                  <p className="text-2xl font-black tabular-nums text-sky-600 mt-1">
                    {poolAmount > 0 ? fmtSecondary(baselinePerDay) : '—'}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                    At {fxMultiplier.toFixed(2)} {baseCurrency}→{secondaryLabel}
                  </p>
                </div>

                <div className="rounded-2xl border border-slate-200/90 bg-white dark:bg-card p-4 shadow-2xs flex flex-col justify-between">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Pool Funded
                  </span>
                  {linkedGoal && goalTargetBase > 0 ? (
                    <>
                      <p
                        className={cn(
                          'text-2xl font-black tabular-nums mt-1',
                          poolAmount >= goalTargetBase ? 'text-emerald-600' : 'text-amber-500',
                        )}
                      >
                        {fundedPct}%
                      </p>
                      <p className="text-[11px] text-slate-500 mt-1 tabular-nums truncate">
                        {poolAmount >= goalTargetBase
                          ? 'Fully funded 🎉'
                          : `${fmt(goalTargetBase - poolAmount)} to go`}
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="text-2xl font-black tabular-nums text-slate-400 mt-1">—</p>
                      <p className="text-[11px] text-slate-500 mt-1">Set a pool target</p>
                    </>
                  )}
                </div>

                <div className="rounded-2xl border border-slate-200/90 bg-white dark:bg-card p-4 shadow-2xs flex flex-col justify-between">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Readiness
                  </span>
                  <p
                    className={cn(
                      'text-2xl font-black tabular-nums mt-1',
                      checklistDone === checklist.length ? 'text-emerald-600' : 'text-slate-900 dark:text-foreground',
                    )}
                  >
                    {checklistPct}%
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    {checklistDone} of {checklist.length} done
                  </p>
                </div>
              </div>

              {/* 2-Column Main Content: Pre-Trip Bookings + Cost Preview | Checklist */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                <div className="lg:col-span-7 space-y-4">
                  <TripTransactionsList
                    trip={trip}
                    goal={linkedGoal}
                    tripTransactions={stats.tripTransactions}
                    allTransactions={transactions}
                    categories={categories}
                    baseCurrency={baseCurrency}
                    className="rounded-2xl border-slate-200/90 shadow-2xs"
                  />

                  {/* Estimated Trip Cost */}
                  <Card className="rounded-2xl border-slate-200/90 shadow-2xs">
                    <CardContent className="p-4 sm:p-5 space-y-3.5">
                      <div className="flex items-center gap-2">
                        <TrendingDown className="w-4 h-4 text-sky-500" />
                        <p className="text-[11px] font-bold uppercase tracking-widest text-slate-500">
                          Estimated Trip Cost
                        </p>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-slate-100">
                        <div className="pb-3 sm:pb-0 sm:pr-4">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                            Travel Pool
                          </p>
                          <p className="text-xl font-black tabular-nums text-sky-600">{fmt(poolAmount)}</p>
                        </div>
                        <div className="py-3 sm:py-0 sm:px-4">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                            Fixed Bills
                          </p>
                          <p className="text-xl font-black tabular-nums text-rose-500">
                            {fmt(fixedBillsDuringTrip)}
                          </p>
                          <p className="text-[10px] text-slate-400 mt-0.5 tabular-nums">
                            {tripWeeks.toFixed(1)} wks × {fmt(snapshot.weeklyFixedCosts)}/wk
                          </p>
                        </div>
                        <div className="pt-3 sm:pt-0 sm:pl-4">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                            Total Cost
                          </p>
                          <p className="text-xl font-black tabular-nums text-slate-900 dark:text-foreground">
                            {fmt(totalTripBudget)}
                          </p>
                          <p className="text-[10px] text-emerald-600 font-semibold mt-0.5 tabular-nums">
                            Saving ~{fmt(savedByNotEssentialFun)} vs home
                          </p>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                </div>

                {/* Right: Pre-trip Checklist */}
                <Card className="lg:col-span-5 rounded-2xl border-slate-200/90 shadow-2xs">
                  <CardContent className="p-4 sm:p-5 space-y-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="w-4 h-4 text-[#FF2EB8]" />
                        <p className="text-[11px] font-bold uppercase tracking-widest text-slate-500">
                          Pre-Trip Checklist
                        </p>
                      </div>
                      <Badge
                        variant="secondary"
                        className={cn(
                          'text-[10px] font-bold',
                          checklistDone === checklist.length
                            ? 'bg-emerald-100 text-emerald-700'
                            : 'bg-slate-100 text-slate-600',
                        )}
                      >
                        {checklistDone}/{checklist.length}
                      </Badge>
                    </div>

                    <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                      <div
                        className={cn(
                          'h-full rounded-full transition-all',
                          checklistDone === checklist.length ? 'bg-emerald-500' : 'bg-[#FF2EB8]',
                        )}
                        style={{ width: `${checklistPct}%` }}
                      />
                    </div>

                    <div className="space-y-1">
                      {checklist.map((item, idx) => (
                        <div
                          key={idx}
                          className="flex items-center gap-2.5 group rounded-xl px-2 py-1.5 hover:bg-slate-50 transition-colors"
                        >
                          <Checkbox
                            checked={item.done}
                            onCheckedChange={() => toggleChecklistItem(idx)}
                          />
                          <button
                            type="button"
                            onClick={() => toggleChecklistItem(idx)}
                            className={cn(
                              'flex-1 text-left text-xs sm:text-sm cursor-pointer',
                              item.done && 'line-through text-muted-foreground',
                            )}
                          >
                            {item.label}
                          </button>
                          <button
                            type="button"
                            onClick={() => removeChecklistItem(idx)}
                            className="h-6 w-6 rounded-lg flex items-center justify-center text-slate-400 hover:text-destructive sm:opacity-0 sm:group-hover:opacity-100 transition-opacity cursor-pointer"
                            title="Remove item"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>

                    <div className="flex gap-2 pt-2 border-t border-slate-100">
                      <Input
                        placeholder="Add prep task…"
                        value={newChecklistItem}
                        onChange={e => setNewChecklistItem(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === 'Enter') addChecklistItem();
                        }}
                        className="flex-1 h-9 rounded-xl text-xs"
                      />
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={addChecklistItem}
                        disabled={!newChecklistItem.trim()}
                        className="h-9 rounded-xl px-3"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              </div>
            </>
          )}

          {/* ═══ ACTIVE TRIP VIEW ═══ */}
          {isActive && (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-2xl border border-slate-200/90 bg-white dark:bg-card p-4 shadow-2xs">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Progress
                  </span>
                  <p className="text-2xl font-black tabular-nums text-slate-900 dark:text-foreground mt-1">
                    Day {stats.dayIndex}
                    <span className="text-sm font-semibold text-slate-400">/{stats.totalDays}</span>
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">{stats.daysRemaining}d left</p>
                </div>

                <div className="rounded-2xl border border-slate-200/90 bg-white dark:bg-card p-4 shadow-2xs">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Spent Today
                  </span>
                  <p className="text-2xl font-black tabular-nums text-slate-900 dark:text-foreground mt-1">
                    {fmt(stats.spentToday)}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                    Target {fmt(perDayRemaining)}/d
                    {Math.abs(perDayDelta) > 0.5 && (
                      <span className={cn('ml-1 font-semibold', perDayDelta > 0 ? 'text-emerald-600' : 'text-amber-600')}>
                        ({perDayDelta > 0 ? '+' : ''}{fmt(perDayDelta)})
                      </span>
                    )}
                  </p>
                </div>

                <div className="rounded-2xl border border-slate-200/90 bg-white dark:bg-card p-4 shadow-2xs">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Daily Burn
                  </span>
                  <p className="text-2xl font-black tabular-nums text-sky-600 mt-1">
                    {fmt(stats.dailyBurnRate)}
                    <span className="text-xs font-semibold text-slate-400">/d</span>
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                    Plan {fmt(baselinePerDay)}/d
                  </p>
                </div>

                <div className="rounded-2xl border border-slate-200/90 bg-white dark:bg-card p-4 shadow-2xs">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Projected End
                  </span>
                  <p
                    className={cn(
                      'text-2xl font-black tabular-nums mt-1',
                      stats.projectedTotalEnd > poolAmount && linkedGoal
                        ? 'text-amber-600'
                        : 'text-emerald-600',
                    )}
                  >
                    {fmt(stats.projectedTotalEnd)}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                    {linkedGoal ? `vs ${fmt(poolAmount)} pool` : 'At current pace'}
                  </p>
                </div>
              </div>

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
                className="rounded-2xl border-slate-200/90 shadow-2xs"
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
                className="rounded-2xl border-slate-200/90 shadow-2xs"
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
                className="rounded-2xl border-slate-200/90 shadow-2xs"
              />
            </>
          )}

          {/* ═══ PAST TRIP VIEW ═══ */}
          {isPast && (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-2xl border border-slate-200/90 bg-white dark:bg-card p-4 shadow-2xs">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Holiday Spend
                  </span>
                  <p className="text-2xl font-black tabular-nums text-sky-600 mt-1">
                    {fmt(poolSpent)}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    {stats.tripTransactions.length} transactions
                  </p>
                </div>

                <div className="rounded-2xl border border-slate-200/90 bg-white dark:bg-card p-4 shadow-2xs">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Daily Avg (Away)
                  </span>
                  <p className="text-2xl font-black tabular-nums text-slate-900 dark:text-foreground mt-1">
                    {fmt(stats.onTripSpent / Math.max(1, tripDays))}
                    <span className="text-xs font-semibold text-slate-400">/d</span>
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">Over {tripDays} away days</p>
                </div>

                <div className="rounded-2xl border border-slate-200/90 bg-white dark:bg-card p-4 shadow-2xs">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Fixed Bills
                  </span>
                  <p className="text-2xl font-black tabular-nums text-rose-500 mt-1">
                    {fmt(fixedBillsDuringTrip)}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                    {tripWeeks.toFixed(1)} wks × {fmt(snapshot.weeklyFixedCosts)}/wk
                  </p>
                </div>

                <div className="rounded-2xl border border-slate-200/90 bg-white dark:bg-card p-4 shadow-2xs">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    {stats.overspentAmount > 0 ? 'Over Pool By' : 'Pool Left Over'}
                  </span>
                  <p
                    className={cn(
                      'text-2xl font-black tabular-nums mt-1',
                      stats.overspentAmount > 0 ? 'text-amber-600' : 'text-emerald-600',
                    )}
                  >
                    {linkedGoal
                      ? fmt(stats.overspentAmount > 0 ? stats.overspentAmount : poolRemaining)
                      : '—'}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    {linkedGoal ? (stats.needsSettlement ? 'Unsettled' : 'Settled ✓') : 'No pool linked'}
                  </p>
                </div>
              </div>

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
                className="rounded-2xl border-slate-200/90 shadow-2xs"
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
                className="rounded-2xl border-slate-200/90 shadow-2xs"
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
                className="rounded-2xl border-slate-200/90 shadow-2xs"
              />
            </>
          )}
        </>
      )}
    </>
  );
}
