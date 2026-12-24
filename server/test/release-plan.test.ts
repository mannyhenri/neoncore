/**
 * RELEASE TO PRODUCTION, THE WAY THIS PROJECT SHIPS (2.2.3) — "on release can we automatically
 * create in this section for the project a way to release it based on the project type, neoncore
 * should explore the project and understand where and how it should be released to production and
 * offer options the user can click on for release."
 *
 * SCOPE (lib/release-plan.ts, routes/projects.ts, routes/project-releases.ts):
 *   R1  asking for the exploration: 4 requests (no cartridge / unknown cartridge / unknown project / good)
 *       — the cartridge is always chosen, never the first on the list — and a new one supersedes a waiting one
 *   R2  the request the cartridge gets: read-only, the repos, what NeonCore already sees in them, the answer's shape
 *   R3  the answer: 7 submissions (good / no options / an option with nothing to run / too many /
 *       a credential VALUE / unknown risk and kind / answered twice) — credentials are kept as NAMES only
 *   R4  a plan's 4 states: pending, ready, failed, superseded — only a pending one can fail or be answered
 *   R5  clicking an option: 6 requests (no cartridge / no version / plan not ready / unknown option /
 *       one already running / good) — the good one sends the option's own steps to the cartridge
 *   R6  how it went: 5 reports (done with unreleased changes / done with none / failed / not a result / twice)
 *   R7  what the Release stage reads: the plan, the releases, what was detected
 */
import './helpers/isolated-db.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import db from '../src/db.js';
import { installStubIO } from './helpers/stub-io.js';
import {
  createPlanRow, buildReleasePlanPrompt, submitPlan, failPlan, getPlan, latestPlan, releasesFor, failRelease,
  MAX_RELEASE_OPTIONS, RELEASE_PLAN_TOOL, RELEASE_REPORT_TOOL, ReleaseError,
} from '../src/lib/release-plan.ts';
import { addEntry, changelogFor } from '../src/lib/project-changelog.ts';
import projectsRouter from '../src/routes/projects.ts';
import releasesRouter from '../src/routes/project-releases.ts';

const io = installStubIO();
const ISO = new Date().toISOString();
let n = 0;
function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rel-repo-'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'shop', version: '3.4.0', scripts: { build: 'vite build' } }));
  writeFileSync(join(dir, 'vercel.json'), '{}');
  mkdirSync(join(dir, 'src-tauri'));
  writeFileSync(join(dir, 'src-tauri', 'tauri.conf.json'), JSON.stringify({ version: '3.4.0' }));
  return dir;
}
function project(root = '/tmp/rel-none'): string {
  const id = `rel-${++n}`;
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, created_at, updated_at)
              VALUES (?,NULL,?,'An online shop',?,'#fff',?,?)`).run(id, `Shop ${id}`, root, ISO, ISO);
  return id;
}
function cartridge(): string {
  const id = `rel-cart-${++n}`;
  db.prepare(`INSERT INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, agent_type) VALUES (?, ?, 'box', '/tmp/rel-none', 'r', 'idle', ?, 'claude')`)
    .run(id, `box/${id}`, ISO);
  io.connect(id);
  return id;
}
const option = (over: Record<string, unknown> = {}) => ({
  title: 'Vercel, production', where: 'vercel.com · project shop', how: 'vercel.json at the root: a push to main deploys',
  kind: 'web', steps: ['Build', 'Deploy to production'], commands: ['npm run build', 'npx vercel deploy --prod'],
  needs: ['VERCEL_TOKEN'], verify: 'curl -fsS https://shop.example/health', undo: 'npx vercel rollback', risk: 'low', recommended: true, ...over,
});
const answer = (over: Record<string, unknown> = {}) => ({
  message: 'Two ways out', projectType: 'Web app (Vite) with a Tauri desktop shell', summary: 'The web app deploys from main; the desktop app is built by hand.',
  evidence: ['vercel.json', 'src-tauri/tauri.conf.json'], options: [option(), option({ title: 'Desktop app, signed', kind: 'desktop', recommended: false, needs: ['APPLE_ID'], risk: 'medium' })], ...over,
});

const app = express();
app.use(express.json({ limit: '5mb' }));
app.use('/api/projects', projectsRouter);
app.use('/api/project-releases', releasesRouter);
const server = app.listen(0, '127.0.0.1');
const base = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
before(() => new Promise<void>((ok) => (server.listening ? ok() : server.once('listening', () => ok()))));
after(() => server.close());
const post = (path: string, body: unknown) => fetch(`${base()}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const get = async (path: string) => (await fetch(`${base()}${path}`)).json() as Promise<Record<string, any>>;
/** What the cartridge was sent last. */
const lastPrompt = (agentId: string): string => {
  const e = [...io.emissions].reverse().find((x) => x.room === `agent:${agentId}` && JSON.stringify(x.payload).includes('NeonCore release'));
  return e ? JSON.stringify(e.payload) : '';
};

