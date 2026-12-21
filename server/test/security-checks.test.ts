/**
 * SECURITY CHECKS ARE RUN BY THE SERVER AND COUNTED IN THE LEDGER.
 *
 * Before: the only security check was the `security` gate preset — an agent is asked to scan, and
 * what it says is a claim. Nothing added it to a workflow, and nothing the server executed was a
 * security check. Now a project names two commands per repo (SECURITY_CHECKS: a secrets scan and a
 * dependency audit) and the server runs them with the suite, through the check recorder, as the
 * `security` check site — so each is a `passed` or `failed` server entry in the feature's ledger.
 *
 * SET-BASED over SECURITY_CHECKS (a third check added to the registry is covered the day it is):
 *   · the settings                — each command round-trips per repo, with or without a test command
 *   · each check red              — the suite is red, the work gets the output, the ledger says failed
 *   · every check green           — the suite is green, each is a server `passed` entry of the feature
 *   · a project with ONLY these   — the server still runs them; green hands over to the agent gate
 *                                   (tests were not run by anyone yet), red goes back to the work
 *   · a project with none         — nothing changes
 */
import './helpers/isolated-db.ts';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import type { Server } from 'node:http';
import { execFileSync } from 'node:child_process';
import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import { tickWorkflowsOnce, executorSettled } from '../src/lib/workflow-executor-v2.ts';
import { localRepoAccess, setRepoAccessForTests } from '../src/lib/repo-access.ts';
import { saveCheckSettings, checkSettings, SECURITY_CHECKS, SECURITY_CHECK_LABEL, type SecurityCheck } from '../src/lib/project-checks.ts';
import { CHECK_SITES } from '../src/lib/check-results.ts';
import { ledgerFor, SERVER_SOURCES } from '../src/lib/verification-ledger.ts';
import { createPilotRow } from '../src/lib/goal-pilot.ts';
import { runSuite } from '../src/lib/suite-step.ts';
import projectsRouter from '../src/routes/projects.ts';

const io = installStubIO();
const iso = () => new Date().toISOString();
const NODE = JSON.stringify(process.execPath);
let n = 0;

const ran: { repo: string; command: string }[] = [];
setRepoAccessForTests((repo) => {
  const a = localRepoAccess(repo);
  return { ...a, run: (command, t) => { ran.push({ repo, command }); return a.run(command, t); } };
});

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();

/** A repo whose suite is green, and whose security check <c> is red exactly when leak-<c>.txt exists. */
function gitRepo(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nc-sec-')));
  git(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'check.js'), "console.log('SUITE-GREEN')\n");
  fs.writeFileSync(path.join(dir, 'sec.js'),
    "const c=process.argv[2];if(require('fs').existsSync('leak-'+c+'.txt')){console.log('SEC-'+c+'-'+'RED');process.exit(1)}console.log('SEC-'+c+'-'+'CLEAN')\n");
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}
const SUITE = `${NODE} check.js`;
const sec = (c: SecurityCheck) => `${NODE} sec.js ${c}`;
const allSecurity = () => Object.fromEntries(SECURITY_CHECKS.map((c) => [c, sec(c)])) as Record<SecurityCheck, string>;

interface Run { runId: string; suiteId: string; buildId: string; agentId: string; projectId: string; pilotId: string; repo: string }

