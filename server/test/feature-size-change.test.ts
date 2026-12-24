/**
 * "HOW BIG IS IT?" CAN BE CHANGED — before and after the plan (NeonCore 2.0, "Simplify feature runs").
 * The size was set once at intake (or by the planner) and nothing could change it after; only a
 * failed check moved it. Now POST /api/goal-pilots/:id/size { size }:
 *
 *   before the build (scoping → staffing)  any size: the plan is made again for it (small/medium →
 *                                           NeonCore's build; large → the planner designs it), as long
 *                                           as the criteria fit the size
 *   the build under way (running, paused)  only UP: the next tier's build is added before the review,
 *                                           like a failed check does — the person's reason is recorded
 *   finished (completed, cancelled)        refused
 */
import './helpers/isolated-db.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import type { Server } from 'node:http';
import db from '../src/db.js';
import { installStubIO } from './helpers/stub-io.js';
import goalPilotsRouter from '../src/routes/goal-pilots.ts';
import { getPilot, stagesOf, requestsOf, templateIdForName, type PilotStage } from '../src/lib/goal-pilot.ts';
import { advancePilot, stopGoalPilotRunner, stageSkips, finishWithReport } from '../src/lib/goal-pilot-runner.ts';
import { getContract, type FeatureSize } from '../src/lib/acceptance-contract.ts';
import { settleAcceptanceForTests } from '../src/lib/acceptance-runner.ts';
import { cloneTemplateAsRun } from '../src/lib/workflow-from-template.ts';
import { TIER_ORDER, TIER_PROCESS, TIER_FIX_BUILD, tierOf, duplicateSkips } from '../src/lib/feature-tiers.ts';
import { featureStageProblem } from '../src/lib/feature-stages.ts';
import { clearChannels } from '../src/lib/channels.ts';

const io = installStubIO();
const app = express();
app.use(express.json());
app.use('/api/goal-pilots', goalPilotsRouter);
let server!: Server;
const base = await new Promise<string>((resolve) => {
  server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`));
});
after(() => { server.close(); stopGoalPilotRunner(); clearChannels(); });
const post = async (route: string, body: unknown = {}) => {
  const res = await fetch(`${base}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const text = await res.text();
  let json: any = null; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json };
};

const NODE = JSON.stringify(process.execPath);
let n = 0;
const tmpRepo = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tier-repo-'));
function cartridge(repo: string, type = 'claude'): string {
  const id = `tier-agent-${++n}`;
  db.prepare(`INSERT INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, session_id, agent_type) VALUES (?, ?, ?, ?, ?, 'idle', ?, ?, ?)`)
    .run(id, `me/${path.basename(repo)}`, os.hostname(), repo, path.basename(repo), new Date().toISOString(), `s-${id}`, type);
  io.connect(id);
  return id;
}
const ONE_TEST = [{ text: 'When an owner saves an expense of 12.50, the system shall list it.', expect: 'save 12.50 → the list shows 12.50', verify: 'test', onScreen: true }];
const ONE_CHECK = [{ text: 'The settings page explains the export in plain words.', expect: 'A new owner understands it unaided.', verify: 'checklist', onScreen: true }];

