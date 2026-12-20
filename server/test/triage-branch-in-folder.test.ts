/**
 * A BUG IS WORKED ON A BRANCH IN ITS REPOSITORY'S OWN FOLDER — AND MERGED WHEN THE OWNER APPROVES.
 *
 * REQUESTED (the owner, 2026-12-17): "why are there new worktrees open for these? I'd rather
 * they're worked on a branch instead … I do not want to see a series of folders appearing and not
 * being merged" and "use the current dev/main branch, create branch to do the bug, do the work and
 * then I approve in neoncore when done and you merge automatically and then the branch is deleted."
 *
 * SCOPE — 10 things, on REAL git repositories (only the cartridge, `gh` and the test runs are played):
 *   1 no worktree, no extra cartridge   the sandbox has no such operation; the repo's own cartridge is asked
 *   2 the branch                        bug/<KEY> from the folder's base branch, made when code work starts (reproduce)
 *   3 the pull request                  only the bug's work is committed; the folder goes back to its base branch
 *   4 Approve                           merges, deletes the branch (here and on origin), brings the base up to date
 *   5 one bug at a time per folder      the second waits, and starts by itself when the first leaves
 *   6 never under someone's work        EVERY reason a folder is not free → the bug waits, the folder is untouched
 *   9 Retry at the pull request step   the bug goes back on its branch (or waits for the folder), then opens it
 *   7 EVERY way a bug leaves the folder  (each resting outcome of reproduce / fix / pull_request, and each hand-over)
 *                                       → back on the base branch, unfinished work kept on the branch
 *   8 Approve is refused                for EVERY stage × state but a fix waiting for review; a failed merge changes nothing
 *   9 a bug left from the worktree days  (each state it can be in) holds nothing after a restart; one mid-stage is asked again IN the repository
 *  11 Close                            (the owner, 2026-12-17: "a bug that is fixed or obsolete I should have an option to close")
 *                                       for EVERY stage × state but closed: it stops there, nothing more is asked, the folder is given back,
 *                                       Jira is not touched; Retry brings it back
 *  10 the bug furthest along goes first   for EVERY pair of agent stages queued on one cartridge, whatever the order they were asked in
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import { AGENT_STAGES, ISSUE_STATES, STAGES, TRANSITIONS, type Stage } from '../src/lib/triage/types.ts';
import { createSource, createIssue, getIssue, eventsOf, updateIssue, updateSettings } from '../src/lib/triage/store.ts';
import { setMessengerJira } from '../src/lib/triage/messenger.ts';
import { dispatchRequest, setTriageSender, openRequest, sweepTriageRequests } from '../src/lib/triage/dispatch.ts';
import { commitWork, realSandbox, setSandbox } from '../src/lib/triage/sandbox.ts';
import {
  applyOutcome, approveIssue, closeIssue, followUp, handOver, manualHandOver, resumeIssues, retryIssue, setEngineJira, startStage, submitTriageResult, sweepTriage, triageSettled,
} from '../src/lib/triage/engine.ts';

installStubIO();
Object.assign(process.env, { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com' });

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nc-branch-in-folder-')));
process.on('exit', () => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* leave it */ } });
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const write = (repo: string, rel: string, text: string) => { fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true }); fs.writeFileSync(path.join(repo, rel), text); };

