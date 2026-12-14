/**
 * WHERE A STEP'S TIME WENT — each workflow step's wall time split into AGENT-ACTIVE (the cartridge
 * was executing) and WAITING (queued, blocked on a person, or its turn had ended), and that summed
 * per stage, per feature, per epic and per project.
 *
 * Derived from what is already recorded, with no change to the executor: a step's `started_at` /
 * `completed_at` and the hook events of the cartridge it ran on (`activity`), read through the same
 * classifier that sets a cartridge's status (lib/activity-status.ts).
 *
 *   · before the first event of the window: waiting (dispatched, not started).
 *   · a working event (a tool call, a prompt, a message): active from there.
 *   · `Stop`, a question, a "needs your permission / waiting for your input" notification: waiting.
 *   · silence while active counts as active for at most ACTIVE_GAP_CAP_MS — unless a tool is
 *     running (a PreToolUse with no PostToolUse yet: a long build is work, not waiting).
 *
 * `activity` is kept 7 days (lib/cleanup-scheduler.ts), so a finished step's split is stored the
 * first time it is computed (`workflow_step_times`) and read from there afterwards. A step that
 * finished and was never read inside those 7 days has `source: 'expired'` and no split — never a
 * guess. `recordStepTime(stepId)` stores it at once; calling it where a step completes makes that
 * case impossible.
 */
import db from '../db.js';
import { statusFromActivity } from './activity-status.js';
import './roadmap.js'; // creates epics and goals.epic_id, read below

db.exec(`
  CREATE TABLE IF NOT EXISTS workflow_step_times (
    step_id TEXT PRIMARY KEY,
    workflow_id TEXT NOT NULL,
    agent_id TEXT NOT NULL DEFAULT '',
    started_at TEXT NOT NULL,
    completed_at TEXT NOT NULL,
    wall_ms INTEGER NOT NULL,
    active_ms INTEGER NOT NULL,
    waiting_ms INTEGER NOT NULL,
    events INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL,                     -- activity | no-agent
    recorded_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_workflow_step_times_workflow ON workflow_step_times(workflow_id);
`);

export const ACTIVE_GAP_CAP_MS = 10 * 60_000;
const ACTIVITY_RETENTION_MS = 7 * 24 * 3600_000;

export interface TimedEvent { type: string; payload?: string; at: number }

/** Split [start, end] into active and waiting from the cartridge's events inside it. Pure. */
export function splitActivity(events: TimedEvent[], start: number, end: number): { activeMs: number; waitingMs: number } {
  let active = 0;
  let state: 'active' | 'waiting' = 'waiting';
  let toolRunning = false;
  let cursor = start;
  const spend = (until: number) => {
    const gap = Math.max(0, until - cursor);
    if (state === 'active') active += toolRunning ? gap : Math.min(gap, ACTIVE_GAP_CAP_MS);
    cursor = Math.max(cursor, until);
  };
  for (const e of [...events].sort((a, b) => a.at - b.at)) {
    if (e.at < start || e.at > end) continue;
    spend(e.at);
    if (e.type === 'Stop') { state = 'waiting'; toolRunning = false; continue; }
    // routes/agents.ts marks the cartridge working when it speaks; the classifier does not know the event.
    const implied = e.type === 'assistant_message' ? 'working' : statusFromActivity(e.type, e.payload);
    if (implied === 'waiting') { state = 'waiting'; toolRunning = false; }
    if (implied === 'working') { state = 'active'; toolRunning = e.type === 'PreToolUse'; }
  }
  spend(end);
  const wall = Math.max(0, end - start);
  return { activeMs: Math.min(active, wall), waitingMs: wall - Math.min(active, wall) };
}

export interface StepTime {
  stepId: string; workflowId: string; name: string; executorType: string; status: string;
  agentId: string; startedAt: string | null; completedAt: string | null;
  /** Still running: measured up to now, not stored. */
  running: boolean;
  wallMs: number;
  /** null when the split can no longer be derived (`source: 'expired'`). */
  agentActiveMs: number | null;
  waitingMs: number | null;
  events: number;
  /** activity: from the cartridge's events · no-agent: no cartridge ran it (all of it is waiting) · expired: finished, events gone, never stored · not-started. */
  source: 'activity' | 'no-agent' | 'expired' | 'not-started';
}

interface StepRow {
  id: string; workflow_id: string; name: string; executor_type: string; executor_id: string; dispatch_agent_id: string;
  status: string; started_at: string | null; completed_at: string | null;
}
const STEP_SQL = 'SELECT id, workflow_id, name, executor_type, executor_id, dispatch_agent_id, status, started_at, completed_at FROM workflow_steps';

function agentOf(s: StepRow): string {
  for (const id of [s.dispatch_agent_id, s.executor_id]) {
    if (id && db.prepare('SELECT 1 FROM agents WHERE id = ?').get(id)) return id;
  }
  // The cartridge may be gone (offline ones are deleted); its events went with it only if older than the retention.
  return s.dispatch_agent_id || '';
}

