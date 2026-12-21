/**
 * A CARTRIDGE THAT FINISHED WITHOUT SUBMITTING IS NOT "ASKING SOMETHING" BECAUSE ITS PROMPT IS IDLE.
 *
 * SEEN LIVE (2026-12-17, QA run f358bd3c, gridlight-work): the cartridge could not write browser
 * actions for two of a test's three sentences, said so in chat and ended its turn without
 * submitting. A minute later Claude Code's idle prompt fired ("Claude is waiting for your input"),
 * which sets the cartridge `waiting` (lib/activity-status.ts) — with no question open. Every
 * request-silence rule read `waiting` as "asking something" and returned "not silent", so the
 * request, its test and its run sat in "waiting" until the hard cap (twice the budget: an hour),
 * then failed with "no answer within the run's budget" — which says nothing of why. The run before
 * it (e6596c38) went the same way.
 *
 * The queue already knows the rule (lib/queue-runner.ts isCartridgeBusy): `waiting` holds a
 * cartridge only when a person actually owes it an answer.
 *
 * SET-BASED: every `*WentSilent` rule in src/ (found by reading the code, so a sixth one is covered
 * the day it is written) × every engine that reports its turn's end.
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import { requestWentSilent, noteTurnEndedForSilence, PLANNER_SILENT_MS, TURN_END_ENGINES } from '../src/lib/goal-pilot-runner.ts';
import { qaRequestWentSilent, sweepQaRequests, setQaSender, requestsOf } from '../src/lib/qa/dispatch.ts';
import { triageRequestWentSilent } from '../src/lib/triage/dispatch.ts';
import { designRequestWentSilent } from '../src/lib/design-request.ts';
import { testerRequestWentSilent } from '../src/lib/tester/classify.ts';
import { cartridgeWentSilent } from '../src/lib/request-silence.ts';
import { createTarget, createTest, getRun, resultsOf } from '../src/lib/qa/store.ts';
import { startRun, submitQaResult, qaSettled } from '../src/lib/qa/engine.ts';
import { setQaRunner } from '../src/lib/qa/runner.ts';
import { authorPrompt } from '../src/lib/qa/prompts.ts';

installStubIO();
process.env.NEONCORE_QA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-stale-waiting-'));

const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

/** A delivered, unanswered request as each rule reads it. */
type Probe = (agentId: string, dispatchedAt: string, now: number) => boolean;
const asReq = (agentId: string, dispatchedAt: string) => ({ id: randomUUID(), status: 'pending', agentId, dispatchedAt }) as never;
const RULES: Record<string, Probe> = {
  requestWentSilent: (agentId, dispatchedAt, now) => {
    const id = randomUUID();
    db.pragma('foreign_keys = OFF');
    db.prepare(`INSERT INTO goal_pilot_requests (id, pilot_id, kind, status, agent_id, created_at, dispatched_at) VALUES (?, 'pilot-x', 'tests', 'pending', ?, ?, ?)`)
      .run(id, agentId, dispatchedAt, dispatchedAt);
    db.pragma('foreign_keys = ON');
    return requestWentSilent(id, now);
  },
  qaRequestWentSilent: (a, d, now) => qaRequestWentSilent(asReq(a, d), now),
  triageRequestWentSilent: (a, d, now) => triageRequestWentSilent(asReq(a, d), now),
  designRequestWentSilent: (a, d, now) => designRequestWentSilent(asReq(a, d), now),
  testerRequestWentSilent: (a, d, now) => testerRequestWentSilent(asReq(a, d), now),
  cartridgeWentSilent: (a, d, now) => cartridgeWentSilent(a, d, now),
};

function rulesInTheCode(): string[] {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
  const found = new Set<string>();
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.ts')) for (const m of fs.readFileSync(p, 'utf8').matchAll(/export function (\w*WentSilent)\s*\(/g)) found.add(m[1]);
    }
  };
  walk(root);
  return [...found].sort();
}

test('SCOPE: every request-silence rule in the code is probed here', () => {
  assert.deepEqual(rulesInTheCode(), Object.keys(RULES).sort());
});

/**
 * A cartridge that got a request 15 minutes ago. `turnEnded`: it ended its turn 10 minutes ago
 * (after the request arrived). Its last event is from then.
 */
