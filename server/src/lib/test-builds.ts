/**
 * TEST BUILDS — a build of a project at one commit, checked by NeonCore, built per target, and handed
 * to a remote tester with a test sheet (lib/test-sheet.ts). The tester never connects to NeonCore.
 *
 * "Cut test build" works in a PERSISTENT BUILD WORKTREE per repo of the project — never in the home
 * repo, which is dirty with agents' work and worklog heartbeats — at a chosen commit (the head of the
 * default branch unless one is named). Its steps (CUT_STEPS):
 *   1. existing  a build that is past draft exists for this commit → it is returned; nothing runs.
 *   2. run       the app is started with the delivery profile's Run and waited for (lib/delivery-profile.ts).
 *   3. checks    each repo's test command and the locked tests of the features in the build, in the
 *                build worktree, under the reuse rules (lib/check-results.ts, site `test-build`). No AI.
 *                The app is stopped again when they are over.
 *   4. build     only when every check is green: the Build command per target — a target whose
 *                artifact exists for this commit is not built again.
 *   5. sheet     the test sheet is written next to the artifacts; the build is `ready`.
 * "Run QA now" is steps 2–3 alone.
 *
 * A build is never `ready` while a check is red. `sent`, `passed` and `failed` are recorded by the
 * owner, by hand. Work runs in the background and is restart-safe: a record that says work is going
 * on when none is, is corrected on sight, and cutting again carries on from what is on record.
 *
 * WHAT IS EXECUTED: the project's own commands — its test command, its delivery profile, its locked
 * tests — through RepoAccess, like every other check. Nothing a tester sends back is executed: the
 * pasted results are text (parsed in lib/test-sheet.ts), and a failed item becomes a row a person
 * acts on (lib/tester-failures.ts).
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto, { randomUUID } from 'crypto';
import db from '../db.js';
import { normalizeRepoPath } from './resolve-agent.js';
import { repoAccessFor, resolveInRepo, sha256, RepoAccessError, RUN_TIMEOUT_MAX_MS, type RepoAccess, type CommandRun } from './repo-access.js';
import { checkSession, type CheckSession } from './check-results.js';
import { checkSettings } from './project-checks.js';
import { projectRepos } from './design-system-publish.js';
import { changelogFor } from './project-changelog.js';
import { getContract, type AcceptanceContract } from './acceptance-contract.js';
import { pilotsForGoal, getPilot, PilotError, type PilotStage } from './goal-pilot.js';
import { addFixStage } from './acceptance-runner.js';
import { deliveryProfile, type BuildTarget, type RunProfile } from './delivery-profile.js';
import { renderTestSheet, parseResultsBlock, type SheetItem, type SheetFeature, type ItemResult } from './test-sheet.js';
import { recordTesterFailure, clearTesterFailure, failuresOfBuild, getTesterFailure, setTesterFailureStatus, type TesterFailure } from './tester-failures.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS test_builds (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    number INTEGER NOT NULL,                  -- 1, 2, 3 … per project
    release TEXT NOT NULL DEFAULT '',         -- the changelog release this build is of ('' = unreleased work)
    commit_sha TEXT NOT NULL DEFAULT '',      -- of the primary repo
    commits TEXT NOT NULL DEFAULT '[]',       -- [{ repoPath, commit }] for every repo of the project
    commit_key TEXT NOT NULL DEFAULT '',      -- one hash over all of them: what "this commit" means
    fingerprint TEXT NOT NULL DEFAULT '',     -- of the primary repo's build worktree at that commit
    status TEXT NOT NULL DEFAULT 'draft',     -- draft | ready | sent | passed | failed
    work TEXT NOT NULL DEFAULT '',            -- '' | checking | building — background work going on now
    error TEXT NOT NULL DEFAULT '',
    features TEXT NOT NULL DEFAULT '[]',
    verdict TEXT NOT NULL DEFAULT 'null',
    targets TEXT NOT NULL DEFAULT '[]',
    url TEXT NOT NULL DEFAULT '',
    items TEXT NOT NULL DEFAULT '[]',
    dir TEXT NOT NULL DEFAULT '',             -- where the artifacts and the sheet are collected
    sheet_path TEXT NOT NULL DEFAULT '',
    results TEXT NOT NULL DEFAULT 'null',
    owner_note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    ready_at TEXT,
    sent_at TEXT,
    decided_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_test_builds_project ON test_builds(project_id, number);
  -- What a target's build command produced at a commit: why it is not built twice.
  CREATE TABLE IF NOT EXISTS test_build_artifacts (
    project_id TEXT NOT NULL,
    repo_path TEXT NOT NULL,
    target TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    command TEXT NOT NULL,
    files TEXT NOT NULL DEFAULT '[]',         -- [{ rel, path, sha256, bytes }] — the collected copies
    duration_ms INTEGER NOT NULL DEFAULT 0,
    at TEXT NOT NULL,
    PRIMARY KEY (project_id, repo_path, target, commit_sha)
  );
`);

export const TEST_BUILD_STATUSES = ['draft', 'ready', 'sent', 'passed', 'failed'] as const;
export type TestBuildStatus = (typeof TEST_BUILD_STATUSES)[number];
/** The statuses a person records by hand. `ready` is only ever reached by cutting. */
export const OWNER_STATUSES = ['sent', 'passed', 'failed'] as const;
export const CUT_STEPS = ['existing', 'run', 'checks', 'build', 'sheet'] as const;
export const SHEET_FILE = 'test-sheet.html';
// Added with the payload channel (lib/payload-channel.ts): when this build last went out to installed apps.
try { db.exec('ALTER TABLE test_builds ADD COLUMN published_at TEXT'); } catch { /* already there */ }

const INTERRUPTED = 'interrupted by a server restart — cut again; what was already checked and built is kept';
const MAX_ARTIFACT_FILES = 200;
const MAX_ITEMS = 200;

