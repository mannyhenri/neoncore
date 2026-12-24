/**
 * RUN ONLY WHAT CHANGED — a check NeonCore already ran, and that PASSED, is not run again while the
 * code is byte-for-byte the same (lib/check-results.ts).
 *
 *   · the fingerprint: one hash of the working tree as it is on disk — committed, uncommitted and
 *     untracked files, not gitignored ones — taken without touching the repo's own index. The local
 *     implementation and the runner's (agent/runner/repo-ops.js) give the same answer; a folder that
 *     is not a git repo, and a runner too old to know the op, give none — and then nothing is reused.
 *   · the rule: reuse only a PASS, of the same command over the same test files, in the same checkout
 *     on the same machine, at the same fingerprint — and only when the run left the tree as it found
 *     it. A failure, a timeout, a changed file, "run anyway": the command runs.
 *   · the SET: every place the server runs a check command — the baseline, the check after a stage,
 *     the re-check, the retest, an epic's locked tests, an epic's QA command. Each is driven twice on
 *     an unchanged tree; the second time must execute nothing.
 */
import './helpers/isolated-db.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import express from 'express';
import type { Server } from 'node:http';
import db from '../src/db.js';
import { installStubIO } from './helpers/stub-io.js';
import goalPilotsRouter from '../src/routes/goal-pilots.ts';
import qaRouter from '../src/routes/qa.ts';
import { getPilot, stagesOf, createPilotRow } from '../src/lib/goal-pilot.ts';
import { advancePilot, stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';
import { getContract, createContract, updateContract, type Criterion } from '../src/lib/acceptance-contract.ts';
import { settleAcceptanceForTests } from '../src/lib/acceptance-runner.ts';
import { createEpic, planFeature } from '../src/lib/roadmap.ts';
import { epicQaSettled } from '../src/lib/qa/epic-acceptance.ts';
import { latestEpicRun } from '../src/lib/qa/epic-qa-store.ts';
import { clearChannels } from '../src/lib/channels.ts';
import {
  localRepoAccess, remoteRepoAccess, setRepoAccessForTests, sha256, type RepoAccess,
} from '../src/lib/repo-access.ts';
import { checkSession, checkStats, CHECK_SITES, type CheckSite } from '../src/lib/check-results.ts';
// @ts-expect-error — plain JS module, no types
import * as runnerOps from '../../agent/runner/repo-ops.js';

const io = installStubIO();
const app = express();
app.use(express.json());
app.use('/api/goal-pilots', goalPilotsRouter);
app.use('/api/qa', qaRouter);
let server!: Server;
const base = await new Promise<string>((resolve) => {
  server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`));
});
after(() => { server.close(); stopGoalPilotRunner(); clearChannels(); setRepoAccessForTests(null); });

async function call(method: string, route: string, body?: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${base}${route}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json };
}
const post = (r: string, b?: unknown) => call('POST', r, b ?? {});
const NODE = JSON.stringify(process.execPath);
const git = (repo: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8' }).trim();

/** A git repo with one commit. realpath: macOS tmp is a symlink, and a repo path is compared as given. */
function gitRepo(): string {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cr-repo-')));
  git(repo, 'init', '-q');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'ignored/\n');
  fs.writeFileSync(path.join(repo, 'app.txt'), 'one');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'first');
  return repo;
}

// Every command the server executes anywhere goes through here: the count is the evidence.
const ran: { repo: string; command: string }[] = [];
const spy = (repo: string): RepoAccess => {
  const a = localRepoAccess(repo);
  return { ...a, run: (command, t) => { ran.push({ repo, command }); return a.run(command, t); } };
};
setRepoAccessForTests(spy);
const ranIn = (repo: string) => ran.filter((r) => r.repo === repo).length;

// ── the fingerprint ──────────────────────────────────────────────────────────────

test('fingerprint: the tree as it is on disk — same from the server and from a runner, and the repo\'s index is never touched', async () => {
  const repo = gitRepo();
  const runner = (_m: string, req: unknown) => runnerOps.handleRepoOp(req, { repos: [{ path: repo, name: 'r' }] });
  const both = [localRepoAccess(repo), remoteRepoAccess('m1', 'studio (runner)', repo, runner)];
  const trees = async () => {
    const [l, r] = await Promise.all(both.map((a) => a.fingerprint()));
    assert.equal(l.tree, r.tree, 'local and runner agree');
    assert.equal(l.head, r.head);
    return l;
  };
  const indexFile = path.join(repo, '.git', 'index');
  const indexBefore = fs.readFileSync(indexFile);
  const clean = await trees();
  assert.match(clean.tree, /^[0-9a-f]{40,64}$/);
  assert.equal(clean.head, git(repo, 'rev-parse', 'HEAD'));
  assert.equal((await trees()).tree, clean.tree, 'stable when nothing changed');

  // An uncommitted edit to a tracked file, and a new untracked file: each is a different tree.
  fs.writeFileSync(path.join(repo, 'app.txt'), 'two');
  const edited = await trees();
  assert.notEqual(edited.tree, clean.tree);
  fs.writeFileSync(path.join(repo, 'new.txt'), 'n');
  const added = await trees();
  assert.notEqual(added.tree, edited.tree);
  // A gitignored file is not part of it (a limit that is said in the docs: state outside git is not seen).
  fs.mkdirSync(path.join(repo, 'ignored'));
  fs.writeFileSync(path.join(repo, 'ignored', 'cache.bin'), 'x');
  assert.equal((await trees()).tree, added.tree);
  // Committing the same content does not change the tree — HEAD moves, the code did not.
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'second');
  const committed = await trees();
  assert.equal(committed.tree, added.tree);
  assert.notEqual(committed.head, clean.head);
  // Back to the first content: the first fingerprint again.
  fs.writeFileSync(path.join(repo, 'app.txt'), 'one');
  fs.rmSync(path.join(repo, 'new.txt'));
  assert.equal((await trees()).tree, clean.tree);

  // `since`: how many files differ from an earlier fingerprint.
  for (const a of both) {
    assert.equal((await a.fingerprint({ since: clean.tree })).changed, 0);
    assert.equal((await a.fingerprint({ since: added.tree })).changed, 2);
  }
  // `ignore`: a path left out — a change there is not seen, a change elsewhere still is.
  for (const a of both) {
    const before = await a.fingerprint({ ignore: ['logs/**'] });
    fs.mkdirSync(path.join(repo, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'logs', `${a.where}.log`), 'l');
    assert.equal((await a.fingerprint({ ignore: ['logs/**'] })).tree, before.tree);
    assert.notEqual((await a.fingerprint()).tree, before.tree);
    assert.equal((await a.fingerprint({ ignore: ['../x', '/etc'] })).tree, '', 'a path outside the repo is refused, not guessed');
  }
  fs.rmSync(path.join(repo, 'logs'), { recursive: true });

  // The repo's own index and status are exactly as they were after the test's own commits.
  git(repo, 'reset', '-q', '--hard', clean.head);
  const status = git(repo, 'status', '--porcelain');
  const idx = fs.readFileSync(indexFile);
  await trees();
  assert.equal(git(repo, 'status', '--porcelain'), status);
  assert.ok(fs.readFileSync(indexFile).equals(idx), 'the real index file is byte-identical after a fingerprint');
  assert.ok(indexBefore.length > 0);
  assert.deepEqual(fs.readdirSync(path.join(repo, '.git')).filter((f) => /lock|nc-fp/.test(f)), []);
});

test('no fingerprint: a folder that is not a git repo, a repo with no commit yet, an old runner — none throws', async () => {
  const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cr-plain-')));
  fs.writeFileSync(path.join(plain, 'a.txt'), 'a');
  assert.deepEqual(await localRepoAccess(plain).fingerprint(), { tree: '', head: '', changed: null });
  assert.equal((await runnerOps.fingerprintRepo(plain)).tree, '');
  // No commit yet: there IS a tree (the files), there is no HEAD.
  const fresh = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cr-fresh-')));
  git(fresh, 'init', '-q');
  fs.writeFileSync(path.join(fresh, 'a.txt'), 'a');
  const f = await localRepoAccess(fresh).fingerprint();
  assert.match(f.tree, /^[0-9a-f]{40,64}$/);
  assert.equal(f.head, '');
  assert.equal(git(fresh, 'status', '--porcelain'), '?? a.txt', 'nothing was staged in the real index');
  // A runner from before this op existed answers "unknown op": no fingerprint, so the check simply runs.
  const old = remoteRepoAccess('m1', 'old (runner)', plain, async (_m, req) => (req.op === 'fingerprint' ? { ok: false, error: 'unknown op "fingerprint"' } : { ok: true, run: { exitCode: 0, timedOut: false, output: '', durationMs: 1 } }));
  assert.equal((await old.fingerprint()).tree, '');
});

// ── the rule ─────────────────────────────────────────────────────────────────────

test('the reuse rule: only a pass, only on the identical tree, only when the run left the tree alone', async () => {
  const repo = gitRepo();
  const a = spy(repo);
  const files = [{ path: 't.mjs', sha256: sha256('t') }];
  const go = (command: string, opts: { force?: boolean; f?: typeof files; site?: CheckSite } = {}) =>
    checkSession(a, repo, { site: opts.site ?? 'stage', force: opts.force }).run(command, opts.f ?? files, 'AC-1');
  const PASS = `${NODE} -e "process.exit(0)"`;
  const FAIL = `${NODE} -e "process.exit(2)"`;

  // A pass, then nothing changed: reused — with the first run's evidence, and no time spent.
  const first = await go(PASS);
  assert.deepEqual([first.exitCode, first.reused], [0, false]);
  const n = ranIn(repo);
  const again = await go(PASS);
  assert.deepEqual([again.exitCode, again.reused, again.durationMs, again.output], [0, true, 0, first.output]);
  assert.ok(again.reusedFrom, 'says when it really ran');
  assert.equal(ranIn(repo), n, 'nothing was executed');
  // …from any site: the result belongs to the code, not to who asked.
  assert.equal((await go(PASS, { site: 'retest' })).reused, true);

  // "Run anyway".
  assert.equal((await go(PASS, { force: true })).reused, false);
  // Another command, or the same command over other test files: not the same check.
  assert.equal((await go(`${PASS} `.trim() + ' # other')).reused, false);
  assert.equal((await go(PASS, { f: [{ path: 't.mjs', sha256: sha256('edited') }] })).reused, false);

  // A failure is never reused, however many times it is asked.
  for (let i = 0; i < 3; i++) {
    const r = await go(FAIL);
    assert.deepEqual([r.exitCode, r.reused], [2, false]);
  }
  // Nor a timeout.
  process.env.NEONCORE_ACCEPTANCE_TIMEOUT_MS = '1000';
  try {
    const SLOW = `${NODE} -e "setTimeout(() => {}, 30000)"`;
    for (let i = 0; i < 2; i++) assert.deepEqual([(await go(SLOW)).timedOut, (await go(SLOW)).reused], [true, false]);
  } finally { delete process.env.NEONCORE_ACCEPTANCE_TIMEOUT_MS; }

  // Any change to the code — tracked or untracked — and the pass no longer stands.
  fs.writeFileSync(path.join(repo, 'app.txt'), 'changed');
  assert.equal((await go(PASS)).reused, false);
  assert.equal((await go(PASS)).reused, true);
  fs.writeFileSync(path.join(repo, 'brand-new.txt'), 'x');
  assert.equal((await go(PASS)).reused, false);
  // Changing it back brings the earlier pass back: same bytes, same result.
  fs.rmSync(path.join(repo, 'brand-new.txt'));
  assert.equal((await go(PASS)).reused, true);

  // A check that writes into the tree: its pass is recorded but never reused, and the count is kept.
  const DIRTY = `${NODE} -e "require('fs').appendFileSync('report.out', 'x')"`;
  assert.equal((await go(DIRTY)).reused, false);
  assert.equal((await go(DIRTY)).reused, false);
  const row = db.prepare("SELECT changed_files, fingerprint, fingerprint_after FROM check_results WHERE command = ? ORDER BY rowid DESC").get(DIRTY) as { changed_files: number; fingerprint: string; fingerprint_after: string };
  assert.equal(row.changed_files, 1);
  assert.notEqual(row.fingerprint, row.fingerprint_after);

  // Not a git repo: every run executes.
  const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cr-plain-')));
  const p = spy(plain);
  for (let i = 0; i < 2; i++) assert.equal((await checkSession(p, plain, { site: 'stage' }).run(PASS, [], 'AC-1')).reused, false);
  assert.equal(ranIn(plain), 2);

  // Another checkout of the very same code is not this checkout.
  const copy = gitRepo();
  assert.equal((await localRepoAccess(copy).fingerprint()).tree.length > 0, true);
  assert.equal((await checkSession(spy(copy), copy, { site: 'stage' }).run(PASS, files, 'AC-1')).reused, false);
});

test('a feature in several repos: a change in ANY of them and the check runs', async () => {
  const [front, back] = [gitRepo(), gitRepo()];
  const PASS = `${NODE} -e "process.exit(0)"`;
  const go = () => checkSession(spy(front), front, { site: 'stage', also: [{ repoPath: back, access: spy(back) }] }).run(PASS, [], 'AC-1');
  assert.equal((await go()).reused, false);
  assert.equal((await go()).reused, true);
  fs.writeFileSync(path.join(back, 'app.txt'), 'the server changed');
  assert.equal((await go()).reused, false, 'the other repo changed');
  assert.equal((await go()).reused, true);
  // The other repo cannot be reached: no fingerprint for the set, so no reuse.
  const blind = () => checkSession(spy(front), front, { site: 'stage', also: [{ repoPath: back, access: null }] }).run(PASS, [], 'AC-1');
  assert.equal((await blind()).reused, false);
  assert.equal((await blind()).reused, false);
});

// ── the set: every place the server runs a check ──────────────────────────────────

let n = 0;
function cartridge(repo: string): string {
  const id = `cr-agent-${++n}`;
  db.prepare(`INSERT INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, session_id, agent_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, `me/${path.basename(repo)}`, os.hostname(), repo, path.basename(repo), 'idle', new Date().toISOString(), `s-${id}`, 'claude');
  io.connect(id);
  return id;
}
function writeTest(repo: string, id: string, expected: string) {
  const rel = `acceptance/${id.toLowerCase()}.check.mjs`;
  fs.mkdirSync(path.join(repo, 'acceptance'), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), [
    "import fs from 'node:fs';",
    `const want = ${JSON.stringify(expected)};`,
    "let got = null; try { got = JSON.parse(fs.readFileSync('feature.json', 'utf8'))[" + JSON.stringify(id) + "]; } catch {}",
    `if (got !== want) { console.log('${id}: expected', JSON.stringify(want), 'got', JSON.stringify(got)); process.exit(1); }`,
    `console.log('${id}: ok');`,
  ].join('\n'));
  return { criterionId: id, files: [rel], command: `${NODE} ${rel}` };
}
function implement(repo: string, id: string, value: string) {
  const f = path.join(repo, 'feature.json');
  const cur = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
  cur[id] = value;
  fs.writeFileSync(f, JSON.stringify(cur));
}
const stage = (pilotId: string, kind: string, i = 0) => stagesOf(pilotId).filter((s) => s.kind === kind)[i];
function finishRun(runId: string) {
  const t = new Date().toISOString();
  db.prepare(`UPDATE workflow_steps SET status = 'completed', result = 'Done: the step', completed_at = ? WHERE workflow_id = ?`).run(t, runId);
  db.prepare(`UPDATE workflows SET status = 'completed', completed_at = ? WHERE id = ?`).run(t, runId);
}
const lastCheck = (pilotId: string) => { const v = getContract(pilotId)!.verifications; return v[v.length - 1]; };
const reusedOf = (results: { criterionId: string; reused?: boolean }[]) => results.map((r) => [r.criterionId, r.reused === true]);

