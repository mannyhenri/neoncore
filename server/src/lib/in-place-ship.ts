/**
 * A FEATURE BUILT IN PLACE — in the project's own checkout, on a branch — ships like one built in a
 * worktree (lib/feature-workspace.ts), by the same rule: done → PR → merged. Done by a person ships at
 * once; done again after an automatic fix ships once QA passes (lib/qa/after-fix.ts).
 *
 *   recorded   when the pipeline completes: the branch the checkout is on and its base. Nothing when
 *              it was built straight on the base — there is nothing to merge.
 *   shipped    pushed, a PR opened (one opened by hand is reused), checked mergeable, merged
 *              (squash, else merge, else rebase). Then, only if the checkout is still on that branch
 *              and clean: moved back to the base, fast-forwarded, the branch deleted here and on origin.
 *
 * It is the person's own folder: uncommitted changes are never committed and never switched away
 * from — the committed work still merges, the checkout stays as it is.
 */
import { execFile, execFileSync } from 'child_process';
import { promisify } from 'util';
import db from '../db.js';
import { pilotsForGoal } from './goal-pilot.js';
import { prStatus, blockedReason } from './feature-workspace.js';

const run = promisify(execFile);
const T = 120_000;
const git = async (cwd: string, ...args: string[]) => (await run('git', args, { cwd, timeout: T })).stdout.trim();
const gh = async (cwd: string, ...args: string[]) => (await run('gh', args, { cwd, timeout: T, env: process.env })).stdout.trim();
const firstLine = (err: unknown) => (err instanceof Error ? ((err as { stderr?: string }).stderr || err.message) : String(err)).trim().split('\n')[0];

export interface InPlace {
  repoPath: string; branch: string; base: string;
  pr: { url: string; number: number; state: string } | null;
  /** Why the last attempt did not merge ('' = it did, or it has not been tried). */
  error: string;
  mergedAt: string | null;
}

export function inPlaceOf(pilotId: string): InPlace | null {
  const raw = (db.prepare('SELECT in_place FROM goal_pilots WHERE id = ?').get(pilotId) as { in_place?: string } | undefined)?.in_place;
  if (!raw) return null;
  try { return JSON.parse(raw) as InPlace; } catch { return null; }
}
const save = (pilotId: string, ip: InPlace) => db.prepare('UPDATE goal_pilots SET in_place = ? WHERE id = ?').run(JSON.stringify(ip), pilotId);