export interface BuildCheck {
  kind: 'run' | 'suite' | 'test';
  label: string;
  repoPath: string;
  goalId: string;
  criterionId: string;
  command: string;
  passed: boolean;
  /** Answered from an earlier pass on the identical tree — nothing was executed. */
  reused: boolean;
  durationMs: number;
  output: string;
}
export interface BuildVerdict { status: 'green' | 'red'; passed: number; failed: number; reused: number; checks: BuildCheck[]; at: string }
export interface TargetResult {
  name: string; repoPath: string; command: string; pattern: string;
  status: 'built' | 'reused' | 'failed';
  durationMs: number;
  /** Repo-relative paths of what the command produced. */
  artifacts: string[];
  /** Where the collected copies are. */
  delivered: string[];
  output: string;
  at: string;
}
export interface StoredResults {
  tester: string; overall: '' | 'pass' | 'fail'; notes: string;
  counts: Record<ItemResult, number>;
  items: Record<string, { result: ItemResult; note: string }>;
  /** Ids in the pasted block that are not on this build's sheet. */
  ignored: string[];
  at: string;
}
export interface TestBuild {
  id: string; projectId: string; number: number; release: string;
  commit: string; commits: { repoPath: string; commit: string }[]; fingerprint: string;
  status: TestBuildStatus; work: '' | 'checking' | 'building'; error: string;
  /** The features finished since the previous test build. */
  features: SheetFeature[];
  verdict: BuildVerdict | null;
  targets: TargetResult[];
  url: string;
  items: SheetItem[];
  dir: string; sheetPath: string;
  results: StoredResults | null;
  ownerNote: string;
  createdAt: string; updatedAt: string; readyAt: string | null; sentAt: string | null; decidedAt: string | null;
  /** When it was last published to the payload channel (null: never — testers get it as a link or a folder). */
  publishedAt: string | null;
}

export class TestBuildError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

// ── the record ───────────────────────────────────────────────────────────────────

interface Slot { buildId: string; done: Promise<void>; release: () => void }
/** The one piece of work per project (its build worktrees are shared). In memory: a restart empties it, and the records say so. */
const active = new Map<string, Slot>();

const now = () => new Date().toISOString();
const json = <T,>(raw: unknown, fallback: T): T => { try { return (JSON.parse(String(raw ?? '')) as T) ?? fallback; } catch { return fallback; } };
const oneLine = (v: unknown, max: number): string => (typeof v === 'string' ? v : '').replace(/\s+/g, ' ').trim().slice(0, max);
const tail = (s: string, max = 4000): string => (s.length > max ? `…${s.slice(-max)}` : s);

// Nothing can be running when the module loads.
db.prepare("UPDATE test_builds SET work = '', error = ?, updated_at = ? WHERE work != ''").run(INTERRUPTED, now());

function rowToBuild(r: Record<string, unknown>): TestBuild {
  // Work on record with no work going on: the server went down under it.
  if (r.work && active.get(r.project_id as string)?.buildId !== r.id) {
    db.prepare("UPDATE test_builds SET work = '', error = ?, updated_at = ? WHERE id = ?").run(INTERRUPTED, now(), r.id);
    r = { ...r, work: '', error: INTERRUPTED };
  }
  return {
    id: r.id as string, projectId: r.project_id as string, number: r.number as number, release: r.release as string,
    commit: r.commit_sha as string, commits: json(r.commits, []), fingerprint: r.fingerprint as string,
    status: r.status as TestBuildStatus, work: r.work as TestBuild['work'], error: r.error as string,
    features: json(r.features, []), verdict: json<BuildVerdict | null>(r.verdict, null), targets: json(r.targets, []),
    url: r.url as string, items: json(r.items, []), dir: r.dir as string, sheetPath: r.sheet_path as string,
    results: json<StoredResults | null>(r.results, null), ownerNote: r.owner_note as string,
    createdAt: r.created_at as string, updatedAt: r.updated_at as string,
    readyAt: (r.ready_at as string) ?? null, sentAt: (r.sent_at as string) ?? null, decidedAt: (r.decided_at as string) ?? null,
    publishedAt: (r.published_at as string) ?? null,
  };
}

