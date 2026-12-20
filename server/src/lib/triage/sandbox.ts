/**
 * WHERE A BUG IS WORKED ON — a branch bug/<KEY> in the repository's OWN folder, made from the
 * branch the folder is on (its dev / main), by the cartridge already open there. No worktree and
 * no extra cartridge: nothing new appears on disk. Here are the git steps the SERVER takes itself:
 * reading the folder (is it free?), starting and leaving the branch, the reproduction (must fail
 * twice before the fix, pass after), the full suite, the diff the guardrails read, the PR through
 * `gh`, and — when the owner approves in NeonCore — the merge and the branch's deletion. Every
 * side effect is injectable so tests run none.
 *
 * The folder is the owner's: a branch is only started in a folder that is on its base branch with
 * no uncommitted changes, and what was lying there untracked is never committed (`ignore`).
 *
 * Honest limit (docs/plans/bug-triage.md): a folder does not restrict the network. The prompts
 * forbid production access and the commands run with none of the server's credentials.
 */
import fs from 'fs';
import path from 'path';
import { exec, execFile } from 'child_process';
import { promisify } from 'util';
import { defaultBranchOf } from '../feature-workspace.js';
import { agentIdForRepoAndType } from '../resolve-agent.js';

const run = promisify(execFile);
const runShell = promisify(exec);

export interface CommandResult { code: number; output: string }
/** The folder as it is now: its branch, its base branch, tracked files changed, untracked entries. */
export interface FolderState { branch: string; base: string; changed: string[]; untracked: string[] }

export interface SandboxOps {
  /** The cartridge open in that folder. */
  agentFor(repoPath: string, agentType: string): string | undefined;
  /** What the folder is on and what is uncommitted in it. Changes nothing. */
  folderState(repoPath: string): Promise<FolderState>;
  /** Check out `branch` — made from `base` when it does not exist yet. */
  startBranch(repoPath: string, branch: string, base: string): Promise<void>;
  /**
   * Give the folder back: commit what is unfinished on `branch`, check out `base`, and delete the
   * branch when it holds no work. `moved` is false when the folder was not on `branch` (left as it is).
   */
  leaveBranch(repoPath: string, input: { branch: string; base: string; ignore: string[]; message: string }): Promise<{ moved: boolean; kept: boolean; committed: boolean }>;
  /** Run a shell command in the folder (repro, suite). */
  runCommand(cwd: string, command: string, timeoutMs: number): Promise<CommandResult>;
  /** The fix's diff against the base, new files included — but not what was untracked before (`ignore`). */
  diff(cwd: string, base: string, ignore?: string[]): Promise<string>;
  /** Commit what is uncommitted, push the branch, open the PR (or keep `existing`); its URL. */
  openPr(cwd: string, input: { base: string; branch: string; title: string; body: string; ignore?: string[]; existing?: string }): Promise<string>;
  /** The PR's review state. */
  prState(cwd: string, prUrl: string): Promise<{ state: 'OPEN' | 'MERGED' | 'CLOSED'; reviewDecision: string; mergeCommit: string; reviewComments: string[] }>;
  /** Merge the PR on GitHub (the owner approved in NeonCore); the merge commit. Throws with GitHub's reason. */
  mergePr(cwd: string, prUrl: string): Promise<string>;
  /** After the merge: delete the branch here and on its remote, bring `base` up to date. What could not be done. */
  dropBranch(repoPath: string, branch: string, base: string): Promise<string[]>;
  /** Is `commit` in a release (a tag contains it)? */
  isReleased(cwd: string, commit: string): Promise<boolean>;
}

