/**
 * ONLY A PROJECT'S OWN AGENTS PLAN AND BUILD ITS FEATURES.
 *
 * REPORTED: Lightspeed on Neoncore's Reporting epic was started on gridlight-manager's Claude — the
 * picker offered every live cartridge, and the server took whichever it was given. A cartridge plans
 * from the repo it sits in, so another project's agent would have scoped Neoncore's features while
 * reading the wrong code. "gridlight manager shouldn't be running neoncore's tasks."
 *
 * An agent serves a project when its repo — or, for a worktree NeonCore made, the repo it stands for
 * (lib/worktree.ts mainRepoOf) — is the project's primary repo or one of its cartridges. No
 * exceptions ("the lightspeed should always be run by the repo related to the project"): a project
 * with no repo has no agent of its own, so nothing is started on it until it is given one.
 */
import db from '../db.js';
import { normalizeRepoPath, getProjectCartridges } from './resolve-agent.js';
import { mainRepoOf } from './worktree.js';
import { RoadmapError } from './roadmap.js';

/** The repos a project works in: its primary repo and its cartridges, normalised. */
export function projectRepoSet(projectId: string): Set<string> {
  const p = db.prepare('SELECT primary_repo FROM projects WHERE id = ?').get(projectId) as { primary_repo?: string } | undefined;
  return new Set([p?.primary_repo ?? '', ...getProjectCartridges(projectId)].map(normalizeRepoPath).filter(Boolean));
}

/** Does this agent work in one of the project's repos? Never, for a project with no repo. */
export function agentServesProject(agentId: string, projectId: string): boolean {
  const repos = projectRepoSet(projectId);
  if (!repos.size) return false;
  const a = db.prepare('SELECT repo_path FROM agents WHERE id = ?').get(agentId) as { repo_path?: string } | undefined;
  const repo = a?.repo_path || '';
  if (!repo) return false;
  return repos.has(normalizeRepoPath(repo)) || repos.has(normalizeRepoPath(mainRepoOf(repo)));
}

/** Refuse an agent from outside the project, naming where it works. */
export function assertAgentServesProject(agentId: string, projectId: string): void {
  if (agentServesProject(agentId, projectId)) return;
  if (!projectRepoSet(projectId).size) {
    const p = db.prepare('SELECT name FROM projects WHERE id = ?').get(projectId) as { name?: string } | undefined;
    throw new RoadmapError(`${p?.name || 'This project'} has no repo yet — set its repo in Setup, then start it with one of that repo's cartridges`);
  }
  const a = db.prepare('SELECT repo_name, repo_path FROM agents WHERE id = ?').get(agentId) as { repo_name?: string; repo_path?: string } | undefined;
  const p = db.prepare('SELECT name FROM projects WHERE id = ?').get(projectId) as { name?: string } | undefined;
  throw new RoadmapError(`${a?.repo_name || 'that cartridge'} works in ${a?.repo_path || 'another repo'}, which is not one of ${p?.name || 'this project'}'s repos — pick one of the project's own cartridges`);
}