/** What was lying in the folder, untracked, before any bug: it is nobody's to commit. */
const MINE = ['notes/mine.txt', 'scratch.log'];
let n = 0;
/** A repository on `main` with an origin, a cartridge open in it, and the owner's untracked files. */
function makeRepo(): string {
  fresh();
  const name = `shop-${++n}`; const repo = path.join(ROOT, name); const origin = path.join(ROOT, `${name}.git`);
  git(ROOT, 'init', '-q', '--bare', '-b', 'main', origin);
  git(ROOT, 'init', '-q', '-b', 'main', repo);
  write(repo, 'src/total.js', 'module.exports = (a, b) => a - b;\n');
  write(repo, 'README.md', 'shop\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'first');
  git(repo, 'remote', 'add', 'origin', origin); git(repo, 'push', '-q', '-u', 'origin', 'main');
  for (const f of MINE) write(repo, f, 'mine\n');
  db.prepare(`INSERT OR REPLACE INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, agent_type) VALUES (?, ?, 'box', ?, ?, 'idle', ?, 'claude')`)
    .run(`cart-${name}`, `box/${name}`, repo, name, new Date().toISOString());
  return repo;
}
const cartridgeOf = (repo: string) => `cart-${path.basename(repo)}`;
const branchOf = (repo: string) => git(repo, 'rev-parse', '--abbrev-ref', 'HEAD');
const branches = (repo: string) => git(repo, 'branch', '--format=%(refname:short)').split('\n').filter(Boolean).sort();
const remoteBranches = (repo: string) => git(repo, 'ls-remote', '--heads', 'origin').split('\n').filter(Boolean).map((l) => l.split('refs/heads/')[1]).sort();
const tracked = (repo: string) => git(repo, 'status', '--porcelain', '--untracked-files=no');
const filesOf = (repo: string, ref: string) => git(repo, 'ls-tree', '-r', '--name-only', ref).split('\n').filter(Boolean).sort();

// ── what is played ─────────────────────────────────────────────────────────────────────────
setMessengerJira(() => ({ addComment: async () => ({ id: '1' }), addLabels: async () => null, transitionTo: async () => true, addRemoteLink: async () => null, close: async () => 'Done' }));
setEngineJira(() => ({
  search: async () => [], getIssue: async () => { throw new Error('none'); }, comments: async () => [],
  myself: async () => ({ accountId: 'svc', displayName: 'NeonCore' }), createIssue: async () => ({ key: 'X-1' }), addRemoteLink: async () => null,
}));
const sent: { agentId: string; prompt: string }[] = [];
setTriageSender((agentId, prompt) => { sent.push({ agentId, prompt }); return { ok: true }; });

let pr = { state: 'OPEN' as 'OPEN' | 'MERGED' | 'CLOSED', reviewDecision: '', mergeCommit: '', reviewComments: [] as string[] };
let mergeFails = '';
let prFails = '';
const prs: { cwd: string; branch: string; base: string; existing?: string }[] = [];
setSandbox({
  agentFor: (repo) => (db.prepare('SELECT id FROM agents WHERE repo_path = ?').get(repo) as { id: string } | undefined)?.id,
  // The reproduction passes once src/total.js adds; the suite always passes.
  runCommand: async (cwd, command) => ({ code: command.includes('suite') || fs.readFileSync(path.join(cwd, 'src/total.js'), 'utf8').includes('a + b') ? 0 : 1, output: `ran ${command}` }),
  // GitHub is played: the commit and the push are real, the PR is a URL.
  openPr: async (cwd, i) => {
    if (prFails) throw new Error(prFails);
    await commitWork(cwd, i.title, i.ignore);
    git(cwd, 'push', '-q', '-u', 'origin', i.branch);
    prs.push({ cwd, branch: i.branch, base: i.base, existing: i.existing });
    return i.existing || `https://github.com/acme/${path.basename(cwd)}/pull/${prs.length}`;
  },
  prState: async () => pr,
  isReleased: async () => false,
  // The merge GitHub would do: on origin, from a throw-away clone.
  mergePr: async (cwd) => {
    if (mergeFails) throw new Error(mergeFails);
    const branch = prs.filter((p) => p.cwd === cwd).pop()!.branch;
    const tmp = fs.mkdtempSync(path.join(ROOT, 'merge-'));
    git(ROOT, 'clone', '-q', git(cwd, 'remote', 'get-url', 'origin'), tmp);
    git(tmp, 'merge', '-q', '--no-ff', '-m', `merge ${branch}`, `origin/${branch}`);
    git(tmp, 'push', '-q', 'origin', 'main');
    return git(tmp, 'rev-parse', 'HEAD');
  },
});

function source(repo: string) {
  return createSource({
    name: `src-${Math.random()}`, jiraBaseUrl: 'https://acme.atlassian.net', authEnv: { email: 'JIRA_EMAIL', token: 'JIRA_TOKEN' },
    projects: ['SHOP'], repoFor: { SHOP: repo }, triageAgentId: cartridgeOf(repo), testCommand: 'npm run suite',
  });
}
let k = 0;
function bug(src: ReturnType<typeof source>, stage: Stage = 'code_check') {
  const i = createIssue({ sourceId: src.id, issueKey: `SHOP-${++k}`, projectKey: 'SHOP', summary: 'Totals are wrong', description: 'Steps…', reporterId: 'rep-1', reporterName: 'Rita' });
  return updateIssue(i.id, { stage, state: 'working' });
}
/** Let everything queued run, and the sweep hand on what waits. */
async function settle() { for (let i = 0; i < 4; i++) { await triageSettled(); await sweepTriage(Date.now() + i); await triageSettled(); } }
/** The cartridge answers the bug's open request. */
async function answer(issueId: string, result: Record<string, unknown>) {
  const req = openRequest(issueId);
  assert.ok(req && req.status === 'pending', `no request is open for ${getIssue(issueId)!.issueKey} at ${getIssue(issueId)!.stage} (${getIssue(issueId)!.state})`);
  submitTriageResult(req.id, result);
  await settle();
}
const REPRO = { reproduced: true, testFile: 'test/total.test.js', command: 'npm test -- total', tried: 'added 1 and 2' };
const FIXED = { fixed: true, cause: 'a minus instead of a plus', summary: 'use +' };
const cartridgeWritesTheTest = (repo: string) => write(repo, 'test/total.test.js', "test('adds', () => { expect(total(1, 2)).toBe(3); });\n");
const cartridgeFixes = (repo: string) => write(repo, 'src/total.js', 'module.exports = (a, b) => a + b;\n');
const trail = (id: string) => eventsOf(id).map((e) => e.summary).join('\n');
const holds = (id: string) => { const i = getIssue(id)!; return !!i.repoPath && i.worktreePath === i.repoPath; };

/** A bug taken to the point where it holds its folder on bug/<KEY>, at reproduce. */
async function holding(repo: string, src = source(repo)) {
  const issue = bug(src);
  await startStage(issue.id);
  await answer(issue.id, { verdict: 'plausible', files: ['src/total.js'], reason: 'it subtracts' });
  assert.equal(getIssue(issue.id)!.stage, 'reproduce');
  assert.equal(branchOf(repo), `bug/${issue.issueKey}`);
  return getIssue(issue.id)!;
}

/** A clean slate — per test, not per subtest (a beforeEach would also run between the steps of one flow). */
function fresh() {
  sent.length = 0; prs.length = 0; mergeFails = ''; prFails = '';
  pr = { state: 'OPEN', reviewDecision: '', mergeCommit: '', reviewComments: [] };
  updateSettings({ paused: false, dailyDispatchCap: 100000 });
}

// ── 1–4: one bug, from the code check to the merge ─────────────────────────────────────────

test('1–4 · a bug is worked on bug/<KEY> in the repo folder by its own cartridge; Approve merges and deletes the branch', async (t) => {
  const repo = makeRepo();
  const issue = bug(source(repo));
  const foldersBefore = fs.readdirSync(ROOT).sort();

  await t.test('1 · the sandbox makes no worktree and launches no cartridge', () => {
    for (const gone of ['createWorkspace', 'launch']) assert.ok(!(gone in realSandbox), `sandbox.${gone} is still there`);
  });

  await startStage(issue.id);
  await t.test('1 · the code check is asked of the cartridge open in the repo, read-only, on the base branch — no branch yet', () => {
    assert.deepEqual(sent.map((s) => s.agentId), [cartridgeOf(repo)]);
    assert.match(sent[0].prompt, new RegExp(repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(sent[0].prompt, /READ ONLY/);
    assert.equal(branchOf(repo), 'main');
    assert.deepEqual(branches(repo), ['main']);
    assert.equal(getIssue(issue.id)!.repoPath, repo);
    assert.equal(holds(issue.id), false);
  });

  await answer(issue.id, { verdict: 'plausible', files: ['src/total.js'], reason: 'it subtracts' });
  await t.test('2 · reproduce starts bug/<KEY> from main, in the folder itself', () => {
    const now = getIssue(issue.id)!;
    assert.equal(now.stage, 'reproduce');
    assert.equal(branchOf(repo), `bug/${issue.issueKey}`);
    assert.equal(git(repo, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'main'), 'it starts where main is');
    assert.deepEqual([now.branch, now.baseBranch, now.worktreePath], [`bug/${issue.issueKey}`, 'main', repo]);
    assert.equal(sent.at(-1)!.agentId, cartridgeOf(repo));
    assert.match(sent.at(-1)!.prompt, new RegExp(`branch bug/${issue.issueKey}`));
    assert.deepEqual(fs.readdirSync(ROOT).sort(), foldersBefore, 'no new folder appeared');
  });

  cartridgeWritesTheTest(repo);
  await answer(issue.id, REPRO);
  assert.equal(getIssue(issue.id)!.stage, 'fix', trail(issue.id));
  cartridgeFixes(repo);
  await answer(issue.id, FIXED);

  await t.test('3 · the pull request carries the bug\'s work only, and the folder is back on main', () => {
    const now = getIssue(issue.id)!;
    assert.deepEqual([now.stage, now.state], ['follow_up', 'waiting_review'], trail(issue.id));
    assert.match(now.prUrl, /\/pull\/\d+$/);
    assert.equal(branchOf(repo), 'main');
    assert.equal(tracked(repo), '');
    assert.equal(holds(issue.id), false);
    assert.deepEqual(filesOf(repo, now.branch), ['README.md', 'src/total.js', 'test/total.test.js'], 'the owner\'s untracked files were not committed');
    for (const f of MINE) assert.ok(fs.existsSync(path.join(repo, f)), `${f} is still in the folder`);
    assert.deepEqual(remoteBranches(repo), [now.branch, 'main'].sort());
    assert.doesNotMatch(fs.readFileSync(path.join(repo, 'src/total.js'), 'utf8'), /a \+ b/, 'main does not have the fix before it is approved');
  });

  await t.test('4 · Approve merges it, deletes the branch here and on origin, and brings main up to date', async () => {
    const done = await approveIssue(issue.id);
    assert.deepEqual([done.state, done.outcome], ['fixed', 'merged']);
    assert.ok(done.prMergeCommit && done.fixedAt);
    assert.deepEqual(branches(repo), ['main']);
    assert.deepEqual(remoteBranches(repo), ['main']);
    assert.equal(branchOf(repo), 'main');
    assert.match(fs.readFileSync(path.join(repo, 'src/total.js'), 'utf8'), /a \+ b/, 'main has the fix');
    assert.equal(git(repo, 'rev-parse', 'HEAD'), done.prMergeCommit);
    for (const f of MINE) assert.ok(fs.existsSync(path.join(repo, f)));
    assert.match(trail(issue.id), /approved in NeonCore/);
    assert.deepEqual(fs.readdirSync(ROOT).filter((f) => !f.startsWith('merge-')).sort(), foldersBefore, 'no folder was left behind');
  });
});

test('4 · a pull request a person merged on GitHub: the branch is deleted here too', async () => {
  const repo = makeRepo();
  const issue = await holding(repo);
  cartridgeWritesTheTest(repo); await answer(issue.id, REPRO);
  cartridgeFixes(repo); await answer(issue.id, FIXED);
  assert.equal(getIssue(issue.id)!.state, 'waiting_review', trail(issue.id));
  const commit = await (await import('../src/lib/triage/sandbox.ts')).sandbox().mergePr(repo, getIssue(issue.id)!.prUrl);
  pr = { state: 'MERGED', reviewDecision: 'APPROVED', mergeCommit: commit, reviewComments: [] };
  await followUp(issue.id);
  assert.equal(getIssue(issue.id)!.state, 'fixed');
  assert.deepEqual(branches(repo), ['main']);
  assert.deepEqual(remoteBranches(repo), ['main']);
  assert.equal(git(repo, 'rev-parse', 'HEAD'), commit);
});

test('3 · a review round goes back to the same branch and the same pull request', async () => {
  const repo = makeRepo();
  const issue = await holding(repo);
  cartridgeWritesTheTest(repo); await answer(issue.id, REPRO);
  cartridgeFixes(repo); await answer(issue.id, FIXED);
  const first = getIssue(issue.id)!.prUrl;
  pr = { state: 'OPEN', reviewDecision: 'CHANGES_REQUESTED', mergeCommit: '', reviewComments: ['add a comment'] };
  await followUp(issue.id); await settle();
  assert.equal(getIssue(issue.id)!.stage, 'fix', trail(issue.id));
  assert.equal(branchOf(repo), `bug/${issue.issueKey}`, 'back on its branch');
  assert.match(sent.at(-1)!.prompt, /add a comment/);
  pr = { state: 'OPEN', reviewDecision: '', mergeCommit: '', reviewComments: [] };
  write(repo, 'src/total.js', '// adds\nmodule.exports = (a, b) => a + b;\n');
  await answer(issue.id, FIXED);
  const now = getIssue(issue.id)!;
  assert.deepEqual([now.state, now.prUrl], ['waiting_review', first], trail(issue.id));
  assert.equal(prs.at(-1)!.existing, first, 'no second pull request is opened');
  assert.equal(branchOf(repo), 'main');
  assert.match(git(repo, 'show', `origin/${now.branch}:src/total.js`), /\/\/ adds/);
});

// ── 5: one bug at a time per folder ────────────────────────────────────────────────────────

test('5 · the second bug of a repo waits for the folder and starts by itself when the first leaves', async () => {
  const repo = makeRepo(); const src = source(repo);
  const first = await holding(repo, src);
  const second = bug(src);
  await startStage(second.id);
  await answer(first.id, { reproduced: false, tried: 'nothing fails' });   // the cartridge is free again; the first is handed over
  // (the first left the folder: so start again with one that stays)
  const third = bug(src);
  await startStage(third.id); await settle();
  // second: code check asked → answer it; it must now WAIT only if someone holds the folder.
  await answer(second.id, { verdict: 'plausible', files: [], reason: 'yes' });
  const holder = getIssue(second.id)!;
  assert.equal(branchOf(repo), `bug/${holder.issueKey}`, 'the second bug has the folder now');
  await answer(third.id, { verdict: 'plausible', files: [], reason: 'yes' });
  const waiting = getIssue(third.id)!;
  assert.deepEqual([waiting.stage, waiting.state], ['reproduce', 'queued'], trail(third.id));
  assert.equal(holds(third.id), false);
  assert.match(trail(third.id), new RegExp(`${holder.issueKey} is being worked on there`));
  assert.ok(!openRequest(third.id), 'nothing is asked of the cartridge for a bug that waits');
  assert.equal(branchOf(repo), `bug/${holder.issueKey}`);

  await answer(second.id, { reproduced: false, tried: 'nothing fails' });
  const went = getIssue(third.id)!;
  assert.deepEqual([went.stage, went.state], ['reproduce', 'working'], trail(third.id));
  assert.equal(branchOf(repo), `bug/${went.issueKey}`, 'the third bug started by itself');
  assert.ok(openRequest(third.id));
});

// ── 6: never under someone's work ──────────────────────────────────────────────────────────

const NOT_FREE: { name: string; make: (repo: string) => void; clear: (repo: string) => void; says: RegExp }[] = [
  { name: 'uncommitted changes', make: (r) => write(r, 'README.md', 'my edit\n'), clear: (r) => { git(r, 'checkout', '--', 'README.md'); }, says: /uncommitted changes.*README\.md/ },
  { name: 'staged changes', make: (r) => { write(r, 'README.md', 'my edit\n'); git(r, 'add', 'README.md'); }, clear: (r) => { git(r, 'reset', '-q', '--hard'); }, says: /uncommitted changes.*README\.md/ },
  { name: 'another branch checked out', make: (r) => { git(r, 'checkout', '-q', '-b', 'feature/mine'); }, clear: (r) => { git(r, 'checkout', '-q', 'main'); }, says: /is on feature\/mine, not main/ },
  { name: 'Bug Triage paused', make: () => { updateSettings({ paused: true }); }, clear: () => { updateSettings({ paused: false }); }, says: /paused/ },
];
for (const c of NOT_FREE) {
  test(`6 · ${c.name}: the bug waits, the folder is untouched, and it starts by itself once the folder is free`, async () => {
    const repo = makeRepo();
    const issue = updateIssue(bug(source(repo), 'reproduce').id, { repoPath: repo });
    c.make(repo);
    const before = { branch: branchOf(repo), status: git(repo, 'status', '--porcelain'), branches: branches(repo) };
    await startStage(issue.id); await triageSettled();
    const now = getIssue(issue.id)!;
    assert.deepEqual([now.stage, now.state], ['reproduce', 'queued'], trail(issue.id));
    assert.match(trail(issue.id), c.says);
    assert.deepEqual({ branch: branchOf(repo), status: git(repo, 'status', '--porcelain'), branches: branches(repo) }, before, 'the folder was touched');
    assert.ok(!openRequest(issue.id));
    const events = eventsOf(issue.id).length;
    await settle();
    assert.equal(eventsOf(issue.id).length, events, 'the same reason is said once, not on every sweep');

    c.clear(repo);
    await settle();
    assert.deepEqual([getIssue(issue.id)!.state, branchOf(repo)], ['working', `bug/${issue.issueKey}`], trail(issue.id));
    assert.ok(openRequest(issue.id));
  });
}

test('6 · no cartridge open in the repo: handed over with what to do — none is launched', async () => {
  const repo = makeRepo();
  db.prepare('DELETE FROM agents WHERE repo_path = ?').run(repo);
  const src = createSource({ name: `src-${Math.random()}`, jiraBaseUrl: 'https://acme.atlassian.net', authEnv: { email: 'JIRA_EMAIL', token: 'JIRA_TOKEN' }, projects: ['SHOP'], repoFor: { SHOP: repo }, triageAgentId: 'x', testCommand: 'npm run suite' });
  const issue = bug(src);
  await startStage(issue.id);
  const now = getIssue(issue.id)!;
  assert.equal(now.state, 'handed_over');
  assert.match(String(now.findings.handOver), /no claude cartridge is open in .*shop-\d+ — open one there, then Retry/);
});

test('6 · a bug from the worktree days (its worktree path is not the repo) holds no folder and goes on in the repo', async () => {
  const repo = makeRepo(); const src = source(repo);
  const old = updateIssue(bug(src, 'code_check').id, { repoPath: repo, worktreePath: `${repo}-bug-OLD`, branch: 'bug/OLD', baseBranch: 'main', state: 'handed_over' });
  const fresh = await holding(repo, src);
  assert.equal(holds(old.id), false);
  assert.equal(holds(fresh.id), true);
  assert.equal(getIssue(fresh.id)!.state, 'working', 'the old bug did not block the folder');
});

// ── 7: every way out of the folder ─────────────────────────────────────────────────────────

type Exit = { name: string; stage: Stage; leave: (id: string) => Promise<unknown> };
const EXITS: Exit[] = [
  ...(['reproduce', 'fix', 'pull_request'] as const).flatMap((stage) => Object.entries(TRANSITIONS[stage])
    .filter(([, t]) => t.state !== 'working')
    .map(([outcome]) => ({ name: `${stage}: ${outcome}`, stage, leave: (id: string) => applyOutcome(id, outcome, 'because') }))),
  ...(['reproduce', 'fix'] as const).flatMap((stage) => [
    { name: `${stage}: handed over by the engine`, stage, leave: (id: string) => handOver(id, 'budget spent') },
    { name: `${stage}: taken over by a person`, stage, leave: (id: string) => manualHandOver(id, 'mine') },
  ]),
];

test('7 · the set of exits is every resting outcome of the code stages, and every hand-over', () => {
  assert.deepEqual(EXITS.map((e) => e.name).sort(), [
    'fix: handed over by the engine', 'fix: taken over by a person', 'fix: too_complex',
    'pull_request: awaiting_review',
    'reproduce: handed over by the engine', 'reproduce: not_reproduced', 'reproduce: taken over by a person',
  ]);
});

for (const e of EXITS) {
  test(`7 · ${e.name} → the folder is back on main, the unfinished work is kept on the branch`, async () => {
    const repo = makeRepo();
    const issue = await holding(repo);
    updateIssue(issue.id, { stage: e.stage });
    write(repo, 'src/half.js', 'half done\n');
    write(repo, 'README.md', 'half an edit\n');
    await e.leave(issue.id); await triageSettled();
    assert.equal(branchOf(repo), 'main', trail(issue.id));
    assert.equal(tracked(repo), '', 'main is clean');
    assert.equal(holds(issue.id), false);
    assert.equal(fs.readFileSync(path.join(repo, 'README.md'), 'utf8'), 'shop\n');
    assert.deepEqual(branches(repo), [issue.branch, 'main'].sort(), 'the branch is kept: it has work');
    assert.deepEqual(filesOf(repo, issue.branch), ['README.md', 'src/half.js', 'src/total.js'], 'the work is on the branch — and the owner\'s files are not');
    for (const f of MINE) assert.ok(fs.existsSync(path.join(repo, f)), `${f} is still in the folder`);
    assert.match(trail(issue.id), /back on main/);
  });
}

test('7 · a bug that leaves with no work done: its empty branch is deleted', async () => {
  const repo = makeRepo();
  const issue = await holding(repo);
  await handOver(issue.id, 'nothing to do');
  assert.equal(branchOf(repo), 'main');
  assert.deepEqual(branches(repo), ['main']);
  assert.match(trail(issue.id), /had no work and was deleted/);
});

// ── 8: Approve is only for a fix waiting for review ────────────────────────────────────────

test('8 · Approve is refused for every stage × state but follow-up / waiting for review', async () => {
  const repo = makeRepo(); const src = source(repo);
  let refused = 0;
  for (const stage of STAGES) {
    for (const state of ISSUE_STATES) {
      if (stage === 'follow_up' && state === 'waiting_review') continue;
      const i = updateIssue(bug(src).id, { stage, state, repoPath: repo, prUrl: 'https://github.com/acme/shop/pull/1', branch: 'bug/X', baseBranch: 'main' });
      await assert.rejects(approveIssue(i.id), /only a fix waiting for review can be approved/, `${stage}/${state}`);
      refused++;
    }
  }
  assert.equal(refused, STAGES.length * ISSUE_STATES.length - 1);
  await assert.rejects(approveIssue('nope'), /not found/);
  assert.equal(prs.length, 0);
});

test('8 · a merge GitHub refuses changes nothing: still waiting for review, with the reason', async () => {
  const repo = makeRepo();
  const issue = await holding(repo);
  cartridgeWritesTheTest(repo); await answer(issue.id, REPRO);
  cartridgeFixes(repo); await answer(issue.id, FIXED);
  mergeFails = 'the base branch policy prohibits the merge';
  await assert.rejects(approveIssue(issue.id), /could not merge the pull request: the base branch policy prohibits the merge/);
  const now = getIssue(issue.id)!;
  assert.deepEqual([now.stage, now.state], ['follow_up', 'waiting_review']);
  assert.deepEqual(branches(repo), [now.branch, 'main'].sort());
  assert.match(trail(issue.id), /could not merge/);
  mergeFails = '';
  assert.equal((await approveIssue(issue.id)).state, 'fixed', 'and it can be approved again');
});

// ── 9 a bug left from the worktree days ─────────────────────────────────────────────────────
// Before 2026-12-17 a bug had its own worktree (<repo>-bug-<KEY>) and its own cartridge there.
// Those folders are gone; a row that still points at one must not wait for it for ever.
for (const state of ['working', 'handed_over', 'labelled'] as const) {
  test(`9 worktree days · a ${state} bug at code_check: holds nothing after a restart${state === 'working' ? ', and is asked again in the repository' : ''}`, async () => {
    const repo = makeRepo(); const src = source(repo);
    const issue = bug(src);
    const old = `${repo}-bug-${issue.issueKey}`;
    updateIssue(issue.id, { repoPath: repo, worktreePath: old, branch: `bug/${issue.issueKey}`, baseBranch: 'main', state });
    if (state === 'working') {
      db.prepare(`INSERT INTO triage_requests (id, issue_id, stage, agent_id, resolve_path, resolve_type, status, queued, created_at) VALUES (?, ?, 'code_check', '', ?, 'claude', 'pending', 1, ?)`)
        .run(`old-${issue.id}`, issue.id, old, new Date().toISOString());
    }
    await resumeIssues(); await settle();
    const now = getIssue(issue.id)!;
    assert.equal(now.worktreePath, '', 'it still points at the worktree');
    assert.equal(now.branch, '', 'it still names the worktree\'s branch');
    assert.equal(now.state, state);
    assert.deepEqual(branches(repo), ['main']);
    if (state === 'working') {
      const req = openRequest(issue.id)!;
      assert.equal(req.resolvePath, repo, 'the open request still waits for the worktree\'s cartridge');
      // (a restart also resumes bugs earlier tests left mid-stage: only this repository's cartridge is looked at)
      assert.equal(sent.filter((m) => m.agentId === cartridgeOf(repo)).length, 1);
      assert.match(trail(issue.id), /worktree .* is no longer used/);
    } else {
      assert.equal(sent.filter((m) => m.agentId === cartridgeOf(repo)).length, 0);
    }
    if (state === 'handed_over') {
      await retryIssue(issue.id); await settle();
      assert.equal(sent.filter((m) => m.agentId === cartridgeOf(repo)).length, 1);
      assert.equal(openRequest(issue.id)!.resolvePath, repo);
    }
  });
}

// ── 10 the bug furthest along goes first ────────────────────────────────────────────────────
// One cartridge, one request at a time. With thirty bugs waiting to be triaged in a repository,
// a bug already at its code check must not wait behind all of them: what is started is finished first.
for (let a = 0; a < AGENT_STAGES.length; a++) for (let b = a + 1; b < AGENT_STAGES.length; b++) {
  const [early, late] = [AGENT_STAGES[a], AGENT_STAGES[b]];
  test(`10 queued on one cartridge · ${late} goes before ${early}, though ${early} was asked first`, async () => {
    const repo = makeRepo(); const src = source(repo);
    updateSettings({ paused: true });
    const first = bug(src, early); const second = bug(src, late);
    dispatchRequest({ issueId: first.id, stage: early, agentId: cartridgeOf(repo), prompt: () => `for ${early}` });
    dispatchRequest({ issueId: second.id, stage: late, agentId: cartridgeOf(repo), prompt: () => `for ${late}` });
    assert.equal(sent.length, 0);
    updateSettings({ paused: false });
    sweepTriageRequests();
    assert.deepEqual(sent.map((m) => m.prompt), [`for ${late}`]);
  });
}

// ── 9: Retry at the pull request step ──────────────────────────────────────────────────────
//
// GRD-4342: the fix was verified, the push failed, the bug was handed over and gave the folder back
// with its work committed on its branch. Retry then answered "is not being worked on in <repo> any
// more" — a pull request step that had lost the folder never took it again.
// SCOPE — the folder a retried pull-request step can find (3): free · held by another bug · not clean.

/** A bug whose verified fix could not be pushed: handed over at pull_request, the folder back on main. */
async function failedAtThePullRequest(repo: string, src = source(repo)) {
  const issue = await holding(repo, src);
  cartridgeWritesTheTest(repo);
  await answer(issue.id, REPRO);
  cartridgeFixes(repo);
  prFails = "fatal: 'origin' does not appear to be a git repository";
  await answer(issue.id, FIXED);
  prFails = '';
  const now = getIssue(issue.id)!;
  assert.deepEqual([now.stage, now.state], ['pull_request', 'handed_over'], trail(issue.id));
  assert.equal(branchOf(repo), 'main');
  assert.match(git(repo, 'show', `${now.branch}:src/total.js`), /a \+ b/, 'the verified fix is committed on its branch');
  return now;
}
const opened = (repo: string, id: string) => {
  const now = getIssue(id)!;
  assert.deepEqual([now.stage, now.state], ['follow_up', 'waiting_review'], trail(id));
  assert.match(now.prUrl, /\/pull\/\d+$/);
  assert.match(git(repo, 'show', `origin/${now.branch}:src/total.js`), /a \+ b/, 'the fix is pushed');
  assert.equal(holds(id), false);
};

test('9 · Retry at the pull request step, folder free: back on the branch, the pull request opens, the folder returns to main', async () => {
  fresh();
  const repo = makeRepo();
  const issue = await failedAtThePullRequest(repo);
  await retryIssue(issue.id); await settle();
  opened(repo, issue.id);
  assert.equal(branchOf(repo), 'main');
  assert.equal(tracked(repo), '');
  assert.doesNotMatch(trail(issue.id), /is not being worked on/);
});

test('9 · Retry at the pull request step, another bug in the folder: it waits, then opens by itself', async () => {
  fresh();
  const repo = makeRepo(); const src = source(repo);
  const issue = await failedAtThePullRequest(repo, src);
  const other = await holding(repo, src);
  await retryIssue(issue.id); await settle();
  assert.deepEqual([getIssue(issue.id)!.stage, getIssue(issue.id)!.state], ['pull_request', 'queued'], trail(issue.id));
  assert.match(trail(issue.id), new RegExp(`${other.issueKey} is being worked on there`));
  assert.equal(branchOf(repo), `bug/${other.issueKey}`, 'the other bug keeps the folder');
  await manualHandOver(other.id, 'not now'); await settle();
  opened(repo, issue.id);
});

test('9 · Retry at the pull request step, the folder not clean: it waits and says why — nothing is switched under the work', async () => {
  fresh();
  const repo = makeRepo();
  const issue = await failedAtThePullRequest(repo);
  write(repo, 'README.md', 'someone is editing this\n');
  await retryIssue(issue.id); await settle();
  assert.deepEqual([getIssue(issue.id)!.stage, getIssue(issue.id)!.state], ['pull_request', 'queued'], trail(issue.id));
  assert.match(trail(issue.id), /uncommitted changes \(README\.md\)/);
  assert.equal(branchOf(repo), 'main');
  assert.equal(fs.readFileSync(path.join(repo, 'README.md'), 'utf8'), 'someone is editing this\n');
});

// ── 11: Close ──────────────────────────────────────────────────────────────────────────────

test('11 · Close is accepted for every stage × state but closed: it rests closed at its stage, with nothing open', async () => {
  const repo = makeRepo(); const src = source(repo);
  let closed = 0;
  for (const stage of STAGES) {
    for (const state of ISSUE_STATES) {
      if (state === 'closed') continue;
      const i = updateIssue(bug(src).id, { stage, state });
      const after = await closeIssue(i.id, 'fixed elsewhere');
      assert.deepEqual([after.stage, after.state], [stage, 'closed'], `${stage}/${state}`);
      assert.match(trail(i.id), /closed by a person: fixed elsewhere/, `${stage}/${state}`);
      await assert.rejects(closeIssue(i.id), /already closed/, `${stage}/${state}`);
      closed++;
    }
  }
  assert.equal(closed, STAGES.length * (ISSUE_STATES.length - 1));
  assert.equal(closed, 70);
  await assert.rejects(closeIssue('nope'), /not found/);
  await settle();
  assert.equal(sent.length, 0, 'closing asks nothing of any cartridge');
  assert.equal(branchOf(repo), 'main');
});

test('11 · Close a bug that holds its folder: the folder is back on main, the work kept, a late answer refused, the next bug starts', async () => {
  const repo = makeRepo(); const src = source(repo);
  const first = await holding(repo, src);
  cartridgeWritesTheTest(repo);
  const second = bug(src);
  await startStage(second.id); await settle();
  await answer(second.id, { verdict: 'plausible', files: [], reason: 'yes' });
  assert.deepEqual([getIssue(second.id)!.stage, getIssue(second.id)!.state], ['reproduce', 'queued'], trail(second.id));
  const req = openRequest(first.id)!;

  await closeIssue(first.id); await settle();
  assert.equal(getIssue(first.id)!.state, 'closed');
  assert.equal(holds(first.id), false);
  assert.ok(branches(repo).includes(`bug/${first.issueKey}`), 'the unfinished work is kept on its branch');
  assert.ok(filesOf(repo, `bug/${first.issueKey}`).includes('test/total.test.js'));
  assert.ok(!openRequest(first.id), 'its request is dropped');
  assert.throws(() => submitTriageResult(req.id, REPRO), /superseded, not open/);
  for (const f of MINE) assert.ok(fs.existsSync(path.join(repo, f)), `${f} is still there`);

  const went = getIssue(second.id)!;
  assert.deepEqual([went.stage, went.state], ['reproduce', 'working'], trail(second.id));
  assert.equal(branchOf(repo), `bug/${second.issueKey}`, 'the waiting bug started by itself');
});

test('11 · Close a bug that waits for the folder: it never starts when the folder frees', async () => {
  const repo = makeRepo(); const src = source(repo);
  const first = await holding(repo, src);
  const second = bug(src);
  await startStage(second.id); await settle();
  await answer(second.id, { verdict: 'plausible', files: [], reason: 'yes' });
  assert.equal(getIssue(second.id)!.state, 'queued');
  await closeIssue(second.id);
  await answer(first.id, { reproduced: false, tried: 'nothing fails' });
  await resumeIssues(); await settle();
  assert.deepEqual([getIssue(second.id)!.stage, getIssue(second.id)!.state], ['reproduce', 'closed'], trail(second.id));
  assert.ok(!openRequest(second.id));
  assert.equal(branchOf(repo), 'main');
});

test('11 · Close closes the ticket in Jira too — one move, no comment, no label — and a fix waiting for review keeps its pull request', async () => {
  const repo = makeRepo(); const src = source(repo);
  const jira: string[] = [];
  const plain = () => ({ addComment: async () => ({ id: '1' }), addLabels: async () => null, transitionTo: async () => true, addRemoteLink: async () => null, close: async () => 'Done' });
  const spy = (close: (key: string, preferred?: string) => Promise<string>) => setMessengerJira(() => ({
    addComment: async () => { jira.push('comment'); return { id: '1' }; }, addLabels: async () => { jira.push('label'); return null; },
    transitionTo: async () => { jira.push('transition'); return true; }, addRemoteLink: async () => { jira.push('link'); return null; },
    close: async (key: string, preferred?: string) => { jira.push(`close ${key} ${preferred ?? ''}`.trim()); return close(key, preferred); },
  }));
  const closedLine = (id: string) => eventsOf(id).filter((e) => e.kind === 'human').at(-1)!.summary;
  try {
    // Moved: the source has automatic status changes OFF and names no status — a person's Close still closes it.
    spy(async () => 'Done');
    const i = updateIssue(bug(src).id, { stage: 'follow_up', state: 'waiting_review', repoPath: repo, prUrl: 'https://github.com/acme/shop/pull/9', branch: 'bug/X', baseBranch: 'main' });
    await closeIssue(i.id); await followUp(i.id); await settle();
    assert.deepEqual(jira, [`close ${i.issueKey}`]);
    assert.match(closedLine(i.id), /Jira: moved to Done/);
    assert.equal(getIssue(i.id)!.state, 'closed');
    assert.equal(getIssue(i.id)!.prUrl, 'https://github.com/acme/shop/pull/9');
    await assert.rejects(approveIssue(i.id), /only a fix waiting for review can be approved/);

    // No closing move offered from where the ticket is: closed here, and the line says Jira was not.
    jira.length = 0; spy(async () => '');
    const none = bug(src); await closeIssue(none.id);
    assert.equal(getIssue(none.id)!.state, 'closed');
    assert.match(closedLine(none.id), /Jira: NOT closed/);

    // Jira refuses (a required field, no permission): closed here, the reason is on the line.
    spy(async () => { throw new Error('Jira POST → 400 Resolution is required'); });
    const refused = bug(src); await closeIssue(refused.id);
    assert.equal(getIssue(refused.id)!.state, 'closed');
    assert.match(closedLine(refused.id), /Jira: NOT closed.*Resolution is required/);

    // A bug that never was a Jira ticket (found by QA): Jira is not called.
    jira.length = 0; spy(async () => 'Done');
    const qa = createIssue({ sourceId: src.id, origin: 'qa', issueKey: `QA-${Date.now()}`, projectKey: 'SHOP', summary: 'From QA', description: '', reporterId: '', reporterName: '' });
    await closeIssue(qa.id);
    assert.deepEqual(jira, []);
    assert.equal(getIssue(qa.id)!.state, 'closed');
  } finally {
    setMessengerJira(plain);
  }
});

test('11 · Retry brings a closed bug back at the stage it was closed at', async () => {
  const repo = makeRepo(); const src = source(repo);
  const i = bug(src);
  await closeIssue(i.id);
  await retryIssue(i.id); await settle();
  assert.deepEqual([getIssue(i.id)!.stage, getIssue(i.id)!.state], ['code_check', 'working'], trail(i.id));
  assert.ok(openRequest(i.id), 'the code check is asked again');
});
