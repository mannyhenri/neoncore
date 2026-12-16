/**
 * QA RUNS OFF THE BRANCH BEING TESTED.
 *
 * A QA target says where its app is started: its folder, in the project's main checkout. A feature
 * is not built there — it is built on its own branch, in its own worktree (lib/feature-workspace.ts)
 * — so a feature's test run from the target's folder tests code that does not have the feature
 * until it merges. REQUESTED (2026-12-15): "QA should run off of the branch being tested."
 *
 *   the test is a feature's (qa_feature_links)
 *     its newest pipeline built it in a worktree of the target's repo
 *       still there, not merged   ─► the same folder INSIDE THAT WORKTREE   (the branch under test)
 *       merged / removed / gone   ─► the target's folder                     (the work landed there)
 *     it was built in place, on a branch of the project's own checkout
 *       not merged                ─► the target's folder, IF that branch is checked out — else
 *                                    refused: the folder holds another branch, never tested in its name
 *       merged                    ─► the target's folder
 *     the feature did not touch the target's repo ─► the target's folder
 *   any other test (written by hand, found exploring) ─► the target's folder
 *
 * A worktree has only what git tracks. One with a package.json and no node_modules gets its
 * dependencies installed before the app starts (the lockfile's own install command).
 */
import { execFile, execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import db from '../../db.js';
import { pilotsForGoal } from '../goal-pilot.js';
import { inPlaceOf } from '../in-place-ship.js';
import { checkEnv } from '../repo-access.js';
import { QaError } from './types.js';
import type { QaTarget } from './store.js';

/** Where the app is started for a test. `branch` is '' for the target's own folder. */
export interface Checkout { dir: string; branch: string }

/** The target's own folder: the one it names, else its project's main repo. */
export function targetFolder(t: QaTarget): string {
  if (t.startDir) return t.startDir;
  const p = t.projectId ? db.prepare('SELECT primary_repo FROM projects WHERE id = ?').get(t.projectId) as { primary_repo?: string } | undefined : undefined;
  return String(p?.primary_repo ?? '');
}

const real = (p: string) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
/** `folder` as a path inside `repo` ('' = the repo itself); null when it is not inside it. */
function within(repo: string, folder: string): string | null {
  const rel = path.relative(real(repo), real(folder));
  return rel.startsWith('..') || path.isAbsolute(rel) ? null : rel;
}
const isDir = (p: string) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

/** The checkout that holds a feature's work for this target. Throws a QaError when it cannot be tested as it stands. */
export function checkoutForGoal(t: QaTarget, goalId: string): Checkout {
  const home = targetFolder(t);
  const here: Checkout = { dir: home, branch: '' };
  if (!home || !goalId) return here;
  const pilot = [...pilotsForGoal(goalId)].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (!pilot) return here;
  const ws = pilot.workspace;
  if (ws) {
    for (const r of ws.repos ?? []) {
      const rel = within(r.repoPath, home);
      if (rel === null) continue;
      if (r.removed || r.pr?.state === 'merged' || !isDir(r.worktreePath)) return here;   // the work landed in the repo
      return { dir: path.join(r.worktreePath, rel), branch: ws.branch };
    }
    return here;
  }
  const ip = inPlaceOf(pilot.id);
  if (!ip || ip.mergedAt || within(ip.repoPath, home) === null) return here;
  let head = '';
  try { head = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: ip.repoPath, encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return here; }   // not a git repo any more
  if (head !== ip.branch) {
    throw new QaError(`QA cannot test this feature as it stands: it was built on ${ip.branch} in ${ip.repoPath}, which now has ${head || 'another commit'} checked out. Check out ${ip.branch} there (or merge it), then run QA again.`);
  }
  return { dir: home, branch: ip.branch };
}

/** The checkout a test runs from: its feature's, when it is a feature's test. */
export function checkoutForTest(t: QaTarget, testId: string): Checkout {
  let goalId = '';
  // The links table is lib/qa/feature-link.ts's; a process that never loaded it has no feature tests.
  try { goalId = (db.prepare('SELECT goal_id FROM qa_feature_links WHERE test_id = ?').get(testId) as { goal_id?: string } | undefined)?.goal_id ?? ''; } catch { /* no table */ }
  return goalId ? checkoutForGoal(t, goalId) : { dir: targetFolder(t), branch: '' };
}

/** What the prompts say about where the app was started from. */
export const checkoutLine = (c: Checkout): string => (c.branch ? `${c.dir}   (branch ${c.branch} — the feature under test; NOT the project's main folder)` : c.dir);

// ── dependencies ──────────────────────────────────────────────────────────────────────────

/** How long installing a worktree's dependencies may take. */
export const INSTALL_TIMEOUT_MS = 15 * 60_000;

/** The lockfile's own install command ('' = nothing to install). */
export function installCommand(dir: string): string {
  const has = (f: string) => fs.existsSync(path.join(dir, f));
  if (!has('package.json')) return '';
  if (has('pnpm-lock.yaml')) return 'pnpm install --frozen-lockfile';
  if (has('yarn.lock')) return 'yarn install --frozen-lockfile';
  if (has('bun.lockb') || has('bun.lock')) return 'bun install --frozen-lockfile';
  return has('package-lock.json') ? 'npm ci' : 'npm install';
}

type Installer = (dir: string) => Promise<void>;
const realInstall: Installer = async (dir) => {
  const cmd = installCommand(dir);
  if (!cmd) return;
  try { await promisify(execFile)('/bin/sh', ['-c', cmd], { cwd: dir, env: checkEnv(), timeout: INSTALL_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 }); }
  catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    throw new Error(`\`${cmd}\` failed in ${dir}:\n${`${e.stdout ?? ''}${e.stderr ?? ''}`.trim().slice(-1200) || e.message || ''}`);
  }
};
let installer: Installer = realInstall;
export function setInstallerForTests(fn: Installer | null): void { installer = fn ?? realInstall; }

const installing = new Map<string, Promise<void>>();
/**
 * A folder with a package.json and no node_modules (in it or above it, inside its worktree) gets its
 * dependencies. One install per folder at a time. Returns the command it ran ('' = nothing to do).
 */
export async function installIfMissing(dir: string): Promise<string> {
  if (!fs.existsSync(path.join(dir, 'package.json'))) return '';
  for (let d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, 'node_modules'))) return '';
    if (fs.existsSync(path.join(d, '.git')) || path.dirname(d) === d) break;   // the worktree's root: no further
  }
  let job = installing.get(dir);
  if (!job) {
    job = installer(dir).finally(() => installing.delete(dir));
    installing.set(dir, job);
  }
  await job;
  return installCommand(dir);
}

/**
 * Make a feature's checkout startable (installIfMissing). The target's own folder is the
 * person's: never installed into.
 */
export async function prepareCheckout(t: QaTarget, c: Checkout): Promise<void> {
  if (!c.branch || real(c.dir) === real(targetFolder(t))) return;
  try { await installIfMissing(c.dir); }
  catch (err) { throw new QaError(`QA could not start the app: installing the dependencies of ${c.branch} failed — ${err instanceof Error ? err.message : String(err)}`); }
}