/** A pilot whose tests are under review in a git repo: AC-1 already built (passes), AC-2 not (fails). */
async function underReview() {
  const repo = gitRepo();
  const agent = cartridge(repo);
  // involvement: 'hands-on' — the tests wait for the person. On balanced, a change's test that already passes (AC-1) goes back to the test writer first (evaluateApproval).
  // lane: 'pipeline' — this file exercises the explicit, planner-staged pipeline; the full-pipeline lane at size large is the only one the planner designs (test/fast-lane.test.ts, lib/feature-tiers.ts).
  const c = await post('/api/goal-pilots', { intake: { goal: `Expenses ${++n}`, context: 'c', workType: 'feature', done: 'd', size: 'large', involvement: 'hands-on', lane: 'pipeline' }, plannerAgentId: agent });
  assert.equal(c.status, 201, JSON.stringify(c.json));
  const pilotId = c.json.pilot.id as string;
  const rid = () => getPilot(pilotId)!.currentRequestId;
  const criteria = [
    { text: 'When an owner saves an expense of 12.50, the system shall list it.', expect: 'save 12.50 → the list shows 12.50', verify: 'test', onScreen: true },
    { text: 'When expenses exist in March, the system shall total them.', expect: '12.50 + 7.25 in March → March total 19.75', verify: 'test', onScreen: true },
  ];
  for (const result of [{ status: 'complete', brief: { promise: 'The owner sees the month\'s profit without opening a spreadsheet', summary: 'Expenses next to income.' }, criteria }, { stages: [{ template: 'Feature Validation', title: 'Build and test it' }] }]) {
    const r = await post(`/api/goal-pilots/requests/${rid()}/submit`, { result });
    assert.equal(r.status, 200, JSON.stringify(r.json));
  }
  assert.equal((await post(`/api/goal-pilots/${pilotId}/accept-plan`, {})).status, 200);
  assert.equal((await post(`/api/goal-pilots/${pilotId}/start`, { repos: [{ repoPath: repo, agentType: 'claude' }] })).status, 200);
  implement(repo, 'AC-1', 'one');
  const tests = [writeTest(repo, 'AC-1', 'one'), writeTest(repo, 'AC-2', 'two')];
  assert.equal((await post(`/api/goal-pilots/requests/${getContract(pilotId)!.requestId}/submit`, { result: { tests } })).status, 200);
  await settleAcceptanceForTests();
  return { pilotId, repo };
}

