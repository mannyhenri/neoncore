/**
 * BRANCH AGE — how long a feature's own branch has been open.
 *
 * Lateness used to be judged only against a target date somebody set, so a feature with none
 * could sit on its branch for weeks unremarked. A branch is OPEN from the moment its worktrees are
 * cut (workspace.createdAt) until it is merged, cleaned up, or every worktree is gone. Open for
 * BRANCH_OLD_DAYS or more, it is flagged wherever the feature is shown: the Needs-you list
 * (lib/needs-you.ts `branch-old`), the feature's panel (pilotView), the map (active-features).
 *
 * A workspace cut before the time was recorded has no createdAt: the feature's own start stands in.
 */
import type { GoalPilot } from './goal-pilot.js';

/** A branch open this many days or more is old. The one place the limit is set. */
export const BRANCH_OLD_DAYS = 3;

const DAY_MS = 86_400_000;

export interface BranchAge {
  branch: string;
  /** When the branch was opened (ISO). */
  openedAt: string;
  /** Whole days it has been open. */
  days: number;
  /** Open for BRANCH_OLD_DAYS or more. */
  old: boolean;
  /** The limit it was judged against, so a screen never repeats the number. */
  limitDays: number;
}

/** The age of the feature's branch, or null when it has no open branch of its own. */
export function branchAge(pilot: Pick<GoalPilot, 'workspace' | 'startedAt' | 'createdAt'>, now: number = Date.now()): BranchAge | null {
  const ws = pilot.workspace;
  if (!ws || ws.mergedAt || ws.cleanedAt || !ws.repos.some((r) => !r.removed)) return null;
  const openedAt = ws.createdAt || pilot.startedAt || pilot.createdAt;
  const at = Date.parse(openedAt ?? '');
  if (!Number.isFinite(at)) return null;
  const days = Math.max(0, Math.floor((now - at) / DAY_MS));
  return { branch: ws.branch, openedAt, days, old: days >= BRANCH_OLD_DAYS, limitDays: BRANCH_OLD_DAYS };
}
