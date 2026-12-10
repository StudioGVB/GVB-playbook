import {
  addDays,
  differenceInCalendarDays,
  endOfDay,
  format,
  isSameDay,
  startOfDay,
} from 'date-fns';
import type { FinanceTransaction, FinanceGoal } from '@/hooks/useFinanceData';
import type { FinanceTrip } from '@/hooks/useFinanceTrips';
import { baseAmt, parseUkDate } from './financeUtils';
import { deduplicateTransactions } from './deduplication';

/**
 * Safely parses a YYYY-MM-DD string or Date into a local calendar Date at 00:00:00.000.
 * Avoids UTC midnight timezone shift bugs where `new Date("2026-11-28")` can become the prior day.
 */
export function parseLocalDateOnly(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  if (value instanceof Date) {
    if (isNaN(value.getTime())) return null;
    return new Date(value.getFullYear(), value.getMonth(), value.getDate());
  }
  const str = String(value).trim();
  const match = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    const year = parseInt(match[1], 10);
    const month = parseInt(match[2], 10) - 1;
    const day = parseInt(match[3], 10);
    return new Date(year, month, day);
  }
  const fallback = new Date(str);
  if (isNaN(fallback.getTime())) return null;
  return new Date(fallback.getFullYear(), fallback.getMonth(), fallback.getDate());
}

/**
 * Schedule metadata stored inside `finance_trips.notes` as a backwards-compatible JSON envelope
 * (same pattern as `goalArchive.ts` / `overspendCover.ts` — requires no DB schema changes).
 */
export interface TripScheduleMeta {
  /** Optional 24h departure time on start_date ("HH:mm", e.g. "17:00"). Null = 00:00 (all day). */
  start_time: string | null;
  /** Optional 24h return time on end_date ("HH:mm", e.g. "15:00"). Null = 23:59 (all day). */
  end_time: string | null;
  /** Sorted unique "YYYY-MM-DD" dates within [start_date, end_date] when the user is back home. */
  excluded_dates: string[];
  /** Preserved plain-text user notes. */
  user_notes: string;
  /**
   * Overspend amount (in base currency) that was left absorbed by Weekly Budget / Stash
   * when settling a trip whose spend exceeded its linked Travel Pool.
   * Ensures `totalFundedBudget` does not artificially inflate when excess transactions are stamped with `goal_id`.
   */
  settled_overspend_base?: number;
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function normalizeTimeString(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return TIME_RE.test(trimmed) ? trimmed : null;
}

export function parseTimeToMinutes(val: string | null | undefined): number | null {
  const norm = normalizeTimeString(val);
  if (!norm) return null;
  const [h, m] = norm.split(':').map(Number);
  return h * 60 + m;
}

export function parseTripScheduleMeta(notes?: string | null): TripScheduleMeta {
  const empty: TripScheduleMeta = {
    start_time: null,
    end_time: null,
    excluded_dates: [],
    user_notes: '',
    settled_overspend_base: 0,
  };
  if (!notes) return empty;
  const trimmed = String(notes).trim();
  if (!trimmed) return empty;

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (
        parsed &&
        typeof parsed === 'object' &&
        (parsed.__trip_schedule === true ||
          'start_time' in parsed ||
          'end_time' in parsed ||
          'excluded_dates' in parsed ||
          'user_notes' in parsed ||
          'settled_overspend_base' in parsed)
      ) {
        const rawExcl = Array.isArray(parsed.excluded_dates) ? parsed.excluded_dates : [];
        const excluded: string[] = Array.from(
          new Set<string>(
            rawExcl
              .filter((d: unknown): d is string => typeof d === 'string' && DATE_KEY_RE.test(d.trim()))
              .map((d: string) => d.trim()),
          ),
        ).sort();

        const rawSettledOver = Number(parsed.settled_overspend_base);
        const settledOverspend =
          Number.isFinite(rawSettledOver) && rawSettledOver > 0
            ? Math.round(rawSettledOver * 100) / 100
            : 0;

        return {
          start_time: normalizeTimeString(parsed.start_time),
          end_time: normalizeTimeString(parsed.end_time),
          excluded_dates: excluded,
          user_notes: typeof parsed.user_notes === 'string' ? parsed.user_notes : '',
          settled_overspend_base: settledOverspend,
        };
      }
    } catch {
      // Plain text that happens to start with '{'
    }
  }

  return {
    ...empty,
    user_notes: notes,
  };
}

export function buildTripNotesWithSchedule(
  existingNotes: string | null | undefined,
  patch: Partial<TripScheduleMeta>,
  bounds?: { start_date?: string | null; end_date?: string | null },
): string | null {
  const current = parseTripScheduleMeta(existingNotes);
  const nextStart = patch.start_time !== undefined ? normalizeTimeString(patch.start_time) : current.start_time;
  const nextEnd = patch.end_time !== undefined ? normalizeTimeString(patch.end_time) : current.end_time;
  const nextUserNotes = patch.user_notes !== undefined ? patch.user_notes : current.user_notes;
  const rawNextOver =
    patch.settled_overspend_base !== undefined
      ? Number(patch.settled_overspend_base)
      : Number(current.settled_overspend_base || 0);
  const nextSettledOverspend =
    Number.isFinite(rawNextOver) && rawNextOver > 0.005
      ? Math.round(rawNextOver * 100) / 100
      : 0;

  let nextExcluded = patch.excluded_dates !== undefined ? patch.excluded_dates : current.excluded_dates;
  nextExcluded = Array.from(
    new Set(
      nextExcluded
        .filter((d): d is string => typeof d === 'string' && DATE_KEY_RE.test(d.trim()))
        .map(d => d.trim()),
    ),
  ).sort();

  // Prune excluded dates outside the trip's [start_date, end_date] if bounds are given
  if (bounds?.start_date && bounds?.end_date) {
    const minKey = bounds.start_date.slice(0, 10);
    const maxKey = bounds.end_date.slice(0, 10);
    nextExcluded = nextExcluded.filter(d => d >= minKey && d <= maxKey);
  }

  if (!nextStart && !nextEnd && nextExcluded.length === 0 && nextSettledOverspend <= 0) {
    return nextUserNotes.trim() ? nextUserNotes : null;
  }

  return JSON.stringify({
    __trip_schedule: true,
    start_time: nextStart,
    end_time: nextEnd,
    excluded_dates: nextExcluded,
    user_notes: nextUserNotes,
    ...(nextSettledOverspend > 0 ? { settled_overspend_base: nextSettledOverspend } : {}),
  });
}