test('R1: the exploration is asked of a cartridge the person chose — 4 requests', async () => {
  const pid = project(); const a = cartridge(); cartridge();
  const cases: { name: string; path: string; body: unknown; status: number; error?: RegExp }[] = [
    { name: 'no cartridge', path: `/api/projects/${pid}/release-plan`, body: {}, status: 400, error: /pick the cartridge/ },
    { name: 'unknown cartridge', path: `/api/projects/${pid}/release-plan`, body: { agentId: 'gone' }, status: 400, error: /no longer exists/ },
    { name: 'unknown project', path: '/api/projects/nope/release-plan', body: { agentId: a }, status: 404, error: /not found/i },
    { name: 'good', path: `/api/projects/${pid}/release-plan`, body: { agentId: a }, status: 202 },
  ];
  assert.equal(cases.length, 4);
  for (const c of cases) {
    const r = await post(c.path, c.body);
    assert.equal(r.status, c.status, `${c.name}: ${await r.clone().text()}`);
    const j = await r.json() as { error?: string; plan?: { status: string; agentId: string } };
    if (c.error) { assert.match(j.error ?? '', c.error, c.name); continue; }
    assert.deepEqual([j.plan!.status, j.plan!.agentId], ['pending', a]);
  }
  // Nothing was sent to anyone while no cartridge was named.
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM project_release_plans WHERE project_id = ?').get(pid)!.c, 1);
  const first = latestPlan(pid)!;
  assert.match(lastPrompt(a), new RegExp(`NeonCore release plan request ${first.id}`));
  // Asked again: the waiting one is superseded, so a late answer cannot land on the new one.
  const again = await (await post(`/api/projects/${pid}/release-plan`, { agentId: a })).json() as { plan: { id: string } };
  assert.equal(getPlan(first.id)!.status, 'superseded');
  assert.equal(latestPlan(pid)!.id, again.plan.id);
  assert.throws(() => submitPlan(first.id, answer()), (e: unknown) => e instanceof ReleaseError && e.status === 409);
});

test('R2: the request is read-only, names the repos and what NeonCore already sees, and says how to answer', () => {
  const root = repo();
  const pid = project(root);
  const plan = createPlanRow(pid, 'a');
  const prompt = buildReleasePlanPrompt(plan);
  for (const want of [
    new RegExp(`^\\[NeonCore release plan request ${plan.id}\\]`), /do not change anything/i, /do not deploy/i,
    new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), /desktop app \(Tauri\)/, /version 3\.4\.0/,
    /projectType/, /"options"/, /NAMES/, /never (a|the) value/i, new RegExp(RELEASE_PLAN_TOOL), new RegExp(`at most ${MAX_RELEASE_OPTIONS}`),
    /undo/, /verify/, new RegExp(`/api/project-releases/plans/${plan.id}/submit`),
  ]) assert.match(prompt, want);
});

