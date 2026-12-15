/**
 * WHAT HAS REACHED THE TESTERS — the preview or build that carries a fix.
 *
 * A fix counts as delivered only by a delivery made AFTER the fix's feature was (last) marked done:
 * an older preview of the same feature is still running the old code. A project that ships nothing
 * to testers (no preview recipe, no builds) has nothing to deliver — its fixes are simply Fixed.
 */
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

/** Slack for clocks: a delivery started in the same moment the feature was marked done still has it. */
const SAME_MOMENT_MS = 60_000;

export function deliversToTesters(project: TesterProject | null): boolean {
  return !!project && !project.revokedAt && (!!project.recipe.command || buildsAnything(project.builds));
}

/** The newest preview or ready build of `goalId` made since it was last done — or null. */
export function deliveryForGoal(projectId: string, goalId: string): Delivery | null {
  if (!goalId) return null;
  const goal = db.prepare('SELECT done_at FROM goals WHERE id = ?').get(goalId) as { done_at?: string } | undefined;
  const since = goal?.done_at ? Date.parse(goal.done_at) - SAME_MOMENT_MS : 0;
  const pv = db.prepare(`SELECT id, commit_sha, created_at FROM tester_previews WHERE project_id = ? AND feature_goal_id = ? AND status = 'live' ORDER BY created_at DESC LIMIT 1`)
    .get(projectId, goalId) as { id: string; commit_sha: string; created_at: string } | undefined;
  const rel = db.prepare(`SELECT id, version, created_at FROM tester_releases WHERE project_id = ? AND feature_goal_id = ? AND status = 'ready' AND files != '[]' ORDER BY created_at DESC LIMIT 1`)
    .get(projectId, goalId) as { id: string; version: string; created_at: string } | undefined;
  const out: Delivery[] = [];
  if (pv && Date.parse(pv.created_at) >= since) out.push({ key: `preview:${pv.id}`, kind: 'preview', version: pv.commit_sha.slice(0, 7) || 'preview', at: pv.created_at, previewId: pv.id, releaseId: '' });
  if (rel && Date.parse(rel.created_at) >= since) out.push({ key: `release:${rel.id}`, kind: 'build', version: rel.version, at: rel.created_at, previewId: '', releaseId: rel.id });
  return out.sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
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
