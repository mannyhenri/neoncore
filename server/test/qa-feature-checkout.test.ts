/**
 * QA RUNS OFF THE BRANCH BEING TESTED.
 *
 * Found setting up Gridlight Work (2026-12-15): a feature is built on its own branch, in its own
 * worktree, and QA started the app from the target's folder — the project's main checkout. Until
 * the feature merged, its test ran against code that did not have it. REQUESTED: "QA should run
 * off of the branch being tested."
 *
 * SET-BASED over every place QA reaches the app for a feature's test (7): a replay in a run, the
 * cartridge writing the test, the replay after it is written, the cartridge repairing it, the
 * test's setup command, the mockup comparison's shot, and the shared app of a target that does
 * not isolate — each from the feature's checkout. And over every way a feature can sit on disk
 * (7): its own worktree · merged and removed · merged, worktree not yet removed · worktree folder
 * gone · no feature at all · a target whose folder is inside the repo · built in place on a branch.
 *
 * A real app (a tiny node server that says which checkout it was started in), a stubbed browser.
 */
import './helpers/isolated-db.ts';
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import type { QaAction, RunnerResult, RunnerSpec } from '../src/lib/qa/types.ts';
import { createTarget, createTest, getRun, resultsOf, type QaTarget } from '../src/lib/qa/store.ts';
import { startRun, submitQaResult, qaSettled } from '../src/lib/qa/engine.ts';
import { setQaRunner } from '../src/lib/qa/runner.ts';
import { setQaSender, requestsOf, failRequest } from '../src/lib/qa/dispatch.ts';
import { stopAllInstances } from '../src/lib/qa/instances.ts';
import { stopAllApps, appsSettled } from '../src/lib/qa/app-start.ts';
import { setMockupShooter, compareWithMockup } from '../src/lib/qa/mockup-compare.ts';
import { checkoutForGoal, setInstallerForTests } from '../src/lib/qa/checkout.ts';
import '../src/lib/qa/feature-link.ts';
import { createPilotRow } from '../src/lib/goal-pilot.ts';

installStubIO();
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qa-checkout-')));
process.env.NEONCORE_QA_DIR = path.join(TMP, 'qa');
const PORTS = 6000 + Math.floor(Math.random() * 300);   // clear of qa-own-data's 5600–5900
process.env.NEONCORE_QA_PORT_START = String(PORTS);
after(async () => { stopAllInstances(); await stopAllApps(); await appsSettled(); });

const AGENT = 'qa-checkout-cartridge';
const NOW = new Date().toISOString();
db.prepare(`INSERT OR REPLACE INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, agent_type) VALUES (?, 'box/qa', 'box', '/tmp/qa', 'qa', 'idle', ?, 'claude')`).run(AGENT, NOW);

// The app says which checkout it runs in (version.txt beside it) and where its setup ran.
const SERVER = `
const http = require('http'); const fs = require('fs'); const path = require('path');
const read = (f) => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; } };
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ version: read('version.txt'), setup: read(path.join(process.env.NEONCORE_QA_DATA || '/nowhere', 'setup-ran-in')) }));
}).listen(Number(process.env.PORT), '127.0.0.1');
`;
/** A checkout of the app: `version` is what it answers. Also a copy in web/ (a target inside the repo). */
function checkout(name: string, version: string): string {
  const dir = path.join(TMP, name);
  for (const d of [dir, path.join(dir, 'web')]) {
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'server.js'), SERVER);
    fs.writeFileSync(path.join(d, 'version.txt'), d === dir ? version : `${version}/web`);
  }
  return dir;
}
const HOME = checkout('app', 'main');
const START = 'node server.js';
const SETUP = `node -e "require('fs').writeFileSync(process.env.NEONCORE_QA_DATA+'/setup-ran-in', require('fs').readFileSync('version.txt','utf8'))"`;

