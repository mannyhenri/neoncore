import './helpers/isolated-db.ts';
/**
 * LIGHTSPEED NEEDS NOBODY UNTIL THE END, AND A FEATURE'S WORK STAYS IN ONE TERMINAL (lib/work-terminal.ts).
 *
 * REPORTED, live on Neoncore's Reporting epic:
 *   · "the epic on lightspeed shouldn't require any interactions from me until the end" — but a
 *     rejected test check stopped the run until the person asked for changes;
 *   · its prompts (and a /clear) landed in the chat the person was typing in, and while he typed the
 *     epic read "Needs you — … is busy";
 *   · "one of the query for this session got sent to another": a feature's tests were written in one
 *     terminal and redrafted in the other, because its requests went to "any terminal of the repo".
 *
 * SET-BASED: every prompt kind a terminal receives is classed (a person's, or sent to it); every way a
 * feature's work picks a terminal (its planner requests, its tests, its build stage, its test check)
 * stays in the one terminal its first request reached; Lightspeed never sends to a terminal a person
 * typed in — it opens its own and waits for it; a rejected check is redrafted twice, then the person
 * decides; a busy wait is not "Needs you".
 *
 * Terminals are registered the way the relay and hooks do it (as in session-agents.test.ts).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import db from '../src/db.ts';
import * as ws from '../src/ws.ts';
import agentsRouter from '../src/routes/agents.ts';
import goalPilotsRouter from '../src/routes/goal-pilots.ts';
import { installStubIO, type Emission } from './helpers/stub-io.ts';
import { createFeature } from '../src/routes/goals.ts';
import { createEpic, planFeature } from '../src/lib/roadmap.ts';
import { activePilotForGoal, getPilot, requestsOf, createPilotRow } from '../src/lib/goal-pilot.ts';
import { dispatchPlannerRequest, stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';
import { getContract } from '../src/lib/acceptance-contract.ts';
import { settleAcceptanceForTests, LIGHTSPEED_TEST_REDRAFTS, isPlainWait } from '../src/lib/acceptance-runner.ts';
import { noteSessionPrompt, sentByNeonCore, markPrimary, liveSessions } from '../src/lib/cartridge-sessions.ts';
import { seatIdFor } from '../src/lib/session-agents.ts';
import { ownTerminal, pilotCartridge } from '../src/lib/work-terminal.ts';
import { startLightspeed, advanceLightspeed, setLightspeedLauncher } from '../src/lib/epic-lightspeed.ts';
import { runStandardTemplateSeed } from '../src/lib/templates/index.ts';
import { clearChannels } from '../src/lib/channels.ts';

const io = installStubIO();
const MACHINE = os.hostname();
let base = '';
let server: Server;
before(async () => {
  const app = express(); app.use(express.json());
  app.use('/api/agents', agentsRouter); app.use('/api/goal-pilots', goalPilotsRouter);
  base = await new Promise<string>((r) => { server = app.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(server.address() as { port: number }).port}`)); });
});
after(() => { server?.close(); stopGoalPilotRunner(); clearChannels(); });
runStandardTemplateSeed(db);

const post = async (url: string, body: unknown) => {
  const res = await fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const text = await res.text();
  let json: any = null; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json };
};
const ISO = () => new Date().toISOString();

interface Term { sid: string; relayId: string; relayPid: number; sock: string; session: string }
let n = 0;
const bind = ws as unknown as { bindRelaySocket?: (sock: string, agentId: string, relayId: string) => void };

/** A terminal starting in the repo: the relay registers, its socket joins, its first hook fires. */
async function terminal(repo: string): Promise<{ agentId: string; t: Term }> {
  const i = ++n;
  const t = { sid: `${String(i).padStart(8, '0')}-2222-4333-8444-000000000000`, relayId: `relay-${80000 + i}`, relayPid: 80000 + i, sock: `sock-lt-${i}`, session: '' };
  const who = { machine: MACHINE, repoPath: repo, repoName: path.basename(repo), agentType: 'claude' };
  const reg = (await post('/api/agents/register', { ...who, sessionId: t.relayId, relayId: t.relayId })).json as { id: string };
  io.addPathSocket(t.sock, `ext:${MACHINE}:${repo}:claude`);
  bind.bindRelaySocket?.(t.sock, reg.id, t.relayId);
  await post('/api/agents/register', { ...who, sessionId: t.sid, status: 'idle', proc: { relayPid: t.relayPid } });
  t.session = liveSessions(reg.id).find((s) => s.engine_session_id === t.sid)!.id;
  return { agentId: reg.id, t };
}
/** The person types in this terminal (the UserPromptSubmit hook). */
const typed = (agentId: string, t: Term, text = 'update the pdf font styles again, too small') => noteSessionPrompt(agentId, t.sid, text);
/** The terminal finished its turn (its Stop hook): idle, carrying nothing. */
const done = (agentId: string) => db.prepare("UPDATE agents SET status = 'idle', active_queue_item_id = '' WHERE id = ? OR parent_agent_id = ?").run(agentId, agentId);
const sentTo = (mark: number, sock: string, needle: string) =>
  io.emissions.slice(mark).some((e: Emission) => e.room === sock && e.event === 'command_send' && String((e.payload as { text?: string }).text || '').includes(needle));

