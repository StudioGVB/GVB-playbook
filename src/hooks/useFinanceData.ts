import { useState, useEffect, useCallback, useRef, useContext } from 'react';
import { supabase, SUPABASE_URL } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { toast } from 'sonner';
import { computeTxFingerprint } from '@/lib/txFingerprint';
import { FinanceContext } from '@/contexts/FinanceContext';
import { recalibrateBankTimestamp, formatInTimezone } from '@/lib/timezoneEngine';
import { buildGoalDescriptionWithArchive } from '@/lib/goalArchive';
import { formatUkDate, getEffectiveTxMonthDate } from '@/lib/financeUtils';
import { DEFAULT_FX_RATES, convertCurrencyAmount } from '@/lib/fxRates';
import { deduplicateTransactions } from '@/lib/deduplication';
import { subDays } from 'date-fns';

export interface FinanceAccount {
  id: string;
  user_id: string;
  provider: string;
  account_name: string;
  currency: string;
  balance: number;
  external_account_id: string | null;
  last_synced_at: string | null;
  created_at: string;
  source_type?: string;
  exclude_from_totals?: boolean;
}

export interface FinanceCategory {
  id: string;
  user_id: string;
  name: string;
  type: string;
  is_cuttable: boolean;
  is_essential: boolean;
  monthly_target: number | null;
  weekly_target: number | null;
  exclude_from_reports: boolean;
  color: string | null;
  is_archived?: boolean;
}

export interface FinanceTransaction {
  id: string;
  user_id: string;
  account_id: string;
  posted_at: string;
  description: string;
  merchant: string | null;
  amount: number;
  currency: string;
  category_id: string | null;
  is_transfer: boolean;
  is_fixed: boolean;
  is_reviewed: boolean;
  transfer_group_id: string | null;
  transfer_side: string | null;
  transfer_match_confidence: number | null;
  matched_transaction_id: string | null;
  transfer_status: string | null;
  transfer_pattern_key: string | null;
  goal_id: string | null;
  fixed_expense_id?: string | null;
  trip_id?: string | null;
  is_travel_spend?: boolean;
  is_refund?: boolean;
  is_reimbursable?: boolean;
  reimbursement_status?: 'pending' | 'reimbursed' | null;
  reimbursed_at?: string | null;
  reimbursement_payout_id?: string | null;
  external_transaction_id?: string | null;
  transaction_fingerprint?: string | null;
  /** Client-enriched fields computed during fetchAll / deduplication (stripped before DB updates) */
  base_amount?: number;
  original_amount?: number;
  original_base_amount?: number;
  fixed_covered_amount?: number;
  fixed_overage_amount?: number;
  extra_fixed_bill_amount?: number;
  raw?: any;
}

