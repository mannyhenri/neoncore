/**
 * THE TESTER LOOP, LAST LINK — "Fixed in your build: please check".
 *
 * A tester's item is not "Fixed" just because the work finished. SCOPE, every state of a fix:
 *   F1/F2  the fix's work is running → Being built; done, but the project gives testers nothing to
 *          try → Fixed (as before); done, and the project ships previews/builds, but none made after
 *          the fix yet → "Fixed — coming in the next build" (an OLDER preview of the feature doesn't count);
 *   F3     a preview or build made after the fix → "Fixed — please check", linking to exactly that
 *          delivery (the preview with their token, or their page's installs) and naming its version;
 *   F4     "Works now" → Fixed (final, screenshot clock starts) — for that tester only;
 *   F5     "Still broken" + what they saw → the feature is reopened and a fix stage starts at once
 *          (no approval: the fix loop), their words in the thread; a NEWER delivery asks again;
 *   F6     nobody answers for 7 days → Fixed;
 *   F7     the owner sees, per group, confirmed / still broken / waiting;
 *   F8     after the fix limit, still broken → "Still broken — with the team", the owner's call.
 * Plus the HTTP routes: only the tester's own item, only while it waits for a check.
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

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-checks-'));
process.env.NEONCORE_TESTER_DIR = path.join(TMP, 'shots');
process.env.NEONCORE_RELEASES_DIR = path.join(TMP, 'releases');

import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import { fleetAuth } from '../src/lib/auth.ts';
import testerRouter, { testerPublicRouter, resetRateLimits } from '../src/routes/tester.ts';
import { enableTesting, updateTesterProject, addTester, getTesterProject, createFeedback, setFeedback, getFeedback, messagesOf } from '../src/lib/tester/store.ts';
import { createGroup, setGroup, getGroup, itemStatus, groupStatus, markClosed, STATUS_WORDS } from '../src/lib/tester/groups.ts';
import { checkFix, CHECK_DAYS } from '../src/lib/tester/checks.ts';
import { createRelease, setRelease } from '../src/lib/tester/releases.ts';
import { createPilotRow, getPilot, stagesOf, setPhase } from '../src/lib/goal-pilot.ts';
import { stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';
import { MAX_QA_FIXES } from '../src/lib/qa/fix-loop.ts';

installStubIO();
const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
const P = 'ck-proj';
db.prepare(`INSERT INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, 'Shop', '/code/shop', ?, ?)`).run(P, iso(), iso());

/** A fix that a tester's report became: its feature, its (finished or running) pipeline, its group. */
let n = 0;
function fix(o: { done?: boolean; doneMsAgo?: number } = {}) {
  const goalId = `ck-g-${++n}`;
  db.prepare(`INSERT INTO goals (id, name, status, created_at, updated_at, project_id, origin, done_at) VALUES (?, ?, ?, ?, ?, ?, 'planned', ?)`)
    .run(goalId, `Fix ${n}`, o.done === false ? 'active' : 'achieved', iso(), iso(), P, o.done === false ? '' : iso(o.doneMsAgo ?? 0));
  const pilot = createPilotRow({ goalId, plannerAgentId: 'nobody', intake: { goal: 'x' } });
  const add = (position: number, kind: string, key: string) => db.prepare(`INSERT INTO goal_pilot_stages (id, pilot_id, position, kind, stage_key, template_id, template_name, title, why, focus, repo_path, agent_type, project_id, status, participants, skip_steps)
    VALUES (?, ?, ?, ?, ?, '', 'Feature: Build', ?, '', '', '/code/shop', 'claude', ?, 'completed', '[]', '[]')`).run(randomUUID(), pilot.id, position, kind, key, key, P);
  add(0, 'workflow', 's1'); add(1, 'review', 'review');
  setPhase(pilot.id, o.done === false ? 'running' : 'completed');
  const g = createGroup({ projectId: P, title: `Checkout total is wrong ${n}`, kind: 'bug', sourceFeature: '' });
  setGroup(g.id, { goalId, pilotId: pilot.id });
  return { goalId, pilotId: pilot.id, groupId: g.id };
}
function item(testerId: string, groupId: string, note = 'the total is off by one') {
  const f = createFeedback(P, testerId, { note });
  setFeedback(f.id, { groupId, state: 'grouped' });
  return f.id;
}
/** The fix finishing (again): the pipeline completes and the feature is done now. */
function finishAgain(goalId: string, pilotId: string) {
  for (const s of stagesOf(pilotId)) db.prepare(`UPDATE goal_pilot_stages SET status = 'completed' WHERE id = ?`).run(s.id);
  setPhase(pilotId, 'completed');
  db.prepare(`UPDATE goals SET status = 'achieved', done_at = ? WHERE id = ?`).run(iso(), goalId);
}
function preview(goalId: string, createdMsAgo = 0, status = 'live') {
  const id = randomUUID();
  db.prepare(`INSERT INTO tester_previews (id, project_id, slug, feature_name, feature_goal_id, repo_path, branch, commit_sha, source_machine, changes, worktree, data_dir, gateway_port, status, public_url, created_at, updated_at, expires_at)
    VALUES (?, ?, ?, 'Fix', ?, '/code/shop', 'fix/total', ?, 'hub', '', '', '', 4101, ?, 'https://pv-total.example.com', ?, ?, ?)`)
    .run(id, P, `fix-${id.slice(0, 4)}`, goalId, `abc1234${id.slice(0, 4)}`, status, iso(createdMsAgo), iso(createdMsAgo), iso(-86_400_000));
  return id;
}
const st = (id: string) => itemStatus(getFeedback(id)!);

