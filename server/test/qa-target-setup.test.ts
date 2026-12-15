/**
 * A PROJECT'S QA TARGET IS FOUND, NOT TYPED.
 *
 * REQUESTED: "adding a QA target should be done automatically through the project when selecting
 * the repo(s), it should be intelligent enough to use claude to select the appropriate target.
 * right now it's done manually and it shouldn't."
 *
 * Three sets, each iterated:
 *   TRIGGERS    every way a project comes to have repos → a cartridge is asked (project created,
 *               its repos changed, a project made by any other code path — the sweep —, asked again
 *               by hand);
 *   STATUSES    SETUP_STATUSES: each is reached, and is what the list says;
 *   REJECTIONS  every answer that must not become a target, each refused with the request left
 *               open so the cartridge can answer again.
 * The cartridge is stubbed at the sender; its answers go through the same submit path a real one uses.
 */
import './helpers/isolated-db.ts';
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import { REQUEST_KINDS } from '../src/lib/qa/types.ts';
import { listTargets, createTarget } from '../src/lib/qa/store.ts';
import { submitQaResult } from '../src/lib/qa/engine.ts';
import { setQaSender, getRequest, sweepQaRequests } from '../src/lib/qa/dispatch.ts';
import { SETUP_STATUSES, ensureQaTarget, getSetup, listSetups, sweepTargetSetups } from '../src/lib/qa/target-setup.ts';
import { setProjectCartridges } from '../src/lib/resolve-agent.ts';
import { deleteProjectCascade } from '../src/lib/project-delete.ts';
import { PLANNER_SILENT_MS } from '../src/lib/goal-pilot-runner.ts';
import projectsRouter from '../src/routes/projects.ts';
import qaRouter from '../src/routes/qa.ts';

installStubIO();
const ISO = () => new Date().toISOString();

const sent: { agentId: string; prompt: string }[] = [];
setQaSender((agentId, prompt) => { sent.push({ agentId, prompt }); return { ok: true }; });

