/**
 * THE ONE VERSION OF A FINISHED EPIC (see epic-gate.ts for the rule).
 *
 * It is made from the project's own folder as it stands — every feature of the epic is merged there
 * (epic-gate holds it until they are) — the same way a feature built in place is (hub.ts
 * folderCommit). The preview and the build carry the EPIC's id, not a feature's: every feature of
 * the epic finds them as its round (deliveries.ts).
 */
import { execFileSync } from 'child_process';
import db from '../../db.js';
import { getPilot } from '../goal-pilot.js';
import { getTesterProject } from './store.js';
import { deliversToTesters } from './deliveries.js';
import { deliveryOf, deliverPreview, folderCommit, getHubLink } from './hub.js';
import { epicOfGoal, heldForEpic, inEpicVersion, holdOfEpic, epicHolds, markEpicDelivery, clearEpicFailure } from './epic-gate.js';

type Out = { where: 'here' | 'hub' | 'none'; error?: string };

/** A feature finished and passed QA: send it — or, when it is part of an epic, the epic once that is whole. */
export async function deliverFeatureToTesters(pilotId: string, fetchImpl: typeof fetch = fetch): Promise<Out[]> {
  const pilot = getPilot(pilotId);
  if (!pilot) return [];
  if (heldForEpic(pilot.goalId)) return deliverEpicIfReady(epicOfGoal(pilot.goalId)!.id, fetchImpl);
  if (inEpicVersion(pilot.goalId)) return [];
  const d = deliveryOf(pilotId);
  return d ? deliverPreview(d, fetchImpl) : [];
}

/** Send the epic if it is whole and was not sent. [] when there is nothing to do. */
export async function deliverEpicIfReady(epicId: string, fetchImpl: typeof fetch = fetch): Promise<Out[]> {
  const hold = holdOfEpic(epicId);
  if (!hold || hold.status !== 'ready') return [];
  const projectId = (db.prepare('SELECT project_id FROM epics WHERE id = ?').get(epicId) as { project_id: string }).project_id;
  // Nobody to send it to: nothing is held back either.
  if (!deliversToTesters(getTesterProject(projectId)) && !getHubLink(projectId)) { markEpicDelivery(epicId, projectId, 'delivered', 'the project sends nothing to testers'); return []; }
  const repo = (db.prepare('SELECT primary_repo FROM projects WHERE id = ?').get(projectId) as { primary_repo?: string } | undefined)?.primary_repo ?? '';
  let branch = ''; let commit = '';
  try {
    branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repo, encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    commit = folderCommit(repo, `epic-${epicId}`);
  } catch { /* said below */ }
  if (!repo || !branch || branch === 'HEAD') { markEpicDelivery(epicId, projectId, 'failed', `the project's folder ${repo || '(none set)'} is not a git checkout on a branch`); return []; }
  // Marked before the build starts: the sweep and a second finished feature must not send it twice.
  markEpicDelivery(epicId, projectId, 'delivered');
  const changes = `Everything in "${hold.name}":\n${hold.features.map((f) => `- ${f.name}`).join('\n')}`;
  const out = await deliverPreview({ projectId, goalId: '', epicId, featureName: hold.name, changes, repos: [{ repoPath: repo, branch, ...(commit ? { commit } : {}) }] }, fetchImpl);
  const errors = out.filter((o) => o.error);
  if (out.length && errors.length === out.length) markEpicDelivery(epicId, projectId, 'failed', errors.map((o) => o.error).join(' · '));
  return out;
}

/** The owner pressed "send again" on an epic whose sending failed. */
export async function resendEpic(epicId: string): Promise<Out[]> {
  clearEpicFailure(epicId);
  return deliverEpicIfReady(epicId);
}

/** Epics that became whole without a feature finishing just now (QA passed later, a branch got merged). */
export async function sweepEpicDeliveries(): Promise<void> {
  const projects = db.prepare(`SELECT DISTINCT e.project_id AS p FROM epics e
                               WHERE EXISTS (SELECT 1 FROM goals g WHERE g.epic_id = e.id)
                                 AND NOT EXISTS (SELECT 1 FROM tester_epic_deliveries d WHERE d.epic_id = e.id)
                                 AND NOT EXISTS (SELECT 1 FROM goals g WHERE g.epic_id = e.id AND g.status != 'achieved' AND COALESCE(g.done_at, '') = ''
                                                 AND NOT EXISTS (SELECT 1 FROM goal_pilots gp WHERE gp.goal_id = g.id AND gp.phase = 'completed'))`).all() as { p: string }[];
  for (const { p } of projects) {
    for (const h of epicHolds(p)) {
      if (h.status !== 'ready') continue;
      try { await deliverEpicIfReady(h.id); } catch (err) { console.warn(`[tester] epic "${h.name}":`, err instanceof Error ? err.message : err); }
    }
  }
}
