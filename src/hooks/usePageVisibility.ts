import { useState, useEffect, useCallback } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';

export type PageGroup = 'other' | 'finance' | 'travel';

export type ToggleablePageId =
  | 'projects'
  | 'meals'
  | 'cover-letters'
  | 'finance-budget'
  | 'finance-monthly'
  | 'finance-yearly'
  | 'finance-income'
  | 'finance-pools'
  | 'finance-transactions'
  | 'finance-accounts'
  | 'travel-overview'
  | 'travel-trips';

export interface ToggleablePageDef {
  id: ToggleablePageId;
  label: string;
  description: string;
  group: PageGroup;
  path: string;
}

export const TOGGLEABLE_PAGES: ToggleablePageDef[] = [
  // Other / Extra pages
  {
    id: 'projects',
    label: 'Projects',
    description: 'Project boards, sections, and checklists',
    group: 'other',
    path: '/projects',
  },
  {
    id: 'meals',
    label: 'Meals',
    description: 'Meal planner and ingredient combos',
    group: 'other',
    path: '/meals',
  },
  {
    id: 'cover-letters',
    label: 'Job Applications',
    description: 'Job tracker and cover letter generator',
    group: 'other',
    path: '/cover-letters',
  },

  // Finance pages
  {
    id: 'finance-budget',
    label: 'Weekly Budget',
    description: 'Weekly spending allowance and pacing',
    group: 'finance',
    path: '/finance/budget',
  },
  {
    id: 'finance-monthly',
    label: 'Monthly Report',
    description: 'Monthly income, fixed bills, and breakdown',
    group: 'finance',
    path: '/finance/monthly',
  },
  {
    id: 'finance-yearly',
    label: '12-Month Outlook',
    description: 'Forward forecast and yearly cashflow',
    group: 'finance',
    path: '/finance/yearly',
  },
  {
    id: 'finance-income',
    label: 'Income',
    description: 'Paychecks, claims, and income streams',
    group: 'finance',
    path: '/finance/income',
  },
  {
    id: 'finance-pools',
    label: 'Money Pools',
    description: 'Savings pots, emergency fund, and goals',
    group: 'finance',
    path: '/finance/pools',
  },
  {
    id: 'finance-transactions',
    label: 'Transactions',
    description: 'All synced bank transactions and tagging',
    group: 'finance',
    path: '/finance/transactions',
  },
  {
    id: 'finance-accounts',
    label: 'Accounts & Settings',
    description: 'Bank sync, accounts, fixed bills, and rules',
    group: 'finance',
    path: '/finance/accounts',
  },

  // Travel pages
  {
    id: 'travel-overview',
    label: 'Travel Overview',
    description: 'Upcoming travel timeline and summary',
    group: 'travel',
    path: '/travel',
  },
  {
    id: 'travel-trips',
    label: 'Trips',
    description: 'Trip budgets, itineraries, and spending pools',
    group: 'travel',
    path: '/travel/trips',
  },
];

const STORAGE_KEY = 'gvb_hidden_pages_v1';
const SYNC_EVENT = 'gvb-page-visibility-changed';
const VALID_PAGE_IDS = new Set<string>(TOGGLEABLE_PAGES.map((p) => p.id));

function sanitizeHiddenPages(raw: unknown): ToggleablePageId[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(
    new Set(raw.filter((item): item is ToggleablePageId => typeof item === 'string' && VALID_PAGE_IDS.has(item)))
  );
}

function readLocalHiddenPages(): ToggleablePageId[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    return sanitizeHiddenPages(JSON.parse(raw));
  } catch {
    return [];
  }
}

function writeLocalHiddenPages(pages: ToggleablePageId[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(pages));
  } catch {
    // ignore storage errors
  }
}

export function usePageVisibility() {
  const { user } = useAuth();
  const [hiddenPages, setHiddenPages] = useState<ToggleablePageId[]>(() => {
    const meta = user?.user_metadata?.hidden_pages;
    if (Array.isArray(meta)) return sanitizeHiddenPages(meta);
    return readLocalHiddenPages();
  });

  // Sync from user metadata when auth user changes
  useEffect(() => {
    const meta = user?.user_metadata?.hidden_pages;
    if (Array.isArray(meta)) {
      const cleaned = sanitizeHiddenPages(meta);
      setHiddenPages(cleaned);
      writeLocalHiddenPages(cleaned);
    }
  }, [user]);

  // Pull fresh user metadata once per mount so changes made on another device show up immediately
  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    supabase.auth
      .getUser()
      .then(({ data }) => {
        if (cancelled) return;
        const meta = data.user?.user_metadata?.hidden_pages;
        if (Array.isArray(meta)) {
          const cleaned = sanitizeHiddenPages(meta);
          setHiddenPages(cleaned);
          writeLocalHiddenPages(cleaned);
        }
      })
      .catch(() => {
        // non-fatal
      });
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  // Keep multiple hook instances (Layout + Settings) in instant sync within the same tab
  useEffect(() => {
    const handleSync = (event: Event) => {
      const detail = (event as CustomEvent<ToggleablePageId[]>).detail;
      if (Array.isArray(detail)) {
        setHiddenPages(sanitizeHiddenPages(detail));
      } else {
        setHiddenPages(readLocalHiddenPages());
      }
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) {
        setHiddenPages(readLocalHiddenPages());
      }
    };
    window.addEventListener(SYNC_EVENT, handleSync);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(SYNC_EVENT, handleSync);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const persistHiddenPages = useCallback(
    async (nextHidden: ToggleablePageId[]) => {
      setHiddenPages(nextHidden);
      writeLocalHiddenPages(nextHidden);
      window.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail: nextHidden }));

      if (user) {
        const { error } = await supabase.auth.updateUser({
          data: { hidden_pages: nextHidden },
        });
        if (error) {
          console.error('[usePageVisibility] Failed to sync page visibility:', error);
          toast.error('Saved locally, but failed to sync to cloud.');
        }
      }
    },
    [user]
  );

  const isPageVisible = useCallback(
    (pageId: ToggleablePageId) => !hiddenPages.includes(pageId),
    [hiddenPages]
  );

  const setPageVisible = useCallback(
    async (pageId: ToggleablePageId, visible: boolean) => {
      const next = visible
        ? hiddenPages.filter((id) => id !== pageId)
        : Array.from(new Set([...hiddenPages, pageId]));
      await persistHiddenPages(next);
    },
    [hiddenPages, persistHiddenPages]
  );

  const setGroupVisible = useCallback(
    async (group: PageGroup, visible: boolean) => {
      const groupIds = TOGGLEABLE_PAGES.filter((p) => p.group === group).map((p) => p.id);
      const groupSet = new Set<ToggleablePageId>(groupIds);
      const next = visible
        ? hiddenPages.filter((id) => !groupSet.has(id))
        : Array.from(new Set([...hiddenPages, ...groupIds]));
      await persistHiddenPages(next);
    },
    [hiddenPages, persistHiddenPages]
  );

  return {
    hiddenPages,
    isPageVisible,
    setPageVisible,
    setGroupVisible,
  };
}