/** Returns the set of excluded YYYY-MM-DD date keys for a trip */
export function getTripExcludedDateSet(trip: Pick<FinanceTrip, 'notes'>): Set<string> {
  return new Set(parseTripScheduleMeta(trip.notes).excluded_dates);
}

/** Returns all active (non-excluded) calendar Dates inside a trip's [start_date, end_date] window */
export function getTripActiveDates(trip: Pick<FinanceTrip, 'start_date' | 'end_date' | 'notes'>): Date[] {
  const s = parseLocalDateOnly(trip.start_date);
  const e = parseLocalDateOnly(trip.end_date);
  if (!s || !e || e < s) return [];
  const excluded = getTripExcludedDateSet(trip);
  const totalSpan = differenceInCalendarDays(e, s) + 1;
  const dates: Date[] = [];
  for (let i = 0; i < totalSpan; i++) {
    const d = addDays(s, i);
    if (!excluded.has(format(d, 'yyyy-MM-dd'))) {
      dates.push(d);
    }
  }
  return dates;
}

/** Lightweight internal-transfer check (mirrors policyEngine without circular imports) */
function isInternalTransferLike(tx: FinanceTransaction): boolean {
  if (tx.is_transfer) return true;
  const status = (tx as any).transfer_status;
  if (status === 'confirmed' || status === 'auto_confirmed') return true;
  const text = `${tx.merchant || ''} ${tx.description || ''} ${(tx as any).raw?.message || ''}`.toLowerCase();
  if (text.includes('batchbase') || text.includes('batch base') || text.includes('venture') || text.includes('advisory')) {
    return false;
  }
  return (
    text.includes('transfer from savings') ||
    text.includes('transfer to savings') ||
    text.includes('savings transfer') ||
    text.includes('internal transfer')
  );
}

/** True if the user explicitly marked this transaction as NOT trip spend */
export function isTxExcludedFromTrip(tx: FinanceTransaction): boolean {
  return Boolean((tx.raw as any)?.exclude_from_trip === true);
}

/** True if a specific calendar day falls inside a trip's [start_date, end_date] window AND is not an excluded home day */
export function isTripActiveOnDate(date: Date, trip: FinanceTrip): boolean {
  const s = parseLocalDateOnly(trip.start_date);
  const e = parseLocalDateOnly(trip.end_date);
  if (!s || !e) return false;
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  if (d < s || d > e) return false;
  const excluded = getTripExcludedDateSet(trip);
  return !excluded.has(format(d, 'yyyy-MM-dd'));
}

const UK_PARTS_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** Extracts YYYY-MM-DD and minutes-since-midnight in Europe/London living time */
function getUkDateParts(date: Date): { dateKey: string; minutes: number } {
  const parts = UK_PARTS_FORMATTER.formatToParts(date);
  let year = '2026';
  let month = '01';
  let day = '01';
  let hour = 0;
  let minute = 0;
  for (const p of parts) {
    if (p.type === 'year') year = p.value;
    else if (p.type === 'month') month = p.value;
    else if (p.type === 'day') day = p.value;
    else if (p.type === 'hour') hour = parseInt(p.value === '24' ? '0' : p.value, 10) || 0;
    else if (p.type === 'minute') minute = parseInt(p.value, 10) || 0;
  }
  return { dateKey: `${year}-${month}-${day}`, minutes: hour * 60 + minute };
}

/**
 * Returns false for date-only strings ("2026-12-11") and synthetic midnight-UTC placeholders
 * ("2026-12-11T00:00:00Z" / "2026-12-11T00:00:00.000Z" / "2026-12-11T00:00:00+00:00") created by
 * manual date pickers or CSV imports where no real clock time was recorded.
 */
function hasExplicitTimestampTime(rawTimestamp?: string | Date | null): boolean {
  if (rawTimestamp == null) return true;
  if (rawTimestamp instanceof Date) return true;
  const s = String(rawTimestamp).trim();
  if (!/T\d{2}:\d{2}/.test(s) && !/\d{2}:\d{2}/.test(s)) return false;
  if (/^\d{4}-\d{2}-\d{2}[T ]00:00:00(?:\.0+)?(?:Z|[+-]00:?00)?$/i.test(s)) return false;
  return true;
}

/**
 * True if a specific date+time (e.g. a bank transaction timestamp or `new Date()`) falls inside a trip's
 * active window, respecting both `excluded_dates` and optional `start_time` / `end_time` in UK local time.
 */
export function isTripActiveAtDateTime(
  dateTime: Date,
  trip: FinanceTrip,
  rawTimestamp?: string | Date | null,
): boolean {
  const sKey = trip.start_date ? String(trip.start_date).slice(0, 10) : null;
  const eKey = trip.end_date ? String(trip.end_date).slice(0, 10) : null;
  if (!sKey || !eKey || !DATE_KEY_RE.test(sKey) || !DATE_KEY_RE.test(eKey)) return false;

  const { dateKey, minutes: txMin } = getUkDateParts(dateTime);
  if (dateKey < sKey || dateKey > eKey) return false;

  const meta = parseTripScheduleMeta(trip.notes);
  if (meta.excluded_dates.includes(dateKey)) return false;

  const startMin = parseTimeToMinutes(meta.start_time);
  const endMin = parseTimeToMinutes(meta.end_time);
  if (startMin === null && endMin === null) return true;

  // Date-only strings or midnight-UTC placeholders match the full calendar day
  if (!hasExplicitTimestampTime(rawTimestamp)) {
    return true;
  }

  if (startMin !== null && dateKey === sKey && txMin < startMin) {
    return false;
  }
  if (endMin !== null && dateKey === eKey && txMin > endMin) {
    return false;
  }
  return true;
}

/** Returns the first trip active on calendar `date` (respecting excluded home days), or null */
export function getActiveTripOnDate(date: Date, trips: FinanceTrip[]): FinanceTrip | null {
  for (const t of trips) {
    if (isTripActiveOnDate(date, t)) return t;
  }
  return null;
}

/** Returns the first trip active at the exact `dateTime` (respecting start_time, end_time, and excluded home days), or null */
export function getActiveTripAtDateTime(
  dateTime: Date,
  trips: FinanceTrip[],
  rawTimestamp?: string | Date | null,
): FinanceTrip | null {
  for (const t of trips) {
    if (isTripActiveAtDateTime(dateTime, t, rawTimestamp)) return t;
  }
  return null;
}

export type TripStatus = 'active' | 'upcoming' | 'past' | 'undated';

