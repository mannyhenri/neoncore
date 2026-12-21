/**
 * THE TESTER'S SIGN-OFF — "close the gaps on prove it works and testers, especially the sign off
 * which can clear up the tester's screen of all the previous questions and feedback as we go
 * through them" (2026-12-21).
 *
 * Before this, answers were recorded and nothing added them up: no tester could say "I am done
 * with this one", nothing told the owner "the testers are done", and a tester's page kept every
 * round and every report it ever had.
 *
 * SCOPE — 13 things on the server (the page's 7 are in tester-signoff-page.test.ts):
 *   S1  a round that is not answered cannot be signed off
 *   S2  a round whose steps are still being written cannot be signed off
 *   S3  answered, nothing open → signed off; the tester's rounds say so
 *   S4  a "No" made a report: while it is open the round cannot be signed off, and the tester is told how many are open
 *   S5  once that report is settled, the sign-off is taken
 *   S6  a sign-off for another version of the round is refused
 *   S7  signing off twice is one sign-off
 *   S8  the tester can take it back
 *   S9  a newer delivery is a new round: not signed off; the earlier sign-off stays on record
 *   S10 a feature with nothing to test has nothing to sign off
 *   S11 the owner sees, per round: who signed off, who answered and has not, what is still open — and "testers are done"
 *   S12 the routes: only with the tester's own link; nothing after testing is turned off
 *   S13 every status a report can have says whether it is finished — the finished ones are what the page folds away
 */
import './helpers/isolated-db.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { Server } from 'node:http';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-signoff-'));
process.env.NEONCORE_TESTER_DIR = path.join(TMP, 'shots');