setQaSender(() => ({ ok: true }));
/** The stubbed browser asks the REAL app which checkout it is: "Check the version is X." */
const seen: { version: string; setup: string }[] = [];
const ask = async (base: string) => await (await fetch(`${base}/`)).json() as { version: string; setup: string };
setQaRunner(async (spec: RunnerSpec): Promise<RunnerResult> => {
  const got = await ask(spec.baseUrl);
  seen.push(got);
  const steps = spec.sentences.map((sentence, index) => {
    const want = /version is (.*)\.$/.exec(sentence)?.[1] ?? '';
    return got.version === want ? { index, sentence, status: 'passed' as const } : { index, sentence, status: 'failed' as const, error: `expected ${want}, the app is ${got.version}` };
  });
  return { status: steps.some((s) => s.status === 'failed') ? 'failed' : 'passed', steps, console: [], network: [], trace: '', durationMs: 1 };
});
const installs: string[] = [];
setInstallerForTests(async (dir) => { installs.push(dir); });
beforeEach(() => { seen.length = 0; installs.length = 0; });

const CHECK: QaAction[] = [{ do: 'expect', kind: 'text', target: { css: '#v' }, equals: 'x' }];
let n = 0;
function project(): string {
  const id = `co-p-${++n}`;
  db.prepare(`INSERT INTO projects (id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,?,'',?,'#fff',?,?)`).run(id, `P${n}`, HOME, NOW, NOW);
  return id;
}
function isolated(projectId: string, startDir = HOME): QaTarget {
  return createTarget({ name: `T${++n}`, baseUrl: 'http://localhost:8188/app', agentId: AGENT, projectId, startCommand: START, startDir, startWaitSec: 20, isolate: true });
}
let sharedPort = PORTS - 100;
function shared(projectId: string): QaTarget {
  const port = ++sharedPort;
  return createTarget({ name: `S${++n}`, baseUrl: `http://127.0.0.1:${port}`, agentId: AGENT, projectId, startCommand: `PORT=${port} ${START}`, startDir: HOME, startWaitSec: 20 });
}
type Repo = { repoPath: string; worktreePath: string; removed?: boolean; pr?: { url: string; number: number; state: string } | null };
/** A feature of the project, built in `repos` (null = no pipeline at all), with its QA test on the target. */
function feature(t: QaTarget, version: string, repos: Repo[] | null, opts: { setup?: string | null; cache?: boolean } = {}) {
  const g = `co-g-${++n}`;
  db.prepare(`INSERT INTO goals (id, name, description, status, created_at, updated_at, project_id, position, origin) VALUES (?,?,'','active',?,?,?,?,'planned')`).run(g, `F${n}`, NOW, NOW, t.projectId, n);
  const pilot = createPilotRow({ goalId: g, plannerAgentId: 'nobody', intake: { goal: 'x' } });
  if (repos) db.prepare('UPDATE goal_pilots SET workspace = ? WHERE id = ?').run(JSON.stringify({ branch: `feature/f${n}`, repos: repos.map((r) => ({ agentType: 'claude', base: 'main', pr: null, error: '', removed: false, ...r })) }), pilot.id);
  const tst = createTest({ targetId: t.id, name: `Feature: F${n}`, sentences: [`Check the version is ${version}.`], ...(opts.cache === false ? {} : { cache: [CHECK] }) });
  if (opts.setup !== null) db.prepare('UPDATE qa_tests SET setup = ? WHERE id = ?').run(opts.setup ?? '', tst.id);
  db.prepare(`INSERT INTO qa_feature_links (goal_id, target_id, test_id, criteria_hash, updated_at) VALUES (?,?,?,'h',?)`).run(g, t.id, tst.id, NOW);
  return { goalId: g, pilotId: pilot.id, testId: tst.id };
}
const statuses = (runId: string) => resultsOf(runId).map((r) => [r.status, r.error]);

// ── every place QA reaches the app ─────────────────────────────────────────────────────────

test('1 · a replay in a run starts the app from the feature’s worktree, not the main folder', async () => {
  const t = isolated(project());
  const wt = checkout('app-feature-replay', 'feature-replay');
  const f = feature(t, 'feature-replay', [{ repoPath: HOME, worktreePath: wt }]);
  const run = startRun({ targetId: t.id, testIds: [f.testId] });
  await qaSettled();
  assert.deepEqual(seen.map((s) => s.version), ['feature-replay']);
  assert.deepEqual(statuses(run.id), [['passed', '']]);
});

