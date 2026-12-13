import { useState, useEffect, useMemo, lazy, Suspense } from 'react';
import { FinanceDashboard } from '@/components/finance/FinanceDashboard';
import { useFinanceTrips } from '@/hooks/useFinanceTrips';
import { useFinanceData } from '@/hooks/useFinanceData';
import { getActiveTripAtDateTime } from '@/lib/tripEngine';
import { Button } from '@/components/ui/button';
import { Plane } from 'lucide-react';

const TravelHome = lazy(() =>
  import('@/components/finance/TravelHome').then(m => ({ default: m.TravelHome }))
);

export default function Home() {
  const { trips, loading: tripsLoading } = useFinanceTrips();
  const { goals, transactions, categories, loading: financeLoading, settings } = useFinanceData();
  const [forceBudget, setForceBudget] = useState(false);
  const [nowMinute, setNowMinute] = useState(() => Math.floor(Date.now() / 60000));

  useEffect(() => {
    const id = setInterval(() => {
      setNowMinute(Math.floor(Date.now() / 60000));
    }, 30000);
    return () => clearInterval(id);
  }, []);

  const activeTrip = useMemo(() => getActiveTripAtDateTime(new Date(), trips), [trips, nowMinute]);

  if (!tripsLoading && !financeLoading && activeTrip && !forceBudget) {
    const goal = activeTrip.goal_id ? goals.find(g => g.id === activeTrip.goal_id) || null : null;
    return (
      <Suspense fallback={<div className="max-w-5xl mx-auto h-64 rounded-3xl bg-slate-100 animate-pulse" />}>
        <TravelHome
          trip={activeTrip}
          goal={goal}
          transactions={transactions}
          categories={categories}
          currency={settings?.base_currency || 'GBP'}
          onExitToBudget={() => setForceBudget(true)}
        />
      </Suspense>
    );
  }

  return (
    <div className="space-y-4">
      {!tripsLoading && activeTrip && forceBudget && (
        <div className="max-w-5xl mx-auto rounded-2xl border border-sky-200/90 bg-white shadow-2xs px-3.5 py-2.5 flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-sky-100 flex items-center justify-center shrink-0">
              <Plane className="w-3.5 h-3.5 text-sky-600" />
            </div>
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-wider text-sky-600 leading-none">
                Holiday Mode Active
              </p>
              <p className="text-xs sm:text-sm font-bold text-slate-900 truncate mt-0.5">
                {activeTrip.name}
              </p>
            </div>
          </div>
          <Button
            size="sm"
            onClick={() => setForceBudget(false)}
            className="bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold h-8 px-3 rounded-xl shrink-0"
          >
            Holiday Hub
          </Button>
        </div>
      )}
      <FinanceDashboard />
    </div>
  );
}
