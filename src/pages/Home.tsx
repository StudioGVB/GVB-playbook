import { useState } from 'react';
import { FinanceDashboard } from '@/components/finance/FinanceDashboard';
import { TravelHome } from '@/components/finance/TravelHome';
import { useFinanceTrips } from '@/hooks/useFinanceTrips';
import { useFinanceData } from '@/hooks/useFinanceData';
import { getActiveTripOnDate } from '@/lib/tripEngine';
import { Button } from '@/components/ui/button';
import { Plane } from 'lucide-react';

export default function Home() {
  const { trips, loading: tripsLoading } = useFinanceTrips();
  const { goals, transactions, categories, loading: financeLoading, settings } = useFinanceData();
  const [forceBudget, setForceBudget] = useState(false);

  const activeTrip = getActiveTripOnDate(new Date(), trips);

  if (!tripsLoading && !financeLoading && activeTrip && !forceBudget) {
    const goal = activeTrip.goal_id ? goals.find(g => g.id === activeTrip.goal_id) || null : null;
    return (
      <div className="py-1 sm:py-3">
        <TravelHome
          trip={activeTrip}
          goal={goal}
          transactions={transactions}
          categories={categories}
          currency={settings?.base_currency || 'GBP'}
          onExitToBudget={() => setForceBudget(true)}
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {!tripsLoading && activeTrip && forceBudget && (
        <div className="max-w-5xl mx-auto rounded-2xl border-2 border-sky-300 bg-sky-50/90 px-4 py-2.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0 text-xs sm:text-sm font-semibold text-sky-900">
            <Plane className="w-4 h-4 text-sky-600 shrink-0" />
            <span className="truncate">Holiday Mode Active · {activeTrip.name}</span>
          </div>
          <Button
            size="sm"
            onClick={() => setForceBudget(false)}
            className="bg-sky-500 hover:bg-sky-600 text-white text-xs font-bold h-8 shrink-0"
          >
            Back to Holiday Hub
          </Button>
        </div>
      )}
      <FinanceDashboard />
    </div>
  );
}