test('2+3 · the cartridge writes the test on an instance of the feature’s checkout, told which; the replay after runs there too', async () => {
  const t = isolated(project());
  const wt = checkout('app-feature-author', 'feature-author');
  const f = feature(t, 'feature-author', [{ repoPath: HOME, worktreePath: wt }], { cache: false, setup: null });
  const run = startRun({ targetId: t.id, testIds: [f.testId] });
  await qaSettled();
  const req = requestsOf(run.id).find((q) => q.kind === 'author')!;
  const addr = /address:\s+(\S+)/.exec(req.prompt)![1];
  assert.equal((await ask(addr)).version, 'feature-author', 'the instance the cartridge works on');
  assert.ok(req.prompt.includes(wt), 'the prompt names the folder the app was started from');
  assert.match(req.prompt, /feature\/f\d+/, 'and the branch');
  submitQaResult(req.id, { setup: '', cache: [CHECK] });
  await qaSettled();
  assert.deepEqual(seen.map((s) => s.version), ['feature-author']);
  assert.deepEqual(statuses(run.id), [['passed', '']]);
});

test('4 · a repair works on an instance of the feature’s checkout', async () => {
  const t = isolated(project());
  const wt = checkout('app-feature-repair', 'feature-repair');
  const f = feature(t, 'something-else', [{ repoPath: HOME, worktreePath: wt }]);   // fails → a repair is asked
  const run = startRun({ targetId: t.id, testIds: [f.testId] });
  await qaSettled();
  assert.equal(resultsOf(run.id)[0].status, 'repairing');
  const req = requestsOf(run.id).find((q) => q.kind === 'repair')!;
  assert.equal((await ask(/address:\s+(\S+)/.exec(req.prompt)![1])).version, 'feature-repair');
  submitQaResult(req.id, { impossible: 'the app is another version' });
  await qaSettled();
});

test('5 · the test’s setup command runs in the feature’s checkout', async () => {
  const t = isolated(project());
  const wt = checkout('app-feature-setup', 'feature-setup');
  const f = feature(t, 'feature-setup', [{ repoPath: HOME, worktreePath: wt }], { setup: SETUP });
  startRun({ targetId: t.id, testIds: [f.testId] });
  await qaSettled();
  assert.deepEqual(seen, [{ version: 'feature-setup', setup: 'feature-setup' }]);
});

test('6 · the mockup comparison shoots the feature’s checkout', async () => {
  const t = isolated(project());
  const wt = checkout('app-feature-mockup', 'feature-mockup');
  const f = feature(t, 'feature-mockup', [{ repoPath: HOME, worktreePath: wt }]);
  db.prepare(`INSERT INTO mockups (id, goal_id, project_id, status, html, page_path, created_at) VALUES (?, ?, ?, 'approved', '<p>x</p>', '/', ?)`).run(`m-${f.goalId}`, f.goalId, t.projectId, NOW);
  let shot = '';
  const prev = setMockupShooter(async ({ url }) => { shot = (await ask(url.replace(/\/$/, ''))).version; return { error: 'stub' }; });
  try { await compareWithMockup(f.goalId); } finally { setMockupShooter(prev); }
  assert.equal(shot, 'feature-mockup');
});

test('7 · a target that does not isolate: its one app is started from the feature’s checkout — and restarted for the next feature’s', async () => {
  const t = shared(project());
  const a = feature(t, 'feature-shared-a', [{ repoPath: HOME, worktreePath: checkout('app-feature-shared-a', 'feature-shared-a') }]);
  const b = feature(t, 'feature-shared-b', [{ repoPath: HOME, worktreePath: checkout('app-feature-shared-b', 'feature-shared-b') }]);
  const landed = feature(t, 'main', [{ repoPath: HOME, worktreePath: path.join(TMP, 'app-feature-landed'), removed: true }]);
  const run = startRun({ targetId: t.id, testIds: [a.testId, b.testId, landed.testId] });   // an epic: three features, one run
  await qaSettled();
  assert.deepEqual(seen.map((s) => s.version), ['feature-shared-a', 'feature-shared-b', 'main']);
  assert.deepEqual(statuses(run.id), [['passed', ''], ['passed', ''], ['passed', '']]);
  await appsSettled();
});