export function getTripStatus(trip: FinanceTrip, now: Date = new Date()): TripStatus {
  const s = parseLocalDateOnly(trip.start_date);
  const e = parseLocalDateOnly(trip.end_date);
  if (!s || !e) return 'undated';
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (today >= s && today <= e) return 'active';
  if (today < s) return 'upcoming';
  return 'past';
}

/**
 * Determines which trip (if any) a transaction belongs to.
 * Single source of truth used across Weekly Budget, Monthly Report, Dashboard, Pools, Transactions, and Travel views.
 *
 * Rules:
 * 1. Transfers, work reimbursements, fixed bills, and non-refund income never count as trip spend.
 * 2. Transactions with `raw.exclude_from_trip === true` are explicitly excluded (counted back in normal budget).
 * 3. Explicit `tx.trip_id` always binds the transaction to that trip.
 * 4. Explicit `tx.goal_id` matching a trip's linked `goal_id` binds the transaction to that trip;
 *    if `tx.goal_id` points to a DIFFERENT non-trip pot, it stays in that pot and is NOT auto-captured by a trip.
 * 5. Otherwise, any variable expense (or friend payback refund) posted within a trip's active `[start_date/time, end_date/time]`
 *    window (excluding any user-excluded home days) is automatically captured by that trip.
 */
export function resolveTripForTransaction(
  tx: FinanceTransaction,
  trips: FinanceTrip[],
): FinanceTrip | null {
  if (!trips || trips.length === 0) return null;

  // Exclude transfers, work claims, fixed bills
  if (isInternalTransferLike(tx)) return null;
  if (tx.is_reimbursable) return null;
  if (tx.is_fixed || (tx as any).fixed_expense_id) return null;

  // Only expenses OR explicit friend payback / refunds (which net down trip spend)
  const isRefundCredit = tx.amount > 0 && Boolean((tx as any).is_refund);
  if (tx.amount >= 0 && !isRefundCredit) return null;

  // Respect explicit user exclusion
  if (isTxExcludedFromTrip(tx)) return null;

  // 1. Explicit trip_id
  const txTripId = (tx as any).trip_id as string | null | undefined;
  if (txTripId) {
    return trips.find(t => t.id === txTripId) || null;
  }

  // 2. Explicit goal_id
  const txGoalId = (tx as any).goal_id as string | null | undefined;
  if (txGoalId) {
    const linkedTrip = trips.find(t => t.goal_id === txGoalId) || null;
    // If assigned to a trip's linked pot, it belongs to that trip.
    // If assigned to a different non-trip pot (e.g. Christmas, Office), do NOT capture it into a trip.
    return linkedTrip;
  }

  // 3. Automatic date & time window capture during active holiday hours (respecting start_time, end_time, excluded_dates)
  const txDate = parseUkDate(tx.posted_at);
  if (!txDate || isNaN(txDate.getTime())) return null;
  return getActiveTripAtDateTime(txDate, trips, tx.posted_at);
}

/**
 * Returns true if a transaction should be excluded from normal living spend (Weekly/Monthly/Dashboard)
 * because it belongs to a trip (either by explicit link or auto-captured by trip dates).
 */
export function isTxInAnyTripSpend(tx: FinanceTransaction, trips: FinanceTrip[]): boolean {
  return resolveTripForTransaction(tx, trips) !== null;
}

/**
 * Returns all deduplicated transactions belonging to `trip`, sorted newest-first.
 */
export function getTripTransactions(
  trip: FinanceTrip,
  transactions: FinanceTransaction[],
  allTrips: FinanceTrip[] = [trip],
): FinanceTransaction[] {
  const { cleaned } = deduplicateTransactions(transactions);
  const tripsList = allTrips.some(t => t.id === trip.id) ? allTrips : [...allTrips, trip];

  return cleaned
    .filter(tx => resolveTripForTransaction(tx, tripsList)?.id === trip.id)
    .sort((a, b) => parseUkDate(b.posted_at).getTime() - parseUkDate(a.posted_at).getTime());
}

/** Signed net spend of a trip transaction in base currency (+expense, -refund) */
export function tripTxNetBase(tx: FinanceTransaction): number {
  const amt = Math.abs(baseAmt(tx));
  if (tx.amount > 0 && (tx as any).is_refund) return -amt;
  return amt;
}

export interface TripDailyBucket {
  date: Date;
  dayNum: number;
  spent: number;
  txCount: number;
  transactions: FinanceTransaction[];
  isFuture: boolean;
  isToday: boolean;
  isExcluded?: boolean;
}

export interface TripPoolStats {
  status: TripStatus;
  hasLinkedPool: boolean;
  totalDays: number;
  excludedDaysCount: number;
  scheduleMeta: TripScheduleMeta;
  dayIndex: number;           // 1..totalDays (clamped, counting active non-excluded days)
  daysRemaining: number;      // inclusive of today while active (counting active non-excluded days)
  daysUntilTrip: number;      // >0 if upcoming
  daysLeftAfterToday: number; // active non-excluded days strictly after today

  /** Total money funded for this trip (current assigned_amount + already-settled pot spends) in base currency */
  totalFundedBudget: number;
  /** Current DB assigned_amount of the linked goal in base currency */
  currentAssignedBase: number;
  /** Transactions already settled/deducted via goal_id === trip.goal_id (in base currency) */
  settledSpent: number;
  /** Live trip transactions NOT yet permanently deducted from goal.assigned_amount (in base currency) */
  unsettledSpent: number;
  /** Number of transactions not yet permanently settled onto the pot */
  unsettledTransactions: FinanceTransaction[];
  /** Net total spent across pre-trip + on-trip (settledSpent + unsettledSpent) */
  totalSpent: number;
  /** Pre-trip bookings dated before trip start (or before departure time on day 1) */
  preTripSpent: number;
  /** On-trip spending dated on or after trip start */
  onTripSpent: number;
  /** True remaining balance in the travel pool (can be negative if overspent!) */
  poolRemaining: number;
  /** Clamped remaining (>= 0) for progress displays */
  poolRemainingClamped: number;
  /** Over-budget amount (> 0 only if poolRemaining < 0) */
  overspentAmount: number;
  /** Percentage of totalFundedBudget used (0..100+) */
  pctUsed: number;