/** A feature's stage run: Build (done) → Full Suite, in one repo. */
function featureRun(opts: { tests?: boolean; security?: Partial<Record<SecurityCheck, string>> | null; fallbackGate?: string } = {}): Run {
  const i = ++n;
  const repo = gitRepo();
  const projectId = `secp-${i}`, runId = `secr-${i}`, suiteId = `secs-${i}`, goalId = `secg-${i}`, agentId = `seca-${i}`, buildId = `secb-${i}`;
  db.prepare('INSERT INTO projects (id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
    .run(projectId, `Security project ${i}`, '', repo, '#00e5ff', iso(), iso());
  db.prepare('INSERT INTO goals (id, name, created_at, updated_at, project_id) VALUES (?, ?, ?, ?, ?)').run(goalId, `Feature ${i}`, iso(), iso(), projectId);
  saveCheckSettings(projectId, {
    ...(opts.tests !== false ? { repos: { [repo]: { testCommand: SUITE } } } : {}),
    ...(opts.security !== null ? { security: { [repo]: opts.security ?? allSecurity() } } : {}),
  });
  db.prepare(`INSERT INTO agents (id,name,machine,repo_path,repo_name,agent_type,status,last_seen,session_id) VALUES (?,?,'mac',?,?,'claude','idle',?,?)`)
    .run(agentId, `cart-${i}`, repo, path.basename(repo), iso(), `sess-${i}`);
  io.connect(agentId);
  const pilot = createPilotRow({ goalId, plannerAgentId: agentId, intake: {} });
  db.prepare(`INSERT INTO workflows (id,name,description,status,target_repos,created_at,started_at,template_id,run_number,project_id,goal_id)
              VALUES (?,?,'','running','[]',?,?,'tpl',1,?,?)`).run(runId, `Security run ${i}`, iso(), iso(), projectId, goalId);
  db.prepare(`INSERT INTO goal_pilot_stages (id, pilot_id, position, kind, stage_key, title, repo_path, run_id, status, started_at)
              VALUES (?, ?, 0, 'workflow', 'build', 'Build', ?, ?, 'running', ?)`).run(`secst-${i}`, pilot.id, repo, runId, iso());
  db.prepare(`INSERT INTO workflow_steps (id,workflow_id,name,description,position_x,position_y,executor_type,executor_id,
                executor_config,auto_advance,depends_on,created_at,status,result,started_at,completed_at)
              VALUES (?,?,'Build','Build the thing.',300,50,'claude-code',?,?,1,'[]',?,'completed','built',?,?)`)
    .run(buildId, runId, agentId, JSON.stringify({ prompt: 'Build the thing.' }), iso(), iso(), iso());
  const cfg = { fallbackGate: opts.fallbackGate ?? 'test', maxCycles: 2, routingRules: [{ id: 'r1', condition: 'contains', value: 'STATUS: FAIL', nextStepId: buildId }] };
  db.prepare(`INSERT INTO workflow_steps (id,workflow_id,name,description,position_x,position_y,executor_type,executor_id,
                executor_config,auto_advance,depends_on,created_at,status)
              VALUES (?,?,'Full Suite','',300,200,'suite',?,?,1,?,?,'pending')`)
    .run(suiteId, runId, agentId, JSON.stringify(cfg), JSON.stringify([buildId]), iso());
  return { runId, suiteId, buildId, agentId, projectId, pilotId: pilot.id, repo };
}

const stepOf = (id: string) => {
  const r = db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(id) as Record<string, string>;
  return { ...r, cfg: JSON.parse(r.executor_config || '{}') as Record<string, any> };
};
const go = async () => { for (let k = 0; k < 2; k++) { tickWorkflowsOnce(); await executorSettled(); } };
const promptsTo = (agentId: string) => io.emissions.filter((e) => e.room === `agent:${agentId}`).map((e) => JSON.stringify(e.payload));
const executed = (repo: string, command: string) => ran.filter((r) => r.repo === repo && r.command === command).length;
const securityRows = (pilotId: string) => db.prepare("SELECT command, exit_code, pilot_id, project_id FROM check_results WHERE site = 'security' AND pilot_id = ?").all(pilotId) as
  { command: string; exit_code: number | null; pilot_id: string; project_id: string }[];
const ledgerEntry = (pilotId: string, command: string) => ledgerFor(pilotId)!.featureChecks.find((e) => e.source === 'security' && e.command === command);
const stop = (r: Run) => db.prepare("UPDATE workflows SET status = 'cancelled' WHERE id = ?").run(r.runId);

// ── the registry ────────────────────────────────────────────────────────────────────────

test('the set: two security checks, and `security` is a check site and so a server source of the ledger', () => {
  assert.deepEqual([...SECURITY_CHECKS], ['secrets', 'audit']);
  for (const c of SECURITY_CHECKS) assert.ok(SECURITY_CHECK_LABEL[c], `${c} has no name a person can read`);
  assert.ok((CHECK_SITES as readonly string[]).includes('security'));
  assert.ok((SERVER_SOURCES as readonly string[]).includes('security'));
});

// ── the settings ────────────────────────────────────────────────────────────────────────

for (const c of SECURITY_CHECKS) {
  test(`settings: the ${c} command is kept per repo — with a test command or without one — and saving something else leaves it alone`, () => {
    const projectId = `secset-${c}`;
    db.prepare('INSERT INTO projects (id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run(projectId, projectId, '', '/tmp/sec-a', '#fff', iso(), iso());
    saveCheckSettings(projectId, { repos: { '/tmp/sec-a': { testCommand: 'npm test' } }, security: { '/tmp/sec-a': { [c]: `scan-${c}` }, '/tmp/sec-b': { [c]: `scan-b-${c}` } } });
    let s = checkSettings(projectId);
    assert.equal(s.security['/tmp/sec-a'][c], `scan-${c}`);
    assert.equal(s.security['/tmp/sec-b'][c], `scan-b-${c}`, 'a repo with a security command and no test command was dropped');
    for (const other of SECURITY_CHECKS) if (other !== c) assert.equal(s.security['/tmp/sec-a'][other], '');
    assert.deepEqual(Object.keys(s.repos), ['/tmp/sec-a'], 'a security command must not make a repo look like it has a test command');
    saveCheckSettings(projectId, { suiteTimeoutMs: 60_000 });
    s = checkSettings(projectId);
    assert.equal(s.security['/tmp/sec-a'][c], `scan-${c}`);
    saveCheckSettings(projectId, { security: { '/tmp/sec-a': { [c]: '  ' } } });
    assert.deepEqual(checkSettings(projectId).security, {}, 'a repo with every security command blank is not kept');
  });
}

const app = express();
app.use(express.json());
app.use('/api/projects', projectsRouter);
let server!: Server;
let base = '';
// Not a top-level await: the tests below it would be registered after the runner had already finished.
before(() => new Promise<void>((resolve) => {
  server = app.listen(0, () => { base = `http://127.0.0.1:${(server.address() as { port: number }).port}`; resolve(); });
}));
after(() => server.close());

test('settings over the API: every security command is saved and sent back, and its repo is one the screen can offer', async () => {
  const projectId = 'secapi';
  db.prepare('INSERT INTO projects (id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run(projectId, projectId, '', '/tmp/sec-api', '#fff', iso(), iso());
  const security = { '/tmp/sec-only': Object.fromEntries(SECURITY_CHECKS.map((c) => [c, `api-${c}`])) };
  const put = await fetch(`${base}/api/projects/${projectId}/checks`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ security }) });
  assert.equal(put.status, 200);
  const got = await (await fetch(`${base}/api/projects/${projectId}/checks`)).json() as any;
  for (const c of SECURITY_CHECKS) assert.equal(got.settings.security['/tmp/sec-only'][c], `api-${c}`);
  assert.ok(got.knownRepos.includes('/tmp/sec-only'));
  assert.deepEqual(got.securityChecks.map((x: { id: string }) => x.id), [...SECURITY_CHECKS]);
  const bad = await fetch(`${base}/api/projects/${projectId}/checks`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ security: ['x'] }) });
  assert.equal(bad.status, 400);
});