function cartridge(engine: string, now: number, o: { turnEnded: boolean; status: string; pendingQuestion?: string; openPermission?: boolean }) {
  const agentId = randomUUID();
  db.prepare(`INSERT INTO agents (id, name, machine, repo_path, status, agent_type, last_seen, pending_question) VALUES (?, ?, 'test', ?, ?, ?, ?, ?)`)
    .run(agentId, `stale-${agentId.slice(0, 6)}`, `/tmp/stale-${agentId}`, o.status, engine, iso(now - 10 * MIN), o.pendingQuestion ?? '');
  db.prepare(`INSERT INTO activity (id, agent_id, event_type, tool_name, tool_input, timestamp) VALUES (?, ?, 'notification', '', 'Claude is waiting for your input', ?)`)
    .run(randomUUID(), agentId, iso(now - 9 * MIN));
  if (o.turnEnded) noteTurnEndedForSilence(agentId, now - 10 * MIN);
  if (o.openPermission) {
    db.prepare(`INSERT INTO permissions (id, agent_id, tool_name, tool_input, status, created_at) VALUES (?, ?, 'Bash', '{}', 'pending', ?)`).run(randomUUID(), agentId, iso(now - 10 * MIN));
  }
  return { agentId, dispatchedAt: iso(now - 15 * MIN) };
}

test('the scenario is past the silence window', () => {
  assert.ok(9 * MIN > PLANNER_SILENT_MS);
});

for (const [name, wentSilent] of Object.entries(RULES)) {
  for (const engine of TURN_END_ENGINES) {
    test(`${name} · ${engine}: turn ended, then the idle prompt set it "waiting" with no question open → SILENT`, () => {
      const now = Date.now();
      const c = cartridge(engine, now, { turnEnded: true, status: 'waiting' });
      assert.equal(wentSilent(c.agentId, c.dispatchedAt, now), true);
    });

    test(`${name} · ${engine}: "waiting" on a question it really asked → not silent`, () => {
      const now = Date.now();
      const c = cartridge(engine, now, { turnEnded: true, status: 'waiting', pendingQuestion: '{"questions":[{"question":"Which one?"}]}' });
      assert.equal(wentSilent(c.agentId, c.dispatchedAt, now), false);
    });

    test(`${name} · ${engine}: "waiting" on a permission still open in the inbox → not silent`, () => {
      const now = Date.now();
      const c = cartridge(engine, now, { turnEnded: true, status: 'waiting', openPermission: true });
      assert.equal(wentSilent(c.agentId, c.dispatchedAt, now), false);
    });

    test(`${name} · ${engine}: "waiting" mid-turn (a permission prompt in its terminal — the turn has not ended) → not silent`, () => {
      const now = Date.now();
      const c = cartridge(engine, now, { turnEnded: false, status: 'waiting' });
      assert.equal(wentSilent(c.agentId, c.dispatchedAt, now), false);
    });

    test(`${name} · ${engine}: still working → not silent`, () => {
      const now = Date.now();
      const c = cartridge(engine, now, { turnEnded: false, status: 'working' });
      assert.equal(wentSilent(c.agentId, c.dispatchedAt, now), false);
    });
  }

  test(`${name} · an engine that reports no turn end: "waiting" still means asking → not silent (unchanged)`, () => {
    const now = Date.now();
    const c = cartridge('gemini', now, { turnEnded: false, status: 'waiting' });
    assert.equal(wentSilent(c.agentId, c.dispatchedAt, now), false);
  });
}

// ── the QA run, end to end: it ends, and it says why ────────────────────────────────────

const SENTENCES = [
  'Verify AC-1: several files queried at once all answer.',
  'Verify AC-2: a load that fails partway is loaded again.',
  'Verify AC-3: a failed profile reports an error.',
];
setQaSender(() => ({ ok: true }));
setQaRunner(async (spec) => ({ status: 'passed', steps: spec.sentences.map((sentence, index) => ({ index, sentence, status: 'passed' as const })), console: [], network: [], trace: '', durationMs: 1 }));

function qaAgent(): string {
  const id = randomUUID();
  db.prepare(`INSERT INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, agent_type) VALUES (?, ?, 'box', ?, 'qa', 'idle', ?, 'claude')`)
    .run(id, `box/qa-${id.slice(0, 6)}`, `/tmp/qa-${id}`, new Date().toISOString());
  return id;
}

