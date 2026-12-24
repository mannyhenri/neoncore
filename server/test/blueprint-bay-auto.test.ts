/**
 * BLUEPRINT BAY, WITHOUT ANYONE HAVING TO ASK (NeonCore 2.0, §5): "Each UI feature gets a mockup …
 * approve it before the build (optional for small features)." A mockup existed only when someone
 * clicked "Draw a mockup", and a feature with none built freely.
 *
 *   scope says whether the feature adds or changes a SCREEN (brief.screen)
 *   a medium / large feature with a screen → its mockup is asked for as soon as the scope is done,
 *     from the cartridge that scoped it
 *   the build waits until that mockup is approved, or the person chooses "Build without a blueprint" —
 *     including when none was ever drawn, or the drawing failed
 *   a small feature, or one with no screen → never waits, nothing is drawn by itself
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
import { setMockupSender, currentMockup, mockupGate, requestMockup, failMockup } from '../src/lib/mockups.ts';
import { normalizeScopeResult } from '../src/lib/goal-pilot.ts';
import { buildScopePrompt } from '../src/lib/goal-pilot-prompts.ts';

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


const sent: { agent: string; prompt: string }[] = [];
setMockupSender((agent, prompt) => { sent.push({ agent, prompt }); return { ok: true, queued: false }; });

async function scope(size: FeatureSize, screen: unknown) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-auto-'));
  const agent = cartridge(repo);
  const c = await post('/api/goal-pilots', { intake: { goal: `Invoices ${++n}`, context: 'c', workType: 'feature', done: 'd', size, involvement: 'hands-on' }, plannerAgentId: agent });
  assert.equal(c.status, 201, JSON.stringify(c.json));
  const pilotId = c.json.pilot.id as string;
  const result: Record<string, unknown> = { status: 'complete', size, brief: { promise: 'The owner sees the month\'s profit without opening a spreadsheet', summary: 'Export invoices.' }, criteria: [{ text: 'When an owner exports, the system shall download a CSV.', expect: 'export → csv', verify: 'checklist', onScreen: true }] };
  if (screen !== undefined) result.screen = screen;
  const s = await post(`/api/goal-pilots/requests/${getPilot(pilotId)!.currentRequestId}/submit`, { result });
  assert.equal(s.status, 200, JSON.stringify(s.json));
  return { pilotId, goalId: getPilot(pilotId)!.goalId, agent };
}

test('the scope says whether there is a screen; the planner is asked for it', () => {
  const crit = [{ text: 'When x, the system shall y.', expect: 'x → y', verify: 'checklist', onScreen: true }];
  assert.equal(normalizeScopeResult({ status: 'complete', screen: true, brief: { promise: 'The owner sees the month\'s profit without opening a spreadsheet', summary: 's' }, criteria: crit }).value?.status === 'complete'
    && (normalizeScopeResult({ status: 'complete', screen: true, brief: { promise: 'The owner sees the month\'s profit without opening a spreadsheet', summary: 's' }, criteria: crit }).value as { brief: { screen?: boolean } }).brief.screen, true);
  const none = normalizeScopeResult({ status: 'complete', brief: { promise: 'The owner sees the month\'s profit without opening a spreadsheet', summary: 's' }, criteria: crit });
  assert.equal((none.value as { brief: { screen?: boolean } }).brief.screen, false);
  assert.ok(none.notes.some((x) => /no "screen" was sent/.test(x)), none.notes.join('; '));
});

test('every size × screen: the mockup is asked for by itself only for medium and large with a screen', async () => {
  for (const size of TIER_ORDER) for (const screen of [true, false]) {
    const before = sent.length;
    const { goalId, agent, pilotId } = await scope(size, screen);
    assert.match(buildScopePrompt(getPilot(pilotId)!, 'r'), /"screen": true\|false/, 'the planner is asked whether there is a screen');
    const m = currentMockup(goalId);
    const drawn = size !== 'small' && screen;
    assert.equal(!!m && m.status === 'pending', drawn, `${size} · screen ${screen}: a mockup in progress`);
    if (drawn) {
      assert.equal(sent.length, before + 1);
      assert.equal(sent.at(-1)!.agent, agent, 'drawn by the cartridge that scoped it');
      assert.match(sent.at(-1)!.prompt, /\[NeonCore mockup request /);
    }
  }
});

test('the build waits for a screen\'s mockup even when none was drawn, or the drawing failed', () => {
  const gid = `bp-g-${++n}`;
  db.prepare(`INSERT INTO goals (id, name, description, status, created_at, updated_at, project_id, position) VALUES (?, 'Invoices', '', 'active', ?, ?, '', 0)`).run(gid, ISO, ISO);
  assert.match(mockupGate(gid, 'medium', true), /changes a screen/);
  assert.match(mockupGate(gid, 'large', true), /changes a screen/);
  assert.equal(mockupGate(gid, 'small', true), '', 'small never waits');
  assert.equal(mockupGate(gid, 'medium', false), '', 'no screen: no mockup needed');
  const { mockup } = requestMockup(gid, 'someone');
  failMockup(mockup.id, 'the cartridge went offline');
  assert.match(mockupGate(gid, 'medium', true), /could not be drawn/);
});
const ISO = new Date().toISOString();
