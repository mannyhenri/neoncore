/**
 * WHICH MAC RUNS THE PREVIEWS. Each project has one HUB (normally the always-on Mac Pro): the Mac
 * whose NeonCore has testing turned on for it. Every other Mac is LINKED to the hub with a code the
 * hub shows (its tester address for the project + a publish key, Testers → Previews → "Link another
 * Mac"). Then, wherever a feature is built:
 *
 *   built on the hub     → the hub starts the preview itself;
 *   built on another Mac → that Mac pushes the branch (the feature's PR already did) and tells the
 *                          hub over /api/t/<key>/previews — the one door the tunnel gateway lets
 *                          through, so it works from a café as well as from the next room;
 *   neither              → nothing (testing is not set up for this project here).
 *
 * Project ids differ between Macs (each has its own database), so the hub finds its own clone of the
 * repo by the repo's remote, never by path — the MacBook's ~/Code/x and the Mac Pro's ~/Documents/Git/x
 * are the same repo.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import { requestBuild } from './builds.js';
import { buildsAnything } from './build-settings.js';
import path from 'path';
import db from '../../db.js';
import { getPilot } from '../goal-pilot.js';
import { TesterError, nowIso, getTesterProject } from './store.js';
import { originOf, startPreview } from './previews.js';
import { FOLDER_SNAPSHOT } from './deliveries.js';

export interface HubLink { projectId: string; hubUrl: string; publishKey: string; createdAt: string }

export function getHubLink(projectId: string): HubLink | null {
  const r = db.prepare('SELECT * FROM tester_hub_links WHERE project_id = ?').get(projectId) as Record<string, string> | undefined;
  return r ? { projectId: r.project_id, hubUrl: r.hub_url, publishKey: r.publish_key, createdAt: r.created_at } : null;
}

/** The code a hub gives other Macs: "<hub tester address>#<publish key>". */
export function hubCode(base: string, key: string, publishKey: string): string {
  return `${base.replace(/\/+$/, '')}/api/t/${key}#${publishKey}`;
}

export function parseHubCode(code: string): { hubUrl: string; publishKey: string } {
  const s = String(code ?? '').trim();
  const i = s.lastIndexOf('#');
  const hubUrl = (i > 0 ? s.slice(0, i) : '').replace(/\/+$/, '');
  const publishKey = i > 0 ? s.slice(i + 1).trim() : '';
  let ok = false;
  try { const u = new URL(hubUrl); ok = /^https?:$/.test(u.protocol) && /\/api\/t\/[^/]+$/.test(u.pathname); } catch { /* not a URL */ }
  if (!ok || publishKey.length < 16) throw new TesterError('that is not a hub code — copy it from the hub Mac: Testers → Previews → Link another Mac', 400);
  return { hubUrl, publishKey };
}

export function linkHub(projectId: string, code: string): HubLink {
  if (getTesterProject(projectId) && !getTesterProject(projectId)!.revokedAt) {
    throw new TesterError('this Mac is already the hub for this project (testing is on here) — turn testing off here first, or link the other way round', 409);
  }
  const { hubUrl, publishKey } = parseHubCode(code);
  db.prepare(`INSERT INTO tester_hub_links (project_id, hub_url, publish_key, created_at) VALUES (?,?,?,?)
              ON CONFLICT(project_id) DO UPDATE SET hub_url = excluded.hub_url, publish_key = excluded.publish_key, created_at = excluded.created_at`)
    .run(projectId, hubUrl, publishKey, nowIso());
  return getHubLink(projectId)!;
}

export function unlinkHub(projectId: string): void {
  db.prepare('DELETE FROM tester_hub_links WHERE project_id = ?').run(projectId);
}

/** What a finished feature is, for a preview. */
export interface Delivery {
  projectId: string; goalId: string; featureName: string; changes: string;
  /** Set (with goalId '') when this is the one version of a finished epic (epic-delivery.ts). */
  epicId?: string;
  /** `commit`: set for a feature built in the project's own folder — the folder as it stood (see folderCommit). */
  repos: { repoPath: string; branch: string; commit?: string }[];
}

export function deliveryOf(pilotId: string): Delivery | null {
  const pilot = getPilot(pilotId);
  if (!pilot) return null;
  const goal = db.prepare('SELECT name, description, project_id FROM goals WHERE id = ?').get(pilot.goalId) as { name: string; description: string; project_id: string } | undefined;
  if (!goal?.project_id) return null;
  const ws = pilot.workspace;
  const repos = ws
    ? ws.repos.filter((r) => !r.removed).map((r) => ({ repoPath: r.repoPath, branch: ws.branch }))
    : [];
  if (!repos.length) {
    // Finished in place: the project's repo on whatever branch it is on.
    const primary = (db.prepare('SELECT primary_repo FROM projects WHERE id = ?').get(goal.project_id) as { primary_repo?: string } | undefined)?.primary_repo ?? '';
    if (!primary) return null;
    let branch = '';
    try { branch = require_git(primary, ['rev-parse', '--abbrev-ref', 'HEAD']); } catch { /* not a repo */ }
    if (!branch || branch === 'HEAD') return null;
    let commit = '';
    try { commit = folderCommit(primary, pilot.goalId); } catch (err) { console.warn(`[tester] snapshot of ${primary}:`, err instanceof Error ? err.message : err); }
    repos.push({ repoPath: primary, branch, ...(commit ? { commit } : {}) });
  }
  return { projectId: goal.project_id, goalId: pilot.goalId, featureName: goal.name, changes: goal.description.slice(0, 2000), repos };
}