test('R3: the answer — 7 submissions', () => {
  const pid = project();
  const fresh = () => createPlanRow(pid, 'a').id;
  let seen = 0;
  // good
  { seen++; const { plan, notes } = submitPlan(fresh(), answer());
    assert.equal(plan.status, 'ready');
    assert.deepEqual(plan.options.map((o) => [o.id, o.title, o.kind, o.risk, o.recommended]), [['o1', 'Vercel, production', 'web', 'low', true], ['o2', 'Desktop app, signed', 'desktop', 'medium', false]]);
    assert.deepEqual([plan.projectType, plan.evidence.length, plan.options[0].needs, plan.options[0].commands.length], ['Web app (Vite) with a Tauri desktop shell', 2, ['VERCEL_TOKEN'], 2]);
    assert.deepEqual(notes, []); }
  // no options
  { seen++; assert.throws(() => submitPlan(fresh(), answer({ options: [] })), (e: unknown) => e instanceof ReleaseError && e.status === 400 && /at least one/.test(e.message)); }
  // an option with nothing to run is dropped, and said; nothing left → rejected
  { seen++; const { plan, notes } = submitPlan(fresh(), answer({ options: [option(), option({ title: 'Somewhere', steps: [], commands: [] }), option({ title: '' })] }));
    assert.equal(plan.options.length, 1);
    assert.equal(notes.filter((x) => /dropped/.test(x)).length, 2, notes.join(' | '));
    assert.throws(() => submitPlan(fresh(), answer({ options: [option({ steps: [], commands: [] })] })), ReleaseError); }
  // too many
  { seen++; const { plan, notes } = submitPlan(fresh(), answer({ options: Array.from({ length: MAX_RELEASE_OPTIONS + 3 }, (_, i) => option({ title: `Way ${i + 1}`, recommended: false })) }));
    assert.equal(plan.options.length, MAX_RELEASE_OPTIONS);
    assert.ok(notes.some((x) => new RegExp(`first ${MAX_RELEASE_OPTIONS}`).test(x)), notes.join(' | ')); }
  // a credential VALUE never lands in the plan: in `needs`, or pasted into a command
  { seen++; const secret = 'vk_live_9f8e7d6c5b4a39281706';
    const { plan, notes } = submitPlan(fresh(), answer({ options: [option({ needs: [`VERCEL_TOKEN=${secret}`, 'Apple Developer account', 'npm_token: abcdefgh12345678'], commands: [`VERCEL_TOKEN=${secret} npx vercel deploy --prod`, 'npm run build'] })] }));
    const stored = JSON.stringify(plan) + String(db.prepare('SELECT result FROM project_release_plans WHERE id = ?').get(plan.id)!.result);
    assert.ok(!stored.includes(secret) && !stored.includes('abcdefgh12345678'), 'a value was stored');
    assert.deepEqual(plan.options[0].needs, ['VERCEL_TOKEN', 'Apple Developer account', 'NPM_TOKEN']);
    assert.match(plan.options[0].commands[0], /^VERCEL_TOKEN=\$VERCEL_TOKEN npx vercel deploy --prod$/);
    assert.ok(notes.some((x) => /value/.test(x)), notes.join(' | ')); }
  // unknown risk and kind fall to the careful reading
  { seen++; const { plan } = submitPlan(fresh(), answer({ options: [option({ risk: 'trivial', kind: 'blockchain' })] }));
    assert.deepEqual([plan.options[0].risk, plan.options[0].kind], ['medium', 'other']); }
  // answered twice
  { seen++; const id = fresh(); submitPlan(id, answer());
    assert.throws(() => submitPlan(id, answer()), (e: unknown) => e instanceof ReleaseError && e.status === 409); }
  assert.equal(seen, 7);
});

test('R4: only a waiting plan can fail or be answered — 4 states', () => {
  const pid = project();
  const make: Record<string, () => string> = {
    pending: () => createPlanRow(pid, 'a').id,
    ready: () => { const id = createPlanRow(pid, 'a').id; submitPlan(id, answer()); return id; },
    failed: () => { const id = createPlanRow(pid, 'a').id; failPlan(id, 'offline'); return id; },
    superseded: () => { const id = createPlanRow(pid, 'a').id; createPlanRow(pid, 'a'); return id; },
  };
  assert.equal(Object.keys(make).length, 4);
  for (const [state, mk] of Object.entries(make)) {
    const id = mk();
    assert.equal(getPlan(id)!.status, state);
    failPlan(id, 'the cartridge finished without answering');
    assert.equal(getPlan(id)!.status, state === 'pending' ? 'failed' : state, `${state}: after a failure`);
    if (state !== 'pending') assert.throws(() => submitPlan(id, answer()), ReleaseError, `${state}: cannot be answered`);
  }
});