export function getTestBuild(id: string): TestBuild | null {
  const r = db.prepare('SELECT * FROM test_builds WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return r ? rowToBuild(r) : null;
}

/** A project's test builds, newest first. */
export function listTestBuilds(projectId: string): TestBuild[] {
  return (db.prepare('SELECT * FROM test_builds WHERE project_id = ? ORDER BY number DESC').all(projectId) as Record<string, unknown>[]).map(rowToBuild);
}

/** The build being cut for this project right now, or null. */
export function runningTestBuild(projectId: string): { buildId: string; work: string } | null {
  const slot = active.get(projectId);
  if (!slot) return null;
  return { buildId: slot.buildId, work: slot.buildId ? getTestBuild(slot.buildId)?.work ?? '' : '' };
}

const COLUMNS: Record<string, string> = {
  release: 'release', commit: 'commit_sha', commits: 'commits', fingerprint: 'fingerprint', status: 'status', work: 'work', error: 'error',
  features: 'features', verdict: 'verdict', targets: 'targets', url: 'url', items: 'items', dir: 'dir', sheetPath: 'sheet_path', results: 'results',
  ownerNote: 'owner_note', readyAt: 'ready_at', sentAt: 'sent_at', decidedAt: 'decided_at', publishedAt: 'published_at',
};
const JSON_FIELDS = new Set(['commits', 'features', 'verdict', 'targets', 'items', 'results']);

function patch(id: string, p: Partial<TestBuild>): TestBuild {
  const sets: string[] = [];
  const args: unknown[] = [];
  for (const [k, v] of Object.entries(p)) {
    if (!COLUMNS[k]) continue;
    sets.push(`${COLUMNS[k]} = ?`);
    args.push(JSON_FIELDS.has(k) ? JSON.stringify(v) : v);
  }
  db.prepare(`UPDATE test_builds SET ${[...sets, 'updated_at = ?'].join(', ')} WHERE id = ?`).run(...args, now(), id);
  return getTestBuild(id)!;
}

function buildOrThrow(id: string): TestBuild {
  const b = getTestBuild(id);
  if (!b) throw new TestBuildError('no such test build', 404);
  return b;
}

function projectOrThrow(projectId: string): { id: string; name: string } {
  const p = db.prepare('SELECT id, name FROM projects WHERE id = ?').get(projectId) as { id: string; name: string } | undefined;
  if (!p) throw new TestBuildError('no such project', 404);
  return p;
}

/** "1.4.0 · build 3" — what the owner and the tester call this build. */
export function buildLabel(b: Pick<TestBuild, 'release' | 'number'>): string {
  return b.release ? `${b.release} · build ${b.number}` : `build ${b.number}`;
}

// ── the build worktree ───────────────────────────────────────────────────────────

/**
 * Where a repo of a project is checked out for building: a git worktree next to the repo, kept
 * between builds (so installed dependencies and build caches are too). The path keeps the repo's own
 * spelling — it is a directory to run in, not a key.
 */
export function buildWorktreePath(projectId: string, repoPath: string): string {
  const repo = repoPath.replace(/[\\/]+$/, '');
  const tag = projectId.replace(/[^A-Za-z0-9]/g, '').slice(0, 8) || 'project';
  return path.join(path.dirname(repo), `${path.basename(repo)}-nc-build-${tag}`);
}

/** A path inside a command line. Double quotes; a path that would break out of them is refused, not escaped. */
function quoted(p: string): string {
  if (/["$`\n\r\0]/.test(p) || (path.sep === '/' && p.includes('\\'))) throw new TestBuildError(`cannot build in a path with quotes or special characters: ${p}`);
  return `"${p}"`;
}

const SHA = /\b[0-9a-f]{40,64}\b/;
const ok = (r: CommandRun): boolean => r.exitCode === 0 && !r.timedOut;

/** The access to a repo of the project — on this machine only, for now. */
function homeAccess(repo: string): RepoAccess {
  let a: RepoAccess;
  try { a = repoAccessFor(repo); } catch (err) { throw new TestBuildError(err instanceof RepoAccessError ? err.message : String(err), 409); }
  if (a.where !== 'local') throw new TestBuildError(`${path.basename(repo)} is on ${a.label} — a test build is cut on the machine NeonCore runs on; repos on another machine are not supported yet`, 409);
  return a;
}

async function revParse(a: RepoAccess, ref: string): Promise<string> {
  const r = await a.run(`git rev-parse --verify --quiet "${ref}^{commit}"`, 30_000);
  return ok(r) ? SHA.exec(r.output)?.[0] ?? '' : '';
}

/** The head of the repo's default branch: what origin calls its head, else main, else master, else whatever is checked out. */
async function defaultCommit(a: RepoAccess): Promise<string> {
  const origin = await a.run('git symbolic-ref --quiet --short refs/remotes/origin/HEAD', 30_000);
  const named = ok(origin) ? origin.output.trim().split(/\s+/)[0]?.replace(/^origin\//, '') ?? '' : '';
  const branches = [...new Set([named, 'main', 'master'].filter((b) => /^[A-Za-z0-9._/-]{1,200}$/.test(b) && !b.startsWith('-')))];
  for (const b of branches) {
    const sha = await revParse(a, `refs/heads/${b}`);
    if (sha) return sha;
  }
  return revParse(a, 'HEAD');
}

/** Check the commit out in the repo's build worktree (created on first use), leaving nothing of the last build's tracked state. */
async function prepareWorktree(home: RepoAccess, repo: string, wt: string, commit: string): Promise<void> {
  const run = async (command: string, what: string) => {
    const r = await home.run(command, 10 * 60_000);
    if (!ok(r)) throw new TestBuildError(`${what} failed for ${path.basename(repo)}:\n${tail(r.output, 1500)}`, 409);
  };
  if (!fs.existsSync(path.join(wt, '.git'))) {
    await home.run('git worktree prune', 60_000);
    await run(`git worktree add --detach ${quoted(wt)} ${commit}`, 'creating the build worktree');
  } else {
    await run(`git -C ${quoted(wt)} checkout --detach --force ${commit}`, 'checking the commit out in the build worktree');
    // Untracked leftovers go; ignored ones (dependencies, caches, earlier build output) stay — that is what makes it persistent.
    await run(`git -C ${quoted(wt)} clean -fd`, 'cleaning the build worktree');
  }
}

// ── what is in the build ─────────────────────────────────────────────────────────

/** The pipeline of a feature whose acceptance contract is locked — the newest one. */
function lockedContractOf(goalId: string): AcceptanceContract | null {
  for (const p of pilotsForGoal(goalId)) {
    const c = getContract(p.id);
    if (c && c.status === 'locked') return c;
  }
  return null;
}

/**
 * The features finished since the previous test build: changelog entries of features that are not
 * released yet (or belong to this build's release), minus those a build that went past draft already
 * carried — unless the feature was finished again after that build.
 */
function featuresFor(projectId: string, buildId: string, release: string): SheetFeature[] {
  const earlier = (db.prepare("SELECT features, COALESCE(ready_at, created_at) AS at FROM test_builds WHERE project_id = ? AND id != ? AND status != 'draft'").all(projectId, buildId) as { features: string; at: string }[]);
  const carried = new Map<string, string>();
  for (const b of earlier) for (const f of json<SheetFeature[]>(b.features, [])) if (!carried.has(f.goalId) || carried.get(f.goalId)! < b.at) carried.set(f.goalId, b.at);
  const out = new Map<string, SheetFeature>();
  for (const e of changelogFor(projectId)) {
    if (!e.goalId || !(e.release === '' || (release && e.release === release))) continue;
    const at = carried.get(e.goalId);
    if (at) {
      const done = (db.prepare('SELECT done_at FROM goals WHERE id = ?').get(e.goalId) as { done_at?: string | null } | undefined)?.done_at ?? '';
      if (!done || done <= at) continue;
    }
    const cur = out.get(e.goalId);
    if (cur) cur.changelog = `${cur.changelog}\n\n${e.title}\n${e.body}`.trim();
    else out.set(e.goalId, { goalId: e.goalId, title: e.title, kind: e.kind, changelog: e.body });
  }
  return [...out.values()].reverse();   // the changelog lists newest first; a sheet reads oldest first
}

/** The sheet's items: every criterion of every feature in the build, then the project's smoke list. */
function generateItems(projectId: string, features: SheetFeature[]): SheetItem[] {
  const items: SheetItem[] = [];
  for (const f of features) {
    for (const c of lockedContractOf(f.goalId)?.criteria ?? []) {
      items.push({ id: `${f.goalId}:${c.id}`, kind: c.verify === 'checklist' ? 'checklist' : 'criterion', goalId: f.goalId, criterionId: c.id, text: c.text, expect: c.expect });
    }
  }
  for (const s of deliveryProfile(projectId).smoke) items.push({ id: `smoke:${s.id}`, kind: 'smoke', goalId: '', criterionId: '', text: s.text, expect: '' });
  return items;
}

// ── step 2: the app ──────────────────────────────────────────────────────────────

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function answers(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(2500) });
    await res.body?.cancel().catch(() => {});
    return res.status < 500;
  } catch { return false; }
}

/** Start the app and wait until it answers. `stop` is always safe to call. */
async function startApp(run: RunProfile, a: RepoAccess, repoPath: string): Promise<{ check: BuildCheck; stop: () => Promise<void> }> {
  const t0 = Date.now();
  const check = (passed: boolean, output: string): BuildCheck => ({
    kind: 'run', label: 'The app starts', repoPath, goalId: '', criterionId: '', command: run.startCommand, passed, reused: false, durationMs: Date.now() - t0, output: tail(output),
  });
  if (run.readinessUrl && await answers(run.readinessUrl)) {
    // Something is already there. Left running on purpose is the person's choice; otherwise it is not this build.
    if (run.stop === 'leave') return { check: check(true, `${run.readinessUrl} was already answering — NeonCore did not start it, so it may be running another commit.`), stop: async () => {} };
    return { check: check(false, `Something already answers at ${run.readinessUrl} before the app was started — it is not this build. Stop it and run again.`), stop: async () => {} };
  }
  let exited: CommandRun | null = null;
  const started = a.run(run.startCommand, RUN_TIMEOUT_MAX_MS)
    .catch((err): CommandRun => ({ exitCode: null, timedOut: false, output: String(err instanceof Error ? err.message : err), durationMs: Date.now() - t0 }))
    .then((r) => { exited = r; return r; });
  const died = (): CommandRun | null => exited;
  const stop = async () => {
    if (run.stop !== 'command' || !run.stopCommand) return;
    await a.run(run.stopCommand, 2 * 60_000).catch(() => {});
    await Promise.race([started, sleep(5000)]);
  };
  // With a URL: until it answers. Without one there is nothing to ask — a short wait, and still running (or started and returned) counts.
  const deadline = t0 + (run.readinessUrl ? run.readinessTimeoutMs : 3000);
  for (;;) {
    const d = died();
    if (d && !ok(d)) return { check: check(false, `The start command ended before the app was up (exit ${d.exitCode ?? 'none'}${d.timedOut ? ', timed out' : ''}):\n${d.output}`), stop: async () => {} };
    if (run.readinessUrl ? await answers(run.readinessUrl) : (!!d || Date.now() >= deadline)) return { check: check(true, run.readinessUrl ? `${run.readinessUrl} answered.` : 'Started (no readiness URL to ask).'), stop };
    if (Date.now() >= deadline) {
      await stop();
      return { check: check(false, `${run.readinessUrl} did not answer within ${Math.round(run.readinessTimeoutMs / 1000)}s of starting the app.${died() ? `\n${died()!.output}` : ''}`), stop: async () => {} };
    }
    await sleep(300);
  }
}

// ── step 4: one target ───────────────────────────────────────────────────────────

interface StoredFile { rel: string; path: string; sha256: string; bytes: number }

function hashFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('error', reject).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex')));
  });
}