type Site = { site: CheckSite; twice: () => Promise<void> };
const sites: Site[] = [
  {
    // "Run them now" on the review screen. AC-1 already passes (that is what the screen then says).
    site: 'baseline',
    twice: async () => {
      const { pilotId, repo } = await underReview();
      const run = async (body = {}) => { assert.equal((await post(`/api/goal-pilots/${pilotId}/acceptance/run`, body)).status, 202); await settleAcceptanceForTests(); return getContract(pilotId)!.baseline!; };
      const first = await run({ force: true });
      assert.deepEqual(first.results.map((r) => r.passed), [true, false]);
      const before = ranIn(repo);
      const second = await run();
      assert.deepEqual(reusedOf(second.results), [['AC-1', true], ['AC-2', false]], 'the pass is reused, the failure runs');
      assert.equal(ranIn(repo), before + 1);
      const third = await run({ force: true });
      assert.deepEqual(reusedOf(third.results), [['AC-1', false], ['AC-2', false]]);
      assert.equal(ranIn(repo), before + 3);
    },
  },
  {
    // The check after a stage, and "check again" on it.
    site: 'stage',
    twice: async () => {
      const { pilotId, repo } = await underReview();
      assert.equal((await post(`/api/goal-pilots/${pilotId}/acceptance/approve`, { confirmPassing: true })).status, 200);
      await settleAcceptanceForTests();
      assert.equal(getContract(pilotId)!.status, 'locked');
      implement(repo, 'AC-2', 'two');
      const before = ranIn(repo);
      finishRun(stage(pilotId, 'workflow').runId);
      advancePilot(pilotId);
      await settleAcceptanceForTests();
      // The work changed the tree: both ran, both pass.
      assert.deepEqual([lastCheck(pilotId).passing, reusedOf(lastCheck(pilotId).results)], [2, [['AC-1', false], ['AC-2', false]]]);
      assert.equal(ranIn(repo), before + 2);
      // The same stage checked again with nothing changed: zero commands.
      const st = stage(pilotId, 'workflow');
      db.prepare("UPDATE goal_pilot_stages SET status = 'verifying', verify_state = 'error' WHERE id = ?").run(st.id);
      db.prepare("UPDATE goal_pilots SET phase = 'paused' WHERE id = ?").run(pilotId);
      const again = await post(`/api/goal-pilots/${pilotId}/stages/${st.id}/verify`);
      assert.equal(again.status, 200, JSON.stringify(again.json));
      await settleAcceptanceForTests();
      assert.deepEqual([lastCheck(pilotId).passing, reusedOf(lastCheck(pilotId).results)], [2, [['AC-1', true], ['AC-2', true]]]);
      assert.equal(ranIn(repo), before + 2, 'the re-check executed nothing');
      // …and "run anyway" executes both.
      db.prepare("UPDATE goal_pilot_stages SET status = 'verifying', verify_state = 'error' WHERE id = ?").run(st.id);
      db.prepare("UPDATE goal_pilots SET phase = 'paused' WHERE id = ?").run(pilotId);
      assert.equal((await post(`/api/goal-pilots/${pilotId}/stages/${st.id}/verify`, { force: true })).status, 200);
      await settleAcceptanceForTests();
      assert.deepEqual(reusedOf(lastCheck(pilotId).results), [['AC-1', false], ['AC-2', false]]);
      assert.equal(ranIn(repo), before + 4);
    },
  },
  {
    // A delivered feature, tested again — right after its last stage check, nothing changed since.
    site: 'retest',
    twice: async () => {
      const { pilotId, repo } = await underReview();
      assert.equal((await post(`/api/goal-pilots/${pilotId}/acceptance/approve`, { confirmPassing: true })).status, 200);
      await settleAcceptanceForTests();
      finishRun(stage(pilotId, 'workflow').runId);
      advancePilot(pilotId);
      await settleAcceptanceForTests();
      assert.equal(getPilot(pilotId)!.phase, 'completed');
      const before = ranIn(repo);
      const retest = async (body = {}) => { assert.equal((await post(`/api/goal-pilots/${pilotId}/acceptance/retest`, body)).status, 202); await settleAcceptanceForTests(); return lastCheck(pilotId); };
      // AC-1 passed at the stage check on this very tree: reused. AC-2 failed there: it runs.
      assert.deepEqual(reusedOf((await retest()).results), [['AC-1', true], ['AC-2', false]]);
      assert.equal(ranIn(repo), before + 1);
      assert.deepEqual(reusedOf((await retest({ force: true })).results), [['AC-1', false], ['AC-2', false]]);
      assert.equal(ranIn(repo), before + 3);
    },
  },
  ...(['epic', 'qa-command'] as const).map((site): Site => ({
    // An epic's QA run: every feature's locked tests, then the epic's own QA command.
    site,
    twice: async () => {
      const repo = gitRepo();
      const projectId = `cr-p-${++n}`;
      db.prepare(`INSERT INTO projects (id, name, description, primary_repo, color, created_at, updated_at, qa_command) VALUES (?,?,'',?,'#fff',?,?,?)`)
        .run(projectId, `P${n}`, repo, '2026-01-01', '2026-01-01', '');
      const epic = createEpic(projectId, { name: `Epic ${n}` });
      const QA = `${NODE} -e "console.log('gate ok')"`;
      db.prepare('UPDATE epics SET qa_command = ? WHERE id = ?').run(QA, epic.id);
      const doneAt = new Date().toISOString();
      const goalId = `cr-g-${++n}`;
      db.prepare(`INSERT INTO goals (id, name, description, status, created_at, updated_at, project_id, position, origin, done_at) VALUES (?,?,'','achieved',?,?,?,?,'planned',?)`)
        .run(goalId, `Feature ${n}`, '2026-01-01', '2026-01-01', projectId, n, doneAt);
      planFeature(goalId, { epicId: epic.id });
      const pilot = createPilotRow({ goalId, plannerAgentId: 'nobody', intake: { goal: 'x' } });
      implement(repo, 'AC-1', 'one');
      const t = [writeTest(repo, 'AC-1', 'one'), writeTest(repo, 'AC-2', 'two')];
      const criteria: Criterion[] = t.map((x) => ({ id: x.criterionId, text: `${x.criterionId} holds`, expect: 'it does', verify: 'test' as const }));
      const c = createContract({ pilotId: pilot.id, goalId, criteria, repoPath: repo, agentType: 'claude' });
      updateContract(c.id, {
        status: 'locked',
        tests: t.map((x) => { const content = fs.readFileSync(path.join(repo, x.files[0]), 'utf8'); return { criterionId: x.criterionId, command: x.command, files: [{ path: x.files[0], sha256: sha256(content), bytes: content.length, content }] }; }),
      });
      const qa = async (body = {}) => {
        // A failed check REOPENS the feature (lib/qa/fix-loop.ts), and QA runs on a finished epic:
        // the person marks it done again, untouched, before asking for the next run.
        db.prepare("UPDATE goals SET status = 'achieved', done_at = ? WHERE id = ?").run(doneAt, goalId);
        const r = await post(`/api/qa/epics/${epic.id}/run`, body);
        assert.equal(r.status, 200, JSON.stringify(r.json));
        await epicQaSettled();
        return latestEpicRun(epic.id)!.checks.filter((k) => k.kind !== 'checklist').map((k) => [k.kind, k.criterionId, k.passed, k.reused === true]);
      };
      assert.deepEqual(await qa(), [['test', 'AC-1', true, false], ['test', 'AC-2', false, false], ['qa-command', '', true, false]]);
      const before = ranIn(repo);
      // Nothing changed: the two passes are reused — one a locked test, one the QA command — the failure runs.
      assert.deepEqual(await qa(), [['test', 'AC-1', true, true], ['test', 'AC-2', false, false], ['qa-command', '', true, true]]);
      assert.equal(ranIn(repo), before + 1);
      assert.deepEqual(await qa({ force: true }), [['test', 'AC-1', true, false], ['test', 'AC-2', false, false], ['qa-command', '', true, false]]);
      assert.equal(ranIn(repo), before + 4);
    },
  })),
  {
    // A test build's checks ("Run QA now"): the project's test command, then the locked tests of the
    // features in the build — in the build worktree at the commit, which is where the runs are counted.
    site: 'test-build',
    twice: async () => {
      const { cutTestBuild, settleTestBuildsForTests, getTestBuild, buildWorktreePath } = await import('../src/lib/test-builds.ts');
      const { addEntry } = await import('../src/lib/project-changelog.ts');
      const { saveCheckSettings } = await import('../src/lib/project-checks.ts');
      const repo = gitRepo();
      const projectId = `cr-p-${++n}`;
      db.prepare(`INSERT INTO projects (id, name, description, primary_repo, color, created_at, updated_at, qa_command) VALUES (?,?,'',?,'#fff',?,?,?)`)
        .run(projectId, `P${n}`, repo, '2026-01-01', '2026-01-01', '');
      const SUITE = `${NODE} -e "console.log('suite ok')"`;
      saveCheckSettings(projectId, { repos: { [repo]: { testCommand: SUITE } } });
      const goalId = `cr-g-${++n}`;
      db.prepare(`INSERT INTO goals (id, name, description, status, created_at, updated_at, project_id, position, origin, done_at) VALUES (?,?,'','achieved',?,?,?,?,'planned',?)`)
        .run(goalId, `Feature ${n}`, '2026-01-01', '2026-01-01', projectId, n, new Date().toISOString());
      const pilot = createPilotRow({ goalId, plannerAgentId: 'nobody', intake: { goal: 'x' } });
      implement(repo, 'AC-1', 'one');
      const t = [writeTest(repo, 'AC-1', 'one'), writeTest(repo, 'AC-2', 'two')];
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '-m', 'feature');
      const criteria: Criterion[] = t.map((x) => ({ id: x.criterionId, text: `${x.criterionId} holds`, expect: 'it does', verify: 'test' as const }));
      const c = createContract({ pilotId: pilot.id, goalId, criteria, repoPath: repo, agentType: 'claude' });
      updateContract(c.id, {
        status: 'locked',
        tests: t.map((x) => { const content = fs.readFileSync(path.join(repo, x.files[0]), 'utf8'); return { criterionId: x.criterionId, command: x.command, files: [{ path: x.files[0], sha256: sha256(content), bytes: content.length, content }] }; }),
      });
      addEntry(projectId, { kind: 'added', title: `Feature ${n}`, body: 'It works.', goalId });
      const wt = buildWorktreePath(projectId, repo);
      const qa = async (opts = {}) => {
        const { build } = await cutTestBuild(projectId, { qaOnly: true, ...opts });
        await settleTestBuildsForTests();
        return getTestBuild(build.id)!.verdict!.checks.map((k) => [k.kind, k.criterionId, k.passed, k.reused]);
      };
      assert.deepEqual(await qa(), [['suite', '', true, false], ['test', 'AC-1', true, false], ['test', 'AC-2', false, false]]);
      const before = ranIn(wt);
      // Nothing changed: the two passes are reused — the suite and a locked test — the failure runs.
      assert.deepEqual(await qa(), [['suite', '', true, true], ['test', 'AC-1', true, true], ['test', 'AC-2', false, false]]);
      assert.equal(ranIn(wt), before + 1);
      assert.deepEqual(await qa({ force: true }), [['suite', '', true, false], ['test', 'AC-1', true, false], ['test', 'AC-2', false, false]]);
      assert.equal(ranIn(wt), before + 4);
    },
  },
  {
    // The server-run suite step (lib/suite-step.ts): passed on this code → not executed again;
    // "Run anyway" executes it; a red result is never reused as a verdict, and never re-run unchanged.
    site: 'suite',
    twice: async () => {
      const { runSuite } = await import('../src/lib/suite-step.ts');
      const { saveCheckSettings, checkSettings } = await import('../src/lib/project-checks.ts');
      const repo = gitRepo();
      const projectId = `cr-suite-${++n}`;
      db.prepare(`INSERT INTO projects (id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,?,'',?,'#fff',?,?)`)
        .run(projectId, `P${n}`, repo, '2026-01-01', '2026-01-01');
      const CMD = `${NODE} -e "process.exit(require('fs').existsSync('green.txt')?0:1)"`;
      saveCheckSettings(projectId, { repos: { [repo]: { testCommand: CMD } } });
      const targets = [{ checkout: repo, home: repo.toLowerCase(), commands: { testCommand: CMD, deltaTestCommand: '' } }];
      const suite = (force = false) => runSuite(targets, { projectId, settings: checkSettings(projectId), force, accessFor: spy });
      const executed = () => ran.filter((r) => r.repo === repo && r.command === CMD).length;
      // Red: run once, then not again on the same tree — and never called a pass.
      assert.equal((await suite()).repos[0].outcome, 'ran');
      const red = await suite();
      assert.equal(red.passed, false);
      assert.equal(red.repos[0].outcome, 'unchanged');
      assert.equal(executed(), 1, 'a failed suite was executed again on an unchanged tree');
      // Green: run once, reused after, executed again only on "Run anyway".
      fs.writeFileSync(path.join(repo, 'green.txt'), '1');
      assert.equal((await suite()).repos[0].outcome, 'ran');
      const again = await suite();
      assert.equal(again.passed, true);
      assert.equal(again.repos[0].outcome, 'reused');
      assert.equal(executed(), 2);
      assert.equal((await suite(true)).repos[0].outcome, 'ran');
      assert.equal(executed(), 3);
    },
  },
  {
    // The security checks the server runs with the suite (lib/suite-step.ts, SECURITY_CHECKS): each
    // command by the same rule as the suite's own — red is not run again unchanged, green is reused.
    site: 'security',
    twice: async () => {
      const { runSuite } = await import('../src/lib/suite-step.ts');
      const { saveCheckSettings, checkSettings, SECURITY_CHECKS } = await import('../src/lib/project-checks.ts');
      for (const check of SECURITY_CHECKS) {
        const repo = gitRepo();
        const projectId = `cr-sec-${++n}`;
        db.prepare(`INSERT INTO projects (id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,?,'',?,'#fff',?,?)`)
          .run(projectId, `P${n}`, repo, '2026-01-01', '2026-01-01');
        const CMD = `${NODE} -e "process.exit(require('fs').existsSync('clean-${check}.txt')?0:1)"`;
        const security = { ...Object.fromEntries(SECURITY_CHECKS.map((c) => [c, ''])), [check]: CMD } as Record<(typeof SECURITY_CHECKS)[number], string>;
        saveCheckSettings(projectId, { security: { [repo]: security } });
        const targets = [{ checkout: repo, home: repo.toLowerCase(), commands: null, security }];
        const suite = (force = false) => runSuite(targets, { projectId, settings: checkSettings(projectId), force, accessFor: spy });
        const executed = () => ran.filter((r) => r.repo === repo && r.command === CMD).length;
        const one = async (force = false) => { const res = await suite(force); return { passed: res.passed, outcome: res.repos[0].security.find((s) => s.check === check)!.outcome }; };
        assert.deepEqual(await one(), { passed: false, outcome: 'ran' });
        assert.deepEqual(await one(), { passed: false, outcome: 'unchanged' });
        assert.equal(executed(), 1, `a failed ${check} check was executed again on an unchanged tree`);
        fs.writeFileSync(path.join(repo, `clean-${check}.txt`), '1');
        assert.deepEqual(await one(), { passed: true, outcome: 'ran' });
        assert.deepEqual(await one(), { passed: true, outcome: 'reused' });
        assert.equal(executed(), 2);
        assert.deepEqual(await one(true), { passed: true, outcome: 'ran' });
        assert.equal(executed(), 3);
      }
    },
  },
];