test('R5 + R6: clicking an option sends ITS steps to the chosen cartridge, and the result is recorded — 6 requests, 5 reports', async () => {
  const pid = project(); const a = cartridge();
  const waiting = createPlanRow(pid, a);
  const releases = `/api/projects/${pid}/releases`;
  const requests: { name: string; body: () => unknown; status: number; error?: RegExp }[] = [
    { name: 'plan not ready', body: () => ({ planId: waiting.id, optionId: 'o1', agentId: a, version: '3.5.0' }), status: 409, error: /not ready/ },
  ];
  { const r = await post(releases, requests[0].body()); assert.equal(r.status, 409); assert.match((await r.json() as { error: string }).error, /not ready/); }
  const { plan } = submitPlan(waiting.id, answer());
  requests.push(
    { name: 'no cartridge', body: () => ({ planId: plan.id, optionId: 'o1', version: '3.5.0' }), status: 400, error: /pick the cartridge/ },
    { name: 'no version', body: () => ({ planId: plan.id, optionId: 'o1', agentId: a }), status: 400, error: /name the release/ },
    { name: 'unknown option', body: () => ({ planId: plan.id, optionId: 'o9', agentId: a, version: '3.5.0' }), status: 404, error: /option/ },
    { name: 'good', body: () => ({ planId: plan.id, optionId: 'o1', agentId: a, version: '3.5.0' }), status: 202 },
    { name: 'one already running', body: () => ({ planId: plan.id, optionId: 'o2', agentId: a, version: '3.5.1' }), status: 409, error: /already running/ },
  );
  assert.equal(requests.length, 6);
  let rel = '';
  for (const c of requests.slice(1)) {
    const r = await post(releases, c.body());
    assert.equal(r.status, c.status, `${c.name}: ${await r.clone().text()}`);
    const j = await r.json() as { error?: string; release?: { id: string; status: string; title: string; version: string } };
    if (c.error) { assert.match(j.error ?? '', c.error, c.name); continue; }
    assert.deepEqual([j.release!.status, j.release!.title, j.release!.version], ['running', 'Vercel, production', '3.5.0']);
    rel = j.release!.id;
  }
  const sent = lastPrompt(a);
  for (const want of [new RegExp(`NeonCore release ${rel}`), /npx vercel deploy --prod/, /npm run build/, /VERCEL_TOKEN/, /curl -fsS https:\/\/shop\.example\/health/, /npx vercel rollback/,
    new RegExp(RELEASE_REPORT_TOOL), /3\.5\.0/, /never print/i]) assert.match(sent, want);
  assert.doesNotMatch(sent, /Desktop app, signed/, 'only the option that was clicked');

  // R6 — the five reports
  const report = (id: string, body: unknown) => post(`/api/project-releases/${id}/report`, body);
  let reports = 0;
  // not a result
  { reports++; const r = await report(rel, { status: 'maybe' }); assert.equal(r.status, 400); assert.equal(releasesFor(pid)[0].status, 'running'); }
  // done, with unreleased changes: they ship in this version
  { reports++; addEntry(pid, { kind: 'added', title: 'Gift cards' }); addEntry(pid, { kind: 'fixed', title: 'Tax rounding' });
    const r = await report(rel, { status: 'done', detail: 'Deployed; health answered 200.', url: 'https://shop.example' });
    assert.equal(r.status, 200, await r.clone().text());
    const row = releasesFor(pid)[0];
    assert.deepEqual([row.status, row.shipped, row.url, row.detail], ['done', 2, 'https://shop.example', 'Deployed; health answered 200.']);
    assert.ok(row.finishedAt);
    assert.deepEqual(changelogFor(pid).map((e) => e.release), ['3.5.0', '3.5.0']); }
  // twice
  { reports++; const r = await report(rel, { status: 'failed', detail: 'no' }); assert.equal(r.status, 409); assert.equal(releasesFor(pid)[0].status, 'done'); }
  // done with nothing unreleased: still a release, nothing stamped
  { reports++; const j = await (await post(releases, { planId: plan.id, optionId: 'o2', agentId: a, version: '3.5.1' })).json() as { release: { id: string } };
    const r = await report(j.release.id, { status: 'done', detail: 'Built and notarised.' });
    assert.equal(r.status, 200);
    assert.deepEqual([releasesFor(pid)[0].status, releasesFor(pid)[0].shipped, releasesFor(pid)[0].title], ['done', 0, 'Desktop app, signed']); }
  // failed: says why, ships nothing
  { reports++; addEntry(pid, { kind: 'added', title: 'Wishlists' });
    const j = await (await post(releases, { planId: plan.id, optionId: 'o1', agentId: a, version: '3.6.0' })).json() as { release: { id: string } };
    const r = await report(j.release.id, { status: 'failed', detail: 'VERCEL_TOKEN is not set on this machine.' });
    assert.equal(r.status, 200);
    const row = releasesFor(pid)[0];
    assert.deepEqual([row.status, row.error, row.shipped], ['failed', 'VERCEL_TOKEN is not set on this machine.', 0]);
    assert.equal(changelogFor(pid).filter((e) => !e.release).length, 1, 'the unreleased change stays unreleased'); }
  assert.equal(reports, 5);

  // A cartridge that went quiet fails a RUNNING release only.
  const done = releasesFor(pid).find((x) => x.status === 'done')!;
  failRelease(done.id, 'the cartridge finished without answering');
  assert.equal(releasesFor(pid).find((x) => x.id === done.id)!.status, 'done');
});

test('R7: the Release stage reads the plan, the releases and what was detected in the repo', async () => {
  const root = repo();
  const pid = project(root); const a = cartridge();
  let view = await get(`/api/projects/${pid}/release-plan`);
  assert.deepEqual([view.plan, view.releases], [null, []]);
  assert.deepEqual([view.detected.version, view.detected.desktop, view.detected.android, view.detected.ios], ['3.4.0', true, false, false]);
  await post(`/api/projects/${pid}/release-plan`, { agentId: a });
  view = await get(`/api/projects/${pid}/release-plan`);
  assert.equal(view.plan.status, 'pending');
  const sub = await post(`/api/project-releases/plans/${view.plan.id}/submit`, { result: answer() });
  assert.equal(sub.status, 200, await sub.clone().text());
  view = await get(`/api/projects/${pid}/release-plan`);
  assert.deepEqual([view.plan.status, view.plan.options.length, view.plan.agentName], ['ready', 2, `box/${a}`]);
  const bad = await post(`/api/project-releases/plans/${view.plan.id}/submit`, { result: answer() });
  assert.equal(bad.status, 409);
  assert.equal((await post('/api/project-releases/plans/none/submit', { result: answer() })).status, 404);
});
