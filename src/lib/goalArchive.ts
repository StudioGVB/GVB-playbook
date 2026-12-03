import type { FinanceGoal } from '@/hooks/useFinanceData';

/**
 * Helpers for archiving completed money pools without losing linked expenses,
 * trip history, or transaction pot tags.
 *
 * Archive state is persisted inside `finance_goals.description` JSON metadata
 * (matching the existing zero-migration pattern used by `overspendCover.ts`),
 * while also honoring a native `is_archived` column if present.
 */

export interface GoalMetaJson {
  user_description?: string;
  archived?: boolean;
  is_archived?: boolean;
  archived_at?: string | null;
  [key: string]: any;
}

export function parseGoalMeta(description?: string | null): GoalMetaJson | null {
  if (!description) return null;
  const trimmed = description.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function isGoalArchived(goal?: Partial<FinanceGoal> | null): boolean {
  if (!goal) return false;
  if ((goal as any).is_archived === true) return true;
  const meta = parseGoalMeta(goal.description);
  if (!meta) return false;
  return meta.archived === true || meta.is_archived === true;
}

export function getGoalArchivedAt(goal?: Partial<FinanceGoal> | null): string | null {
  if (!goal) return null;
  if ((goal as any).archived_at) return String((goal as any).archived_at);
  const meta = parseGoalMeta(goal.description);
  if (!meta?.archived_at) return null;
  return String(meta.archived_at);
}

export function getVisibleGoalDescription(
  goal?: Partial<FinanceGoal> | null,
  fallback = '',
): string {
  const raw = (goal?.description || '').trim();
  if (!raw) return fallback;
  const meta = parseGoalMeta(raw);
  if (meta) {
    return (meta.user_description || '').trim() || fallback;
  }
  return raw;
}

/**
 * Builds the next `description` string when toggling a pool's archive state,
 * preserving any plain-text user description and any other JSON metadata keys.
 */
export function buildGoalDescriptionWithArchive(
  currentDescription: string | null | undefined,
  archived: boolean,
  archivedAt?: string | null,
): string | null {
  const raw = (currentDescription || '').trim();
  const existingMeta = parseGoalMeta(raw);

  if (archived) {
    const nextMeta: GoalMetaJson = existingMeta
      ? {
          ...existingMeta,
          archived: true,
          archived_at: archivedAt || new Date().toISOString(),
        }
      : {
          ...(raw ? { user_description: raw } : {}),
          archived: true,
          archived_at: archivedAt || new Date().toISOString(),
        };
    return JSON.stringify(nextMeta);
  }

  // Restoring / unarchiving
  if (!existingMeta) {
    return raw || null;
  }

  const nextMeta: GoalMetaJson = { ...existingMeta };
  delete nextMeta.archived;
  delete nextMeta.is_archived;
  delete nextMeta.archived_at;

  const remainingKeys = Object.keys(nextMeta);
  if (remainingKeys.length === 0) {
    return null;
  }
  if (remainingKeys.length === 1 && remainingKeys[0] === 'user_description') {
    return (nextMeta.user_description || '').trim() || null;
  }
  return JSON.stringify(nextMeta);
}

/**
 * Safely updates a goal's user-facing description while preserving any JSON
 * metadata (archive flags, overspend cover metadata, etc.).
 */
export function mergeUserDescription(
  currentDescription: string | null | undefined,
  nextUserDescription: string,
  defaultWhenEmpty = '',
): string | null {
  const cleaned = nextUserDescription.trim();
  const existingMeta = parseGoalMeta(currentDescription);
  if (existingMeta) {
    return JSON.stringify({
      ...existingMeta,
      user_description: cleaned || defaultWhenEmpty,
    });
  }
  return cleaned || null;
}
