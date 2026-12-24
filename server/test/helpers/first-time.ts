/**
 * Shared by the acceptance tests of "First time or sent back: every feature's QA and tester result"
 * (first-time-or-sent-back).
 *
 * THE CONTRACT these tests pin on the roadmap data (lib/roadmap.ts chartOf), beside the epic's clock:
 *
 *   every feature of the chart carries
 *     firstTime: 'first-time' | 'sent-back' | 'no-tester-yet' | 'no-qa-run'
 *   every epic carries
 *     firstTimeShare: {
 *       firstTime: number        how many of its features are 'first-time'
 *       total: number            ALL its features: sent back and no tester yet stay in the base
 *       percent: number | null   firstTime / total as a whole percent; null when it has no feature
 *     }
 *
 * Both are READ FROM THE RECORDS each time the chart is asked for:
 *   · the feature's OWN QA runs: qa_runs of its test (qa_feature_links.test_id), the first finished
 *     one decides. Epic QA (epic_qa_runs, epics.qa_passed_at) is not read.
 *   · its first delivery a tester answered: sign-offs, a "no" to a yes/no question of its test brief,
 *     a feedback item on it classified as a bug, a tester pressing Reopen on their sign-off.
 *     Failed items of a test build's sheet (tester_failures) do not count.
 * Sent back is for good.
 *
 * The world, the deliveries, the sign-offs and the clock of the process come from the epic clock's
 * helper (./epic-clock.ts): no test waits.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import db from '../../src/db.ts';
import { chartOf } from '../../src/lib/roadmap.ts';
import { createTarget, createTest } from '../../src/lib/qa/store.ts';
import '../../src/lib/qa/feature-link.ts';
import { addTester, createFeedback } from '../../src/lib/tester/store.ts';
import { applyClassification } from '../../src/lib/tester/classify.ts';
import { answerRound } from '../../src/lib/tester/briefs.ts';
import { roundsWithSignoff } from '../../src/lib/tester/signoff.ts';
import { recordTesterFailure } from '../../src/lib/tester-failures.ts';
import { at, T, type World } from './epic-clock.ts';

export { at, T, world, feature, deliver, sign, reopen, passQa, type World } from './epic-clock.ts';

export const FIRST_TIME = 'first-time';
export const SENT_BACK = 'sent-back';
export const NO_TESTER_YET = 'no-tester-yet';

export interface FirstTimeShare { firstTime: number; total: number; percent: number | null }

const epicOf = (projectId: string, epicId: string) => {
  const epic = chartOf(projectId)!.epics.find((e) => e.id === epicId);
  assert.ok(epic, 'the epic is on the roadmap');
  return epic;
};
/** The answer of one feature, as the roadmap data carries it on the feature. */
export function firstTimeOf(projectId: string, epicId: string, goalId: string): string {
  const f = epicOf(projectId, epicId).features.find((x) => x.id === goalId) as unknown as { firstTime?: string } | undefined;
  assert.ok(f, 'the feature is in its epic on the roadmap');
  assert.ok(f.firstTime, 'the roadmap data carries firstTime for the feature');
  return f.firstTime;
}
/** The share of one epic, as the roadmap data carries it on the epic. */
export function shareOf(projectId: string, epicId: string): FirstTimeShare {
  const s = (epicOf(projectId, epicId) as unknown as { firstTimeShare?: FirstTimeShare }).firstTimeShare;
  assert.ok(s, 'the roadmap data carries firstTimeShare for the epic');
  return { firstTime: s.firstTime, total: s.total, percent: s.percent };
}

