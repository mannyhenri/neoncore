/**
 * WHAT HAS REACHED THE TESTERS — the preview or build that carries a fix.
 *
 * A fix counts as delivered only by a delivery made AFTER the fix's feature was (last) marked done:
 * an older preview of the same feature is still running the old code. A project that ships nothing
 * to testers (no preview recipe, no builds) has nothing to deliver — its fixes are simply Fixed.
 */
import { execFileSync } from 'child_process';
import db from '../../db.js';
import { getTesterProject, type TesterProject } from './store.js';
import { previewLink, type Preview } from './previews.js';
import { buildsAnything } from './build-settings.js';

export interface Delivery {
  key: string;                  // 'preview:<id>' | 'release:<id>' — what a tester's answer is about
  kind: 'preview' | 'build';
  version: string;              // a build's version, or the preview's short commit
  at: string;                   // when it was made
  previewId: string;
  releaseId: string;
}

/** The message of a commit that is a snapshot of a folder with work nobody committed (hub.ts folderCommit). */
export const FOLDER_SNAPSHOT = 'NeonCore: the folder as QA tested it (not committed by its owner)';

/** Slack for clocks: a delivery started in the same moment the feature was marked done still has it. */
const SAME_MOMENT_MS = 60_000;

export function deliversToTesters(project: TesterProject | null): boolean {
  return !!project && !project.revokedAt && (!!project.recipe.command || buildsAnything(project.builds));
}

/** The newest preview or ready build of `goalId` made since it was last done — or null. */
export function deliveryForGoal(projectId: string, goalId: string): Delivery | null {
  return ownDelivery(projectId, goalId, true);
}

/**
 * The round a feature's testing is counted under: its own newest delivery since it was last done,
 * still running or not. A preview that expired is still the round — testers go on testing the
 * feature on a newer version (`whereToTest`).
 */
export function roundDeliveryForGoal(projectId: string, goalId: string): Delivery | null {
  return ownDelivery(projectId, goalId, false);
}

function ownDelivery(projectId: string, goalId: string, running: boolean): Delivery | null {
  if (!goalId) return null;
  const goal = db.prepare('SELECT done_at, epic_id FROM goals WHERE id = ?').get(goalId) as { done_at?: string; epic_id?: string } | undefined;
  // The feature's own, or the one version of its finished epic (epic-delivery.ts) — whichever is newest.
  const epicId = goal?.epic_id || '(none)';
  const mine = `(feature_goal_id = ? OR epic_id = ?)`;
  const since = goal?.done_at ? Date.parse(goal.done_at) - SAME_MOMENT_MS : 0;
  const pv = db.prepare(`SELECT id, commit_sha, created_at FROM tester_previews WHERE project_id = ? AND ${mine} AND status ${running ? "= 'live'" : "IN ('live', 'starting', 'stopped')"} ORDER BY created_at DESC LIMIT 1`)
    .get(projectId, goalId, epicId) as { id: string; commit_sha: string; created_at: string } | undefined;
  const rel = db.prepare(`SELECT id, version, created_at FROM tester_releases WHERE project_id = ? AND ${mine} AND status = 'ready' AND files != '[]' ORDER BY created_at DESC LIMIT 1`)
    .get(projectId, goalId, epicId) as { id: string; version: string; created_at: string } | undefined;
  const out: Delivery[] = [];
  if (pv && Date.parse(pv.created_at) >= since) out.push(previewDelivery(pv));
  if (rel && Date.parse(rel.created_at) >= since) out.push(releaseDelivery(rel));
  return out.sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
}
const previewDelivery = (r: { id: string; commit_sha: string; created_at: string }): Delivery =>
  ({ key: `preview:${r.id}`, kind: 'preview', version: r.commit_sha.slice(0, 7) || 'preview', at: r.created_at, previewId: r.id, releaseId: '' });
const releaseDelivery = (r: { id: string; version: string; created_at: string }): Delivery =>
  ({ key: `release:${r.id}`, kind: 'build', version: r.version, at: r.created_at, previewId: '', releaseId: r.id });

/**
 * WHAT A TESTER OPENS TO TEST A FEATURE: the newest running preview (or ready build) that has the
 * feature's code — so a feature is tested as the app is now, and a later change that broke it shows.
 * A version without the feature's commit (another branch) is not one; then it is the feature's own
 * delivery, and null when that is no longer running either.
 */
export function whereToTest(projectId: string, own: Delivery): Delivery | null {
  type Row = { id: string; commit_sha: string; repo_path: string; created_at: string; version: string };
  const rows = (own.kind === 'preview'
    ? db.prepare(`SELECT id, commit_sha, repo_path, created_at, '' AS version FROM tester_previews WHERE project_id = ? AND status = 'live' ORDER BY created_at DESC`)
    : db.prepare(`SELECT id, commit_sha, repo_path, created_at, version FROM tester_releases WHERE project_id = ? AND status = 'ready' AND files != '[]' ORDER BY created_at DESC`)
  ).all(projectId) as Row[];
  const ownId = own.previewId || own.releaseId;
  const ownSha = (db.prepare(`SELECT commit_sha FROM ${own.kind === 'preview' ? 'tester_previews' : 'tester_releases'} WHERE id = ?`).get(ownId) as { commit_sha?: string } | undefined)?.commit_sha ?? '';
  for (const r of rows) {
    if (r.id === ownId) return own;
    if (r.created_at < own.at) break;
    if (hasCommit(r.repo_path, r.commit_sha, ownSha)) return own.kind === 'preview' ? previewDelivery(r) : releaseDelivery(r);
  }
  return null;
}

/** Whether `older` is part of `newer`'s history. Commits do not change: a known answer is kept. */
const ancestry = new Map<string, boolean>();
function hasCommit(repoPath: string, newer: string, older: string): boolean {
  if (!repoPath || !newer || !older) return false;
  if (newer === older) return true;
  const k = `${repoPath}\n${newer}\n${older}`;
  const known = ancestry.get(k);
  if (known !== undefined) return known;
  const git = (args: string[]) => execFileSync('git', args, { cwd: repoPath, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim();
  const within = (commit: string): boolean | null => {
    try { git(['merge-base', '--is-ancestor', commit, newer]); return true; }
    // Exit 1 is "no". Anything else (a commit not fetched yet, no repository) is "not known".
    catch (err) { return (err as { status?: number }).status === 1 ? false : null; }
  };
  let has = within(older);
  // A feature built in place is delivered as a snapshot of its folder (hub.ts folderCommit), which
  // is in no later history. The folder keeps that work, so whatever was made from the commit the
  // snapshot stands on, or from a later one, has it.
  if (has === false) {
    try { if (git(['log', '-1', '--format=%s', older]) === FOLDER_SNAPSHOT) has = within(`${older}^`); } catch { has = null; }
  }
  if (has === null) return false;       // not known: ask again later
  ancestry.set(k, has);
  return has;
}

/** Where a tester goes to try it: the preview with their token, or their page's installs and phones (`page`). */
export function deliveryLink(d: Delivery, projectId: string, testerToken: string, page: string): string {
  const project = getTesterProject(projectId);
  if (!project) return '';
  if (d.kind === 'preview') {
    const r = db.prepare('SELECT * FROM tester_previews WHERE id = ?').get(d.previewId) as Record<string, unknown> | undefined;
    if (!r) return '';
    return previewLink({ publicUrl: String(r.public_url ?? '') } as Preview, project, testerToken);
  }
  return `${page}#install`;
}