async function intact(files: StoredFile[]): Promise<boolean> {
  for (const f of files) {
    try { if (fs.statSync(f.path).size !== f.bytes || await hashFile(f.path) !== f.sha256) return false; } catch { return false; }
  }
  return true;
}

const slug = (s: string, max = 40): string => s.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, max);

/** Where this build's files are collected: the channel's folder when there is one, NeonCore's own otherwise. Chosen once per build. */
function deliveryDir(b: TestBuild, projectName: string): string {
  if (b.dir) return b.dir;
  const channel = deliveryProfile(b.projectId).channel;
  const own = process.env.NEONCORE_DB_PATH?.trim() ? path.dirname(db.name) : path.join(os.homedir(), '.neoncore');
  const base = channel.kind === 'artifact' ? channel.folder : path.join(own, 'test-builds', slug(b.projectId) || 'project');
  const dir = path.join(base, `${slug(projectName) || 'project'}-build-${b.number}`);
  patch(b.id, { dir });
  return dir;
}

/** The files matching a target's pattern in its worktree — tracked, untracked and ignored (build output usually is). */
async function matching(home: RepoAccess, wt: string, pattern: string): Promise<string[]> {
  const r = await home.run(`git -C ${quoted(wt)} -c core.quotepath=off ls-files --cached --others -- ":(glob)${pattern}"`, 60_000);
  if (!ok(r)) return [];
  return [...new Set(r.output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean))].slice(0, MAX_ARTIFACT_FILES);
}