/** The first line that says why a command failed (its stderr, not "Command failed: …"). */
export function why(err: unknown): string {
  const e = err as { stderr?: string; message?: string };
  const line = (t: string) => t.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return line(String(e?.stderr ?? '')) || line(String(e?.message ?? err));
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await run('git', args, { cwd, timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
  return stdout.trim();
}

/**
 * The remote the work is pushed to: the one `base` tracks, else `origin`, else the only one there
 * is. A remote is not always called `origin` — gridlight's is `Github`.
 */
export async function remoteOf(repoPath: string, base: string): Promise<string> {
  const tracked = await git(repoPath, 'config', '--get', `branch.${base}.remote`).catch(() => '');
  if (tracked && tracked !== '.') return tracked;
  const all = lines(await git(repoPath, 'remote').catch(() => ''));
  return all.includes('origin') || all.length !== 1 ? 'origin' : all[0];
}
async function gh(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await run('gh', args, { cwd, timeout: 120_000, maxBuffer: 8 * 1024 * 1024, env: process.env });
  return stdout.trim();
}

/**
 * The environment a sandbox command runs with: what a test suite needs to find its tools, and
 * NOTHING of the server's own. The repro and suite commands are written by a cartridge — possibly
 * steered by a ticket — so they must not inherit the Jira token, the fleet token, provider keys or
 * any other secret in the server's environment (the scope's guardrail: the sandbox has no
 * production credentials). It also keeps a test runner's own context (NODE_TEST_CONTEXT) out, which
 * made a failing reproduction report success. `gh` is different: the server builds its arguments
 * and it needs the operator's login.
 */
export const SANDBOX_ENV_KEYS = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR', 'TZ', 'TERM'] as const;
export function sandboxEnv(from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { CI: '1' };
  for (const k of SANDBOX_ENV_KEYS) if (from[k] !== undefined) env[k] = from[k];
  return env;
}

const lines = (s: string): string[] => s.split('\n').filter(Boolean);
const bare = (p: string): string => p.replace(/\/+$/, '');
/** Is `file` one of the entries (a file, or anything under a folder) that were untracked before the bug? */
const among = (ignore: string[], file: string): boolean => ignore.map(bare).some((i) => file === i || file.startsWith(`${i}/`));

/**
 * Commit everything uncommitted in the folder except `ignore` (what was untracked before the
 * bug's work began — the owner's, not the bug's). False when there was nothing to commit.
 */
export async function commitWork(cwd: string, message: string, ignore: string[] = [], opts: { noVerify?: boolean } = {}): Promise<boolean> {
  await git(cwd, 'add', '-A', '--', '.', ...ignore.map((i) => `:(exclude,literal)${bare(i)}`));
  if (!(await git(cwd, 'diff', '--cached', '--name-only'))) return false;
  await git(cwd, 'commit', '-q', ...(opts.noVerify ? ['--no-verify'] : []), '-m', message);
  return true;
}

export const realSandbox: SandboxOps = {
  agentFor(repoPath, agentType) { return agentIdForRepoAndType(repoPath, agentType); },
  async folderState(repoPath) {
    if (!fs.existsSync(path.join(repoPath, '.git'))) throw new Error(`${repoPath} is not a git repository`);
    return {
      branch: await git(repoPath, 'rev-parse', '--abbrev-ref', 'HEAD'),
      base: defaultBranchOf(repoPath),
      changed: lines(await git(repoPath, 'diff', '--name-only', 'HEAD')),
      untracked: lines(await git(repoPath, 'ls-files', '--others', '--exclude-standard', '--directory', '--no-empty-directory')),
    };
  },
  async startBranch(repoPath, branch, base) {
    const exists = await git(repoPath, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`).then(() => true, () => false);
    await git(repoPath, 'checkout', '-q', ...(exists ? [branch] : ['-b', branch, base]));
  },
  async leaveBranch(repoPath, input) {
    if ((await git(repoPath, 'rev-parse', '--abbrev-ref', 'HEAD')) !== input.branch) return { moved: false, kept: true, committed: false };
    // Unfinished work stays on the branch (hooks skipped: it is a save, not a deliverable).
    const committed = await commitWork(repoPath, input.message, input.ignore, { noVerify: true });
    await git(repoPath, 'checkout', '-q', input.base);
    const ahead = Number(await git(repoPath, 'rev-list', '--count', `${input.base}..${input.branch}`));
    if (ahead === 0) await git(repoPath, 'branch', '-D', input.branch);
    return { moved: true, kept: ahead > 0, committed };
  },
  async runCommand(cwd, command, timeoutMs) {
    try {
      const { stdout, stderr } = await runShell(command, { cwd, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env: sandboxEnv() });
      return { code: 0, output: `${stdout}${stderr}`.slice(-8000) };
    } catch (err) {
      const e = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
      return { code: typeof e.code === 'number' ? e.code : 1, output: `${e.stdout ?? ''}${e.stderr ?? ''}${e.message ?? ''}`.slice(-8000) };
    }
  },
  async diff(cwd, base, ignore = []) {
    // New files show up as additions: intent-to-add, then diff, then undo the intent.
    const untracked = lines(await git(cwd, 'ls-files', '--others', '--exclude-standard')).filter((f) => !among(ignore, f));
    if (untracked.length) await git(cwd, 'add', '-N', '--', ...untracked);
    try {
      return await git(cwd, 'diff', base, '--');
    } finally {
      if (untracked.length) await git(cwd, 'reset', '-q', '--', ...untracked).catch(() => '');
    }
  },
  async openPr(cwd, input) {
    await commitWork(cwd, input.title, input.ignore);
    await git(cwd, 'push', '-u', await remoteOf(cwd, input.base), input.branch);
    if (input.existing) return input.existing;   // a review round: the same pull request, one more commit
    const reviewers = codeOwners(cwd);
    const args = ['pr', 'create', '--base', input.base, '--head', input.branch, '--title', input.title, '--body', input.body];
    for (const r of reviewers) args.push('--reviewer', r);
    try {
      return (await gh(cwd, ...args)).split('\n').pop() ?? '';
    } catch (err) {
      if (reviewers.length === 0) throw err;
      // A CODEOWNERS entry gh cannot request (a team it cannot see): open it without reviewers.
      return (await gh(cwd, 'pr', 'create', '--base', input.base, '--head', input.branch, '--title', input.title, '--body', input.body)).split('\n').pop() ?? '';
    }
  },
  async prState(cwd, prUrl) {
    const j = JSON.parse(await gh(cwd, 'pr', 'view', prUrl, '--json', 'state,reviewDecision,mergeCommit,reviews')) as {
      state: 'OPEN' | 'MERGED' | 'CLOSED'; reviewDecision?: string; mergeCommit?: { oid?: string }; reviews?: { state?: string; body?: string }[];
    };
    return {
      state: j.state, reviewDecision: j.reviewDecision ?? '', mergeCommit: j.mergeCommit?.oid ?? '',
      reviewComments: (j.reviews ?? []).filter((r) => r.state === 'CHANGES_REQUESTED' && r.body).map((r) => String(r.body)),
    };
  },
  async mergePr(cwd, prUrl) {
    try { await gh(cwd, 'pr', 'merge', prUrl, '--merge'); }
    catch (first) {
      // A repository that allows no merge commits: squash instead. Any other refusal is GitHub's answer.
      try { await gh(cwd, 'pr', 'merge', prUrl, '--squash'); } catch { throw new Error(why(first)); }
    }
    return (JSON.parse(await gh(cwd, 'pr', 'view', prUrl, '--json', 'mergeCommit')) as { mergeCommit?: { oid?: string } }).mergeCommit?.oid ?? '';
  },
  async dropBranch(repoPath, branch, base) {
    const notes: string[] = [];
    const here = await git(repoPath, 'rev-parse', '--abbrev-ref', 'HEAD');
    const remote = await remoteOf(repoPath, base);
    // GitHub may have deleted it already ("delete head branches"): not worth a note.
    await git(repoPath, 'push', '-q', remote, '--delete', branch).catch(() => '');
    await git(repoPath, 'fetch', '-q', '--prune', remote).catch(() => '');
    if (here === branch) notes.push(`the folder is on ${branch} — the branch was not deleted here`);
    else if (await git(repoPath, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`).then(() => true, () => false)) {
      await git(repoPath, 'branch', '-D', branch).catch((err) => { notes.push(`could not delete ${branch} here: ${why(err)}`); });
    }
    await (here === base ? git(repoPath, 'pull', '-q', '--ff-only', remote, base) : git(repoPath, 'fetch', '-q', remote, `${base}:${base}`))
      .catch((err) => { notes.push(`could not bring ${base} up to date: ${why(err)}`); });
    return notes;
  },
  async isReleased(cwd, commit) {
    if (!commit) return false;
    await git(cwd, 'fetch', '--tags', '--quiet').catch(() => '');
    return (await git(cwd, 'tag', '--contains', commit).catch(() => '')).length > 0;
  },
};

/** The reviewers CODEOWNERS names for the whole repo (`*` rule), as gh takes them. */
export function codeOwners(cwd: string): string[] {
  for (const f of ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS']) {
    const p = path.join(cwd, f);
    if (!fs.existsSync(p)) continue;
    const star = fs.readFileSync(p, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l.startsWith('* '));
    const last = star.pop();
    return last ? last.split(/\s+/).slice(1).map((o) => o.replace(/^@/, '')).filter(Boolean) : [];
  }
  return [];
}

let ops: SandboxOps = realSandbox;
export function setSandbox(o: Partial<SandboxOps> | null): void { ops = o ? { ...realSandbox, ...o } : realSandbox; }
export const sandbox = (): SandboxOps => ops;