  /** Budget available at Day 1 start after pre-trip bookings */
  groundBudget: number;
  /** Even baseline daily target across active trip days on the ground */
  dailyBudgetEven: number;
  /** Net spend today */
  spentToday: number;
  /** Adaptive daily target for today (start-of-today remaining ÷ daysRemaining) — NO double-counting! */
  dailyBudgetForToday: number;
  /** Remaining allowance for today (dailyBudgetForToday - spentToday; can be negative) */
  todayLeft: number;
  /** Percentage of today's allowance used (0..100) */
  todayPctUsed: number;

  /** Average daily burn across elapsed active days of the trip */
  dailyBurnRate: number;
  /** Projected total on-trip spend at current burn rate */
  projectedOnTripEnd: number;
  /** Projected total trip spend (pre-trip + projected on-trip) */
  projectedTotalEnd: number;
  /** On-trip pacing delta: positive = over pace, negative = under pace */
  pacingDelta: number;

  /** All deduplicated transactions belonging to this trip (newest first) */
  tripTransactions: FinanceTransaction[];
  /** Day-by-day breakdown across trip window (excluded home days flagged with isExcluded: true) */
  dailyBreakdown: TripDailyBucket[];
  maxDaySpend: number;
  /** True if there are unsettled transactions OR the trip is past with unsettled spend */
  needsSettlement: boolean;
}

export function computeTripPoolStats(params: {
  trip: FinanceTrip;
  goal: FinanceGoal | null;
  transactions: FinanceTransaction[];
  allTrips?: FinanceTrip[];
  convertToBase: (amount: number, currency: string) => number;
  now?: Date;
}): TripPoolStats {
  const {
    trip,
    goal,
    transactions,
    allTrips = [trip],
    convertToBase,
    now = new Date(),
  } = params;

  const today = startOfDay(now);
  const start = parseLocalDateOnly(trip.start_date);
  const end = parseLocalDateOnly(trip.end_date);
  const status = getTripStatus(trip, now);

  const scheduleMeta = parseTripScheduleMeta(trip.notes);
  const excludedSet = getTripExcludedDateSet(trip);
  const activeDates = getTripActiveDates(trip);
  const totalSpanDays = start && end ? Math.max(1, differenceInCalendarDays(end, start) + 1) : 1;
  const excludedDaysCount = start && end ? Math.max(0, totalSpanDays - activeDates.length) : 0;

  const totalDays = Math.max(1, activeDates.length || totalSpanDays);
  const elapsedActiveCount = activeDates.filter(d => d <= today).length;
  const remainingActiveInclusive = activeDates.filter(d => d >= today).length;
  const remainingActiveAfterToday = activeDates.filter(d => d > today).length;

  const dayIndex = start
    ? activeDates.length > 0
      ? Math.min(totalDays, Math.max(1, elapsedActiveCount))
      : Math.min(totalDays, Math.max(1, differenceInCalendarDays(today, start) + 1))
    : 1;
  const daysRemaining = end
    ? status === 'upcoming'
      ? totalDays
      : status === 'past'
      ? 0
      : activeDates.length > 0
      ? remainingActiveInclusive
      : Math.max(1, differenceInCalendarDays(end, today) + 1)
    : 1;
  const daysLeftAfterToday = end && status === 'active'
    ? activeDates.length > 0
      ? remainingActiveAfterToday
      : Math.max(0, differenceInCalendarDays(end, today))
    : 0;
  const daysUntilTrip = start && status === 'upcoming'
    ? Math.max(0, differenceInCalendarDays(start, today))
    : 0;

  const tripTransactions = getTripTransactions(trip, transactions, allTrips);
  const startMin = parseTimeToMinutes(scheduleMeta.start_time);

  let settledSpent = 0;
  let unsettledSpent = 0;
  let preTripSpent = 0;
  let onTripSpent = 0;
  let spentToday = 0;
  const unsettledTransactions: FinanceTransaction[] = [];

  for (const tx of tripTransactions) {
    const net = tripTxNetBase(tx);
    const txDateTime = parseUkDate(tx.posted_at);
    const txDate = startOfDay(txDateTime);
    const isAlreadyDeductedFromGoal = Boolean(trip.goal_id && (tx as any).goal_id === trip.goal_id);

    if (isAlreadyDeductedFromGoal) {
      settledSpent += net;
    } else {
      unsettledSpent += net;
      unsettledTransactions.push(tx);
    }

    const { dateKey: txDateKey, minutes: txMin } = getUkDateParts(txDateTime);
    const startKey = trip.start_date ? String(trip.start_date).slice(0, 10) : null;
    const isBeforeStart =
      Boolean(startKey) &&
      (txDateKey < startKey! ||
        (txDateKey === startKey! && startMin !== null && hasExplicitTimestampTime(tx.posted_at) && txMin < startMin));

    if (isBeforeStart) {
      preTripSpent += net;
    } else {
      onTripSpent += net;
      if (isSameDay(txDate, today)) {
        spentToday += net;
      }
    }
  }

  settledSpent = Math.round(settledSpent * 100) / 100;
  unsettledSpent = Math.round(unsettledSpent * 100) / 100;
  preTripSpent = Math.round(preTripSpent * 100) / 100;
  onTripSpent = Math.round(onTripSpent * 100) / 100;
  spentToday = Math.round(spentToday * 100) / 100;

  const totalSpent = Math.round((settledSpent + unsettledSpent) * 100) / 100;

  const hasLinkedPool = Boolean(goal);
  const currentAssignedBase = goal
    ? Math.round(convertToBase(goal.assigned_amount || 0, goal.currency || 'GBP') * 100) / 100
    : 0;
  const settledOverspendBase = hasLinkedPool
    ? Math.max(0, Number(scheduleMeta.settled_overspend_base) || 0)
    : 0;

  // Total funded budget = what's currently still in assigned_amount + what was already deducted via goal_id
  // minus any overspend that was settled onto Weekly Budget instead of being funded by the pot.
  const totalFundedBudget = Math.max(
    0,
    Math.round((currentAssignedBase + Math.max(0, settledSpent) - settledOverspendBase) * 100) / 100,
  );

  // Live remaining = currentAssignedBase - unsettledSpent - settledOverspendBase (exact, zero double-deduction!)
  const poolRemaining = Math.round((currentAssignedBase - unsettledSpent - settledOverspendBase) * 100) / 100;
  const poolRemainingClamped = Math.max(0, poolRemaining);
  const overspentAmount = poolRemaining < 0 ? Math.abs(poolRemaining) : 0;
  const pctUsed = totalFundedBudget > 0 ? (Math.max(0, totalSpent) / totalFundedBudget) * 100 : 0;

  // Ground budget = budget left on Day 1 after pre-trip bookings (flights, hotels, etc.)
  const groundBudget = Math.round((totalFundedBudget - Math.max(0, preTripSpent)) * 100) / 100;
  const dailyBudgetEven = totalDays > 0 ? Math.max(0, groundBudget) / totalDays : 0;

  // Start-of-today remaining pool (before today's spend) — avoids double-counting spentToday!
  const startOfTodayRemaining = poolRemaining + spentToday;
  const dailyBudgetForToday = daysRemaining > 0 ? Math.max(0, startOfTodayRemaining) / daysRemaining : 0;
  const todayLeft = Math.round((dailyBudgetForToday - spentToday) * 100) / 100;
  const todayPctUsed = dailyBudgetForToday > 0
    ? Math.min(100, (Math.max(0, spentToday) / dailyBudgetForToday) * 100)
    : spentToday > 0
    ? 100
    : 0;

  const elapsedDays = status === 'active'
    ? (activeDates.length > 0 ? elapsedActiveCount : dayIndex)
    : status === 'past'
    ? totalDays
    : 0;
  const dailyBurnRate = elapsedDays > 0 ? Math.max(0, onTripSpent) / elapsedDays : 0;
  const projectedOnTripEnd = status === 'active'
    ? Math.max(0, onTripSpent) + dailyBurnRate * daysLeftAfterToday
    : Math.max(0, onTripSpent);
  const projectedTotalEnd = Math.max(0, preTripSpent) + projectedOnTripEnd;

  const idealOnTripSpentByNow = (elapsedDays / totalDays) * Math.max(0, groundBudget);
  const pacingDelta = Math.round((onTripSpent - idealOnTripSpentByNow) * 100) / 100;

  // Day-by-day breakdown across the full [start, end] span (with excluded home days marked)
  const dailyBreakdown: TripDailyBucket[] = [];
  if (start && end) {
    let activeDayCounter = 0;
    for (let i = 0; i < totalSpanDays; i++) {
      const d = addDays(start, i);
      const isExcluded = excludedSet.has(format(d, 'yyyy-MM-dd'));
      if (!isExcluded) activeDayCounter += 1;
      const dayTxs = tripTransactions.filter(tx => isSameDay(startOfDay(parseUkDate(tx.posted_at)), d));
      const spent = Math.round(dayTxs.reduce((s, tx) => s + tripTxNetBase(tx), 0) * 100) / 100;
      dailyBreakdown.push({
        date: d,
        dayNum: isExcluded ? 0 : activeDayCounter,
        spent,
        txCount: dayTxs.length,
        transactions: dayTxs,
        isFuture: d > today,
        isToday: isSameDay(d, today),
        isExcluded,
      });
    }
  }

  const maxDaySpend = Math.max(dailyBudgetEven, ...dailyBreakdown.map(d => Math.max(0, d.spent)));
  const needsSettlement = Boolean(hasLinkedPool && unsettledTransactions.length > 0);

  return {
    status,
    hasLinkedPool,
    totalDays,
    excludedDaysCount,
    scheduleMeta,
    dayIndex,
    daysRemaining,
    daysUntilTrip,
    daysLeftAfterToday,
    totalFundedBudget,
    currentAssignedBase,
    settledSpent,
    unsettledSpent,
    unsettledTransactions,
    totalSpent,
    preTripSpent,
    onTripSpent,
    poolRemaining,
    poolRemainingClamped,
    overspentAmount,
    pctUsed,
    groundBudget,
    dailyBudgetEven,
    spentToday,
    dailyBudgetForToday,
    todayLeft,
    todayPctUsed,
    dailyBurnRate,
    projectedOnTripEnd,
    projectedTotalEnd,
    pacingDelta,
    tripTransactions,
    dailyBreakdown,
    maxDaySpend,
    needsSettlement,
  };
}