test('QA run: the cartridge ends its turn without submitting and its prompt goes idle → the run FAILS in minutes, with what the cartridge said', async () => {
  const agentId = qaAgent();
  const t = createTarget({ name: 'Demo', baseUrl: 'http://localhost:4061', allowHosts: ['localhost:4061'], agentId, budgets: { steps: 200, minutes: 30 } });
  createTest({ targetId: t.id, name: 'Feature: locked database', sentences: SENTENCES });
  const run = startRun({ targetId: t.id });
  await qaSettled();
  const req = requestsOf(run.id).find((r) => r.kind === 'author')!;
  assert.equal(req.status, 'pending');
  assert.ok(req.dispatchedAt);
  const sentAt = Date.parse(req.dispatchedAt!);

  // What the hooks record: it worked 3½ minutes, ended its turn, and a minute later the idle prompt fired.
  const said = 'I haven\'t submitted this request. It still lists AC-2 and AC-3, and NeonCore refuses a submission that has no steps for them.';
  noteTurnEndedForSilence(agentId, sentAt + 3.5 * MIN);
  db.prepare(`INSERT INTO activity (id, agent_id, event_type, tool_name, tool_input, timestamp) VALUES (?, ?, 'notification', '', 'Claude is waiting for your input', ?)`)
    .run(randomUUID(), agentId, iso(sentAt + 4.5 * MIN));
  db.prepare(`UPDATE agents SET status = 'waiting', pending_question = '', last_message = ? WHERE id = ?`).run(said, agentId);

  // Ten minutes after delivery — far inside the hour the hard cap allows (2 × 30 minutes).
  sweepQaRequests(sentAt + 10 * MIN, () => 30);
  await qaSettled();

  const after = requestsOf(run.id).find((r) => r.id === req.id)!;
  assert.equal(after.status, 'failed');
  assert.match(after.error, /finished without submitting/);
  assert.match(after.error, /It still lists AC-2 and AC-3/, 'the request says what the cartridge said');
  const result = resultsOf(run.id)[0];
  assert.equal(result.status, 'failed');
  assert.match(result.error, /It still lists AC-2 and AC-3/, 'and so does the test\'s result — what the dashboard shows');
  assert.equal(getRun(run.id)!.status, 'failed');
  assert.ok(getRun(run.id)!.finishedAt, 'the run is over, not "waiting"');
});

test('QA run: a cartridge really asking a question keeps its request — until the hard cap', async () => {
  const agentId = qaAgent();
  const t = createTarget({ name: 'Demo', baseUrl: 'http://localhost:4061', allowHosts: ['localhost:4061'], agentId, budgets: { steps: 200, minutes: 30 } });
  createTest({ targetId: t.id, name: 'Feature: asks', sentences: SENTENCES });
  const run = startRun({ targetId: t.id });
  await qaSettled();
  const req = requestsOf(run.id).find((r) => r.kind === 'author')!;
  const sentAt = Date.parse(req.dispatchedAt!);
  db.prepare(`UPDATE agents SET status = 'waiting', pending_question = '{"questions":[{"question":"Drop AC-2?"}]}' WHERE id = ?`).run(agentId);
  sweepQaRequests(sentAt + 10 * MIN, () => 30);
  await qaSettled();
  assert.equal(requestsOf(run.id).find((r) => r.id === req.id)!.status, 'pending');
  assert.equal(getRun(run.id)!.status, 'waiting');
});

// ── the answer it did not have: "this cannot be tested in a browser" ─────────────────────

test('author: "notBrowser" for every sentence is an answer — nothing is run, the run ends without a failure, nothing waits', async () => {
  const agentId = qaAgent();
  const t = createTarget({ name: 'Demo', baseUrl: 'http://localhost:4061', allowHosts: ['localhost:4061'], agentId });
  const qaTest = createTest({ targetId: t.id, name: 'Feature: untestable', sentences: SENTENCES });
  const run = startRun({ targetId: t.id });
  await qaSettled();
  const req = requestsOf(run.id).find((r) => r.kind === 'author')!;
  assert.match(req.prompt, /"notBrowser"/, 'the request tells the cartridge it may answer so');
  assert.match(authorPrompt('r', t, qaTest), /"notBrowser"/);

  const why = 'It needs a load to fail partway — no page can make that happen.';
  const none = SENTENCES.map(() => []);
  assert.throws(() => submitQaResult(req.id, { cache: none, notBrowser: [{ sentence: 1, reason: '   ' }] }), /reason/, 'an empty reason is no answer');
  assert.throws(() => submitQaResult(req.id, { impossible: why }), /notBrowser/, 'the old one-line answer is told what to send instead');
  const out = submitQaResult(req.id, { cache: none, notBrowser: SENTENCES.map((_, i) => ({ sentence: i + 1, reason: why })) });
  assert.equal(out.ok, true);
  await qaSettled();

  assert.equal(requestsOf(run.id).find((r) => r.id === req.id)!.status, 'ready');
  const result = resultsOf(run.id)[0];
  assert.equal(result.status, 'not_browser');
  assert.match(result.error, /needs a load to fail partway/);
  const done = getRun(run.id)!;
  assert.equal(done.status, 'completed');
  assert.ok(done.finishedAt);
  assert.equal(done.aiCalls, 1);
});