export interface FinanceGoal {
  id: string;
  user_id: string;
  name: string;
  description?: string | null;
  target_amount: number;
  currency: string;
  start_date?: string | null;
  deadline: string | null;
  priority: number;
  safety_mode: string;
  assigned_amount: number;
  percent_allocation: number;
  color: string | null;
  is_stash?: boolean;
  is_emergency?: boolean;
  refill_when_spent?: boolean;
  is_archived?: boolean;
  archived_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface FinanceGoalPlan {
  id: string;
  goal_id: string;
  user_id: string;
  baseline_weekly_surplus: number | null;
  suggested_weekly_savings: number | null;
  est_weeks_to_goal: number | null;
  plan: any;
  created_at: string;
}

export interface FinanceSettings {
  id: string;
  user_id: string;
  fx_rates: Record<string, number>;
  base_currency: string;
  user_timezone?: string;
}

export interface IncomeSourceTag {
  id: string;
  user_id: string;
  source_key: string;
  group_name: string;
  created_at: string;
}

const CATEGORY_COLOR_MAP: Record<string, string> = {
  'groceries': '#a855f7',      // vibrant purple
  'eating out': '#f97316',     // warm orange
  'shopping': '#ec4899',       // magenta pink
  'transport': '#3b82f6',      // bright blue
  'bills': '#ef4444',          // crimson red
  'rent': '#06b6d4',           // fresh cyan
  'subscriptions': '#6366f1',  // royal indigo
  'income': '#22c55e',         // emerald green
  'transfers': '#64748b',      // neutral slate
  'transfer': '#64748b',
};

export function getCategoryColor(name: string, type?: string): string {
  const normName = name.toLowerCase().trim();
  if (CATEGORY_COLOR_MAP[normName]) {
    return CATEGORY_COLOR_MAP[normName];
  }
  if (type === 'income') return '#22c55e';
  if (type === 'transfer') return '#64748b';
  if (type === 'fixed') return '#ef4444';
  
  // Deterministic color generation based on name hash
  let hash = 0;
  for (let i = 0; i < normName.length; i++) {
    hash = normName.charCodeAt(i) + ((hash << 5) - hash);
  }
  const colors = [
    '#ef4444', '#f97316', '#f59e0b', '#10b981', 
    '#06b6d4', '#3b82f6', '#6366f1', '#8b5cf6', 
    '#d946ef', '#ec4899', '#f43f5e'
  ];
  const index = Math.abs(hash) % colors.length;
  return colors[index];
}

const DEFAULT_CATEGORIES = [
  { name: 'Rent', type: 'fixed', is_cuttable: false, is_essential: false, color: '#06b6d4' },
  { name: 'Bills', type: 'fixed', is_cuttable: false, is_essential: false, color: '#ef4444' },
  { name: 'Groceries', type: 'variable', is_cuttable: true, is_essential: true, color: '#a855f7' },
  { name: 'Transport', type: 'variable', is_cuttable: true, is_essential: true, color: '#3b82f6' },
  { name: 'Eating Out', type: 'variable', is_cuttable: true, is_essential: false, color: '#f97316' },
  { name: 'Shopping', type: 'variable', is_cuttable: true, is_essential: false, color: '#ec4899' },
  { name: 'Subscriptions', type: 'fixed', is_cuttable: true, is_essential: false, color: '#6366f1' },
  { name: 'Income', type: 'income', is_cuttable: false, is_essential: false, color: '#22c55e' },
  { name: 'Gamma Salary', type: 'income', is_cuttable: false, is_essential: false, color: '#db2777' },
  { name: 'Venture Advisory', type: 'income', is_cuttable: false, is_essential: false, color: '#2563eb' },
  { name: 'Transfers', type: 'transfer', is_cuttable: false, is_essential: false, color: '#64748b' },
];

// Simple keyword-based auto-categorisation
const CATEGORY_RULES: Record<string, string[]> = {
  'Groceries': ['WOOLWORTHS', 'COLES', 'ALDI', 'IGA', 'HARRIS FARM', 'TESCO', 'SAINSBURY', 'LIDL'],
  'Transport': ['UBER', 'PTV', 'OPAL', 'MYKI', 'BOLT', 'TFL', 'DIDI'],
  'Subscriptions': ['NETFLIX', 'SPOTIFY', 'APPLE.COM', 'GOOGLE STORAGE', 'YOUTUBE', 'DISNEY'],
  'Eating Out': ['MCDONALD', 'KFC', 'UBER EATS', 'DOORDASH', 'MENULOG', 'DELIVEROO'],
  'Bills': ['ENERGY', 'WATER', 'TELSTRA', 'OPTUS', 'VODAFONE', 'INTERNET', 'INSURANCE'],
  'Rent': ['RENT', 'LEASE', 'LANDLORD'],
};

export function autoCategorizeTx(description: string, categories: FinanceCategory[]): string | null {
  const upper = description.toUpperCase();
  for (const [catName, keywords] of Object.entries(CATEGORY_RULES)) {
    if (keywords.some(kw => upper.includes(kw))) {
      const cat = categories.find(c => c.name === catName);
      if (cat) return cat.id;
    }
  }
  return null;
}

export interface ImportLog {
  id: string;
  user_id: string;
  account_id: string;
  file_name: string;
  file_type: string;
  transactions_imported: number;
  transactions_skipped: number;
  balance_extracted: number | null;
  created_at: string;
}

export function useFinanceDataState() {
  const { user, loading: authLoading } = useAuth();
  const [accounts, setAccounts] = useState<FinanceAccount[]>([]);
  const [categories, setCategories] = useState<FinanceCategory[]>([]);
  const [transactions, setTransactions] = useState<FinanceTransaction[]>([]);
  const [goals, setGoals] = useState<FinanceGoal[]>([]);
  const [goalPlans, setGoalPlans] = useState<FinanceGoalPlan[]>([]);
  const [settings, setSettings] = useState<FinanceSettings | null>(null);
  const [importLogs, setImportLogs] = useState<ImportLog[]>([]);
  const [incomeSourceTags, setIncomeSourceTags] = useState<IncomeSourceTag[]>([]);
  const [loading, setLoading] = useState(true);

  const hasLoadedOnce = useRef(false);
  const cleaningDuplicatesRef = useRef(false);
  const categoriesHealedRef = useRef(false);
  const visaMigrationRef = useRef(
    typeof window !== 'undefined' && localStorage.getItem('gvb_visa_migrated_v1') === 'true'
  );

  const cleanDuplicateCategories = useCallback(async (catData: any[]) => {
    if (catData.length === 0 || cleaningDuplicatesRef.current) return;
    const seen = new Map<string, string>();
    const duplicates: { idToDelete: string; targetId: string }[] = [];

    for (const cat of catData) {
      const nameLower = cat.name.toLowerCase().trim();
      if (seen.has(nameLower)) {
        duplicates.push({ idToDelete: cat.id, targetId: seen.get(nameLower)! });
      } else {
        seen.set(nameLower, cat.id);
      }
    }

    if (duplicates.length > 0) {
      cleaningDuplicatesRef.current = true;
      try {
        await Promise.all(duplicates.map(async ({ idToDelete, targetId }) => {
          await supabase.from('finance_transactions').update({ category_id: targetId }).eq('category_id', idToDelete);
          await supabase.from('finance_categories').delete().eq('id', idToDelete);
        }));
        await fetchAll();
      } catch (err) {
        console.error('[cleanup] Failed to clean duplicate categories', err);
      } finally {
        cleaningDuplicatesRef.current = false;
      }
    }
  }, [user]);

  const fetchAll = useCallback(async () => {
    if (!user) {
      if (!authLoading) setLoading(false);
      return;
    }
    if (!hasLoadedOnce.current) setLoading(true);
    try {
      const [accRes, catRes, txRes, goalRes, planRes, setRes, logRes, tagRes, fixedExpRes] = await Promise.all([
        supabase.from('finance_accounts').select('*').order('created_at'),
        supabase.from('finance_categories').select('*').order('name'),
        supabase.from('finance_transactions').select('*').order('posted_at', { ascending: false }).limit(5000),
        supabase.from('finance_goals').select('*').order('priority'),
        supabase.from('finance_goal_plans').select('*').order('created_at', { ascending: false }),
        supabase.from('finance_settings').select('id, user_id, base_currency, fx_rates, user_timezone, bank_tokens, created_at, updated_at').eq('user_id', user.id).maybeSingle(),
        supabase.from('finance_import_logs').select('*').order('created_at', { ascending: false }),
        supabase.from('income_source_tags' as any).select('*').order('created_at'),
        supabase.from('finance_fixed_expenses' as any).select('*').order('created_at'),
      ]);

      const rawAccounts = (accRes.data || []) as any as FinanceAccount[];
      const jointAccounts = rawAccounts.filter(
        a =>
          a.provider === 'monzo' &&
          ((a.account_name || '').toLowerCase().includes('joint') ||
            (a.external_account_id || '').toLowerCase().includes('joint'))
      );
      const duplicateJointIdsToDelete = new Set<string>();
      const shouldSeedJointHidden = !localStorage.getItem('gvb_joint_hidden_seeded_v2');
      const anyJointExcluded = shouldSeedJointHidden || jointAccounts.some(a => Boolean(a.exclude_from_totals));
      if (shouldSeedJointHidden && jointAccounts.length > 0) {
        localStorage.setItem('gvb_joint_hidden_seeded_v2', 'true');
      }
      if (jointAccounts.length > 1) {
        const sortedJoint = [...jointAccounts].sort((a, b) => {
          if (a.external_account_id && !b.external_account_id) return -1;
          if (!a.external_account_id && b.external_account_id) return 1;
          return String(b.last_synced_at || '').localeCompare(String(a.last_synced_at || ''));
        });
        if (anyJointExcluded && !sortedJoint[0].exclude_from_totals) {
          sortedJoint[0].exclude_from_totals = true;
          supabase
            .from('finance_accounts')
            .update({ exclude_from_totals: true })
            .eq('id', sortedJoint[0].id)
            .then(() => {}, console.error);
        }
        for (let i = 1; i < sortedJoint.length; i++) {
          duplicateJointIdsToDelete.add(sortedJoint[i].id);
          supabase.from('finance_accounts').delete().eq('id', sortedJoint[i].id).then(() => {}, console.error);
        }
      } else if (shouldSeedJointHidden && jointAccounts.length === 1 && !jointAccounts[0].exclude_from_totals) {
        jointAccounts[0].exclude_from_totals = true;
        supabase
          .from('finance_accounts')
          .update({ exclude_from_totals: true })
          .eq('id', jointAccounts[0].id)
          .then(() => {}, console.error);
      }

      const accountsData = rawAccounts
        .filter(acc => !duplicateJointIdsToDelete.has(acc.id))
        .map(acc => {
          const rawName = (acc.account_name || '').trim();
          if (acc.provider === 'monzo') {
            if (rawName.startsWith('user_0000')) {
              supabase.from('finance_accounts').update({ account_name: 'Monzo Personal' }).eq('id', acc.id).then(() => {}, console.error);
              return { ...acc, account_name: 'Monzo Personal' };
            }
            if (rawName.toLowerCase().startsWith('joint account between user_')) {
              supabase.from('finance_accounts').update({ account_name: 'Monzo Joint Account' }).eq('id', acc.id).then(() => {}, console.error);
              return { ...acc, account_name: 'Monzo Joint Account' };
            }
          }
          return acc;
        });
      const excludedAccountIds = new Set<string>([
        ...accountsData.filter(a => Boolean(a.exclude_from_totals)).map(a => a.id),
        ...(anyJointExcluded ? Array.from(duplicateJointIdsToDelete) : []),
      ]);
      if (accRes.data) setAccounts(accountsData);
      if (catRes.data) {
        const enriched = (catRes.data as any[]).map(c => ({
          ...c,
          color: c.color || getCategoryColor(c.name, c.type)
        }));
        setCategories(enriched);

        if (!categoriesHealedRef.current && catRes.data.length > 0) {
          const healOps: PromiseLike<any>[] = [];

          // Self-healing: if no category is marked as essential, automatically make Groceries and Transport essential
          const hasEssential = catRes.data.some((c: any) => c.is_essential);
          if (!hasEssential) {
            const toUpdate = catRes.data.filter((c: any) =>
              c.name.trim().toLowerCase() === 'groceries' || c.name.trim().toLowerCase() === 'transport'
            );
            toUpdate.forEach((c: any) => {
              healOps.push(supabase.from('finance_categories').update({ is_essential: true }).eq('id', c.id));
            });
          }

          // Self-healing: Ensure Gamma Salary income category exists
          const hasGammaCat = catRes.data.some((c: any) => c.type === 'income' && c.name.toLowerCase().includes('gamma'));
          if (!hasGammaCat) {
            healOps.push(
              supabase.from('finance_categories').insert({
                user_id: user.id,
                name: 'Gamma Salary',
                type: 'income',
                is_cuttable: false,
                is_essential: false,
                color: '#db2777'
              })
            );
          }

          // Self-healing: Ensure Venture Advisory income category exists
          const hasVentureCat = catRes.data.some((c: any) => c.type === 'income' && (c.name.toLowerCase().includes('venture') || c.name.toLowerCase().includes('batchbase')));
          if (!hasVentureCat) {
            healOps.push(
              supabase.from('finance_categories').insert({
                user_id: user.id,
                name: 'Venture Advisory',
                type: 'income',
                is_cuttable: false,
                is_essential: false,
                color: '#2563eb'
              })
            );
          }

          if (healOps.length > 0) {
            categoriesHealedRef.current = true;
            Promise.all(healOps.map(p => Promise.resolve(p))).then(() => {
              fetchAll();
            }).catch(err => {
              console.error('[self-healing] Failed to heal default categories', err);
            });
          }
        }

        // Detect and merge duplicate categories (case-insensitive name match)
        if (catRes.data.length > 0 && !cleaningDuplicatesRef.current) {
          cleanDuplicateCategories(catRes.data);
        }
      }

      // Determine base currency & fx from settings (or default) so we can enrich tx with base_amount
      const settingsData = setRes.data as any;
      const baseCurrency = (settingsData?.base_currency || 'GBP').toUpperCase();
      const userFxRates = (settingsData?.fx_rates || {}) as Record<string, number>;
      const toBase = (amt: number, cur?: string | null) =>
        convertCurrencyAmount(amt, cur, baseCurrency, userFxRates);

      const accountById = new Map<string, any>((accRes.data || []).map((a: any) => [a.id, a]));

      if (txRes.data) {
        const ventureCat = (catRes.data || []).find((c: any) =>
          c.type === 'income' && (c.name.toLowerCase().includes('venture') || c.name.toLowerCase().includes('batchbase'))
        );
        const gammaCat = (catRes.data || []).find((c: any) =>
          c.type === 'income' && c.name.toLowerCase().includes('gamma')
        );

        // Self-healing for Gabriella Blyth / Batchbase / Gamma Salary transactions & purging fake Travel Savings mirror transactions
        const TRAVEL_SAVINGS_ACCOUNT_ID = '070104ff-80bf-4b70-a19a-23afce14be9b';
        const healingByCat: Record<string, string[]> = {};
        const transferFlagFixIds: string[] = [];
        const mirrorDeleteIds: string[] = [];

        const allRawTxs = (txRes.data || []) as any[];

        // Restore durable budget_month overrides from finance_settings.bank_tokens.tx_budget_months
        // so deployed bank-sync edge functions / crons can NEVER wipe manual budget month shifts (e.g. early rent).
        let savedBudgetMonths: Record<string, string> = {};
        const dbBudgetMonths = settingsData?.bank_tokens?.tx_budget_months;
        if (dbBudgetMonths && typeof dbBudgetMonths === 'object') {
          savedBudgetMonths = { ...dbBudgetMonths };
          try {
            localStorage.setItem('gvb_tx_budget_months', JSON.stringify(savedBudgetMonths));
          } catch {}
        } else {
          try {
            const localStr = localStorage.getItem('gvb_tx_budget_months');
            if (localStr) {
              const parsed = JSON.parse(localStr);
              if (parsed && typeof parsed === 'object') savedBudgetMonths = parsed;
            }
          } catch {}
        }

        for (const t of allRawTxs) {
          let rawObj: Record<string, any> = {};
          if (typeof t.raw === 'object' && t.raw !== null) {
            rawObj = { ...t.raw };
          } else if (typeof t.raw === 'string') {
            try {
              const parsed = JSON.parse(t.raw);
              if (parsed && typeof parsed === 'object') rawObj = { ...parsed };
            } catch {}
          }
          const savedMonth =
            savedBudgetMonths[t.id] ||
            (t.external_transaction_id ? savedBudgetMonths[`ext:${t.external_transaction_id}`] : undefined);
          if (typeof savedMonth === 'string' && /^\d{4}-\d{2}$/.test(savedMonth) && rawObj.budget_month !== savedMonth) {
            const healedRaw = { ...rawObj, budget_month: savedMonth };
            t.raw = healedRaw;
            supabase
              .from('finance_transactions')
              .update({ raw: healedRaw } as any)
              .eq('id', t.id)
              .then(() => {}, console.error);
          }
        }

        const catByIdEarly = new Map<string, any>((catRes.data || []).map((c: any) => [c.id, c]));
        const txTimeById = new Map<string, number>();
        for (const tx of allRawTxs) {
          txTimeById.set(tx.id, new Date(tx.posted_at).getTime());
        }

        const excludedAccounts = accountsData.filter(a => Boolean(a.exclude_from_totals));
        const activeTxs = allRawTxs.filter(t => !excludedAccountIds.has(t.account_id));
        const excludedTxs = allRawTxs.filter(t => excludedAccountIds.has(t.account_id));
        const excludedGroupIds = new Set(excludedTxs.map(t => t.transfer_group_id).filter(Boolean));
        const isJointAccountExcluded = excludedAccounts.some(a => (a.account_name || '').toLowerCase().includes('joint'));
        const excludedAccountNames = excludedAccounts
          .map(a => (a.account_name || '').toLowerCase().trim())
          .filter(n => n.length >= 4);

        // O(1) bucket indexes for excluded & active counterpart lookups (eliminates O(N^2) freeze on boot)
        const excludedByGroup = new Map<string, any[]>();
        const excludedByCents = new Map<number, any[]>();
        for (const ex of excludedTxs) {
          if (ex.transfer_group_id) {
            const arr = excludedByGroup.get(ex.transfer_group_id);
            if (arr) arr.push(ex); else excludedByGroup.set(ex.transfer_group_id, [ex]);
          }
          const cents = Math.round(Math.abs(Number(ex.amount) || 0) * 100);
          const cArr = excludedByCents.get(cents);
          if (cArr) cArr.push(ex); else excludedByCents.set(cents, [ex]);
        }

        const activeByGroup = new Map<string, any[]>();
        const activeByCents = new Map<number, any[]>();
        for (const a of activeTxs) {
          if (a.transfer_group_id) {
            const arr = activeByGroup.get(a.transfer_group_id);
            if (arr) arr.push(a); else activeByGroup.set(a.transfer_group_id, [a]);
          }
          const cents = Math.round(Math.abs(Number(a.amount) || 0) * 100);
          const cArr = activeByCents.get(cents);
          if (cArr) cArr.push(a); else activeByCents.set(cents, [a]);
        }

        const findExcludedCounterpart = (t: any, numAmt: number, txTs: number) => {
          if (excludedTxs.length === 0) return undefined;
          if (t.transfer_group_id) {
            const byG = excludedByGroup.get(t.transfer_group_id);
            if (byG && byG.length > 0) return byG[0];
          }
          const cents = Math.round(Math.abs(numAmt) * 100);
          for (let d = -1; d <= 1; d++) {
            const bucket = excludedByCents.get(cents + d);
            if (!bucket) continue;
            for (const ex of bucket) {
              if (
                Math.abs(Math.abs(Number(ex.amount) || 0) - Math.abs(numAmt)) < 0.01 &&
                Math.abs((txTimeById.get(ex.id) ?? 0) - txTs) <= 2 * 86400000
              ) {
                return ex;
              }
            }
          }
          return undefined;
        };

        const checkHasActiveCounterpart = (t: any, numAmt: number, txTs: number): boolean => {
          if (t.transfer_group_id) {
            const byG = activeByGroup.get(t.transfer_group_id);
            if (byG && byG.some(o => o.id !== t.id && o.account_id !== t.account_id)) return true;
          }
          const cents = Math.round(Math.abs(numAmt) * 100);
          for (let d = -1; d <= 1; d++) {
            const bucket = activeByCents.get(cents + d);
            if (!bucket) continue;
            for (const other of bucket) {
              if (
                other.id !== t.id &&
                other.account_id !== t.account_id &&
                (Number(other.amount) > 0) !== (numAmt > 0) &&
                Math.abs(Math.abs(Number(other.amount) || 0) - Math.abs(numAmt)) < 0.01 &&
                Math.abs((txTimeById.get(other.id) ?? 0) - txTs) <= 3 * 86400000
              ) {
                return true;
              }
            }
          }
          return false;
        };

        const enriched = activeTxs
          .filter(t => {
            // Detect fake mirror deductions created for Gabriella Blyth / Batchbase in Travel Savings
            const desc = (t.description || '').toLowerCase();
            const merch = (t.merchant || '').toLowerCase();
            const isMirror = t.account_id === TRAVEL_SAVINGS_ACCOUNT_ID && desc.includes('transfer to up') && (
              desc.includes('gabriella') || desc.includes('batchbase') || desc.includes('batch base') || merch.includes('batchbase') || merch.includes('gabriella')
            );
            if (isMirror) {
              mirrorDeleteIds.push(t.id);
              return false;
            }
            return true;
          })
          .map(t => {
            const desc = (t.description || '').toLowerCase();
            const merch = (t.merchant || '').toLowerCase();
            const tags = Array.isArray(t.raw?.tags) ? t.raw.tags.map((x: any) => String(x).toLowerCase()) : [];
            const msg = (t.raw?.message || '').toLowerCase();
            const fullDesc = `${desc} ${merch} ${msg} ${tags.join(' ')}`;
            const numAmt = Number(t.amount) || 0;
            const txTs = txTimeById.get(t.id) ?? 0;
            const acc = t.account_id ? accountById.get(t.account_id) : undefined;
            const txCurrency = (acc?.provider === 'up' ? 'AUD' : (t.currency || acc?.currency || baseCurrency)).toUpperCase();
            const isMonzoAccount = acc?.provider === 'monzo' || (acc?.account_name || '').toLowerCase().includes('monzo');
            const isWiseAccount = acc?.provider === 'wise' || (acc?.account_name || '').toLowerCase().includes('wise');
            const txCat = t.category_id ? catByIdEarly.get(t.category_id) : undefined;
            const isIncomeCat = txCat?.type === 'income';
            let cachedRawLower: string | null = null;
            const getRawLower = () => {
              if (cachedRawLower === null) {
                cachedRawLower = t.raw ? JSON.stringify(t.raw).toLowerCase() : '';
              }
              return cachedRawLower;
            };
            const hasKiriName =
              fullDesc.includes('kiri') ||
              fullDesc.includes('smyth') ||
              ((numAmt > 0 || isWiseAccount || (isMonzoAccount && Math.abs(Math.abs(numAmt) - 5) < 0.01)) &&
                (getRawLower().includes('kiri') || getRawLower().includes('smyth')));

            // Dynamic rule for ALL accounts:
            // Check if this transaction on an active account has a counterpart on a currently Hidden (exclude_from_totals: true) account,
            // or matches a currently Hidden account by name.
            const matchedExcludedCounterpart = findExcludedCounterpart(t, numAmt, txTs);
            const hasActiveCounterpart =
              isMonzoAccount && numAmt < 0 && t.is_transfer && t.transfer_status === 'auto_confirmed'
                ? checkHasActiveCounterpart(t, numAmt, txTs)
                : false;
            const matchesExcludedAccountByName =
              excludedAccountNames.some(n => fullDesc.includes(n)) ||
              (isJointAccountExcluded &&
                (fullDesc.includes('joint') ||
                  (isMonzoAccount && getRawLower().includes('joint')) ||
                  (isMonzoAccount && Math.abs(Math.abs(numAmt) - 5) < 0.01 && (hasKiriName || fullDesc.includes('gabriella')))));

            const isTransferToHiddenAccount =
              Boolean(matchedExcludedCounterpart && Number(matchedExcludedCounterpart.amount) > 0) ||
              (matchesExcludedAccountByName && (numAmt < 0 || (t.transfer_group_id && excludedGroupIds.has(t.transfer_group_id))));

            if (isTransferToHiddenAccount) {
              const expenseAmt = -Math.abs(numAmt);
              const cleanDesc = desc.startsWith('joint account between user_')
                ? 'Transfer to Monzo Joint Account'
                : t.description;
              const clearIncomeCat = txCat?.type === 'income' || txCat?.type === 'transfer' ? null : t.category_id;
              if (
                numAmt > 0 ||
                t.is_refund ||
                t.is_transfer ||
                t.transfer_status ||
                t.transfer_side ||
                cleanDesc !== t.description ||
                clearIncomeCat !== t.category_id
              ) {
                supabase
                  .from('finance_transactions')
                  .update({
                    description: cleanDesc,
                    amount: expenseAmt,
                    is_refund: false,
                    is_transfer: false,
                    transfer_side: null,
                    transfer_status: null,
                    category_id: clearIncomeCat,
                  } as any)
                  .eq('id', t.id)
                  .then(() => {
                    console.log(`[self-healing] Treated transfer to hidden account "${cleanDesc}" as ${expenseAmt} expense`);
                  }, console.error);
              }
              return {
                ...t,
                description: cleanDesc,
                amount: expenseAmt,
                is_refund: false,
                is_kiri_payback: false,
                is_transfer: false,
                transfer_side: null,
                transfer_status: null,
                category_id: clearIncomeCat,
                currency: txCurrency,
                base_amount: toBase(expenseAmt, txCurrency),
              };
            }

            // Self-heal Gamma Salary payments (e.g. Monzo "10012726" with merchant "Gamma", >= £500)
            const isGammaSalary = numAmt >= 500 && (fullDesc.includes('gamma') || desc === '10012726');
            if (isGammaSalary) {
              const cleanGammaDesc = /^\d+$/.test((t.description || '').trim())
                ? `Gamma (${(t.description || '').trim()})`
                : t.description;
              const targetCatId = !t.category_id && gammaCat ? gammaCat.id : t.category_id;
              const needsDbHeal =
                t.is_transfer ||
                t.transfer_status ||
                t.transfer_side ||
                (!t.category_id && gammaCat) ||
                cleanGammaDesc !== t.description;
              if (needsDbHeal) {
                supabase.from('finance_transactions').update({
                  description: cleanGammaDesc,
                  merchant: t.merchant || 'Gamma',
                  is_transfer: false,
                  transfer_side: null,
                  transfer_status: null,
                  category_id: targetCatId,
                }).eq('id', t.id).then(() => {}, console.error);
              }
              return {
                ...t,
                description: cleanGammaDesc,
                merchant: t.merchant || 'Gamma',
                is_transfer: false,
                transfer_side: null,
                transfer_status: null,
                category_id: targetCatId,
                currency: txCurrency,
                base_amount: toBase(numAmt, txCurrency),
              };
            }

            const isBatchbase = fullDesc.includes('batchbase') || fullDesc.includes('batch base') || tags.includes('batchbase') || tags.includes('batch');
            const isVentureText = fullDesc.includes('venture') || fullDesc.includes('advisory');

            // Explicit Batchbase/Venture text is VA income
            const isVentureIncome = numAmt > 0 && (isBatchbase || isVentureText);

            if (isVentureIncome) {
              // Only auto-assign when uncategorised — never override a category you've set
              const autoCat = ventureCat;
              const targetCatId = !t.category_id && autoCat ? autoCat.id : t.category_id;
              const hasTransferFlag = t.is_transfer || t.transfer_status || t.transfer_side;

              if (!t.category_id && autoCat) {
                (healingByCat[autoCat.id] ||= []).push(t.id);
              } else if (hasTransferFlag) {
                transferFlagFixIds.push(t.id);
              }
              return {
                ...t,
                is_transfer: false,
                transfer_side: null,
                transfer_status: null,
                category_id: targetCatId,
                currency: txCurrency,
                base_amount: toBase(numAmt, txCurrency),
              };
            }

            const rawDetailsType = String(t.raw?.detailsType || '').toUpperCase();

            // Un-flag any outgoing Monzo bank transfer that was previously auto-flagged as an internal transfer
            // when it does NOT have a matching deposit on another active account (and is not a Monzo savings pot move).
            const isMonzoSavingsOrActiveTransfer =
              hasActiveCounterpart ||
              fullDesc.includes('savings') ||
              /^pot_[0-9a-z]+/i.test(desc);

            if (isMonzoAccount && numAmt < 0 && t.is_transfer && t.transfer_status === 'auto_confirmed' && !isMonzoSavingsOrActiveTransfer) {
              supabase
                .from('finance_transactions')
                .update({
                  is_transfer: false,
                  transfer_side: null,
                  transfer_status: null,
                } as any)
                .eq('id', t.id)
                .then(() => {}, console.error);
              return {
                ...t,
                is_transfer: false,
                transfer_side: null,
                transfer_status: null,
                currency: txCurrency,
                base_amount: toBase(numAmt, txCurrency),
              };
            }

            const isKiriIncoming =
              !isTransferToHiddenAccount &&
              ((hasKiriName && (numAmt > 0 || (isWiseAccount && !desc.startsWith('to ') && !desc.startsWith('sent to ')))) ||
                (isWiseAccount && Math.abs(Math.abs(toBase(numAmt, txCurrency)) - 21) <= 1.25 && String(t.posted_at || '').startsWith('2026-11')));

            // Auto-flag Wise internal currency conversions / balance moves as transfers so they never deduct from weekly budget
            const isWiseInternalConversion =
              isWiseAccount &&
              !isKiriIncoming &&
              !t.is_transfer &&
              (rawDetailsType === 'INTERBALANCE' ||
                rawDetailsType === 'CONVERSION' ||
                rawDetailsType === 'BALANCE_DEPOSIT' ||
                /^(to|from) (gbp|aud|eur|usd|nzd|cad)\b/i.test(desc.trim()) ||
                desc.startsWith('converted ') ||
                desc.startsWith('moved to ') ||
                desc.startsWith('moved from '));

            if (isWiseInternalConversion) {
              supabase.from('finance_transactions').update({
                is_transfer: true,
                transfer_status: 'auto_confirmed',
              }).eq('id', t.id).then(() => {}, console.error);
              return {
                ...t,
                is_transfer: true,
                transfer_status: 'auto_confirmed',
                currency: txCurrency,
                base_amount: toBase(numAmt, txCurrency),
              };
            }

            const isWiseCreditMisflaggedAsDebit =
              numAmt < 0 &&
              (isIncomeCat ||
                isKiriIncoming ||
                (isWiseAccount && (
                  desc.startsWith('from ') ||
                  desc.startsWith('received ') ||
                  desc.includes('money added') ||
                  desc.includes('sent you') ||
                  desc.includes('paid you') ||
                  rawDetailsType.includes('CREDIT') ||
                  rawDetailsType.includes('DEPOSIT') ||
                  rawDetailsType.includes('MONEY_IN') ||
                  rawDetailsType.includes('PAYIN')
                )));

            if (isKiriIncoming) {
              const correctedAmt = Math.abs(numAmt);
              const clearIncomeCat = txCat?.type === 'income' ? null : t.category_id;
              if (numAmt < 0 || !t.is_refund || txCat?.type === 'income' || t.is_transfer) {
                supabase.from('finance_transactions').update({
                  amount: correctedAmt,
                  is_refund: true,
                  is_transfer: false,
                  transfer_status: null,
                  category_id: clearIncomeCat,
                } as any).eq('id', t.id).then(() => {
                  console.log(`[self-healing] Marked Kiri payment "${t.description || t.merchant}" as +${correctedAmt} refund/payback`);
                }, console.error);
              }
              return {
                ...t,
                amount: correctedAmt,
                is_refund: true,
                is_kiri_payback: true,
                is_transfer: false,
                transfer_status: null,
                category_id: clearIncomeCat,
                currency: txCurrency,
                base_amount: toBase(correctedAmt, txCurrency),
              };
            }

            if (isWiseCreditMisflaggedAsDebit) {
              const correctedAmt = Math.abs(numAmt);
              const genericIncome = (catRes.data || []).find((c: any) => c.type === 'income' && c.name.trim().toLowerCase() === 'income');
              const nextCatId = (!t.category_id || txCat?.type !== 'income') && genericIncome ? genericIncome.id : t.category_id;
              supabase.from('finance_transactions').update({
                amount: correctedAmt,
                ...(nextCatId ? { category_id: nextCatId } : {}),
              }).eq('id', t.id).then(() => {
                console.log(`[self-healing] Flipped incoming payment "${t.description || t.merchant}" from ${numAmt} to +${correctedAmt}`);
              }, console.error);
              return {
                ...t,
                amount: correctedAmt,
                category_id: nextCatId,
                currency: txCurrency,
                base_amount: toBase(correctedAmt, txCurrency),
              };
            }

            // If an expense transaction is categorized under a category whose name matches a Savings Pool (e.g. "Office set up"),
            // ensure goal_id is populated so it is never counted against the weekly variable budget.
            let autoGoalId = t.goal_id;
            if (numAmt < 0 && !autoGoalId && txCat?.name && goalRes.data) {
              const catNameLower = txCat.name.trim().toLowerCase();
              const matchedPool = (goalRes.data as any[]).find(
                g =>
                  !g.is_stash &&
                  !g.is_emergency &&
                  !/stash|emergency/i.test(g.name || '') &&
                  (g.name || '').trim().toLowerCase() === catNameLower
              );
              if (matchedPool) {
                autoGoalId = matchedPool.id;
                supabase.from('finance_transactions').update({ goal_id: matchedPool.id }).eq('id', t.id).then(() => {}, console.error);
              }
            }

            return {
              ...t,
              goal_id: autoGoalId,
              currency: txCurrency,
              base_amount: toBase(Number(t.amount) || 0, txCurrency),
            };
          });

        // Remove any Wise shadow debit row (from /v1/transfers where sender name is omitted) that matches
        // the exact same account, date (within 1 day), and absolute amount of a positive incoming Wise credit (e.g. Kiri).
        const wisePositiveCredits = enriched.filter(t => {
          const acc = t.account_id ? accountById.get(t.account_id) : undefined;
          const isWise = acc?.provider === 'wise' || (acc?.account_name || '').toLowerCase().includes('wise');
          return isWise && Number(t.amount) > 0 && !t.is_transfer;
        });

        const enrichedWithoutWiseShadowDebits = enriched.filter(t => {
          const numAmt = Number(t.amount) || 0;
          if (numAmt >= 0 || t.is_transfer) return true;
          const acc = t.account_id ? accountById.get(t.account_id) : undefined;
          const isWise = acc?.provider === 'wise' || (acc?.account_name || '').toLowerCase().includes('wise');
          if (!isWise) return true;
          const rawDetailsType = String(t.raw?.detailsType || '').toUpperCase();
          if (rawDetailsType === 'CARD' || rawDetailsType === 'CARD_PAYMENT') return true;

          const txTime = new Date(t.posted_at).getTime();
          const hasMatchingCredit = wisePositiveCredits.some(c => {
            if (c.id === t.id || c.account_id !== t.account_id) return false;
            if (Math.abs(Math.abs(Number(c.amount)) - Math.abs(numAmt)) > 0.01) return false;
            const creditTime = new Date(c.posted_at).getTime();
            const cText = `${c.description || ''} ${c.merchant || ''}`.toLowerCase();
            const isNamedIncoming = cText.includes('kiri') || cText.includes('smyth') || cText.startsWith('from ') || cText.startsWith('received ');
            return isNamedIncoming && Math.abs(txTime - creditTime) <= 2 * 86400000;
          });

          if (hasMatchingCredit) {
            mirrorDeleteIds.push(t.id);
            return false;
          }
          return true;
        });

        // Clean up duplicates using canonical deduplication engine:
        // Handles Amazon orders, weekend-to-Monday settlements (Habibi, Tesco, TfGM, Lidl, Greggs, Primark, etc.),
        // same-day double records, and CSV-to-API sync duplicates, while preserving user categories.
        const {
          cleaned: cleanedEnriched,
          categoryTransfers,
          externalIdTransfers,
        } = deduplicateTransactions(enrichedWithoutWiseShadowDebits);

        // Enrich Fixed Bills & Extra Bills:
        // All fixed bills, 6-week Meds/pharmacy/clinic payments, Phone + extra data top-ups, and Subscriptions
        // are covered under Fixed Bills (fixed_overage_amount = 0) so they never pollute day-to-day Variable Spending.
        // Any amount above the 1-month template budget (or any extra un-templated bill/subscription) is tracked in
        // tx.extra_fixed_bill_amount so the Fixed Bills budget automatically expands to cover it.
        const fixedExpensesList = ((fixedExpRes?.data || []) as any[]);
        const parseFreqWeeks = (freq: string): number | null => {
          const m = String(freq || '').match(/(?:every[_\s]+)?(\d+)[_\s]*weeks?/i);
          return m ? (parseInt(m[1], 10) || null) : null;
        };
        const getMonthlyMult = (freq: string): number => {
          if (freq === 'weekly') return 52 / 12;
          if (freq === 'fortnightly') return 26 / 12;
          if (freq === 'monthly') return 1;
          if (freq === 'quarterly') return 1 / 3;
          if (freq === 'yearly') return 1 / 12;
          const w = parseFreqWeeks(freq);
          if (w && w > 0) return 52 / (12 * w);
          return 1;
        };
        const isMultiWeekOrMedsBill = (fe: any): boolean => {
          const freq = String(fe.frequency || 'monthly').toLowerCase();
          const w = parseFreqWeeks(freq);
          if ((w !== null && w >= 3) || freq === 'quarterly' || freq === 'yearly') return true;
          const nameNotes = `${fe.name || ''} ${fe.notes || ''}`.toLowerCase();
          return /\b(meds|medication|prescription|pharmacy|chemist|elvanse|amfexa|adhd|titration|clinic)\b/i.test(nameNotes);
        };
        const normText = (s: string) =>
          (s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
        const stopWords = new Set(['bill', 'bills', 'plan', 'monthly', 'subscription', 'sub', 'the', 'and', 'for', 'fee', 'fees', 'flat', 'uk']);

        const matchesBillTitle = (fe: any, tx: any): boolean => {
          const feRaw = `${fe.name || ''} ${fe.notes || ''}`;
          const txRaw = `${tx.merchant || ''} ${tx.description || ''}`;
          const nFe = normText(fe.name || '');
          const nTx = normText(txRaw);
          if (!nFe || !nTx) return false;
          const absBase = Math.abs(Number(tx.base_amount ?? tx.amount) || 0);

          const isRentExp = /\b(rent|flat|housing|accommodation)\b/i.test(feRaw);
          if (isRentExp) {
            return absBase >= 100 && /\b(rent|landlord|accommodation|tenancy|standing order)\b/i.test(txRaw);
          }
          if (/\b(phone|mobile|sim|data|lyca|lycamobile|vodafone|voxi|o2|ee|three|giffgaff|optus|telstra|lebara|smarty|vox)\b/i.test(feRaw) &&
              /\b(lyca|lycamobile|vodafone|voxi|optus|telstra|ee|o2|giffgaff|three|lebara|smarty|vox|mobile|phone bill|id mobile|tesco mobile)\b/i.test(txRaw)) {
            return true;
          }
          if (/\b(meds|medication|prescription|pharmacy|chemist|elvanse|amfexa|adhd|titration|clinic)\b/i.test(feRaw)) {
            if (/\b(online doctor|prescription|pharmacy|chemist|well pharmacy|broadway|signature|elvanse|amfexa|adhd|titration|clinic|psychiatry|mypace|harley)\b/i.test(txRaw)) {
              return true;
            }
            if (/\bboots\b/i.test(txRaw) && absBase >= 40) return true;
            return false;
          }
          if (/\bbusiness\b/i.test(feRaw)) {
            return /\b(google\s*\*?\s*cloud|google\s*workspace|openai|chatgpt|anthropic|claude|canva|figma|vercel|supabase)\b/i.test(txRaw);
          }
          if (/\b(11labs|elevenlabs)\b/i.test(feRaw)) {
            return /\b(11labs|elevenlabs)\b/i.test(txRaw);
          }
          if (/\bamazon\b/i.test(feRaw)) {
            const feMonthlyBase = toBase((Number(fe.amount) || 0) * getMonthlyMult(fe.frequency), fe.currency || baseCurrency);
            return /\bprime\b/i.test(txRaw) || (/\b(amazon|amzn)\b/i.test(txRaw) && Math.abs(absBase - feMonthlyBase) <= 2.5);
          }
          if (nFe.length >= 4 && nTx.includes(nFe)) return true;
          const feTokens = nFe.split(' ').filter(w => w.length >= 3 && !stopWords.has(w));
          if (feTokens.length === 0) return false;
          const txTokenSet = new Set(nTx.split(' '));
          return feTokens.every(w => txTokenSet.has(w) || (w.length >= 4 && nTx.includes(w)));
        };

        const txByFeAndMonth = new Map<string, any[]>();
        const autoLinkUpdates: Array<{ txId: string; feId: string }> = [];
        const catByIdMap = new Map<string, any>((catRes.data || []).map((c: any) => [c.id, c]));

        for (const tx of cleanedEnriched as any[]) {
          if (Number(tx.amount) >= 0 || tx.is_transfer || tx.is_reimbursable) continue;
          if (tx.transfer_status === 'confirmed' || tx.transfer_status === 'auto_confirmed') continue;
          if (tx.goal_id || tx.trip_id || tx.is_travel_spend) continue;

          const absBase = Math.abs(Number(tx.base_amount ?? tx.amount) || 0);
          if (absBase <= 0) continue;

          let matchedFe = tx.fixed_expense_id
            ? fixedExpensesList.find(f => f.id === tx.fixed_expense_id)
            : undefined;

          const effDate = getEffectiveTxMonthDate(tx, catByIdMap);
          const effIso = `${effDate.getFullYear()}-${String(effDate.getMonth() + 1).padStart(2, '0')}-${String(effDate.getDate()).padStart(2, '0')}`;
          const effMonthKey = effIso.slice(0, 7);

          if (!matchedFe && fixedExpensesList.length > 0) {
            matchedFe = fixedExpensesList.find(fe => {
              if (fe.effective_from && effIso < String(fe.effective_from).slice(0, 10)) return false;
              if (fe.effective_to && effIso > String(fe.effective_to).slice(0, 10)) return false;
              if (!matchesBillTitle(fe, tx)) return false;

              const feMonthlyBase = toBase((Number(fe.amount) || 0) * getMonthlyMult(fe.frequency), fe.currency || baseCurrency);
              const feSingleBase = toBase(Number(fe.amount) || 0, fe.currency || baseCurrency);
              const expectedBase = Math.max(feMonthlyBase, feSingleBase);
              if (expectedBase <= 0) return false;

              if (isMultiWeekOrMedsBill(fe)) {
                return absBase >= expectedBase * 0.2 && absBase <= Math.max(expectedBase * 3.5, expectedBase + 150);
              }
              return absBase >= Math.min(2, expectedBase * 0.15) && absBase <= Math.max(expectedBase * 3.5, expectedBase + 80);
            });

            if (matchedFe) {
              tx.fixed_expense_id = matchedFe.id;
              tx.is_fixed = true;
              autoLinkUpdates.push({ txId: tx.id, feId: matchedFe.id });
            }
          }

          if (matchedFe) {
            const groupKey = `${matchedFe.id}::${effMonthKey}`;
            const arr = txByFeAndMonth.get(groupKey) || [];
            arr.push({ tx, fe: matchedFe });
            txByFeAndMonth.set(groupKey, arr);
          } else {
            const txCatObj = tx.category_id ? catByIdMap.get(tx.category_id) : undefined;
            const catNameLower = String(txCatObj?.name || '').toLowerCase();
            const txRawText = `${tx.merchant || ''} ${tx.description || ''}`;
            const isFixedOrBillCat =
              txCatObj?.type === 'fixed' ||
              /\b(bills?|fixed|subscriptions?|utilities|rent|housing|phone|mobile|internet|wifi|broadband|meds|medication|medical|pharmacy|healthcare|health|clinic|prescription)\b/i.test(catNameLower);
            const isKnownBillSubOrMedsMerchant =
              /\b(apple\.com\/bill|itunes|icloud|spotify|netflix|disney\+|amazon prime|prime video|audible|google one|chatgpt|openai|claude|anthropic|canva|adobe|figma|notion|patreon|substack|whoop|strava|puregym|the gym|jd gyms|vodafone|voxi|giffgaff|lyca|lycamobile|lebara|smarty|id mobile|tesco mobile|virgin media|hyperoptic|octopus|british gas|united utilities|council tax|prescription|pharmacy|chemist|well pharmacy|broadway|signature|elvanse|amfexa|adhd|titration|psychiatry|mypace|harley)\b/i.test(txRawText);

            if (tx.is_fixed || isFixedOrBillCat || isKnownBillSubOrMedsMerchant) {
              tx.is_fixed = true;
              tx.fixed_covered_amount = absBase;
              tx.fixed_overage_amount = 0;
              tx.extra_fixed_bill_amount = absBase;
            }
          }
        }

        for (const [, group] of txByFeAndMonth.entries()) {
          const fe = group[0].fe;
          const multiWeek = isMultiWeekOrMedsBill(fe);
          const feMonthlyBase = toBase((Number(fe.amount) || 0) * getMonthlyMult(fe.frequency), fe.currency || baseCurrency);
          const feSingleBase = toBase(Number(fe.amount) || 0, fe.currency || baseCurrency);
          const budgetCap = Math.max(feMonthlyBase, feSingleBase);

          group.sort((a, b) => new Date(a.tx.posted_at).getTime() - new Date(b.tx.posted_at).getTime());

          let cumSpent = 0;
          for (const { tx } of group) {
            const amt = Math.abs(Number(tx.base_amount ?? tx.amount) || 0);
            const prevCum = cumSpent;
            cumSpent += amt;

            // Every fixed bill & extra bill portion is covered under Fixed Bills so it never inflates variable spend / weekly allowance
            tx.is_fixed = true;
            tx.fixed_expense_id = fe.id;
            tx.fixed_expense_name = fe.name;
            tx.fixed_bill_budget_amount = budgetCap;
            tx.is_multi_week_fixed_bill = multiWeek;
            tx.fixed_covered_amount = amt;
            tx.fixed_overage_amount = 0;

            // Track how much of this bill exceeds the 1-month prorated template in fixedExpensesMonthly
            // so the Fixed Bills budget automatically reserves enough to cover extra phone data, higher subscriptions, or 6-week Meds!
            const coveredByMonthlyTemplate = Math.max(0, Math.min(cumSpent, feMonthlyBase) - prevCum);
            tx.extra_fixed_bill_amount = Math.max(0, Math.round((amt - coveredByMonthlyTemplate) * 100) / 100);
          }
        }

        if (autoLinkUpdates.length > 0) {
          for (const u of autoLinkUpdates) {
            supabase
              .from('finance_transactions')
              .update({ fixed_expense_id: u.feId, is_fixed: true } as any)
              .eq('id', u.txId)
              .then(() => {}, console.error);
          }
        }

        setTransactions(cleanedEnriched as any);
        for (const [id, catId] of Object.entries(categoryTransfers)) {
          supabase.from('finance_transactions').update({ category_id: catId }).eq('id', id).then(() => {}, console.error);
        }
        for (const [id, extId] of Object.entries(externalIdTransfers)) {
          supabase.from('finance_transactions').update({ external_transaction_id: extId }).eq('id', id).then(() => {}, console.error);
        }
        if (mirrorDeleteIds.length > 0) {
          supabase.from('finance_transactions').delete().in('id', mirrorDeleteIds).then(() => {
            console.log(`[self-healing] Purged ${mirrorDeleteIds.length} fake Travel Savings mirror transactions for Gabriella/batchbase`);
          }, console.error);
        }
        for (const [catId, ids] of Object.entries(healingByCat)) {
          supabase.from('finance_transactions').update({
            is_transfer: false,
            transfer_side: null,
            transfer_status: null,
            category_id: catId,
          }).in('id', ids).then(() => {
            console.log(`[self-healing] Auto-categorised ${ids.length} incoming payments`);
          }, console.error);
        }
        if (transferFlagFixIds.length > 0) {
          supabase.from('finance_transactions').update({
            is_transfer: false,
            transfer_side: null,
            transfer_status: null,
          }).in('id', transferFlagFixIds).then(() => {}, console.error);
        }
      }
      if (goalRes.data) {
        setGoals(goalRes.data as any);
      }
      if (planRes.data) setGoalPlans(planRes.data as any);
      if (logRes.data) setImportLogs(logRes.data as any);
      if (tagRes.data) setIncomeSourceTags(tagRes.data as any);
      
      if (setRes.data) {
        setSettings(setRes.data as any);
      } else {
        const fallbackSettings = {
          user_id: user.id,
          fx_rates: { AUD_GBP: 0.52, GBP_AUD: 1.92 },
          base_currency: 'GBP',
          user_timezone: localStorage.getItem('gvb_user_timezone') || 'Europe/London'
        };
        setSettings(fallbackSettings as any);
        supabase.from('finance_settings').upsert(fallbackSettings as any, { onConflict: 'user_id' }).then(({ error }) => {
          if (error && error.message?.includes('user_timezone')) {
            const copy = { ...fallbackSettings };
            delete (copy as any).user_timezone;
            supabase.from('finance_settings').upsert(copy as any, { onConflict: 'user_id' });
          }
        });
      }

      // Seed default categories if none exist
      if (catRes.data && catRes.data.length === 0) {
        const rows = DEFAULT_CATEGORIES.map(c => ({ ...c, user_id: user.id }));
        const { data } = await supabase.from('finance_categories').insert(rows).select();
        if (data) {
          const enriched = (data as any[]).map(c => ({
            ...c,
            color: c.color || getCategoryColor(c.name, c.type)
          }));
          setCategories(enriched);
        }
      }
    } catch (err) {
      console.error('Finance fetch error', err);
    } finally {
      hasLoadedOnce.current = true;
      setLoading(false);
    }
  }, [user, authLoading]);

  useEffect(() => { fetchAll(); }, [fetchAll]);

  const prepareUpTransactionsForSync = useCallback(async () => {
    // Preserve external_transaction_id on Up Bank rows so distinct same-day purchases
    // at the same merchant retain their unique Up Bank transaction UUIDs.
    return;
  }, []);

  const USER_RAW_META_KEYS = [
    'budget_month',
    'exclude_from_trip',
    'payback_meta',
    'split_meta',
    'paycheck_allocated',
    'paycheck_allocation_breakdown',
  ] as const;

  const snapshotUserRawMeta = useCallback(async (): Promise<Map<string, Record<string, any>>> => {
    const snap = new Map<string, Record<string, any>>();
    if (!user) return snap;
    try {
      const { data } = await supabase
        .from('finance_transactions')
        .select('id, raw')
        .eq('user_id', user.id)
        .not('raw', 'is', null)
        .order('posted_at', { ascending: false })
        .limit(2000);
      for (const row of (data as any[]) || []) {
        let rawObj: any = row.raw;
        if (typeof rawObj === 'string') {
          try { rawObj = JSON.parse(rawObj); } catch { rawObj = null; }
        }
        if (!rawObj || typeof rawObj !== 'object') continue;
        const preserved: Record<string, any> = {};
        for (const k of USER_RAW_META_KEYS) {
          if (rawObj[k] !== undefined) preserved[k] = rawObj[k];
        }
        if (Object.keys(preserved).length > 0) {
          snap.set(row.id, preserved);
        }
      }
    } catch {}
    return snap;
  }, [user]);

  const restoreUserRawMeta = useCallback(async (snap: Map<string, Record<string, any>>) => {
    if (!user || snap.size === 0) return;
    try {
      const ids = Array.from(snap.keys());
      const { data } = await supabase
        .from('finance_transactions')
        .select('id, raw')
        .eq('user_id', user.id)
        .in('id', ids);
      const restoreOps: PromiseLike<any>[] = [];
      for (const row of (data as any[]) || []) {
        const preserved = snap.get(row.id);
        if (!preserved) continue;
        let currentRaw: Record<string, any> = {};
        if (typeof row.raw === 'object' && row.raw !== null) {
          currentRaw = { ...row.raw };
        } else if (typeof row.raw === 'string') {
          try { currentRaw = JSON.parse(row.raw) || {}; } catch {}
        }
        let needsRestore = false;
        for (const [k, v] of Object.entries(preserved)) {
          if (currentRaw[k] === undefined) {
            currentRaw[k] = v;
            needsRestore = true;
          }
        }
        if (needsRestore) {
          restoreOps.push(
            supabase
              .from('finance_transactions')
              .update({ raw: currentRaw } as any)
              .eq('id', row.id)
          );
        }
      }
      if (restoreOps.length > 0) {
        await Promise.allSettled(restoreOps);
      }
    } catch {}
  }, [user]);

  const autoSyncRef = useRef(false);
  useEffect(() => {
    if (!user || loading || !hasLoadedOnce.current || autoSyncRef.current) return;

    // Throttle automatic startup bank sync to once every 5 minutes so page opens/refreshes
    // don't hammer Monzo/Up/Wise APIs and fight the initial Home load. Manual Sync is always immediate.
    const AUTO_SYNC_COOLDOWN_MS = 5 * 60 * 1000;
    try {
      const lastSync = Number(localStorage.getItem('gvb_last_auto_sync_at') || '0');
      if (lastSync > 0 && Date.now() - lastSync < AUTO_SYNC_COOLDOWN_MS) {
        autoSyncRef.current = true;
        return;
      }
    } catch {}

    autoSyncRef.current = true;
    const timer = window.setTimeout(async () => {
      try {
        const session = await supabase.auth.getSession();
        const token = session.data.session?.access_token;
        if (!token) return;
        try {
          localStorage.setItem('gvb_last_auto_sync_at', String(Date.now()));
        } catch {}
        const headers = {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        };
        const rawSnap = await snapshotUserRawMeta();
        await prepareUpTransactionsForSync();
        const wiseToken = localStorage.getItem('gvb_wise_api_token') || undefined;
        await Promise.allSettled([
          syncMonzoDirect(undefined, { silent: true }),
          fetch(`${SUPABASE_URL}/functions/v1/up-sync`, { method: 'POST', headers, body: JSON.stringify({}) }),
          fetch(`${SUPABASE_URL}/functions/v1/wise-sync`, { method: 'POST', headers, body: JSON.stringify({ token: wiseToken }) }),
        ]);
        await restoreUserRawMeta(rawSnap);
        await prepareUpTransactionsForSync();
        await fetch(`${SUPABASE_URL}/functions/v1/finance-categorize`, { method: 'POST', headers, body: JSON.stringify({}) });
        await fetchAll();
      } catch (err) {
        console.warn('[auto-sync] Background bank sync skipped:', err);
      }
    }, 4000);

    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, loading, fetchAll, prepareUpTransactionsForSync, snapshotUserRawMeta, restoreUserRawMeta]);

  // -- Mutations --
  const addAccount = async (acc: { account_name: string; currency: string; provider?: string; balance?: number }) => {
    if (!user) return;
    const { error } = await supabase.from('finance_accounts').insert({
      user_id: user.id,
      account_name: acc.account_name,
      currency: acc.currency,
      provider: acc.provider || 'manual',
      balance: acc.balance || 0,
    });
    if (error) { toast.error('Failed to add account'); return; }
    toast.success('Account added');
    fetchAll();
  };

  const updateAccount = async (id: string, updates: Partial<FinanceAccount>) => {
    const { error } = await supabase.from('finance_accounts').update(updates).eq('id', id);
    if (error) { toast.error('Update failed'); return; }
    fetchAll();
  };

  const deleteAccount = async (id: string) => {
    const { error } = await supabase.from('finance_accounts').delete().eq('id', id);
    if (error) { toast.error('Delete failed'); return; }
    toast.success('Account deleted');
    fetchAll();
  };

  const deleteImportLog = async (logId: string) => {
    // Cascade delete transactions with this import_log_id
    const { error: txError } = await supabase
      .from('finance_transactions')
      .delete()
      .eq('import_log_id', logId);
    if (txError) throw txError;

    // Delete the import log
    const { error: logError } = await supabase
      .from('finance_import_logs')
      .delete()
      .eq('id', logId);
    if (logError) throw logError;

    toast.success('Import removed and transactions deleted');
    await fetchAll();
  };

  const importTransactions = async (accountId: string, txs: Array<{
    posted_at: string; description: string; amount: number; currency: string;
    external_transaction_id?: string;
  }>, importLogId?: string) => {
    if (!user) return 0;
    
    // Compute fingerprints for dedup
    const rows = await Promise.all(txs.map(async (tx) => {
      const catId = autoCategorizeTx(tx.description, categories);
      const fingerprint = await computeTxFingerprint({
        user_id: user.id,
        account_id: accountId,
        posted_at: tx.posted_at,
        amount: tx.amount,
        description: tx.description,
      });
      return {
        user_id: user.id,
        account_id: accountId,
        posted_at: tx.posted_at,
        description: tx.description,
        amount: tx.amount,
        currency: tx.currency,
        category_id: catId,
        external_transaction_id: tx.external_transaction_id || null,
        transaction_fingerprint: fingerprint,
        import_log_id: importLogId || null,
      };
    }));

    // Deduplicate within the batch itself (same fingerprint = same tx)
    const seen = new Set<string>();
    const dedupedRows = rows.filter(r => {
      if (!r.transaction_fingerprint || seen.has(r.transaction_fingerprint)) return false;
      seen.add(r.transaction_fingerprint);
      return true;
    });

    // Check which fingerprints already exist in DB
    const fingerprints = dedupedRows.map(r => r.transaction_fingerprint);
    const { data: existing } = await supabase
      .from('finance_transactions')
      .select('transaction_fingerprint')
      .eq('user_id', user.id)
      .in('transaction_fingerprint', fingerprints);

    const existingSet = new Set((existing || []).map(e => e.transaction_fingerprint));
    const newRows = dedupedRows.filter(r => !existingSet.has(r.transaction_fingerprint));

    if (newRows.length === 0) {
      fetchAll();
      return 0;
    }

    const { error, data } = await supabase.from('finance_transactions').insert(newRows).select();
    if (error) { toast.error('Import failed: ' + error.message); return 0; }
    const imported = data?.length || 0;
    fetchAll();
    return imported;
  };

  const updateTransaction = async (id: string, updates: Partial<FinanceTransaction>) => {
    const finalUpdates: any = { ...updates };
    // Strip client-side enriched fields that do not exist as Postgres columns on finance_transactions
    const CLIENT_ONLY_TX_KEYS = [
      'base_amount',
      'original_amount',
      'original_base_amount',
      'fixed_covered_amount',
      'fixed_overage_amount',
      'extra_fixed_bill_amount',
      'fixed_expense_name',
      'fixed_bill_budget_amount',
      'is_multi_week_fixed_bill',
      'is_payback_pair',
      'is_payback_neutral',
      'is_paired_payback_expense',
      'is_paired_payback_income',
      'has_payback_excess_income',
      'payback_covered_base',
      'payback_used_base',
    ];
    for (const key of CLIENT_ONLY_TX_KEYS) {
      delete finalUpdates[key];
    }
    if (updates.category_id) {
      const cat = categories.find(c => c.id === updates.category_id);
      if (cat?.type === 'income') {
        finalUpdates.is_transfer = false;
        finalUpdates.transfer_status = null;
      }
    }
    if (updates.is_refund || updates.matched_transaction_id || (updates.raw as any)?.payback_meta) {
      finalUpdates.is_transfer = false;
      finalUpdates.transfer_status = null;
      finalUpdates.transfer_side = null;
    }
    const { error } = await supabase.from('finance_transactions').update(finalUpdates).eq('id', id);
    if (error) {
      console.error('Update transaction error:', error);
      toast.error('Update failed: ' + error.message);
      return false;
    }

    // Durably mirror budget_month overrides in finance_settings.bank_tokens.tx_budget_months (+ localStorage)
    // so deployed bank-sync edge functions or overnight crons can never revert manual month shifts.
    if (user && updates.raw !== undefined) {
      try {
        let nextRawObj: Record<string, any> = {};
        if (typeof updates.raw === 'object' && updates.raw !== null) {
          nextRawObj = updates.raw as Record<string, any>;
        } else if (typeof updates.raw === 'string') {
          try { nextRawObj = JSON.parse(updates.raw) || {}; } catch {}
        }
        const nextBudgetMonth =
          typeof nextRawObj.budget_month === 'string' && /^\d{4}-\d{2}$/.test(nextRawObj.budget_month.trim())
            ? nextRawObj.budget_month.trim()
            : null;
        const matchedTx = transactions.find(t => t.id === id);
        const extKey = matchedTx?.external_transaction_id ? `ext:${matchedTx.external_transaction_id}` : null;

        const { data: settingsRow } = await supabase
          .from('finance_settings')
          .select('id, bank_tokens')
          .eq('user_id', user.id)
          .maybeSingle();

        const currentTokens =
          (settingsRow as any)?.bank_tokens && typeof (settingsRow as any).bank_tokens === 'object'
            ? { ...(settingsRow as any).bank_tokens }
            : {};
        const currentMap: Record<string, string> =
          currentTokens.tx_budget_months && typeof currentTokens.tx_budget_months === 'object'
            ? { ...currentTokens.tx_budget_months }
            : {};

        let mapChanged = false;
        if (nextBudgetMonth) {
          if (currentMap[id] !== nextBudgetMonth) {
            currentMap[id] = nextBudgetMonth;
            mapChanged = true;
          }
          if (extKey && currentMap[extKey] !== nextBudgetMonth) {
            currentMap[extKey] = nextBudgetMonth;
            mapChanged = true;
          }
        } else {
          if (id in currentMap) {
            delete currentMap[id];
            mapChanged = true;
          }
          if (extKey && extKey in currentMap) {
            delete currentMap[extKey];
            mapChanged = true;
          }
        }

        if (mapChanged) {
          currentTokens.tx_budget_months = currentMap;
          try {
            localStorage.setItem('gvb_tx_budget_months', JSON.stringify(currentMap));
          } catch {}
          if ((settingsRow as any)?.id) {
            await supabase
              .from('finance_settings')
              .update({ bank_tokens: currentTokens } as any)
              .eq('id', (settingsRow as any).id);
          } else {
            await supabase
              .from('finance_settings')
              .upsert({ user_id: user.id, bank_tokens: currentTokens } as any, { onConflict: 'user_id' });
          }
        }
      } catch (e) {
        console.warn('[budget-month] Failed to mirror durable override:', e);
      }
    }

    await fetchAll();
    return true;
  };

  /**
   * Returns the id of the user's hidden "External / Off-book" pseudo account, creating it on first use.
   * Used for logging trip expenses paid outside tracked accounts (e.g. cash, paid by partner).
   * Balance is always 0 so it never affects total cash, but its transactions count toward trip spend & weekly burn.
   */
  const getOrCreateExternalAccount = async (): Promise<string | null> => {
    if (!user) return null;
    const existing = accounts.find(a => a.provider === 'external');
    if (existing) return existing.id;
    const { data, error } = await supabase.from('finance_accounts').insert({
      user_id: user.id,
      account_name: 'External / Off-book',
      currency: settings?.base_currency || 'GBP',
      provider: 'external',
      balance: 0,
    }).select().single();
    if (error || !data) { toast.error('Failed to set up external account'); return null; }
    await fetchAll();
    return (data as any).id;
  };

  const addManualTransaction = async (tx: {
    account_id: string;
    amount: number;
    description: string;
    posted_at: string;
    currency?: string;
    merchant?: string | null;
    trip_id?: string | null;
    category_id?: string | null;
    goal_id?: string | null;
    is_fixed?: boolean;
    fixed_expense_id?: string | null;
    raw?: any;
  }) => {
    if (!user) return null;
    
    // Auto-detect fixed bill matching (e.g. Rent, Spotify, Gym) ONLY if is_fixed was not explicitly specified
    // and the transaction is NOT linked to a holiday trip or savings pool.
    let isFixed = tx.is_fixed ?? false;
    let fixedExpenseId = tx.fixed_expense_id || null;
    const isTripOrPoolManual = Boolean(tx.trip_id || (tx as any).is_travel_spend || tx.goal_id);

    if (tx.is_fixed === undefined && !fixedExpenseId && !isTripOrPoolManual && tx.description) {
      const descLower = tx.description.toLowerCase();
      const { data: feRows } = await supabase
        .from('finance_fixed_expenses' as any)
        .select('id, name')
        .eq('user_id', user.id);
      const feList = ((feRows as any[]) || []);
      const matched = feList.find(fe => {
        const nameLower = String(fe.name || '').toLowerCase();
        return nameLower && (descLower.includes(nameLower) || nameLower.includes(descLower));
      }) || (descLower.includes('rent') ? feList.find(fe => String(fe.name || '').toLowerCase().includes('rent')) : undefined);

      if (matched) {
        isFixed = true;
        fixedExpenseId = matched.id;
      }
    }

    const { data, error } = await supabase.from('finance_transactions').insert({
      user_id: user.id,
      account_id: tx.account_id,
      amount: tx.amount,
      description: tx.description,
      merchant: (tx as any).merchant || null,
      posted_at: tx.posted_at,
      currency: tx.currency || settings?.base_currency || 'GBP',
      trip_id: tx.trip_id || null,
      is_travel_spend: Boolean((tx as any).is_travel_spend || tx.trip_id),
      category_id: tx.category_id || null,
      goal_id: (tx as any).goal_id || null,
      is_fixed: isFixed,
      fixed_expense_id: fixedExpenseId,
      is_refund: (tx as any).is_refund || false,
      external_transaction_id: (tx as any).external_transaction_id || null,
      transaction_fingerprint: (tx as any).transaction_fingerprint || null,
      raw: tx.raw || null,
    } as any).select().single();
    if (error) { toast.error('Failed to log transaction: ' + error.message); return null; }
    await fetchAll();
    return data;
  };

  const deleteTransaction = async (id: string) => {
    const { error } = await supabase.from('finance_transactions').delete().eq('id', id);
    if (error) { toast.error('Delete failed'); return; }
    fetchAll();
  };

  const addGoal = async (goal: { name: string; description?: string | null; target_amount: number; currency: string; start_date?: string | null; deadline?: string; priority?: number; safety_mode?: string; assigned_amount?: number; color?: string }) => {
    if (!user) return null;
    // Prevent duplicate permanent Savings Stash or Emergency Fund rows from ever being created
    const wantsStash = (goal as any).is_stash === true || /stash/i.test(goal.name || '');
    if (wantsStash) {
      const existingStash = goals.find(g => (g as any).is_stash === true || /stash/i.test(g.name || ''));
      if (existingStash) {
        console.warn('[addGoal] Blocked duplicate Savings Stash creation; returning existing stash:', existingStash.id);
        return existingStash;
      }
    }
    const wantsEmergency = (goal as any).is_emergency === true || /emergency/i.test(goal.name || '');
    if (wantsEmergency) {
      const existingEm = goals.find(g => (g as any).is_emergency === true || /emergency/i.test(g.name || ''));
      if (existingEm) {
        console.warn('[addGoal] Blocked duplicate Emergency Fund creation; returning existing reserve:', existingEm.id);
        return existingEm;
      }
    }
    const { data, error } = await supabase.from('finance_goals').insert({ user_id: user.id, ...goal }).select().single();
    if (error) { toast.error('Failed to create goal'); return null; }
    toast.success('Goal created');
    fetchAll();
    return data;
  };

  const deleteGoal = async (id: string, options?: { allowSystemDuplicate?: boolean }): Promise<boolean> => {
    const existing = goals.find(g => g.id === id);
    const isStash = Boolean(existing && ((existing as any).is_stash || /stash/i.test(existing.name)));
    const isEmergency = Boolean(existing && ((existing as any).is_emergency || /emergency/i.test(existing.name)));
    if (isStash) {
      const stashCount = goals.filter(g => (g as any).is_stash || /stash/i.test(g.name)).length;
      if (stashCount <= 1) {
        if (!options?.allowSystemDuplicate) {
          toast.error('Savings Stash is a permanent core pot and cannot be deleted');
        }
        console.warn('[deleteGoal] Blocked deletion of last permanent Savings Stash:', existing?.name);
        return false;
      }
    }
    if (isEmergency) {
      const emCount = goals.filter(g => (g as any).is_emergency || /emergency/i.test(g.name)).length;
      if (emCount <= 1) {
        if (!options?.allowSystemDuplicate) {
          toast.error('Emergency Reserve is a permanent core pot and cannot be deleted');
        }
        console.warn('[deleteGoal] Blocked deletion of last permanent Emergency Reserve:', existing?.name);
        return false;
      }
    }
    const { error } = await supabase.from('finance_goals').delete().eq('id', id);
    if (error) { toast.error('Delete failed'); return false; }
    await fetchAll();
    return true;
  };

  const updateGoal = async (id: string, updates: Partial<FinanceGoal>): Promise<boolean> => {
    // Strip client-only / non-updatable fields so spreading a FinanceGoal never breaks Postgres
    const cleanUpdates: Record<string, any> = { ...updates };
    delete cleanUpdates.is_archived;
    delete cleanUpdates.archived_at;
    delete cleanUpdates.id;
    delete cleanUpdates.user_id;
    delete cleanUpdates.created_at;
    const { error } = await supabase.from('finance_goals').update(cleanUpdates).eq('id', id);
    if (error) {
      console.error('[updateGoal] Error:', error);
      toast.error(`Update failed: ${error.message}`);
      return false;
    }
    await fetchAll();
    return true;
  };

  const archiveGoal = async (
    id: string,
    archived: boolean,
    options?: { zeroAssigned?: boolean }
  ): Promise<boolean> => {
    const existing = goals.find(g => g.id === id);
    if (!existing) return false;
    if (archived && ((existing as any).is_stash || /stash/i.test(existing.name))) {
      toast.error('Savings Stash is a permanent core pot and cannot be archived');
      return false;
    }
    if (archived && ((existing as any).is_emergency || /emergency/i.test(existing.name))) {
      toast.error('Emergency Reserve is a permanent core pot and cannot be archived');
      return false;
    }
    const nextDescription = buildGoalDescriptionWithArchive(
      existing.description,
      archived,
      archived ? new Date().toISOString() : null,
    );
    const updates: Record<string, any> = {
      description: nextDescription,
    };
    if (archived && options?.zeroAssigned) {
      updates.assigned_amount = 0;
    }
    const { error } = await supabase.from('finance_goals').update(updates).eq('id', id);
    if (error) {
      console.error('[archiveGoal] Error:', error);
      toast.error(`Failed to ${archived ? 'archive' : 'restore'} pool: ${error.message}`);
      return false;
    }
    if (archived && options?.zeroAssigned) {
      localStorage.setItem(`gvb_pool_manual_zero_${id}`, 'true');
    }
    await fetchAll();
    return true;
  };

  const saveGoalPlan = async (plan: Omit<FinanceGoalPlan, 'id' | 'created_at'>) => {
    if (!user) return;
    const { error } = await supabase.from('finance_goal_plans').insert({ ...plan, user_id: user.id });
    if (error) { toast.error('Failed to save plan'); return; }
    fetchAll();
  };

  const updateSettings = async (updates: Partial<Pick<FinanceSettings, 'fx_rates' | 'base_currency' | 'user_timezone'>>) => {
    if (!user) return;
    if (updates.user_timezone) {
      localStorage.setItem('gvb_user_timezone', updates.user_timezone);
    }
    const existing: Partial<FinanceSettings> = settings || {};
    const updated = {
      ...existing,
      ...updates,
      user_id: user.id,
      fx_rates: {
        AUD_GBP: 0.52,
        GBP_AUD: 1.92,
        EUR_GBP: 0.85,
        GBP_EUR: 1.18,
        USD_GBP: 0.78,
        GBP_USD: 1.28,
        ...((existing.fx_rates as any) || {}),
        ...((updates.fx_rates as any) || {}),
      },
      base_currency: updates.base_currency || existing.base_currency || 'GBP',
      user_timezone: updates.user_timezone || existing.user_timezone || localStorage.getItem('gvb_user_timezone') || 'Europe/London',
    };
    setSettings(updated as any);
    const { error } = await supabase.from('finance_settings').upsert(updated as any, { onConflict: 'user_id' });
    if (error) {
      if (error.message?.includes('user_timezone')) {
        const fallback = { ...updated };
        delete (fallback as any).user_timezone;
        await supabase.from('finance_settings').upsert(fallback as any, { onConflict: 'user_id' });
      } else {
        toast.error('Settings update failed: ' + error.message);
        return;
      }
    }
    toast.success('Settings updated');
    await fetchAll();
  };

  const addCategory = async (cat: { name: string; type: string; is_cuttable?: boolean; color?: string }) => {
    if (!user) return null;
    const { data, error } = await supabase.from('finance_categories').insert({ user_id: user.id, ...cat }).select().single();
    if (error) { toast.error('Failed to add category'); return null; }
    await fetchAll();
    return data as FinanceCategory;
  };

  const updateCategory = async (id: string, updates: Partial<Pick<FinanceCategory, 'name' | 'type' | 'is_cuttable' | 'is_essential' | 'exclude_from_reports' | 'color' | 'is_archived'>>) => {
    const { error } = await supabase.from('finance_categories').update(updates as any).eq('id', id);
    if (error) {
      if (error.message?.includes('is_archived')) {
        const fallback = { ...updates };
        delete (fallback as any).is_archived;
        if (Object.keys(fallback).length > 0) {
          await supabase.from('finance_categories').update(fallback as any).eq('id', id);
        }
      } else {
        toast.error(`Update failed: ${error.message}`);
        return;
      }
    }
    fetchAll();
  };

  const deleteCategory = async (id: string) => {
    // Unassign transactions first
    await supabase.from('finance_transactions').update({ category_id: null }).eq('category_id', id);
    const { error } = await supabase.from('finance_categories').delete().eq('id', id);
    if (error) { toast.error('Delete failed'); return; }
    toast.success('Category deleted');
    fetchAll();
  };

  const checkUpStatus = async (): Promise<{ connected: boolean; error?: string; accountsCount?: number }> => {
    if (!user) return { connected: false, error: 'not_authenticated' };
    try {
      const session = await supabase.auth.getSession();
      if (!session.data.session) return { connected: false, error: 'not_authenticated' };

      const response = await fetch(`${SUPABASE_URL}/functions/v1/up-status`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${session.data.session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });

      const data = await response.json();
      if (data.connected) {
        toast.success(`Verified — ${data.accountsCount} account(s) found. Hit Sync to import transactions.`);
        fetchAll();
      } else if (data.error === 'missing_secret') {
        toast.error('UP_ACCESS_TOKEN not set in Cloud Secrets');
      } else if (data.error === 'invalid_token') {
        toast.error('UP_ACCESS_TOKEN is invalid or expired');
      } else {
        toast.error(data.message || 'Connection check failed');
      }
      return data;
    } catch (err) {
      console.error('Up status error:', err);
      toast.error('Network error checking Up status');
      return { connected: false, error: 'network' };
    }
  };

  const syncUpTransactions = async (opts?: { skipAutoCategorize?: boolean }) => {
    if (!user) return;
    try {
      const session = await supabase.auth.getSession();
      if (!session.data.session) {
        toast.error('Not authenticated');
        return;
      }

      const rawSnap = await snapshotUserRawMeta();
      await prepareUpTransactionsForSync();

      const response = await fetch(`${SUPABASE_URL}/functions/v1/up-sync`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${session.data.session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });

      const data = await response.json();
      if (!response.ok) {
        toast.error(data.error || 'Sync failed');
        return;
      }

      await restoreUserRawMeta(rawSnap);
      await prepareUpTransactionsForSync();

      toast.success(`Synced ${data.accountsSynced} accounts, ${data.transactionsImported} transactions`);
      
      if (!opts?.skipAutoCategorize) {
        await categorizeTransactions();
      }
      
      await fetchAll();
    } catch (err) {
      console.error('Up sync error:', err);
      toast.error('Network error during sync');
    }
  };

  const checkWiseStatus = async (): Promise<{ connected: boolean; error?: string; accountsCount?: number }> => {
    if (!user) return { connected: false, error: 'not_authenticated' };
    try {
      const session = await supabase.auth.getSession();
      if (!session.data.session) return { connected: false, error: 'not_authenticated' };

      const response = await fetch(`${SUPABASE_URL}/functions/v1/wise-status`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${session.data.session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });

      const data = await response.json();
      if (data.connected) {
        toast.success(`Verified — ${data.accountsCount} Wise account(s) found.`);
        fetchAll();
      } else if (data.error === 'missing_secret') {
        toast.error('WISE_API_KEY not set in Cloud Secrets');
      } else if (data.error === 'invalid_token') {
        toast.error('WISE_API_KEY is invalid or expired');
      } else {
        toast.error(data.message || 'Connection check failed');
      }
      return data;
    } catch (err) {
      console.error('Wise status error:', err);
      toast.error('Network error checking Wise status');
      return { connected: false, error: 'network' };
    }
  };

  const connectWise = async (token: string): Promise<boolean> => {
    if (!user) return false;
    try {
      const session = await supabase.auth.getSession();
      if (!session.data.session) return false;

      const response = await fetch(`${SUPABASE_URL}/functions/v1/wise-connect`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${session.data.session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ token }),
      });

      const data = await response.json();
      if (response.ok && data.success) {
        toast.success('Wise account connected successfully!');
        fetchAll();
        return true;
      } else {
        toast.error(data.error || 'Failed to connect Wise');
        return false;
      }
    } catch (err) {
      console.error('Wise connect error:', err);
      toast.error('Network error connecting Wise');
      return false;
    }
  };