/** Neoncore: a project in its own repo, an epic of two features with criteria, two terminals. */
async function neoncore() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-repo-'));
  const projectId = randomUUID();
  db.prepare(`INSERT INTO projects (id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,?,'',?,'#fff',?,?)`)
    .run(projectId, `Neoncore ${++n}`, repo, ISO(), ISO());
  const A = await terminal(repo);
  const B = await terminal(repo);
  const cartridge = A.agentId;
  const { id: epicId } = createEpic(projectId, { name: `Reporting ${n}`, outcome: 'One page for every metric' });
  const features: string[] = [];
  for (const name of ['Tokens becomes Reporting', 'Delivery on the Reporting page']) {
    const g = createFeature({ projectId, name, description: `${name}.` });
    planFeature(g, { epicId, dependsOn: features.length ? [features[features.length - 1]] : [] });
    db.prepare('UPDATE goals SET acceptance_criteria = ? WHERE id = ?').run('AC-1: When Reporting is opened, the system shall show Delivery first. Expected: Delivery first', g);
    features.push(g);
  }
  return { repo, projectId, cartridge, A: A.t, B: B.t, epicId, features };
}

test('every prompt a terminal gets is classed: what a person types, and what NeonCore or another agent sent it', () => {
  const SENT = [
    '[NeonCore goal pilot · scope request ecd404e4]\nYou are the PLANNER…',
    '<pasted_content id="b273">\n[NeonCore goal pilot · tests request 55bfa752]',
    '[Message from Mannys-Mac-Pro.local/gridlight-work] the build is green',
    '<pasted_content id="2588"> [Message from Mannys-Mac-Pro.local/gridlight-work]',
    '/clear',
    '<task-notification> <task-id>b2o3e3x4x</task-id>',
  ];
  const TYPED = ['fix it', 'update the pdf font styles again, too small.', 'and also check the lightspeed function', 'what does [NeonCore] mean?'];
  for (const s of SENT) assert.equal(sentByNeonCore(s), true, s);
  for (const s of TYPED) assert.equal(sentByNeonCore(s), false, s);
});

test("a terminal a person typed in is theirs; one that only ever got NeonCore's prompts is free", async () => {
  const p = await neoncore();
  noteSessionPrompt(p.cartridge, p.B.sid, '[NeonCore goal pilot · scope request x]');
  assert.ok([seatIdFor(p.cartridge, p.A.session), seatIdFor(p.cartridge, p.B.session)].includes(ownTerminal(p.cartridge)!), 'nobody typed in either: both are free');
  typed(p.cartridge, p.A);
  assert.equal(ownTerminal(p.cartridge), seatIdFor(p.cartridge, p.B.session), 'B only got a NeonCore prompt: it is free');
  typed(p.cartridge, p.B, 'and keep the current task going');
  assert.equal(ownTerminal(p.cartridge), null, 'both are in use');
});

