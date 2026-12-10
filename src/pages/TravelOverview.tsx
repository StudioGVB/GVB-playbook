import { useState, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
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
  Calendar,
  Plus,
  ArrowRight,
  Sparkles,
  Wallet,
  CheckCircle2,
  AlertTriangle,
  Compass,
  Palmtree,
  Snowflake,
  Mountain,
  Building2,
  Car,
  Trash2,
  StickyNote,
  History,
  Clock,
  Check,
  Link2,
} from 'lucide-react';
import { useFinanceTrips, type FinanceTrip } from '@/hooks/useFinanceTrips';
import { useFinanceData } from '@/hooks/useFinanceData';
import {
  computeTripPoolStats,
  getTripStatus,
  parseLocalDateOnly,
  parseTripScheduleMeta,
  type TripPoolStats,
} from '@/lib/tripEngine';
import { isGoalArchived } from '@/lib/goalArchive';
import { formatCurrency } from '@/lib/financeUtils';
import { deduplicateTransactions } from '@/lib/deduplication';
import { cn } from '@/lib/utils';
import { format, differenceInCalendarDays } from 'date-fns';
import { toast } from 'sonner';

type WishlistVibe = 'city' | 'beach' | 'snow' | 'nature' | 'roadtrip';

interface WishlistIdea {
  id: string;
  destination: string;
  vibe: WishlistVibe;
  estBudget?: number | null;
  season?: string;
}

const VIBE_META: Record<
  WishlistVibe,
  { label: string; badgeClass: string; Icon: typeof Building2 }
> = {
  city: {
    label: 'City',
    badgeClass: 'bg-indigo-50 text-indigo-700 border-indigo-200/80',
    Icon: Building2,
  },
  beach: {
    label: 'Beach',
    badgeClass: 'bg-sky-50 text-sky-700 border-sky-200/80',
    Icon: Palmtree,
  },
  snow: {
    label: 'Snow',
    badgeClass: 'bg-cyan-50 text-cyan-700 border-cyan-200/80',
    Icon: Snowflake,
  },
  nature: {
    label: 'Nature',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200/80',
    Icon: Mountain,
  },
  roadtrip: {
    label: 'Road Trip',
    badgeClass: 'bg-amber-50 text-amber-700 border-amber-200/80',
    Icon: Car,
  },
};

const WISHLIST_STORAGE_KEY = 'gvb_travel_wishlist_v1';

