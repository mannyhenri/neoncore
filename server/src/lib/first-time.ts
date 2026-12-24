/**
 * FIRST TIME OR SENT BACK: every feature's QA and tester result, and the share per epic.
 *
 * One answer per feature, READ FROM THE RECORDS each time the roadmap is asked for (chartOf):
 *   sent-back      its first own QA run failed, or a tester reported a failure on the first delivery
 *                  a tester answered. For good: a later fix, run or sign-off never changes it.
 *   no-qa-run      it has no finished QA run of its own.
 *   no-tester-yet  no tester has signed it off or reported a failure.
 *   first-time     its first own QA run passed, and the first delivery a tester answered has a
 *                  sign-off and no failure from any tester.
 * In that order when several apply.
 *
 * QA: the feature's OWN runs only (qa_runs of its test, qa_feature_links.test_id). The first one that
 * finished with a verdict decides; a pass after the runner repaired the test is a pass. Epic QA
 * (epic_qa_runs, epics.qa_passed_at) is not read.
 *
 * A TESTER FAILURE, on that first delivery:
 *   - a "no" to a yes/no question of its test brief (the report answerRound files, source_question);
 *   - a feedback item on the feature classified as a bug, sent before the next delivery;
 *   - a tester pressing Reopen on their sign-off (tester_reopens, written by undoSignOff).
 * Failed items of a test build's sheet (tester_failures) do not count.
 *
 * Read from the rows, like the epic clock: tester/deliveries.ts reaches back to the roadmap, which
 * is still loading when this module is.
 */
import db from '../db.js';

export type FirstTime = 'first-time' | 'sent-back' | 'no-tester-yet' | 'no-qa-run';

export interface FirstTimeShare {
  /** How many of the epic's features are first-time. */
  firstTime: number;
  /** ALL its features: sent back, no tester yet and no QA run stay in the base. */
  total: number;
  /** firstTime / total as a whole percent; null when it has no feature. */
  percent: number | null;
}

/** Rows of a table that is made when its own module loads: none until then. */
function rows<T>(sql: string, ...args: unknown[]): T[] {
  try { return db.prepare(sql).all(...args) as T[]; } catch { return []; }
}

/** The verdict of the feature's first finished own QA run; null when it has none. */
function firstQa(goalId: string): 'passed' | 'failed' | null {
  const link = rows<{ test_id: string }>('SELECT test_id FROM qa_feature_links WHERE goal_id = ?', goalId)[0];
  if (!link) return null;
  const first = rows<{ status: string }>(
    `SELECT r.status FROM qa_results r JOIN qa_runs q ON q.id = r.run_id
     WHERE r.test_id = ? AND r.status IN ('passed', 'passed_with_repair', 'failed')
     ORDER BY q.created_at, q.rowid LIMIT 1`, link.test_id)[0];
  return first ? (first.status === 'failed' ? 'failed' : 'passed') : null;
}

const TABLE: Record<string, string> = { preview: 'tester_previews', release: 'tester_releases' };
/** When the delivery behind a round's key was made; null when it is not on record. */
function madeAt(key: string): number | null {
  const cut = key.indexOf(':');
  const table = TABLE[key.slice(0, cut)];
  if (!table) return null;
  const r = rows<{ created_at: string }>(`SELECT created_at FROM ${table} WHERE id = ?`, key.slice(cut + 1))[0];
  return r ? Date.parse(r.created_at) : null;
}

/** What the testers said on the first delivery of the feature one of them answered. */
function testers(projectId: string, goalId: string): { signed: boolean; failed: boolean } {
  const keysOf = (table: string) => new Set(rows<{ k: string }>(`SELECT DISTINCT delivery_key AS k FROM ${table} WHERE goal_id = ?`, goalId).map((r) => r.k));
  const signed = keysOf('tester_signoffs');
  const reopened = keysOf('tester_reopens');
  const answered = keysOf('tester_answers');
  // A "no" is filed as a report about the feature that names its round and question.
  const saidNo = new Set(rows<{ sq: string }>(`SELECT source_question AS sq FROM tester_feedback WHERE project_id = ? AND feature = ? AND source_question != ''`, projectId, goalId)
    .map((r) => r.sq.slice(0, r.sq.lastIndexOf(':'))));
  const bugs = rows<{ created_at: string; classification: string }>(
    `SELECT f.created_at, f.classification FROM tester_feedback f LEFT JOIN tester_groups g ON g.id = f.group_id
     WHERE f.project_id = ? AND (f.feature = ? OR g.source_feature = ?) AND f.classification != ''`, projectId, goalId, goalId)
    .filter((r) => { try { return (JSON.parse(r.classification) as { kind?: string }).kind === 'bug'; } catch { return false; } })
    .map((r) => Date.parse(r.created_at));

  // Every delivery of the feature, in the order they were made: its own, and its epic's one version.
  const epicId = rows<{ epic_id: string }>('SELECT epic_id FROM goals WHERE id = ?', goalId)[0]?.epic_id || '(none)';
  const mine = 'project_id = ? AND (feature_goal_id = ? OR epic_id = ?)';
  const made = new Map<string, number>();
  for (const r of rows<{ id: string; created_at: string }>(`SELECT id, created_at FROM tester_previews WHERE ${mine} AND status IN ('live', 'starting', 'stopped')`, projectId, goalId, epicId)) made.set(`preview:${r.id}`, Date.parse(r.created_at));
  for (const r of rows<{ id: string; created_at: string }>(`SELECT id, created_at FROM tester_releases WHERE ${mine} AND status = 'ready' AND files != '[]'`, projectId, goalId, epicId)) made.set(`release:${r.id}`, Date.parse(r.created_at));
  for (const key of [...signed, ...reopened, ...answered, ...saidNo]) {
    if (made.has(key)) continue;
    const at = madeAt(key);
    if (at != null) made.set(key, at);
  }
  const deliveries = [...made].map(([key, at]) => ({ key, at })).sort((a, b) => a.at - b.at);
  // A bug report belongs to the delivery the testers had when it was sent.
  const bugged = new Set<string>();
  for (const at of bugs) {
    const d = deliveries.filter((x) => x.at <= at).pop();
    if (d) bugged.add(d.key);
  }

  const first = deliveries.find((d) => signed.has(d.key) || reopened.has(d.key) || answered.has(d.key) || saidNo.has(d.key) || bugged.has(d.key));
  if (!first) return { signed: false, failed: false };
  return {
    signed: signed.has(first.key),
    failed: saidNo.has(first.key) || reopened.has(first.key) || bugged.has(first.key),
  };
}

/** The answer of one feature. */
export function firstTimeOf(projectId: string, goalId: string): FirstTime {
  const qa = firstQa(goalId);
  const t = testers(projectId, goalId);
  if (qa === 'failed' || t.failed) return 'sent-back';
  if (!qa) return 'no-qa-run';
  return t.signed ? 'first-time' : 'no-tester-yet';
}

/** The share of an epic: its first-time features over all of them. */
export function firstTimeShare(answers: FirstTime[]): FirstTimeShare {
  const firstTime = answers.filter((a) => a === 'first-time').length;
  return { firstTime, total: answers.length, percent: answers.length ? Math.round((firstTime / answers.length) * 100) : null };
}