let n = 0;
/** A cartridge sitting in `repo`. */
function cartridge(repo: string, status = 'idle'): string {
  const id = `cart-${++n}`;
  db.prepare(`INSERT INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, agent_type) VALUES (?,?, 'box', ?, ?, ?, ?, 'claude')`)
    .run(id, `box/${id}`, repo, repo.split('/').pop(), status, ISO());
  return id;
}
/** A project written straight into the database — the way the Goal Pilot, an import or a plan sync makes one. */
function project(repos: string[], primary = repos[0] ?? ''): string {
  const id = `proj-${++n}`;
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,NULL,?,'',?,'#fff',?,?)`)
    .run(id, `Project ${id}`, primary, ISO(), ISO());
  setProjectCartridges(id, repos);
  return id;
}
const repo = () => `/tmp/qa-auto/repo-${++n}`;
const targetsOf = (projectId: string) => listTargets().filter((t) => t.projectId === projectId);
const requestOf = (projectId: string) => getRequest(getSetup(projectId)!.requestId)!;
const answer = (r: string, over: Record<string, unknown> = {}) => ({ target: { name: 'Web app', repo: r, baseUrl: 'http://localhost:5173', startCommand: 'npm run dev', startWaitSec: 45, reason: 'vite dev server', ...over } });

const app = express();
app.use(express.json());
app.use('/api/projects', projectsRouter);
app.use('/api/qa', qaRouter);
const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());
const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json() as any };
};

beforeEach(() => {
  sent.length = 0;
  // Each test starts with no request holding a cartridge and no project left half set up.
  db.prepare(`UPDATE qa_requests SET status = 'superseded' WHERE status = 'pending'`).run();
  db.prepare(`UPDATE projects SET archived_at = ? WHERE archived_at = ''`).run(ISO());
});

test('"target" is a QA request kind', () => {
  assert.ok((REQUEST_KINDS as readonly string[]).includes('target'));
});

// ── TRIGGERS ────────────────────────────────────────────────────────────────────────────

const TRIGGERS: [string, (r: string) => Promise<string>][] = [
  ['a project is created with its repos', async (r) => (await call('POST', '/api/projects', { name: 'Made in the UI', primaryRepo: r, cartridges: [r] })).body.id],
  ['a project is created with only a main repo', async (r) => (await call('POST', '/api/projects', { name: 'Main repo only', primaryRepo: r })).body.id],
  ['a project without repos is given some', async (r) => {
    const id = (await call('POST', '/api/projects', { name: 'Repos later' })).body.id;
    assert.equal(sent.length, 0, 'nothing to read yet, nobody asked');
    await call('PUT', `/api/projects/${id}`, { cartridges: [r], primaryRepo: r });
    return id;
  }],
  ['a project made by other code (Goal Pilot, an import) — the sweep finds it', async (r) => { const id = project([r]); sweepTargetSetups(); return id; }],
  ['asked by hand for one project', async (r) => { const id = project([r]); await call('POST', '/api/qa/target-setups', { projectId: id }); return id; }],
  ['asked by hand for every project', async (r) => { const id = project([r]); await call('POST', '/api/qa/target-setups', {}); return id; }],
];

for (const [name, trigger] of TRIGGERS) {
  test(`trigger — ${name}: its cartridge is asked, and the answer becomes the project's target`, async () => {
    const r = repo(); const agent = cartridge(r);
    const id = await trigger(r);
    assert.equal(sent.length, 1, 'one request went out');
    assert.equal(sent[0].agentId, agent);
    assert.match(sent[0].prompt, /\[NeonCore QA · target request /);
    assert.ok(sent[0].prompt.includes(r), 'the prompt lists the repo');
    assert.equal(getSetup(id)!.status, 'asking');
    assert.equal(targetsOf(id).length, 0, 'nothing is made before the answer');

    const req = requestOf(id);
    const out = submitQaResult(req.id, answer(r));
    assert.equal(out.ok, true);
    const [t] = targetsOf(id);
    assert.ok(t, 'the target exists, with nobody having typed it');
    assert.deepEqual(
      { baseUrl: t.baseUrl, startCommand: t.startCommand, startDir: t.startDir, startWaitSec: t.startWaitSec, agentId: t.agentId, productionAllowed: t.productionAllowed, allowHosts: t.allowHosts },
      { baseUrl: 'http://localhost:5173', startCommand: 'npm run dev', startDir: r, startWaitSec: 45, agentId: agent, productionAllowed: false, allowHosts: ['localhost:5173'] });
    assert.equal(getSetup(id)!.status, 'done');
    assert.equal(getRequest(req.id)!.status, 'ready');
  });
}

test('asking twice sends one request; saving the project again without touching its repos sends none', async () => {
  const r = repo(); cartridge(r);
  const id = (await call('POST', '/api/projects', { name: 'Once', primaryRepo: r })).body.id;
  ensureQaTarget(id); sweepTargetSetups();
  await call('PUT', `/api/projects/${id}`, { name: 'Once, renamed', cartridges: [r] });
  assert.equal(sent.length, 1);
});

test('a project that already has a target is never asked about', async () => {
  const r = repo(); cartridge(r);
  const id = project([r]);
  createTarget({ projectId: id, name: 'By hand', baseUrl: 'http://localhost:3000' });
  sweepTargetSetups(); ensureQaTarget(id, { force: true });
  assert.equal(sent.length, 0);
  assert.equal(listSetups().find((s) => s.projectId === id)!.status, 'done');
});

test('an archived project is left alone', () => {
  const r = repo(); cartridge(r);
  const id = project([r]);
  db.prepare(`UPDATE projects SET archived_at = ? WHERE id = ?`).run(ISO(), id);
  sweepTargetSetups();
  assert.equal(sent.length, 0);
  assert.equal(listSetups().some((s) => s.projectId === id), false);
});

test('the cartridge of the main repo is asked first; with none connected there, one of another repo', () => {
  const [a, b] = [repo(), repo()];
  const onA = cartridge(a); const onB = cartridge(b);
  ensureQaTarget(project([a, b], b));
  assert.equal(sent[0].agentId, onB, 'the main repo\'s cartridge');
  assert.ok(sent[0].prompt.includes(a) && sent[0].prompt.includes(b), 'every repo of the project is listed');

  const [c, d] = [repo(), repo()];
  cartridge(c, 'offline'); const onD = cartridge(d);
  ensureQaTarget(project([c, d], c));
  assert.equal(sent[1].agentId, onD);
  void onA;
});