let server: Server; let base = ''; let KEY = ''; let DANA = ''; let EVE = ''; let DANA_TOKEN = ''; let EVE_TOKEN = '';
before(async () => {
  const app = express();
  app.use(express.json());
  app.use(fleetAuth());
  app.use('/api/t', testerPublicRouter);
  app.use('/api/tester', testerRouter);
  base = await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`)); });
  process.env.NEONCORE_URL = base;
  enableTesting(P);
  KEY = getTesterProject(P)!.key;
  const d = addTester(P, 'Dana'); const e = addTester(P, 'Eve');
  DANA = d.id; EVE = e.id; DANA_TOKEN = d.token; EVE_TOKEN = e.token;
});
after(() => { server?.close(); stopGoalPilotRunner(); });

test('F1/F2 · running → being built; done with nothing for testers → Fixed; done with previews but none since → coming in the next build', () => {
  const running = fix({ done: false });
  assert.equal(st(item(DANA, running.groupId)), 'building');

  const plain = fix();
  const f = item(DANA, plain.groupId);
  assert.equal(st(f), 'fixed', 'a project that gives testers nothing to try: Fixed, as before');

  updateTesterProject(P, { recipe: { command: 'npm run dev' } });   // now it ships previews
  const shipping = fix();
  const g = item(DANA, shipping.groupId);
  assert.equal(st(g), 'shipping');
  assert.equal(STATUS_WORDS.shipping, 'Fixed — coming in the next build');
  preview(shipping.goalId, 3 * 3_600_000);                            // an OLDER preview of the feature
  db.prepare('UPDATE goals SET done_at = ? WHERE id = ?').run(iso(3_600_000), shipping.goalId);
  assert.equal(st(g), 'shipping', 'a preview made before the fix does not have it');
  assert.equal(groupStatus(getGroup(shipping.groupId)!), 'shipping');
});

test('F3 · a delivery made after the fix → please check, linking to exactly it, naming its version', async () => {
  const a = fix({ doneMsAgo: 60_000 });
  const fa = item(DANA, a.groupId);
  preview(a.goalId);
  assert.equal(st(fa), 'to_check');
  assert.equal(STATUS_WORDS.to_check, 'Fixed — please check');
  const items = (await (await fetch(`${base}/api/t/${KEY}/p/${DANA_TOKEN}/items`)).json()) as { items: { id: string; status: string; tryIt: string; checkVersion: string }[] };
  const mine = items.items.find((x) => x.id === fa)!;
  assert.equal(mine.status, 'to_check');
  assert.match(mine.tryIt, /^https:\/\/pv-total\.example\.com\/.*nc_tester=/, 'their own link into that preview');
  assert.match(mine.checkVersion, /^abc1234/);

  // A project that ships builds: the newest ready build of the fix's feature.
  updateTesterProject(P, { builds: { android: { enabled: true, command: 'make apk' } } });
  const b = fix({ doneMsAgo: 60_000 });
  const fb = item(DANA, b.groupId);
  assert.equal(st(fb), 'shipping');
  const r = createRelease(P, { featureName: 'Fix', featureGoalId: b.goalId, branch: 'fix/b', targets: ['android'] });
  assert.equal(st(fb), 'shipping', 'a build still being made is not something to check');
  setRelease(r.id, { status: 'ready', files: [{ platform: 'android', role: 'installer', name: 'android-app.apk', bytes: 1, sha256: '', signature: '' }] });
  assert.equal(st(fb), 'to_check');
  const again = (await (await fetch(`${base}/api/t/${KEY}/p/${DANA_TOKEN}/items`)).json()) as { items: { id: string; tryIt: string; checkVersion: string }[] };
  const it = again.items.find((x) => x.id === fb)!;
  assert.equal(it.checkVersion, r.version);
  assert.equal(it.tryIt, `${base}/api/t/${KEY}/p/${DANA_TOKEN}#install`);
});

test('F4 · "Works now" → Fixed for that tester only; F7 the owner sees who confirmed', async () => {
  const a = fix({ doneMsAgo: 60_000 });
  const d = item(DANA, a.groupId); const e = item(EVE, a.groupId);
  preview(a.goalId);
  const r = await fetch(`${base}/api/t/${KEY}/p/${DANA_TOKEN}/items/${d}/check`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ verdict: 'works' }) });
  assert.equal(r.status, 200, await r.clone().text());
  assert.equal(st(d), 'fixed');
  assert.ok(getFeedback(d)!.closedAt, 'the screenshot clock starts');
  assert.equal(st(e), 'to_check', 'Eve has not said yet');
  const view = (await (await fetch(`${base}/api/tester/projects/${P}`, { headers: { Authorization: `Bearer ${process.env.NEONCORE_FLEET_TOKEN ?? 'dev-token'}` } })).json()) as { groups: { id: string; checks: { confirmed: number; stillBroken: number; waiting: number } }[] };
  assert.deepEqual(view.groups.find((g) => g.id === a.groupId)!.checks, { confirmed: 1, stillBroken: 0, waiting: 1 });
});