async function buildTarget(b: TestBuild, t: BuildTarget, repo: string, commit: string, home: RepoAccess, wt: string, dir: string): Promise<TargetResult> {
  const base = { name: t.name, repoPath: repo, command: t.command, pattern: t.artifact };
  const key = [b.projectId, normalizeRepoPath(repo), t.name, commit];
  const known = db.prepare('SELECT * FROM test_build_artifacts WHERE project_id = ? AND repo_path = ? AND target = ? AND commit_sha = ?').get(...key) as
    { command: string; files: string; duration_ms: number; at: string } | undefined;
  const into = path.join(dir, slug(t.name) || 'target');
  if (known && known.command === t.command) {
    const files = json<StoredFile[]>(known.files, []);
    if (await intact(files)) {
      // Built for this commit already. Copies collected elsewhere (the channel folder moved) are brought along.
      const delivered: string[] = [];
      for (const f of files) {
        const dest = path.join(into, path.basename(f.path));
        if (path.resolve(dest) !== path.resolve(f.path)) { fs.mkdirSync(into, { recursive: true }); fs.copyFileSync(f.path, dest); }
        delivered.push(dest);
      }
      return { ...base, status: 'reused', durationMs: known.duration_ms, artifacts: files.map((f) => f.rel), delivered, output: '', at: known.at };
    }
  }
  const failed = (output: string, durationMs: number): TargetResult => ({ ...base, status: 'failed', durationMs, artifacts: [], delivered: [], output: tail(output), at: now() });
  // What an earlier build left under the pattern must not pass for this one's output.
  if (t.artifact) for (const rel of await matching(home, wt, t.artifact)) { const abs = resolveInRepo(wt, rel); if (abs) fs.rmSync(abs, { force: true }); }
  const r = await repoAccessFor(wt).run(t.command, t.timeoutMs);
  if (!ok(r)) return failed(`${r.timedOut ? `Timed out after ${Math.round(t.timeoutMs / 60_000)} min.` : `Exit ${r.exitCode ?? 'none'}.`}\n${r.output}`, r.durationMs);
  const rels = t.artifact ? await matching(home, wt, t.artifact) : [];
  if (t.artifact && rels.length === 0) return failed(`The command finished, but nothing matches ${t.artifact} in ${path.basename(wt)}.\n${r.output}`, r.durationMs);
  const files: StoredFile[] = [];
  const names = new Set<string>();
  for (const rel of rels) {
    const abs = resolveInRepo(wt, rel);
    if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
    let name = path.basename(rel);
    if (names.has(name)) name = rel.replace(/\//g, '_');
    names.add(name);
    fs.mkdirSync(into, { recursive: true });
    const dest = path.join(into, name);
    fs.copyFileSync(abs, dest);
    files.push({ rel, path: dest, sha256: await hashFile(dest), bytes: fs.statSync(dest).size });
  }
  if (t.artifact && files.length === 0) return failed(`The command finished, but what matches ${t.artifact} is not a file.\n${r.output}`, r.durationMs);
  const at = now();
  db.prepare(`INSERT INTO test_build_artifacts (project_id, repo_path, target, commit_sha, command, files, duration_ms, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(project_id, repo_path, target, commit_sha) DO UPDATE SET command = excluded.command, files = excluded.files, duration_ms = excluded.duration_ms, at = excluded.at`)
    .run(...key, t.command, JSON.stringify(files), Math.round(r.durationMs), at);
  return { ...base, status: 'built', durationMs: Math.round(r.durationMs), artifacts: files.map((f) => f.rel), delivered: files.map((f) => f.path), output: tail(r.output, 1500), at };
}

// ── step 5: the sheet ────────────────────────────────────────────────────────────

/** The sheet of a build, as HTML — from the record alone, so the file and the route are the same thing. */
export function testSheetHtml(b: TestBuild): string {
  const project = db.prepare('SELECT name FROM projects WHERE id = ?').get(b.projectId) as { name?: string } | undefined;
  const rel = (file: string) => (b.dir ? path.relative(b.dir, file).split(path.sep).join('/') : path.basename(file));
  return renderTestSheet({
    buildId: b.id, projectName: project?.name ?? 'Project', label: buildLabel(b), commit: b.commit, date: (b.readyAt ?? b.createdAt).slice(0, 10),
    url: b.url, artifacts: b.targets.flatMap((t) => t.delivered.map(rel)), features: b.features, items: b.items,
    installed: !!b.publishedAt,
  });
}

function writeSheet(b: TestBuild, projectName: string): TestBuild {
  const dir = deliveryDir(b, projectName);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, SHEET_FILE);
  fs.writeFileSync(file, testSheetHtml({ ...b, dir }));
  return patch(b.id, { sheetPath: file });
}

/** The sheet, for the route. Only a build that got past draft has one. */
export function testSheetOf(buildId: string): string {
  const b = buildOrThrow(buildId);
  if (b.status === 'draft' || !b.sheetPath) throw new TestBuildError('this build has no test sheet — a sheet is written when the checks are green and every target is built', 409);
  return testSheetHtml(b);
}

// ── cutting ──────────────────────────────────────────────────────────────────────

export interface CutOptions {
  /** A commit, tag or branch of the primary repo. Default: the head of its default branch. */
  commit?: unknown;
  release?: unknown;
  /** "Run anyway": execute every check even when a pass could be reused. */
  force?: unknown;
  /** "Run QA now": start the app and run the checks; build nothing. */
  qaOnly?: boolean;
}

/**
 * Cut a test build (or, with `qaOnly`, run its checks). Resolves once the commit is known and the
 * record exists; the work itself goes on in the background — poll the build. `existing` = a build
 * past draft is on record for this commit and nothing was started.
 */