test("one terminal per feature: its requests, tests and build stay in the terminal its first request reached, when the cartridge's primary moves", async () => {
  const p = await neoncore();
  markPrimary(p.cartridge, p.A.session);
  const pilot = createPilotRow({ goalId: p.features[0], plannerAgentId: p.cartridge, intake: { goal: 'Tokens becomes Reporting' } });
  let mark = io.emissions.length;
  dispatchPlannerRequest(pilot.id, 'scope');
  const seatA = seatIdFor(p.cartridge, p.A.session);
  assert.equal(getPilot(pilot.id)!.plannerAgentId, seatA, 'the planner is pinned to terminal A');
  assert.ok(sentTo(mark, p.A.sock, 'scope request'), 'the scope request reached A');

  // Another session (a confer, the person) makes B the cartridge's primary.
  markPrimary(p.cartridge, p.B.session);
  // Asked again (a retry) and asked for its report: still A.
  for (const kind of ['scope', 'report'] as const) {
    db.prepare("UPDATE goal_pilot_requests SET status = 'ready' WHERE pilot_id = ?").run(pilot.id);
    done(p.cartridge);
    mark = io.emissions.length;
    dispatchPlannerRequest(pilot.id, kind);
    assert.ok(!sentTo(mark, p.B.sock, `${kind} request`), `the ${kind} request did not go to B`);
    assert.ok(sentTo(mark, p.A.sock, 'NeonCore goal pilot'), `the ${kind} request went to A`);
  }
  // Its tests (acceptance-runner) and its build stage (goal-pilot-runner launchStage) pick their agent here.
  assert.equal(pilotCartridge(getPilot(pilot.id)!.plannerAgentId, p.repo, 'claude'), seatA, 'its tests and its build are worked in A too');
});

test('Lightspeed with both terminals in use: it opens one of its own, sends nothing meanwhile, then runs there', async () => {
  const p = await neoncore();
  typed(p.cartridge, p.A, 'fix the lightspeed run');
  typed(p.cartridge, p.B);
  const opened: string[] = [];
  setLightspeedLauncher((repo) => { opened.push(repo); return null; });
  const mark = io.emissions.length;

  const out = startLightspeed(p.epicId, p.cartridge);
  assert.equal(out.started, null);
  assert.match(out.note, /Opening a terminal of its own — nothing is sent to the terminals you are using/);
  assert.ok(!/Needs you/.test(out.note), out.note);
  advanceLightspeed(p.epicId);
  assert.deepEqual(opened, [p.repo], 'one terminal opened, not one per sweep');
  assert.ok(!activePilotForGoal(p.features[0]), 'nothing started meanwhile');
  assert.ok(!sentTo(mark, p.A.sock, 'NeonCore') && !sentTo(mark, p.B.sock, 'NeonCore'), 'nothing was sent to A or B');

  const C = await terminal(p.repo);
  advanceLightspeed(p.epicId);
  const seatC = seatIdFor(p.cartridge, C.t.session);
  assert.equal((db.prepare('SELECT run_agent FROM epics WHERE id = ?').get(p.epicId) as { run_agent: string }).run_agent, seatC);
  const pilot = activePilotForGoal(p.features[0])!;
  assert.equal(pilot.plannerAgentId, seatC);
  assert.ok(sentTo(mark, C.t.sock, 'scope request'), 'the scope request went to its own terminal');
  assert.ok(!sentTo(mark, p.A.sock, 'NeonCore') && !sentTo(mark, p.B.sock, 'NeonCore'), 'and still nothing to A or B');
  setLightspeedLauncher(() => null);
});

