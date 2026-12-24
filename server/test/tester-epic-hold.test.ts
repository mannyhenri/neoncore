/**
 * TESTERS GET AN EPIC, NOT A FEATURE AT A TIME (2.2.3) — "we won't be building the next version for
 * testers on the tunnel until an epic has been finished and not do any testers tests until the epic
 * is done."
 *
 * SCOPE — the states a delivered feature can be in (lib/tester/epic-gate.ts, epic-delivery.ts):
 *   1  in no epic                                 ─► its own preview, as before
 *   2  in an epic with a feature still open       ─► nothing built, no brief, no round; "send" says why
 *   3  the feature that finishes its epic         ─► ONE preview + ONE build of the epic; every feature
 *                                                    of it becomes a round on that one version
 *   4  in an epic testers already have, done again ─► its own preview (a fix), the others keep the epic's
 *   5  epic finished, a feature still held by QA  ─► nothing built; the owner is told which feature
 *   6  epic finished, a feature's branch not merged ─► nothing built; the owner is told which feature
 *   7  a preview from before 2.2.3 of a feature whose epic is still open ─► no round for testers, and its
 *                                                    server is taken down (2.2.4); starting it again says why
 * 7 states; each is checked for what is built AND what a tester is asked.
 */
import './helpers/isolated-db.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-epichold-'));
process.env.NEONCORE_TESTER_DIR = path.join(TMP, 'shots');
process.env.NEONCORE_PREVIEW_DIR = path.join(TMP, 'previews');
process.env.NEONCORE_RELEASES_DIR = path.join(TMP, 'releases');
process.env.NEONCORE_PREVIEW_PORT_START = String(5700 + Math.floor(Math.random() * 400));

import db from '../src/db.ts';
import express from 'express';
import { createPilotRow, setPhase } from '../src/lib/goal-pilot.ts';
import { createEpic, planFeature } from '../src/lib/roadmap.ts';
import { enableTesting, updateTesterProject, addTester } from '../src/lib/tester/store.ts';
import { getPreview, listPreviews, previewSettled, stopAllPreviewProcesses, startPreview, sweepPreviews, restartPreview } from '../src/lib/tester/previews.ts';
import { listReleases, getRelease } from '../src/lib/tester/releases.ts';
import { setBuildShellForTests, buildSettled } from '../src/lib/tester/builds.ts';
import { setInstallerForTests } from '../src/lib/qa/checkout.ts';
import { openGate, setGateState } from '../src/lib/qa/delivery-gate-store.ts';
import { sweepBriefs, roundsForTester, getBrief } from '../src/lib/tester/briefs.ts';
import { heldForEpic, epicHolds } from '../src/lib/tester/epic-gate.ts';
import { deliverFeatureToTesters, sweepEpicDeliveries } from '../src/lib/tester/epic-delivery.ts';
import testerRouter, { testerPublicRouter } from '../src/routes/tester.ts';
import { getTesterProject, listTesters } from '../src/lib/tester/store.ts';

const now = () => new Date().toISOString();
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const APP = `const http = require('http');
http.createServer((req, res) => { res.writeHead(200, {'Content-Type': 'text/html'}); res.end('<html><head></head><body>APP</body></html>'); }).listen(process.env.PORT, '127.0.0.1');
`;

let n = 0;
function project(builds = false): { projectId: string; repo: string; tester: string } {
  const k = ++n;
  const repo = path.join(TMP, `app-${k}`);
  fs.mkdirSync(repo);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  for (const [key, v] of [['user.email', 't@t'], ['user.name', 't']]) git(repo, 'config', key, v);
  fs.writeFileSync(path.join(repo, 'server.js'), APP);
  git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'init');
  const projectId = `eh-p-${k}`;
  db.prepare(`INSERT INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, 'App', ?, ?, ?)`).run(projectId, repo, now(), now());
  enableTesting(projectId, []);
  updateTesterProject(projectId, { recipe: { command: 'node server.js', path: '/', waitSec: 20 }, ...(builds ? { builds: { baseVersion: '1.0.0', android: { enabled: true, command: 'make android' } } } : {}) });
  return { projectId, repo, tester: addTester(projectId, 'Ana').id };
}
/** A planned feature with a finished pipeline; `done` marks it done (delivered, on the roadmap). */
function feature(projectId: string, epicId: string, done: boolean): { goalId: string; pilotId: string } {
  const goalId = `eh-g-${++n}`;
  db.prepare(`INSERT INTO goals (id, name, description, status, created_at, updated_at, project_id, position, target_date, origin, done_at, acceptance_criteria)
              VALUES (?,?,'What changed.','active',?,?,?,?,'','planned','','It works')`).run(goalId, `Feature ${n}`, now(), now(), projectId, n);
  if (epicId) planFeature(goalId, { epicId });
  const pilot = createPilotRow({ goalId, plannerAgentId: 'agent-x', intake: { goal: 'x' } });
  if (done) finish(goalId, pilot.id);
  return { goalId, pilotId: pilot.id };
}
function finish(goalId: string, pilotId: string): void {
  setPhase(pilotId, 'completed');
  db.prepare(`UPDATE goals SET status = 'achieved', done_at = ? WHERE id = ?`).run(now(), goalId);
}
const tagged = (projectId: string) => listPreviews(projectId).map((p) => ({ feature: p.featureGoalId, epic: p.epicId }));
async function allLive(projectId: string): Promise<void> {
  for (const pv of listPreviews(projectId)) { await previewSettled(pv.id); assert.equal(getPreview(pv.id)!.status, 'live', getPreview(pv.id)!.error); }
}

