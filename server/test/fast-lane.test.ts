/**
 * THE FAST LANE — criteria → locked tests → build to green → suite → done.
 *
 * SCOPE (what "all" means here, derived from the code):
 *   · the lane is chosen at intake (INTAKE_QUESTIONS `lane`): every way a pilot is created — no
 *     lane said × each work type, each lane said, a row created without the route — lands on the
 *     lane the rule says;                                                         (LANES × WORK_TYPES)
 *   · scoping: every (lane × rounds asked for) pair allows exactly that many rounds of questions,
 *     says so in the prompt, and refuses the next one;                                  (5 pairs)
 *   · a fast-lane scope that completes goes straight to ONE proposed stage on the fast-lane
 *     template — no pipeline request;
 *   · the template: one build step, one server `suite` step routed back to it, no Work Standard
 *     Check, no report step — on the template AND on a run cloned from it;
 *   · the test check before the lock: every reviewer situation (another engine, only the same
 *     engine × the project's setting, a reviewer who rejects, nobody to review, hands-on) ends
 *     where the rule says, and the tests are never locked before the reviewer answered; (6 cases)
 *   · build to green: every pass count below "all" leaves the stage open and re-dispatches it with
 *     the failing output; attempt 3 failing — whether the attempts were spent on the locked tests
 *     or inside the run's suite — stops for the person; an explicit pipeline stage still completes
 *     at any pass count.
 */
