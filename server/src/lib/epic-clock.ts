/**
 * THE CLOCK ON AN EPIC: from its outcome being written to its being accepted.
 *
 * Two times are kept on the epic's row:
 *   outcome_at   when its outcome was first saved with text. Written once (stampOutcome, from
 *                createEpic / updateEpic); editing, or clearing and rewriting, never moves it. An epic
 *                whose outcome is older than this record gets its creation time, flagged as an estimate.
 *   accepted_at  when it was accepted: QA passed for the epic AND at least one tester signed off the
 *                LATEST delivery of every feature of it that reached testers. The later of the two.
 *
 * The acceptance is RECONCILED WITH THE RECORDS each time the roadmap is read (epicClock, from
 * chartOf): deliveries and sign-offs are written in many places, and the records are the truth.
 *   - A new delivery of a feature, a reopened feature, or a tester taking back the last sign-off on a
 *     feature's latest delivery REOPENS the epic: the acceptance is cleared until it is accepted again.
 *   - Clearing the epic's QA pass alone is not a reopen: a recorded acceptance stays.
 *   - The outcome time is never touched here.
 */
import db from '../db.js';
import type { EpicQa } from './project-spec.js';

export interface EpicClock {
  /** When its outcome was first written — null when it never was. */
  outcomeAt: string | null;
  /** The outcome is older than this record: the epic's creation time stands in. */
  outcomeEstimated: boolean;
  /** When it was accepted — null while it is not. */
  acceptedAt: string | null;
  /** Days from outcome to accepted, to one decimal — null when there is no count. */
  days: number | null;
  /** '' when counted; otherwise why not. */
  reason: string;
}

export const CLOCK_REASON = {
  noFeature: 'Not counted: no feature',
  noOutcome: 'No outcome written',
  qaNotPassed: 'QA not passed',
  waiting: 'Waiting for a tester sign-off',
} as const;

const DAY_MS = 86_400_000;

/** The outcome time to store when an epic is saved: set once, on the first save with text. */
export function stampOutcome(before: { outcome?: unknown; outcome_at?: unknown } | null, outcome: string, now: string): string {
  const had = String(before?.outcome_at || '');
  if (had) return had;
  // Text with no time is an epic older than this record: its estimate is filled in by fillOutcomeEstimates.
  if (String(before?.outcome || '').trim()) return '';
  return outcome.trim() ? now : '';
}

/** Past epics: an outcome with no recorded time gets the epic's creation time, flagged as an estimate. */
export function fillOutcomeEstimates(epicId?: string): void {
  db.prepare(`UPDATE epics SET outcome_at = created_at, outcome_estimated = 1 WHERE outcome_at = '' AND TRIM(outcome) != ''${epicId ? ' AND id = ?' : ''}`)
    .run(...(epicId ? [epicId] : []));
}

const SAME_MOMENT_MS = 60_000;

/**
 * The key of the feature's latest delivery to testers, '' when it has none — the rule of
 * tester/deliveries.ts roundDeliveryForGoal, read here from the rows: that module reaches back to
 * the roadmap (tester/epic-gate.ts), which is still loading when this one is.
 */
function latestDeliveryKey(projectId: string, goalId: string): string {
  const goal = db.prepare('SELECT done_at, epic_id FROM goals WHERE id = ?').get(goalId) as { done_at?: string; epic_id?: string } | undefined;
  const since = goal?.done_at ? Date.parse(goal.done_at) - SAME_MOMENT_MS : 0;
  const mine = '(feature_goal_id = ? OR epic_id = ?)';
  const args = [projectId, goalId, goal?.epic_id || '(none)'];
  const newest = (sql: string, kind: string) => {
    try {
      const r = db.prepare(sql).get(...args) as { id: string; created_at: string } | undefined;
      return r && Date.parse(r.created_at) >= since ? [{ key: `${kind}:${r.id}`, at: r.created_at }] : [];
    } catch { return []; } // the testers' tables are made when their module loads
  };
  return [
    ...newest(`SELECT id, created_at FROM tester_previews WHERE project_id = ? AND ${mine} AND status IN ('live', 'starting', 'stopped') ORDER BY created_at DESC LIMIT 1`, 'preview'),
    ...newest(`SELECT id, created_at FROM tester_releases WHERE project_id = ? AND ${mine} AND status = 'ready' AND files != '[]' ORDER BY created_at DESC LIMIT 1`, 'release'),
  ].sort((a, b) => b.at.localeCompare(a.at))[0]?.key ?? '';
}

/** When the feature's latest delivery got its first sign-off: null = not signed, undefined = it never reached testers. */
function signedAt(projectId: string, goalId: string): string | null | undefined {
  const key = latestDeliveryKey(projectId, goalId);
  if (!key) return undefined;
  try {
    const row = db.prepare('SELECT MIN(created_at) AS at FROM tester_signoffs WHERE goal_id = ? AND delivery_key = ?').get(goalId, key) as { at: string | null };
    return row.at || null;
  } catch { return null; }
}

/**
 * The clock of one epic, its acceptance brought in line with the records first.
 * `featureIds`: the features of the epic, as the roadmap counts them. `qa`: its QA as a whole.
 */
export function epicClock(epic: Record<string, unknown>, featureIds: string[], qa: EpicQa): EpicClock {
  const id = String(epic.id);
  const projectId = String(epic.project_id);
  let outcomeAt = String(epic.outcome_at || '');
  let estimated = !!epic.outcome_estimated;
  if (!outcomeAt && String(epic.outcome || '').trim()) {
    fillOutcomeEstimates(id);
    outcomeAt = String(epic.created_at || '');
    estimated = true;
  }

  const signs = featureIds.map((f) => signedAt(projectId, f)).filter((s) => s !== undefined);
  // Every feature that reached testers is signed off on its latest delivery, and none is open again.
  const signed = signs.length > 0 && signs.every((s) => !!s) && qa !== 'open' && qa !== 'none';
  const lastSign = signed ? (signs as string[]).sort().pop()! : '';
  let acceptedAt = String(epic.accepted_at || '');
  let next = acceptedAt;
  if (!signed) next = '';
  else if (qa === 'passed' && !(acceptedAt && acceptedAt >= lastSign)) {
    const qaAt = String(epic.qa_passed_at || '');
    next = qaAt > lastSign ? qaAt : lastSign;
  }
  if (next !== acceptedAt) {
    db.prepare('UPDATE epics SET accepted_at = ? WHERE id = ?').run(next, id);
    acceptedAt = next;
  }

  const counted = featureIds.length > 0 && !!outcomeAt && !!acceptedAt;
  const reason = featureIds.length === 0 ? CLOCK_REASON.noFeature
    : !outcomeAt ? CLOCK_REASON.noOutcome
    : acceptedAt ? ''
    : qa !== 'passed' ? CLOCK_REASON.qaNotPassed
    : CLOCK_REASON.waiting;
  return {
    outcomeAt: outcomeAt || null,
    outcomeEstimated: !!outcomeAt && estimated,
    acceptedAt: featureIds.length > 0 && acceptedAt ? acceptedAt : null,
    days: counted ? Math.round(((Date.parse(acceptedAt) - Date.parse(outcomeAt)) / DAY_MS) * 10) / 10 : null,
    reason,
  };
}
