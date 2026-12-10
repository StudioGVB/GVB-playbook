import { useMemo } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { PieChart as PieChartIcon } from 'lucide-react';
import { PieChart as RechartsPieChart, Pie, Cell, Tooltip, ResponsiveContainer } from 'recharts';
import type { FinanceTransaction, FinanceCategory } from '@/hooks/useFinanceData';
import type { FinanceTrip } from '@/hooks/useFinanceTrips';
import { formatCurrency } from '@/lib/financeUtils';
import { getTripTransactions, tripTxNetBase } from '@/lib/tripEngine';

interface TripCategoryBreakdownProps {
  tripId: string;
  trip?: FinanceTrip;
  startDate?: string | null;
  endDate?: string | null;
  goalId?: string | null;
  transactions: FinanceTransaction[];
  allTrips?: FinanceTrip[];
  categories: FinanceCategory[];
  className?: string;
  currency?: string;
}

const FALLBACK_COLORS = [
  '#06B6D4', '#F59E0B', '#10B981', '#EC4899', '#8B5CF6',
  '#3B82F6', '#EF4444', '#F97316', '#6366F1', '#84CC16',
];

export function TripCategoryBreakdown({
  tripId,
  trip,
  startDate,
  endDate,
  goalId,
  transactions,
  allTrips,
  categories,
  className,
  currency = 'GBP',
}: TripCategoryBreakdownProps) {
  const fmt = (n: number) => formatCurrency(n, currency);

  const data = useMemo(() => {
    const syntheticTrip: FinanceTrip = trip || {
      id: tripId,
      user_id: '',
      name: '',
      start_date: startDate || null,
      end_date: endDate || null,
      goal_id: goalId || null,
      checklist: [],
      notes: null,
      created_at: '',
      updated_at: '',
    };

    const tripTxs = getTripTransactions(syntheticTrip, transactions, allTrips || [syntheticTrip]);

    const totals = new Map<string, { name: string; color: string; amount: number; count: number }>();
    const refundsByCategory = new Map<string, number>();

    const resolveCategoryInfo = (tx: FinanceTransaction) => {
      const cat = tx.category_id ? categories.find(c => c.id === tx.category_id) : null;
      let name = cat?.name || 'Uncategorized';
      let color = cat?.color;

      // Smart description inference if uncategorized
      if (!cat) {
        const desc = `${tx.merchant || ''} ${tx.description || ''}`.toLowerCase();
        if (desc.includes('hotel') || desc.includes('booking.com') || desc.includes('airbnb') || desc.includes('hostel')) {
          name = 'Hotels / Stay';
          color = '#06B6D4';
        } else if (desc.includes('flight') || desc.includes('ryanair') || desc.includes('easyjet') || desc.includes('qantas') || desc.includes('virgin') || desc.includes('airline') || desc.includes('jet2') || desc.includes('ba ')) {
          name = 'Flights';
          color = '#3B82F6';
        } else if (desc.includes('uber') || desc.includes('taxi') || desc.includes('bolt') || desc.includes('train') || desc.includes('tfl') || desc.includes('metro')) {
          name = 'Transport';
          color = '#6366F1';
        } else if (desc.includes('restaurant') || desc.includes('cafe') || desc.includes('pub') || desc.includes('bar') || desc.includes('coffee') || desc.includes('eat')) {
          name = 'Food & Drink';
          color = '#F97316';
        }
      }
      return { name, color };
    };

    // Pass 1: total all expenses & collect refunds by category (order-independent!)
    for (const tx of tripTxs) {
      const net = tripTxNetBase(tx);
      if (Math.abs(net) <= 0.004) continue;
      const { name, color } = resolveCategoryInfo(tx);

      if (net < 0) {
        refundsByCategory.set(name, (refundsByCategory.get(name) || 0) + Math.abs(net));
        continue;
      }

      const existing = totals.get(name);
      if (existing) {
        existing.amount += net;
        existing.count += 1;
      } else {
        totals.set(name, {
          name,
          color: color || FALLBACK_COLORS[totals.size % FALLBACK_COLORS.length],
          amount: net,
          count: 1,
        });
      }
    }

    // Pass 2: subtract refunds from matching categories, spilling any excess into unallocatedRefunds
    let unallocatedRefunds = 0;
    refundsByCategory.forEach((refundAmt, name) => {
      const existing = totals.get(name);
      if (existing) {
        existing.amount -= refundAmt;
      } else {
        unallocatedRefunds += refundAmt;
      }
    });

    // Clamp negative per-category remainders cleanly into unallocatedRefunds
    const rows = Array.from(totals.values())
      .map(r => {
        if (r.amount < 0) {
          unallocatedRefunds += Math.abs(r.amount);
          return { ...r, amount: 0 };
        }
        return { ...r, amount: Math.round(r.amount * 100) / 100 };
      })
      .filter(r => r.amount > 0.004)
      .sort((a, b) => b.amount - a.amount);

    const grossRowsTotal = rows.reduce((s, r) => s + r.amount, 0);
    const total = Math.max(0, Math.round((grossRowsTotal - unallocatedRefunds) * 100) / 100);
    return { rows, total };
  }, [tripId, trip, startDate, endDate, goalId, transactions, allTrips, categories]);

  if (data.rows.length === 0) {
    return (
      <Card className={className}>
        <CardContent className="p-4 sm:p-5">
          <div className="flex items-center justify-between mb-2">
            <p className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground flex items-center gap-1.5">
              <PieChartIcon className="w-3.5 h-3.5" /> Spending Breakdown
            </p>
          </div>
          <p className="text-xs text-muted-foreground">
            No spending recorded for this trip yet. Sync your banks, log cash expenses, or link pre-trip bookings to see your breakdown.
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className={className}>
      <CardContent className="p-4 sm:p-5">
        <div className="flex items-center justify-between mb-3.5">
          <p className="text-[11px] font-bold uppercase tracking-widest text-slate-500 flex items-center gap-1.5">
            <PieChartIcon className="w-3.5 h-3.5 text-sky-500" /> Spending Breakdown
          </p>
          <Badge variant="secondary" className="text-[10px] bg-sky-500/10 text-sky-700 dark:text-sky-300 tabular-nums">
            {fmt(data.total)} total
          </Badge>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-4 sm:gap-6 items-center">
          {/* Donut Chart */}
          <div className="md:col-span-5 relative h-44 sm:h-52 flex items-center justify-center">
            <ResponsiveContainer width="100%" height="100%">
              <RechartsPieChart>
                <Pie
                  data={data.rows}
                  dataKey="amount"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  innerRadius={52}
                  outerRadius={76}
                  paddingAngle={3}
                  isAnimationActive={false}
                >
                  {data.rows.map((entry, index) => (
                    <Cell key={`cell-${index}`} fill={entry.color} stroke="transparent" />
                  ))}
                </Pie>
                <Tooltip
                  formatter={(value: number) => [fmt(value), 'Spent']}
                  contentStyle={{
                    backgroundColor: 'rgba(15, 23, 42, 0.92)',
                    border: 'none',
                    borderRadius: '10px',
                    color: '#fff',
                    fontSize: '12px',
                  }}
                />
              </RechartsPieChart>
            </ResponsiveContainer>
            <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
              <span className="text-base sm:text-xl font-black tabular-nums text-slate-900 dark:text-foreground">
                {fmt(data.total)}
              </span>
              <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider">Total</span>
            </div>
          </div>

          {/* Category List */}
          <div className="md:col-span-7 space-y-2">
            {data.rows.map(r => {
              const pct = (r.amount / data.total) * 100;
              return (
                <div key={r.name} className="flex items-center justify-between gap-2 text-xs sm:text-sm">
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <div className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ backgroundColor: r.color }} />
                    <span className="font-semibold text-slate-800 dark:text-foreground truncate">{r.name}</span>
                    <span className="text-[10px] text-slate-400 tabular-nums shrink-0">
                      ({r.count})
                    </span>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0 text-right">
                    <span className="text-[11px] text-slate-400 font-medium tabular-nums w-8 text-right">
                      {pct.toFixed(0)}%
                    </span>
                    <span className="font-bold tabular-nums text-slate-900 dark:text-foreground min-w-[60px] text-right">
                      {fmt(r.amount)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