test('a busy wait is not "Needs you"; what the person must do still is', () => {
  for (const w of ['The Claude cartridge in neoncore is busy — the acceptance tests are requested when it is free.',
    'The cartridge that checks the tests is busy — the check starts when it is free.',
    'No terminal is free to check the tests yet — the check starts when one is free.']) assert.equal(isPlainWait(w), true, w);
  for (const w of ['No Claude cartridge is running in neoncore. Launch one (Agents → + Launch) and the acceptance tests get written by itself.',
    'The tests are waiting for your review: the check did not happen.', 'The request failed: timeout']) assert.equal(isPlainWait(w), false, w);
});

test(`a rejected test check in Lightspeed goes back to the test writer ${LIGHTSPEED_TEST_REDRAFTS} times, then to the person`, async () => {
  const p = await neoncore();
  // The test writer is A; B is NeonCore's too (nobody typed in it), so B checks them.
  setLightspeedLauncher(() => null);
  const out = startLightspeed(p.epicId, seatIdFor(p.cartridge, p.A.session));
  assert.equal(out.started, p.features[0], out.note);
  const pilotId = activePilotForGoal(p.features[0])!.id;
  const rid = () => getPilot(pilotId)!.currentRequestId;
  const submit = (id: string, result: unknown) => post(`/api/goal-pilots/requests/${id}/submit`, { result });
  const r = await submit(rid(), { status: 'complete', size: 'small', brief: { promise: 'I open one page and see speed, quality and cost', summary: 'Reporting.' },
    criteria: [{ text: 'When Reporting is opened, the system shall show Delivery first.', expect: 'open Reporting → Delivery first', verify: 'test', onScreen: true }] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  done(p.cartridge);
  advanceLightspeed(p.epicId);
  await settleAcceptanceForTests();

  const rel = 'acceptance/ac-1.check.mjs';
  fs.mkdirSync(path.join(p.repo, 'acceptance'), { recursive: true });
  fs.writeFileSync(path.join(p.repo, rel), "process.exit(1);\n");
  const writeAndCheck = async (verdict: 'approve' | 'reject') => {
    const c = getContract(pilotId)!;
    assert.equal(c.status, 'drafting', c.waitReason);
    assert.ok(c.requestId, `the tests were requested (${getPilot(pilotId)!.phase}: ${c.waitReason})`);
    const t = await submit(c.requestId, { tests: [{ criterionId: 'AC-1', files: [rel], command: `${JSON.stringify(process.execPath)} ${rel}` }] });
    assert.equal(t.status, 200, JSON.stringify(t.json));
    done(p.cartridge);
    await settleAcceptanceForTests();
    const review = requestsOf(pilotId).find((x) => x.kind === 'test-review');   // newest first
    assert.ok(review && review.status === 'pending', `a check went out (${getContract(pilotId)!.waitReason})`);
    const v = await submit(review!.id, { verdict, note: 'AC-1 asserts the wrong heading: it looks for "Cost" first.' });
    assert.equal(v.status, 200, JSON.stringify(v.json));
    done(p.cartridge);
    advanceLightspeed(p.epicId);
    await settleAcceptanceForTests();
  };
  await settleAcceptanceForTests();
  for (let i = 1; i <= LIGHTSPEED_TEST_REDRAFTS; i++) {
    await writeAndCheck('reject');
    const c = getContract(pilotId)!;
    assert.equal(c.status, 'drafting', `rejection ${i}: back to the test writer, not the person (${c.waitReason})`);
    assert.match(c.feedback, /does NOT think these tests encode the criteria[\s\S]*wrong heading/);
    advanceLightspeed(p.epicId);
    assert.ok(!/Needs you/.test((db.prepare('SELECT run_note FROM epics WHERE id = ?').get(p.epicId) as { run_note: string }).run_note));
  }
  await writeAndCheck('reject');
  const c = getContract(pilotId)!;
  assert.equal(c.status, 'review');
  assert.match(c.waitReason, /^The tests are waiting for your review: .*does NOT think they encode the criteria/);
});