test('7b · a target that does not isolate, and something QA did not start already answers there: the run says it cannot test the branch', async () => {
  const t = shared(project());
  const port = Number(new URL(t.baseUrl).port);
  const foreign = http.createServer((_q, r) => { r.writeHead(200, { 'Content-Type': 'application/json' }); r.end(JSON.stringify({ version: 'somebody-elses', setup: '' })); });
  await new Promise<void>((res) => foreign.listen(port, '127.0.0.1', () => res()));
  try {
    const wt = checkout('app-feature-foreign', 'feature-foreign');
    const f = feature(t, 'feature-foreign', [{ repoPath: HOME, worktreePath: wt }]);
    const run = startRun({ targetId: t.id, testIds: [f.testId] });
    await qaSettled();
    assert.deepEqual(seen, [], 'nothing was tested against an app from another checkout');
    assert.equal(getRun(run.id)!.status, 'error');
    assert.match(getRun(run.id)!.error, /QA did not start/);
    assert.ok(getRun(run.id)!.error.includes(wt), 'it names the checkout it needed');
    // A test of no feature still uses the app somebody else started, as it always did.
    const plain = createTest({ targetId: t.id, name: 'by hand', sentences: ['Check the version is somebody-elses.'], cache: [CHECK] });
    const r2 = startRun({ targetId: t.id, testIds: [plain.id] });
    await qaSettled();
    assert.deepEqual(statuses(r2.id), [['passed', '']]);
  } finally { await new Promise((res) => foreign.close(res)); }
});

// ── every way a feature can sit on disk ────────────────────────────────────────────────────

test('where the work is: merged and removed · merged, not yet removed · folder gone · no feature → the main folder; two features in one run → each its own', async () => {
  const t = isolated(project());
  const stale = checkout('app-feature-stale', 'stale-worktree');
  const tests = [
    feature(t, 'main', [{ repoPath: HOME, worktreePath: path.join(TMP, 'app-feature-removed'), removed: true }]),
    feature(t, 'main', [{ repoPath: HOME, worktreePath: stale, pr: { url: 'u', number: 1, state: 'merged' } }]),
    feature(t, 'main', [{ repoPath: HOME, worktreePath: path.join(TMP, 'app-feature-never-existed') }]),
    feature(t, 'main', null),
    feature(t, 'feature-one', [{ repoPath: HOME, worktreePath: checkout('app-feature-one', 'feature-one') }]),
    feature(t, 'feature-two', [{ repoPath: '/code/another-repo', worktreePath: '/code/another-repo-feature' }, { repoPath: HOME, worktreePath: checkout('app-feature-two', 'feature-two') }]),
    feature(t, 'main', [{ repoPath: '/code/another-repo', worktreePath: checkout('another-repo-feature', 'not-this-app') }]),   // the feature did not touch the app's repo
  ];
  const plain = createTest({ targetId: t.id, name: 'by hand', sentences: ['Check the version is main.'], cache: [CHECK] });
  db.prepare("UPDATE qa_tests SET setup = '' WHERE id = ?").run(plain.id);
  const run = startRun({ targetId: t.id, testIds: [...tests.map((x) => x.testId), plain.id] });
  await qaSettled();
  assert.deepEqual(seen.map((s) => s.version), ['main', 'main', 'main', 'main', 'feature-one', 'feature-two', 'main', 'main']);
  assert.ok(statuses(run.id).every(([s]) => s === 'passed'), JSON.stringify(statuses(run.id)));
});