import './helpers/isolated-db.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { Server } from 'node:http';
import db from '../src/db.js';
import { installStubIO } from './helpers/stub-io.js';
import goalPilotsRouter from '../src/routes/goal-pilots.ts';
import {
  WORK_TYPES, INTAKE_QUESTIONS, PILOT_REQUEST_KINDS, MAX_SCOPE_ROUNDS, getPilot, stagesOf, requestsOf, createPilotRow,
  laneOf, scopeRoundsOf, LANES, FAST_LANE_SCOPE_ROUNDS, FAST_LANE_MAX_ATTEMPTS,
} from '../src/lib/goal-pilot.ts';
import { advancePilot, stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';
import { TESTABLE_WORK_TYPES, FEATURE_SIZES, getContract } from '../src/lib/acceptance-contract.ts';
import { settleAcceptanceForTests } from '../src/lib/acceptance-runner.ts';
import { testReviewOf } from '../src/lib/verification-ledger.ts';
import { saveCheckSettings } from '../src/lib/project-checks.ts';
import { FAST_LANE_TEMPLATE } from '../src/lib/templates/fast-lane.ts';
import { STANDARD_TEMPLATE_NAMES, NO_STANDARD_GATE_TEMPLATES, runStandardTemplateSeed } from '../src/lib/templates/index.ts';
import { ensureReportStepOnTemplates, isReportStep } from '../src/lib/workflow-report.ts';
import { cloneTemplateAsRun } from '../src/lib/workflow-from-template.ts';
import { registerChannel, clearChannels, type Notice } from '../src/lib/channels.ts';

const io = installStubIO();
const app = express();
app.use(express.json());
app.use('/api/goal-pilots', goalPilotsRouter);
let server!: Server;
const base = await new Promise<string>((resolve) => {
  server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`));
});
after(() => { server.close(); stopGoalPilotRunner(); clearChannels(); });

async function call(method: string, route: string, body?: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${base}${route}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json };
}
const post = (r: string, b?: unknown) => call('POST', r, b ?? {});

const notices: Notice[] = [];
registerChannel({ name: 'collector', isConfigured: () => true, async send(x) { notices.push(x); return { ok: true, dropped: [] }; } });
const noticed = (pilotId: string, event: string) => notices.filter((x) => x.data?.pilotId === pilotId && x.data?.event === event);

runStandardTemplateSeed(db);
ensureReportStepOnTemplates(db);

const NODE = JSON.stringify(process.execPath);
let n = 0;
const tmpRepo = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fl-repo-'));

function cartridge(repo: string, type = 'claude'): string {
  const id = `fl-agent-${++n}`;
  db.prepare(`INSERT INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, session_id, agent_type)
              VALUES (?, ?, ?, ?, ?, 'idle', ?, ?, ?)`)
    .run(id, `me/${path.basename(repo)}`, os.hostname(), repo, path.basename(repo), new Date().toISOString(), `s-${id}`, type);
  io.connect(id);
  return id;
}
const sentTo = (agentId: string): string[] => io.emissions
  .filter((e) => e.event === 'command_send' && e.room === `agent:${agentId}`)
  .map((e) => String((e.payload as { text?: string } | undefined)?.text ?? ''));

function project(repo: string): string {
  const id = randomUUID();
  const t = new Date().toISOString();
  db.prepare(`INSERT INTO projects (id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,?,'',?,'#fff',?,?)`)
    .run(id, `Project ${++n}`, repo, t, t);
  return id;
}

const CRITERIA = [
  { text: 'When an owner saves an expense of 12.50, the system shall list it.', expect: 'save 12.50 → the list shows 12.50', verify: 'test', onScreen: true },
  { text: 'When expenses exist in March, the system shall total them.', expect: '12.50 + 7.25 in March → March total 19.75', verify: 'test', onScreen: true },
];
const EXPECTED: Record<string, string> = { 'AC-1': 'the list shows 12.50', 'AC-2': 'March total 19.75' };

async function create(intake: Record<string, string> = {}, opts: { repo?: string; projectId?: string } = {}) {
  const repo = opts.repo ?? tmpRepo();
  const agent = cartridge(repo);
  const c = await post('/api/goal-pilots', {
    intake: { goal: `Expenses ${++n}`, context: 'c', workType: 'feature', done: 'd', involvement: 'balanced', ...intake },
    plannerAgentId: agent, ...(opts.projectId ? { projectId: opts.projectId } : {}),
  });
  assert.equal(c.status, 201, JSON.stringify(c.json));
  return { pilotId: c.json.pilot.id as string, agent, repo };
}
const rid = (pilotId: string) => getPilot(pilotId)!.currentRequestId;
const submit = (requestId: string, result: unknown) => post(`/api/goal-pilots/requests/${requestId}/submit`, { result });

/** A fast-lane pilot through scoping, accepted and started in its repo — the tests request is out. */
async function started(intake: Record<string, string> = {}, opts: { repo?: string; projectId?: string } = {}) {
  const p = await create(intake, opts);
  let r = await submit(rid(p.pilotId), { status: 'complete', size: 'small', brief: { promise: 'The owner sees the month\'s profit without opening a spreadsheet', summary: 'Expenses next to income.' }, criteria: CRITERIA });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  if (getPilot(p.pilotId)!.phase === 'planning') {
    r = await submit(rid(p.pilotId), { stages: [{ template: 'Feature Validation', title: 'Build it' }] });
    assert.equal(r.status, 200, JSON.stringify(r.json));
  }
  r = await post(`/api/goal-pilots/${p.pilotId}/accept-plan`, {});
  assert.equal(r.status, 200, JSON.stringify(r.json));
  r = await post(`/api/goal-pilots/${p.pilotId}/start`, { repos: [{ repoPath: p.repo, agentType: 'claude' }] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return p;
}

function writeTest(repo: string, id: string) {
  const rel = `acceptance/${id.toLowerCase()}.check.mjs`;
  fs.mkdirSync(path.join(repo, 'acceptance'), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), [
    "import fs from 'node:fs';",
    `const want = ${JSON.stringify(EXPECTED[id])};`,
    "let got = null; try { got = JSON.parse(fs.readFileSync('feature.json', 'utf8'))[" + JSON.stringify(id) + "]; } catch {}",
    `if (got !== want) { console.log('${id}: expected', JSON.stringify(want), 'got', JSON.stringify(got)); process.exit(1); }`,
    `console.log('${id}: ok');`,
  ].join('\n'));
  return { criterionId: id, files: [rel], command: `${NODE} ${rel}` };
}
function implement(repo: string, ...ids: string[]) {
  const f = path.join(repo, 'feature.json');
  const cur = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
  for (const id of ids) cur[id] = EXPECTED[id];
  fs.writeFileSync(f, JSON.stringify(cur));
}
async function submitTests(pilotId: string, repo: string) {
  const tests = [writeTest(repo, 'AC-1'), writeTest(repo, 'AC-2')];
  const r = await submit(getContract(pilotId)!.requestId, { tests });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  await settleAcceptanceForTests();
  return tests;
}
const reviewRequest = (pilotId: string) => requestsOf(pilotId).find((r) => r.kind === 'test-review');   // newest first
async function answerReview(pilotId: string, verdict: string, note = 'Each test asserts the exact value its criterion states.') {
  const req = reviewRequest(pilotId)!;
  const r = await submit(req.id, { verdict, note });
  await settleAcceptanceForTests();
  return r;
}
const buildStage = (pilotId: string) => stagesOf(pilotId).find((s) => s.kind === 'workflow')!;
const stepsOf = (workflowId: string) => (db.prepare('SELECT * FROM workflow_steps WHERE workflow_id = ? ORDER BY position_y').all(workflowId) as Record<string, any>[])
  .map((s) => ({ ...s, cfg: JSON.parse(s.executor_config || '{}') as Record<string, any>, deps: JSON.parse(s.depends_on || '[]') as string[] }));
function finishRun(runId: string, suiteRetries = 0) {
  const t = new Date().toISOString();
  if (suiteRetries) {
    const suite = stepsOf(runId).find((s) => s.executor_type === 'suite')!;
    db.prepare('UPDATE workflow_steps SET executor_config = ? WHERE id = ?').run(JSON.stringify({ ...suite.cfg, currentRetry: suiteRetries }), suite.id);
  }
  db.prepare(`UPDATE workflow_steps SET status = 'completed', result = 'Done: the step', completed_at = ? WHERE workflow_id = ?`).run(t, runId);
  db.prepare(`UPDATE workflows SET status = 'completed', completed_at = ? WHERE id = ?`).run(t, runId);
}
async function runFinished(pilotId: string, suiteRetries = 0) {
  finishRun(buildStage(pilotId).runId, suiteRetries);
  advancePilot(pilotId);
  await settleAcceptanceForTests();
}
/** A fast-lane pilot with its tests locked (a second engine reviewed them) and its build stage launched. */
async function building(intake: Record<string, string> = {}) {
  const p = await started(intake);
  cartridge(p.repo, 'codex');
  await submitTests(p.pilotId, p.repo);
  if (reviewRequest(p.pilotId)) assert.equal((await answerReview(p.pilotId, 'approve')).status, 200);
  assert.equal(getContract(p.pilotId)!.status, 'locked');
  assert.equal(buildStage(p.pilotId).status, 'running');
  return p;
}

// ── the lane ────────────────────────────────────────────────────────────────────

test('lane: a new feature takes the fast lane unless it says otherwise — for every work type and every lane', async () => {
  assert.deepEqual(LANES.map((l) => l.value), ['fast', 'pipeline']);
  const q = INTAKE_QUESTIONS.find((x) => x.key === 'lane');
  assert.ok(q && q.kind === 'choice' && !q.required, 'the intake has no optional `lane` choice');
  assert.deepEqual(q!.options!.map((o) => o.value), LANES.map((l) => l.value));
  const meta = await call('GET', '/api/goal-pilots/meta');
  assert.deepEqual(meta.json.lanes.map((l: { value: string }) => l.value), ['fast', 'pipeline']);
  assert.equal(meta.json.defaultLane.feature, 'fast');
  assert.equal(meta.json.limits.fastLaneScopeRounds, FAST_LANE_SCOPE_ROUNDS);
  assert.equal(meta.json.limits.fastLaneMaxAttempts, FAST_LANE_MAX_ATTEMPTS);
  assert.equal(meta.json.fastLaneTemplate, FAST_LANE_TEMPLATE);

  for (const w of WORK_TYPES) {
    // Nothing said: the fast lane wherever a test can decide "done", the pipeline elsewhere.
    const want = TESTABLE_WORK_TYPES.has(w.value) ? 'fast' : 'pipeline';
    const unsaid = await create({ workType: w.value });
    assert.equal(laneOf(getPilot(unsaid.pilotId)!), want, `${w.value}: default lane`);
    assert.equal(meta.json.defaultLane[w.value], want, `${w.value}: /meta default`);
    for (const l of LANES) {
      const said = await create({ workType: w.value, lane: l.value });
      assert.equal(laneOf(getPilot(said.pilotId)!), l.value, `${w.value} × ${l.value}`);
      assert.equal(getPilot(said.pilotId)!.intake.lane, l.value);
    }
    // Sized by the person (lib/feature-tiers.ts): it runs that size's process, whatever the work
    // type — and a lane they also chose still wins.
    for (const size of FEATURE_SIZES) {
      const sized = await create({ workType: w.value, size: size.value });
      assert.equal(laneOf(getPilot(sized.pilotId)!), 'pipeline', `${w.value} sized ${size.value}: its size's process`);
      const both = await create({ workType: w.value, size: size.value, lane: 'fast' });
      assert.equal(laneOf(getPilot(both.pilotId)!), 'fast', `${w.value} sized ${size.value}, lane fast: the lane it chose`);
    }
  }
  // A row from before lanes existed (or created without the route) is an explicit pipeline.
  const goalId = randomUUID();
  db.prepare(`INSERT INTO goals (id, name, created_at, updated_at) VALUES (?, 'old', ?, ?)`).run(goalId, new Date().toISOString(), new Date().toISOString());
  assert.equal(laneOf(createPilotRow({ goalId, plannerAgentId: '', intake: { goal: 'x', workType: 'feature' } })), 'pipeline');
});

