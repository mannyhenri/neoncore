/**
 * ONLY A PROJECT'S OWN AGENTS RUN ITS WORK (lib/project-agents.ts).
 *
 * REPORTED: Lightspeed on Neoncore's Reporting epic was started on gridlight-manager's Claude and
 * accepted. "the lightspeed should always be run by the repo related to the project. no exceptions."
 * SET-BASED: every way a project's features are started by a picked cartridge — Lightspeed, Start
 * epic, Run the list, Break into features — refuses an agent from another repo, and a project with
 * no repo at all; the project's own agent, and a NeonCore worktree of its repo, are accepted.
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import { createFeature } from '../src/routes/goals.ts';
import { createEpic, planFeature } from '../src/lib/roadmap.ts';
import { startEpic, breakDownEpic } from '../src/lib/epic-run.ts';
import { startLightspeed } from '../src/lib/epic-lightspeed.ts';
import { startListRun } from '../src/lib/list-run.ts';
import { agentServesProject } from '../src/lib/project-agents.ts';
import { stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';

installStubIO();
const T = new Date().toISOString();
let n = 0;
function project(repo: string): { pid: string; epicId: string } {
  const pid = `pa-${++n}`;
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, created_at, updated_at)
              VALUES (?, NULL, ?, '', ?, '#fff', ?, ?)`).run(pid, `Neoncore ${n}`, repo, T, T);
  const epicId = createEpic(pid, { name: 'Reporting', outcome: 'One page for every metric' }).id;
  const g = createFeature({ projectId: pid, name: 'Tokens becomes Reporting', description: 'One page.' });
  planFeature(g, { epicId });
  return { pid, epicId };
}
function agent(repo: string): string {
  const id = `pa-agent-${++n}`;
  db.prepare(`INSERT INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, session_id, agent_type)
              VALUES (?, ?, 'm', ?, ?, 'idle', ?, ?, 'claude')`).run(id, id, repo, repo.split('/').pop(), T, `s-${id}`);
  return id;
}
const noSend = () => ({ ok: true as const, queued: false });

const STARTS: { name: string; start: (p: { pid: string; epicId: string }, agentId: string) => unknown }[] = [
  { name: 'Lightspeed', start: (p, a) => startLightspeed(p.epicId, a, noSend) },
  { name: 'Start epic', start: (p, a) => startEpic(p.epicId, a) },
  { name: 'Run the list', start: (p, a) => startListRun(p.pid, a) },
  { name: 'Break into features', start: (p, a) => breakDownEpic(p.epicId, a, noSend) },
];

for (const s of STARTS) {
  test(`${s.name}: gridlight-manager's agent is refused for Neoncore, and the refusal names where it works`, () => {
    const p = project('/tmp/pa/neoncore');
    const foreign = agent('/tmp/pa/gridlight-manager');
    assert.throws(() => s.start(p, foreign), /gridlight-manager works in \/tmp\/pa\/gridlight-manager, which is not one of Neoncore \d+'s repos/);
  });
  test(`${s.name}: a project with no repo is refused, whichever agent is picked`, () => {
    const p = project('');
    assert.throws(() => s.start(p, agent('/tmp/pa/anything')), /has no repo yet/);
  });
  test(`${s.name}: the project's own agent is accepted`, () => {
    const p = project('/tmp/pa/neoncore-own');
    assert.doesNotThrow(() => s.start(p, agent('/tmp/pa/neoncore-own')));
  });
}

test("a NeonCore worktree of the project's repo serves it; another repo's does not", () => {
  const p = project('/tmp/pa/neoncore-wt');
  const wt = '/tmp/pa/neoncore-wt-feature-reporting';
  db.prepare('INSERT OR REPLACE INTO neoncore_worktrees (path, repo_path, branch, created_at) VALUES (?, ?, ?, ?)').run(wt, '/tmp/pa/neoncore-wt', 'feature/reporting', T);
  assert.equal(agentServesProject(agent(wt), p.pid), true);
  assert.equal(agentServesProject(agent('/tmp/pa/gridlight-manager'), p.pid), false);
  stopGoalPilotRunner();
});