// ── every check green ───────────────────────────────────────────────────────────────────

test('green: the server runs every security command with the suite — each is a server `passed` entry of the feature\'s ledger, and no cartridge is asked', async () => {
  const r = featureRun();
  const before = promptsTo(r.agentId).length;
  await go();
  const s = stepOf(r.suiteId);
  assert.equal(s.status, 'completed', s.result);
  assert.match(s.result, /^STATUS: PASS/);
  assert.equal(promptsTo(r.agentId).length, before, 'a cartridge was asked something');
  const rows = securityRows(r.pilotId);
  assert.equal(rows.length, SECURITY_CHECKS.length);
  for (const c of SECURITY_CHECKS) {
    assert.equal(executed(r.repo, sec(c)), 1, `the ${c} command was not run by the server exactly once`);
    const row = rows.find((x) => x.command === sec(c));
    assert.ok(row, `no check_results row for ${c}`);
    assert.equal(row!.exit_code, 0);
    assert.equal(row!.project_id, r.projectId);
    const e = ledgerEntry(r.pilotId, sec(c));
    assert.ok(e, `the ${c} check is not in the feature's ledger`);
    assert.equal(e!.status, 'passed');
    assert.equal(e!.who, 'server');
    assert.ok(s.result.includes(SECURITY_CHECK_LABEL[c]), `the result does not name the ${c} check`);
    const rec = (s.cfg._suite.repos[0].security as { check: string; passed: boolean; outcome: string }[]).find((x) => x.check === c);
    assert.ok(rec && rec.passed && rec.outcome === 'ran', `the step's record has no ${c} result`);
  }
});

