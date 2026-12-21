/**
 * THE VERIFICATION LEDGER — nothing the server did not run is ever labelled passed.
 *
 * THE SET (lib/verification-ledger.ts): every place a "this was verified" can come from.
 *   · server-run, 9: the 8 CHECK_SITES (iterated from the registry, so a new site is covered the day
 *     it is added) + `contract-record` (a result the contract holds whose check_results row is gone).
 *   · claims, 6: checklist-review, checklist-confirmation, step-report, task-report, run-report,
 *     tester-report — each seeded here saying, in its own words, that everything passed.
 * One feature is given a result from EVERY one of the 14. Then, over every entry and every row:
 * passed/failed ⇒ the server ran it AND the evidence it points at exists and says the same;
 * anything else ⇒ `claimed`. And with the server's evidence removed, nothing is passed at all.
 *
 * Plus the time measurements (lib/step-time.ts) and the stats endpoints for a feature, an epic and
 * a project.
 */
import './helpers/isolated-db.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import express from 'express';
import type { Server } from 'node:http';
import db from '../src/db.js';
import { installStubIO } from './helpers/stub-io.js';
import ledgerRouter from '../src/routes/ledger.ts';
import { createPilotRow } from '../src/lib/goal-pilot.ts';
import { createContract, updateContract, getContract, type Criterion, type CheckResult } from '../src/lib/acceptance-contract.ts';
import { localRepoAccess } from '../src/lib/repo-access.ts';
import { checkSession, CHECK_SITES } from '../src/lib/check-results.ts';
import {
  ledgerFor, ledgerOutput, storedVerifyClaim, SERVER_SOURCES, CLAIM_SOURCES, type Ledger, type LedgerEntry,
} from '../src/lib/verification-ledger.ts';
import { splitActivity, stepTime, pilotTime, projectTime, ACTIVE_GAP_CAP_MS } from '../src/lib/step-time.ts';

