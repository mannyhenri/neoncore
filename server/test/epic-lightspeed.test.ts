import './helpers/isolated-db.ts';
/**
 * LIGHTSPEED — run a whole epic in one go (lib/epic-lightspeed.ts).
 *
 * SCOPE (what "all" means here, derived from the code and held in LIGHTSPEED_STOPS):
 *   · every place a feature of an epic run stops for a person, or runs QA / tester delivery by
 *     itself, has a case below that drives a real pilot to that place and shows what Lightspeed
 *     does there;                                                          (LIGHTSPEED_STOPS, 9)
 *   · every hard stop still stops the epic and the epic's note says why;   (LIGHTSPEED_HARD_STOPS, 4)
 *   · the whole run: ONE criteria request for the epic, one approval, then every feature in roadmap
 *     order with no person step, and the records rewards count from are the usual ones;
 *   · "Start epic" is untouched.
 *
 * The sweep is what moves a running epic on (lib/epic-run.ts advanceEpic); these tests call
 * advanceLightspeed where the sweep would.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { Server } from 'node:http';
import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import goalPilotsRouter from '../src/routes/goal-pilots.ts';
import { createFeature } from '../src/routes/goals.ts';
import { createEpic, planFeature, chartOf } from '../src/lib/roadmap.ts';
import { startEpic, advanceEpic } from '../src/lib/epic-run.ts';
import { getPilot, stagesOf, requestsOf, activePilotForGoal, pilotsForGoal, laneOf, featureOwnCriteria } from '../src/lib/goal-pilot.ts';
import { advancePilot, stopGoalPilotRunner, setDeliveryGate } from '../src/lib/goal-pilot-runner.ts';
import { getContract, updateContract } from '../src/lib/acceptance-contract.ts';
import { settleAcceptanceForTests } from '../src/lib/acceptance-runner.ts';
import { getImport, submitImport, applyImport } from '../src/lib/project-import.ts';
import { currentMockup } from '../src/lib/mockups.ts';
import { gateOf, openGate } from '../src/lib/qa/delivery-gate-store.ts';
import { heldForEpic } from '../src/lib/tester/epic-gate.ts';
import { rewardCounts } from '../src/lib/project-rewards.ts';
import { storedGoalReport } from '../src/lib/goal-pilot-report.ts';
import { runStandardTemplateSeed } from '../src/lib/templates/index.ts';
import { ensureReportStepOnTemplates } from '../src/lib/workflow-report.ts';
import { clearChannels } from '../src/lib/channels.ts';
import {
  LIGHTSPEED_STOPS, LIGHTSPEED_HARD_STOPS, startLightspeed, advanceLightspeed, isLightspeed, clearLightspeed, skipsFeatureQa,
} from '../src/lib/epic-lightspeed.ts';

const io = installStubIO();
const app = express();
app.use(express.json());
app.use('/api/goal-pilots', goalPilotsRouter);
let server!: Server;
const base = await new Promise<string>((resolve) => {
  server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`));
});
after(() => { server.close(); stopGoalPilotRunner(); clearChannels(); });

async function post(route: string, body: unknown = {}): Promise<{ status: number; json: any }> {
  const res = await fetch(`${base}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json };
}

runStandardTemplateSeed(db);
ensureReportStepOnTemplates(db);

// The wiring the patch puts in lib/qa/delivery-gate.ts, around a gate that would hold EVERY feature.
const heldByQa: string[] = [];
setDeliveryGate((pilotId) => !skipsFeatureQa(pilotId) && (heldByQa.push(pilotId), true));

const NODE = JSON.stringify(process.execPath);
const ISO = () => new Date().toISOString();
let n = 0;

function cartridge(repo: string, type = 'claude'): string {
  const id = `ls-agent-${++n}`;
  db.prepare(`INSERT INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, session_id, agent_type)
              VALUES (?, ?, ?, ?, ?, 'idle', ?, ?, ?)`)
    .run(id, `me/${path.basename(repo)}`, os.hostname(), repo, path.basename(repo), ISO(), `s-${id}`, type);
  io.connect(id);
  return id;
}

const AC = 'AC-1: When an owner saves an expense of 12.50, the system shall list it. Expected: save 12.50 → the list shows 12.50';

/** A project in its own repo, an epic, its features one after another, a planner and a second engine to review the tests. */
function epicOf(names: string[], opts: { criteria?: boolean | string; size?: string } = {}) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-repo-'));
  const projectId = randomUUID();
  db.prepare(`INSERT INTO projects (id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,?,'',?,'#fff',?,?)`)
    .run(projectId, `Project ${++n}`, repo, ISO(), ISO());
  const planner = cartridge(repo);
  cartridge(repo, 'codex');
  const { id: epicId } = createEpic(projectId, { name: `Get paid ${n}`, outcome: 'Invoices are paid on time' });
  const features: string[] = [];
  for (const name of names) {
    const g = createFeature({ projectId, name, description: `${name} for the owner` });
    planFeature(g, { epicId, dependsOn: features.length ? [features[features.length - 1]] : [] });
    if (opts.criteria !== false) db.prepare('UPDATE goals SET acceptance_criteria = ? WHERE id = ?').run(typeof opts.criteria === 'string' ? opts.criteria : AC, g);
    if (opts.size) db.prepare('UPDATE goals SET documented_scope = ? WHERE id = ?').run(JSON.stringify({ size: opts.size }), g);
    features.push(g);
  }
  return { repo, projectId, planner, epicId, features };
}
const run = (e: { projectId: string; epicId: string }) => chartOf(e.projectId)!.epics.find((x) => x.id === e.epicId)!.run;
const pilotOf = (goalId: string) => activePilotForGoal(goalId)!;
const rid = (pilotId: string) => getPilot(pilotId)!.currentRequestId;
const submit = (requestId: string, result: unknown) => post(`/api/goal-pilots/requests/${requestId}/submit`, { result });