before(() => {
  setInstallerForTests(async () => {});
  setBuildShellForTests(async (command, o) => { if (command !== 'make android') return 127; fs.writeFileSync(path.join(o.env.NEONCORE_OUT!, 'app-release.apk'), 'APK'); return 0; });
});
after(() => { stopAllPreviewProcesses(); setInstallerForTests(null); setBuildShellForTests(null); });

test('1: a feature in no epic reaches the testers by itself, as before', async () => {
  const p = project();
  const f = feature(p.projectId, '', true);
  assert.equal(heldForEpic(f.goalId), false);
  await deliverFeatureToTesters(f.pilotId);
  assert.deepEqual(tagged(p.projectId), [{ feature: f.goalId, epic: '' }]);
  await allLive(p.projectId);
  assert.deepEqual(sweepBriefs(), [f.goalId]);
  assert.deepEqual(roundsForTester(p.projectId, p.tester).map((r) => r.goalId), [f.goalId]);
  assert.deepEqual(epicHolds(p.projectId), []);
});

test('2 → 3 → 4: nothing is built or asked while the epic is open; finishing it sends ONE version with every feature; a later fix is its own', async () => {
  const app = express(); app.use(express.json()); app.use('/api/tester', testerRouter); app.use('/api/t', testerPublicRouter);
  const server = app.listen(0); const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/tester`;
  try {
    const p = project(true);
    const e = createEpic(p.projectId, { name: 'Checkout', outcome: 'Paying takes one screen' }).id;
    // What the tester's page and the owner's tab are given (routes).
    const page = async () => (await (await fetch(`${base.replace('/api/tester', '/api/t')}/${getTesterProject(p.projectId)!.key}/p/${listTesters(p.projectId)[0].token}/rounds`)).json()) as { rounds: { goalId: string; epicId: string; epicName: string; epicOutcome: string }[]; coming: unknown[] };
    const owner = async () => (await (await fetch(`${base}/projects/${p.projectId}`)).json()) as { rounds: { goalId: string; epicId: string; epicName: string; signoff: unknown }[]; epicTests: { featureIds: string[] }[]; epicHolds: { id: string }[] };
    // The epic tests as sent, with the features each covers in a fixed order.
    const sorted = (ts: { featureIds: string[] }[]) => ts.map((t) => ({ ...t, featureIds: [...t.featureIds].sort() }));
    const ids3 = () => fs3.map((f) => f.goalId).sort();
    const fs3 = [feature(p.projectId, e, true), feature(p.projectId, e, true), feature(p.projectId, e, false)];

    // 2 — two of three are done.
    for (const f of fs3.slice(0, 2)) {
      assert.equal(heldForEpic(f.goalId), true);
      assert.deepEqual(await deliverFeatureToTesters(f.pilotId), [], 'nothing is sent');
    }
    await sweepEpicDeliveries();
    assert.deepEqual([listPreviews(p.projectId).length, listReleases(p.projectId).length], [0, 0], 'open epic: no preview, no build');
    assert.deepEqual(sweepBriefs(), [], 'open epic: no brief is written');
    assert.deepEqual(roundsForTester(p.projectId, p.tester), [], 'open epic: the tester is asked nothing');
    const [hold] = epicHolds(p.projectId);
    assert.deepEqual([hold.id, hold.name, hold.ready, hold.total, hold.status], [e, 'Checkout', 2, 3, 'building']);
    assert.match(hold.reason, /Feature \d+/, 'the owner reads which feature it waits for');
    assert.deepEqual(await page(), { rounds: [], earlier: [], coming: [{ name: 'Checkout', ready: 2, total: 3 }] }, 'the page: nothing to test, the epic named as coming');
    assert.deepEqual([(await owner()).epicHolds.map((h) => h.id), (await owner()).epicTests], [[e], []]);
    const r409 = await fetch(`${base}/features/${fs3[0].goalId}/send`, { method: 'POST' });
    assert.equal(r409.status, 409);
    assert.match(((await r409.json()) as { error: string }).error, /Checkout.*2 of 3/s, 'send: says the epic and how far it is');
    assert.equal(listPreviews(p.projectId).length, 0);

    // 3 — the last feature finishes the epic.
    finish(fs3[2].goalId, fs3[2].pilotId);
    const out = await deliverFeatureToTesters(fs3[2].pilotId);
    assert.deepEqual(out, [{ where: 'here' }, { where: 'here' }], 'one build and one preview');
    assert.deepEqual(tagged(p.projectId), [{ feature: '', epic: e }], 'ONE preview, of the epic');
    assert.equal(getPreview(listPreviews(p.projectId)[0].id)!.featureName, 'Checkout');
    const [rel] = listReleases(p.projectId);
    assert.equal(listReleases(p.projectId).length, 1);
    assert.deepEqual([rel.epicId, rel.featureGoalId], [e, '']);
    await buildSettled(rel.id);
    assert.equal(getRelease(rel.id)!.status, 'ready', getRelease(rel.id)!.error);
    await allLive(p.projectId);
    await sweepEpicDeliveries(); await deliverFeatureToTesters(fs3[0].pilotId);
    assert.deepEqual([listPreviews(p.projectId).length, listReleases(p.projectId).length], [1, 1], 'sent once, not again');
    for (const f of fs3) assert.equal(heldForEpic(f.goalId), false);
    assert.deepEqual(epicHolds(p.projectId), [], 'nothing is held any more');
    assert.deepEqual(sweepBriefs().sort(), fs3.map((f) => f.goalId).sort(), 'every feature of the epic gets its brief');
    const rounds = roundsForTester(p.projectId, p.tester);
    assert.deepEqual(rounds.map((r) => r.goalId).sort(), fs3.map((f) => f.goalId).sort(), 'every feature is a round');
    assert.equal(new Set(rounds.map((r) => r.deliveryKey)).size, 1, 'all on the one version');
    for (const r of rounds) assert.deepEqual([r.epicId, r.epicName], [e, 'Checkout']);

    const pg = await page();
    assert.deepEqual(pg.coming, []);
    assert.deepEqual(pg.rounds.map((x) => [x.epicId, x.epicName, x.epicOutcome]), fs3.map(() => [e, 'Checkout', 'Paying takes one screen']), 'the page is told the epic of each round');
    const ow = await owner();
    assert.deepEqual(ow.rounds.map((x) => [x.epicId, x.epicName, x.signoff !== null]), fs3.map(() => [e, 'Checkout', true]), 'the owner: each round with its epic and its sign-off');
    assert.deepEqual(sorted(ow.epicTests), [{ id: e, name: 'Checkout', features: 3, signed: 0, tester: '', tested: false, featureIds: ids3() }], 'the owner: the epic the testers have, and every feature it covers');
    // One tester signs off every feature: the owner reads it.
    for (const f of fs3) db.prepare(`INSERT INTO tester_signoffs (project_id, goal_id, delivery_key, version, tester_id, created_at) VALUES (?,?,?,?,?,?)`).run(p.projectId, f.goalId, rounds[0].deliveryKey, 'v', p.tester, new Date(Date.now() + 1000).toISOString());
    assert.deepEqual(sorted((await owner()).epicTests), [{ id: e, name: 'Checkout', features: 3, signed: 3, tester: 'Ana', tested: true, featureIds: ids3() }]);

    // 4 — a fix to one feature, after the testers have the epic.
    await new Promise((r) => setTimeout(r, 20));
    db.prepare(`UPDATE goals SET status = 'active', done_at = '' WHERE id = ?`).run(fs3[1].goalId);
    assert.equal(heldForEpic(fs3[1].goalId), false, 'testers already have the epic: a fix is not held');
    db.prepare(`UPDATE goals SET status = 'achieved', done_at = ? WHERE id = ?`).run(new Date(Date.now() + 61_000).toISOString(), fs3[1].goalId);
    db.prepare(`UPDATE tester_releases SET created_at = ? WHERE id = ?`).run(new Date(Date.now() - 1000).toISOString(), rel.id);
    updateTesterProject(p.projectId, { builds: { android: { enabled: false } } });
    assert.deepEqual(await deliverFeatureToTesters(fs3[1].pilotId), [{ where: 'here' }]);
    assert.deepEqual(tagged(p.projectId).filter((t) => t.feature), [{ feature: fs3[1].goalId, epic: '' }], 'the fix is the feature\'s own preview');
  } finally { server.close(); }
});

test('5, 6: a finished epic is not built while QA holds a feature or a feature is not merged — and the owner reads which', async () => {
  // 5 — QA.
  const p = project();
  const e = createEpic(p.projectId, { name: 'Search' }).id;
  const a = feature(p.projectId, e, true); const b = feature(p.projectId, e, true);
  openGate(b.goalId, b.pilotId, '', 'testing');
  assert.deepEqual(await deliverFeatureToTesters(a.pilotId), []);
  await sweepEpicDeliveries();
  assert.equal(listPreviews(p.projectId).length, 0, 'QA holds one: not built');
  let [h] = epicHolds(p.projectId);
  assert.deepEqual([h.ready, h.total, h.status], [1, 2, 'building']);
  assert.match(h.reason, /QA/);
  setGateState(b.goalId, 'sent');
  await sweepEpicDeliveries();
  assert.deepEqual(tagged(p.projectId), [{ feature: '', epic: e }], 'QA passed: the sweep sends the epic');

  // 6 — a branch that is not merged.
  const q = project();
  const e2 = createEpic(q.projectId, { name: 'Billing' }).id;
  const c = feature(q.projectId, e2, true); const d = feature(q.projectId, e2, true);
  const ws = { branch: 'feature/x', createdAt: now(), repos: [{ repoPath: q.repo, worktree: '/tmp/x', removed: false }], prsAt: null, mergedAt: null as string | null, cleanedAt: null };
  db.prepare('UPDATE goal_pilots SET workspace = ? WHERE id = ?').run(JSON.stringify(ws), d.pilotId);
  assert.deepEqual(await deliverFeatureToTesters(c.pilotId), []);
  assert.equal(listPreviews(q.projectId).length, 0, 'not merged: the project folder does not hold it, so nothing is built');
  [h] = epicHolds(q.projectId);
  assert.deepEqual([h.ready, h.total, h.status], [2, 2, 'waiting']);
  assert.match(h.reason, /not merged/);
  ws.mergedAt = now();
  db.prepare('UPDATE goal_pilots SET workspace = ? WHERE id = ?').run(JSON.stringify(ws), d.pilotId);
  await sweepEpicDeliveries();
  assert.deepEqual(tagged(q.projectId), [{ feature: '', epic: e2 }]);
});

test('7: a feature preview from before, in an epic that is still open, is no longer a round', async () => {
  const p = project();
  const e = createEpic(p.projectId, { name: 'Old' }).id;
  const a = feature(p.projectId, e, true); feature(p.projectId, e, false);
  const pv = await startPreview({ projectId: p.projectId, repoPath: p.repo, branch: 'main', featureName: 'Feature', featureGoalId: a.goalId });
  await previewSettled(pv.id);
  assert.equal(getPreview(pv.id)!.status, 'live', getPreview(pv.id)!.error);
  // (The sweep is over every project: the epics of the tests above get their briefs here.)
  assert.equal(sweepBriefs().includes(a.goalId), false);
  assert.equal(getBrief(a.goalId), null);
  assert.deepEqual(roundsForTester(p.projectId, p.tester), []);
  // 2.2.4: its server does not stay up for a round nobody is asked to do. The set: one held preview, one of a
  // feature in no epic, one of an epic testers already have — only the held one goes.
  const free = feature(p.projectId, '', true);
  const own = await startPreview({ projectId: p.projectId, repoPath: p.repo, branch: 'main', featureName: 'Free', featureGoalId: free.goalId });
  await previewSettled(own.id);
  await sweepPreviews();
  assert.equal(getPreview(pv.id)!.status, 'stopped', 'the held feature preview is taken down');
  assert.match(getPreview(pv.id)!.error, /Old/, 'and says which epic it waits for');
  assert.equal(getPreview(own.id)!.status, 'live', 'a feature in no epic keeps its preview');
  await assert.rejects(() => restartPreview(pv.id), /Old/, 'starting it again is refused, with the epic named');
  assert.equal(getPreview(pv.id)!.status, 'stopped');
});