test('the target runs in the repo the cartridge chose, with that repo\'s cartridge', () => {
  const [a, b] = [repo(), repo()];
  cartridge(a); const onB = cartridge(b);
  const id = project([a, b], a);
  ensureQaTarget(id);
  submitQaResult(requestOf(id).id, answer(`${b}/`));   // a trailing slash is the same repo
  const [t] = targetsOf(id);
  assert.equal(t.startDir, b);
  assert.equal(t.agentId, onB);
});

test('changing a project\'s repos while a "no browser app" answer stands asks again', async () => {
  const r = repo(); cartridge(r);
  const id = project([r]);
  ensureQaTarget(id);
  submitQaResult(requestOf(id).id, { none: 'a command-line tool' });
  ensureQaTarget(id);
  assert.equal(sent.length, 1, 'the same repos: the answer stands');
  const web = repo();
  await call('PUT', `/api/projects/${id}`, { cartridges: [r, web] });
  assert.equal(sent.length, 2);
  assert.equal(getSetup(id)!.status, 'asking');
});

// ── STATUSES ────────────────────────────────────────────────────────────────────────────

const REACH: Record<(typeof SETUP_STATUSES)[number], () => string> = {
  waiting: () => { const r = repo(); cartridge(r, 'offline'); const id = project([r]); ensureQaTarget(id); return id; },
  asking: () => { const r = repo(); cartridge(r); const id = project([r]); ensureQaTarget(id); return id; },
  done: () => { const r = repo(); cartridge(r); const id = project([r]); ensureQaTarget(id); submitQaResult(requestOf(id).id, answer(r)); return id; },
  none: () => { const r = repo(); cartridge(r); const id = project([r]); ensureQaTarget(id); submitQaResult(requestOf(id).id, { none: 'a library: nothing to open in a browser' }); return id; },
  failed: () => {
    const r = repo(); const agent = cartridge(r); const id = project([r]); ensureQaTarget(id);
    const req = requestOf(id);
    db.prepare(`UPDATE agents SET turn_ended_at = ? WHERE id = ?`).run(new Date(Date.parse(req.dispatchedAt!) + 1000).toISOString(), agent);
    sweepQaRequests(Date.parse(req.dispatchedAt!) + PLANNER_SILENT_MS + 60_000);
    return id;
  },
};

for (const status of SETUP_STATUSES) {
  test(`status — ${status}: reached, and what the list says`, async () => {
    const id = REACH[status]();
    assert.equal(getSetup(id)!.status, status);
    const row = (await call('GET', '/api/qa/target-setups')).body.find((s: any) => s.projectId === id);
    assert.equal(row.status, status);
    assert.equal(row.projectName, `Project ${id}`);
    assert.equal(Boolean(row.targetId), status === 'done');
    if (status === 'none') assert.match(row.reason, /library/);
    if (status === 'failed') assert.match(row.reason, /without submitting/);
    if (status === 'waiting') assert.match(row.reason, /connected/);
  });
}

test('waiting ends by itself when a cartridge connects; failed does not loop, and is asked again by hand', async () => {
  const r = repo(); const agent = cartridge(r, 'offline');
  const id = project([r]); ensureQaTarget(id);
  sweepTargetSetups();
  assert.equal(sent.length, 0);
  db.prepare(`UPDATE agents SET status = 'idle' WHERE id = ?`).run(agent);
  sweepTargetSetups();
  assert.equal(sent.length, 1);
  assert.equal(getSetup(id)!.status, 'asking');

  const failed = REACH.failed();
  const before = sent.length;
  sweepTargetSetups(); sweepTargetSetups();
  assert.equal(sent.length, before, 'a failure is not retried on a timer');
  const out = await call('POST', '/api/qa/target-setups', { projectId: failed });
  assert.equal(out.status, 200);
  assert.equal(sent.length, before + 1);
  assert.equal(getSetup(failed)!.status, 'asking');
});

