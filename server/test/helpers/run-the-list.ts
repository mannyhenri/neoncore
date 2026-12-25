/**
 * Shared by the acceptance tests of "Run the list: one feature after another, stopping only for me".
 *
 * THE CONTRACT these tests pin — a new module, server/src/lib/list-run.ts:
 *
 *   startListRun(projectId, agentId): { started: string | null; note: string }
 *       the switch turned on, with the cartridge that plans each feature; starts the first feature
 *       that is ready (or none) and returns it
 *   stopListRun(projectId): void         the switch turned off
 *   sweepListRuns(): void                moves every project whose switch is on along (the sweep)
 *   listRunOf(projectId): { running: boolean; agentId: string; note: string; current: string }
 *       running  the switch is on
 *       agentId  the cartridge picked when it was turned on
 *       note     what the run is doing, shown with the switch ('Running: F1', 'Paused: F1 needs you', …)
 *       current  the goal id of the feature under way, '' when none
 *   LIST_RUN_SWEEP_MS: number            how often the live server sweeps
 *
 * The run is kept in the database: a fresh copy of the module (a restart) sees the same run.
 *
 * HOW THESE TESTS PLAY THE PIPELINE (no agent runs; the rows are written the way the runner writes them):
 *   a feature's pipeline finishes with its checks and QA passing  → its pilot is 'completed', no attention,
 *       and its QA gate (lib/qa/delivery-gate-store.ts) is absent or 'sent'
 *   its QA is still running                                        → gate 'testing'
 *   it needs the person                                            → its pilot is 'clarifying' with a question
 *   it failed its checks after its fix attempts                   → its pilot is 'paused' and a stage 'failed'
 *       after FAST_LANE_MAX_ATTEMPTS, its result_summary saying why
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/run-the-list-ac-<n>-*.test.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import db from '../../src/db.ts';
import { installStubIO } from './stub-io.ts';
import { createFeature } from '../../src/routes/goals.ts';
import { createEpic, planFeature } from '../../src/lib/roadmap.ts';
import { activePilotForGoal, pilotsForGoal } from '../../src/lib/goal-pilot.ts';
import { openGate } from '../../src/lib/qa/delivery-gate-store.ts';

export const io = installStubIO();
let n = 0;

/** A project with a live planner cartridge. */
export function setup(): { pid: string; agent: string } {
  const i = ++n;
  const t = new Date().toISOString();
  const pid = `runlist-${i}-${randomUUID().slice(0, 6)}`;
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, created_at, updated_at, vision)
              VALUES (?, NULL, ?, '', '/tmp/runlist-repo', '#fff', ?, ?, 'Ship the list')`).run(pid, `Run list ${i}`, t, t);
  const agent = `runlist-agent-${i}-${randomUUID().slice(0, 6)}`;
  db.prepare(`INSERT INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, session_id, agent_type)
              VALUES (?, ?, 'm', '/tmp/runlist-repo', 'runlist-repo', 'idle', ?, ?, 'claude')`).run(agent, agent, t, `s-${agent}`);
  io.connect(agent);
  return { pid, agent };
}

export const epic = (pid: string, name: string): string => createEpic(pid, { name, outcome: `${name} is done` }).id;

/** A feature at the end of the project's list, in that epic. */
export function feature(pid: string, epicId: string, name: string, dependsOn: string[] = []): string {
  const id = createFeature({ projectId: pid, name, description: `${name}.` });
  planFeature(id, { epicId, dependsOn });
  return id;
}

/** Move a feature in the project's list (goals.position). */
export const moveTo = (goalId: string, position: number): void => {
  db.prepare('UPDATE goals SET position = ? WHERE id = ?').run(position, goalId);
};

export const pilotsOf = (goalId: string) => pilotsForGoal(goalId);
/** The goals (of these) that have any pilot at all. */
export const started = (ids: string[]): string[] => ids.filter((id) => pilotsForGoal(id).length > 0);
export const goalRow = (goalId: string) =>
  db.prepare('SELECT status, done_at FROM goals WHERE id = ?').get(goalId) as { status: string; done_at: string };

function livePilot(goalId: string) {
  const p = activePilotForGoal(goalId);
  assert.ok(p, `no pilot is steering ${goalId}`);
  return p!;
}

/** Its pipeline finished: every stage done, checks and QA passed (no QA gate, or one given to the testers). */
export function finish(goalId: string, at = new Date().toISOString()): string {
  const p = livePilot(goalId);
  db.prepare(`UPDATE goal_pilots SET phase = 'completed', completed_at = ?, attention = '', updated_at = ? WHERE id = ?`).run(at, at, p.id);
  return p.id;
}

/** Its QA gate (the check of one feature before testers): 'testing' while it runs, 'sent' once it passed. */
export function gate(goalId: string, pilotId: string, state: 'testing' | 'sent' | 'failed' | 'held'): void {
  openGate(goalId, pilotId, `qa-run-${randomUUID().slice(0, 6)}`, state);
}

/** Its planner asks the person one question. */
export function ask(goalId: string, id: string, text: string): string {
  const p = livePilot(goalId);
  const t = new Date().toISOString();
  const rounds = [{ round: 1, requestId: randomUUID(), message: 'One question', answers: {}, askedAt: t, answeredAt: null,
    questions: [{ id, text, why: 'It changes what gets built.', kind: 'text', options: [], suggested: '', required: true }] }];
  db.prepare(`UPDATE goal_pilots SET phase = 'clarifying', rounds = ?, attention = '', updated_at = ? WHERE id = ?`).run(JSON.stringify(rounds), t, p.id);
  return p.id;
}

/** Its build stage failed its checks after its fix attempts, and the pipeline stopped. */
export function failChecks(goalId: string, reason: string, attempts = 3): string {
  const p = livePilot(goalId);
  const t = new Date().toISOString();
  db.prepare(`INSERT INTO goal_pilot_stages (id, pilot_id, position, kind, title, status, result_summary, attempts, started_at, completed_at)
              VALUES (?, ?, 0, 'workflow', 'Build', 'failed', ?, ?, ?, ?)`).run(randomUUID(), p.id, reason, attempts, t, t);
  db.prepare(`UPDATE goal_pilots SET phase = 'paused', attention = ?, updated_at = ? WHERE id = ?`)
    .run('Stage 1 (Build) failed. Open its run to see why, then retry or skip it.', t, p.id);
  return p.id;
}

/** Sweep a few times, as the live server would over a minute or so. */
export async function sweeps(times: number, mod?: { sweepListRuns: () => void }): Promise<void> {
  const m = mod ?? await import('../../src/lib/list-run.ts');
  for (let i = 0; i < times; i++) m.sweepListRuns();
}