export interface PoolFundedTxEntry {
  tx: FinanceTransaction;
  kind: 'trip' | 'pot';
  poolKey: string;
  poolName: string;
  tripId?: string | null;
  goalId?: string | null;
  color: string;
  amountBase: number;
  dateKey: string;
}

export interface PoolFundedDayBucket {
  dateKey: string;
  tripTotal: number;
  potTotal: number;
  total: number;
  entries: PoolFundedTxEntry[];
}

export interface PoolFundedSummaryItem {
  poolKey: string;
  kind: 'trip' | 'pot';
  poolName: string;
  tripId?: string | null;
  goalId?: string | null;
  color: string;
  totalSpentInRange: number;
  txCount: number;
  entries: PoolFundedTxEntry[];
  poolRemainingBase: number | null;
  poolTargetBase: number | null;
}

export interface PoolAndTripSpendRangeResult {
  entries: PoolFundedTxEntry[];
  byDayKey: Map<string, PoolFundedDayBucket>;
  byPool: PoolFundedSummaryItem[];
  totalTripSpend: number;
  totalPotSpend: number;
  totalPoolSpend: number;
}

/**
 * Collects all Trip Pool and Savings Pot expenses within [startDate, endDate]
 * so Weekly Budget and Monthly Report can display them in a distinct visual format
 * WITHOUT dipping into weekly or monthly living budgets.
 */