// ── scoping ─────────────────────────────────────────────────────────────────────

const ROUND_CASES: { lane: string; scopeRounds?: string; max: number }[] = [
  { lane: 'fast', max: 1 },
  { lane: 'fast', scopeRounds: '2', max: 2 },
  { lane: 'fast', scopeRounds: '4', max: 4 },
  { lane: 'pipeline', max: MAX_SCOPE_ROUNDS },
  { lane: 'pipeline', scopeRounds: '2', max: 2 },
];
for (const k of ROUND_CASES) {
  test(`scoping: ${k.lane} lane${k.scopeRounds ? `, ${k.scopeRounds} rounds asked for` : ''} → ${k.max} round(s) of questions, then a brief`, async () => {
    assert.equal(FAST_LANE_SCOPE_ROUNDS, 1);
    const p = await create({ lane: k.lane, ...(k.scopeRounds ? { scopeRounds: k.scopeRounds } : {}) });
    assert.equal(scopeRoundsOf(getPilot(p.pilotId)!), k.max);
    for (let r = 1; r <= k.max; r++) {
      const prompt = sentTo(p.agent).pop()!;
      assert.ok(prompt.includes(`AT MOST ${k.max}`), `round ${r}: the prompt does not state the cap of ${k.max}`);
      assert.match(prompt, new RegExp(`"maxRounds": ?${k.max}\\b`));
      const out = await submit(rid(p.pilotId), { status: 'questions', questions: [{ id: `q${r}`, text: `Question ${r}?` }] });
      assert.equal(out.status, 200, `round ${r} of ${k.max}: ${JSON.stringify(out.json)}`);
      const a = await post(`/api/goal-pilots/${p.pilotId}/answers`, { answers: { [`q${r}`]: { value: `answer ${r}` } } });
      assert.equal(a.status, 200, JSON.stringify(a.json));
    }
    assert.match(sentTo(p.agent).pop()!, /LAST round: you MUST submit status "complete"/);
    const more = await submit(rid(p.pilotId), { status: 'questions', questions: [{ id: 'extra', text: 'One more?' }] });
    assert.equal(more.status, 422, `round ${k.max + 1} was accepted`);
    assert.match(more.json.error, /submit status "complete"/);
    const done = await submit(rid(p.pilotId), { status: 'complete', size: 'small', brief: { promise: 'The owner sees the month\'s profit without opening a spreadsheet', summary: 'S.' }, criteria: CRITERIA });
    assert.equal(done.status, 200, JSON.stringify(done.json));
  });
}