function loadWishlist(): WishlistIdea[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(WISHLIST_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export default function TravelOverview() {
  const navigate = useNavigate();
  const { trips, loading: tripsLoading, createTrip, updateTrip } = useFinanceTrips();
  const finance = useFinanceData();

  const baseCurrency = finance.settings?.base_currency || 'GBP';
  const fmt = (n: number) => formatCurrency(n, baseCurrency);

  // Plan Trip modal state
  const [planOpen, setPlanOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [quickName, setQuickName] = useState('');
  const [quickStart, setQuickStart] = useState('');
  const [quickEnd, setQuickEnd] = useState('');
  const [quickGoalId, setQuickGoalId] = useState<string>('__none__');
  const [quickNotes, setQuickNotes] = useState('');
  const [pendingWishlistId, setPendingWishlistId] = useState<string | null>(null);

  // Wishlist & Scratchpad state
  const [ideasTab, setIdeasTab] = useState<'wishlist' | 'notes'>('wishlist');
  const [wishlist, setWishlist] = useState<WishlistIdea[]>(loadWishlist);
  const [ideaDest, setIdeaDest] = useState('');
  const [ideaVibe, setIdeaVibe] = useState<WishlistVibe>('city');
  const [ideaBudget, setIdeaBudget] = useState('');
  const [ideaSeason, setIdeaSeason] = useState('');
  const [scratchpad, setScratchpad] = useState(() =>
    typeof window !== 'undefined' ? localStorage.getItem('travel-scratchpad') || '' : '',
  );

  const today = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }, []);
  const currentYear = today.getFullYear();

  const dedupedTransactions = useMemo(
    () => deduplicateTransactions(finance.transactions).cleaned,
    [finance.transactions],
  );

  const goalById = useMemo(
    () => new Map(finance.goals.map(g => [g.id, g])),
    [finance.goals],
  );

  const availablePools = useMemo(
    () =>
      finance.goals.filter(
        g =>
          !isGoalArchived(g) &&
          !(g as any).is_stash &&
          !(g as any).is_emergency &&
          !/stash|emergency/i.test(g.name || ''),
      ),
    [finance.goals],
  );

  // Precompute unified TripPoolStats for every trip once
  const tripCards = useMemo(() => {
    return trips.map(trip => {
      const goal = trip.goal_id ? goalById.get(trip.goal_id) || null : null;
      const stats = computeTripPoolStats({
        trip,
        goal,
        transactions: dedupedTransactions,
        allTrips: trips,
        convertToBase: finance.convertToBase,
      });
      const checklist = Array.isArray(trip.checklist) ? trip.checklist : [];
      const checklistDone = checklist.filter(i => i.done).length;
      const checklistTotal = checklist.length;
      const goalTargetBase = goal
        ? finance.convertToBase(goal.target_amount || 0, goal.currency || baseCurrency)
        : 0;
      const fundedPct =
        goal && goalTargetBase > 0
          ? Math.min(100, Math.round((stats.totalFundedBudget / goalTargetBase) * 100))
          : goal && stats.totalFundedBudget > 0
            ? 100
            : 0;
      const userNotes = parseTripScheduleMeta(trip.notes).user_notes.trim();

      return {
        trip,
        goal,
        stats,
        status: getTripStatus(trip),
        checklistDone,
        checklistTotal,
        goalTargetBase,
        fundedPct,
        userNotes,
      };
    });
  }, [trips, goalById, dedupedTransactions, finance.convertToBase, baseCurrency]);

  const activeCard = useMemo(
    () => tripCards.find(c => c.status === 'active') || null,
    [tripCards],
  );

  const upcomingCards = useMemo(
    () =>
      tripCards
        .filter(c => c.status === 'upcoming' || c.status === 'undated')
        .sort((a, b) => (a.trip.start_date || '9999').localeCompare(b.trip.start_date || '9999')),
    [tripCards],
  );

  const pastCards = useMemo(
    () =>
      tripCards
        .filter(c => c.status === 'past')
        .sort((a, b) => (b.trip.end_date || '').localeCompare(a.trip.end_date || '')),
    [tripCards],
  );

  const nextCard = upcomingCards.find(c => c.status === 'upcoming') || upcomingCards[0] || null;
  const heroCard = activeCard || nextCard;

  // Snapshot KPIs
  const kpis = useMemo(() => {
    const activeAndUpcoming = activeCard ? [activeCard, ...upcomingCards] : upcomingCards;

    // Deduplicate by goal.id so shared pools aren't double-counted
    const seenGoals = new Set<string>();
    let totalSavedBase = 0;
    let totalTargetBase = 0;
    for (const c of activeAndUpcoming) {
      if (c.goal && !seenGoals.has(c.goal.id)) {
        seenGoals.add(c.goal.id);
        totalSavedBase += c.stats.totalFundedBudget;
        totalTargetBase += c.goalTargetBase > 0 ? c.goalTargetBase : c.stats.totalFundedBudget;
      }
    }

    const totalDaysAhead = activeAndUpcoming.reduce((sum, c) => {
      if (c.status === 'active') return sum + c.stats.daysRemaining;
      if (c.status === 'upcoming') return sum + c.stats.totalDays;
      return sum;
    }, 0);

    // Total spent on trips in current calendar year (past + active + pre-trip bookings)
    let spentThisYear = 0;
    let txCountThisYear = 0;
    for (const c of tripCards) {
      const endYear = parseLocalDateOnly(c.trip.end_date)?.getFullYear();
      const startYear = parseLocalDateOnly(c.trip.start_date)?.getFullYear();
      if (endYear === currentYear || startYear === currentYear) {
        spentThisYear += Math.max(0, c.stats.totalSpent);
        txCountThisYear += c.stats.tripTransactions.length;
      }
    }

    // Actionable attention item (prioritized: unsettled past trip -> unlinked upcoming trip -> soon checklist)
    const unsettledPast = pastCards.find(c => c.stats.needsSettlement);
    const unlinkedSoon = activeAndUpcoming.find(c => !c.goal);
    const soonIncompleteChecklist = upcomingCards.find(
      c =>
        c.stats.daysUntilTrip <= 14 &&
        c.checklistTotal > 0 &&
        c.checklistDone < c.checklistTotal,
    );

    let attention: {
      label: string;
      detail: string;
      tripId: string;
      tone: 'amber' | 'sky' | 'emerald';
    } | null = null;

    if (unsettledPast) {
      attention = {
        label: 'Settle Past Trip',
        detail: `${unsettledPast.trip.name} · ${fmt(unsettledPast.stats.unsettledSpent)} unsettled`,
        tripId: unsettledPast.trip.id,
        tone: 'amber',
      };
    } else if (unlinkedSoon) {
      attention = {
        label: 'Link a Pool',
        detail: `${unlinkedSoon.trip.name} has no travel pot`,
        tripId: unlinkedSoon.trip.id,
        tone: 'amber',
      };
    } else if (soonIncompleteChecklist) {
      const left = soonIncompleteChecklist.checklistTotal - soonIncompleteChecklist.checklistDone;
      attention = {
        label: `${left} Prep Task${left === 1 ? '' : 's'} Left`,
        detail: `${soonIncompleteChecklist.trip.name} in ${soonIncompleteChecklist.stats.daysUntilTrip}d`,
        tripId: soonIncompleteChecklist.trip.id,
        tone: 'sky',
      };
    }

    return {
      totalSavedBase: Math.round(totalSavedBase * 100) / 100,
      totalTargetBase: Math.round(totalTargetBase * 100) / 100,
      overallFundedPct:
        totalTargetBase > 0 ? Math.min(100, Math.round((totalSavedBase / totalTargetBase) * 100)) : 0,
      totalDaysAhead,
      plannedCount: activeAndUpcoming.length,
      spentThisYear: Math.round(spentThisYear * 100) / 100,
      txCountThisYear,
      attention,
    };
  }, [activeCard, upcomingCards, pastCards, tripCards, currentYear]);

  // Modal helpers
  const openNewTripModal = (prefill?: { name?: string; notes?: string; wishlistId?: string }) => {
    setQuickName(prefill?.name || '');
    setQuickStart('');
    setQuickEnd('');
    setQuickGoalId('__none__');
    setQuickNotes(prefill?.notes || '');
    setPendingWishlistId(prefill?.wishlistId || null);
    setPlanOpen(true);
  };

  const handleQuickAdd = async () => {
    if (!quickName.trim()) {
      toast.error('Give your trip a name');
      return;
    }
    if (quickStart && quickEnd && quickEnd < quickStart) {
      toast.error('End date must be on or after start date');
      return;
    }
    setCreating(true);
    try {
      const trip = await createTrip(quickName.trim());
      if (!trip) return;
      const updates: Partial<FinanceTrip> = {};
      if (quickStart) updates.start_date = quickStart;
      if (quickEnd) updates.end_date = quickEnd;
      else if (quickStart) updates.end_date = quickStart;
      if (quickGoalId !== '__none__') updates.goal_id = quickGoalId;
      if (quickNotes.trim()) updates.notes = quickNotes.trim();
      if (Object.keys(updates).length > 0) {
        await updateTrip(trip.id, updates, true);
      }

      if (pendingWishlistId) {
        const nextList = wishlist.filter(w => w.id !== pendingWishlistId);
        setWishlist(nextList);
        localStorage.setItem(WISHLIST_STORAGE_KEY, JSON.stringify(nextList));
      }

      setPlanOpen(false);
      setPendingWishlistId(null);
      setQuickName('');
      setQuickStart('');
      setQuickEnd('');
      setQuickGoalId('__none__');
      setQuickNotes('');
    } finally {
      setCreating(false);
    }
  };

  const handleAddWishlistIdea = () => {
    if (!ideaDest.trim()) {
      toast.error('Enter a destination or trip idea');
      return;
    }
    const parsedBudget = parseFloat(ideaBudget);
    const nextItem: WishlistIdea = {
      id: `idea_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      destination: ideaDest.trim(),
      vibe: ideaVibe,
      estBudget: Number.isFinite(parsedBudget) && parsedBudget > 0 ? parsedBudget : null,
      season: ideaSeason.trim() || undefined,
    };
    const nextList = [nextItem, ...wishlist];
    setWishlist(nextList);
    localStorage.setItem(WISHLIST_STORAGE_KEY, JSON.stringify(nextList));
    setIdeaDest('');
    setIdeaBudget('');
    setIdeaSeason('');
    toast.success(`Added "${nextItem.destination}" to your wishlist`);
  };

  const handleRemoveWishlistIdea = (id: string) => {
    const nextList = wishlist.filter(w => w.id !== id);
    setWishlist(nextList);
    localStorage.setItem(WISHLIST_STORAGE_KEY, JSON.stringify(nextList));
  };

  const saveScratchpad = (v: string) => {
    setScratchpad(v);
    localStorage.setItem('travel-scratchpad', v);
  };

  const modalDurationDays = useMemo(() => {
    const s = parseLocalDateOnly(quickStart);
    const e = parseLocalDateOnly(quickEnd);
    if (!s || !e || e < s) return null;
    return differenceInCalendarDays(e, s) + 1;
  }, [quickStart, quickEnd]);

  if (tripsLoading || finance.loading) {
    return (
      <div className="space-y-4 max-w-5xl mx-auto">
        <div className="h-8 w-44 rounded-lg bg-muted animate-pulse" />
        <div className="h-44 rounded-3xl bg-muted animate-pulse" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[1, 2, 3, 4].map(i => (
            <div key={i} className="h-24 rounded-2xl bg-muted animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  const formatDateSpan = (trip: FinanceTrip) => {
    const s = parseLocalDateOnly(trip.start_date);
    const e = parseLocalDateOnly(trip.end_date);
    if (!s) return 'Dates TBC';
    if (!e || s.getTime() === e.getTime()) return format(s, 'd MMM yyyy');
    if (s.getFullYear() === e.getFullYear() && s.getMonth() === e.getMonth()) {
      return `${format(s, 'd')} – ${format(e, 'd MMM yyyy')}`;
    }
    if (s.getFullYear() === e.getFullYear()) {
      return `${format(s, 'd MMM')} – ${format(e, 'd MMM yyyy')}`;
    }
    return `${format(s, 'd MMM yyyy')} – ${format(e, 'd MMM yyyy')}`;
  };

  const isWinterName = (name: string) =>
    /winter|snow|ski|alps|iceland|lapland|chamonix|zermatt|austria|swiss/i.test(name);

  return (
    <div className="space-y-5 max-w-5xl mx-auto pb-10">
      {/* ═══ HEADER ═══ */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-2xl bg-[#FF2EB8]/10 border border-[#FF2EB8]/20 flex items-center justify-center shrink-0">
            <Plane className="w-5 h-5 text-[#FF2EB8]" />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl sm:text-2xl font-black tracking-tight text-foreground">
              Travel
            </h1>
            <p className="text-muted-foreground text-xs sm:text-sm truncate">
              {activeCard
                ? `Currently away on ${activeCard.trip.name} · Day ${activeCard.stats.dayIndex}/${activeCard.stats.totalDays}`
                : kpis.plannedCount > 0
                  ? `${kpis.plannedCount} trip${kpis.plannedCount === 1 ? '' : 's'} lined up · ${kpis.totalDaysAhead} days away ahead`
                  : 'Plan upcoming adventures, travel funds, and dream destinations'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button asChild variant="outline" size="sm" className="rounded-xl h-9 text-xs font-semibold">
            <Link to="/travel/trips">
              Manage trips <ArrowRight className="w-3.5 h-3.5 ml-1" />
            </Link>
          </Button>
          <Button
            size="sm"
            onClick={() => openNewTripModal()}
            className="rounded-xl h-9 text-xs font-bold gap-1.5 bg-[#FF2EB8] hover:bg-[#e622a3] text-white shadow-xs"
          >
            <Plus className="w-3.5 h-3.5" /> Plan a trip
          </Button>
        </div>
      </div>

      {/* ═══ UNSETTLED PAST TRIP BANNER (ONLY ON OVERVIEW) ═══ */}
      {(() => {
        const unsettledPast = pastCards.find(c => c.stats.needsSettlement);
        if (!unsettledPast) return null;
        return (
          <div className="rounded-2xl border border-amber-300/90 bg-amber-50/80 dark:bg-amber-950/20 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shadow-2xs">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-7 h-7 rounded-xl bg-amber-500/15 flex items-center justify-center shrink-0">
                <Sparkles className="w-3.5 h-3.5 text-amber-600" />
              </div>
              <p className="text-xs sm:text-sm text-amber-950 dark:text-amber-100">
                <strong>{unsettledPast.trip.name}</strong> has{' '}
                <strong>{fmt(unsettledPast.stats.unsettledSpent)} unsettled card spend</strong> ready to deduct from its travel pool.
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              className="rounded-xl border-amber-400 bg-white text-amber-900 hover:bg-amber-100 text-xs font-bold h-8 px-3 shrink-0"
              onClick={() => navigate(`/travel/trips?trip=${unsettledPast.trip.id}`)}
            >
              Review &amp; Settle →
            </Button>
          </div>
        );
      })()}

      {/* ═══ 1. DYNAMIC HERO SPOTLIGHT (ALL UPCOMING TRIPS LINEUP) ═══ */}
      {heroCard ? (() => {
        const isLive = heroCard.status === 'active';
        const allUpcomingLineup = activeCard ? [activeCard, ...upcomingCards] : upcomingCards;
        const moreCount = Math.max(0, allUpcomingLineup.length - 1);
        const winter = allUpcomingLineup.some(c => isWinterName(c.trip.name));
        const daysUntil = heroCard.stats.daysUntilTrip;
        const countdownLabel =
          daysUntil === 0
            ? 'DEPARTING TODAY'
            : daysUntil === 1
              ? 'TOMORROW'
              : `DAYS TO NEXT TRIP`;

        return (
          <div
            className={cn(
              'relative overflow-hidden rounded-3xl p-5 sm:p-7 text-white shadow-md',
              isLive
                ? 'bg-gradient-to-br from-sky-500 via-sky-600 to-blue-700'
                : 'bg-gradient-to-br from-slate-900 via-sky-950 to-indigo-950',
            )}
          >
            {/* Subtle background watermark */}
            <div className="pointer-events-none select-none absolute -top-8 -right-8 opacity-[0.1]">
              {winter ? (
                <Snowflake className="w-48 h-48 sm:w-56 sm:h-56" />
              ) : (
                <Plane className="w-48 h-48 sm:w-56 sm:h-56 rotate-12" />
              )}
            </div>
            {/* Soft radial glow */}
            <div className="pointer-events-none absolute -bottom-20 -left-16 w-64 h-64 rounded-full bg-[#FF2EB8]/20 blur-3xl" />

            <div className="relative z-10 space-y-5">
              {/* Top row: Lineup Eyebrow + Headline + Big Countdown */}
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                <div className="space-y-2 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-widest',
                        isLive
                          ? 'bg-white/20 text-white'
                          : 'bg-[#FF2EB8]/90 text-white',
                      )}
                    >
                      {isLive && (
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-300 animate-pulse" />
                      )}
                      {isLive
                        ? `Live Holiday · Day ${heroCard.stats.dayIndex} of ${heroCard.stats.totalDays}`
                        : allUpcomingLineup.length > 1
                          ? `${allUpcomingLineup.length} Trips Lined Up`
                          : 'Next Adventure'}
                    </span>
                    <span className="rounded-full bg-white/15 backdrop-blur-xs px-2.5 py-0.5 text-[10px] font-semibold text-white/95 tabular-nums">
                      {kpis.totalDaysAhead} days away ahead
                    </span>
                  </div>

                  <h2 className="text-2xl sm:text-4xl font-black tracking-tight leading-tight">
                    {isLive ? (
                      heroCard.trip.name
                    ) : allUpcomingLineup.length > 1 ? (
                      <>
                        {heroCard.trip.name}{' '}
                        <span className="text-sky-300 font-bold text-lg sm:text-2xl">
                          + {moreCount} more
                        </span>
                      </>
                    ) : (
                      heroCard.trip.name
                    )}
                  </h2>

                  <p className="text-xs sm:text-sm text-white/80 flex items-center gap-2 flex-wrap">
                    <span className="inline-flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5 text-sky-300" />
                      Next: {formatDateSpan(heroCard.trip)}
                    </span>
                    {heroCard.trip.start_date && heroCard.trip.end_date && (
                      <>
                        <span className="text-white/40">·</span>
                        <span className="font-semibold text-white">
                          {heroCard.stats.totalDays}d
                        </span>
                      </>
                    )}
                  </p>
                </div>

                {/* Right highlight figure */}
                <div className="sm:text-right shrink-0 flex sm:flex-col items-baseline sm:items-end justify-between sm:justify-start gap-2 pt-2 sm:pt-0 border-t sm:border-t-0 border-white/15">
                  {isLive ? (
                    <>
                      <span className="text-[10px] font-bold uppercase tracking-widest text-white/75">
                        Left for today
                      </span>
                      <span className="text-4xl sm:text-5xl font-black tabular-nums leading-none">
                        {heroCard.goal
                          ? heroCard.stats.todayLeft < -0.005
                            ? `−${fmt(Math.abs(heroCard.stats.todayLeft))}`
                            : fmt(heroCard.stats.todayLeft)
                          : fmt(heroCard.stats.spentToday)}
                      </span>
                      <span className="text-xs text-white/80 tabular-nums hidden sm:inline">
                        {heroCard.goal
                          ? `${fmt(heroCard.stats.poolRemainingClamped)} left in pool`
                          : 'spent today'}
                      </span>
                    </>
                  ) : heroCard.status === 'upcoming' ? (
                    <>
                      <span className="text-4xl sm:text-6xl font-black tabular-nums leading-none tracking-tight">
                        {daysUntil}
                      </span>
                      <span className="text-[10px] sm:text-xs font-bold uppercase tracking-widest text-sky-200">
                        {countdownLabel}
                      </span>
                    </>
                  ) : (
                    <span className="text-xs font-bold uppercase tracking-widest text-sky-200">
                      Dates TBC
                    </span>
                  )}
                </div>
              </div>

              {/* All Upcoming Trips Strip inside Hero */}
              {allUpcomingLineup.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {allUpcomingLineup.map(c => {
                    const cLive = c.status === 'active';
                    return (
                      <button
                        key={c.trip.id}
                        type="button"
                        onClick={() => navigate(`/travel/trips?trip=${c.trip.id}`)}
                        className="text-left rounded-2xl bg-white/10 hover:bg-white/15 border border-white/15 px-3.5 py-2.5 transition-all cursor-pointer flex items-center justify-between gap-2.5"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-bold text-white truncate">
                              {c.trip.name}
                            </span>
                            <span
                              className={cn(
                                'rounded-full px-1.5 py-0 text-[9px] font-bold shrink-0 tabular-nums',
                                cLive
                                  ? 'bg-emerald-400/25 text-emerald-200'
                                  : 'bg-white/15 text-sky-200',
                              )}
                            >
                              {cLive
                                ? `Day ${c.stats.dayIndex}/${c.stats.totalDays}`
                                : c.status === 'upcoming'
                                  ? c.stats.daysUntilTrip === 0
                                    ? 'Today'
                                    : `in ${c.stats.daysUntilTrip}d`
                                  : 'TBC'}
                            </span>
                          </div>
                          <p className="text-[11px] text-white/70 truncate mt-0.5 tabular-nums">
                            {formatDateSpan(c.trip)}
                            {c.goal ? ` · ${fmt(c.stats.totalFundedBudget)}` : ' · No pool'}
                          </p>
                        </div>
                        <ArrowRight className="w-3.5 h-3.5 text-white/60 shrink-0" />
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Bottom bar: Combined funding progress across all upcoming trips + CTA */}
              <div className="pt-3.5 border-t border-white/15 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="flex-1 min-w-0 space-y-1.5">
                  {kpis.totalSavedBase > 0 || kpis.totalTargetBase > 0 ? (
                    <>
                      <div className="flex items-center justify-between text-xs gap-2 flex-wrap tabular-nums">
                        <span className="font-semibold text-white/95">
                          All upcoming pools: {fmt(kpis.totalSavedBase)}
                          {kpis.totalTargetBase > 0 && ` of ${fmt(kpis.totalTargetBase)} funded`}
                          {kpis.totalTargetBase > 0 && (
                            <span className="text-emerald-300 font-bold ml-1.5">
                              ({kpis.overallFundedPct}%)
                            </span>
                          )}
                        </span>
                        {kpis.totalDaysAhead > 0 && kpis.totalSavedBase > 0 && (
                          <span className="text-sky-200 font-bold">
                            ~{fmt(kpis.totalSavedBase / kpis.totalDaysAhead)}/day avg across {kpis.totalDaysAhead}d
                          </span>
                        )}
                      </div>
                      <div className="h-2 w-full rounded-full bg-white/20 overflow-hidden">
                        <div
                          className={cn(
                            'h-full rounded-full transition-all duration-500',
                            kpis.overallFundedPct >= 100
                              ? 'bg-emerald-400'
                              : 'bg-gradient-to-r from-[#FF2EB8] to-sky-300',
                          )}
                          style={{
                            width: `${Math.min(100, Math.max(4, kpis.overallFundedPct))}%`,
                          }}
                        />
                      </div>
                    </>
                  ) : (
                    <div className="flex items-center gap-2 text-xs text-amber-200">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>
                        Link Travel Pools to your upcoming trips so your combined holiday budget tracks automatically.
                      </span>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {isLive && (
                    <Button
                      size="sm"
                      onClick={() => navigate('/')}
                      className="rounded-xl h-9 px-4 bg-white text-sky-700 hover:bg-sky-50 font-bold text-xs gap-1.5 shadow-xs"
                    >
                      <Plane className="w-3.5 h-3.5" /> Holiday Hub
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant={isLive ? 'ghost' : 'default'}
                    onClick={() => navigate(`/travel/trips?trip=${heroCard.trip.id}`)}
                    className={cn(
                      'rounded-xl h-9 px-4 font-bold text-xs gap-1.5',
                      isLive
                        ? 'bg-white/15 hover:bg-white/25 text-white border border-white/20'
                        : 'bg-white text-slate-900 hover:bg-slate-100 shadow-xs',
                    )}
                  >
                    Open {heroCard.trip.name}
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>
            </div>
          </div>
        );
      })() : (
        <div className="relative overflow-hidden rounded-3xl p-6 sm:p-8 bg-gradient-to-br from-slate-900 via-sky-950 to-indigo-950 text-white shadow-md">
          <div className="pointer-events-none select-none absolute -top-6 -right-6 opacity-10">
            <Compass className="w-40 h-40" />
          </div>
          <div className="relative z-10 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1.5">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FF2EB8]/90 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-widest">
                Travel Command Center
              </span>
              <h2 className="text-2xl sm:text-3xl font-black tracking-tight">Where to next?</h2>
              <p className="text-xs sm:text-sm text-white/75 max-w-md">
                Add your next getaway, link a Travel Pool, and your daily holiday budget will switch on automatically when you depart.
              </p>
            </div>
            <Button
              onClick={() => openNewTripModal()}
              className="rounded-xl bg-white text-slate-900 hover:bg-slate-100 font-bold gap-1.5 shrink-0"
            >
              <Plus className="w-4 h-4" /> Plan your next trip
            </Button>
          </div>
        </div>
      )}

      {/* ═══ 2. TRAVEL SNAPSHOT BENTO STRIP ═══ */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {/* KPI 1: Travel Pots Saved */}
        <button
          type="button"
          onClick={() => navigate('/finance/pools')}
          className="text-left rounded-2xl border border-slate-200/90 bg-white dark:bg-card p-4 shadow-2xs hover:border-sky-300 transition-all cursor-pointer flex flex-col justify-between"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Travel Pots Saved
            </span>
            <Wallet className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
          </div>
          <p className="text-xl sm:text-2xl font-black tabular-nums tracking-tight text-slate-900 dark:text-foreground mt-1.5">
            {fmt(kpis.totalSavedBase)}
          </p>
          <p className="text-[11px] text-slate-500 mt-1 tabular-nums truncate">
            {kpis.totalTargetBase > 0 ? (
              <>
                <span className="font-bold text-emerald-600">{kpis.overallFundedPct}%</span> of{' '}
                {fmt(kpis.totalTargetBase)} targets
              </>
            ) : (
              'Link pools to track'
            )}
          </p>
        </button>

        {/* KPI 2: Days Away Ahead */}
        <div className="rounded-2xl border border-slate-200/90 bg-white dark:bg-card p-4 shadow-2xs flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Days Away Ahead
            </span>
            <Calendar className="w-3.5 h-3.5 text-sky-500 shrink-0" />
          </div>
          <p className="text-xl sm:text-2xl font-black tabular-nums tracking-tight text-slate-900 dark:text-foreground mt-1.5">
            {kpis.totalDaysAhead}
            <span className="text-xs font-semibold text-slate-400 ml-1">days</span>
          </p>
          <p className="text-[11px] text-slate-500 mt-1 truncate">
            Across {kpis.plannedCount} planned trip{kpis.plannedCount === 1 ? '' : 's'}
          </p>
        </div>

        {/* KPI 3: Spent on Travel This Year */}
        <div className="rounded-2xl border border-slate-200/90 bg-white dark:bg-card p-4 shadow-2xs flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              {currentYear} Travel Spend
            </span>
            <Plane className="w-3.5 h-3.5 text-[#FF2EB8] shrink-0" />
          </div>
          <p className="text-xl sm:text-2xl font-black tabular-nums tracking-tight text-slate-900 dark:text-foreground mt-1.5">
            {fmt(kpis.spentThisYear)}
          </p>
          <p className="text-[11px] text-slate-500 mt-1 tabular-nums truncate">
            {kpis.txCountThisYear > 0
              ? `${kpis.txCountThisYear} transaction${kpis.txCountThisYear === 1 ? '' : 's'} logged`
              : 'No trip spend yet this year'}
          </p>
        </div>

        {/* KPI 4: Action / Readiness */}
        {kpis.attention ? (
          <button
            type="button"
            onClick={() => navigate(`/travel/trips?trip=${kpis.attention!.tripId}`)}
            className={cn(
              'text-left rounded-2xl border p-4 shadow-2xs transition-all cursor-pointer flex flex-col justify-between',
              kpis.attention.tone === 'amber'
                ? 'border-amber-200/90 bg-amber-50/60 hover:bg-amber-50'
                : 'border-sky-200/90 bg-sky-50/60 hover:bg-sky-50',
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className={cn(
                  'text-[10px] font-bold uppercase tracking-wider',
                  kpis.attention.tone === 'amber' ? 'text-amber-700' : 'text-sky-700',
                )}
              >
                Needs Attention
              </span>
              <AlertTriangle
                className={cn(
                  'w-3.5 h-3.5 shrink-0',
                  kpis.attention.tone === 'amber' ? 'text-amber-600' : 'text-sky-600',
                )}
              />
            </div>
            <p className="text-base sm:text-lg font-black tracking-tight text-slate-900 mt-1.5 truncate">
              {kpis.attention.label}
            </p>
            <p className="text-[11px] text-slate-600 mt-1 truncate flex items-center gap-1">
              <span className="truncate">{kpis.attention.detail}</span>
              <ArrowRight className="w-3 h-3 shrink-0" />
            </p>
          </button>
        ) : (
          <div className="rounded-2xl border border-emerald-200/80 bg-emerald-50/50 p-4 shadow-2xs flex flex-col justify-between">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">
                Trip Readiness
              </span>
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            </div>
            <p className="text-base sm:text-lg font-black tracking-tight text-emerald-900 mt-1.5">
              All Set ✓
            </p>
            <p className="text-[11px] text-emerald-700/80 mt-1 truncate">
              Pools linked &amp; history settled
            </p>
          </div>
        )}
      </div>

      {/* ═══ 3. UPCOMING TRIPS BOARD (BOARDING-PASS CARDS) ═══ */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-black uppercase tracking-wider text-slate-700 dark:text-foreground">
              Upcoming Trips
            </h2>
            <Badge variant="secondary" className="text-[10px] px-2 py-0 bg-sky-500/10 text-sky-700">
              {upcomingCards.length + (activeCard ? 1 : 0)}
            </Badge>
          </div>
          <button
            type="button"
            onClick={() => openNewTripModal()}
            className="text-xs font-bold text-[#FF2EB8] hover:underline inline-flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> Add trip
          </button>
        </div>

        {upcomingCards.length === 0 && !activeCard ? (
          <Card className="rounded-2xl border-dashed border-slate-200">
            <CardContent className="py-8 text-center space-y-2">
              <Plane className="w-6 h-6 text-slate-300 mx-auto" />
              <p className="text-sm font-semibold text-slate-600">No upcoming trips planned yet</p>
              <p className="text-xs text-muted-foreground">
                Add a getaway or promote an idea from your wishlist below.
              </p>
            </CardContent>
          </Card>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {[...(activeCard ? [activeCard] : []), ...upcomingCards].map(c => {
              const isLive = c.status === 'active';
              const accentColor = c.goal?.color || (isLive ? '#0ea5e9' : '#FF2EB8');
              const sched = c.stats.scheduleMeta;
              const checklistPct =
                c.checklistTotal > 0 ? Math.round((c.checklistDone / c.checklistTotal) * 100) : 0;

              return (
                <button
                  key={c.trip.id}
                  type="button"
                  onClick={() => navigate(`/travel/trips?trip=${c.trip.id}`)}
                  className="group text-left rounded-2xl border border-slate-200/90 bg-white dark:bg-card overflow-hidden shadow-2xs hover:shadow-md hover:border-sky-300 transition-all cursor-pointer flex flex-col justify-between"
                >
                  {/* Top color accent strip */}
                  <div className="h-1.5 w-full" style={{ backgroundColor: accentColor }} />

                  <div className="p-4 sm:p-5 space-y-3.5 flex-1 flex flex-col justify-between">
                    {/* Title + Countdown Pill */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h3 className="text-base font-black tracking-tight text-slate-900 dark:text-foreground truncate group-hover:text-sky-700 transition-colors">
                            {c.trip.name}
                          </h3>
                        </div>
                        <p className="text-xs text-slate-500 mt-0.5 flex items-center gap-1.5 flex-wrap">
                          <span>{formatDateSpan(c.trip)}</span>
                          {c.trip.start_date && c.trip.end_date && (
                            <>
                              <span className="text-slate-300">·</span>
                              <span className="font-semibold text-slate-700 dark:text-foreground/80">
                                {c.stats.totalDays}d
                              </span>
                            </>
                          )}
                          {sched.start_time && (
                            <>
                              <span className="text-slate-300">·</span>
                              <span className="inline-flex items-center gap-0.5 text-[11px] text-sky-600 font-medium">
                                <Clock className="w-2.5 h-2.5" /> {sched.start_time}
                              </span>
                            </>
                          )}
                        </p>
                      </div>

                      <span
                        className={cn(
                          'rounded-full px-2.5 py-1 text-[11px] font-bold shrink-0 tabular-nums',
                          isLive
                            ? 'bg-sky-500 text-white'
                            : c.status === 'upcoming'
                              ? c.stats.daysUntilTrip <= 10
                                ? 'bg-[#FF2EB8]/12 text-[#FF2EB8]'
                                : 'bg-slate-100 text-slate-700'
                              : 'bg-slate-100 text-slate-500',
                        )}
                      >
                        {isLive
                          ? `Day ${c.stats.dayIndex}/${c.stats.totalDays}`
                          : c.status === 'upcoming'
                            ? c.stats.daysUntilTrip === 0
                              ? 'Today!'
                              : `in ${c.stats.daysUntilTrip}d`
                            : 'Dates TBC'}
                      </span>
                    </div>

                    {/* Linked Pool Funding Bar */}
                    {c.goal ? (
                      <div className="rounded-xl bg-slate-50/90 dark:bg-muted/30 border border-slate-100 dark:border-border/60 p-3 space-y-2">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-slate-700 dark:text-foreground/90 truncate flex items-center gap-1.5">
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: accentColor }}
                            />
                            {c.goal.name}
                          </span>
                          <span className="font-black tabular-nums text-slate-900 dark:text-foreground shrink-0">
                            {isLive
                              ? `${fmt(c.stats.poolRemainingClamped)} left`
                              : fmt(c.stats.totalFundedBudget)}
                            {!isLive && c.goalTargetBase > 0 && (
                              <span className="font-normal text-slate-400">
                                {' '}
                                / {fmt(c.goalTargetBase)}
                              </span>
                            )}
                          </span>
                        </div>

                        <div className="h-1.5 w-full rounded-full bg-slate-200/80 overflow-hidden">
                          <div
                            className="h-full rounded-full transition-all"
                            style={{
                              width: `${Math.min(100, Math.max(4, isLive ? c.stats.pctUsed : c.fundedPct))}%`,
                              backgroundColor:
                                !isLive && c.fundedPct >= 100 ? '#10b981' : accentColor,
                            }}
                          />
                        </div>

                        <div className="flex items-center justify-between text-[11px] text-slate-500 tabular-nums gap-2">
                          <span>
                            {c.stats.preTripSpent > 0
                              ? `${fmt(c.stats.preTripSpent)} pre-trip · ${fmt(Math.max(0, c.stats.groundBudget))} away`
                              : !isLive && c.goalTargetBase > 0
                                ? c.fundedPct >= 100
                                  ? 'Fully funded 🎉'
                                  : `${fmt(Math.max(0, c.goalTargetBase - c.stats.totalFundedBudget))} to go`
                                : `${c.stats.tripTransactions.length} tx`}
                          </span>
                          {c.stats.dailyBudgetEven > 0 && (
                            <span className="font-bold text-emerald-700 shrink-0">
                              {fmt(isLive ? c.stats.dailyBudgetForToday : c.stats.dailyBudgetEven)}/day
                            </span>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-xl border border-dashed border-amber-300/90 bg-amber-50/50 px-3 py-2.5 flex items-center justify-between gap-2 text-xs text-amber-800">
                        <span className="flex items-center gap-1.5 font-medium">
                          <Link2 className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                          No travel pool linked yet
                        </span>
                        <span className="font-bold text-[11px] shrink-0">Link →</span>
                      </div>
                    )}

                    {/* Footer: Checklist readiness + Open cue */}
                    <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-[11px]">
                      <div className="flex items-center gap-2 text-slate-500">
                        {c.checklistTotal > 0 ? (
                          <span
                            className={cn(
                              'inline-flex items-center gap-1 font-semibold',
                              checklistPct === 100 ? 'text-emerald-600' : 'text-slate-600',
                            )}
                          >
                            <Check className="w-3 h-3" />
                            {c.checklistDone}/{c.checklistTotal} prep done
                          </span>
                        ) : (
                          <span>Ready to plan</span>
                        )}
                      </div>
                      <span className="font-bold text-sky-600 group-hover:translate-x-0.5 transition-transform inline-flex items-center gap-1">
                        Open plan <ArrowRight className="w-3 h-3" />
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* ═══ 4. BOTTOM SPLIT: PAST TRIPS PASSPORT + DESTINATION WISHLIST ═══ */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left: Past Trips Passport */}
        <Card className="lg:col-span-6 rounded-2xl border-slate-200/90 shadow-2xs">
          <CardContent className="p-4 sm:p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-slate-100 flex items-center justify-center">
                  <History className="w-3.5 h-3.5 text-slate-600" />
                </div>
                <div>
                  <h3 className="text-sm font-black tracking-tight text-slate-900 dark:text-foreground">
                    Travel Passport
                  </h3>
                  <p className="text-[11px] text-muted-foreground">
                    Completed trips &amp; spending history
                  </p>
                </div>
              </div>
              {pastCards.length > 0 && (
                <Badge variant="secondary" className="text-[10px]">
                  {pastCards.length} past
                </Badge>
              )}
            </div>

            {pastCards.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center space-y-1">
                <Compass className="w-5 h-5 text-slate-300 mx-auto" />
                <p className="text-xs font-semibold text-slate-600">No completed trips yet</p>
                <p className="text-[11px] text-slate-400">
                  Finished holidays will appear here with full cost reports and settled pool history.
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {pastCards.slice(0, 6).map(c => {
                  const archived = Boolean(c.goal && isGoalArchived(c.goal));
                  return (
                    <button
                      key={c.trip.id}
                      type="button"
                      onClick={() => navigate(`/travel/trips?trip=${c.trip.id}`)}
                      className="w-full text-left p-3 rounded-xl border border-slate-200/80 hover:border-sky-300 hover:bg-slate-50/70 transition-all flex items-center justify-between gap-3 cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <p className="text-sm font-bold text-slate-900 dark:text-foreground truncate">
                            {c.trip.name}
                          </p>
                          {c.stats.needsSettlement ? (
                            <span className="rounded-full bg-amber-100 text-amber-800 px-1.5 py-0 text-[9px] font-bold">
                              Needs settle
                            </span>
                          ) : archived ? (
                            <span className="rounded-full bg-slate-100 text-slate-500 px-1.5 py-0 text-[9px] font-semibold">
                              Archived
                            </span>
                          ) : (
                            <span className="rounded-full bg-emerald-50 text-emerald-700 px-1.5 py-0 text-[9px] font-bold">
                              Settled ✓
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                          {formatDateSpan(c.trip)} · {c.stats.totalDays}d
                          {c.stats.onTripSpent > 0 &&
                            ` · ${fmt(c.stats.onTripSpent / Math.max(1, c.stats.totalDays))}/d`}
                        </p>
                      </div>

                      <div className="text-right shrink-0 flex items-center gap-2">
                        <div>
                          <p className="text-sm font-black tabular-nums text-slate-900 dark:text-foreground">
                            {fmt(c.stats.totalSpent)}
                          </p>
                          {c.goal && c.stats.totalFundedBudget > 0 && (
                            <p className="text-[10px] text-slate-400 tabular-nums">
                              of {fmt(c.stats.totalFundedBudget)}
                            </p>
                          )}
                        </div>
                        <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
                      </div>
                    </button>
                  );
                })}
                {pastCards.length > 6 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => navigate('/travel/trips')}
                    className="w-full text-xs text-sky-600"
                  >
                    View all {pastCards.length} past trips →
                  </Button>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Right: Destination Wishlist + Scratchpad */}
        <Card className="lg:col-span-6 rounded-2xl border-slate-200/90 shadow-2xs">
          <CardContent className="p-4 sm:p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-[#FF2EB8]/10 flex items-center justify-center">
                  <Sparkles className="w-3.5 h-3.5 text-[#FF2EB8]" />
                </div>
                <div>
                  <h3 className="text-sm font-black tracking-tight text-slate-900 dark:text-foreground">
                    Ideas &amp; Wishlist
                  </h3>
                  <p className="text-[11px] text-muted-foreground">
                    Save dream trips and promote them anytime
                  </p>
                </div>
              </div>

              {/* Clean segmented switch */}
              <div className="inline-flex rounded-xl bg-slate-100 p-0.5 text-[11px] font-bold">
                <button
                  type="button"
                  onClick={() => setIdeasTab('wishlist')}
                  className={cn(
                    'px-2.5 py-1 rounded-lg transition-all cursor-pointer',
                    ideasTab === 'wishlist'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-500 hover:text-slate-800',
                  )}
                >
                  Wishlist ({wishlist.length})
                </button>
                <button
                  type="button"
                  onClick={() => setIdeasTab('notes')}
                  className={cn(
                    'px-2.5 py-1 rounded-lg transition-all cursor-pointer inline-flex items-center gap-1',
                    ideasTab === 'notes'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-500 hover:text-slate-800',
                  )}
                >
                  <StickyNote className="w-3 h-3" /> Notes
                </button>
              </div>
            </div>

            {ideasTab === 'wishlist' ? (
              <div className="space-y-3">
                {/* Compact Quick-Add Idea Bar */}
                <div className="rounded-xl bg-slate-50/90 border border-slate-200/70 p-2.5 space-y-2">
                  <div className="flex gap-2">
                    <Input
                      value={ideaDest}
                      onChange={e => setIdeaDest(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') handleAddWishlistIdea();
                      }}
                      placeholder="Dream destination (e.g. Lisbon, Kyoto)..."
                      className="h-8 text-xs bg-white"
                    />
                    <Button
                      size="sm"
                      type="button"
                      onClick={handleAddWishlistIdea}
                      disabled={!ideaDest.trim()}
                      className="h-8 px-3 rounded-lg bg-[#FF2EB8] hover:bg-[#e622a3] text-white text-xs font-bold shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    <Select
                      value={ideaVibe}
                      onValueChange={v => setIdeaVibe(v as WishlistVibe)}
                    >
                      <SelectTrigger className="h-7 text-[11px] bg-white">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(Object.keys(VIBE_META) as WishlistVibe[]).map(k => (
                          <SelectItem key={k} value={k} className="text-xs">
                            {VIBE_META[k].label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Input
                      value={ideaSeason}
                      onChange={e => setIdeaSeason(e.target.value)}
                      placeholder="When (e.g. May)"
                      className="h-7 text-[11px] bg-white"
                    />
                    <Input
                      type="number"
                      inputMode="decimal"
                      value={ideaBudget}
                      onChange={e => setIdeaBudget(e.target.value)}
                      placeholder={`Est. (${baseCurrency === 'GBP' ? '£' : '$'})`}
                      className="h-7 text-[11px] bg-white"
                    />
                  </div>
                </div>

                {/* Wishlist Items */}
                {wishlist.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 p-5 text-center space-y-1">
                    <Sparkles className="w-5 h-5 text-slate-300 mx-auto" />
                    <p className="text-xs font-semibold text-slate-600">
                      Your bucket list is empty
                    </p>
                    <p className="text-[11px] text-slate-400">
                      Drop destinations above with a rough budget — turn any idea into a real trip in one tap.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2 max-h-[280px] overflow-y-auto pr-0.5">
                    {wishlist.map(item => {
                      const vibe = VIBE_META[item.vibe] || VIBE_META.city;
                      const VibeIcon = vibe.Icon;
                      return (
                        <div
                          key={item.id}
                          className="p-2.5 rounded-xl border border-slate-200/80 hover:border-slate-300 bg-white flex items-center justify-between gap-2.5"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <p className="text-xs sm:text-sm font-bold text-slate-900 truncate">
                                {item.destination}
                              </p>
                              <span
                                className={cn(
                                  'inline-flex items-center gap-1 rounded-full border px-1.5 py-0 text-[9px] font-bold',
                                  vibe.badgeClass,
                                )}
                              >
                                <VibeIcon className="w-2.5 h-2.5" />
                                {vibe.label}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                              {[
                                item.season,
                                item.estBudget ? `~${fmt(item.estBudget)} est.` : null,
                              ]
                                .filter(Boolean)
                                .join(' · ') || 'Saved for later'}
                            </p>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <Button
                              size="sm"
                              variant="outline"
                              type="button"
                              onClick={() =>
                                openNewTripModal({
                                  name: item.destination,
                                  notes: [
                                    item.season ? `Target: ${item.season}` : '',
                                    item.estBudget ? `Rough budget: ${fmt(item.estBudget)}` : '',
                                  ]
                                    .filter(Boolean)
                                    .join(' · '),
                                  wishlistId: item.id,
                                })
                              }
                              className="h-7 px-2.5 text-[11px] font-bold rounded-lg border-sky-200 text-sky-700 hover:bg-sky-50"
                            >
                              Plan →
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              type="button"
                              onClick={() => handleRemoveWishlistIdea(item.id)}
                              className="h-7 w-7 rounded-lg text-slate-400 hover:text-destructive"
                              title="Remove idea"
                            >
                              <Trash2 className="w-3 h-3" />
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <Textarea
                  rows={7}
                  value={scratchpad}
                  onChange={e => saveScratchpad(e.target.value)}
                  placeholder="Flight leads, packing reminders, restaurant recs, links..."
                  className="resize-none text-xs sm:text-sm rounded-xl"
                />
                <p className="text-[11px] text-muted-foreground">
                  Saved automatically to this browser.
                </p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* ═══ PLAN A TRIP MODAL ═══ */}
      <Dialog open={planOpen} onOpenChange={setPlanOpen}>
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Plane className="w-5 h-5 text-[#FF2EB8]" /> Plan a Trip
            </DialogTitle>
            <DialogDescription className="text-xs">
              Set your trip dates and optionally link a Travel Pool so your daily budget calculates automatically.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3.5 pt-1">
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Trip name</Label>
              <Input
                value={quickName}
                onChange={e => setQuickName(e.target.value)}
                placeholder="e.g. Lisbon weekend"
                autoFocus
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Start date</Label>
                <Input
                  type="date"
                  value={quickStart}
                  onChange={e => setQuickStart(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">End date</Label>
                <Input
                  type="date"
                  value={quickEnd}
                  min={quickStart || undefined}
                  onChange={e => setQuickEnd(e.target.value)}
                />
              </div>
            </div>

            {modalDurationDays && (
              <p className="text-xs font-semibold text-sky-700 bg-sky-50 border border-sky-200/70 rounded-lg px-2.5 py-1.5">
                {modalDurationDays} day{modalDurationDays === 1 ? '' : 's'} ({(modalDurationDays / 7).toFixed(1)} wks)
              </p>
            )}

            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Link Travel Pool (optional)</Label>
              <Select value={quickGoalId} onValueChange={setQuickGoalId}>
                <SelectTrigger>
                  <SelectValue placeholder="Choose a money pool..." />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">Link later</SelectItem>
                  {availablePools.map(g => (
                    <SelectItem key={g.id} value={g.id}>
                      {g.name} — {fmt(finance.convertToBase(g.assigned_amount || 0, g.currency || baseCurrency))}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Notes (optional)</Label>
              <Textarea
                rows={2}
                value={quickNotes}
                onChange={e => setQuickNotes(e.target.value)}
                placeholder="Rough plans, must-dos, accommodation..."
              />
            </div>

            <Button
              onClick={handleQuickAdd}
              disabled={creating || !quickName.trim()}
              className="w-full h-10 rounded-xl bg-[#FF2EB8] hover:bg-[#e622a3] text-white font-bold gap-1.5"
            >
              <Plus className="w-4 h-4" />
              {creating ? 'Creating trip…' : 'Create Trip'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