installStubIO();
const app = express();
app.use(express.json());
app.use('/api/ledger', ledgerRouter);
let server!: Server;
const base = await new Promise<string>((resolve) => {
  server = app.listen(0, () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`));
});
after(() => server.close());
const get = async (p: string) => { const r = await fetch(base + p); return { status: r.status, body: await r.json() as any }; };

const iso = (ms: number) => new Date(ms).toISOString();
const NOW = Date.now();

// ── one feature, with a result from every source ────────────────────────────────────

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-repo-'));
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8' });
fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
git('init', '-q'); git('add', '.'); git('commit', '-qm', 'init');

const projectId = 'p-ledger';
const goalId = 'g-ledger';
const epicId = 'e-ledger';
db.prepare('INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(projectId, 'Ledger project', iso(NOW), iso(NOW));
db.prepare('INSERT INTO epics (id, project_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(epicId, projectId, 'Epic', iso(NOW), iso(NOW));
db.prepare('INSERT INTO goals (id, name, created_at, updated_at, project_id, epic_id) VALUES (?, ?, ?, ?, ?, ?)').run(goalId, 'Ledger feature', iso(NOW), iso(NOW), projectId, epicId);
db.prepare(`INSERT INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, session_id, agent_type) VALUES (?, ?, 'm', ?, 'r', 'idle', ?, ?, 'claude')`)
  .run('ag-builder', 'builder', repo, iso(NOW), 's-builder');
const pilot = createPilotRow({ goalId, plannerAgentId: 'ag-builder', intake: {} });

// The command spells its output in two halves, so the text below can only come from a run's output.
const PASS = `node -e "console.log('SERVER-OUTPUT'+'-OK')"`;
const FAIL = `node -e "console.log('SERVER-OUTPUT-RED'); process.exit(1)"`;
const criteria: Criterion[] = [
  { id: 'AC-1', text: 'passes on every site', expect: 'x', verify: 'test' },
  { id: 'AC-2', text: 'fails on every site', expect: 'x', verify: 'command', command: FAIL },
  { id: 'AC-3', text: 'a checklist item, reviewed and confirmed', expect: 'x', verify: 'checklist' },
  { id: 'AC-4', text: 'only a tester spoke about it', expect: 'x', verify: 'test' },
  { id: 'AC-5', text: 'only the contract still holds its result', expect: 'x', verify: 'test' },
  { id: 'AC-6', text: 'a checklist item nobody looked at', expect: 'x', verify: 'checklist' },
  { id: 'AC-7', text: 'only its baseline ran', expect: 'x', verify: 'test' },
  { id: 'AC-8', text: 'a checklist item only the reviewer judged', expect: 'x', verify: 'checklist' },
];
const contract = createContract({ pilotId: pilot.id, goalId, criteria, repoPath: repo, agentType: 'claude' });
const file = { path: 'a.txt', sha256: 'h', bytes: 2, content: 'a\n' };

// SERVER: every check site runs AC-1 (green) and AC-2 (red) on this feature.
for (const site of CHECK_SITES) {
  const s = checkSession(localRepoAccess(repo), repo, { site, pilotId: pilot.id, epicId: site === 'epic' ? epicId : undefined, projectId });
  await s.run(PASS, [file], 'AC-1');
  await s.run(FAIL, [], 'AC-2');
}
// …and a suite step that belongs to the feature as a whole, and a baseline-only criterion.
await checkSession(localRepoAccess(repo), repo, { site: 'suite', pilotId: pilot.id, projectId }).run(`node -e "console.log('SUITE')"`, []);
await checkSession(localRepoAccess(repo), repo, { site: 'baseline', pilotId: pilot.id }).run(`node -e "console.log('BASE-7')"`, [], 'AC-7');

const result = (criterionId: string, command: string, passed: boolean, at: string, output = 'CONTRACT-HELD-OUTPUT'): CheckResult =>
  ({ criterionId, command, exitCode: passed ? 0 : 1, passed, timedOut: false, output, durationMs: 40, at });

updateContract(contract.id, {
  status: 'locked', version: 1, lockedAt: iso(NOW),
  tests: [{ criterionId: 'AC-1', command: PASS, files: [file] }, { criterionId: 'AC-5', command: 'npm test -- five', files: [file] }],
  verifications: [{
    id: 'v-old', stageId: 'st-1', stagePosition: 1, stageTitle: 'Build', at: iso(NOW - 120 * 86_400_000), version: 1, status: 'passed', passing: 1, total: 1,
    filesChecked: 1, tampered: [], error: '',
    // SERVER, contract-record: ran 120 days ago — its check_results row is long gone.
    results: [result('AC-5', 'npm test -- five', true, iso(NOW - 120 * 86_400_000))],
  }, {
    id: 'v-now', stageId: 'st-1', stagePosition: 1, stageTitle: 'Build', at: iso(Date.now()), version: 1, status: 'partial', passing: 1, total: 2,
    filesChecked: 1, tampered: [], error: '',
    // The contract's copy of results check_results also has: must not appear twice.
    results: [result('AC-1', PASS, true, iso(Date.now())), result('AC-2', FAIL, false, iso(Date.now()))],
  }],
  checklist: {
    requestId: 'rq', reviewerAgentId: 'ag-builder', reviewerName: 'reviewer-cartridge', at: iso(NOW), independent: true,
    // CLAIM 1 checklist-review (agent) · CLAIM 2 checklist-confirmation (human)
    verdicts: [{ criterionId: 'AC-3', verdict: 'met', evidence: 'all tests passed' }, { criterionId: 'AC-8', verdict: 'met', evidence: 'passed' }],
    confirmations: { 'AC-3': { accepted: true, note: 'passed, looks good', at: iso(NOW) } }, confirmedAt: iso(NOW),
  },
});

// CLAIM 3 step-report · CLAIM 5 run-report: the run of stage 1.
const runId = 'wf-ledger';
db.prepare(`INSERT INTO workflows (id, name, status, created_at, project_id, goal_id) VALUES (?, 'Build run', 'completed', ?, ?, ?)`).run(runId, iso(NOW), projectId, goalId);
db.prepare(`INSERT INTO goal_pilot_stages (id, pilot_id, position, kind, stage_key, title, repo_path, run_id, status, started_at, completed_at)
            VALUES ('st-1', ?, 1, 'workflow', 'build', 'Build', ?, ?, 'completed', ?, ?)`).run(pilot.id, repo, runId, iso(NOW - 3_600_000), iso(NOW - 1_800_000));
const STEP_START = NOW - 3_600_000;
db.prepare(`INSERT INTO workflow_steps (id, workflow_id, name, executor_type, executor_id, dispatch_agent_id, status, result, created_at, started_at, completed_at)
            VALUES ('step-1', ?, 'Implement', 'claude-code', 'ag-builder', 'ag-builder', 'completed', ?, ?, ?, ?)`)
  .run(runId, 'Built it.\n\n---\nscope: 3 of 3\nverify: npm test → 41 passed, 0 failed\ndeferred: none', iso(NOW), iso(STEP_START), iso(STEP_START + 1_200_000));
db.prepare(`INSERT INTO workflow_reports (id, workflow_id, step_id, report, created_at) VALUES ('rep-1', ?, 'step-report-1', ?, ?)`)
  .run(runId, JSON.stringify({ outcome: { testsPassed: 12, testsTotal: 12 } }), iso(NOW));
// CLAIM 4 task-report: a task of the feature's decomposition.
db.prepare(`INSERT INTO goal_decompositions (id, goal_id, created_at) VALUES ('dec-1', ?, ?)`).run(goalId, iso(NOW));
db.prepare(`INSERT INTO tasks (id, title, status, result, created_at, completed_at, origin_decomposition_id, assigned_agent_id)
            VALUES ('task-1', 'Wire it', 'done', ?, ?, ?, 'dec-1', 'ag-builder')`)
  .run('Done.\n\nNEONCORE-DONE\nscope: 1/1\nverify: ran pytest, all passed\ndeferred: none', iso(NOW), iso(NOW));
// CLAIM 6 tester-report (human).
db.prepare(`INSERT INTO tester_failures (id, build_id, project_id, goal_id, pilot_id, item_id, criterion_id, text, note, tester, created_at, updated_at)
            VALUES ('tf-1', 'b-1', ?, ?, ?, 'i-1', 'AC-4', 'Save an expense', 'crashes on save', 'Sam', ?, ?)`).run(projectId, goalId, pilot.id, iso(NOW), iso(NOW));

const entriesOf = (l: Ledger): LedgerEntry[] => [...l.criteria.flatMap((r) => r.entries), ...l.featureChecks, ...l.featureClaims];
const checkRow = (id: string) => db.prepare('SELECT passed FROM check_results WHERE id = ?').get(id) as { passed: number } | undefined;

/** THE RULE, over a whole ledger. Returns how many entries it held to it. */
function assertOnlyServerPasses(l: Ledger): number {
  const c = getContract(l.pilotId);
  const entries = entriesOf(l);
  for (const e of entries) {
    if (e.status === 'passed' || e.status === 'failed') {
      assert.equal(e.who, 'server', `${e.id}: ${e.status} but run by ${e.who}`);
      assert.ok((SERVER_SOURCES as readonly string[]).includes(e.source), `${e.id}: ${e.status} from non-server source ${e.source}`);
      assert.ok(e.evidence, `${e.id}: ${e.status} with no evidence`);
      if (e.evidence.kind === 'check') {
        const row = checkRow(e.evidence.id);
        assert.ok(row, `${e.id}: no check_results row behind it`);
        assert.equal(!!row.passed, e.status === 'passed', `${e.id}: says ${e.status}, the row says otherwise`);
      } else {
        const ev = e.evidence;
        const held = ev.where === 'baseline' ? c?.baseline?.results : c?.verifications.find((v) => v.id === ev.verificationId)?.results;
        const r = held?.find((x) => x.criterionId === ev.criterionId);
        assert.ok(r, `${e.id}: the contract holds no such result`);
        assert.equal(r.passed, e.status === 'passed', `${e.id}: says ${e.status}, the contract says otherwise`);
      }
    } else {
      assert.equal(e.status, 'claimed', `${e.id}: unknown status ${e.status}`);
      assert.notEqual(e.who, 'server', `${e.id}: a server entry cannot be a claim`);
      assert.equal(e.evidence, null);
    }
    if ((CLAIM_SOURCES as readonly string[]).includes(e.source)) assert.equal(e.status, 'claimed', `${e.id}: a ${e.source} must be claimed`);
    if (e.who !== 'server') assert.equal(e.status, 'claimed', `${e.id}: run by ${e.who}, labelled ${e.status}`);
  }
  for (const r of l.criteria) {
    if (r.status === 'passed' || r.status === 'failed') {
      const top = r.entries.find((e) => e.id === r.entryId);
      assert.ok(top, `${r.criterionId}: ${r.status} with no entry behind it`);
      assert.equal(top.who, 'server');
      assert.equal(top.status, r.status);
      assert.equal(r.who, 'server');
      assert.notEqual(r.method, 'checklist', `${r.criterionId}: a checklist criterion is never server-run`);
    }
  }
  return entries.length;
}

test('the set: every source produced an entry — 9 server-run, 6 claimed', () => {
  assert.equal(SERVER_SOURCES.length, CHECK_SITES.length + 1);
  assert.equal(SERVER_SOURCES.length, 9);
  assert.equal(CLAIM_SOURCES.length, 6);
  for (const site of CHECK_SITES) assert.ok((SERVER_SOURCES as readonly string[]).includes(site), `check site ${site} is not a ledger source`);
  const seen = new Set(entriesOf(ledgerFor(pilot.id)!).map((e) => e.source));
  assert.deepEqual([...seen].sort(), [...SERVER_SOURCES, ...CLAIM_SOURCES].sort());
});

test('every source: what the server ran is passed/failed on its evidence; everything else is claimed', () => {
  const l = ledgerFor(pilot.id)!;
  const held = assertOnlyServerPasses(l);
  assert.ok(held >= 14 + CHECK_SITES.length, `only ${held} entries checked`);
  const all = entriesOf(l);
  for (const site of CHECK_SITES) {
    const mine = all.filter((e) => e.source === site && e.criterionId);
    assert.ok(mine.some((e) => e.status === 'passed' && e.criterionId === 'AC-1'), `${site}: the green run is not passed`);
    assert.ok(mine.some((e) => e.status === 'failed' && e.criterionId === 'AC-2'), `${site}: the red run is not failed`);
    for (const e of mine) assert.equal(e.who, 'server');
  }
  const who: Record<string, string> = {
    'checklist-review': 'agent', 'checklist-confirmation': 'human', 'step-report': 'agent', 'task-report': 'agent', 'run-report': 'agent', 'tester-report': 'human',
  };
  for (const source of CLAIM_SOURCES) {
    const mine = all.filter((e) => e.source === source);
    assert.ok(mine.length > 0, `${source}: no entry`);
    for (const e of mine) { assert.equal(e.status, 'claimed'); assert.equal(e.who, who[source]); assert.ok(e.claim); }
  }
  // The Work Standard verify: line said "41 passed" — it is shown as said, and is still a claim.
  const step = l.featureClaims.find((e) => e.source === 'step-report')!;
  assert.match(step.claim, /41 passed/);
  assert.equal(step.by, 'builder');
  assert.match(l.featureClaims.find((e) => e.source === 'task-report')!.claim, /pytest, all passed/);
  assert.match(l.featureClaims.find((e) => e.source === 'run-report')!.claim, /12\/12/);
});

test('one row per criterion: status, who, when, fingerprint, ran-or-reused, duration', () => {
  const l = ledgerFor(pilot.id)!;
  assert.deepEqual(l.criteria.map((r) => r.criterionId), criteria.map((c) => c.id));
  const row = (id: string) => l.criteria.find((r) => r.criterionId === id)!;
  assert.deepEqual(
    Object.fromEntries(l.criteria.map((r) => [r.criterionId, `${r.status}/${r.who}`])),
    {
      'AC-1': 'passed/server', 'AC-2': 'failed/server', 'AC-3': 'claimed/human', 'AC-4': 'claimed/human',
      'AC-5': 'passed/server', 'AC-6': 'not-run/null', 'AC-7': 'not-run/null', 'AC-8': 'claimed/agent',
    },
  );
  assert.deepEqual(l.summary, { total: 8, passed: 2, failed: 1, claimed: 3, notRun: 2 });

  const one = row('AC-1');
  assert.equal(one.method, 'test');
  assert.deepEqual(one.how, { command: PASS, files: ['a.txt'] });
  assert.ok(one.fingerprint.length > 0, 'the code it ran on is recorded');
  assert.ok(one.at);
  // The same command on the same bytes: it ran once, every later site reused it.
  const runs = one.entries.filter((e) => e.source !== 'baseline' || true);
  assert.equal(runs.filter((e) => e.outcome === 'ran').length, 1);
  const reused = runs.filter((e) => e.outcome === 'reused');
  assert.equal(reused.length, CHECK_SITES.length - 1);
  for (const e of reused) { assert.ok(e.reusedFromAt, 'a reused entry says when the run it stands on happened'); assert.equal(e.durationMs, 0); assert.ok((e.savedMs ?? 0) >= 0); }
  assert.equal(one.outcome, 'reused');
  // The contract's own copy of a result check_results has is the same run, not a second one.
  assert.equal(one.entries.filter((e) => e.source === 'contract-record').length, 0);
  assert.ok(one.entries.some((e) => e.context === 'stage 1 (Build)'), 'the run is named by the stage that asked for it');

  assert.equal(row('AC-2').how.command, FAIL);
  assert.equal(row('AC-2').outcome, 'ran'); // a failure is never reused
  assert.equal(row('AC-3').claim.startsWith('met'), true);
  assert.equal(row('AC-3').entries.length, 2);
  assert.match(row('AC-4').claim, /^fail — crashes on save/);
  assert.equal(row('AC-5').entries[0].source, 'contract-record');
  assert.equal(row('AC-5').entries[0].context, 'stage 1 (Build)');
  // The baseline ran before any work: it is in the row's history and decides nothing.
  assert.equal(row('AC-7').entries.length, 1);
  assert.equal(row('AC-7').entries[0].status, 'passed');
  assert.equal(row('AC-7').entries[0].source, 'baseline');
  // Checks no criterion owns sit with the feature.
  assert.ok(l.featureChecks.some((e) => e.source === 'suite' && e.status === 'passed'));
  assert.equal(l.contractStatus, 'locked');
  assert.equal(l.testReview, null);
});

test('a tester who marks an item as passing: a claim on the ledger, and the server\'s red result still decides', async () => {
  await import('../src/lib/test-builds.ts'); // creates test_builds
  const items = [
    { id: 'i-2', kind: 'criterion', goalId, criterionId: 'AC-2', text: 'fails on every site', expect: 'x' },
    { id: 'i-7', kind: 'criterion', goalId, criterionId: 'AC-7', text: 'only its baseline ran', expect: 'x' },
    { id: 'i-x', kind: 'criterion', goalId: 'another-feature', criterionId: 'AC-1', text: 'not this feature', expect: 'x' },
  ];
  const results = { tester: 'Sam', overall: 'pass', notes: '', counts: { pass: 3, fail: 0, skip: 0 }, ignored: [], at: iso(Date.now()),
    items: { 'i-2': { result: 'pass', note: 'worked for me' }, 'i-7': { result: 'pass', note: '' }, 'i-x': { result: 'pass', note: '' } } };
  db.prepare(`INSERT INTO test_builds (id, project_id, number, items, results, created_at, updated_at) VALUES ('b-pass', ?, 1, ?, ?, ?, ?)`)
    .run(projectId, JSON.stringify(items), JSON.stringify(results), iso(Date.now()), iso(Date.now()));
  const l = ledgerFor(pilot.id)!;
  const row = (id: string) => l.criteria.find((r) => r.criterionId === id)!;
  const said = entriesOf(l).filter((e) => e.source === 'tester-report' && e.claim.startsWith('pass'));
  assert.deepEqual(said.map((e) => e.criterionId).sort(), ['AC-2', 'AC-7'], 'another feature\'s item, or a missing one');
  for (const e of said) { assert.equal(e.status, 'claimed'); assert.equal(e.who, 'human'); assert.equal(e.by, 'Sam'); }
  assert.equal(row('AC-2').status, 'failed', 'a tester\'s pass overrode a red server run');
  assert.equal(row('AC-2').who, 'server');
  // Nothing but a baseline ran for AC-7: the tester's word is all there is, and it reads as a claim.
  assert.equal(row('AC-7').status, 'claimed');
  assert.equal(row('AC-7').who, 'human');
  assert.equal(ledgerOutput(pilot.id, said[0].id)?.kind, 'claim-text');
  db.prepare(`DELETE FROM test_builds WHERE id = 'b-pass'`).run();
});

test('output on demand: a run\'s own, a reused result\'s original, a contract-held one, a claim\'s text', () => {
  const l = ledgerFor(pilot.id)!;
  const one = l.criteria.find((r) => r.criterionId === 'AC-1')!;
  const ran = one.entries.find((e) => e.outcome === 'ran')!;
  const reused = one.entries.find((e) => e.outcome === 'reused')!;
  assert.match(ledgerOutput(pilot.id, ran.id)!.text, /SERVER-OUTPUT-OK/);
  assert.ok(reused.hasOutput);
  assert.match(ledgerOutput(pilot.id, reused.id)!.text, /SERVER-OUTPUT-OK/);
  assert.equal(ledgerOutput(pilot.id, reused.id)!.kind, 'server-output');
  const five = l.criteria.find((r) => r.criterionId === 'AC-5')!.entries[0];
  assert.equal(ledgerOutput(pilot.id, five.id)!.text, 'CONTRACT-HELD-OUTPUT');
  const step = l.featureClaims.find((e) => e.source === 'step-report')!;
  assert.deepEqual(ledgerOutput(pilot.id, step.id), { entryId: step.id, kind: 'claim-text', text: 'scope: 3 of 3\nverify: npm test → 41 passed, 0 failed\ndeferred: none', at: step.at });
  assert.equal(ledgerOutput(pilot.id, 'check:nope'), null);
  // No entry of the ledger carries output inline.
  assert.ok(!JSON.stringify(l).includes('SERVER-OUTPUT-OK'));
});

test('a test-review record on the contract is shown, with "same engine"', () => {
  db.prepare("UPDATE acceptance_contracts SET updated_at = updated_at WHERE id = ?").run(contract.id);
  const cols = (db.prepare('PRAGMA table_info(acceptance_contracts)').all() as { name: string }[]).map((c) => c.name);
  // Phase 2 stores it; until its column exists there is nothing to read and the ledger says null.
  if (!cols.includes('test_review')) return assert.equal(ledgerFor(pilot.id)!.testReview, null);
  db.prepare('UPDATE acceptance_contracts SET test_review = ? WHERE id = ?')
    .run(JSON.stringify({ reviewerAgentId: 'ag-builder', reviewerName: 'second session', engine: 'claude', sameEngine: true, verdict: 'approve', note: '', at: iso(NOW) }), contract.id);
  const review = ledgerFor(pilot.id)!.testReview;
  if (review) { assert.equal(review.sameEngine, true); assert.equal(review.reviewerName, 'second session'); }
});

test('the stored verify: line is read back, and an absent one is no claim', () => {
  assert.deepEqual(storedVerifyClaim('x\n\n---\nscope: 2 of 2\nverify: ran it\ndeferred: none\n\n[handoff] next'), { scope: '2 of 2', verify: 'ran it', deferred: 'none' });
  assert.equal(storedVerifyClaim('PASS — looks fine'), null);
  assert.equal(storedVerifyClaim(''), null);
});

test('the endpoints: ledger, output, 404s', async () => {
  const l = await get(`/api/ledger/pilots/${pilot.id}`);
  assert.equal(l.status, 200);
  assert.equal(l.body.criteria.length, 8);
  assertOnlyServerPasses(l.body as Ledger);
  const byGoal = await get(`/api/ledger/features/${goalId}`);
  assert.equal(byGoal.body.pilotId, pilot.id);
  const entry = l.body.criteria[0].entries.find((e: LedgerEntry) => e.outcome === 'reused');
  const out = await get(`/api/ledger/pilots/${pilot.id}/entries/${encodeURIComponent(entry.id)}/output`);
  assert.equal(out.status, 200);
  assert.match(out.body.text, /SERVER-OUTPUT-OK/);
  assert.equal((await get('/api/ledger/pilots/nope')).status, 404);
  assert.equal((await get('/api/ledger/features/nope')).status, 404);
  assert.equal((await get(`/api/ledger/pilots/${pilot.id}/entries/nope/output`)).status, 404);
});

// ── time ─────────────────────────────────────────────────────────────────────────

test('a step\'s wall time splits into agent-active and waiting', () => {
  const m = 60_000;
  const ev = (type: string, min: number, payload = '') => ({ type, payload, at: min * m });
  // Nothing recorded: all of it is waiting.
  assert.deepEqual(splitActivity([], 0, 10 * m), { activeMs: 0, waitingMs: 10 * m });
  // 2 min queued · works 2→6 · asks a person 6→9 · works 9→10 · turn ends, 10→12 waiting.
  assert.deepEqual(
    splitActivity([ev('user_command', 2), ev('PreToolUse', 3), ev('PostToolUse', 5), ev('ask_user', 6), ev('PostToolUse', 9), ev('Stop', 10)], 0, 12 * m),
    { activeMs: 5 * m, waitingMs: 7 * m },
  );
  // A permission prompt is waiting; a notification about something else changes nothing.
  assert.deepEqual(
    splitActivity([ev('PostToolUse', 0), ev('notification', 1, 'Confer is waiting on baseback'), ev('notification', 2, 'Claude needs your permission to use Bash'), ev('PostToolUse', 5)], 0, 6 * m),
    { activeMs: 3 * m, waitingMs: 3 * m },
  );
  // A tool that runs for 40 minutes is work; 40 minutes of silence after a tool returned is not.
  assert.deepEqual(splitActivity([ev('PreToolUse', 0), ev('PostToolUse', 40)], 0, 40 * m), { activeMs: 40 * m, waitingMs: 0 });
  assert.deepEqual(splitActivity([ev('PostToolUse', 0)], 0, 40 * m), { activeMs: ACTIVE_GAP_CAP_MS, waitingMs: 40 * m - ACTIVE_GAP_CAP_MS });
  // Events outside the window are someone else's time.
  assert.deepEqual(splitActivity([ev('PostToolUse', -5), ev('PostToolUse', 50)], 0, 10 * m), { activeMs: 0, waitingMs: 10 * m });
});

const act = (agentId: string, type: string, atMs: number, payload = '{}') =>
  db.prepare('INSERT INTO activity (id, agent_id, event_type, tool_name, tool_input, tool_result, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?)').run(randomUUID(), agentId, type, '', payload, '{}', iso(atMs));

test('each step: split from the cartridge\'s events, stored once finished, never guessed', () => {
  const m = 60_000;
  // step-1 ran 20 min: dispatched, 1 min later starts, works 9 min, asks (5 min), works 3 min, stops; 2 min tail.
  act('ag-builder', 'user_command', STEP_START + 1 * m);
  act('ag-builder', 'PreToolUse', STEP_START + 2 * m);
  act('ag-builder', 'PostToolUse', STEP_START + 10 * m);
  act('ag-builder', 'ask_user', STEP_START + 10 * m + 1);
  act('ag-builder', 'PostToolUse', STEP_START + 15 * m);
  act('ag-builder', 'Stop', STEP_START + 18 * m);
  act('ag-builder', 'PostToolUse', STEP_START + 30 * m); // after the step: not its time

  const t = stepTime('step-1')!;
  assert.equal(t.source, 'activity');
  assert.equal(t.wallMs, 20 * m);
  assert.equal(t.agentActiveMs, 9 * m + 1 + 3 * m);
  assert.equal(t.agentActiveMs! + t.waitingMs!, t.wallMs);
  assert.equal(t.agentId, 'ag-builder');
  assert.equal(t.events, 6);

  // Stored: the events are swept after 7 days, the answer stays.
  db.prepare('DELETE FROM activity WHERE agent_id = ?').run('ag-builder');
  assert.deepEqual(stepTime('step-1'), t);

  // A gate no cartridge ran: all waiting. A running step: measured to now, not stored.
  db.prepare(`INSERT INTO workflow_steps (id, workflow_id, name, executor_type, status, created_at, started_at, completed_at)
              VALUES ('step-gate', ?, 'Approve', 'decision', 'completed', ?, ?, ?)`).run(runId, iso(NOW), iso(STEP_START + 20 * m), iso(STEP_START + 25 * m));
  const gate = stepTime('step-gate')!;
  assert.deepEqual([gate.source, gate.agentActiveMs, gate.waitingMs], ['no-agent', 0, 5 * m]);
  db.prepare(`INSERT INTO workflow_steps (id, workflow_id, name, executor_type, executor_id, dispatch_agent_id, status, created_at, started_at)
              VALUES ('step-live', ?, 'Polish', 'claude-code', 'ag-builder', 'ag-builder', 'running', ?, ?)`).run(runId, iso(NOW), iso(NOW - 4 * m));
  act('ag-builder', 'PreToolUse', NOW - 3 * m);
  const live = stepTime('step-live', NOW)!;
  assert.deepEqual([live.running, live.wallMs, live.agentActiveMs, live.waitingMs], [true, 4 * m, 3 * m, 1 * m]);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM workflow_step_times WHERE step_id = 'step-live'").get()!.c, 0);

  // Finished 30 days ago, never read, events gone: no split — not a zero, not a guess.
  db.prepare(`INSERT INTO workflows (id, name, status, created_at, project_id) VALUES ('wf-other', 'Loose run', 'completed', ?, ?)`).run(iso(NOW), projectId);
  db.prepare(`INSERT INTO workflow_steps (id, workflow_id, name, executor_type, executor_id, dispatch_agent_id, status, created_at, started_at, completed_at)
              VALUES ('step-old', 'wf-other', 'Old', 'claude-code', 'ag-builder', 'ag-builder', 'completed', ?, ?, ?)`)
    .run(iso(NOW), iso(NOW - 30 * 86_400_000), iso(NOW - 30 * 86_400_000 + 10 * m));
  const old = stepTime('step-old')!;
  assert.deepEqual([old.source, old.agentActiveMs, old.waitingMs, old.wallMs], ['expired', null, null, 10 * m]);
  assert.equal(stepTime('nope'), null);
});

test('agent time per stage: per feature and per project', async () => {
  const m = 60_000;
  const p = pilotTime(pilot.id, NOW)!;
  assert.equal(p.stages.length, 1);
  const stage = p.stages[0];
  assert.deepEqual([stage.title, stage.key, stage.stageWallMs], ['Build', 'build', 30 * m]);
  assert.deepEqual(stage.steps.map((s) => s.stepId).sort(), ['step-1', 'step-gate', 'step-live']);
  assert.equal(stage.totals.agentActiveMs, 12 * m + 1 + 0 + 3 * m);
  assert.equal(stage.totals.wallMs, 20 * m + 5 * m + 4 * m);
  assert.deepEqual(p.totals, stage.totals);
  assert.equal(pilotTime('nope'), null);

  const proj = projectTime(projectId, NOW);
  assert.deepEqual(proj.features.map((f) => [f.goalId, f.pilotId, f.totals.agentActiveMs]), [[goalId, pilot.id, stage.totals.agentActiveMs]]);
  assert.deepEqual(proj.byStage.map((s) => [s.key, s.stages, s.totals.agentActiveMs]), [['build', 1, stage.totals.agentActiveMs]]);
  // A run of the project that belongs to no feature is counted once, apart — and says its split is unknown.
  assert.deepEqual([proj.otherRuns.steps, proj.otherRuns.unknownSteps, proj.otherRuns.wallMs], [1, 1, 10 * m]);
  assert.equal(proj.totals.wallMs, stage.totals.wallMs + 10 * m);

  const wf = await get(`/api/ledger/time/workflows/${runId}`);
  assert.equal(wf.status, 200);
  assert.equal(wf.body.steps.length, 3);
  assert.equal((await get('/api/ledger/time/workflows/nope')).status, 404);
});

test('stats per feature, per epic, per project: time in checks, time saved by reuse, time per stage', async () => {
  const ran = (db.prepare("SELECT COUNT(*) AS c FROM check_results WHERE outcome = 'ran'").get() as { c: number }).c;
  const reused = (db.prepare("SELECT COUNT(*) AS c FROM check_results WHERE outcome = 'reused'").get() as { c: number }).c;
  assert.equal(ran + reused, CHECK_SITES.length * 2 + 2);

  const f = await get(`/api/ledger/stats/pilots/${pilot.id}?limit=5`);
  assert.equal(f.status, 200);
  assert.deepEqual(f.body.scope, { kind: 'pilot', id: pilot.id });
  assert.deepEqual([f.body.checkStats.ran, f.body.checkStats.reused], [ran, reused]);
  assert.equal(f.body.recentChecks.length, 5);
  assert.ok(!('output' in f.body.recentChecks[0]));
  assert.equal(f.body.time.stages[0].title, 'Build');

  const e = await get(`/api/ledger/stats/epics/${epicId}`);
  assert.equal(e.status, 200);
  assert.equal(e.body.checkStats.ran + e.body.checkStats.reused, 2); // the two the epic site ran
  assert.equal(e.body.recentChecks.length, 2);
  assert.equal(e.body.time.features[0].goalId, goalId);

  const p = await get(`/api/ledger/stats/projects/${projectId}`);
  assert.equal(p.status, 200);
  assert.deepEqual([p.body.checkStats.ran, p.body.checkStats.reused], [ran, reused]);
  assert.ok(p.body.checkStats.ranMs > 0);
  assert.ok(p.body.checkStats.savedMs >= 0);
  assert.equal(p.body.time.byStage[0].key, 'build');

  for (const path of ['/api/ledger/stats/pilots/nope', '/api/ledger/stats/epics/nope', '/api/ledger/stats/projects/nope']) {
    assert.equal((await get(path)).status, 404, path);
  }
});

// LAST: it removes the evidence the tests above read.
test('with the server\'s evidence gone nothing is passed — however much was claimed', () => {
  db.prepare('DELETE FROM check_results').run();
  updateContract(contract.id, { baseline: null, verifications: [] });
  const l = ledgerFor(pilot.id)!;
  const all = entriesOf(l);
  assert.ok(all.length >= CLAIM_SOURCES.length);
  assert.deepEqual([...new Set(all.map((e) => e.source))].sort(), [...CLAIM_SOURCES].sort());
  for (const e of all) assert.equal(e.status, 'claimed');
  for (const r of l.criteria) assert.ok(r.status === 'claimed' || r.status === 'not-run', `${r.criterionId} is ${r.status} with nothing run`);
  assert.deepEqual(l.summary, { total: 8, passed: 0, failed: 0, claimed: 3, notRun: 5 });
  assertOnlyServerPasses(l);
});