test('scoping done: the fast lane proposes its one stage itself; an explicit pipeline still asks the planner', async () => {
  const fast = await create();
  let r = await submit(rid(fast.pilotId), { status: 'complete', size: 'small', brief: { promise: 'The owner sees the month\'s profit without opening a spreadsheet', summary: 'S.' }, criteria: CRITERIA });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  let pilot = getPilot(fast.pilotId)!;
  assert.equal(pilot.phase, 'proposed');
  assert.deepEqual(pilot.proposal!.stages.map((s) => s.template), [FAST_LANE_TEMPLATE]);
  assert.deepEqual(requestsOf(fast.pilotId).map((x) => x.kind), ['scope'], 'a pipeline request was sent for the fast lane');
  assert.equal(noticed(fast.pilotId, 'plan').length, 1, 'the person was not told there is a plan to accept');

  const slow = await create({ lane: 'pipeline', size: 'large' });
  r = await submit(rid(slow.pilotId), { status: 'complete', size: 'small', brief: { promise: 'The owner sees the month\'s profit without opening a spreadsheet', summary: 'S.' }, criteria: CRITERIA });
  pilot = getPilot(slow.pilotId)!;
  assert.equal(pilot.phase, 'planning');
  assert.deepEqual(requestsOf(slow.pilotId).map((x) => x.kind).sort(), ['pipeline', 'scope']);
});

// ── the template ────────────────────────────────────────────────────────────────