export function computePoolAndTripSpendInRange(params: {
  transactions: FinanceTransaction[];
  trips: FinanceTrip[];
  goals: FinanceGoal[];
  startDate: Date;
  endDate: Date;
  convertToBase: (amount: number, currency: string) => number;
  alreadyDeduplicated?: boolean;
}): PoolAndTripSpendRangeResult {
  const {
    transactions,
    trips,
    goals,
    startDate,
    endDate,
    convertToBase,
    alreadyDeduplicated = false,
  } = params;

  const cleanedTxs = alreadyDeduplicated
    ? transactions
    : deduplicateTransactions(transactions).cleaned;

  const rangeStart = startOfDay(startDate);
  const rangeEnd = endOfDay(endDate);
  const goalById = new Map(goals.map(g => [g.id, g]));

  // Any trip spend that spilled over into Weekly/Monthly spending after the Trip Fund ran out
  // must NOT also be counted as "pool-funded (excluded from weekly cap)" — avoids double-counting.
  const tripExcessMap =
    trips.length > 0 && goals.length > 0
      ? computeTripOverspendByTxId({
          transactions: cleanedTxs,
          trips,
          goals,
          convertToBase,
          alreadyDeduplicated: true,
        })
      : new Map<string, TripExcessTxInfo>();

  const entries: PoolFundedTxEntry[] = [];
  const byDayKey = new Map<string, PoolFundedDayBucket>();
  const byPoolMap = new Map<string, PoolFundedSummaryItem>();

  for (const tx of cleanedTxs) {
    if (isInternalTransferLike(tx)) continue;
    if (tx.is_reimbursable) continue;
    if (tx.is_fixed || (tx as any).fixed_expense_id) continue;

    const isRefundCredit = tx.amount > 0 && Boolean((tx as any).is_refund);
    if (tx.amount >= 0 && !isRefundCredit) continue;

    const txDate = parseUkDate(tx.posted_at);
    if (!txDate || isNaN(txDate.getTime())) continue;
    if (txDate < rangeStart || txDate > rangeEnd) continue;

    const dateKey = format(txDate, 'yyyy-MM-dd');
    const matchedTrip = resolveTripForTransaction(tx, trips);
    const txGoalId = (tx as any).goal_id as string | null | undefined;
    const isManualTravel = Boolean((tx as any).is_travel_spend) && !isTxExcludedFromTrip(tx);

    let entry: PoolFundedTxEntry | null = null;

    if (matchedTrip) {
      const excessInfo = tripExcessMap.get(tx.id);
      const poolCoveredAmount = excessInfo ? excessInfo.coveredByTripPot : tripTxNetBase(tx);
      if (Math.abs(poolCoveredAmount) <= 0.005) {
        // 100% of this transaction spilled over into Weekly Spending Allowance
        continue;
      }
      const linkedGoal = matchedTrip.goal_id ? goalById.get(matchedTrip.goal_id) || null : null;
      entry = {
        tx,
        kind: 'trip',
        poolKey: `trip:${matchedTrip.id}`,
        poolName: matchedTrip.name || linkedGoal?.name || 'Holiday Trip',
        tripId: matchedTrip.id,
        goalId: matchedTrip.goal_id || null,
        color: linkedGoal?.color || '#0ea5e9',
        amountBase: poolCoveredAmount,
        dateKey,
      };
    } else if (txGoalId) {
      const goal = goalById.get(txGoalId) || null;
      entry = {
        tx,
        kind: 'pot',
        poolKey: `pot:${txGoalId}`,
        poolName: goal?.name || 'Savings Pot',
        tripId: null,
        goalId: txGoalId,
        color: goal?.color || '#6366f1',
        amountBase: isRefundCredit ? -Math.abs(baseAmt(tx)) : Math.abs(baseAmt(tx)),
        dateKey,
      };
    } else if (isManualTravel) {
      entry = {
        tx,
        kind: 'trip',
        poolKey: 'trip:travel',
        poolName: 'Travel Pool',
        tripId: null,
        goalId: null,
        color: '#0ea5e9',
        amountBase: tripTxNetBase(tx),
        dateKey,
      };
    }

    if (!entry) continue;
    entries.push(entry);

    // Day bucket
    const dayBucket = byDayKey.get(dateKey) || {
      dateKey,
      tripTotal: 0,
      potTotal: 0,
      total: 0,
      entries: [],
    };
    if (entry.kind === 'trip') {
      dayBucket.tripTotal += entry.amountBase;
    } else {
      dayBucket.potTotal += entry.amountBase;
    }
    dayBucket.total += entry.amountBase;
    dayBucket.entries.push(entry);
    byDayKey.set(dateKey, dayBucket);

    // Pool summary
    const poolSummary = byPoolMap.get(entry.poolKey) || {
      poolKey: entry.poolKey,
      kind: entry.kind,
      poolName: entry.poolName,
      tripId: entry.tripId,
      goalId: entry.goalId,
      color: entry.color,
      totalSpentInRange: 0,
      txCount: 0,
      entries: [],
      poolRemainingBase: null,
      poolTargetBase: null,
    };
    poolSummary.totalSpentInRange += entry.amountBase;
    poolSummary.txCount += 1;
    poolSummary.entries.push(entry);
    byPoolMap.set(entry.poolKey, poolSummary);
  }

  // Sort entries newest-first & clamp bucket totals at 0 for clean visual bars
  entries.sort((a, b) => parseUkDate(b.tx.posted_at).getTime() - parseUkDate(a.tx.posted_at).getTime());

  byDayKey.forEach((bucket) => {
    bucket.tripTotal = Math.max(0, Math.round(bucket.tripTotal * 100) / 100);
    bucket.potTotal = Math.max(0, Math.round(bucket.potTotal * 100) / 100);
    bucket.total = Math.max(0, Math.round((bucket.tripTotal + bucket.potTotal) * 100) / 100);
    bucket.entries.sort((a, b) => parseUkDate(b.tx.posted_at).getTime() - parseUkDate(a.tx.posted_at).getTime());
  });

  // Compute remaining pool balance for each grouped pool summary
  const byPool = Array.from(byPoolMap.values()).map((item) => {
    item.totalSpentInRange = Math.max(0, Math.round(item.totalSpentInRange * 100) / 100);
    item.entries.sort((a, b) => parseUkDate(b.tx.posted_at).getTime() - parseUkDate(a.tx.posted_at).getTime());

    if (item.kind === 'trip' && item.tripId) {
      const trip = trips.find(t => t.id === item.tripId);
      if (trip) {
        const linkedGoal = trip.goal_id ? goalById.get(trip.goal_id) || null : null;
        if (linkedGoal) {
          const stats = computeTripPoolStats({
            trip,
            goal: linkedGoal,
            transactions: cleanedTxs,
            allTrips: trips,
            convertToBase,
          });
          item.poolRemainingBase = stats.poolRemainingClamped;
          item.poolTargetBase = stats.totalFundedBudget;
        }
      }
    } else if (item.kind === 'pot' && item.goalId) {
      const goal = goalById.get(item.goalId);
      if (goal) {
        item.poolRemainingBase = Math.max(0, convertToBase(goal.assigned_amount || 0, goal.currency));
        item.poolTargetBase = convertToBase(goal.target_amount || 0, goal.currency);
      }
    }

    return item;
  }).sort((a, b) => b.totalSpentInRange - a.totalSpentInRange);

  const totalTripSpend = Math.round(
    byPool.filter(p => p.kind === 'trip').reduce((s, p) => s + p.totalSpentInRange, 0) * 100
  ) / 100;
  const totalPotSpend = Math.round(
    byPool.filter(p => p.kind === 'pot').reduce((s, p) => s + p.totalSpentInRange, 0) * 100
  ) / 100;

  return {
    entries,
    byDayKey,
    byPool,
    totalTripSpend,
    totalPotSpend,
    totalPoolSpend: Math.round((totalTripSpend + totalPotSpend) * 100) / 100,
  };
}