/**
 * THE FOLDER AS IT STANDS, as a commit. A feature built in place was tested by QA in that folder —
 * with whatever is not committed, and whatever is not pushed. origin's branch may hold neither, so
 * testers get this: HEAD when the folder is clean, else a snapshot of it (tracked edits and new
 * files; nothing git ignores). The snapshot is made with a scratch index: the folder, its index and
 * its branch are not touched, and nothing is pushed. A ref keeps it from being collected.
 */
export function folderCommit(repo: string, goalId: string): string {
  const head = require_git(repo, ['rev-parse', 'HEAD']);
  if (!require_git(repo, ['status', '--porcelain'])) return head;
  const index = path.join(os.tmpdir(), `neoncore-index-${process.pid}-${Date.now()}`);
  const env = { ...process.env, GIT_INDEX_FILE: index, GIT_AUTHOR_NAME: 'NeonCore', GIT_AUTHOR_EMAIL: 'neoncore@localhost', GIT_COMMITTER_NAME: 'NeonCore', GIT_COMMITTER_EMAIL: 'neoncore@localhost' };
  const g = (args: string[]) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', timeout: 120_000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    g(['read-tree', 'HEAD']);
    g(['add', '-A']);
    const sha = g(['commit-tree', g(['write-tree']), '-p', head, '-m', FOLDER_SNAPSHOT]);
    g(['update-ref', `refs/neoncore/delivered/${goalId.replace(/[^\w-]/g, '') || 'feature'}`, sha]);
    return sha;
  } finally { fs.rmSync(index, { force: true }); }
}

/** Is `commit` on origin (so another Mac can fetch it)? */
function onOrigin(repo: string, commit: string): boolean {
  try { require_git(repo, ['fetch', '--quiet', 'origin']); } catch { /* offline: what we last saw of it */ }
  try { return !!require_git(repo, ['branch', '-r', '--contains', commit]); } catch { return false; }
}

function require_git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

/** Tell the hub (or start here). Returns what happened, for the log and the tests. */
export async function deliverPreview(d: Delivery, fetchImpl: typeof fetch = fetch): Promise<{ where: 'here' | 'hub' | 'none'; error?: string }[]> {
  const local = getTesterProject(d.projectId);
  const link = getHubLink(d.projectId);
  const out: { where: 'here' | 'hub' | 'none'; error?: string }[] = [];
  // One preview per feature: the first repo whose app the recipe runs (the primary, when it is in the set).
  const primary = (db.prepare('SELECT primary_repo FROM projects WHERE id = ?').get(d.projectId) as { primary_repo?: string } | undefined)?.primary_repo ?? '';
  const repo = d.repos.find((r) => r.repoPath.replace(/\/+$/, '') === primary.replace(/\/+$/, '')) ?? d.repos[0];
  if (!repo) return [{ where: 'none', error: 'no repo' }];

  if (local && !local.revokedAt) {
    // Stage 3: tester builds (desktop, phones, simulators) are made right here, whether or not there is a web preview.
    if (buildsAnything(local.builds)) {
      try {
        const rel = requestBuild({ projectId: d.projectId, repoPath: repo.repoPath, branch: repo.branch, commit: repo.commit, featureName: d.featureName, featureGoalId: d.goalId, epicId: d.epicId, changes: d.changes });
        out.push({ where: 'here', ...(rel?.status === 'failed' ? { error: rel.error } : {}) });
      } catch (err) { out.push({ where: 'here', error: err instanceof Error ? err.message : String(err) }); }
      if (!local.recipe.command) return out;
    }
    if (!local.recipe.command) return [{ where: 'none', error: 'no preview command set' }];
    try {
      await startPreview({ projectId: d.projectId, repoPath: repo.repoPath, branch: repo.branch, commit: repo.commit, featureName: d.featureName, featureGoalId: d.goalId, epicId: d.epicId, changes: d.changes, sourceMachine: os.hostname() });
      out.push({ where: 'here' });
    } catch (err) { out.push({ where: 'here', error: err instanceof Error ? err.message : String(err) }); }
    return out;
  }
  if (link) {
    // The hub fetches from origin: what was built in this folder and never pushed is not there.
    if (repo.commit && !onOrigin(repo.repoPath, repo.commit)) {
      return [{ where: 'hub', error: `"${d.featureName}" was built in ${repo.repoPath} and is not pushed — the hub would build the older code. Commit and push ${repo.branch}, then send it again (POST /api/tester/features/<feature id>/send).` }];
    }
    try {
      const res = await fetchImpl(`${link.hubUrl}/previews`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-NeonCore-Publish': link.publishKey },
        body: JSON.stringify({ remote: originOf(repo.repoPath), repoName: path.basename(repo.repoPath), branch: repo.branch, featureName: d.featureName, changes: d.changes, sourceMachine: os.hostname() }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({})) as { error?: string };
        out.push({ where: 'hub', error: body.error || `the hub answered ${res.status}` });
      } else out.push({ where: 'hub' });
    } catch (err) { out.push({ where: 'hub', error: `the hub did not answer: ${err instanceof Error ? err.message : err}` }); }
    return out;
  }
  return [{ where: 'none' }];
}