test('the fast-lane template: build → suite, routed back on red, no Work Standard Check, no report step — template and run', () => {
  assert.ok((STANDARD_TEMPLATE_NAMES as readonly string[]).includes(FAST_LANE_TEMPLATE));
  assert.ok((NO_STANDARD_GATE_TEMPLATES as readonly string[]).includes(FAST_LANE_TEMPLATE));
  const tpl = db.prepare('SELECT id, standard_gate FROM workflows WHERE name = ? AND template_id IS NULL').get(FAST_LANE_TEMPLATE) as { id: string; standard_gate: string };
  assert.ok(tpl, 'the template was not seeded');
  assert.equal(tpl.standard_gate, 'off');
  // Twice: the report pass runs on every boot and must leave it alone every time.
  ensureReportStepOnTemplates(db);

  const repo = tmpRepo();
  const runId = cloneTemplateAsRun(tpl.id, null, 'ctx', { agentId: cartridge(repo) })!;
  for (const [what, id] of [['template', tpl.id], ['run', runId]] as const) {
    const steps = stepsOf(id);
    assert.deepEqual(steps.map((s) => s.executor_type), ['claude-code', 'suite'], `${what}: steps`);
    const [build, suite] = steps;
    assert.ok(String(build.cfg.prompt ?? '').length > 80, `${what}: the build step has no prompt`);
    assert.deepEqual(suite.deps, [build.id], `${what}: the suite does not follow the build`);
    assert.equal(suite.cfg.maxRetries, 2, `${what}: 3 attempts = 2 retries`);
    assert.equal(suite.cfg.fallbackGate, 'test');
    // Red goes back to the build: the step the suite waits on is what the engine retries — no rule needed.
    assert.equal(suite.cfg.routingRules, undefined, `${what}: a loop-back rule to the build changes nothing`);
    assert.ok(!steps.some((s) => isReportStep(s.cfg)), `${what}: has a report step`);
    assert.ok(!steps.some((s) => s.executor_type === 'quality-gate'), `${what}: has a gate step`);
    if (what === 'template') assert.equal(suite.executor_id, '__deferred__');
  }
});

// ── the test check ──────────────────────────────────────────────────────────────

