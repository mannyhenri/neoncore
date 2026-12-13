/**
 * A triaged FEATURE REQUEST lands on the project's backlog (NeonCore 2.0 plan, §4).
 *
 * Triage used to close a feature request as "not a bug" and leave it there. Now, when the issue's
 * repo belongs to a NeonCore project, it is added to that project's feature list as a planned
 * feature (a backlog item, like the ones Refresh from code proposes), carrying the request's text and
 * where it came from. Same name already on the project → not added twice. No project for the repo →
 * nothing is added and the outcome says so.
 */
import path from 'path';
import db from '../../db.js';
import { getProjectCartridges } from '../resolve-agent.js';
import { createFeature } from '../../routes/goals.js';

export interface BacklogOutcome { projectId: string; projectName: string; goalId: string; added: boolean }

const norm = (p: string) => (p ? path.resolve(p).replace(/[\\/]+$/, '') : '');

/** The project whose repos include `repoPath` ('' when none does). Archived projects are left out. */
export function projectForRepo(repoPath: string): { id: string; name: string } | null {
  const want = norm(repoPath);
  if (!want) return null;
  const projects = db.prepare("SELECT id, name, primary_repo FROM projects WHERE archived_at = '' ORDER BY created_at").all() as { id: string; name: string; primary_repo: string }[];
  for (const p of projects) {
    const repos = [p.primary_repo, ...getProjectCartridges(p.id)].filter(Boolean).map(norm);
    if (repos.includes(want)) return { id: p.id, name: p.name };
  }
  return null;
}

export function addTriagedFeature(issue: { issueKey: string; summary: string; description: string; repoPath: string }, link = ''): BacklogOutcome | null {
  const project = projectForRepo(issue.repoPath);
  if (!project) return null;
  const name = (issue.summary || '').trim().slice(0, 200) || `Request ${issue.issueKey}`;
  const have = db.prepare('SELECT id FROM goals WHERE project_id = ? AND lower(name) = lower(?)').get(project.id, name) as { id: string } | undefined;
  if (have) return { projectId: project.id, projectName: project.name, goalId: have.id, added: false };
  const from = `(Feature request ${issue.issueKey} from triage${link ? `: ${link}` : ''}.)`;
  const description = [(issue.description || '').trim().slice(0, 4000), from].filter(Boolean).join('\n\n');
  const goalId = createFeature({ projectId: project.id, name, description });
  return { projectId: project.id, projectName: project.name, goalId, added: true };
}