export async function cutTestBuild(projectId: string, opts: CutOptions = {}): Promise<{ build: TestBuild; existing: boolean }> {
  const project = projectOrThrow(projectId);
  if (active.has(projectId)) throw new TestBuildError('a test build of this project is being cut right now — wait for it', 409);
  let release!: () => void;
  const slot: Slot = { buildId: '', done: new Promise<void>((resolve) => { release = resolve; }), release: () => {} };
  slot.release = () => { if (active.get(projectId) === slot) active.delete(projectId); release(); };
  active.set(projectId, slot);   // before the first await: two requests cannot both get here
  try {
    const repos = projectRepos(projectId);
    if (repos.length === 0) throw new TestBuildError('this project has no repo to build', 409);
    const primary = repos[0];
    const wanted = typeof opts.commit === 'string' ? opts.commit.trim() : '';
    if (wanted && (!/^[A-Za-z0-9._/~-]{1,200}$/.test(wanted) || wanted.startsWith('-'))) throw new TestBuildError('that is not a commit, tag or branch name');
    const commits: { repoPath: string; commit: string }[] = [];
    for (const repo of repos) {
      const a = homeAccess(repo);
      const commit = repo === primary && wanted ? await revParse(a, wanted) : await defaultCommit(a);
      if (!commit && repo === primary) throw new TestBuildError(wanted ? `${wanted} is not a commit of ${path.basename(repo)}` : `${path.basename(repo)} has no commit to build`, wanted ? 400 : 409);
      commits.push({ repoPath: repo, commit });
    }
    const commitKey = sha256(JSON.stringify(commits.map((c) => [normalizeRepoPath(c.repoPath), c.commit]).sort((x, y) => x[0].localeCompare(y[0]))));
    const releaseName = opts.release === undefined ? undefined : oneLine(opts.release, 100);

    const rows = db.prepare('SELECT * FROM test_builds WHERE project_id = ? AND commit_key = ? ORDER BY number DESC').all(projectId, commitKey) as Record<string, unknown>[];
    const past = rows.find((r) => r.status !== 'draft');
    // Step 1. (QA on a build that is ready runs its checks again; one already sent is left as it is.)
    if (past && !(opts.qaOnly && past.status === 'ready')) { slot.release(); return { build: rowToBuild(past), existing: true }; }
    let row = past ?? rows.find((r) => r.status === 'draft');
    if (!row) {
      const id = randomUUID();
      const number = ((db.prepare('SELECT MAX(number) AS n FROM test_builds WHERE project_id = ?').get(projectId) as { n: number | null }).n ?? 0) + 1;
      db.prepare(`INSERT INTO test_builds (id, project_id, number, release, commit_sha, commits, commit_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, projectId, number, releaseName ?? '', commits[0].commit, JSON.stringify(commits), commitKey, now(), now());
      row = db.prepare('SELECT * FROM test_builds WHERE id = ?').get(id) as Record<string, unknown>;
    }
    slot.buildId = row.id as string;
    const build = patch(slot.buildId, { work: 'checking', error: '', ...(releaseName !== undefined && row.status === 'draft' ? { release: releaseName } : {}) });
    void job(build, project.name, { force: opts.force === true, qaOnly: opts.qaOnly === true })
      .catch((err) => {
        console.warn(`[test-builds] ${project.name} build ${build.number}:`, err);
        patch(build.id, { work: '', error: err instanceof Error ? err.message : String(err) });
      })
      .finally(() => slot.release());
    return { build, existing: false };
  } catch (err) {
    slot.release();
    throw err;
  }
}

async function job(b0: TestBuild, projectName: string, opts: { force: boolean; qaOnly: boolean }): Promise<void> {
  let b = b0;
  const projectId = b.projectId;
  const profile = deliveryProfile(projectId);
  const settings = checkSettings(projectId);
  const primary = b.commits[0].repoPath;
  const commitOf = (repo: string) => b.commits.find((c) => normalizeRepoPath(c.repoPath) === normalizeRepoPath(repo));
  const features = b.status === 'draft' ? featuresFor(projectId, b.id, b.release) : b.features;

  // The locked tests of the features in the build, each in the project repo its contract names
  // (a feature that worked in its own worktree names that: the repo it is a worktree OF is meant).
  const locked: { feature: SheetFeature; contract: AcceptanceContract; repo: string }[] = [];
  const checks: BuildCheck[] = [];
  for (const f of features) {
    const contract = lockedContractOf(f.goalId);
    if (!contract || contract.tests.length === 0) continue;
    const ws = getPilot(contract.pilotId)?.workspace?.repos.find((r) => normalizeRepoPath(r.worktreePath) === normalizeRepoPath(contract.repoPath));
    const repo = commitOf(ws?.repoPath ?? contract.repoPath)?.repoPath;
    if (repo) locked.push({ feature: f, contract, repo });
    else checks.push({ kind: 'test', label: f.title, repoPath: contract.repoPath, goalId: f.goalId, criterionId: '', command: '', passed: false, reused: false, durationMs: 0,
      output: `The locked tests of "${f.title}" live in ${contract.repoPath}, which is not one of this project's repos — they cannot be run for this build.` });
  }

  // Every repo this build touches, decided up front: the same set every time is what lets a pass be reused.
  const suites = b.commits.map((c) => ({ repo: c.repoPath, command: settings.repos[normalizeRepoPath(c.repoPath)]?.testCommand ?? '' })).filter((s) => s.command);
  const runRepo = profile.run ? profile.run.repoPath || primary : '';
  const used = [...new Set([primary, ...suites.map((s) => s.repo), runRepo, ...locked.map((l) => l.repo), ...profile.build.map((t) => t.repoPath || primary)].filter(Boolean))];
  const homes = new Map<string, RepoAccess>();
  const trees = new Map<string, { path: string; access: RepoAccess }>();
  for (const repo of used) {
    const commit = commitOf(repo)?.commit ?? '';
    if (!commit) throw new TestBuildError(`${path.basename(repo)} has no commit to build`, 409);
    const home = homeAccess(repo);
    const wt = buildWorktreePath(projectId, repo);
    await prepareWorktree(home, repo, wt, commit);
    homes.set(repo, home);
    trees.set(repo, { path: wt, access: repoAccessFor(wt) });
  }
  const fingerprint = (await trees.get(primary)!.access.fingerprint({ ignore: settings.ignore }).catch(() => null))?.tree ?? '';
  b = patch(b.id, { fingerprint, ...(b.status === 'draft' ? { features } : {}) });

  const session = (repo: string, timeoutMs?: number): CheckSession => checkSession(trees.get(repo)!.access, trees.get(repo)!.path, {
    site: 'test-build', projectId, ignore: settings.ignore, force: opts.force, timeoutMs,
    also: used.filter((r) => r !== repo).map((r) => ({ repoPath: trees.get(r)!.path, access: trees.get(r)!.access })),
  });

  // Steps 2 and 3. The app stays up while the checks run, and is stopped whatever happens.
  let stop: () => Promise<void> = async () => {};
  try {
    let up = true;
    if (profile.run) {
      const started = await startApp(profile.run, trees.get(runRepo)!.access, runRepo);
      checks.unshift(started.check);
      stop = started.stop;
      up = started.check.passed;
    }
    if (up) {
      for (const s of suites) {
        const r = await session(s.repo, settings.suiteTimeoutMs).run(s.command, []);
        checks.push({ kind: 'suite', label: `${path.basename(s.repo)} — the project's tests`, repoPath: s.repo, goalId: '', criterionId: '', command: s.command,
          passed: ok(r), reused: r.reused, durationMs: Math.round(r.durationMs), output: tail(r.timedOut ? `Timed out.\n${r.output}` : r.output) });
      }
      const sessions = new Map<string, CheckSession>();
      for (const l of locked) {
        const tree = trees.get(l.repo)!;
        for (const t of l.contract.tests) {
          const row = { kind: 'test' as const, label: l.feature.title, repoPath: l.repo, goalId: l.feature.goalId, criterionId: t.criterionId, command: t.command };
          // The file that runs is the file that was locked — or nothing runs.
          const reads = await tree.access.readFiles(t.files.map((f) => f.path));
          const off = t.files.filter((f) => { const now = reads.find((x) => x.path === f.path); return !now || !now.exists || now.sha256 !== f.sha256; });
          if (off.length) {
            checks.push({ ...row, passed: false, reused: false, durationMs: 0,
              output: `Not run: ${off.map((f) => f.path).join(', ')} ${off.length === 1 ? 'is' : 'are'} not what was locked for ${t.criterionId} (missing from this commit, or changed since). Is the feature merged into the commit being built?` });
            continue;
          }
          if (!sessions.has(l.repo)) sessions.set(l.repo, session(l.repo));
          const r = await sessions.get(l.repo)!.run(t.command, t.files.map((f) => ({ path: f.path, sha256: f.sha256 })), t.criterionId);
          checks.push({ ...row, passed: ok(r), reused: r.reused, durationMs: Math.round(r.durationMs), output: tail(r.timedOut ? `Timed out.\n${r.output}` : r.output) });
        }
      }
    }
  } finally {
    await stop().catch(() => {});
  }
  const failed = checks.filter((c) => !c.passed).length;
  const verdict: BuildVerdict = { status: failed ? 'red' : 'green', passed: checks.length - failed, failed, reused: checks.filter((c) => c.reused).length, checks, at: now() };
  if (failed) {
    // Never ready while a check is red — a build that was ready goes back to draft.
    patch(b.id, { verdict, work: '', status: b.status === 'ready' ? 'draft' : b.status, error: `${failed} of ${checks.length} check${checks.length === 1 ? '' : 's'} failed — nothing was built` });
    return;
  }
  b = patch(b.id, { verdict });
  if (opts.qaOnly || b.status !== 'draft') { patch(b.id, { work: '' }); return; }

  // Step 4: one target after the other (they share the worktree), each at most once per commit.
  b = patch(b.id, { work: 'building' });
  const dir = deliveryDir(b, projectName);
  const targets: TargetResult[] = [];
  for (const t of profile.build) {
    const repo = t.repoPath || primary;
    let result: TargetResult;
    try { result = await buildTarget(b, t, repo, commitOf(repo)!.commit, homes.get(repo)!, trees.get(repo)!.path, dir); }
    catch (err) { result = { name: t.name, repoPath: repo, command: t.command, pattern: t.artifact, status: 'failed', durationMs: 0, artifacts: [], delivered: [], output: err instanceof Error ? err.message : String(err), at: now() }; }
    targets.push(result);
    b = patch(b.id, { targets });
  }
  const broken = targets.filter((t) => t.status === 'failed').map((t) => t.name);
  if (broken.length) { patch(b.id, { work: '', error: `the build failed for: ${broken.join(', ')} — cut again once it is fixed; what was built is kept` }); return; }

  // Step 5.
  const channel = profile.channel;
  b = patch(b.id, { items: generateItems(projectId, b.features), url: b.url || (channel.kind === 'url' ? channel.url : ''), readyAt: now() });
  b = writeSheet(b, projectName);
  patch(b.id, { status: 'ready', work: '', error: '' });
}

/** TEST ONLY — wait until no build is being cut. */
export async function settleTestBuildsForTests(): Promise<void> {
  while (active.size) await Promise.allSettled([...active.values()].map((s) => s.done));
}

// ── what the owner does with a build ─────────────────────────────────────────────

function httpUrl(v: unknown): string {
  const s = oneLine(v, 2000);
  if (!s) return '';
  let u: URL;
  try { u = new URL(s); } catch { throw new TestBuildError('that is not a URL'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new TestBuildError('the URL must start with http:// or https://');
  return u.toString();
}

function rewriteSheet(b: TestBuild): TestBuild {
  if (b.status === 'draft' || !b.sheetPath) return b;
  const project = db.prepare('SELECT name FROM projects WHERE id = ?').get(b.projectId) as { name?: string } | undefined;
  return writeSheet(b, project?.name ?? 'Project');
}

/** The build went out on the payload channel: recorded, and its sheet now tells the tester to open the app they have. */
export function markTestBuildPublished(id: string, at: string): TestBuild {
  return rewriteSheet(patch(id, { publishedAt: at }));
}

/** The release it is of, where it is deployed, the owner's note. Release and URL are on the sheet, so they are fixed once it is sent. */
export function updateTestBuild(id: string, input: { release?: unknown; url?: unknown; note?: unknown }): TestBuild {
  const b = buildOrThrow(id);
  const p: Partial<TestBuild> = {};
  if (input.release !== undefined || input.url !== undefined) {
    if (b.status !== 'draft' && b.status !== 'ready') throw new TestBuildError('this build was sent — its sheet is no longer changed', 409);
    if (input.release !== undefined) p.release = oneLine(input.release, 100);
    if (input.url !== undefined) p.url = httpUrl(input.url);
  }
  if (input.note !== undefined) p.ownerNote = typeof input.note === 'string' ? input.note.trim().slice(0, 4000) : '';
  return rewriteSheet(patch(id, p));
}

/**
 * The sheet's items, edited by the owner before it is sent. An item the build generated keeps what it
 * is (which feature, which criterion) — only its wording changes; anything else is the owner's own.
 */
export function updateTestBuildItems(id: string, raw: unknown): TestBuild {
  const b = buildOrThrow(id);
  if (b.status !== 'ready') throw new TestBuildError(b.status === 'draft' ? 'this build has no sheet yet' : 'this build was sent — the sheet the tester holds is the sheet', 409);
  if (!Array.isArray(raw)) throw new TestBuildError('items is a list');
  if (raw.length > MAX_ITEMS) throw new TestBuildError(`at most ${MAX_ITEMS} items`);
  const generated = new Map(b.items.map((i) => [i.id, i]));
  const features = new Set(b.features.map((f) => f.goalId));
  const used = new Set<string>();
  const items: SheetItem[] = [];
  for (const it of raw) {
    const r = (it && typeof it === 'object' ? it : {}) as Record<string, unknown>;
    const text = oneLine(r.text, 600);
    if (!text) continue;
    const expect = oneLine(r.expect, 600);
    const known = typeof r.id === 'string' && !used.has(r.id) ? generated.get(r.id) : undefined;
    const item: SheetItem = known
      ? { ...known, text, expect }
      : { id: `custom:${randomUUID().slice(0, 8)}`, kind: 'custom', goalId: typeof r.goalId === 'string' && features.has(r.goalId) ? r.goalId : '', criterionId: '', text, expect };
    used.add(item.id);
    items.push(item);
  }
  return rewriteSheet(patch(id, { items }));
}

/** Where the build stands, recorded by the owner by hand: sent to the tester, passed, failed. */
export function recordTestBuildVerdict(id: string, input: { status?: unknown; note?: unknown }): TestBuild {
  const b = buildOrThrow(id);
  const status = String(input.status ?? '');
  if (!(OWNER_STATUSES as readonly string[]).includes(status)) throw new TestBuildError(`status is one of: ${OWNER_STATUSES.join(', ')} — "ready" is reached by cutting the build, never set by hand`);
  if (b.status === 'draft') throw new TestBuildError('this build is not ready — its checks are not green or it is not built', 409);
  const t = now();
  return patch(id, {
    status: status as TestBuildStatus, sentAt: b.sentAt ?? t, decidedAt: status === 'sent' ? b.decidedAt : t,
    ...(input.note !== undefined ? { ownerNote: typeof input.note === 'string' ? input.note.trim().slice(0, 4000) : '' } : {}),
  });
}

// ── what comes back ──────────────────────────────────────────────────────────────

export interface AcceptedResults { build: TestBuild; accepted: number; ignored: string[]; dropped: number; failures: TesterFailure[] }

/**
 * The block the tester sent back, pasted by the owner. Untrusted text: parsed, capped, matched
 * against this build's own items — an id that is not on the sheet is ignored and reported. Nothing
 * in it is executed, and it does not decide the build: that verdict is the owner's to record.
 * Each failed item waits in Needs You (lib/tester-failures.ts) until a fix is opened or it is set aside.
 */
export function acceptTestResults(id: string, block: unknown): AcceptedResults {
  const b = buildOrThrow(id);
  if (b.status === 'draft') throw new TestBuildError('this build has no test sheet, so there are no results to take', 409);
  const parsed = parseResultsBlock(block);
  if (!parsed.ok) throw new TestBuildError(parsed.error);
  const r = parsed.value;
  if (r.build !== b.id) throw new TestBuildError('these results are for another test build — paste them into the build they were made from');
  const onSheet = new Map(b.items.map((i) => [i.id, i]));
  const items: StoredResults['items'] = { ...(b.results?.items ?? {}) };
  const ignored: string[] = [];
  let accepted = 0;
  for (const it of r.items) {
    const item = onSheet.get(it.id);
    if (!item) { if (ignored.length < 50) ignored.push(it.id.slice(0, 80)); continue; }
    accepted++;
    items[item.id] = { result: it.result, note: it.note };
    if (it.result === 'fail') {
      recordTesterFailure({
        buildId: b.id, projectId: b.projectId, goalId: item.goalId, pilotId: item.goalId ? pilotsForGoal(item.goalId)[0]?.id ?? '' : '',
        itemId: item.id, criterionId: item.criterionId, text: item.text, note: it.note, tester: r.tester,
      });
    } else if (it.result === 'pass') clearTesterFailure(b.id, item.id);
  }
  const counts: Record<ItemResult, number> = { pass: 0, fail: 0, skip: 0 };
  for (const v of Object.values(items)) counts[v.result]++;
  const build = patch(id, { results: { tester: r.tester, overall: r.overall, notes: r.notes, counts, items, ignored, at: now() } });
  return { build, accepted, ignored, dropped: parsed.dropped, failures: failuresOfBuild(id) };
}

/**
 * One action from failures to a fix: the named failures of this build become a fix stage on a
 * delivered feature (acceptance-runner's addFixStage, by its second entry). Failures of a feature are
 * fixed in that feature; a smoke item belongs to none, so the person says which feature takes it.
 */
export function openFixStage(buildId: string, input: { failureIds?: unknown; pilotId?: unknown }): { stage: PilotStage; pilotId: string; failures: TesterFailure[] } {
  const b = buildOrThrow(buildId);
  const ids = Array.isArray(input.failureIds) ? [...new Set(input.failureIds.filter((x): x is string => typeof x === 'string'))].slice(0, 30) : [];
  if (ids.length === 0) throw new TestBuildError('name the failures to fix');
  const failures = ids.map((fid) => {
    const f = getTesterFailure(fid);
    if (!f || f.buildId !== b.id) throw new TestBuildError('no such failure on this build', 404);
    return f;
  });
  const busy = failures.find((f) => f.status !== 'open');
  if (busy) throw new TestBuildError(busy.status === 'fixing' ? 'a fix is already open for this' : 'this failure was set aside', 409);
  const owners = [...new Set(failures.map((f) => f.pilotId).filter(Boolean))];
  const named = typeof input.pilotId === 'string' ? input.pilotId.trim() : '';
  if (owners.length > 1) throw new TestBuildError('these failures belong to different features — open a fix for each feature');
  if (named && owners.length === 1 && owners[0] !== named) throw new TestBuildError('a failure of one feature is fixed in that feature, not in another');
  const pilotId = named || owners[0] || '';
  if (!pilotId) throw new TestBuildError('a smoke check belongs to no feature — say which feature fixes it');
  const pilot = getPilot(pilotId);
  const ofProject = pilot ? (db.prepare('SELECT project_id FROM goals WHERE id = ?').get(pilot.goalId) as { project_id?: string } | undefined)?.project_id : undefined;
  if (!pilot || ofProject !== b.projectId) throw new TestBuildError('no such feature in this project', 404);
  let stage: PilotStage;
  try {
    stage = addFixStage(pilotId, { failures: failures.map((f) => ({ criterionId: f.criterionId, text: f.text, note: f.note })), from: buildLabel(b) });
  } catch (err) {
    if (err instanceof PilotError) throw new TestBuildError(err.message, err.status);
    throw err;
  }
  for (const f of failures) setTesterFailureStatus(f.id, 'fixing', stage.id);
  return { stage, pilotId, failures: failuresOfBuild(buildId) };
}

/** Set a reported failure aside without a fix. */
export function dismissTesterFailure(buildId: string, failureId: string): TesterFailure {
  const f = getTesterFailure(failureId);
  if (!f || f.buildId !== buildId) throw new TestBuildError('no such failure on this build', 404);
  if (f.status === 'open') setTesterFailureStatus(f.id, 'dismissed');
  return getTesterFailure(failureId)!;
}

export { failuresOfBuild };