interface CheckCase {
  name: string;
  otherEngine: boolean;
  /** The project's setting; undefined = left at its default (yes). */
  sameEngineAutoLock?: boolean;
  authorOffline?: boolean;
  verdict?: 'approve' | 'reject';
  want: { reviewed: boolean; sameEngine?: boolean; locked: boolean; ownerAsked: boolean };
}
const CHECK_CASES: CheckCase[] = [
  { name: 'another engine agrees', otherEngine: true, verdict: 'approve', want: { reviewed: true, sameEngine: false, locked: true, ownerAsked: false } },
  { name: 'another engine disagrees', otherEngine: true, verdict: 'reject', want: { reviewed: true, sameEngine: false, locked: false, ownerAsked: true } },
  { name: 'only the same engine, project default', otherEngine: false, verdict: 'approve', want: { reviewed: true, sameEngine: true, locked: true, ownerAsked: false } },
  { name: 'only the same engine, project says no auto-lock', otherEngine: false, sameEngineAutoLock: false, verdict: 'approve', want: { reviewed: true, sameEngine: true, locked: false, ownerAsked: true } },
  { name: 'only the same engine, which disagrees', otherEngine: false, verdict: 'reject', want: { reviewed: true, sameEngine: true, locked: false, ownerAsked: true } },
  { name: 'nobody to review', otherEngine: false, authorOffline: true, want: { reviewed: false, locked: false, ownerAsked: true } },
];
for (const k of CHECK_CASES) {
  test(`test check: ${k.name} → ${k.want.locked ? 'locked' : 'the owner is asked'}`, async () => {
    const repo = tmpRepo();
    const projectId = project(repo);
    if (k.sameEngineAutoLock !== undefined) saveCheckSettings(projectId, { sameEngineAutoLock: k.sameEngineAutoLock });
    const p = await started({}, { repo, projectId });
    const other = k.otherEngine ? cartridge(repo, 'codex') : '';
    if (k.authorOffline) db.prepare(`UPDATE agents SET status = 'offline' WHERE id = ?`).run(p.agent);
    const before = sentTo(p.agent).length;
    await submitTests(p.pilotId, repo);

    // Whatever comes next, the author's submission alone locked nothing and asked for no approval.
    let c = getContract(p.pilotId)!;
    if (k.want.reviewed) {
      assert.equal(c.status, 'review', 'locked on the word of the session that wrote the tests');
      assert.equal(c.approval, null, 'an approval was requested before the reviewer answered');
      assert.equal(c.testReview, null);
      const req = reviewRequest(p.pilotId);
      assert.ok(req, 'no test-review request was sent');
      const reviewer = k.otherEngine ? other : p.agent;
      assert.equal(req!.agentId, reviewer, 'the wrong cartridge reviews');
      const sent = sentTo(reviewer).slice(k.otherEngine ? 0 : before);
      const prompt = sent.find((t) => t.includes(`test-review request ${req!.id}`));
      assert.ok(prompt, 'the reviewer did not receive the request');
      for (const cr of c.criteria) assert.ok(prompt!.includes(cr.id) && prompt!.includes(cr.expect), `the review prompt lacks ${cr.id}`);
      for (const t of c.draftTests) for (const f of t.files) assert.ok(prompt!.includes(f.path), `the review prompt lacks ${f.path}`);
      // The author's own cartridge reviews in a FRESH session: /clear goes out before the request.
      if (!k.otherEngine) assert.ok(sent.indexOf('/clear') >= 0 && sent.indexOf('/clear') < sent.indexOf(prompt!), 'no /clear before the same-cartridge review');
      else assert.ok(!sentTo(reviewer).includes('/clear'));

      const bad = await submit(req!.id, { verdict: 'maybe', note: 'x' });
      assert.equal(bad.status, 422);
      assert.equal(getContract(p.pilotId)!.status, 'review');
      const r = await answerReview(p.pilotId, k.verdict!, k.verdict === 'reject' ? 'AC-2 only checks that a total exists, not 19.75.' : undefined);
      assert.equal(r.status, 200, JSON.stringify(r.json));
    } else {
      assert.equal(reviewRequest(p.pilotId), undefined, 'a review was requested with nobody to review');
    }

    c = getContract(p.pilotId)!;
    assert.equal(c.status, k.want.locked ? 'locked' : 'review', `contract is ${c.status}`);
    if (k.want.reviewed) {
      const agent = db.prepare('SELECT agent_type, repo_name FROM agents WHERE id = ?').get(k.otherEngine ? other : p.agent) as { agent_type: string; repo_name: string };
      assert.deepEqual(Object.keys(c.testReview!).sort(), ['at', 'engine', 'note', 'reviewerAgentId', 'reviewerName', 'sameEngine', 'verdict']);
      assert.equal(c.testReview!.reviewerAgentId, k.otherEngine ? other : p.agent);
      assert.equal(c.testReview!.engine, agent.agent_type);
      assert.equal(c.testReview!.sameEngine, k.want.sameEngine);
      assert.equal(c.testReview!.verdict, k.verdict);
      assert.ok(c.testReview!.reviewerName.includes(agent.repo_name));
      assert.ok(c.testReview!.note.length > 10 && !Number.isNaN(Date.parse(c.testReview!.at)));
      // The ledger reads the same record, and the pilot's view carries it for the dashboard.
      assert.deepEqual(testReviewOf(c as unknown as Record<string, unknown>), c.testReview);
      const view = await call('GET', `/api/goal-pilots/${p.pilotId}`);
      assert.deepEqual(view.json.acceptance.testReview, c.testReview);
    } else {
      assert.equal(c.testReview, null);
    }
    assert.equal(noticed(p.pilotId, 'tests-ready').length, k.want.ownerAsked ? 1 : 0, 'who was asked');
    if (k.want.ownerAsked) {
      assert.equal(c.approval, null, 'asked the owner and approved for them');
      assert.equal(stagesOf(p.pilotId).find((s) => s.kind === 'acceptance')!.status, 'review');
      // The sweep comes round again: it neither asks twice nor sends a second review.
      const requests = requestsOf(p.pilotId).length;
      advancePilot(p.pilotId); advancePilot(p.pilotId);
      await settleAcceptanceForTests();
      assert.equal(noticed(p.pilotId, 'tests-ready').length, 1);
      assert.equal(requestsOf(p.pilotId).length, requests);
      // …and the owner's own approval still locks them.
      const ok = await post(`/api/goal-pilots/${p.pilotId}/acceptance/approve`, {});
      assert.equal(ok.status, 200, JSON.stringify(ok.json));
      await settleAcceptanceForTests();
      assert.equal(getContract(p.pilotId)!.status, 'locked');
    }
  });
}

test('test check: hands-on reviews the tests themselves; an explicit pipeline locks as it did', async () => {
  assert.ok((PILOT_REQUEST_KINDS as readonly string[]).includes('test-review'));
  const hands = await started({ involvement: 'hands-on' });
  cartridge(hands.repo, 'codex');
  await submitTests(hands.pilotId, hands.repo);
  assert.equal(reviewRequest(hands.pilotId), undefined);
  assert.equal(getContract(hands.pilotId)!.status, 'review');
  assert.equal(noticed(hands.pilotId, 'tests-ready').length, 1);

  const slow = await started({ lane: 'pipeline', size: 'large' });
  cartridge(slow.repo, 'codex');
  await submitTests(slow.pilotId, slow.repo);
  assert.equal(reviewRequest(slow.pilotId), undefined);
  assert.equal(getContract(slow.pilotId)!.status, 'locked');
});

