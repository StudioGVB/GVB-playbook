import { useState, useEffect, useCallback, useContext } from 'react';
import { FinanceContext } from '@/contexts/FinanceContext';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { startOfWeek, format } from 'date-fns';
import { toast } from 'sonner';

export interface WeeklyBoost {
  id: string;
  user_id: string;
  goal_id: string;
  amount: number;
  week_start: string;
  note: string | null;
  created_at: string;
}

export function useWeeklyBoostsState() {
  const { user } = useAuth();
  const [boosts, setBoosts] = useState<WeeklyBoost[]>([]);
  const [loading, setLoading] = useState(true);

  const currentWeekStart = format(startOfWeek(new Date(), { weekStartsOn: 1 }), 'yyyy-MM-dd');

  const fetchBoosts = useCallback(async () => {
    if (!user) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const { data, error } = await supabase
        .from('finance_weekly_boosts' as any)
        .select('*')
        .eq('user_id', user.id);
      if (error) throw error;
      setBoosts((data as any) || []);
    } catch (err) {
      console.error('Boosts fetch error', err);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => { fetchBoosts(); }, [fetchBoosts]);

  const addBoost = async (goalId: string, amount: number, note?: string, weekStart?: string, silent = false): Promise<boolean> => {
    if (!user) return false;
    const liveWeekStart = weekStart || format(startOfWeek(new Date(), { weekStartsOn: 1 }), 'yyyy-MM-dd');
    const { error } = await supabase
      .from('finance_weekly_boosts' as any)
      .insert({
        user_id: user.id,
        goal_id: goalId,
        amount,
        week_start: liveWeekStart,
        note: note || null,
      } as any);
    if (error) {
      toast.error('Failed to save weekly budget adjustment');
      return false;
    }
    if (!silent && amount >= 0) {
      toast.success(`Added boost of £${amount.toFixed(2)} for this week`);
    }
    await fetchBoosts();
    return true;
  };

  const addBoostBatch = async (
    items: { goalId: string; amount: number; weekStart: string; note?: string }[]
  ): Promise<boolean> => {
    if (!user || items.length === 0) return false;
    const rows = items.map(item => ({
      user_id: user.id,
      goal_id: item.goalId,
      amount: item.amount,
      week_start: item.weekStart,
      note: item.note || null,
    }));
    const { error } = await supabase
      .from('finance_weekly_boosts' as any)
      .insert(rows as any);
    if (error) {
      toast.error('Failed to schedule weekly pot deductions');
      return false;
    }
    await fetchBoosts();
    return true;
  };

  const removeBoost = async (id: string): Promise<boolean> => {
    const { error } = await supabase
      .from('finance_weekly_boosts' as any)
      .delete()
      .eq('id', id);
    if (error) {
      toast.error('Failed to remove adjustment');
      return false;
    }
    await fetchBoosts();
    return true;
  };

  const totalBoostThisWeek = boosts
    .filter(b => b.week_start === currentWeekStart)
    .reduce((s, b) => s + b.amount, 0);

  return { boosts, loading, addBoost, addBoostBatch, removeBoost, totalBoostThisWeek, refetch: fetchBoosts };
}

export function useWeeklyBoosts() {
  const context = useContext(FinanceContext);
  if (!context) {
    throw new Error('useWeeklyBoosts must be used within a FinanceProvider');
  }
  return context.boosts;
}