test('a busy cartridge is not typed into: the request waits, and the project still shows as asking', () => {
  const r = repo(); const agent = cartridge(r, 'working');
  const id = project([r]); ensureQaTarget(id);
  assert.equal(sent.length, 0);
  assert.equal(getSetup(id)!.status, 'asking');
  assert.equal(requestOf(id).queued, true);
  db.prepare(`UPDATE agents SET status = 'idle' WHERE id = ?`).run(agent);
  sweepQaRequests();
  assert.equal(sent.length, 1);
});

// ── REJECTIONS ──────────────────────────────────────────────────────────────────────────

const REJECTIONS: [string, (r: string) => unknown, RegExp][] = [
  ['neither a target nor a reason', () => ({}), /target.*none/i],
  ['a "none" with no reason', () => ({ none: '   ' }), /target.*none/i],
  ['a repo that is not the project\'s', (r) => answer(`${r}-elsewhere`), /not one of this project's repos/],
  ['no repo', (r) => answer(r, { repo: '' }), /not one of this project's repos/],
  ['a deployed site', (r) => answer(r, { baseUrl: 'https://app.example.com' }), /this machine/],
  ['a host that only looks local', (r) => answer(r, { baseUrl: 'http://localhost.example.com:3000' }), /this machine/],
  ['an address that is not http', (r) => answer(r, { baseUrl: 'file:///tmp/index.html' }), /http/],
  ['no address', (r) => answer(r, { baseUrl: '' }), /URL|http/],
  ['no start command', (r) => answer(r, { startCommand: '' }), /start command/],
  ['a start command of several lines', (r) => answer(r, { startCommand: 'npm i\nnpm run dev' }), /one line/],
  ['a wait that is not a number of seconds', (r) => answer(r, { startWaitSec: 'soon' }), /startWaitSec|seconds/i],
];

for (const [name, make, why] of REJECTIONS) {
  test(`rejected — ${name}: no target is made and the cartridge can answer again`, () => {
    const r = repo(); cartridge(r);
    const id = project([r]); ensureQaTarget(id);
    const req = requestOf(id);
    assert.throws(() => submitQaResult(req.id, make(r)), why);
    assert.equal(targetsOf(id).length, 0);
    assert.equal(getRequest(req.id)!.status, 'pending');
    assert.equal(getSetup(id)!.status, 'asking');
    submitQaResult(req.id, answer(r, { baseUrl: 'http://127.0.0.1:8080/app' }));
    assert.equal(targetsOf(id)[0].baseUrl, 'http://127.0.0.1:8080/app');
  });
}

test('an answer for a project that got its target meanwhile changes nothing; for a deleted project it is refused', () => {
  const r = repo(); cartridge(r);
  const id = project([r]); ensureQaTarget(id);
  const req = requestOf(id);
  createTarget({ projectId: id, name: 'By hand', baseUrl: 'http://localhost:3000' });
  submitQaResult(req.id, answer(r));
  assert.deepEqual(targetsOf(id).map((t) => t.name), ['By hand']);
  assert.equal(getSetup(id)!.status, 'done');

  const r2 = repo(); cartridge(r2);
  const gone = project([r2]); ensureQaTarget(gone);
  const req2 = requestOf(gone);
  deleteProjectCascade(gone);
  db.prepare('DELETE FROM projects WHERE id = ?').run(gone);
  assert.equal(getSetup(gone), null, 'the setup row went with the project');
  assert.throws(() => submitQaResult(req2.id, answer(r2)), /gone/);
});

test('the prompt asks for a read-only look and says how to answer', () => {
  const r = repo(); cartridge(r);
  const id = project([r]); ensureQaTarget(id);
  const p = sent[0].prompt;
  for (const part of ['neoncore_submit_qa', requestOf(id).id, '"none"', 'startCommand', 'baseUrl', 'Do not change anything']) assert.ok(p.includes(part), `prompt has ${part}`);
  assert.match(p, /do not start/i);
});