test('test check: a reviewer that goes quiet hands the decision to the owner', async () => {
  const p = await started();
  cartridge(p.repo, 'codex');
  await submitTests(p.pilotId, p.repo);
  const req = reviewRequest(p.pilotId)!;
  db.prepare(`UPDATE goal_pilot_requests SET status = 'failed', error = 'the reviewer finished without answering', completed_at = ? WHERE id = ?`).run(new Date().toISOString(), req.id);
  advancePilot(p.pilotId); advancePilot(p.pilotId);
  await settleAcceptanceForTests();
  assert.equal(getContract(p.pilotId)!.status, 'review');
  assert.equal(noticed(p.pilotId, 'tests-ready').length, 1);
  assert.equal(requestsOf(p.pilotId).filter((r) => r.kind === 'test-review').length, 1, 'the review was asked again by itself');
});

// REQUESTED (2026-12-16): the owner approved the tests while the check still waited in the queue. The
// check was sent anyway, could record nothing against locked tests, and its queue item kept the
// cartridge "busy" — Build to green waited on it for good. Every way the draft stops waiting for the
// check drops the check: approving, asking for changes, skipping the tests.
test('test check: once the draft is no longer waiting for it, a pending check is dropped — however that happened', async () => {
  const WAYS: { name: string; act: (p: { pilotId: string }) => Promise<{ status: number; json: any }> }[] = [
    { name: 'the owner approves', act: (p) => post(`/api/goal-pilots/${p.pilotId}/acceptance/approve`, {}) },
    { name: 'the owner asks for changes', act: (p) => post(`/api/goal-pilots/${p.pilotId}/acceptance/changes`, { feedback: 'AC-1 must assert the exact total.' }) },
    { name: 'the owner skips the tests', act: (p) => post(`/api/goal-pilots/${p.pilotId}/stages/${stagesOf(p.pilotId).find((s) => s.kind === 'acceptance')!.id}/skip`, {}) },
  ];
  for (const way of WAYS) {
    const p = await started();
    cartridge(p.repo, 'codex');
    await submitTests(p.pilotId, p.repo);
    const req = reviewRequest(p.pilotId)!;
    assert.equal(req.status, 'pending', way.name);
    const r = await way.act(p);
    assert.ok(r.status < 300, `${way.name}: ${JSON.stringify(r.json)}`);
    await settleAcceptanceForTests();
    assert.notEqual(getContract(p.pilotId)!.status, 'review', way.name);
    assert.equal(requestsOf(p.pilotId).find((x) => x.id === req.id)!.status, 'superseded', `${way.name}: the check is still pending`);
    // Its verdict, arriving late, records nothing and says so.
    const late = await submit(req.id, { verdict: 'approve', note: 'Each test asserts the exact value.' });
    assert.ok(late.status >= 400, way.name);
  }
});

// ── build to green ──────────────────────────────────────────────────────────────

test('build to green: the stage is told the criteria and the locked tests, and is one build + suite run', async () => {
  const p = await building();
  const stage = buildStage(p.pilotId);
  assert.equal(stage.template, FAST_LANE_TEMPLATE);
  assert.equal(stage.attempts, 1);
  assert.deepEqual(stagesOf(p.pilotId).map((s) => s.kind), ['acceptance', 'workflow']);
  assert.deepEqual(stepsOf(stage.runId).map((s) => s.executor_type), ['claude-code', 'suite']);
  const ctx = (db.prepare('SELECT initial_context FROM workflows WHERE id = ?').get(stage.runId) as { initial_context: string }).initial_context;
  const c = getContract(p.pilotId)!;
  for (const cr of c.criteria) assert.ok(ctx.includes(cr.text) && ctx.includes(cr.expect), `the build context lacks ${cr.id}`);
  for (const t of c.tests) {
    assert.ok(ctx.includes(t.command), `the build context lacks ${t.criterionId}'s command`);
    for (const f of t.files) assert.ok(ctx.includes(f.path), `the build context lacks ${f.path}`);
  }
});