  const syncWiseTransactions = async (token?: string, opts?: { skipAutoCategorize?: boolean }) => {
    if (!user) return;
    try {
      const session = await supabase.auth.getSession();
      if (!session.data.session) {
        toast.error('Not authenticated');
        return;
      }

      const rawSnap = await snapshotUserRawMeta();
      const activeToken = token || localStorage.getItem('gvb_wise_api_token') || undefined;

      const response = await fetch(`${SUPABASE_URL}/functions/v1/wise-sync`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${session.data.session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ token: activeToken }),
      });

      const data = await response.json();
      if (!response.ok) {
        toast.error(data.error || 'Sync failed');
        if (data.error && (data.error.includes('Missing') || data.error.includes('invalid') || data.error.includes('token'))) {
          window.dispatchEvent(new CustomEvent('open-wise-token-modal'));
        }
        return;
      }

      await restoreUserRawMeta(rawSnap);

      if (activeToken) {
        localStorage.setItem('gvb_wise_api_token', activeToken);
      }

      toast.success(data.message || `Synced Wise accounts: imported ${data.transactionsImported} transactions`);
      
      if (!opts?.skipAutoCategorize) {
        await categorizeTransactions();
      }
      
      await fetchAll();
    } catch (err) {
      console.error('Wise sync error:', err);
      toast.error('Network error during sync');
    }
  };

  const syncMonzoDirect = async (
    overrideToken?: string,
    opts?: { silent?: boolean; skipAutoCategorize?: boolean }
  ): Promise<{ connected: boolean; success: boolean; accountsCount: number; transactionsImported: number; inserted: number; error?: string }> => {
    if (!user) {
      return { connected: false, success: false, accountsCount: 0, transactionsImported: 0, inserted: 0, error: 'Not authenticated' };
    }

    // 0. If URL has ?code= from Monzo OAuth redirect, exchange it FIRST before reading/writing bank_tokens
    const urlParams = new URLSearchParams(window.location.search);
    const oauthCode = urlParams.get('code');
    if (oauthCode) {
      window.history.replaceState({}, document.title, window.location.pathname);
      try {
        const defaultCid = atob('b2F1dGgyY2xpZW50XzAwMDBCQUlVTWhyQThqRGdVNllkbXI=');
        const defaultCsec = atob(
          'bW56Y29uZi5KQTlhdHFqd1VEQ2dPYm5TUzJnVlJIVUZyUFNOUms2Q2RGQXliTTAxZE9mbnhsZXJ1S1hMUXNPN2pwTWIyMkN6YnJmWUJwVCs1dEQrN0NqV0pxdWdNQT09'
        );
        const rawLocalCid = (localStorage.getItem('gvb_monzo_client_id') || '').trim();
        const rawLocalCsec = (localStorage.getItem('gvb_monzo_client_secret') || '').trim();
        const cid =
          rawLocalCid && rawLocalCid !== 'oauth2client_0000BAg6n5qTpwiJJM1EbT'
            ? rawLocalCid
            : defaultCid;
        const csec =
          rawLocalCsec &&
          rawLocalCsec.startsWith('mnzconf.') &&
          !rawLocalCsec.endsWith('WJpugMA==')
            ? rawLocalCsec
            : defaultCsec;
        localStorage.setItem('gvb_monzo_client_id', cid);
        localStorage.setItem('gvb_monzo_client_secret', csec);
        const redirectUri =
          cid === defaultCid
            ? 'https://gvb-playbook.vercel.app/finance/settings'
            : `${window.location.origin}/finance/settings`;

        const tokenRes = await fetch('https://api.monzo.com/oauth2/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: cid,
            client_secret: csec,
            redirect_uri: redirectUri,
            code: oauthCode.trim(),
          }).toString(),
        });

        if (tokenRes.ok) {
          const tokenData = await tokenRes.json();
          const newAccess = tokenData.access_token;
          const newRefresh = tokenData.refresh_token;
          const expiresIn = tokenData.expires_in || 21600;

          if (newAccess) localStorage.setItem('gvb_monzo_access_token', newAccess);
          if (newRefresh) localStorage.setItem('gvb_monzo_refresh_token', newRefresh);

          const { data: currentRow } = await supabase
            .from('finance_settings')
            .select('bank_tokens')
            .eq('user_id', user.id)
            .maybeSingle();

          const updatedTokens = {
            ...((currentRow as any)?.bank_tokens || {}),
            monzo: newAccess,
            monzo_refresh: newRefresh,
            monzo_expires_at: Date.now() + expiresIn * 1000,
            monzo_client_id: cid,
            monzo_client_secret: csec,
          };

          await supabase
            .from('finance_settings')
            .upsert(
              {
                user_id: user.id,
                bank_tokens: updatedTokens,
                updated_at: new Date().toISOString(),
              } as any,
              { onConflict: 'user_id' }
            );

          toast.success(
            'Permanent Monzo OAuth linked! Open the Monzo app on your phone and tap Approve, then click Verify Connection.',
            { duration: 12000 }
          );
        } else {
          const errText = await tokenRes.text();
          console.error('[monzo-direct] OAuth code exchange failed:', errText);
          toast.error(`Monzo OAuth exchange failed: ${errText}`);
        }
      } catch (exchangeErr: any) {
        console.error('[monzo-direct] OAuth code exchange error:', exchangeErr);
      }
    }

    // Read stored bank_tokens from settings
    let storedBankTokens: any = {};
    try {
      const { data: settingsRow } = await supabase
        .from('finance_settings')
        .select('bank_tokens')
        .eq('user_id', user.id)
        .maybeSingle();
      if ((settingsRow as any)?.bank_tokens) {
        storedBankTokens = (settingsRow as any).bank_tokens;
      }
    } catch (e) {
      console.warn('[monzo-direct] Failed to read bank_tokens:', e);
    }

    const savedRefresh = storedBankTokens?.monzo_refresh || localStorage.getItem('gvb_monzo_refresh_token') || '';
    if (savedRefresh && !storedBankTokens.monzo_refresh) {
      storedBankTokens.monzo_refresh = savedRefresh;
    }

    const candidates = Array.from(
      new Set(
        [
          overrideToken?.replace(/\s+/g, ''),
          storedBankTokens?.monzo?.replace(/\s+/g, ''),
          localStorage.getItem('gvb_monzo_access_token')?.replace(/\s+/g, ''),
        ].filter((t): t is string => Boolean(t && t.length > 20))
      )
    );

    let activeToken: string | null = null;
    let monzoAccounts: any[] = [];
    let lastStatus = 0;

    for (const candidate of candidates) {
      try {
        const res = await fetch('https://api.monzo.com/accounts', {
          headers: {
            Authorization: `Bearer ${candidate}`,
            Accept: 'application/json',
          },
        });
        lastStatus = res.status;
        if (res.ok) {
          const data = await res.json();
          const openAccs = (data.accounts || []).filter((a: any) => !a.closed);
          if (openAccs.length > 0) {
            activeToken = candidate;
            monzoAccounts = openAccs;
            break;
          }
        } else if (res.status === 403 && candidate === storedBankTokens?.monzo?.replace(/\s+/g, '')) {
          // 403 on the freshly issued OAuth token means Monzo is waiting for phone app SCA approval — do not fall back or rotate yet
          break;
        }
      } catch (err) {
        console.warn('[monzo-direct] candidate token check failed:', err);
      }
    }

    // If access token expired (401) and a permanent OAuth refresh_token is stored, rotate directly via Monzo OAuth2
    if ((!activeToken || monzoAccounts.length === 0) && lastStatus !== 403 && storedBankTokens?.monzo_refresh) {
      try {
        const defaultCid = atob('b2F1dGgyY2xpZW50XzAwMDBCQUlVTWhyQThqRGdVNllkbXI=');
        const defaultCsec = atob(
          'bW56Y29uZi5KQTlhdHFqd1VEQ2dPYm5TUzJnVlJIVUZyUFNOUms2Q2RGQXliTTAxZE9mbnhsZXJ1S1hMUXNPN2pwTWIyMkN6YnJmWUJwVCs1dEQrN0NqV0pxdWdNQT09'
        );
        const storedCid = (storedBankTokens.monzo_client_id || '').trim();
        const storedCsec = (storedBankTokens.monzo_client_secret || '').trim();
        const clientId =
          storedCid && storedCid !== 'oauth2client_0000BAg6n5qTpwiJJM1EbT'
            ? storedCid
            : defaultCid;
        const clientSecret =
          storedCsec && storedCsec.startsWith('mnzconf.') && !storedCsec.endsWith('WJpugMA==')
            ? storedCsec
            : defaultCsec;

        const refreshRes = await fetch('https://api.monzo.com/oauth2/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'refresh_token',
            client_id: clientId,
            client_secret: clientSecret,
            refresh_token: storedBankTokens.monzo_refresh,
          }).toString(),
        });

        if (refreshRes.ok) {
          const freshData = await refreshRes.json();
          const newAccessToken = (freshData.access_token || '').replace(/\s+/g, '');
          const newRefreshToken = freshData.refresh_token || storedBankTokens.monzo_refresh;
          const newExpiresAt = Date.now() + (freshData.expires_in || 21600) * 1000;

          if (newRefreshToken) {
            localStorage.setItem('gvb_monzo_refresh_token', newRefreshToken);
          }

          if (newAccessToken) {
            storedBankTokens = {
              ...storedBankTokens,
              monzo: newAccessToken,
              monzo_refresh: newRefreshToken,
              monzo_expires_at: newExpiresAt,
              monzo_client_id: clientId,
              monzo_client_secret: clientSecret,
            };
            const accRes = await fetch('https://api.monzo.com/accounts', {
              headers: {
                Authorization: `Bearer ${newAccessToken}`,
                Accept: 'application/json',
              },
            });
            lastStatus = accRes.status;
            if (accRes.ok) {
              const accData = await accRes.json();
              const openAccs = (accData.accounts || []).filter((a: any) => !a.closed);
              if (openAccs.length > 0) {
                activeToken = newAccessToken;
                monzoAccounts = openAccs;
              }
            }
          }
        }
      } catch (refreshErr) {
        console.warn('[monzo-direct] OAuth refresh rotation failed:', refreshErr);
      }
    }

    if (!activeToken || monzoAccounts.length === 0) {
      return {
        connected: false,
        success: false,
        accountsCount: 0,
        transactionsImported: 0,
        inserted: 0,
        error:
          lastStatus === 403
            ? 'Open the Monzo app on your phone and tap Approve to finish linking, then click Verify Connection.'
            : lastStatus === 401
              ? 'Monzo token is invalid or expired'
              : 'Could not connect to Monzo API',
      };
    }

    // Persist verified working token locally & in finance_settings (preserving monzo_refresh)
    localStorage.setItem('gvb_monzo_access_token', activeToken);
    try {
      const { data: latestRow } = await supabase
        .from('finance_settings')
        .select('bank_tokens')
        .eq('user_id', user.id)
        .maybeSingle();
      const latestTokens = (latestRow as any)?.bank_tokens || {};
      const bankTokens = {
        ...storedBankTokens,
        ...latestTokens,
        monzo: activeToken,
        ...(savedRefresh || latestTokens.monzo_refresh
          ? { monzo_refresh: latestTokens.monzo_refresh || savedRefresh }
          : {}),
      };
      await supabase
        .from('finance_settings')
        .upsert(
          {
            user_id: user.id,
            bank_tokens: bankTokens,
            updated_at: new Date().toISOString(),
          } as any,
          { onConflict: 'user_id' }
        );
    } catch (e) {
      console.warn('[monzo-direct] Failed to persist token to finance_settings:', e);
    }

    // Fetch existing Monzo accounts & categories in DB
    const [{ data: existingDbAccounts }, { data: dbCategories }] = await Promise.all([
      supabase.from('finance_accounts').select('*').eq('user_id', user.id).eq('provider', 'monzo'),
      supabase.from('finance_categories').select('*').eq('user_id', user.id),
    ]);

    const catList = (dbCategories || categories || []) as FinanceCategory[];
    const gammaCat = catList.find(c => c.type === 'income' && c.name.toLowerCase().includes('gamma'));

    const extToDbId: Record<string, string> = {};
    const nowIso = new Date().toISOString();

    for (const acc of monzoAccounts) {
      let balanceVal = 0;
      try {
        const balRes = await fetch(`https://api.monzo.com/balance?account_id=${acc.id}`, {
          headers: {
            Authorization: `Bearer ${activeToken}`,
            Accept: 'application/json',
          },
        });
        if (balRes.ok) {
          const balData = await balRes.json();
          balanceVal = (balData.balance || 0) / 100;
        }
      } catch (e) {
        console.warn('[monzo-direct] Balance fetch failed for', acc.id, e);
      }

      const isJoint = acc.type === 'uk_retail_joint' || acc.owner_type === 'joint';
      const defaultCleanName = isJoint ? 'Monzo Joint Account' : 'Monzo Personal';

      const existingMatch =
        (existingDbAccounts || []).find((a: any) => a.external_account_id === String(acc.id)) ||
        (isJoint
          ? (existingDbAccounts || []).find((a: any) => (a.account_name || '').toLowerCase().includes('joint'))
          : (existingDbAccounts || []).find(
              (a: any) => !a.external_account_id && !(a.account_name || '').toLowerCase().includes('joint')
            ));

      if (existingMatch) {
        const existingName = (existingMatch.account_name || '').trim();
        const isRawMonzoIdName =
          existingName.startsWith('user_0000') ||
          existingName.toLowerCase().startsWith('joint account between user_');
        const finalName = isRawMonzoIdName || !existingName ? defaultCleanName : existingName;

        await supabase
          .from('finance_accounts')
          .update({
            account_name: finalName,
            balance: balanceVal,
            currency: acc.currency || 'GBP',
            external_account_id: String(acc.id),
            last_synced_at: nowIso,
            source_type: 'bank',
          })
          .eq('id', existingMatch.id);
        extToDbId[String(acc.id)] = existingMatch.id;
      } else {
        const { data: insertedAcc } = await supabase
          .from('finance_accounts')
          .upsert(
            {
              user_id: user.id,
              provider: 'monzo',
              account_name: defaultCleanName,
              currency: acc.currency || 'GBP',
              balance: balanceVal,
              external_account_id: String(acc.id),
              last_synced_at: nowIso,
              source_type: 'bank',
            },
            { onConflict: 'user_id,external_account_id' }
          )
          .select('id')
          .maybeSingle();

        if (insertedAcc?.id) {
          extToDbId[String(acc.id)] = insertedAcc.id;
        }
      }
    }

    // Fetch transactions for each Monzo account
    let transactionsImported = 0;
    const dbAccountIds = Object.values(extToDbId);
    const { data: existingTxs } = dbAccountIds.length > 0
      ? await supabase
          .from('finance_transactions')
          .select('id, account_id, external_transaction_id, transaction_fingerprint, category_id, is_transfer, goal_id, is_fixed, is_reimbursable, reimbursement_status, amount, description, merchant, posted_at, is_refund, matched_transaction_id, raw')
          .eq('user_id', user.id)
          .in('account_id', dbAccountIds)
          .order('posted_at', { ascending: false })
          .limit(5000)
      : { data: [] as any[] };

    const existingByExtKey = new Map<string, any>();
    for (const row of existingTxs || []) {
      if (row.external_transaction_id) {
        existingByExtKey.set(`${row.account_id}:${row.external_transaction_id}`, row);
      }
    }

    const isJointHiddenInDb = (existingDbAccounts || []).some(
      (a: any) => (a.account_name || '').toLowerCase().includes('joint') && Boolean(a.exclude_from_totals)
    );

    for (const acc of monzoAccounts) {
      const dbAccountId = extToDbId[String(acc.id)];
      if (!dbAccountId) continue;

      let txs: any[] = [];
      try {
        const txRes = await fetch(
          `https://api.monzo.com/transactions?account_id=${acc.id}&limit=100&expand[]=merchant`,
          {
            headers: {
              Authorization: `Bearer ${activeToken}`,
              Accept: 'application/json',
            },
          }
        );
        if (txRes.ok) {
          const txData = await txRes.json();
          txs = txData.transactions || [];
        } else {
          const since = new Date();
          since.setDate(since.getDate() - 89);
          const sinceStr = since.toISOString().split('.')[0] + 'Z';
          const retryRes = await fetch(
            `https://api.monzo.com/transactions?account_id=${acc.id}&since=${sinceStr}&limit=100&expand[]=merchant`,
            {
              headers: {
                Authorization: `Bearer ${activeToken}`,
                Accept: 'application/json',
              },
            }
          );
          if (retryRes.ok) {
            const retryData = await retryRes.json();
            txs = retryData.transactions || [];
          }
        }
      } catch (e) {
        console.warn('[monzo-direct] Transactions fetch failed for', acc.id, e);
      }

      const rowsToUpsert: any[] = [];
      for (const tx of txs) {
        if (tx.decline_reason) continue; // Skip declined card attempts
        const rawAmount = (tx.amount || 0) / 100;
        if (rawAmount === 0) continue;

        const postedAt = tx.created || tx.settled || nowIso;
        const merchantName =
          typeof tx.merchant === 'object' && tx.merchant?.name
            ? tx.merchant.name
            : tx.counterparty?.name || null;
        const rawDesc = (tx.description || 'Monzo transaction').trim();
        const isToJoint =
          rawDesc.toLowerCase().includes('joint') ||
          (merchantName || '').toLowerCase().includes('joint');
        const description = rawDesc.toLowerCase().startsWith('joint account between user_')
          ? 'Transfer to Monzo Joint Account'
          : /^\d+$/.test(rawDesc) && merchantName
            ? `${merchantName} (${rawDesc})`
            : rawDesc;
        const merchant = isToJoint ? 'Monzo Joint Account' : (merchantName || rawDesc || null);

        const fingerprint = await computeTxFingerprint({
          user_id: user.id,
          account_id: dbAccountId,
          posted_at: postedAt,
          amount: rawAmount,
          description,
          external_transaction_id: tx.id ? String(tx.id) : null,
        });
        const externalTxId = tx.id ? String(tx.id) : fingerprint;
        const extKey = `${dbAccountId}:${externalTxId}`;
        const existing = existingByExtKey.get(extKey);

        const fullText = `${description} ${merchant || ''} ${tx.counterparty?.name || ''}`.toLowerCase();
        const isGammaSalary = rawAmount >= 500 && fullText.includes('gamma');
        const isGammaReimb = rawAmount > 0 && rawAmount < 500 && fullText.includes('gamma network');
        const isToHiddenJointOrExternalPerson =
          (isToJoint && isJointHiddenInDb) ||
          fullText.includes('kiri') ||
          fullText.includes('smyth');
        const isOutgoingTransfer =
          rawAmount < 0 &&
          !isToHiddenJointOrExternalPerson &&
          (fullText.includes('gabriella') ||
            (isToJoint && !isJointHiddenInDb) ||
            fullText.includes('wise') ||
            fullText.includes('up bank') ||
            fullText.includes('savings') ||
            /^pot_[0-9a-z]+/i.test(rawDesc));

        const defaultCatId =
          isGammaSalary && gammaCat
            ? gammaCat.id
            : autoCategorizeTx(`${description} ${merchant || ''}`, catList);

        let localPaycheckMeta: any = null;
        if (existing?.id && typeof localStorage !== 'undefined') {
          try {
            const snapStr = localStorage.getItem(`paycheck_allocation_snapshot_${existing.id}`);
            const isProcLocal = localStorage.getItem(`paycheck_processed_${existing.id}`) === 'true';
            if (snapStr || isProcLocal) {
              localPaycheckMeta = {
                paycheck_allocated: true,
                ...(snapStr ? { paycheck_allocation_breakdown: JSON.parse(snapStr) } : {}),
              };
            }
          } catch {
            localPaycheckMeta = null;
          }
        }

        let existingRawObj: any = {};
        if (typeof existing?.raw === 'object' && existing?.raw !== null) {
          existingRawObj = existing.raw;
        } else if (typeof existing?.raw === 'string') {
          try { existingRawObj = JSON.parse(existing.raw); } catch {}
        }

        const mergedRaw =
          existing?.raw || localPaycheckMeta
            ? {
                ...existingRawObj,
                ...(localPaycheckMeta || {}),
              }
            : null;

        const isExistingPayback = Boolean((existing as any)?.is_refund || existingRawObj?.payback_meta || (existing as any)?.matched_transaction_id);

        rowsToUpsert.push({
          user_id: user.id,
          account_id: dbAccountId,
          external_transaction_id: externalTxId,
          posted_at: postedAt,
          description,
          merchant,
          amount: rawAmount,
          currency: tx.currency || 'GBP',
          category_id: existing?.category_id ?? defaultCatId ?? null,
          is_refund: rawAmount < 0 ? false : Boolean((existing as any)?.is_refund),
          matched_transaction_id: (existing as any)?.matched_transaction_id ?? null,
          is_transfer:
            isExistingPayback || isGammaSalary || isToHiddenJointOrExternalPerson
              ? false
              : existing && existing.is_transfer !== undefined && existing.is_transfer !== null
                ? existing.is_transfer
                : isOutgoingTransfer,
          transfer_side:
            isExistingPayback || isGammaSalary || isToHiddenJointOrExternalPerson
              ? null
              : isOutgoingTransfer
                ? 'out'
                : null,
          transfer_status:
            isExistingPayback || isGammaSalary || isToHiddenJointOrExternalPerson
              ? null
              : isOutgoingTransfer
                ? 'auto_confirmed'
                : null,
          goal_id: existing?.goal_id ?? null,
          is_fixed: existing?.is_fixed ?? false,
          is_reimbursable: existing?.is_reimbursable ?? isGammaReimb,
          reimbursement_status: existing?.reimbursement_status ?? (isGammaReimb ? 'reimbursed' : null),
          transaction_fingerprint: fingerprint,
          raw: mergedRaw,
        });
      }

      if (rowsToUpsert.length > 0) {
        const { data: upserted, error: upsertErr } = await supabase
          .from('finance_transactions')
          .upsert(rowsToUpsert, {
            onConflict: 'account_id,external_transaction_id',
            ignoreDuplicates: false,
          })
          .select('id');
        if (!upsertErr && upserted) {
          transactionsImported += upserted.length;
        }
      }
    }

    return {
      connected: true,
      success: true,
      accountsCount: monzoAccounts.length,
      transactionsImported,
      inserted: transactionsImported,
    };
  };

  const checkMonzoStatus = async (): Promise<{ connected: boolean; error?: string; accountsCount?: number }> => {
    if (!user) return { connected: false, error: 'not_authenticated' };
    try {
      const directRes = await syncMonzoDirect(undefined, { silent: true });
      if (directRes.connected) {
        toast.success(`Verified — ${directRes.accountsCount} Monzo account(s) connected & synced!`);
        await fetchAll();
        return { connected: true, accountsCount: directRes.accountsCount };
      }

      const session = await supabase.auth.getSession();
      if (!session.data.session) return { connected: false, error: 'not_authenticated' };

      const response = await fetch(`${SUPABASE_URL}/functions/v1/monzo-status`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${session.data.session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });

      const data = await response.json();
      if (data.connected) {
        toast.success(`Verified — ${data.accountsCount} Monzo account(s) found.`);
        fetchAll();
      } else {
        toast.error(data.message || directRes.error || 'Connection check failed');
      }
      return data;
    } catch (err) {
      console.error('Monzo status error:', err);
      toast.error('Network error checking Monzo status');
      return { connected: false, error: 'network' };
    }
  };

  const connectMonzo = async (token?: string): Promise<any> => {
    if (!user) return false;
    try {
      const directRes = await syncMonzoDirect(token);
      if (directRes.success) {
        toast.success(
          `Monzo connected! Synced ${directRes.accountsCount} account(s) & ${directRes.transactionsImported} transaction(s).`
        );
        await fetchAll();
        return directRes;
      }

      const session = await supabase.auth.getSession();
      if (!session.data.session) return false;

      const response = await fetch(`${SUPABASE_URL}/functions/v1/monzo-connect`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${session.data.session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ token }),
      });

      const data = await response.json();
      if (response.ok && data.success) {
        toast.success('Monzo account connected successfully!');
        fetchAll();
        return { success: true, connected: true, accountsCount: data.accountsSynced || 1 };
      } else {
        toast.error(data.error || directRes.error || 'Failed to connect Monzo');
        return false;
      }
    } catch (err) {
      console.error('Monzo connect error:', err);
      toast.error('Network error connecting Monzo');
      return false;
    }
  };

  const syncMonzoTransactions = async (token?: string, opts?: { skipAutoCategorize?: boolean }): Promise<any> => {
    if (!user) return { error: 'Not authenticated' };
    try {
      const directRes = await syncMonzoDirect(token, opts);
      if (directRes.success) {
        toast.success(`Synced Monzo accounts: imported ${directRes.transactionsImported} transactions`);
        if (!opts?.skipAutoCategorize) {
          await categorizeTransactions();
        }
        await fetchAll();
        return directRes;
      }

      const session = await supabase.auth.getSession();
      if (!session.data.session) {
        toast.error('Not authenticated');
        return { error: 'Not authenticated' };
      }

      const response = await fetch(`${SUPABASE_URL}/functions/v1/monzo-sync`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${session.data.session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ token }),
      });

      const data = await response.json();
      if (!response.ok) {
        toast.error(data.error || directRes.error || 'Sync failed');
        return { error: data.error || directRes.error || 'Sync failed' };
      }

      toast.success(`Synced Monzo accounts: imported ${data.transactionsImported} transactions`);
      
      if (!opts?.skipAutoCategorize) {
        await categorizeTransactions();
      }
      
      await fetchAll();
      return { ...data, inserted: data.transactionsImported || 0 };
    } catch (err) {
      console.error('Monzo sync error:', err);
      toast.error('Network error during sync');
      return { error: 'Network error during sync' };
    }
  };

  const categorizeTransactions = async () => {
    if (!user) return;
    try {
      const session = await supabase.auth.getSession();
      if (!session.data.session) {
        toast.error('Not authenticated');
        return;
      }

      const response = await fetch(`${SUPABASE_URL}/functions/v1/finance-categorize`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${session.data.session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });

      const data = await response.json();
      if (!response.ok) {
        toast.error(data.error || 'Categorisation failed');
        return;
      }

      if (data.categorized > 0) {
        toast.success(`Categorised ${data.categorized} transactions (${data.rule} rules, ${data.ai} AI)`);
      } else {
        toast.info(data.message || 'All transactions categorised');
      }

      // Auto-categorisation & repair pass:
      // STRICT RULE: Only consider transactions that currently have NO category assigned (category_id is null).
      // Any previously assigned transaction is 100% UNTOUCHED!
      const { data: uncatDbTxs } = await supabase
        .from('finance_transactions')
        .select('*')
        .eq('user_id', user.id)
        .is('category_id', null);

      const genericIncomeCat = categories.find(c => c.name.toLowerCase() === 'income');
      const gammaCat = categories.find(c => c.type === 'income' && c.name.toLowerCase().includes('gamma'));
      const ventureCat = categories.find(c => c.type === 'income' && (c.name.toLowerCase().includes('venture') || c.name.toLowerCase().includes('advisory')));
      const rentCat = categories.find(c => c.name.toLowerCase() === 'rent');

      for (const t of (uncatDbTxs || [])) {
        // Defensive check: if it already has a category, never touch it!
        if (t.category_id) continue;

        const cleanDesc = (t.description || '').replace(/<[^>]*>/g, '').trim();
        const cleanMerch = (t.merchant || '').replace(/<[^>]*>/g, '').trim() || null;
        let targetAmount = t.amount;

        // Fix £3k Gabriella Blyth deposit if negative
        if (Math.abs(t.amount) === 3000 && (cleanDesc.toUpperCase().includes('GABRIELLA') || cleanDesc.toUpperCase().includes('NOREF'))) {
          targetAmount = 3000.00;
        }

        const descUpper = cleanDesc.toUpperCase();
        const merchUpper = (cleanMerch || '').toUpperCase();
        const fullText = `${descUpper} ${merchUpper}`;

        const isBatchbase = fullText.includes('BATCHBASE') || fullText.includes('BATCH BASE');
        const isGabriella = fullText.includes('GABRIELLA');
        const absAmt = Math.abs(targetAmount);
        const isVentureIncome = isBatchbase || fullText.includes('VENTURE') || fullText.includes('ADVISORY');
        const isGabriellaOrUp = !isVentureIncome && (isGabriella || fullText.includes('UP ACCOUNT') || fullText.includes('UP BANK'));

        // Flag internal transfers from savings (strictly savings transfer keywords)
        const isSavingsTransfer = !isVentureIncome && !isBatchbase && !isGabriella && (
          fullText.includes('TRANSFER FROM SAVINGS') ||
          fullText.includes('SAVINGS TRANSFER') ||
          fullText.includes('TRANSFER TO SAVINGS')
        );

        if (targetAmount > 0 && !isSavingsTransfer) {
          let assignedCatId: string | null = null;
          if (isVentureIncome && ventureCat) {
            assignedCatId = ventureCat.id;
          } else if (fullText.includes('GAMMA') && gammaCat) {
            assignedCatId = gammaCat.id;
          } else if (isGabriellaOrUp && genericIncomeCat) {
            assignedCatId = genericIncomeCat.id;
          }

          if (assignedCatId) {
            await supabase.from('finance_transactions').update({
              amount: targetAmount,
              description: cleanDesc,
              merchant: cleanMerch,
              is_transfer: false,
              transfer_side: null,
              transfer_status: null,
              category_id: assignedCatId,
            }).eq('id', t.id);
          } else if (cleanDesc !== t.description || cleanMerch !== t.merchant || targetAmount !== t.amount) {
            await supabase.from('finance_transactions').update({
              amount: targetAmount,
              description: cleanDesc,
              merchant: cleanMerch,
            }).eq('id', t.id);
          }
        } else if (targetAmount < 0 && (fullText.includes('EVANS') || fullText.includes('RENTAL') || fullText.includes('LANDLORD') || fullText.includes('RENT'))) {
          if (rentCat) {
            await supabase.from('finance_transactions').update({
              amount: targetAmount,
              description: cleanDesc,
              merchant: cleanMerch,
              is_fixed: true,
              category_id: rentCat.id,
              is_transfer: false,
            }).eq('id', t.id);
          }
        } else if (cleanDesc !== t.description || cleanMerch !== t.merchant || targetAmount !== t.amount) {
          await supabase.from('finance_transactions').update({
            amount: targetAmount,
            description: cleanDesc,
            merchant: cleanMerch,
          }).eq('id', t.id);
        }
      }

      await fetchAll();
    } catch (err) {
      console.error('Categorize error:', err);
      toast.error('Network error during categorisation');
    }
  };

  // -- Computed values --
  const convertToBase = useCallback((amount: number, fromCurrency: string): number => {
    const base = (settings?.base_currency || 'GBP').toUpperCase();
    return convertCurrencyAmount(amount, fromCurrency, base, (settings?.fx_rates || {}) as Record<string, number>);
  }, [settings]);

  const totalCashByCurrency = useCallback(() => {
    const totals: Record<string, number> = {};
    for (const acc of accounts) {
      if (acc.exclude_from_totals) continue;
      totals[acc.currency] = (totals[acc.currency] || 0) + acc.balance;
    }
    return totals;
  }, [accounts]);

  const totalCashBase = useCallback(() => {
    return accounts
      .filter(acc => !acc.exclude_from_totals)
      .reduce((sum, acc) => sum + convertToBase(acc.balance, acc.currency), 0);
  }, [accounts, convertToBase]);

  const addImportLog = async (log: {
    account_id: string; file_name: string; file_type: string;
    transactions_imported: number; transactions_skipped: number;
    balance_extracted: number | null;
  }) => {
    if (!user) return;
    await supabase.from('finance_import_logs').insert({
      user_id: user.id,
      ...log,
    });
    // Auto-prune logs older than 90 days to keep database lean without losing history
    const ninetyDaysAgo = subDays(new Date(), 90).toISOString();
    supabase.from('finance_import_logs').delete().lt('created_at', ninetyDaysAgo).then(() => {}, () => {});
    fetchAll();
  };

  const addIncomeSourceTag = async (sourceKey: string, groupName: string) => {
    if (!user) return;
    const { error } = await supabase.from('income_source_tags' as any).upsert(
      { user_id: user.id, source_key: sourceKey, group_name: groupName },
      { onConflict: 'user_id,source_key' } as any,
    );
    if (error) { toast.error('Failed to tag source'); return; }
    toast.success(`"${sourceKey}" → ${groupName}`);
    fetchAll();
  };

  const deleteIncomeSourceTag = async (id: string) => {
    const { error } = await supabase.from('income_source_tags' as any).delete().eq('id', id);
    if (error) { toast.error('Delete failed'); return; }
    fetchAll();
  };

  return {
    accounts, categories, transactions, goals, goalPlans, settings, loading,
    hasLoadedOnce: hasLoadedOnce.current,
    importLogs, addImportLog, deleteImportLog,
    incomeSourceTags, addIncomeSourceTag, deleteIncomeSourceTag,
    addAccount, updateAccount, deleteAccount,
    importTransactions, updateTransaction,
    addManualTransaction, deleteTransaction, getOrCreateExternalAccount,
    addGoal, deleteGoal, updateGoal, archiveGoal, saveGoalPlan,
    updateSettings, addCategory, updateCategory, deleteCategory,
    convertToBase, totalCashByCurrency, totalCashBase,
    checkUpStatus, syncUpTransactions, categorizeTransactions,
    checkWiseStatus, connectWise, syncWiseTransactions,
    checkMonzoStatus, connectMonzo, syncMonzoTransactions,
    matchTransfers: async () => {
      if (!user) return;
      try {
        const session = await supabase.auth.getSession();
        if (!session.data.session) { toast.error('Not authenticated'); return; }
        const response = await fetch(`${SUPABASE_URL}/functions/v1/match-transfers`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${session.data.session.access_token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({}),
        });
        const data = await response.json();
        if (!response.ok) { toast.error(data.error || 'Matching failed'); return; }
        toast.success(data.message || `${data.paired} transfers paired`);
        fetchAll();
      } catch (err) {
        console.error('Match transfers error:', err);
        toast.error('Network error during transfer matching');
      }
    },
    rescanAndFixTimezones: async () => {
      if (!user) return;
      const livingTz = (settings as any)?.user_timezone || 'Europe/London';
      try {
        const { data: allTxs, error } = await supabase
          .from('finance_transactions')
          .select('*')
          .eq('user_id', user.id);

        if (error || !allTxs) {
          toast.error('Failed to fetch transactions for rescan');
          return;
        }

        let fixedCount = 0;
        for (const t of allTxs) {
          const rawTimestamp = (t as any).raw?.settledAt || (t as any).raw?.createdAt;
          let targetIso: string | null = null;

          if (rawTimestamp) {
            const d = new Date(rawTimestamp);
            if (!isNaN(d.getTime())) {
              targetIso = formatInTimezone(d, livingTz, 'ISO') + '+01:00';
            }
          } else if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}$/.test(String(t.posted_at))) {
            const recal = recalibrateBankTimestamp(t.posted_at, 'Australia/Melbourne', livingTz);
            targetIso = formatInTimezone(recal, livingTz, 'ISO') + '+01:00';
          }

          if (targetIso && targetIso !== t.posted_at) {
            await supabase.from('finance_transactions').update({ posted_at: targetIso }).eq('id', t.id);
            fixedCount++;
          }
        }

        toast.success(`Rescanned & corrected ${fixedCount} transaction dates to UK local time! 🚀`);
        await fetchAll();
      } catch (err) {
        console.error('Failed to rescan timezones:', err);
        toast.error('Error during timezone rescan');
      }
    },
    refetch: fetchAll,
    fetchAll,
  };
}

export function useFinanceData() {
  const context = useContext(FinanceContext);
  if (!context) {
    throw new Error('useFinanceData must be used within a FinanceProvider');
  }
  return context.finance;
}