export interface TripExcessTxInfo {
  tx: FinanceTransaction;
  trip: FinanceTrip;
  /** Positive amount spilling over into weekly/monthly spending (negative if a refund reduced prior excess) */
  excessAmount: number;
  /** Portion of this transaction covered by the Trip Fund pot */
  coveredByTripPot: number;
}

/**
 * Chronologically walks each trip's transactions against its linked Trip Fund (`totalFundedBudget`).
 * - While cumulative trip spend <= Trip Fund, excessAmount is 0 (100% funded by the Trip Pot).
 * - Once the Trip Fund runs out, any further spending (including the crossing portion of the
 *   transaction that exhausts the pot) spills over into Weekly Spending Allowance as excess.
 */
export function computeTripOverspendByTxId(params: {
  transactions: FinanceTransaction[];
  trips: FinanceTrip[];
  goals: FinanceGoal[];
  convertToBase?: (amount: number, currency: string) => number;
  alreadyDeduplicated?: boolean;
}): Map<string, TripExcessTxInfo> {
  const {
    transactions,
    trips,
    goals,
    convertToBase = (a) => a,
    alreadyDeduplicated = false,
  } = params;

  const result = new Map<string, TripExcessTxInfo>();
  if (!trips || trips.length === 0) return result;

  const cleanedTxs = alreadyDeduplicated
    ? transactions
    : deduplicateTransactions(transactions).cleaned;

  const goalById = new Map((goals || []).map(g => [g.id, g]));

  // Group matched trip transactions by trip.id in a single pass
  const txsByTripId = new Map<string, FinanceTransaction[]>();
  for (const tx of cleanedTxs) {
    const matchedTrip = resolveTripForTransaction(tx, trips);
    if (!matchedTrip) continue;
    const list = txsByTripId.get(matchedTrip.id);
    if (list) list.push(tx);
    else txsByTripId.set(matchedTrip.id, [tx]);
  }

  for (const trip of trips) {
    const linkedGoal = trip.goal_id ? goalById.get(trip.goal_id) || null : null;
    // If trip has a goal_id that isn't in `goals` (e.g. caller omitted goals or legacy deleted goal), skip safely.
    if (trip.goal_id && !linkedGoal) continue;
    // If trip has NO linked pool at all: for past trips leave historical weeks untouched;
    // for active/upcoming trips treat potBudget as £0 so spend flows into Weekly Budget instead of vanishing.
    if (!trip.goal_id && getTripStatus(trip) === 'past') continue;

    const tripTxs = txsByTripId.get(trip.id);
    if (!tripTxs || tripTxs.length === 0) continue;

    // Sort oldest-first so excess always lands on the exact day/week where the trip fund runs out
    tripTxs.sort((a, b) => {
      const diff = parseUkDate(a.posted_at).getTime() - parseUkDate(b.posted_at).getTime();
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });

    // Compute total funded budget for this trip pot (current assigned + already-settled pot spends - settled overspend)
    let potBudget = 0;
    if (linkedGoal) {
      let settledSpent = 0;
      for (const tx of tripTxs) {
        if (trip.goal_id && (tx as any).goal_id === trip.goal_id) {
          settledSpent += tripTxNetBase(tx);
        }
      }
      const settledOverspendBase = Math.max(0, Number(parseTripScheduleMeta(trip.notes).settled_overspend_base) || 0);
      const currentAssignedBase = Math.round(convertToBase(linkedGoal.assigned_amount || 0, linkedGoal.currency || 'GBP') * 100) / 100;
      potBudget = Math.max(0, Math.round((currentAssignedBase + Math.max(0, settledSpent) - settledOverspendBase) * 100) / 100);
    }

    let runningSpend = 0;
    for (const tx of tripTxs) {
      const net = tripTxNetBase(tx); // +expense, -refund
      const prevSpend = runningSpend;
      runningSpend = Math.max(0, Math.round((runningSpend + net) * 100) / 100);

      const prevExcess = Math.max(0, prevSpend - potBudget);
      const newExcess = Math.max(0, runningSpend - potBudget);
      const excessDelta = Math.round((newExcess - prevExcess) * 100) / 100;

      if (Math.abs(excessDelta) > 0.005) {
        result.set(tx.id, {
          tx,
          trip,
          excessAmount: excessDelta,
          coveredByTripPot: Math.round((net - excessDelta) * 100) / 100,
        });
      }
    }
  }

  return result;
}

export type TripPacingTone = 'celebrate' | 'good' | 'neutral' | 'caution' | 'warn' | 'danger';

export interface TripPacingAdvice {
  tone: TripPacingTone;
  badge: string;
  headline: string;
  message: string;
}

/**
 * Generates dynamic, plain-English trip pacing advice ("Go crazy!" vs "Slow down")
 * based on remaining Trip Fund balance, elapsed vs remaining days, and active weekly backup allowance.
 */