const TESTED = { text: 'When an owner saves an expense of 12.50, the system shall list it.', expect: 'save 12.50 → the list shows 12.50', verify: 'test', onScreen: true };
const CHECKED = { text: 'When an owner opens the help page, the system shall explain the export.', expect: 'open Help → a paragraph on the export', verify: 'checklist', onScreen: true };

/** The planner's scope answer: complete, with these criteria. */
async function scoped(pilotId: string, more: Record<string, unknown> = {}, criteria: unknown[] = [TESTED]) {
  const r = await submit(rid(pilotId), { status: 'complete', size: 'small', brief: { promise: 'The owner sees what was spent', summary: 'Expenses next to income.' }, criteria, ...more });
  assert.equal(r.status, 200, JSON.stringify(r.json));
}

// Each feature keeps its own files, so one repo holds a whole epic.
function writeTest(repo: string, pilotId: string) {
  const key = pilotId.slice(0, 8);
  const rel = `acceptance/${key}-ac-1.check.mjs`;
  fs.mkdirSync(path.join(repo, 'acceptance'), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), [
    "import fs from 'node:fs';",
    `let got = null; try { got = JSON.parse(fs.readFileSync('feature-${key}.json', 'utf8')).done; } catch {}`,
    "if (got !== true) { console.log('AC-1: expected the list to show 12.50, got', JSON.stringify(got)); process.exit(1); }",
    "console.log('AC-1: ok');",
  ].join('\n'));
  return { criterionId: 'AC-1', files: [rel], command: `${NODE} ${rel}` };
}
const implement = (repo: string, pilotId: string) => fs.writeFileSync(path.join(repo, `feature-${pilotId.slice(0, 8)}.json`), JSON.stringify({ done: true }));
const buildStage = (pilotId: string) => stagesOf(pilotId).find((s) => s.kind === 'workflow')!;