test('F5 · "Still broken" reopens the feature and starts a fix at once; a newer delivery asks again', async () => {
  resetRateLimits();
  const a = fix({ doneMsAgo: 5 * 60_000 });
  const d = item(DANA, a.groupId); const e = item(EVE, a.groupId);
  preview(a.goalId, 3 * 60_000);   // made after the fix, minutes before it is fixed again
  const url = `${base}/api/t/${KEY}/p/${DANA_TOKEN}/items/${d}/check`;
  const post = (body: unknown, u = url) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post({ verdict: 'broken' })).status, 400, 'say what you saw');
  assert.equal((await post({ verdict: 'maybe' })).status, 400);
  const r = await post({ verdict: 'broken', note: 'Still shows 11.99 for two items' });
  assert.equal(r.status, 200, await r.clone().text());
  assert.equal((db.prepare('SELECT status FROM goals WHERE id = ?').get(a.goalId) as { status: string }).status, 'active', 'reopened');
  const fixStage = stagesOf(a.pilotId).find((s) => s.key.startsWith('qa-fix'));
  assert.ok(fixStage, 'a fix stage was added — no approval needed');
  assert.match(fixStage!.focus, /Still shows 11\.99 for two items/);
  assert.match(fixStage!.title, /tester/i);
  assert.equal(getPilot(a.pilotId)!.phase, 'running');
  assert.equal(st(d), 'building');
  assert.equal(st(e), 'building', 'everyone on it sees it being fixed again');
  assert.match(messagesOf(d).at(-1)!.text, /Still broken in abc1234.*Still shows 11\.99/s);

  finishAgain(a.goalId, a.pilotId);
  assert.equal(st(d), 'shipping', 'the old preview does not have the new fix');
  preview(a.goalId);
  assert.equal(st(d), 'to_check', 'a newer delivery: please check again');
});

test('F6 · nobody answers for 7 days → Fixed', () => {
  assert.equal(CHECK_DAYS, 7);
  const a = fix({ doneMsAgo: 8 * 86_400_000 });
  const d = item(DANA, a.groupId);
  preview(a.goalId, 7 * 86_400_000 + 60_000);
  assert.equal(st(d), 'fixed');
  markClosed(P);
  assert.ok(getFeedback(d)!.closedAt);
});

test('F8 · past the fix limit: still broken → with the team, the owner decides', () => {
  const a = fix({ doneMsAgo: 60_000 });
  for (let i = 0; i < MAX_QA_FIXES; i++) db.prepare(`INSERT INTO goal_pilot_stages (id, pilot_id, position, kind, stage_key, template_id, template_name, title, why, focus, repo_path, agent_type, project_id, status, participants, skip_steps)
    VALUES (?, ?, ?, 'workflow', ?, '', 'Feature: Build', 'x', '', '', '/code/shop', 'claude', ?, 'completed', '[]', '[]')`).run(randomUUID(), a.pilotId, 5 + i, `qa-fix-${i + 1}`, P);
  const d = item(DANA, a.groupId);
  preview(a.goalId);
  const out = checkFix(d, DANA, 'broken', 'still wrong');
  assert.equal(out.outcome, 'limit');
  assert.equal(st(d), 'with_team');
  assert.equal(STATUS_WORDS.with_team, 'Still broken — with the team');
  assert.match(getPilot(a.pilotId)!.attention, /still fails/i);
});

test('routes: only your own item, only while it waits for a check; the page has the buttons', async () => {
  resetRateLimits();
  const a = fix({ doneMsAgo: 60_000 });
  const d = item(DANA, a.groupId);
  const post = (token: string, id: string, body: unknown) => fetch(`${base}/api/t/${KEY}/p/${token}/items/${id}/check`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post(DANA_TOKEN, d, { verdict: 'works' })).status, 409, 'nothing to check yet');
  preview(a.goalId);
  assert.equal((await post(EVE_TOKEN, d, { verdict: 'works' })).status, 404, 'not Eve\'s');
  assert.equal((await post('nope', d, { verdict: 'works' })).status, 404);
  assert.equal((await post(DANA_TOKEN, d, { verdict: 'works' })).status, 200);
  assert.equal((await post(DANA_TOKEN, d, { verdict: 'broken', note: 'x' })).status, 409, 'already answered');
  const html = await (await fetch(`${base}/api/t/${KEY}/p/${DANA_TOKEN}`)).text();
  for (const s of ['Works now', 'Still broken', '/check']) assert.ok(html.includes(s), s);
});