test('build to green: no pass count short of all completes the stage; it is re-dispatched with the failing output, 3 attempts in all', async () => {
  assert.equal(FAST_LANE_MAX_ATTEMPTS, 3);
  const p = await building();
  const runs: string[] = [buildStage(p.pilotId).runId];
  // Every pass count below "all": 0 of 2, then 1 of 2.
  const PASSING: string[][] = [[], ['AC-1']];
  for (let attempt = 1; attempt <= PASSING.length; attempt++) {
    implement(p.repo, ...PASSING[attempt - 1]);
    await runFinished(p.pilotId);
    const stage = buildStage(p.pilotId);
    assert.equal(getPilot(p.pilotId)!.phase, 'running', `after attempt ${attempt}`);
    assert.equal(stage.status, 'running', `attempt ${attempt} (${PASSING[attempt - 1].length}/2 passing) ended the stage as ${stage.status}`);
    assert.equal(stage.attempts, attempt + 1);
    assert.ok(!runs.includes(stage.runId), 'no new run was launched');
    runs.push(stage.runId);
    const ctx = (db.prepare('SELECT initial_context FROM workflows WHERE id = ?').get(stage.runId) as { initial_context: string }).initial_context;
    const failing = ['AC-1', 'AC-2'].filter((id) => !PASSING[attempt - 1].includes(id));
    assert.ok(ctx.includes(`attempt ${attempt + 1} of 3`), 'the retry does not say which attempt it is');
    for (const id of failing) assert.ok(ctx.includes(`${id}: expected ${JSON.stringify(EXPECTED[id])}`), `the retry lacks ${id}'s failing output`);
    // The run's own suite spends from the same three.
    assert.equal(stepsOf(stage.runId).find((s) => s.executor_type === 'suite')!.cfg.maxRetries, 3 - (attempt + 1));
  }
  // Attempt 3 still red: the person, not a fourth try.
  await runFinished(p.pilotId);
  let stage = buildStage(p.pilotId);
  let pilot = getPilot(p.pilotId)!;
  assert.equal(pilot.phase, 'paused');
  assert.match(pilot.attention, /3 attempts/);
  assert.match(pilot.attention, /AC-2/);
  assert.notEqual(stage.status, 'completed');
  assert.equal(stage.attempts, 3);
  assert.equal(runs.length, 3);
  assert.equal(noticed(p.pilotId, 'paused').length, 1);
  const view = await call('GET', `/api/goal-pilots/${p.pilotId}`);
  assert.equal(view.json.stages.find((s: any) => s.kind === 'workflow').attempts, 3);
  assert.equal(view.json.stages.find((s: any) => s.kind === 'workflow').maxAttempts, 3);
  assert.equal(view.json.lane, 'fast');

  // The person sends it round again: a new budget, and green finishes it.
  const retry = await post(`/api/goal-pilots/${p.pilotId}/stages/${stage.id}/retry`, {});
  assert.equal(retry.status, 200, JSON.stringify(retry.json));
  stage = buildStage(p.pilotId);
  assert.equal(stage.status, 'running');
  assert.equal(stage.attempts, 1);
  implement(p.repo, 'AC-1', 'AC-2');
  await runFinished(p.pilotId);
  stage = buildStage(p.pilotId);
  pilot = getPilot(p.pilotId)!;
  assert.equal(stage.status, 'completed');
  assert.equal(pilot.phase, 'completed');
});

test('build to green: attempts spent inside the run\'s suite count against the same three', async () => {
  for (const k of [{ suiteRetries: 2, then: 'paused' }, { suiteRetries: 1, then: 'running' }]) {
    const p = await building();
    await runFinished(p.pilotId, k.suiteRetries);
    const stage = buildStage(p.pilotId);
    assert.equal(getPilot(p.pilotId)!.phase, k.then, `${k.suiteRetries} suite retries`);
    assert.equal(stage.attempts, k.then === 'paused' ? 3 : 3, `${k.suiteRetries} suite retries: attempts`);
    if (k.then === 'running') assert.equal(stepsOf(stage.runId).find((s) => s.executor_type === 'suite')!.cfg.maxRetries, 0);
  }
});

test('build to green: green on the first attempt completes; an explicit pipeline stage still completes at any pass count', async () => {
  const p = await building();
  implement(p.repo, 'AC-1', 'AC-2');
  await runFinished(p.pilotId);
  assert.equal(buildStage(p.pilotId).status, 'completed');
  assert.equal(buildStage(p.pilotId).attempts, 1);
  assert.equal(getPilot(p.pilotId)!.phase, 'completed');

  const slow = await building({ lane: 'pipeline', size: 'large' });
  assert.equal(buildStage(slow.pilotId).template, 'Feature Validation');
  await runFinished(slow.pilotId);
  assert.equal(buildStage(slow.pilotId).status, 'completed', 'an explicit pipeline stage no longer completes with tests failing');
  assert.match(buildStage(slow.pilotId).resultSummary, /0\/2 criteria passing/);
});