/** The tests are written and the other engine approves them: locked on a red baseline, the build launched. */
async function locked(repo: string, pilotId: string) {
  const r = await submit(getContract(pilotId)!.requestId, { tests: [writeTest(repo, pilotId)] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  await settleAcceptanceForTests();
  const review = requestsOf(pilotId).find((x) => x.kind === 'test-review');
  if (review) {
    assert.equal((await submit(review.id, { verdict: 'approve', note: 'The test asserts the exact value its criterion states.' })).status, 200);
    await settleAcceptanceForTests();
  }
  assert.equal(getContract(pilotId)!.status, 'locked', getContract(pilotId)!.waitReason);
  assert.equal(buildStage(pilotId).status, 'running', buildStage(pilotId).waitReason);
}
async function runFinished(pilotId: string) {
  const t = ISO();
  const runId = buildStage(pilotId).runId;
  db.prepare(`UPDATE workflow_steps SET status = 'completed', result = 'Done: the step', completed_at = ? WHERE workflow_id = ?`).run(t, runId);
  db.prepare(`UPDATE workflows SET status = 'completed', completed_at = ? WHERE id = ?`).run(t, runId);
  advancePilot(pilotId);
  await settleAcceptanceForTests();
}

/** A Lightspeed epic whose first feature's pilot is out for scoping. */
function lightspeed(opts: Parameters<typeof epicOf>[1] = {}) {
  const e = epicOf(['Send invoice', 'Reminders'], opts);
  const out = startLightspeed(e.epicId, e.planner);
  assert.equal(out.started, e.features[0], out.note);
  return { ...e, pilotId: pilotOf(e.features[0]).id };
}
/** …scoped, and moved on by the sweep: accepted and started with nobody asked. */
async function started(more: Record<string, unknown> = {}, criteria: unknown[] = [TESTED], opts: Parameters<typeof epicOf>[1] = {}) {
  const e = lightspeed(opts);
  await scoped(e.pilotId, more, criteria);
  advanceLightspeed(e.epicId);
  return e;
}

// ── every stop of a feature in an epic run ──────────────────────────────────────

const STOP_CASES: Record<string, () => Promise<void>> = {
  /** Questions are asked only when the scope is unclear; then the epic says the run needs the person. */
  'scope-questions': async () => {
    const e = lightspeed();
    const p = getPilot(e.pilotId)!;
    assert.equal(laneOf(p), 'fast');
    assert.equal(p.intake.lightspeed, e.epicId);
    const r = await submit(rid(e.pilotId), { status: 'questions', questions: [{ id: 'cur', text: 'Which currency are expenses in?', options: ['USD', 'Per expense'] }] });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(getPilot(e.pilotId)!.phase, 'clarifying');
    assert.equal(advanceLightspeed(e.epicId), null);
    assert.match(run(e).note, /^Lightspeed · Needs you — Send invoice: .*1 question/);
    assert.equal(run(e).running, true);
    assert.equal(activePilotForGoal(e.features[1]), null, 'the next feature started past an unanswered question');
  },
  /** The proposed plan is accepted by NeonCore. */
  'plan-acceptance': async () => {
    const e = lightspeed();
    await scoped(e.pilotId);
    assert.equal(getPilot(e.pilotId)!.phase, 'proposed');
    advanceLightspeed(e.epicId);
    const p = getPilot(e.pilotId)!;
    assert.ok(p.planAcceptedAt, 'the plan was not accepted');
    assert.notEqual(p.phase, 'proposed');
  },
  /** …and started in the project's repos. */
  'start': async () => {
    const e = await started();
    const p = getPilot(e.pilotId)!;
    assert.equal(p.phase, 'running', p.attention);
    assert.deepEqual(p.staffing?.repos.map((r) => r.repoPath), [e.repo]);
    assert.ok(stagesOf(e.pilotId).length > 0, 'no stage rows');
    assert.match(run(e).note, /^Lightspeed · Running: Send invoice/);
  },
  /** A screen with no mockup: built without a blueprint. A mockup the person asked for is still waited for. */
  'mockup': async () => {
    const e = await started({ size: 'medium', screen: true }, [TESTED], { size: 'medium' });
    assert.equal(currentMockup(e.features[0])?.status, 'skipped');
    assert.equal(getPilot(e.pilotId)!.phase, 'running', getPilot(e.pilotId)!.attention);

    const w = lightspeed({ size: 'medium' });
    await scoped(w.pilotId, { size: 'medium', screen: true });
    db.prepare("INSERT INTO mockups (id, goal_id, project_id, status, created_at) VALUES (?, ?, ?, 'ready', ?)").run(randomUUID(), w.features[0], w.projectId, ISO());
    assert.equal(advanceLightspeed(w.epicId), null);
    assert.equal(getPilot(w.pilotId)!.phase, 'staffing');
    assert.equal(currentMockup(w.features[0])?.status, 'ready', 'a mockup waiting for review was thrown away');
    assert.match(run(w).note, /^Lightspeed · Needs you — Send invoice: .*mockup is waiting for your review/);
  },
  /** The tests lock on their red baseline once the other engine approved them — the fast lane's own check, reused. */
  'test-approval': async () => {
    const e = await started();
    await locked(e.repo, e.pilotId);
    assert.ok(!getContract(e.pilotId)!.waitReason, 'the person was asked to review the tests');
  },
  /** A checklist the reviewer found met is confirmed; one found not met waits for the person. */
  'checklist': async () => {
    const reviewed = async (v: 'met' | 'not-met') => {
      const e = await started({}, [TESTED, CHECKED], { criteria: `${AC}\nAC-2: ${CHECKED.text} Expected: ${CHECKED.expect}` });
      await locked(e.repo, e.pilotId);
      implement(e.repo, e.pilotId);
      await runFinished(e.pilotId);
      const review = stagesOf(e.pilotId).find((s) => s.kind === 'review')!;
      assert.equal(review.status, 'running', review.waitReason);
      const r = await submit(review.requestId, { verdicts: [{ criterionId: 'AC-2', verdict: 'met', evidence: 'Opened Help and read the page.' }] });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.equal(stagesOf(e.pilotId).find((s) => s.kind === 'review')!.status, 'review');
      // A "not met" first gets the next tier's build and a second review (lib/feature-tiers.ts); what
      // reaches the person is the verdict that is still "not met" after it — written here as it would stand.
      const c = getContract(e.pilotId)!;
      if (v === 'not-met') updateContract(c.id, { checklist: { ...c.checklist!, verdicts: [{ criterionId: 'AC-2', verdict: 'not-met', evidence: 'The page has no paragraph on the export.' }] } });
      advanceLightspeed(e.epicId);
      await settleAcceptanceForTests();
      return e;
    };
    const met = await reviewed('met');
    const stage = stagesOf(met.pilotId).find((s) => s.kind === 'review')!;
    assert.equal(stage.status, 'completed');
    assert.match(stage.resultSummary, /accepted by Lightspeed/);
    assert.doesNotMatch(stage.resultSummary, /confirmed by you/);
    assert.equal(getPilot(met.pilotId)!.phase, 'completed');

    const not = await reviewed('not-met');
    assert.equal(stagesOf(not.pilotId).find((s) => s.kind === 'review')!.status, 'review');
    assert.equal(getPilot(not.pilotId)!.phase, 'running');
    assert.match(run(not).note, /^Lightspeed · Needs you — Send invoice: .*AC-2 not met/);
  },
  /** No QA gate per feature: the epic's QA run is the one that counts. */
  'feature-qa': async () => {
    const e = await started();
    assert.equal(skipsFeatureQa(e.pilotId), true);
    openGate(e.features[0], e.pilotId, '', 'testing');
    assert.equal(skipsFeatureQa(e.pilotId), true);
    assert.equal(gateOf(e.features[0]), null, 'a gate row was left on a Lightspeed feature');
    await locked(e.repo, e.pilotId);
    implement(e.repo, e.pilotId);
    await runFinished(e.pilotId);
    assert.equal(getPilot(e.pilotId)!.phase, 'completed');
    assert.ok(!heldByQa.includes(e.pilotId), 'the feature was held for its own QA run');
    assert.equal(gateOf(e.features[0]), null);
  },
  /** Testers get the epic, not the feature — the epic hold, reused. */
  'tester-delivery': async () => {
    const e = await started();
    await locked(e.repo, e.pilotId);
    implement(e.repo, e.pilotId);
    await runFinished(e.pilotId);
    assert.equal(getPilot(e.pilotId)!.phase, 'completed');
    assert.equal(heldForEpic(e.features[0]), true);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM tester_briefs WHERE goal_id = ?').get(e.features[0]) as { n: number }).n, 0, 'the feature went to testers by itself');
  },
  /** Nobody marks a feature done for the next one to start. */
  'mark-done': async () => {
    const e = await started();
    await locked(e.repo, e.pilotId);
    implement(e.repo, e.pilotId);
    await runFinished(e.pilotId);
    assert.equal(advanceLightspeed(e.epicId), e.features[1]);
    assert.match(run(e).note, /^Lightspeed · Running: Reminders/);
  },
};

test('scope: the set of stops is the nine the code has, each with what Lightspeed does there', () => {
  assert.equal(LIGHTSPEED_STOPS.length, 9);
  assert.equal(new Set(LIGHTSPEED_STOPS.map((s) => s.key)).size, LIGHTSPEED_STOPS.length);
  assert.deepEqual(LIGHTSPEED_STOPS.map((s) => s.key).sort(), Object.keys(STOP_CASES).sort(), 'a stop has no case, or a case no stop');
  for (const s of LIGHTSPEED_STOPS) {
    assert.match(s.where, /\.ts\b/, `${s.key}: no place in the code`);
    assert.ok(['auto', 'skipped', 'reused', 'stop'].includes(s.does), `${s.key}: does "${s.does}"`);
    assert.ok(s.rule.length > 20, `${s.key}: no rule`);
  }
});
for (const s of LIGHTSPEED_STOPS) {
  test(`stop · ${s.key} (${s.does}): ${s.rule}`, async () => { await STOP_CASES[s.key](); });
}

// ── hard stops ──────────────────────────────────────────────────────────────────

const HARD_CASES: Record<string, () => Promise<void>> = {
  'unclear-scope': STOP_CASES['scope-questions'],
  'missing-cartridge': async () => {
    const e = epicOf(['Send invoice']);
    startLightspeed(e.epicId, e.planner);
    const p = pilotOf(e.features[0]);
    db.prepare("UPDATE goal_pilots SET phase = 'cancelled' WHERE id = ?").run(p.id);
    db.prepare("UPDATE epics SET run_agent = 'gone-cartridge' WHERE id = ?").run(e.epicId);
    assert.equal(advanceLightspeed(e.epicId), null);
    assert.equal(run(e).running, false);
    assert.match(run(e).note, /^Lightspeed · Stopped: the planner cartridge no longer exists/);
  },
  'tampered-tests': async () => {
    const e = await started();
    await locked(e.repo, e.pilotId);
    implement(e.repo, e.pilotId);
    fs.appendFileSync(path.join(e.repo, `acceptance/${e.pilotId.slice(0, 8)}-ac-1.check.mjs`), '\nprocess.exit(0);');
    await runFinished(e.pilotId);
    assert.equal(getPilot(e.pilotId)!.phase, 'paused');
    assert.equal(advanceLightspeed(e.epicId), null);
    assert.match(run(e).note, /^Lightspeed · Needs you — Send invoice: .*changed locked acceptance tests/);
    assert.equal(activePilotForGoal(e.features[1]), null, 'the next feature started past tampered tests');
  },
  'red-after-cap': async () => {
    const e = await started();
    await locked(e.repo, e.pilotId);
    for (let attempt = 1; attempt <= 3; attempt++) await runFinished(e.pilotId);   // never implemented: red every time
    assert.equal(getPilot(e.pilotId)!.phase, 'paused');
    assert.equal(advanceLightspeed(e.epicId), null);
    assert.match(run(e).note, /^Lightspeed · Needs you — Send invoice: .*3 attempts/);
    assert.equal(run(e).running, true);
    assert.equal(activePilotForGoal(e.features[1]), null, 'the next feature started past a red build');
  },
};

test('hard stops: the four that still stop a Lightspeed epic each have a case', () => {
  assert.deepEqual([...LIGHTSPEED_HARD_STOPS].map((s) => s.key).sort(), Object.keys(HARD_CASES).sort());
});
for (const s of LIGHTSPEED_HARD_STOPS) {
  test(`hard stop · ${s.key}: the epic stops and its note says why`, async () => { await HARD_CASES[s.key](); });
}

// ── the whole run ───────────────────────────────────────────────────────────────

test('the whole epic: ONE criteria request, one approval, then every feature in order with no person step — counted as usual', async () => {
  const names = ['Send invoice', 'Reminders', 'Late fees'];
  const e = epicOf(names, { criteria: false });
  const sent: { agent: string; prompt: string }[] = [];
  const out = startLightspeed(e.epicId, e.planner, (agent, prompt) => { sent.push({ agent, prompt }); return { ok: true, queued: false }; });

  // 1. the criteria of the whole epic, in one request, before anything is built
  assert.equal(out.started, null);
  assert.equal(sent.length, 1, 'not exactly one criteria request');
  assert.equal(sent[0].agent, e.planner);
  assert.match(sent[0].prompt, /^\[NeonCore project import request /);
  assert.match(sent[0].prompt, /LIGHTSPEED/);
  for (const name of names) assert.ok(sent[0].prompt.includes(name), `the request does not name "${name}"`);
  assert.equal(isLightspeed(e.epicId), true);
  assert.equal(run(e).running, true);
  assert.match(run(e).note, /^Lightspeed · Writing the criteria for 3 features/);
  assert.equal(advanceLightspeed(e.epicId), null);
  assert.equal(pilotsForGoal(e.features[0]).length, 0, 'a feature started before its criteria were written');

  const importId = (db.prepare('SELECT import_id FROM epic_lightspeed WHERE epic_id = ?').get(e.epicId) as { import_id: string }).import_id;
  assert.equal(getImport(importId)!.status, 'pending');
  submitImport(importId, { message: 'criteria for 3 features', plan: { features: names.map((name) => ({
    name, epic: chartOf(e.projectId)!.epics[0].name, size: 'small', workType: 'feature',
    criteria: [{ text: `When an owner uses ${name}, the system shall record it.`, expect: `use ${name} → it is recorded` }],
  })) } });
  assert.equal(advanceLightspeed(e.epicId), null);
  assert.match(run(e).note, /^Lightspeed · Needs you: .*approve/);
  assert.equal(pilotsForGoal(e.features[0]).length, 0, 'a feature started before the criteria were approved');

  // 2. approved once
  applyImport(importId, { updates: names });
  for (const g of e.features) assert.ok(featureOwnCriteria(g).length > 0, 'a feature still has no criteria');

  // 3. every feature, in roadmap order, with nothing done by a person
  for (let i = 0; i < names.length; i++) {
    assert.equal(advanceLightspeed(e.epicId), e.features[i], `feature ${i + 1} did not start: ${run(e).note}`);
    const pilotId = pilotOf(e.features[i]).id;
    assert.equal(advanceLightspeed(e.epicId), null, 'two features at once');
    await scoped(pilotId);
    advanceLightspeed(e.epicId);
    assert.equal(getPilot(pilotId)!.phase, 'running', getPilot(pilotId)!.attention);
    await locked(e.repo, pilotId);
    implement(e.repo, pilotId);
    await runFinished(pilotId);
    assert.equal(getPilot(pilotId)!.phase, 'completed', getPilot(pilotId)!.attention);
    assert.equal(storedGoalReport(pilotId)?.status, 'SUCCESS');
  }

  // 4. finished: what the epic's QA run, the testers' version and the rewards read
  assert.equal(advanceLightspeed(e.epicId), null);
  assert.equal(run(e).running, false);
  assert.match(run(e).note, /^Lightspeed · Finished: every feature delivered/);
  const epic = chartOf(e.projectId)!.epics.find((x) => x.id === e.epicId)!;
  assert.deepEqual(epic.progress, { done: 3, total: 3 });
  assert.deepEqual(heldByQa.filter((id) => e.features.some((g) => pilotsForGoal(g).some((p) => p.id === id))), []);
  const counts = rewardCounts(e.projectId)!;
  assert.deepEqual([counts.features, counts.epics, counts.clean, counts.streak], [3, 1, 3, 3]);
});

test('a criteria request that fails stops the epic and says so; features that have criteria need no request', () => {
  const e = epicOf(['Send invoice'], { criteria: false });
  assert.throws(() => startLightspeed(e.epicId, e.planner, () => ({ ok: false, error: 'the cartridge is offline', status: 409 })), /offline/);
  assert.equal(run(e).running, false);

  const has = epicOf(['Send invoice']);
  const sent: string[] = [];
  const out = startLightspeed(has.epicId, has.planner, (_a, prompt) => { sent.push(prompt); return { ok: true, queued: false }; });
  assert.equal(sent.length, 0);
  assert.equal(out.started, has.features[0]);
});

test('Lightspeed refuses what Start epic refuses', () => {
  const e = epicOf([]);
  assert.throws(() => startLightspeed('nope', e.planner), /epic not found/);
  assert.throws(() => startLightspeed(e.epicId, ''), /pick the cartridge/);
  assert.throws(() => startLightspeed(e.epicId, 'gone'), /no longer exists/);
  assert.throws(() => startLightspeed(e.epicId, e.planner), /no features yet/);
});

test('Start epic is untouched: its pilots are not Lightspeed ones, and Lightspeed leaves them alone', async () => {
  const e = epicOf(['Send invoice', 'Reminders']);
  const out = startEpic(e.epicId, e.planner);
  assert.equal(out.started, e.features[0]);
  const p = pilotOf(e.features[0]);
  assert.equal(isLightspeed(e.epicId), false);
  assert.equal(p.intake.lightspeed, undefined);
  assert.equal(p.intake.lane, undefined);
  assert.equal(p.intake.involvement, 'balanced');
  assert.equal(skipsFeatureQa(p.id), false);
  assert.equal(advanceLightspeed(e.epicId), null);
  assert.equal(run(e).note, 'Running: Send invoice');
  assert.equal(advanceEpic(e.epicId), null);
  assert.equal(getPilot(p.id)!.phase, 'scoping', 'a Start epic pilot was moved on');

  // A Lightspeed epic started again the normal way is a normal run from then on.
  const l = lightspeed();
  clearLightspeed(l.epicId);
  assert.equal(isLightspeed(l.epicId), false);
  await scoped(l.pilotId);
  assert.equal(advanceLightspeed(l.epicId), null);
  assert.equal(getPilot(l.pilotId)!.phase, 'proposed');
});