// ── each check red ──────────────────────────────────────────────────────────────────────

for (const c of SECURITY_CHECKS) {
  test(`red ${c}: the suite is red though the tests pass — the work gets the output, and the ledger says failed (run by the server)`, async () => {
    const r = featureRun();
    fs.writeFileSync(path.join(r.repo, `leak-${c}.txt`), 'x');
    await go();
    const s = stepOf(r.suiteId), b = stepOf(r.buildId);
    assert.equal(s.cfg._suite.passed, false);
    assert.equal(s.cfg._suite.repos[0].passed, true, 'the test command itself passed');
    assert.equal(s.cfg.currentRetry, 1);
    assert.notEqual(b.status, 'completed', 'the work step was not sent back');
    const sent = promptsTo(r.agentId).join('\n') + JSON.stringify(b.cfg) + (b.dispatched_prompt || '');
    assert.match(sent, /STATUS: FAIL/);
    assert.ok(sent.includes(`SEC-${c}-RED`), 'the work step was not given the security check\'s output');
    const e = ledgerEntry(r.pilotId, sec(c));
    assert.ok(e, `the ${c} check is not in the feature's ledger`);
    assert.equal(e!.status, 'failed');
    assert.equal(e!.who, 'server');
    for (const other of SECURITY_CHECKS) if (other !== c) assert.equal(ledgerEntry(r.pilotId, sec(other))?.status, 'passed', `${other} is green and must say so`);
    stop(r);
  });
}

// ── a project with only security commands ───────────────────────────────────────────────

for (const c of SECURITY_CHECKS) {
  test(`only a ${c} command, no test command: the server runs it; green hands the tests to the agent gate, red goes back to the work`, async () => {
    const green = featureRun({ tests: false, security: { [c]: sec(c) } });
    await go();
    let s = stepOf(green.suiteId);
    assert.equal(executed(green.repo, sec(c)), 1);
    assert.equal(ledgerEntry(green.pilotId, sec(c))?.status, 'passed');
    assert.equal(securityRows(green.pilotId).length, 1, 'a security check with no command was recorded');
    assert.equal(s.status, 'running', 'green security alone must not pass a suite whose tests nobody ran');
    assert.equal(s.cfg._asAgentGate, true);
    assert.ok(s.dispatched_prompt, 'the agent gate was not dispatched');
    stop(green);

    const red = featureRun({ tests: false, security: { [c]: sec(c) } });
    fs.writeFileSync(path.join(red.repo, `leak-${c}.txt`), 'x');
    await go();
    s = stepOf(red.suiteId);
    assert.equal(s.cfg._suite.passed, false);
    assert.equal(s.cfg.currentRetry, 1);
    assert.equal(ledgerEntry(red.pilotId, sec(c))?.status, 'failed');
    assert.notEqual(s.cfg._asAgentGate, true, 'a red security check must not be handed to an agent to judge');
    stop(red);
  });
}

// ── a project with none ─────────────────────────────────────────────────────────────────

test('no security command: nothing is run or recorded, and the suite is what it was', async () => {
  const r = featureRun({ security: null });
  await go();
  const s = stepOf(r.suiteId);
  assert.equal(s.status, 'completed', s.result);
  assert.equal(securityRows(r.pilotId).length, 0);
  assert.deepEqual(s.cfg._suite.repos[0].security, []);
  for (const c of SECURITY_CHECKS) assert.ok(!s.result.includes(SECURITY_CHECK_LABEL[c]));
});

test('a suite run that is not asked for security (the run on the base commit) runs none', async () => {
  const repo = gitRepo();
  const projectId = 'secbase';
  db.prepare('INSERT INTO projects (id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run(projectId, projectId, '', repo, '#fff', iso(), iso());
  saveCheckSettings(projectId, { repos: { [repo]: { testCommand: SUITE } }, security: { [repo]: allSecurity() } });
  const res = await runSuite([{ checkout: repo, home: repo.toLowerCase(), commands: { testCommand: SUITE, deltaTestCommand: '' } }], { projectId, settings: checkSettings(projectId) });
  assert.equal(res.passed, true);
  assert.deepEqual(res.repos[0].security, []);
  for (const c of SECURITY_CHECKS) assert.equal(executed(repo, sec(c)), 0);
});