export function computeTripPacingAdvice(params: {
  stats: TripPoolStats;
  weeklyBackupRemaining?: number;
  fmt: (n: number) => string;
}): TripPacingAdvice | null {
  const { stats, weeklyBackupRemaining = 0, fmt } = params;

  if (!stats.hasLinkedPool || stats.totalFundedBudget <= 0) {
    return null;
  }

  const daysRemaining = Math.max(1, stats.daysRemaining);
  const daysLeftAfterToday = Math.max(0, stats.daysLeftAfterToday);
  const dailyEven = Math.max(0, stats.dailyBudgetEven);
  const dailyToday = Math.max(0, stats.dailyBudgetForToday);
  const remainingNow = stats.poolRemaining;
  const spentToday = Math.max(0, stats.spentToday);

  // 1. Trip Fund exhausted (at or below £0) -> excess taps into weekly allowance
  if (remainingNow <= 0.005) {
    const overAmt = Math.max(0, stats.overspentAmount);
    const overHeadline = overAmt > 0.01
      ? `Trip Fund empty — ${fmt(overAmt)} over`
      : `Trip Fund empty — next spend taps weekly backup`;
    if (weeklyBackupRemaining > 0.01) {
      const backupPerDay = weeklyBackupRemaining / daysRemaining;
      return {
        tone: 'danger',
        badge: 'Backup Active',
        headline: overHeadline,
        message: `${overAmt > 0.01 ? 'Extra spend is now drawing' : 'Any further trip spend will draw'} from this week's allowance (${fmt(weeklyBackupRemaining)} left${daysRemaining > 1 ? `, ~${fmt(backupPerDay)}/day for ${daysRemaining}d` : ''}). Slow down if you want to sweep the rest to Stash.`,
      };
    }
    return {
      tone: 'danger',
      badge: 'Over Budget',
      headline: `Trip Fund & weekly backup used up`,
      message: `${overAmt > 0.01 ? `You're ${fmt(overAmt)} past your trip fund` : `You've used your full trip fund`} and this week's allowance — slow down now, as extra spend will pull from Savings Stash.`,
    };
  }

  // 2. Final day of the trip with money left
  if (daysLeftAfterToday === 0) {
    if (dailyEven > 0 && remainingNow >= Math.max(25, dailyEven * 1.25)) {
      return {
        tone: 'celebrate',
        badge: 'Final Day Splurge',
        headline: `Go crazy — ${fmt(remainingNow)} left for your last day!`,
        message: `You crushed your trip budget with ${fmt(remainingNow)} still sitting in your pot (vs ${fmt(dailyEven)}/day planned). Treat yourself to a big dinner or gifts — anything unused stays saved.`,
      };
    }
    return {
      tone: 'good',
      badge: 'Final Day',
      headline: `Final day — ${fmt(remainingNow)} left to enjoy`,
      message: `You paced this trip well! You have ${fmt(remainingNow)} left to spend today before heading home.`,
    };
  }

  // Guard: if pre-trip bookings consumed groundBudget (dailyEven === 0) yet poolRemaining > 0 (e.g. refund)
  if (dailyEven <= 0.01) {
    const perDay = remainingNow / daysRemaining;
    return {
      tone: 'neutral',
      badge: 'Trip Balance',
      headline: `${fmt(remainingNow)} left · ${fmt(perDay)}/day`,
      message: `You have ${fmt(remainingNow)} remaining across your ${daysRemaining} remaining days.`,
    };
  }

  // True remaining daily pace WITHOUT double-dividing today:
  // - If she already spent today's full share (spentToday >= dailyToday), remainingNow is strictly for daysLeftAfterToday.
  // - Otherwise, today is still in progress, so her adaptive daily allowance is dailyToday = (remainingNow + spentToday) / daysRemaining.
  const todayShareUsed = spentToday >= dailyToday - 0.01;
  const effectiveDailyLeft = todayShareUsed
    ? remainingNow / daysLeftAfterToday
    : dailyToday;
  const effectiveDaysCount = todayShareUsed ? daysLeftAfterToday : daysRemaining;
  const daysPhrase = todayShareUsed
    ? `${effectiveDaysCount} day${effectiveDaysCount === 1 ? '' : 's'} after today`
    : `${effectiveDaysCount} day${effectiveDaysCount === 1 ? '' : 's'} left`;

  // Compare against schedule:
  // - aheadAmount: how much over the even end-of-today schedule she is (positive = spending fast)
  // - bankedSurplus: how much extra she banked before today started (avoids false "Go crazy!" on Day 1 morning)
  const idealEndOfToday = (stats.dayIndex / Math.max(1, stats.totalDays)) * Math.max(0, stats.groundBudget);
  const aheadAmount = Math.round((stats.onTripSpent - idealEndOfToday) * 100) / 100;

  const expectedAtStartOfToday = (daysRemaining / Math.max(1, stats.totalDays)) * Math.max(0, stats.groundBudget);
  const startOfTodayPool = remainingNow + spentToday;
  const bankedSurplus = Math.round((startOfTodayPool - expectedAtStartOfToday) * 100) / 100;
  const paceRatio = effectiveDailyLeft / dailyEven;

  // 3. Spending significantly ahead of schedule -> Slow down!
  if (aheadAmount > Math.max(15, dailyEven * 0.6) || paceRatio < 0.72) {
    const aheadText = aheadAmount > 1 ? `${fmt(aheadAmount)} ahead of schedule` : `burning fast`;
    return {
      tone: 'warn',
      badge: 'Slow Down',
      headline: `Slow down — you're ${aheadText}`,
      message: `You're averaging ${fmt(stats.dailyBurnRate)}/day vs your ${fmt(dailyEven)}/day target. Aim for ${fmt(effectiveDailyLeft)}/day across your ${daysPhrase} to hit your trip goal.`,
    };
  }

  // 4. Moderately ahead of pace -> Ease off slightly
  if (aheadAmount > Math.max(8, dailyEven * 0.2) || paceRatio < 0.88) {
    return {
      tone: 'caution',
      badge: 'Ease Off',
      headline: `Slightly ahead — ${fmt(Math.max(0, aheadAmount))} over pace`,
      message: `You have ${fmt(remainingNow)} left. Keep it around ${fmt(effectiveDailyLeft)}/day (down from ${fmt(dailyEven)}/day) across your ${daysPhrase} to finish on target.`,
    };
  }

  // 5. Big surplus banked (from Day 2 onwards) -> Go crazy!
  if (
    stats.dayIndex >= 2 &&
    (bankedSurplus >= Math.max(25, dailyEven * 0.45) || paceRatio >= 1.25) &&
    paceRatio >= 1.15
  ) {
    return {
      tone: 'celebrate',
      badge: 'Go Crazy!',
      headline: `Go crazy — you're ${fmt(Math.max(0, bankedSurplus))} under schedule!`,
      message: `You've got ${fmt(remainingNow)} left — that's ${fmt(effectiveDailyLeft)}/day across your ${daysPhrase} (up from your ${fmt(dailyEven)}/day target). Treat yourself!`,
    };
  }

  // 6. Comfortably under schedule (from Day 2 onwards)
  if (stats.dayIndex >= 2 && bankedSurplus >= Math.max(10, dailyEven * 0.15) && paceRatio >= 1.05) {
    return {
      tone: 'good',
      badge: 'Ahead of Goal',
      headline: `Plenty of room — ${fmt(bankedSurplus)} saved vs plan`,
      message: `You're pacing nicely with ${fmt(remainingNow)} left (~${fmt(effectiveDailyLeft)}/day across your ${daysPhrase}). Room for an extra treat or nice dinner!`,
    };
  }

  // 7. Right on track
  return {
    tone: 'neutral',
    badge: 'On Track',
    headline: `Right on pace · ${fmt(effectiveDailyLeft)}/day`,
    message: `You have ${fmt(remainingNow)} left across your ${daysPhrase} — right in line with your ${fmt(dailyEven)}/day plan.`,
  };
}