import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import { fleetAuth } from '../src/lib/auth.ts';
import testerRouter, { testerPublicRouter, resetRateLimits, projectView, publicItem } from '../src/routes/tester.ts';
import { enableTesting, updateTesterProject, addTester, getTesterProject, getFeedback, feedbackOfTester, revokeProjectKey } from '../src/lib/tester/store.ts';
import { closeGroup, FINAL_STATUSES, STATUS_WORDS, type TesterStatus } from '../src/lib/tester/groups.ts';
import { setTesterSender, applyClassification } from '../src/lib/tester/classify.ts';
import { getBrief, sweepBriefs, submitBrief, roundsForTester, answerRound } from '../src/lib/tester/briefs.ts';
import { signOff, undoSignOff, signoffOf, roundsWithSignoff, isFinished } from '../src/lib/tester/signoff.ts';
import { createPilotRow } from '../src/lib/goal-pilot.ts';
import { stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';
import { setProjectCartridges } from '../src/lib/resolve-agent.ts';

const io = installStubIO();
setTesterSender(() => ({ ok: true }));

const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
const P = 'so-proj';
const REPO = '/tmp/nc-signoff-repo';
db.prepare(`INSERT INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, 'Studio', ?, ?, ?)`).run(P, REPO, iso(), iso());
setProjectCartridges(P, [REPO]);
db.prepare(`INSERT INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, agent_type) VALUES ('so-cart', 'mac/studio', 'mac', ?, 'studio', 'idle', ?, 'claude')`).run(REPO, iso());
io.connect('so-cart');

let n = 0;
function feature(name: string) {
  const goalId = `so-g-${++n}`;
  db.prepare(`INSERT INTO goals (id, name, status, created_at, updated_at, project_id, origin, done_at) VALUES (?, ?, 'achieved', ?, ?, ?, 'planned', ?)`)
    .run(goalId, name, iso(), iso(), P, iso(120_000));
  const pilot = createPilotRow({ goalId, plannerAgentId: 'so-cart', intake: { goal: 'x' } });
  db.prepare(`UPDATE goal_pilots SET phase = 'completed', criteria = ? WHERE id = ?`).run(JSON.stringify([{ id: 'AC-1', text: 'The system shall work.', expect: 'x', verify: 'test' }]), pilot.id);
  return goalId;
}
function preview(goalId: string, msAgo = 0) {
  const id = randomUUID();
  db.prepare(`INSERT INTO tester_previews (id, project_id, slug, feature_name, feature_goal_id, repo_path, branch, commit_sha, source_machine, changes, worktree, data_dir, gateway_port, status, public_url, created_at, updated_at, expires_at)
    VALUES (?, ?, ?, 'x', ?, ?, 'b', ?, 'hub', '', '', '', 4101, 'live', 'https://pv.example.com', ?, ?, ?)`)
    .run(id, P, `s-${id.slice(0, 6)}`, goalId, REPO, `c0ffee${id.slice(0, 4)}`, iso(msAgo), iso(msAgo), iso(-86_400_000));
  db.prepare(`UPDATE tester_previews SET status = 'stopped' WHERE feature_goal_id = ? AND id != ?`).run(goalId, id);
  return id;
}
const PLAIN = {
  intro: 'Search now works the moment the Gallery opens.',
  steps: ['Open the Gallery.', 'Type 00002 in the search box.'],
  questions: [
    { text: 'Did only the picture named 00002 stay on the screen?', kind: 'yes_no', criterionId: 'AC-1' },
    { text: 'Was anything confusing or unexpected?', kind: 'text' },
  ],
};
function openRound(name: string, msAgo = 60_000) {
  const g = feature(name); preview(g, msAgo); sweepBriefs();
  submitBrief(getBrief(g)!.requestId, PLAIN);
  return g;
}

let server: Server; let base = ''; let KEY = '';
const T: Record<string, { id: string; token: string }> = {};
before(async () => {
  const app = express();
  app.use(express.json());
  app.use(fleetAuth());
  app.use('/api/t', testerPublicRouter);
  app.use('/api/tester', testerRouter);
  base = await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`)); });
  process.env.NEONCORE_URL = base;
  enableTesting(P);
  updateTesterProject(P, { recipe: { command: 'npm run dev' } });
  KEY = getTesterProject(P)!.key;
  for (const name of ['Ann', 'Ben', 'Cy']) { const t = addTester(P, name); T[name] = { id: t.id, token: t.token }; }
});
after(() => { server?.close(); stopGoalPilotRunner(); });

const roundOf = (g: string, who: string) => roundsWithSignoff(P, T[who].id).find((x) => x.goalId === g)!;
function answer(g: string, who: string, yn: 'yes' | 'no' = 'yes') {
  const r = roundOf(g, who);
  const q = r.questions.find((x) => x.kind === 'yes_no')!;
  return answerRound(P, T[who].id, g, { deliveryKey: r.deliveryKey, answers: { [q.id]: { value: yn, note: yn === 'no' ? 'Every picture stayed.' : '' } } });
}
const sign = (g: string, who: string, key?: string) => signOff(P, T[who].id, g, { deliveryKey: key ?? roundOf(g, who).deliveryKey });
const refused = (fn: () => unknown, status: number, words: RegExp) =>
  assert.throws(fn, (e: Error & { status?: number }) => { assert.equal(e.status, status, e.message); assert.match(e.message, words); return true; });

test('S1 · a round that is not answered cannot be signed off', () => {
  const g = openRound('Unanswered');
  assert.equal(roundOf(g, 'Ann').signedOff, false);
  refused(() => sign(g, 'Ann'), 409, /answer the questions first/);
  assert.equal(roundOf(g, 'Ann').signedOff, false);
});

test('S2 · a round whose steps are still being written cannot be signed off', () => {
  const g = feature('Being written'); preview(g, 60_000); sweepBriefs();
  const r = roundOf(g, 'Ann');
  assert.equal(r.writing, true);
  refused(() => sign(g, 'Ann'), 409, /still being written/);
});

test('S3 · answered, nothing open → signed off; the tester\'s rounds say so', () => {
  const g = openRound('Clean pass');
  answer(g, 'Ann');
  assert.deepEqual({ signedOff: roundOf(g, 'Ann').signedOff, openItems: roundOf(g, 'Ann').openItems }, { signedOff: false, openItems: 0 });
  assert.deepEqual(sign(g, 'Ann'), { ok: true, signedOff: true });
  assert.equal(roundOf(g, 'Ann').signedOff, true);
  assert.equal(roundOf(g, 'Ben').signedOff, false, 'one tester\'s sign-off is not another\'s');
});

test('S4 + S5 · a "No" made a report: open → refused with the count; settled → taken', () => {
  const g = openRound('With a no');
  assert.equal(answer(g, 'Ann', 'no').reported, 1);
  assert.equal(roundOf(g, 'Ann').openItems, 1);
  refused(() => sign(g, 'Ann'), 409, /1 report of yours about this feature is still open/);
  const f = feedbackOfTester(T.Ann.id).find((x) => x.feature === g)!;
  const { groupId } = applyClassification(f.id, { kind: 'question', title: 'Every picture stayed', summary: '', duplicateOf: '', sourceFeature: g, size: 'small', reason: '', cause: 'usage', causeReason: '' } as never);
  assert.equal(roundOf(g, 'Ann').openItems, 1, 'sorted is not settled');
  closeGroup(groupId, 'closed', 'Type the whole number, then wait a second.');
  assert.equal(roundOf(g, 'Ann').openItems, 0);
  assert.deepEqual(sign(g, 'Ann'), { ok: true, signedOff: true });
});

test('S6 · a sign-off for another version of the round is refused', () => {
  const g = openRound('Stale');
  answer(g, 'Ann');
  refused(() => sign(g, 'Ann', 'preview:not-this-one'), 409, /newer version/);
  assert.equal(roundOf(g, 'Ann').signedOff, false);
});

test('S7 + S8 · twice is one sign-off; the tester can take it back', () => {
  const g = openRound('Twice');
  answer(g, 'Ann');
  sign(g, 'Ann'); sign(g, 'Ann');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM tester_signoffs WHERE goal_id = ?').get(g) as { n: number }).n, 1);
  assert.deepEqual(undoSignOff(P, T.Ann.id, g, { deliveryKey: roundOf(g, 'Ann').deliveryKey }), { ok: true, signedOff: false });
  assert.equal(roundOf(g, 'Ann').signedOff, false);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM tester_signoffs WHERE goal_id = ?').get(g) as { n: number }).n, 0);
});

test('S9 · a newer delivery is a new round: not signed off; the earlier sign-off stays on record', () => {
  const g = openRound('Second round', 120_000);
  answer(g, 'Ann'); sign(g, 'Ann');
  const first = roundOf(g, 'Ann').deliveryKey;
  preview(g, 0);
  const r = roundOf(g, 'Ann');
  assert.notEqual(r.deliveryKey, first);
  assert.deepEqual({ answered: r.answered, signedOff: r.signedOff }, { answered: false, signedOff: false });
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM tester_signoffs WHERE goal_id = ? AND delivery_key = ?').get(g, first) as { n: number }).n, 1);
  assert.equal(signoffOf(P, g)!.signed.length, 0, 'the owner\'s count is the round being tested now');
});

test('S10 · a feature with nothing to test has nothing to sign off', () => {
  const g = feature('Never delivered');
  refused(() => signOff(P, T.Ann.id, g, { deliveryKey: 'preview:x' }), 404, /nothing to test/);
  assert.equal(signoffOf(P, g), null);
});

test('S11 · the owner sees who signed off, who has not, what is open — and "testers are done"', () => {
  const g = openRound('Owner view');
  const view = () => (projectView(P) as { rounds: { goalId: string; signoff: ReturnType<typeof signoffOf> }[] }).rounds.find((r) => r.goalId === g)!.signoff!;
  assert.deepEqual({ ...view(), deliveryKey: '', version: '' }, { deliveryKey: '', version: '', signed: [], waiting: [], testers: 3, openIssues: 0, done: false });
  answer(g, 'Ann'); answer(g, 'Ben', 'no');
  assert.deepEqual([view().signed, view().waiting, view().openIssues, view().done], [[], ['Ann', 'Ben'], 1, false]);
  sign(g, 'Ann');
  assert.deepEqual([view().signed, view().waiting, view().openIssues, view().done], [['Ann'], ['Ben'], 1, false], 'one signed off, one report open: not done');
  const f = feedbackOfTester(T.Ben.id).find((x) => x.feature === g)!;
  const { groupId } = applyClassification(f.id, { kind: 'question', title: 'Every picture stayed', summary: '', duplicateOf: '', sourceFeature: g, size: 'small', reason: '', cause: 'usage', causeReason: '' } as never);
  closeGroup(groupId, 'closed', 'Answered.');
  assert.deepEqual([view().waiting, view().openIssues, view().done], [['Ben'], 0, false], 'Ben answered and has not signed off: not done');
  sign(g, 'Ben');
  assert.deepEqual([view().signed, view().waiting, view().openIssues, view().done], [['Ann', 'Ben'], [], 0, true]);
  assert.equal(view().testers, 3, 'Cy never answered: he does not hold the feature back');
});

test('S12 · the routes: the tester\'s own link only; nothing after testing is turned off', async () => {
  resetRateLimits();
  const g = openRound('Routes');
  const url = (token: string, tail: string) => `${base}/api/t/${KEY}/p/${token}${tail}`;
  const post = (token: string, body: unknown) => fetch(url(token, `/rounds/${g}/signoff`), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const rounds = async () => ((await (await fetch(url(T.Cy.token, '/rounds'))).json()) as { rounds: { goalId: string; deliveryKey: string; signedOff: boolean; openItems: number }[] }).rounds.find((x) => x.goalId === g)!;
  const key = (await rounds()).deliveryKey;
  assert.deepEqual([(await rounds()).signedOff, (await rounds()).openItems], [false, 0]);
  assert.equal((await post('not-a-token', { deliveryKey: key })).status, 404);
  assert.equal((await post(T.Cy.token, { deliveryKey: key })).status, 409, 'not answered yet');
  answer(g, 'Cy');
  const ok = await post(T.Cy.token, { deliveryKey: key });
  assert.equal(ok.status, 200, await ok.clone().text());
  assert.equal((await rounds()).signedOff, true);
  assert.deepEqual(await (await post(T.Cy.token, { deliveryKey: key, undo: true })).json(), { ok: true, signedOff: false });
  assert.equal((await rounds()).signedOff, false);
  const page = await (await fetch(url(T.Cy.token, ''))).text();
  assert.match(page, /\/signoff'/, 'the page sends the sign-off');
  revokeProjectKey(P);
  assert.equal((await fetch(`${base}/api/t/${getTesterProject(P)!.key}/p/${T.Cy.token}/rounds/${g}/signoff`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ deliveryKey: key }) })).status, 410);
  enableTesting(P);
});

test('S13 · every status a report can have says whether it is finished', () => {
  const STATUSES = Object.keys(STATUS_WORDS) as TesterStatus[];
  assert.equal(STATUSES.length, 10);
  for (const s of STATUSES) assert.equal(isFinished(s), FINAL_STATUSES.has(s), s);
  assert.deepEqual(STATUSES.filter(isFinished).sort(), ['answered', 'fixed', 'wont_fix']);
  // And each of a tester's own reports carries it to the page.
  for (const who of ['Ann', 'Ben']) {
    for (const f of feedbackOfTester(T[who].id)) {
      const it = publicItem(getFeedback(f.id)!);
      assert.equal(it.finished, FINAL_STATUSES.has(it.status), `${who}: ${it.statusWords}`);
    }
  }
  assert.ok(feedbackOfTester(T.Ann.id).some((f) => publicItem(f).finished), 'a settled report exists in this file');
});