function measure(s: StepRow, now: number): StepTime {
  const base = {
    stepId: s.id, workflowId: s.workflow_id, name: s.name, executorType: s.executor_type, status: s.status,
    startedAt: s.started_at, completedAt: s.completed_at,
  };
  if (!s.started_at) return { ...base, agentId: '', running: false, wallMs: 0, agentActiveMs: 0, waitingMs: 0, events: 0, source: 'not-started' };
  const start = Date.parse(s.started_at);
  const running = !s.completed_at;
  const end = running ? now : Date.parse(s.completed_at!);
  const wallMs = Math.max(0, end - start);

  if (!running) {
    const kept = db.prepare('SELECT agent_id, active_ms, waiting_ms, events, source FROM workflow_step_times WHERE step_id = ? AND started_at = ? AND completed_at = ?')
      .get(s.id, s.started_at, s.completed_at) as { agent_id: string; active_ms: number; waiting_ms: number; events: number; source: 'activity' | 'no-agent' } | undefined;
    if (kept) return { ...base, agentId: kept.agent_id, running, wallMs, agentActiveMs: kept.active_ms, waitingMs: kept.waiting_ms, events: kept.events, source: kept.source };
  }

  const agentId = agentOf(s);
  const rows = agentId ? db.prepare('SELECT event_type, tool_input, timestamp FROM activity WHERE agent_id = ? AND timestamp >= ? AND timestamp <= ? ORDER BY timestamp')
    .all(agentId, s.started_at, new Date(end).toISOString()) as { event_type: string; tool_input: string; timestamp: string }[] : [];
  // Finished long enough ago that its events have been swept: nothing to derive from, and nothing stored.
  if (!running && !rows.length && agentId && end < now - ACTIVITY_RETENTION_MS) {
    return { ...base, agentId, running, wallMs, agentActiveMs: null, waitingMs: null, events: 0, source: 'expired' };
  }
  const split = splitActivity(rows.map((r) => ({ type: r.event_type, payload: r.tool_input, at: Date.parse(r.timestamp) })), start, end);
  const source = agentId ? 'activity' as const : 'no-agent' as const;
  if (!running) {
    db.prepare(`INSERT INTO workflow_step_times (step_id, workflow_id, agent_id, started_at, completed_at, wall_ms, active_ms, waiting_ms, events, source, recorded_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(step_id) DO UPDATE SET workflow_id = excluded.workflow_id, agent_id = excluded.agent_id, started_at = excluded.started_at,
                  completed_at = excluded.completed_at, wall_ms = excluded.wall_ms, active_ms = excluded.active_ms, waiting_ms = excluded.waiting_ms,
                  events = excluded.events, source = excluded.source, recorded_at = excluded.recorded_at`)
      .run(s.id, s.workflow_id, agentId, s.started_at, s.completed_at, wallMs, split.activeMs, split.waitingMs, rows.length, source, new Date(now).toISOString());
  }
  return { ...base, agentId, running, wallMs, agentActiveMs: split.activeMs, waitingMs: split.waitingMs, events: rows.length, source };
}

/** One step's time; a finished step's split is stored the first time it is computed. */
export function stepTime(stepId: string, now = Date.now()): StepTime | null {
  const s = db.prepare(`${STEP_SQL} WHERE id = ?`).get(stepId) as StepRow | undefined;
  return s ? measure(s, now) : null;
}

/** Store a finished step's split now. The one call a step-completion path needs. */
export const recordStepTime = (stepId: string): void => { stepTime(stepId); };

export interface TimeTotals {
  wallMs: number; agentActiveMs: number; waitingMs: number;
  steps: number;
  /** Steps whose split could not be derived — their wall time is in `wallMs` only. */
  unknownSteps: number;
}

const totalsOf = (steps: StepTime[]): TimeTotals => ({
  wallMs: steps.reduce((n, s) => n + s.wallMs, 0),
  agentActiveMs: steps.reduce((n, s) => n + (s.agentActiveMs ?? 0), 0),
  waitingMs: steps.reduce((n, s) => n + (s.waitingMs ?? 0), 0),
  steps: steps.filter((s) => s.source !== 'not-started').length,
  unknownSteps: steps.filter((s) => s.source === 'expired').length,
});
const addTotals = (list: TimeTotals[]): TimeTotals => list.reduce((a, b) => ({
  wallMs: a.wallMs + b.wallMs, agentActiveMs: a.agentActiveMs + b.agentActiveMs, waitingMs: a.waitingMs + b.waitingMs,
  steps: a.steps + b.steps, unknownSteps: a.unknownSteps + b.unknownSteps,
}), { wallMs: 0, agentActiveMs: 0, waitingMs: 0, steps: 0, unknownSteps: 0 });