function syncGit(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}
function defaultBranch(repo: string): string {
  try { return syncGit(repo, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD').replace(/^origin\//, ''); } catch { /* no origin/HEAD */ }
  for (const b of ['main', 'master']) { try { syncGit(repo, 'rev-parse', '--verify', '-q', `refs/heads/${b}`); return b; } catch { /* next */ } }
  return 'main';
}

/** The pipeline completed with no worktree of its own: remember the branch it was built on. */
export function recordInPlace(pilotId: string): InPlace | null {
  const row = db.prepare(`SELECT p.workspace, g.project_id FROM goal_pilots p JOIN goals g ON g.id = p.goal_id WHERE p.id = ?`).get(pilotId) as { workspace: string; project_id: string } | undefined;
  if (!row || row.workspace) return null;
  const repo = (db.prepare('SELECT primary_repo FROM projects WHERE id = ?').get(row.project_id) as { primary_repo?: string } | undefined)?.primary_repo ?? '';
  if (!repo) return null;
  try {
    const branch = syncGit(repo, 'rev-parse', '--abbrev-ref', 'HEAD');
    const base = defaultBranch(repo);
    if (!branch || branch === 'HEAD' || branch === base) return null;
    const ip: InPlace = { repoPath: repo, branch, base, pr: null, error: '', mergedAt: null };
    save(pilotId, ip);
    return ip;
  } catch { return null; }   // not a git repo
}

/** The newest in-place feature pipeline of the goal still to ship, if any. */
export function inPlaceToShip(goalId: string): { pilotId: string; ip: InPlace } | null {
  for (const p of [...pilotsForGoal(goalId)].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    if (p.workspace || p.phase !== 'completed') continue;
    const ip = inPlaceOf(p.id);
    if (ip && !ip.mergedAt) return { pilotId: p.id, ip };
    return null;   // the newest completed one decides
  }
  return null;
}

/** Push, PR, merge, tidy. Returns what it did, for the announcement. */
export async function shipInPlace(pilotId: string): Promise<InPlace | null> {
  const ip = inPlaceOf(pilotId);
  if (!ip || ip.mergedAt) return ip;
  const { repoPath: repo, branch, base } = ip;
  ip.error = '';
  try {
    const ahead = Number(await git(repo, 'rev-list', '--count', `${base}..${branch}`)) || 0;
    if (ahead === 0 && !ip.pr) { ip.error = `no commits on ${branch} — nothing to merge`; save(pilotId, ip); return ip; }
    if (ahead > 0) await git(repo, 'push', '-q', '-u', 'origin', branch);
    let st = await prStatus(repo, branch);
    if (!st) {
      const goal = db.prepare('SELECT g.name FROM goal_pilots p JOIN goals g ON g.id = p.goal_id WHERE p.id = ?').get(pilotId) as { name?: string } | undefined;
      await gh(repo, 'pr', 'create', '--base', base, '--head', branch, '--title', goal?.name || branch,
        '--body', `Built by the NeonCore feature pipeline in the project's checkout, on \`${branch}\`.`);
      st = await prStatus(repo, branch);
    }
    if (!st) { ip.error = 'the PR could not be opened'; save(pilotId, ip); return ip; }
    ip.pr = { url: st.url, number: st.number, state: st.state };
    if (st.state === 'open') {
      const why = blockedReason(st);
      if (why) { ip.error = `not merged: ${why}`; save(pilotId, ip); return ip; }
      let lastErr = '';
      for (const how of ['--squash', '--merge', '--rebase']) {
        try { await gh(repo, 'pr', 'merge', branch, how); lastErr = ''; break; } catch (err) {
          lastErr = firstLine(err);
          if (!/not allowed|merge method|is not enabled/i.test(lastErr)) break;
        }
      }
      if (lastErr) { ip.error = `the merge failed: ${lastErr}`; save(pilotId, ip); return ip; }
      ip.pr.state = 'merged';
    } else if (st.state !== 'merged') {
      ip.error = `its PR is ${st.state} — nothing merged`; save(pilotId, ip); return ip;
    }
    ip.mergedAt = new Date().toISOString();
    save(pilotId, ip);
    await tidy(repo, branch, base);
    return ip;
  } catch (err) {
    ip.error = firstLine(err);
    save(pilotId, ip);
    return ip;
  }
}

/** Their checkout, their call: moved back only when it is still on the branch and clean. */
async function tidy(repo: string, branch: string, base: string): Promise<void> {
  try {
    const head = await git(repo, 'rev-parse', '--abbrev-ref', 'HEAD');
    const dirty = await git(repo, 'status', '--porcelain', '--untracked-files=no');
    if (head === branch && !dirty) await git(repo, 'checkout', '-q', base);
    if (await git(repo, 'rev-parse', '--abbrev-ref', 'HEAD') === base && !dirty) {
      try { await git(repo, 'pull', '-q', '--ff-only', 'origin', base); } catch { /* not fast-forward: left */ }
    }
    if (await git(repo, 'rev-parse', '--abbrev-ref', 'HEAD') !== branch) {
      try { await git(repo, 'branch', '-D', branch); } catch { /* gone */ }
    }
    try { await git(repo, 'push', '-q', 'origin', '--delete', branch); } catch { /* GitHub deleted it */ }
  } catch { /* tidying is best effort */ }
}