test('a target whose folder is inside the repo starts in the same folder of the worktree', async () => {
  const t = isolated(project(), path.join(HOME, 'web'));
  const wt = checkout('app-feature-sub', 'feature-sub');
  const f = feature(t, 'feature-sub/web', [{ repoPath: HOME, worktreePath: wt }]);
  const run = startRun({ targetId: t.id, testIds: [f.testId] });
  await qaSettled();
  assert.deepEqual(statuses(run.id), [['passed', '']]);
});

test('built in place on a branch: tested when that branch is checked out; refused, saying so, when the folder has moved to another', async () => {
  const repo = checkout('inplace', 'in-place');
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' }).toString().trim();
  git('init', '-q', '-b', 'main'); git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  git('checkout', '-q', '-b', 'feature/in-place');
  const pid = project();
  db.prepare('UPDATE projects SET primary_repo = ? WHERE id = ?').run(repo, pid);
  const t = isolated(pid, repo);
  const f = feature(t, 'in-place', null);
  db.prepare('UPDATE goal_pilots SET in_place = ? WHERE id = ?').run(JSON.stringify({ repoPath: repo, branch: 'feature/in-place', base: 'main', pr: null, error: '', mergedAt: null }), f.pilotId);
  assert.deepEqual(checkoutForGoal(t, f.goalId), { dir: repo, branch: 'feature/in-place' });
  const r1 = startRun({ targetId: t.id, testIds: [f.testId] });
  await qaSettled();
  assert.deepEqual(statuses(r1.id), [['passed', '']]);

  git('checkout', '-q', 'main');
  seen.length = 0;
  const r2 = startRun({ targetId: t.id, testIds: [f.testId] });
  await qaSettled();
  assert.deepEqual(seen, [], 'main was not tested in the feature’s name');
  assert.equal(resultsOf(r2.id)[0].status, 'failed');
  assert.match(resultsOf(r2.id)[0].error, /feature\/in-place.*has main checked out/s);

  // Merged: the work is on the base branch — whatever the folder holds is it.
  db.prepare('UPDATE goal_pilots SET in_place = ? WHERE id = ?').run(JSON.stringify({ repoPath: repo, branch: 'feature/in-place', base: 'main', pr: null, error: '', mergedAt: NOW }), f.pilotId);
  assert.deepEqual(checkoutForGoal(t, f.goalId), { dir: repo, branch: '' });
});

test('a worktree with a package.json and no installed dependencies gets them before the app starts; the main folder is never installed into', async () => {
  const t = isolated(project());
  const bare = checkout('app-feature-bare', 'feature-bare');
  fs.writeFileSync(path.join(bare, 'package.json'), '{"name":"x"}');
  const ready = checkout('app-feature-ready', 'feature-ready');
  fs.writeFileSync(path.join(ready, 'package.json'), '{"name":"x"}');
  fs.mkdirSync(path.join(ready, 'node_modules'));
  fs.writeFileSync(path.join(HOME, 'package.json'), '{"name":"x"}');
  try {
    const run = startRun({ targetId: t.id, testIds: [
      feature(t, 'feature-bare', [{ repoPath: HOME, worktreePath: bare }]).testId,
      feature(t, 'feature-ready', [{ repoPath: HOME, worktreePath: ready }]).testId,
      feature(t, 'main', null).testId,
    ] });
    await qaSettled();
    assert.ok(statuses(run.id).every(([s]) => s === 'passed'), JSON.stringify(statuses(run.id)));
    assert.deepEqual(installs, [bare]);
    // An install that fails is the test's error, with what it said.
    setInstallerForTests(async () => { throw new Error('npm ci exited 1: lockfile out of date'); });
    const r2 = startRun({ targetId: t.id, testIds: [feature(t, 'feature-bare', [{ repoPath: HOME, worktreePath: bare }]).testId] });
    await qaSettled();
    assert.match(resultsOf(r2.id)[0].error, /lockfile out of date/);
  } finally {
    setInstallerForTests(async (dir) => { installs.push(dir); });
    fs.rmSync(path.join(HOME, 'package.json'));
    for (const q of db.prepare(`SELECT id FROM qa_requests WHERE status = 'pending'`).all() as { id: string }[]) failRequest(q.id, 'test over');
  }
});
