/**
 * Shared by the acceptance tests of "The clock on an epic: outcome written to accepted" (epic-clock).
 *
 * THE CONTRACT these tests pin on the roadmap data (lib/roadmap.ts chartOf): every epic carries
 *
 *   clock: {
 *     outcomeAt: string | null     when its outcome was first written (ISO time); null = never
 *     outcomeEstimated: boolean    true = the outcome is older than this record: its creation time stands in
 *     acceptedAt: string | null    the later of "QA passed" and the tester sign-off that completed the set
 *     days: number | null          (acceptedAt - outcomeAt) / 86,400,000 ms, rounded to one decimal
 *     reason: string               '' when counted; otherwise why not, in the card's words
 *   }
 *
 * The clock is READ FROM THE RECORDS each time the chart is asked for: the epic's row, its features,
 * what the testers were given (tester_previews / tester_releases) and their sign-offs. These tests
 * write those records the way the rest of the suite does, so a clock kept only by hooks would miss them.
 *
 * TIME: no test waits. The clock of the process is set (`at`), then the real functions are called.
 */
import { mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import db from '../../src/db.ts';
import { installStubIO } from './stub-io.ts';
import { chartOf, planFeature } from '../../src/lib/roadmap.ts';
import { createPilotRow } from '../../src/lib/goal-pilot.ts';
import { setProjectCartridges } from '../../src/lib/resolve-agent.ts';
import { enableTesting, updateTesterProject, addTester } from '../../src/lib/tester/store.ts';
import { setTesterSender } from '../../src/lib/tester/classify.ts';
import { getBrief, sweepBriefs, submitBrief, answerRound, briefBeingWritten } from '../../src/lib/tester/briefs.ts';
import { signOff, undoSignOff, roundsWithSignoff } from '../../src/lib/tester/signoff.ts';
import { epicDelivered, markEpicDelivery } from '../../src/lib/tester/epic-gate.ts';

process.env.NEONCORE_TESTER_DIR = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nc-epic-clock-')), 'shots');

mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-01T00:00:00Z') });
/** It is now `iso`: whatever is written next is written at that time. */
export const at = (iso: string): void => { mock.timers.setTime(Date.parse(iso)); };

const io = installStubIO();
setTesterSender(() => ({ ok: true }));

export const WAITING = 'Waiting for a tester sign-off';
export const NO_FEATURE = 'Not counted: no feature';

export interface EpicClock { outcomeAt: string | null; outcomeEstimated: boolean; acceptedAt: string | null; days: number | null; reason: string }
const time = (v: unknown): string | null => (v ? new Date(String(v)).toISOString() : null);
/** A time as the clock gives it back. */
export const T = (iso: string): string => new Date(iso).toISOString();

/** The clock of one epic, as the roadmap data carries it. */
export function clockOf(projectId: string, epicId: string): EpicClock {
  const epic = chartOf(projectId)!.epics.find((e) => e.id === epicId) as unknown as { clock?: EpicClock } | undefined;
  assert.ok(epic, 'the epic is on the roadmap');
  assert.ok(epic.clock, 'the roadmap data carries a clock for the epic');
  const c = epic.clock;
  return { outcomeAt: time(c.outcomeAt), outcomeEstimated: c.outcomeEstimated, acceptedAt: time(c.acceptedAt), days: c.days, reason: c.reason };
}
export const qaOf = (projectId: string, epicId: string): string => chartOf(projectId)!.epics.find((e) => e.id === epicId)!.qa;

export interface World { projectId: string; repo: string; testerId: string }
let n = 0;
/** A project that sends its work to testers, with one tester. */
export function world(): World {
  const k = ++n;
  const projectId = `ec-p-${k}`;
  const repo = `/tmp/nc-epic-clock-repo-${k}`;
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`).run(projectId, `Clock ${k}`, repo, now, now);
  setProjectCartridges(projectId, [repo]);
  db.prepare(`INSERT INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, agent_type) VALUES (?, ?, 'mac', ?, 'clock', 'idle', ?, 'claude')`).run(`ec-cart-${k}`, `mac/clock-${k}`, repo, now);
  io.connect(`ec-cart-${k}`);
  enableTesting(projectId);
  updateTesterProject(projectId, { recipe: { command: 'npm run dev' } });
  return { projectId, repo, testerId: addTester(projectId, 'Ana').id };
}

/** A feature of the epic, done at `doneAt`. */
export function feature(w: World, epicId: string, name: string, doneAt: string): string {
  const goalId = `ec-g-${++n}`;
  db.prepare(`INSERT INTO goals (id, name, description, status, created_at, updated_at, project_id, position, origin, done_at) VALUES (?, ?, '', 'achieved', ?, ?, ?, ?, 'planned', ?)`)
    .run(goalId, name, doneAt, doneAt, w.projectId, n, doneAt);
  planFeature(goalId, { epicId });
  const pilot = createPilotRow({ goalId, plannerAgentId: w.projectId.replace('ec-p-', 'ec-cart-'), intake: { goal: 'x' } });
  db.prepare(`UPDATE goal_pilots SET phase = 'completed', criteria = ? WHERE id = ?`).run(JSON.stringify([{ id: 'AC-1', text: 'The system shall work.', expect: 'x', verify: 'test' }]), pilot.id);
  return goalId;
}

const BRIEF = {
  intro: 'Signing in now works with a link.',
  steps: ['Open the app.', 'Ask for a link and follow it.'],
  questions: [{ text: 'Were you signed in?', kind: 'yes_no', criterionId: 'AC-1' }],
};
/** The testers are given a version of the feature at `iso`: a new delivery, so a new round. */
export function deliver(w: World, goalId: string, iso: string): void {
  at(iso);
  const epicId = (db.prepare('SELECT epic_id FROM goals WHERE id = ?').get(goalId) as { epic_id: string }).epic_id;
  if (epicId && !epicDelivered(epicId)) markEpicDelivery(epicId, w.projectId, 'delivered');
  const id = randomUUID();
  db.prepare(`INSERT INTO tester_previews (id, project_id, slug, feature_name, feature_goal_id, repo_path, branch, commit_sha, source_machine, changes, worktree, data_dir, gateway_port, status, public_url, created_at, updated_at, expires_at)
    VALUES (?, ?, ?, 'x', ?, ?, 'b', ?, 'hub', '', '', '', 4101, 'live', 'https://pv.example.com', ?, ?, ?)`)
    .run(id, w.projectId, `s-${id.slice(0, 6)}`, goalId, w.repo, id.slice(0, 8) + id.slice(9, 13), T(iso), T(iso), '2099-01-01T00:00:00.000Z');
  db.prepare(`UPDATE tester_previews SET status = 'stopped' WHERE feature_goal_id = ? AND id != ?`).run(goalId, id);
  sweepBriefs();
  const b = getBrief(goalId);
  assert.ok(b, 'the feature has steps for the testers');
  if (briefBeingWritten(b)) submitBrief(b.requestId, BRIEF);
}

const round = (w: World, goalId: string) => {
  const r = roundsWithSignoff(w.projectId, w.testerId).find((x) => x.goalId === goalId);
  assert.ok(r, 'the tester has a round for the feature');
  return r;
};
/** The tester answers the round being tested now and signs it off, at `iso`. */
export function sign(w: World, goalId: string, iso: string): void {
  at(iso);
  const r = round(w, goalId);
  if (!r.answered) {
    const q = r.questions.find((x) => x.kind === 'yes_no')!;
    answerRound(w.projectId, w.testerId, goalId, { deliveryKey: r.deliveryKey, answers: { [q.id]: { value: 'yes', note: '' } } });
  }
  assert.deepEqual(signOff(w.projectId, w.testerId, goalId, { deliveryKey: r.deliveryKey }), { ok: true, signedOff: true });
}
/** The tester presses Reopen on their sign-off of the round being tested now, at `iso`. */
export function reopen(w: World, goalId: string, iso: string): void {
  at(iso);
  assert.deepEqual(undoSignOff(w.projectId, w.testerId, goalId, { deliveryKey: round(w, goalId).deliveryKey }), { ok: true, signedOff: false });
}
/** The epic passed QA at `iso`. */
export const passQa = (epicId: string, iso: string): void => { db.prepare('UPDATE epics SET qa_passed_at = ? WHERE id = ?').run(T(iso), epicId); };
export const signoffRows = (projectId: string): number => (db.prepare('SELECT COUNT(*) AS n FROM tester_signoffs WHERE project_id = ?').get(projectId) as { n: number }).n;
