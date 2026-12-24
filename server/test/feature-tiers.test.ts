/**
 * SIMPLIFY FEATURE RUNS — Small / Medium / Large change the process (NeonCore 2.0 plan).
 *
 * REQUESTED:
 *   - "Add Small / Medium / Large tiers that change the process, not just the number of criteria."
 *   - "Small: about 4–5 agent runs instead of ~18. Medium: about 8–10." Medium is 6 (7 with its mockup):
 *     verifying once took its suite gate out, and that was two of the runs the 8–10 counted.
 *   - "Remove duplicates: write tests once (today it's 2–3 times), verify once (4–5), report once (3)."
 *   - "Keep the CEO and eng plan reviews for Large features only."
 *   - "Keep at every size: server-run locked tests, rejection of an unverified 'done', and merge on done."
 *   - "A failed check moves the feature up a tier, so a feature sized too small can't skip scrutiny."
 *
 * SET-BASED: the agent runs are counted for EVERY tier from the real templates, cloned the way a
 * stage clones them (its skips, the Work Standard Check, the completion report) — not from a list
 * typed into this file.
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
import { pilotSummary } from '../src/routes/goals.ts';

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

/** Steps of a cloned run that send a cartridge a prompt. */
const AGENT_TYPES = new Set(['claude-code', 'quality-gate', 'review-gate', 'confer', 'deliberation', 'decision']);
function agentRunsOf(runId: string): string[] {
  return (db.prepare('SELECT name, executor_type FROM workflow_steps WHERE workflow_id = ?').all(runId) as { name: string; executor_type: string }[])
    .filter((s) => AGENT_TYPES.has(s.executor_type) && s.executor_type !== 'decision').map((s) => s.name);
}
/** Clone each stage the way the runner does (its skips, the Work Standard Check, the report) and count. */
function stageRuns(stages: PilotStage[]): string[] {
  return stages.filter((s) => s.kind === 'workflow').flatMap((s) => {
    const runId = cloneTemplateAsRun(templateIdForName(s.template)!, null, '', { skipSteps: stageSkips(s, stages) })!;
    return agentRunsOf(runId).map((name) => `${s.template} · ${name}`);
  });
}

test('every tier, counted from the real templates: small 4–5 agent runs, medium 6–8, large keeps the full process — all below today', async () => {
  const counts: Record<string, number> = {};
  for (const size of TIER_ORDER) {
    const { pilotId } = await started(size, [...ONE_TEST, ...ONE_CHECK]);
    const pilot = getPilot(pilotId)!;
    const stages = stagesOf(pilotId);
    const planner = requestsOf(pilotId).map((r) => r.kind).filter((k) => k === 'scope' || k === 'pipeline');   // the planner's part
    const runs = [
      ...planner,                                                     // scope (+ pipeline for large)
      ...stages.filter((s) => s.kind === 'acceptance').map(() => 'tests'),
      ...stageRuns(stages),
      ...stages.filter((s) => s.kind === 'review').map(() => 'review'),
      ...(TIER_PROCESS[tierOf(pilot)].plannerReport ? ['report'] : []),
    ];
    counts[size] = runs.length;
    console.log(`# ${size}: ${runs.length} agent runs — ${runs.join(', ')}`);
    // Tests written ONCE: by stage 0, never again by a build step.
    assert.equal(runs.filter((r) => r === 'tests' || /Write Failing Tests/.test(r)).length, 1, `${size}: the tests are written more than once`);
    // Reported ONCE per stage: no Build Summary next to the completion report.
    assert.ok(!runs.some((r) => /Build Summary/.test(r)), `${size}: a build summary next to the completion report`);
    // Verified ONCE: by NeonCore running the locked tests itself — no agent gate re-running a suite
    // (the build step runs it as part of building; the epic's QA command covers regressions).
    if (size !== 'large') {
      const gates = stages.filter((s) => s.kind === 'workflow').flatMap((s) => {
        const runId = cloneTemplateAsRun(templateIdForName(s.template)!, null, '', { skipSteps: stageSkips(s, stages) })!;
        return (db.prepare("SELECT name FROM workflow_steps WHERE workflow_id = ? AND executor_type IN ('quality-gate','review-gate')").all(runId) as { name: string }[]).map((x) => x.name);
      });
      assert.deepEqual(gates, [], `${size}: verified again by an agent gate`);
    }
  }

  // Today, for the same feature: the planner proposes Phase 2 + Phase 3 at every size, nothing left out but Notify / Open PR.
  const today = 1 + 1 + 1 + 1 + 1 + ['CE: Phase 2 — Plan', 'CE: Phase 3 — Implement'].reduce((sum, t) => {
    const runId = cloneTemplateAsRun(templateIdForName(t)!, null, '', { skipSteps: ['Notify', 'Open PR'] })!;
    return sum + agentRunsOf(runId).length;
  }, 0);                                                              // scope, pipeline, tests, review, report + the two stages
  console.log(`# today: ${today} agent runs`);
  assert.ok(counts.small >= 4 && counts.small <= 5, `small runs ${counts.small} agent runs`);
  assert.ok(counts.medium >= 6 && counts.medium <= 8, `medium runs ${counts.medium} agent runs`);
  assert.ok(counts.small < counts.medium && counts.medium < counts.large && counts.large < today, JSON.stringify({ ...counts, today }));
});

