/**
 * THE FULL SUITE RUNS ONCE, BY THE SERVER — and never again on code that has not changed.
 *
 * Design 1c / 1d. Before: five templates ended in a `test` gate and three more prompts said "run
 * the full suite", so a feature paid for the same suite several times, each time by asking an
 * agent to run it and trusting what the agent said. Now a project names its test command per repo
 * and a `suite` step runs it on the server.
 *
 * SET-BASED over:
 *   · the ways a suite step ends            — green, red → back to the work, red and unchanged,
 *                                             out of trips (held for a person), timed out
 *   · the things a person can then do       — continue, run anyway, back to the work, run on base
 *   · the step types that become a suite    — `suite`, and a plain `quality-gate` of type `test`
 *   · the fallbacks with no test command    — `fallbackGate` test and standard (an agent gate, as before)
 *   · every built-in template               — no agent `test` gate left, every "full suite" wording
 *                                             behind a marker, every marker paired with a suite step
 *   · the wording table                     — no command / command / command + delta
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import {
  tickWorkflowsOnce, executorSettled, completeStepFromSignal, continueBlocked, rerunSuite, runSuiteOnBase, suiteHoldOf, blockedHoldOf,
} from '../src/lib/workflow-executor-v2.ts';
import { localRepoAccess, setRepoAccessForTests } from '../src/lib/repo-access.ts';
import { saveCheckSettings, checkSettings } from '../src/lib/project-checks.ts';
import { runStandardTemplateSeed, STANDARD_TEMPLATE_NAMES } from '../src/lib/templates/index.ts';
import { withStandardGate } from '../src/lib/standard-gate.ts';
import { resolveSuiteMarkers, suiteWordingFor, hasSuiteMarker, legacySuiteWording } from '../src/lib/suite-wording.ts';
import { actionsFor } from '../src/lib/attention-notifier.ts';
import { isServerRunConfig } from '../src/lib/server-run.ts';
import { suiteCheckouts } from '../src/lib/suite-step.ts';

const io = installStubIO();
const iso = () => new Date().toISOString();
const NODE = JSON.stringify(process.execPath);
let n = 0;

// Every command the server runs in a repo, through the one door it has.
const ran: { repo: string; command: string }[] = [];
setRepoAccessForTests((repo) => {
  const a = localRepoAccess(repo);
  return { ...a, run: (command, t) => { ran.push({ repo, command }); return a.run(command, t); } };
});
const suiteRuns = (repo: string) => ran.filter((r) => r.repo === repo && r.command.includes('check.js')).length;

test('the checkout a suite runs in is the path as written, not a lowercased copy of it', () => {
  const a = gitRepo();
  assert.notEqual(a, a.toLowerCase(), 'fixture: the temp path has no capital in it');
  const r = makeRun([a]);
  assert.deepEqual(suiteCheckouts(r.suiteId), [a]);
  db.prepare("UPDATE workflows SET status = 'cancelled' WHERE id = ?").run(r.runId);
});

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();

/** A repo whose suite is green exactly when ok.txt exists. */
function gitRepo(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nc-suite-')));
  git(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'check.js'),
    "const fs=require('fs');if(process.argv[2])console.log('BASE='+process.argv[2]);"
    + "if(fs.existsSync('ok.txt')){console.log('SUITE-GREEN');process.exit(0)}console.log('SUITE-RED-OUTPUT');process.exit(1)\n");
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}
const SUITE = `${NODE} check.js`;

interface Run { runId: string; suiteId: string; buildIds: string[]; agentIds: string[]; projectId: string }