/** A pilot taken through scope at `size`; a large one's planner proposes `templates`. */
async function scoped(size: FeatureSize, criteria: unknown[], repo = tmpRepo(), templates = ['CE: Phase 2 — Plan', 'CE: Phase 3 — Implement']) {
  const agent = cartridge(repo);
  const c = await post('/api/goal-pilots', { intake: { goal: `Expenses ${++n}`, context: 'c', workType: 'feature', done: 'd', size, involvement: 'hands-on' }, plannerAgentId: agent });
  assert.equal(c.status, 201, JSON.stringify(c.json));
  const pilotId = c.json.pilot.id as string;
  const scope = await post(`/api/goal-pilots/requests/${getPilot(pilotId)!.currentRequestId}/submit`, { result: { status: 'complete', size, brief: { promise: 'The owner sees the month\'s profit without opening a spreadsheet', summary: 'Expenses next to income.' }, criteria } });
  assert.equal(scope.status, 200, JSON.stringify(scope.json));
  if (size === 'large') {
    const p = await post(`/api/goal-pilots/requests/${getPilot(pilotId)!.currentRequestId}/submit`, { result: { stages: templates.map((template) => ({ template, title: template })) } });
    assert.equal(p.status, 200, JSON.stringify(p.json));
  }
  return { pilotId, agent, repo };
}
async function started(size: FeatureSize, criteria: unknown[], repo = tmpRepo()) {
  const s = await scoped(size, criteria, repo);
  assert.equal((await post(`/api/goal-pilots/${s.pilotId}/accept-plan`)).status, 200);
  const r = await post(`/api/goal-pilots/${s.pilotId}/start`, { repos: [{ repoPath: s.repo, agentType: 'claude' }] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return s;
}

const resize = (pilotId: string, size: unknown) => post(`/api/goal-pilots/${pilotId}/size`, { size });
const work = (pilotId: string) => stagesOf(pilotId).filter((s) => s.kind === 'workflow');

test('before the build: every size to every size — the plan is made again for it', async () => {
  for (const from of TIER_ORDER) for (const to of TIER_ORDER) {
    if (from === to) continue;
    const { pilotId } = await scoped(from, ONE_TEST);
    const r = await resize(pilotId, to);
    assert.equal(r.status, 200, `${from}→${to}: ${JSON.stringify(r.json)}`);
    const p = getPilot(pilotId)!;
    assert.equal(tierOf(p), to, `${from}→${to}: the tier`);
    assert.equal(p.intake.size, to);
    if (to === 'large') {
      assert.equal(p.phase, 'planning', `${from}→${to}: the planner designs a large feature`);
      assert.equal(requestsOf(pilotId).filter((q) => q.kind === 'pipeline').length, from === 'large' ? 2 : 1, `${from}→${to}: a pipeline request`);
    } else {
      assert.equal(p.phase, 'proposed', `${from}→${to}`);
      assert.deepEqual(p.proposal!.stages.map((s) => s.template), TIER_PROCESS[to].build, `${from}→${to}: NeonCore's ${to} build`);
    }
  }
});

test('a plan already accepted (not started) is made again too', async () => {
  const { pilotId } = await scoped('small', ONE_TEST);
  assert.equal((await post(`/api/goal-pilots/${pilotId}/accept-plan`)).status, 200);
  assert.equal(getPilot(pilotId)!.phase, 'staffing');
  assert.equal((await resize(pilotId, 'medium')).status, 200);
  assert.deepEqual(getPilot(pilotId)!.proposal!.stages.map((s) => s.template), TIER_PROCESS.medium.build);
});

test('down to a size its criteria do not fit: refused, with the reason', async () => {
  const many = [1, 2, 3, 4].map((i) => ({ text: `Behaviour ${i} is visible.`, expect: `case ${i}`, verify: 'test', onScreen: true }));
  const { pilotId } = await scoped('medium', many);
  const r = await resize(pilotId, 'small');
  assert.equal(r.status, 400);
  assert.match(r.json.error, /4 acceptance criteria; a small feature takes at most 3/);
  assert.equal(tierOf(getPilot(pilotId)!), 'medium');
});

test('the build under way: up adds the next tier\'s build before the review; down is refused', async () => {
  const { pilotId } = await started('small', [...ONE_TEST, ...ONE_CHECK]);
  assert.equal(getPilot(pilotId)!.phase, 'running');
  const down = await resize(pilotId, 'small');
  assert.equal(down.status, 200, 'the same size: nothing to do');
  const up = await resize(pilotId, 'medium');
  assert.equal(up.status, 200, JSON.stringify(up.json));
  const p = getPilot(pilotId)!;
  assert.equal(tierOf(p), 'medium');
  assert.match(p.tierLog.at(-1)!.reason, /You moved it up/);
  assert.deepEqual(work(pilotId).map((s) => s.template), ['Feature: Build', ...TIER_FIX_BUILD.medium]);
  const order = stagesOf(pilotId).map((s) => s.kind);
  assert.ok(order.lastIndexOf('workflow') < order.indexOf('review'), 'before the review');
  const back = await resize(pilotId, 'small');
  assert.equal(back.status, 409);
  assert.match(back.json.error, /only move up/);
  const twoUp = await resize(pilotId, 'large');
  assert.equal(twoUp.status, 200);
  assert.equal(tierOf(getPilot(pilotId)!), 'large');
  assert.deepEqual(work(pilotId).map((s) => s.template), ['Feature: Build', ...TIER_FIX_BUILD.medium, ...TIER_FIX_BUILD.large]);
});

test('finished, or not a size: refused', async () => {
  const { pilotId } = await scoped('small', ONE_TEST);
  assert.equal((await resize(pilotId, 'huge')).status, 400);
  assert.equal((await post(`/api/goal-pilots/${pilotId}/cancel`)).status, 200);
  assert.equal((await resize(pilotId, 'medium')).status, 409);
  assert.equal((await resize('no-such-pilot', 'medium')).status, 404);
});