test('the sites under test are the complete set of places the server runs a check', () => {
  assert.deepEqual(sites.map((s) => s.site).sort(), [...CHECK_SITES].sort());
  // And no code path runs a check command around the recorder: `.run(` on a repo access with the
  // check timeout appears in exactly one file.
  const src = path.join(import.meta.dirname, '..', 'src');
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.ts') && /\.run\([^)]*checkTimeoutMs\(\)/.test(fs.readFileSync(p, 'utf8'))) hits.push(path.relative(src, p));
    }
  };
  walk(src);
  assert.deepEqual(hits, ['lib/check-results.ts']);
});

for (const s of sites) {
  test(`site "${s.site}": a pass on an unchanged tree is not executed again; a failure is; "run anyway" runs everything`, s.twice);
}

// ── the measurement ──────────────────────────────────────────────────────────────

test('what was run and what was reused is counted, per feature', async () => {
  const { pilotId } = await underReview();
  const run = async (body = {}) => { await post(`/api/goal-pilots/${pilotId}/acceptance/run`, body); await settleAcceptanceForTests(); };
  await run({ force: true });
  await run();
  const s = checkStats({ pilotId });
  // submit ran a baseline of its own or not — count from what this test did at the least.
  assert.ok(s.ran >= 3, JSON.stringify(s));
  assert.equal(s.reused, 1);
  assert.ok(s.ranMs > 0 && s.savedMs > 0);
  assert.equal(s.notReusable.noFingerprint, 0);
  const api = await call('GET', `/api/goal-pilots/${pilotId}/acceptance/checks`);
  assert.equal(api.status, 200);
  assert.deepEqual(api.json.stats, s);
  assert.ok(api.json.checks.length >= 4 && api.json.checks[0].outcome);
});