// NeonCore 2.0 §7: "the gauges must read small pilots right" — the feature list's gauge is the pilot's
// OWN stages, so a small feature is not shown as 1 of some larger, fixed number.
test('every tier: the feature gauge counts the stages that pilot really has', async () => {
  const totals: Record<string, number> = {};
  for (const size of TIER_ORDER) {
    const { pilotId } = await started(size, ONE_TEST);
    const goalId = getPilot(pilotId)!.goalId;
    const summary = pilotSummary(goalId)!;
    assert.equal(summary.stagesTotal, stagesOf(pilotId).length, size);
    assert.ok(summary.stagesDone <= summary.stagesTotal);
    totals[size] = summary.stagesTotal;
  }
  assert.ok(totals.small <= totals.medium && totals.medium < totals.large, JSON.stringify(totals));
});

test('small and medium: NeonCore picks the build — no planner request for the pipeline; large still asks the planner', async () => {
  for (const size of TIER_ORDER) {
    const { pilotId } = await scoped(size, ONE_TEST);
    const p = getPilot(pilotId)!;
    assert.equal(p.phase, 'proposed', `${size}: not ready for the person`);
    const asked = requestsOf(pilotId).map((r) => r.kind).sort();
    assert.deepEqual(asked, size === 'large' ? ['pipeline', 'scope'] : ['scope'], `${size}: ${asked.join(', ')}`);
    if (TIER_PROCESS[size].build) assert.deepEqual(p.proposal!.stages.map((s) => s.template), TIER_PROCESS[size].build);
  }
});

test('the CEO and engineering plan reviews are for large features only', () => {
  for (const template of ['CE: Phase 2 — Plan', 'Product Strategy Session']) {
    for (const size of TIER_ORDER) {
      assert.equal(featureStageProblem(template, size) === '', size === 'large', `${template} at ${size}`);
    }
  }
  for (const size of ['small', 'medium'] as const) {
    assert.ok(TIER_PROCESS[size].build!.every((t) => !/Phase 2|Strategy/.test(t)), `${size} builds with a plan review`);
  }
});

test('kept at every size: stage 0 writes and locks the tests, NeonCore runs them after the build, the checklist is reviewed independently', async () => {
  for (const size of TIER_ORDER) {
    const { pilotId } = await started(size, [...ONE_TEST, ...ONE_CHECK]);
    const kinds = stagesOf(pilotId).map((s) => s.kind);
    assert.equal(kinds[0], 'acceptance', `${size}: no locked tests`);
    assert.equal(kinds[kinds.length - 1], 'review', `${size}: no independent review`);
    assert.ok(getContract(pilotId), `${size}: no acceptance contract`);
    // The build steps are told the locked tests are their failing tests.
    assert.deepEqual(duplicateSkips(true).sort(), ['Build Summary', 'Write Failing Tests']);
  }
});

// ── a failed check moves the feature up a tier ─────────────────────────────────

function writeTest(repo: string): { criterionId: string; files: string[]; command: string } {
  const rel = 'acceptance/ac-1.check.mjs';
  fs.mkdirSync(path.join(repo, 'acceptance'), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), "import fs from 'node:fs';\nif (!fs.existsSync('built.txt')) { console.log('AC-1: not built'); process.exit(1); }\nconsole.log('AC-1: ok');\n");
  return { criterionId: 'AC-1', files: [rel], command: `${NODE} ${rel}` };
}
function finishRun(runId: string) {
  const t = new Date().toISOString();
  db.prepare(`UPDATE workflow_steps SET status = 'completed', result = 'Done: the step', completed_at = ? WHERE workflow_id = ?`).run(t, runId);
  db.prepare(`UPDATE workflows SET status = 'completed', completed_at = ? WHERE id = ?`).run(t, runId);
}
const work = (pilotId: string) => stagesOf(pilotId).filter((s) => s.kind === 'workflow');