function makeRun(repos: string[], opts: {
  commands?: boolean | string; type?: 'suite' | 'quality-gate'; cfg?: Record<string, unknown>; project?: boolean;
} = {}): Run {
  const i = ++n;
  const projectId = `sp-${i}`, runId = `sr-${i}`, suiteId = `ss-${i}`;
  db.prepare('INSERT INTO projects (id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
    .run(projectId, `Suite project ${i}`, '', repos[0], '#00e5ff', iso(), iso());
  if (opts.commands !== false) {
    const cmd = typeof opts.commands === 'string' ? opts.commands : SUITE;
    saveCheckSettings(projectId, { repos: Object.fromEntries(repos.map((r) => [r, { testCommand: cmd }])) });
  }
  db.prepare(`INSERT INTO workflows (id,name,description,status,target_repos,created_at,started_at,template_id,run_number,project_id)
              VALUES (?,?,'','running','[]',?,?,'tpl',1,?)`).run(runId, `Suite run ${i}`, iso(), iso(), projectId);
  const agentIds: string[] = [], buildIds: string[] = [];
  repos.forEach((repo, k) => {
    const agentId = `sa-${i}-${k}`, buildId = `sb-${i}-${k}`;
    db.prepare(`INSERT INTO agents (id,name,machine,repo_path,repo_name,agent_type,status,last_seen,session_id) VALUES (?,?,'mac',?,?,'claude','idle',?,?)`)
      .run(agentId, `cart-${i}-${k}`, repo, path.basename(repo), iso(), `sess-${i}-${k}`);
    io.connect(agentId);
    db.prepare(`INSERT INTO workflow_steps (id,workflow_id,name,description,position_x,position_y,executor_type,executor_id,
                  executor_config,auto_advance,depends_on,created_at,status,result,started_at,completed_at)
                VALUES (?,?,?,?,300,50,'claude-code',?,?,1,'[]',?,'completed','built',?,?)`)
      .run(buildId, runId, `Build ${k}`, 'Build the thing.', agentId, JSON.stringify({ prompt: 'Build the thing.' }), iso(), iso(), iso());
    agentIds.push(agentId); buildIds.push(buildId);
  });
  const type = opts.type ?? 'suite';
  const cfg = type === 'suite'
    ? { fallbackGate: 'test', maxCycles: 2, routingRules: [{ id: 'r1', condition: 'contains', value: 'STATUS: FAIL', nextStepId: buildIds[0] }], ...opts.cfg }
    : { gateType: 'test', maxRetries: 2, ...opts.cfg };
  db.prepare(`INSERT INTO workflow_steps (id,workflow_id,name,description,position_x,position_y,executor_type,executor_id,
                executor_config,auto_advance,depends_on,created_at,status)
              VALUES (?,?,'Full Suite','',300,200,?,?,?,1,?,?,'pending')`)
    .run(suiteId, runId, type, agentIds[0], JSON.stringify(cfg), JSON.stringify(buildIds), iso());
  return { runId, suiteId, buildIds, agentIds, projectId };
}

const stepOf = (id: string) => {
  const r = db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(id) as Record<string, string>;
  return { ...r, cfg: JSON.parse(r.executor_config || '{}') as Record<string, unknown> };
};
const runStatus = (id: string) => (db.prepare('SELECT status FROM workflows WHERE id = ?').get(id) as { status: string }).status;
// Twice: the first pass runs the suite, the second dispatches whatever its verdict sent back.
const go = async () => { for (let k = 0; k < 2; k++) { tickWorkflowsOnce(); await executorSettled(); } };
const promptsTo = (agentId: string) => io.emissions.filter((e) => e.room === `agent:${agentId}`).map((e) => JSON.stringify(e.payload));

// ── The ways a suite step ends ──────────────────────────────────────────────────────────

test('green: every repo\'s command runs in its own repo, on the server — no cartridge is asked', async () => {
  const a = gitRepo(), b = gitRepo();
  fs.writeFileSync(path.join(a, 'ok.txt'), '1'); fs.writeFileSync(path.join(b, 'ok.txt'), '1');
  const r = makeRun([a, b]);
  const before = r.agentIds.map((id) => promptsTo(id).length);
  await go();
  const s = stepOf(r.suiteId);
  assert.equal(s.status, 'completed', s.result);
  assert.match(s.result, /^STATUS: PASS/);
  assert.match(s.result, /no agent ran it/);
  assert.equal(suiteRuns(a), 1); assert.equal(suiteRuns(b), 1);
  assert.deepEqual(r.agentIds.map((id) => promptsTo(id).length), before, 'a cartridge was sent something for a server-run suite');
  assert.equal(s.dispatched_prompt || '', '');
  assert.equal(s.executor_type, 'suite');
});

test('several repos: all must pass — one red repo is a red suite', async () => {
  const a = gitRepo(), b = gitRepo();
  fs.writeFileSync(path.join(a, 'ok.txt'), '1');
  const r = makeRun([a, b]);
  await go();
  const s = stepOf(r.suiteId);
  assert.notEqual(s.status, 'completed');
  assert.equal((s.cfg._suite as { passed: boolean }).passed, false);
  assert.match(String(s.cfg.lastFeedback ?? s.result), /STATUS: FAIL/);
});

test('an unchanged tree is never run twice: a second suite on the same code reuses the pass', async () => {
  const a = gitRepo();
  fs.writeFileSync(path.join(a, 'ok.txt'), '1');
  await (async () => { makeRun([a]); await go(); })();
  assert.equal(suiteRuns(a), 1);
  const second = makeRun([a]);
  await go();
  const s = stepOf(second.suiteId);
  assert.equal(s.status, 'completed');
  assert.match(s.result, /already passed on exactly this code; not run again/);
  assert.equal(suiteRuns(a), 1, 'the suite was executed again on an unchanged tree');
  // The record says WHICH run the pass stands on, so the dashboard can name its time.
  const repo = (s.cfg._suite as { repos: { outcome: string; reusedAt?: string }[] }).repos[0];
  assert.equal(repo.outcome, 'reused');
  assert.ok(!Number.isNaN(Date.parse(repo.reusedAt ?? '')), `reusedAt is not a time: ${repo.reusedAt}`);
});

test('red → the work step gets the output and STATUS: FAIL; red and unchanged is not run again; out of trips it waits for a person', async () => {
  const a = gitRepo();
  const r = makeRun([a]);            // maxCycles: 2
  await go();
  // Trip 1: back to Build 0, with the command's own output.
  let s = stepOf(r.suiteId), b = stepOf(r.buildIds[0]);
  assert.equal(s.status, 'pending');
  assert.equal(s.cfg.currentRetry, 1);
  assert.notEqual(b.status, 'completed', 'the work step was not sent back');
  const sent = promptsTo(r.agentIds[0]).join('\n') + JSON.stringify(b.cfg) + (b.dispatched_prompt || '');
  assert.match(sent, /STATUS: FAIL/);
  assert.match(sent, /SUITE-RED-OUTPUT/, 'the work step was not given the suite\'s output');
  assert.equal(suiteRuns(a), 1);

  // The agent "finishes" having changed nothing: the suite is NOT executed again.
  assert.ok(completeStepFromSignal(r.buildIds[0], 'done, nothing changed'));
  await go();
  s = stepOf(r.suiteId);
  assert.equal(suiteRuns(a), 1, 'a failed suite was re-run on an unchanged tree');
  assert.equal(s.cfg.currentRetry, 2);
  assert.match(String(s.cfg.lastFeedback), /nothing has changed since it last failed/);

  // Out of trips: held for a person — the run has not failed and nothing downstream was skipped.
  assert.ok(completeStepFromSignal(r.buildIds[0], 'done, nothing changed again'));
  await go();
  s = stepOf(r.suiteId);
  assert.ok(blockedHoldOf(s.cfg), `expected a hold, got ${s.status}: ${s.result.slice(0, 200)}`);
  assert.ok(!('error' in suiteHoldOf(r.suiteId)));
  assert.equal(runStatus(r.runId), 'running');
  assert.equal(suiteRuns(a), 1);
  assert.match(s.result, /still red after 2 trips/);

  // What Needs You offers on it.
  const labels = actionsFor({ reason: 'blocked-on-person', stepId: r.suiteId } as Parameters<typeof actionsFor>[0])!.map((x) => x.label);
  assert.deepEqual(labels, ['Fixed — run again', 'Run on base', 'Run anyway']);

  // Continue without a change: still not executed, held again.
  assert.ok(continueBlocked(r.suiteId).ok);
  await go();
  assert.equal(suiteRuns(a), 1);
  assert.ok(blockedHoldOf(stepOf(r.suiteId).cfg));

  // "Run anyway" executes it, unchanged tree or not.
  assert.ok(rerunSuite(r.suiteId, { force: true }).ok);
  await go();
  assert.equal(suiteRuns(a), 2, '"Run anyway" did not execute the command');
  assert.ok(blockedHoldOf(stepOf(r.suiteId).cfg), 'still red: still yours');
  assert.equal(stepOf(r.suiteId).cfg._force, undefined, 'the force mark outlived its one run');

  // Fix it and continue: runs (the tree changed), passes, the step completes.
  fs.writeFileSync(path.join(a, 'ok.txt'), '1');
  assert.ok(continueBlocked(r.suiteId).ok);
  await go();
  s = stepOf(r.suiteId);
  assert.equal(suiteRuns(a), 3);
  assert.equal(s.status, 'completed');
  assert.equal(blockedHoldOf(s.cfg), null);
  assert.match(s.result, /^STATUS: PASS/);
});

test('red with NO loop-back rule: the work step just before the suite still gets the output (a rule naming that step changes nothing)', async () => {
  const a = gitRepo();
  const r = makeRun([a], { cfg: { routingRules: [] } });
  await go();
  const s = stepOf(r.suiteId), b = stepOf(r.buildIds[0]);
  assert.equal(s.cfg.currentRetry, 1);
  assert.notEqual(b.status, 'completed', 'the work step was not sent back');
  const sent = promptsTo(r.agentIds[0]).join('\n') + JSON.stringify(b.cfg) + (b.dispatched_prompt || '');
  assert.match(sent, /SUITE-RED-OUTPUT/, 'the work step was not given the suite\'s output');
});

test('"back to the work" gives the trips back: a red result goes to the work step again', async () => {
  const a = gitRepo();
  const r = makeRun([a], { cfg: { maxCycles: 0 } });
  await go();
  assert.ok(blockedHoldOf(stepOf(r.suiteId).cfg), 'no trips: held at once');
  assert.equal(stepOf(r.buildIds[0]).status, 'completed');
  db.prepare('UPDATE workflow_steps SET executor_config = json_set(executor_config, \'$.maxCycles\', 1) WHERE id = ?').run(r.suiteId);
  fs.writeFileSync(path.join(a, 'unrelated.txt'), 'x');        // a change that does not fix it
  assert.ok(rerunSuite(r.suiteId, { backToWork: true }).ok);
  await go();
  assert.equal(stepOf(r.suiteId).cfg.currentRetry, 1);
  assert.notEqual(stepOf(r.buildIds[0]).status, 'completed');
  assert.equal(rerunSuite(r.suiteId).ok, false, 'a suite that is not held accepted a re-run');
});

test('timed out: a red result that says so', async () => {
  const a = gitRepo();
  fs.writeFileSync(path.join(a, 'slow.js'), 'setTimeout(()=>{},60000)\n');
  const r = makeRun([a], { commands: `${NODE} slow.js`, cfg: { maxCycles: 0 } });
  db.prepare('UPDATE project_check_settings SET suite_timeout_ms = 400 WHERE project_id = ?').run(r.projectId);
  assert.equal(checkSettings(r.projectId).suiteTimeoutMs, 400);
  await go();
  const s = stepOf(r.suiteId);
  assert.match(s.result, /TIMED OUT/);
  assert.ok(blockedHoldOf(s.cfg));
});

test('a command that modifies the checkout says how many files, and which', async () => {
  const a = gitRepo();
  fs.writeFileSync(path.join(a, 'ok.txt'), '1');
  fs.writeFileSync(path.join(a, 'writes.js'), "require('fs').writeFileSync('coverage.out','x')\n");
  const r = makeRun([a], { commands: `${NODE} writes.js` });
  await go();
  const s = stepOf(r.suiteId);
  assert.equal(s.status, 'completed');
  assert.match(s.result, /The command itself changed 1 file in the checkout: coverage\.out/);
});

test('run on base: the full command in a throwaway checkout of the base commit — the work is untouched, the step keeps its state', async () => {
  const a = gitRepo();
  // main is green; the feature branch deletes ok.txt.
  fs.writeFileSync(path.join(a, 'ok.txt'), '1'); git(a, 'add', '-A'); git(a, 'commit', '-q', '-m', 'green');
  git(a, 'checkout', '-q', '-b', 'feature');
  fs.rmSync(path.join(a, 'ok.txt')); git(a, 'add', '-A'); git(a, 'commit', '-q', '-m', 'break it');
  const r = makeRun([a], { cfg: { maxCycles: 0 } });
  await go();
  assert.ok(blockedHoldOf(stepOf(r.suiteId).cfg));
  const head = git(a, 'rev-parse', 'HEAD');
  assert.ok(runSuiteOnBase(r.suiteId).ok);
  assert.equal(runSuiteOnBase(r.suiteId).ok, false, 'two base runs at once');
  await executorSettled();
  const s = stepOf(r.suiteId);
  const base = s.cfg._baseRun as { running: boolean; verdict: string; summary: string; text: string };
  assert.equal(base.running, false);
  assert.equal(base.verdict, 'green', base.text);
  assert.match(base.summary, /this work turned it red/);
  assert.ok(blockedHoldOf(s.cfg), 'the base run changed the step\'s own state');
  assert.equal(git(a, 'rev-parse', 'HEAD'), head);
  assert.equal(git(a, 'status', '--porcelain'), '');
  assert.equal(git(a, 'worktree', 'list').split('\n').length, 1, 'the throwaway checkout was left behind');
  // …and a base that was already red says so.
  const c = gitRepo();
  git(c, 'checkout', '-q', '-b', 'feature'); fs.writeFileSync(path.join(c, 'x.txt'), 'x'); git(c, 'add', '-A'); git(c, 'commit', '-q', '-m', 'work');
  const r2 = makeRun([c], { cfg: { maxCycles: 0 } });
  await go();
  assert.ok(runSuiteOnBase(r2.suiteId).ok);
  await executorSettled();
  assert.equal((stepOf(r2.suiteId).cfg._baseRun as { verdict: string }).verdict, 'red');
});

test('delta: with a delta command, the repo\'s next run compares with the last commit the suite passed at', async () => {
  const a = gitRepo();
  fs.writeFileSync(path.join(a, 'ok.txt'), '1'); git(a, 'add', '-A'); git(a, 'commit', '-q', '-m', 'green');
  const green = git(a, 'rev-parse', 'HEAD');
  const first = makeRun([a]);
  saveCheckSettings(first.projectId, { repos: { [a]: { testCommand: SUITE, deltaTestCommand: `${NODE} check.js {base}` } } });
  await go();
  assert.equal(stepOf(first.suiteId).status, 'completed');
  assert.ok(ran.some((x) => x.repo === a && x.command === SUITE), 'the first run has no base: the full command');
  fs.writeFileSync(path.join(a, 'more.txt'), 'x'); git(a, 'add', '-A'); git(a, 'commit', '-q', '-m', 'more');
  const second = makeRun([a]);
  saveCheckSettings(second.projectId, { repos: { [a]: { testCommand: SUITE, deltaTestCommand: `${NODE} check.js {base}` } } });
  await go();
  const s = stepOf(second.suiteId);
  assert.equal(s.status, 'completed', s.result);
  assert.ok(ran.some((x) => x.repo === a && x.command === `${NODE} check.js ${green}`), 'the delta command was not run with {base} filled in');
  assert.match(s.result, new RegExp(`delta against ${green.slice(0, 12)}`));
});

test('a suite cut off by a restart is run again, not left running forever', async () => {
  const a = gitRepo();
  fs.writeFileSync(path.join(a, 'ok.txt'), '1'); fs.writeFileSync(path.join(a, 'restart.txt'), '1');
  const r = makeRun([a]);
  // What a restart leaves: `running`, marked server-run, and no process running it.
  db.prepare("UPDATE workflow_steps SET status = 'running', started_at = ?, executor_config = json_set(executor_config, '$._serverSuite', json('true')) WHERE id = ?").run(iso(), r.suiteId);
  assert.ok(isServerRunConfig(stepOf(r.suiteId).cfg));
  const before = suiteRuns(a);
  await go(); await go();
  assert.equal(stepOf(r.suiteId).status, 'completed', stepOf(r.suiteId).result);
  assert.equal(suiteRuns(a), before + 1);
});

// ── The step types that become a suite, and the fallbacks ───────────────────────────────

test('a plain `test` quality gate is run by the server too, where the project has a test command', async () => {
  const a = gitRepo();
  fs.writeFileSync(path.join(a, 'ok.txt'), '1'); fs.writeFileSync(path.join(a, 'qg.txt'), '1');
  const r = makeRun([a], { type: 'quality-gate' });
  const before = promptsTo(r.agentIds[0]).length;
  await go();
  const s = stepOf(r.suiteId);
  assert.equal(s.status, 'completed', s.result);
  assert.match(s.result, /^STATUS: PASS/);
  assert.equal(promptsTo(r.agentIds[0]).length, before);
  assert.equal(s.executor_type, 'quality-gate');
});

for (const fallbackGate of ['test', 'standard'] as const) {
  test(`no test command: the suite step is the ${fallbackGate} agent gate it replaced — dispatched, judged by the agent`, async () => {
    const a = gitRepo();
    const r = makeRun([a], { commands: false, cfg: { fallbackGate } });
    const before = suiteRuns(a);
    await go();
    let s = stepOf(r.suiteId);
    assert.equal(s.status, 'running');
    assert.equal(s.executor_type, 'suite');
    assert.equal(isServerRunConfig(s.cfg), false);
    assert.ok((s.dispatched_prompt || '').length > 50, 'nothing was dispatched to the cartridge');
    if (fallbackGate === 'standard') assert.match(s.dispatched_prompt, /SCOPE|complete set|work standard/i);
    assert.equal(suiteRuns(a), before, 'the server ran a command nobody configured');
    assert.ok(completeStepFromSignal(r.suiteId, 'STATUS: PASS\nall green'));
    await go();
    s = stepOf(r.suiteId);
    assert.equal(s.status, 'completed');
  });
}

test('a suite that stands where the Work Standard Check goes: green on the server, THEN the audit on a cartridge — told the suite passed', async () => {
  const a = gitRepo();
  fs.writeFileSync(path.join(a, 'ok.txt'), '1'); fs.writeFileSync(path.join(a, 'std.txt'), '1');
  const r = makeRun([a], { cfg: { fallbackGate: 'standard' } });
  await go();
  let s = stepOf(r.suiteId);
  assert.equal(suiteRuns(a), 1, 'the server did not run the suite first');
  assert.equal(s.status, 'running', 'a green suite ended the step without the audit');
  assert.equal(isServerRunConfig(s.cfg), false);
  assert.match(s.dispatched_prompt, /THE FULL SUITE ALREADY PASSED[^\n]*Do not run it again/);
  assert.match(s.dispatched_prompt, /SCOPE|complete set/i, 'the audit is not the work standard preset');
  // The auditor fails it: back to the work, and the next pass runs suite-then-audit again.
  assert.ok(completeStepFromSignal(r.suiteId, 'STATUS: FAIL\nThe set was not enumerated.'));
  await go();
  assert.notEqual(stepOf(r.buildIds[0]).status, 'completed', 'a failed audit did not send the work back');
  fs.writeFileSync(path.join(a, 'more.txt'), '1');
  assert.ok(completeStepFromSignal(r.buildIds[0], 'enumerated'));
  await go();
  s = stepOf(r.suiteId);
  assert.equal(suiteRuns(a), 2, 'the code changed: the suite runs again before the audit');
  assert.equal(s.status, 'running');
  assert.ok(completeStepFromSignal(r.suiteId, 'STATUS: PASS\ncovered'));
  await go();
  assert.equal(stepOf(r.suiteId).status, 'completed');
  // A suite that replaced a plain test gate asks nobody anything (the first test in this file).
});

test('a quality gate that stops being server-run is judged by its agent again (no stale server mark)', async () => {
  const a = gitRepo();
  const r = makeRun([a], { type: 'quality-gate', commands: false });
  db.prepare("UPDATE workflow_steps SET executor_config = json_set(executor_config, '$._serverSuite', json('true')) WHERE id = ?").run(r.suiteId);
  await go();
  const s = stepOf(r.suiteId);
  assert.equal(s.status, 'running');
  assert.equal(isServerRunConfig(s.cfg), false);
  assert.ok(completeStepFromSignal(r.suiteId, 'STATUS: PASS'));
  await go();
  assert.equal(stepOf(r.suiteId).status, 'completed');
});

test('a workflow with a suite step gets no Work Standard gate appended', () => {
  const steps = [
    { id: 'w1', executorType: 'claude-code', executorId: 'x', executorConfig: {}, dependsOn: [] },
    { id: 's1', executorType: 'suite', executorId: 'x', executorConfig: { fallbackGate: 'test' }, dependsOn: ['w1'] },
  ];
  assert.equal(withStandardGate(steps).length, 2);
  assert.equal(withStandardGate([steps[0]]).length, 2, 'control: without a gate one IS appended');
});

// ── Every built-in template ─────────────────────────────────────────────────────────────

runStandardTemplateSeed(db);
interface TplStep { id: string; name: string; executor_type: string; executor_config: string; depends_on: string; description: string }
const templates = () => (db.prepare(
  `SELECT id, name FROM workflows WHERE template_id IS NULL AND name IN (${STANDARD_TEMPLATE_NAMES.map(() => '?').join(',')})`,
).all(...STANDARD_TEMPLATE_NAMES) as { id: string; name: string }[]).map((t) => ({
  ...t,
  steps: db.prepare('SELECT * FROM workflow_steps WHERE workflow_id = ?').all(t.id) as TplStep[],
}));
const FULL_SUITE_WORDING = /\b(run|re-?run)\b[^.\n]{0,40}\b(the\s+)?(full|whole|entire|complete)\s+(test\s+)?suite\b/i;

test('templates: the seed holds every standard template', () => {
  assert.equal(templates().length, STANDARD_TEMPLATE_NAMES.length);
});

test('templates: no agent `test` gate is left — each is a suite step that names its fallback and its way back to the work (a rule, or the work step just before it)', () => {
  let suites = 0;
  for (const t of templates()) {
    const ids = new Map(t.steps.map((s) => [s.id, s]));
    for (const s of t.steps) {
      const cfg = JSON.parse(s.executor_config || '{}') as Record<string, unknown>;
      if (s.executor_type === 'quality-gate') {
        assert.notEqual((cfg.gateType as string) || 'test', 'test', `${t.name} / ${s.name} still asks an agent to run the suite`);
      }
      if (s.executor_type !== 'suite') continue;
      suites++;
      assert.ok(['test', 'standard'].includes(String(cfg.fallbackGate)), `${t.name} / ${s.name} names no fallback gate`);
      const rules = (cfg.routingRules as { value?: string; nextStepId?: string }[] | undefined) ?? [];
      const fail = rules.find((r) => String(r.value).includes('STATUS: FAIL'));
      const NO_WORK = ['suite', 'quality-gate', 'connector', 'decision'];
      if (!fail) {
        // No rule: the engine retries the steps the suite waits on — one of them must be work.
        const deps = (JSON.parse(s.depends_on || '[]') as string[]).map((d) => ids.get(d)).filter(Boolean);
        assert.ok(deps.some((d) => !NO_WORK.includes(d!.executor_type)), `${t.name} / ${s.name} has no way back to the work on a red suite`);
        continue;
      }
      const target = ids.get(String(fail!.nextStepId));
      assert.ok(target, `${t.name} / ${s.name} routes to a step that does not exist`);
      assert.ok(!['suite', 'quality-gate', 'connector', 'decision'].includes(target!.executor_type), `${t.name} / ${s.name} routes a red suite to "${target!.name}", which does no work`);
      // Upstream: reachable by walking the suite's dependencies.
      const seen = new Set<string>();
      const walk = (id: string) => { if (seen.has(id)) return; seen.add(id); for (const d of JSON.parse(ids.get(id)?.depends_on || '[]') as string[]) walk(d); };
      walk(s.id);
      assert.ok(seen.has(target!.id), `${t.name} / ${s.name} routes to "${target!.name}", which is not upstream of it`);
    }
  }
  // 7 since Workflows that fit the map retired the epic loops' and CE Phase 5's (TEMPLATE_ANSWERS).
  assert.ok(suites >= 7, `expected the 7 converted suite steps, found ${suites}`);
});

test('templates: "run the full suite" is said only behind a marker, and a template that has a marker has a suite step', () => {
  for (const t of templates()) {
    let marked = false;
    for (const s of t.steps) {
      // The suite step itself may say it: with a command nobody is sent it, without one it IS the old gate.
      if (s.executor_type === 'suite') continue;
      const texts = [s.description, ...Object.values(JSON.parse(s.executor_config || '{}') as Record<string, unknown>).filter((v): v is string => typeof v === 'string')];
      for (const text of texts) {
        if (hasSuiteMarker(text)) marked = true;
        const outside = text.replace(/\[\[FULL_SUITE\|[\s\S]*?\]\]/g, '');
        assert.doesNotMatch(outside, FULL_SUITE_WORDING, `${t.name} / ${s.name} tells an agent to run the full suite outside a marker`);
      }
    }
    if (marked) assert.ok(t.steps.some((s) => s.executor_type === 'suite'), `${t.name} retires "run the full suite" but has no suite step to run it`);
  }
});

// ── The wording table (1d) ──────────────────────────────────────────────────────────────

test('wording: no command → exactly what it said before; command → the shared line; delta → the command with {base}', () => {
  const text = 'Build it. [[FULL_SUITE|Run the full suite and paste the result.]] Then report.';
  assert.equal(resolveSuiteMarkers(text, null), 'Build it. Run the full suite and paste the result. Then report.');
  assert.equal(legacySuiteWording(text), 'Build it. Run the full suite and paste the result. Then report.');
  const withCmd = resolveSuiteMarkers(text, { testCommand: 'npm test', deltaTestCommand: '' });
  assert.equal(withCmd, 'Build it. Run the tests you wrote or changed. The server runs the full suite once at the end. Then report.');
  const withDelta = resolveSuiteMarkers(text, { testCommand: 'npm test', deltaTestCommand: 'npx jest --changedSince={base}' }, 'abc1234');
  assert.match(withDelta, /To run only what your change affects: `npx jest --changedSince=abc1234`\./);
  assert.doesNotMatch(withDelta, /\[\[|\{base\}/);
  assert.equal(resolveSuiteMarkers('no marker here', { testCommand: 'x', deltaTestCommand: '' }), 'no marker here');
});

test('wording: decided per repo at dispatch — a configured repo gets the new line, any other repo the old one', () => {
  const configured = gitRepo(), plain = gitRepo();
  const r = makeRun([configured]);
  void r;
  const text = 'A. [[FULL_SUITE|Run the full suite.]]';
  assert.equal(suiteWordingFor(text, configured), 'A. Run the tests you wrote or changed. The server runs the full suite once at the end.');
  assert.equal(suiteWordingFor(text, plain), 'A. Run the full suite.');
  assert.equal(suiteWordingFor(text, ''), 'A. Run the full suite.');
});