// ── the feature's own QA ─────────────────────────────────────────────────────────────────
const targets = new Map<string, string>();
let port = 5900;
/** The project's QA target: where its features are QA'd before testers get them. */
function targetOf(w: World): string {
  if (!targets.has(w.projectId)) {
    targets.set(w.projectId, createTarget({ name: `QA ${w.projectId}`, baseUrl: `http://127.0.0.1:${++port}`, agentId: w.projectId.replace('ec-p-', 'ec-cart-'), projectId: w.projectId }).id);
  }
  return targets.get(w.projectId)!;
}
/** The feature's own QA test, linked to it as lib/qa/feature-link.ts links it. */
function testOf(w: World, goalId: string): { targetId: string; testId: string } {
  const targetId = targetOf(w);
  const link = db.prepare('SELECT test_id FROM qa_feature_links WHERE goal_id = ?').get(goalId) as { test_id: string } | undefined;
  if (link) return { targetId, testId: link.test_id };
  const t = createTest({ targetId, name: `Feature: ${goalId}`, sentences: ['Verify AC-1: The system shall work. Expected: x'] }, { source: 'feature' });
  db.prepare(`INSERT INTO qa_feature_links (goal_id, target_id, test_id, criteria_hash, updated_at) VALUES (?, ?, ?, 'h', ?)`).run(goalId, targetId, t.id, new Date().toISOString());
  return { targetId, testId: t.id };
}
/** A QA run of the feature's own test that started and finished at `iso` with `status`. */
export function qaRun(w: World, goalId: string, status: 'passed' | 'failed', iso: string): void {
  at(iso);
  const { targetId, testId } = testOf(w, goalId);
  const id = randomUUID();
  db.prepare(`INSERT INTO qa_runs (id, target_id, kind, test_ids, goal, status, agent_id, created_at, finished_at) VALUES (?, ?, 'run', ?, '', ?, '', ?, ?)`)
    .run(id, targetId, JSON.stringify([testId]), status, T(iso), T(iso));
  db.prepare(`INSERT INTO qa_results (id, run_id, test_id, position, status) VALUES (?, ?, ?, 0, ?)`).run(randomUUID(), id, testId, status);
  db.prepare('UPDATE qa_feature_links SET last_run_id = ?, updated_at = ? WHERE goal_id = ?').run(id, T(iso), goalId);
}

// ── other testers, and what they report ──────────────────────────────────────────────────
/** One more tester of the project. */
export const secondTester = (w: World, name = 'Ben'): string => addTester(w.projectId, name).id;

const roundOf = (w: World, testerId: string, goalId: string) => {
  const r = roundsWithSignoff(w.projectId, testerId).find((x) => x.goalId === goalId);
  assert.ok(r, 'the tester has a round for the feature');
  return r;
};
/** `testerId` answers "no" to the yes/no question of the feature's test brief, on the round being tested now, at `iso`. */
export function answerNo(w: World, testerId: string, goalId: string, iso: string): void {
  at(iso);
  const r = roundOf(w, testerId, goalId);
  const q = r.questions.find((x) => x.kind === 'yes_no')!;
  assert.deepEqual(answerRound(w.projectId, testerId, goalId, { deliveryKey: r.deliveryKey, answers: { [q.id]: { value: 'no', note: 'The link opened an empty page.' } } }), { ok: true, reported: 1 });
}
/** `testerId` sends a feedback item about the feature at `iso`, and it is classified as a bug. */
export function reportBug(w: World, testerId: string, goalId: string, iso: string): void {
  at(iso);
  const f = createFeedback(w.projectId, testerId, { note: 'The page stays empty after signing in.', feature: goalId });
  applyClassification(f.id, { kind: 'bug', title: 'Empty page after sign in', summary: 'The page stays empty.', duplicateOf: '', sourceFeature: goalId, size: 'small', reason: 'It does not do what the feature says.', cause: 'defect', causeReason: 'The app is wrong.' });
}
/** An item of a test build's sheet came back failed for the feature at `iso` (tester_failures). */
export function sheetFailure(w: World, goalId: string, iso: string): void {
  at(iso);
  const pilot = db.prepare('SELECT id FROM goal_pilots WHERE goal_id = ?').get(goalId) as { id: string };
  recordTesterFailure({ buildId: `build-${goalId}`, projectId: w.projectId, goalId, pilotId: pilot.id, itemId: 'AC-1', criterionId: 'AC-1', text: 'The system shall work.', note: 'It did not on my phone.', tester: 'Ana' });
}