test('the locked tests still failing after a small build: it moves up to medium, the medium build closes the gap, then large, then the person', async () => {
  const { pilotId, repo } = await started('small', ONE_TEST);
  const sub = await post(`/api/goal-pilots/requests/${getContract(pilotId)!.requestId}/submit`, { result: { tests: [writeTest(repo)] } });
  assert.equal(sub.status, 200, JSON.stringify(sub.json));
  assert.equal((await post(`/api/goal-pilots/${pilotId}/acceptance/approve`)).status, 200);
  await settleAcceptanceForTests();
  assert.equal(getContract(pilotId)!.status, 'locked');

  // The small build ends with nothing built: the check fails → medium.
  finishRun(work(pilotId)[0].runId);
  advancePilot(pilotId);
  await settleAcceptanceForTests();
  let p = getPilot(pilotId)!;
  assert.equal(tierOf(p), 'medium');
  assert.match(p.tierLog[0].reason, /still fail for AC-1/);
  assert.deepEqual(work(pilotId).map((s) => s.template), ['Feature: Build', ...TIER_FIX_BUILD.medium]);
  assert.match(work(pilotId)[1].focus, /AC-1[\s\S]*AC-1: not built/, 'the fix build is not told what fails');
  assert.ok(work(pilotId)[1].runId, 'the medium build did not start');

  // Still failing after medium → large: the CEO/eng plan stage and the full implement.
  finishRun(work(pilotId)[1].runId);
  advancePilot(pilotId);
  await settleAcceptanceForTests();
  p = getPilot(pilotId)!;
  assert.equal(tierOf(p), 'large');
  assert.deepEqual(work(pilotId).slice(2).map((s) => s.template), TIER_FIX_BUILD.large);

  // At large a failing check goes to the person: no further tier, the pipeline finishes with the gap.
  for (const s of work(pilotId).slice(2)) { finishRun(stagesOf(pilotId).find((x) => x.id === s.id)!.runId); advancePilot(pilotId); await settleAcceptanceForTests(); }
  p = getPilot(pilotId)!;
  assert.equal(p.tierLog.length, 2, 'it went past large');
  assert.equal(p.phase, 'completed');
  assert.equal(work(pilotId).length, 4);
});

test('the build closing the gap: no move up when the locked tests pass', async () => {
  const { pilotId, repo } = await started('small', ONE_TEST);
  await post(`/api/goal-pilots/requests/${getContract(pilotId)!.requestId}/submit`, { result: { tests: [writeTest(repo)] } });
  await post(`/api/goal-pilots/${pilotId}/acceptance/approve`);
  await settleAcceptanceForTests();
  fs.writeFileSync(path.join(repo, 'built.txt'), 'yes');
  finishRun(work(pilotId)[0].runId);
  advancePilot(pilotId);
  await settleAcceptanceForTests();
  const p = getPilot(pilotId)!;
  assert.deepEqual([tierOf(p), p.tierLog.length, p.phase], ['small', 0, 'completed']);
});

test('the independent review judging a criterion not met: it moves up a tier, the gap is built, and the review runs again', async () => {
  const repo = tmpRepo();
  const { pilotId } = await started('small', ONE_CHECK, repo);
  const codex = cartridge(repo, 'codex');
  finishRun(work(pilotId)[0].runId);
  advancePilot(pilotId);
  let review = stagesOf(pilotId).find((s) => s.kind === 'review')!;
  assert.equal(review.agentId, codex);
  const sub = await post(`/api/goal-pilots/requests/${review.requestId}/submit`, { result: { verdicts: [{ criterionId: 'AC-1', verdict: 'not-met', evidence: 'The page has no explanation of the export at all.' }] } });
  assert.equal(sub.status, 200, JSON.stringify(sub.json));
  const p = getPilot(pilotId)!;
  assert.equal(tierOf(p), 'medium');
  assert.deepEqual(stagesOf(pilotId).map((s) => s.kind), ['workflow', 'workflow', 'review'], 'the fix build is not in front of the review');
  review = stagesOf(pilotId).find((s) => s.kind === 'review')!;
  assert.equal(review.status, 'pending', 'the review does not run again');
  assert.match(work(pilotId)[1].focus, /no explanation of the export/);

  // The medium build done → the review runs again (a fresh request).
  finishRun(work(pilotId)[1].runId);
  advancePilot(pilotId);
  review = stagesOf(pilotId).find((s) => s.kind === 'review')!;
  assert.equal(review.status, 'running');
  assert.notEqual(review.requestId, '');
});

test('report once: only a large feature\'s planner writes a summary on top of the compiled report', async () => {
  for (const size of TIER_ORDER) {
    const { pilotId } = await started(size, ONE_CHECK);
    db.prepare("UPDATE goal_pilots SET phase = 'completed' WHERE id = ?").run(pilotId);
    finishWithReport(pilotId);
    const reports = requestsOf(pilotId).filter((r) => r.kind === 'report').length;
    assert.equal(reports, size === 'large' ? 1 : 0, `${size}: ${reports} planner report request(s)`);
  }
});