export interface WorkflowTime { workflowId: string; steps: StepTime[]; totals: TimeTotals }

export function workflowTime(workflowId: string, now = Date.now()): WorkflowTime {
  const steps = (db.prepare(`${STEP_SQL} WHERE workflow_id = ? ORDER BY started_at IS NULL, started_at, rowid`).all(workflowId) as StepRow[]).map((s) => measure(s, now));
  return { workflowId, steps, totals: totalsOf(steps) };
}

export interface StageTime {
  stageId: string; position: number; kind: string; key: string; title: string; status: string; runId: string;
  startedAt: string | null; completedAt: string | null;
  /** The stage's own clock (start to finish, including NeonCore's check of its work); 0 when not started. */
  stageWallMs: number;
  /** Summed over the steps of its run. */
  totals: TimeTotals;
  steps: StepTime[];
}
export interface PilotTime { pilotId: string; goalId: string; stages: StageTime[]; totals: TimeTotals }

interface StageRow { id: string; position: number; kind: string; stage_key: string; title: string; status: string; run_id: string; started_at: string | null; completed_at: string | null }

/** Agent time per stage of one feature's pipeline. A stage's time is that of its current run (a relaunch replaces the run). */
export function pilotTime(pilotId: string, now = Date.now()): PilotTime | null {
  const pilot = db.prepare('SELECT id, goal_id FROM goal_pilots WHERE id = ?').get(pilotId) as { id: string; goal_id: string } | undefined;
  if (!pilot) return null;
  const stages = (db.prepare('SELECT id, position, kind, stage_key, title, status, run_id, started_at, completed_at FROM goal_pilot_stages WHERE pilot_id = ? ORDER BY position')
    .all(pilotId) as StageRow[]).map((s): StageTime => {
    const run = s.run_id ? workflowTime(s.run_id, now) : { steps: [], totals: totalsOf([]) };
    const stageWallMs = s.started_at ? Math.max(0, (s.completed_at ? Date.parse(s.completed_at) : now) - Date.parse(s.started_at)) : 0;
    return {
      stageId: s.id, position: s.position, kind: s.kind, key: s.stage_key, title: s.title, status: s.status, runId: s.run_id,
      startedAt: s.started_at, completedAt: s.completed_at, stageWallMs, totals: run.totals, steps: run.steps,
    };
  });
  return { pilotId, goalId: pilot.goal_id, stages, totals: addTotals(stages.map((s) => s.totals)) };
}

export interface FeatureTime { goalId: string; name: string; pilotId: string; phase: string; totals: TimeTotals }
export interface StageKindTime { key: string; title: string; stages: number; totals: TimeTotals }
export interface ScopeTime {
  features: FeatureTime[];
  /** The same time grouped by stage across the features: where agents spend it. */
  byStage: StageKindTime[];
  /** Runs of the scope that belong to no feature's pipeline (project scope only). */
  otherRuns: TimeTotals;
  totals: TimeTotals;
}

function scopeTime(goals: { id: string; name: string }[], otherWorkflowIds: string[], now: number): ScopeTime {
  const features: FeatureTime[] = [];
  const groups = new Map<string, StageKindTime>();
  for (const g of goals) {
    const pilots = db.prepare('SELECT id, phase FROM goal_pilots WHERE goal_id = ? ORDER BY created_at').all(g.id) as { id: string; phase: string }[];
    for (const p of pilots) {
      const t = pilotTime(p.id, now)!;
      features.push({ goalId: g.id, name: g.name, pilotId: p.id, phase: p.phase, totals: t.totals });
      for (const s of t.stages) {
        const key = s.key || s.title || s.kind;
        const cur = groups.get(key) ?? { key, title: s.title || s.kind, stages: 0, totals: addTotals([]) };
        groups.set(key, { ...cur, stages: cur.stages + 1, totals: addTotals([cur.totals, s.totals]) });
      }
    }
  }
  const otherRuns = addTotals(otherWorkflowIds.map((id) => workflowTime(id, now).totals));
  return { features, byStage: [...groups.values()], otherRuns, totals: addTotals([...features.map((f) => f.totals), otherRuns]) };
}

export function epicTime(epicId: string, now = Date.now()): ScopeTime {
  const goals = db.prepare('SELECT id, name FROM goals WHERE epic_id = ? ORDER BY position, created_at').all(epicId) as { id: string; name: string }[];
  return scopeTime(goals, [], now);
}

export function projectTime(projectId: string, now = Date.now()): ScopeTime {
  const goals = db.prepare('SELECT id, name FROM goals WHERE project_id = ? ORDER BY position, created_at').all(projectId) as { id: string; name: string }[];
  const other = db.prepare(`SELECT id FROM workflows WHERE project_id = ?
      AND id NOT IN (SELECT run_id FROM goal_pilot_stages WHERE run_id != '')`).all(projectId) as { id: string }[];
  return scopeTime(goals, other.map((w) => w.id), now);
}
