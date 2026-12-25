/**
 * RUN THE LIST — build a project's whole feature list, one feature after another, across epics.
 *
 * REQUESTED: "I switch it on, walk away, and come back to features that are done, with only the
 * questions that really needed me waiting." Start epic (lib/epic-run.ts) does this inside one epic;
 * this is the same run for the project's list, with the mark-done step automatic.
 *
 * The run lives on the project's row (list_running, list_agent, list_note, list_current), so a
 * restart picks it up where it was. A sweep (and every start) moves it on:
 *
 *   the feature under way (list_current)
 *     its pilot is still going                       → Running: X
 *     it waits on the person (questions, plan, …)    → Paused: X needs you      (Needs you has the item)
 *     its checks failed after its fix attempts       → Paused: X failed its checks: <why>
 *     its pipeline finished, QA still running        → waits
 *     its pipeline finished, checks and QA passed    → marked done, and the next one starts
 *   the next one: the first in list order (epics in order, then their features as the roadmap orders
 *   them, then the features in no epic) that is not delivered, not waiting on another, not under way.
 *   Features that wait are skipped; when every one left waits, the run waits.
 *
 * Switching it off starts nothing more; the feature under way carries on, and is still marked done.
 * One run per project: switching it on stops any running epic of that project (routes refuse Start
 * epic while the list runs).
 */
import db from '../db.js';
import { chartOf, RoadmapError, type ChartFeature } from './roadmap.js';
import { activePilotForGoal, createPilotRow, involvementOf, pilotsForGoal, stagesOf, type GoalPilot } from './goal-pilot.js';
import { dispatchPlannerRequest, shipOnDone } from './goal-pilot-runner.js';
import { cartridgeExists } from './cartridge-exists.js';
import { intakeForFeature, stopEpic, EPIC_RUN_INVOLVEMENT } from './epic-run.js';
import { gateOf } from './qa/delivery-gate-store.js';
import { entryForDoneFeature } from './project-changelog.js';
import { docsChanged } from './project-docs.js';
import { assertAgentServesProject, agentServesProject } from './project-agents.js';

for (const [col, decl] of [
  ['list_running', 'INTEGER NOT NULL DEFAULT 0'], ['list_agent', "TEXT NOT NULL DEFAULT ''"],
  ['list_note', "TEXT NOT NULL DEFAULT ''"], ['list_current', "TEXT NOT NULL DEFAULT ''"],
] as const) {
  try { db.prepare(`SELECT ${col} FROM projects LIMIT 1`).get(); } catch { db.exec(`ALTER TABLE projects ADD COLUMN ${col} ${decl}`); }
}

/** How often the live server moves list runs on. The next feature starts within one of these. */
export const LIST_RUN_SWEEP_MS = 20_000;

export interface ListRun {
  running: boolean;
  /** The cartridge that plans each feature, picked when the switch was turned on. */
  agentId: string;
  /** What the run is doing, shown with the switch. */
  note: string;
  /** The feature under way ('' when none). */
  current: string;
}

interface Row { id: string; list_running: number; list_agent: string; list_note: string; list_current: string }
const rowOf = (projectId: string) =>
  db.prepare('SELECT id, list_running, list_agent, list_note, list_current FROM projects WHERE id = ?').get(projectId) as Row | undefined;
const setNote = (projectId: string, note: string) => db.prepare('UPDATE projects SET list_note = ? WHERE id = ?').run(note.slice(0, 600), projectId);
const setCurrent = (projectId: string, goalId: string) => db.prepare('UPDATE projects SET list_current = ? WHERE id = ?').run(goalId, projectId);
const setRunning = (projectId: string, on: boolean) => db.prepare('UPDATE projects SET list_running = ? WHERE id = ?').run(on ? 1 : 0, projectId);
const nameOf = (goalId: string) => (db.prepare('SELECT name FROM goals WHERE id = ?').get(goalId) as { name?: string } | undefined)?.name ?? '';

export function listRunOf(projectId: string): ListRun {
  const r = rowOf(projectId);
  return { running: !!r?.list_running, agentId: r?.list_agent ?? '', note: r?.list_note ?? '', current: r?.list_current ?? '' };
}

/** Is the list running on this project? (Start epic is refused while it is.) */
export const listRunning = (projectId: string): boolean => !!rowOf(projectId)?.list_running;

/** The project's features in list order: its epics in order, their features as the roadmap orders them, then those in no epic. */
function inListOrder(projectId: string): (ChartFeature & { epicWaits: boolean })[] {
  const chart = chartOf(projectId);
  if (!chart) return [];
  return [
    ...chart.epics.flatMap((e) => e.features.map((f) => ({ ...f, epicWaits: e.blockedBy.length > 0 }))),
    ...chart.unassigned.map((f) => ({ ...f, epicWaits: false })),
  ];
}

type Verdict = { kind: 'going' | 'needs-you' | 'failed' | 'qa' | 'passed' | 'gone'; why?: string };

/** Where the feature under way stands. */
function verdictOf(goalId: string): Verdict {
  if (!nameOf(goalId)) return { kind: 'gone' };
  const pilot: GoalPilot | undefined = activePilotForGoal(goalId) ?? pilotsForGoal(goalId)[0];
  if (!pilot || pilot.phase === 'cancelled') return { kind: 'gone' };
  if (pilot.phase === 'completed') {
    if (pilot.attention) return { kind: 'failed', why: pilot.attention };
    const gate = gateOf(goalId);
    if (gate?.state === 'testing') return { kind: 'qa' };
    if (gate?.state === 'failed') return { kind: 'qa' };                   // the fix loop sends it back
    if (gate?.state === 'held') return { kind: 'failed', why: 'its QA could not run' };
    return { kind: 'passed' };
  }
  if (pilot.phase === 'paused') {
    const failed = stagesOf(pilot.id).filter((s) => s.status === 'failed').pop();
    if (failed) return { kind: 'failed', why: failed.resultSummary || pilot.attention };
    return { kind: 'needs-you' };
  }
  if (['clarifying', 'proposed', 'staffing'].includes(pilot.phase)) return { kind: 'needs-you' };
  return { kind: 'going' };
}

/** Its checks and QA passed: done, as the person's Mark done does it. */
function markDone(goalId: string): void {
  const g = db.prepare('SELECT status, project_id FROM goals WHERE id = ?').get(goalId) as { status: string; project_id: string } | undefined;
  if (!g || g.status === 'achieved') return;
  const t = new Date().toISOString();
  db.prepare(`UPDATE goals SET status = 'achieved', done_at = ?, qa_fix_state = '', updated_at = ? WHERE id = ?`).run(t, t, goalId);
  try { entryForDoneFeature(goalId); } catch (err) { console.warn('[list-run] changelog entry failed:', err); }
  void shipOnDone(goalId).catch((err) => console.warn('[list-run] shipping a done feature failed:', err));
  docsChanged(g.project_id);
}

/**
 * Move a project's list on. Returns the feature it started, or null.
 * Switched off, it only finishes the feature under way (marks it done when it passes) and starts nothing.
 */
export function advanceList(projectId: string): string | null {
  const r = rowOf(projectId);
  if (!r) return null;
  const on = !!r.list_running;
  if (!on && !r.list_current) return null;

  if (r.list_current) {
    const cur = r.list_current;
    const name = nameOf(cur);
    const v = verdictOf(cur);
    if (v.kind === 'passed') { markDone(cur); setCurrent(projectId, ''); }
    else if (v.kind === 'gone') { setCurrent(projectId, ''); }
    else {
      if (on) {
        setNote(projectId, v.kind === 'needs-you' ? `Paused: ${name} needs you`
          : v.kind === 'failed' ? `Paused: ${name} failed its checks: ${v.why}`
            : v.kind === 'qa' ? `Running: ${name} (its QA is running)`
              : `Running: ${name}`);
      }
      return null;
    }
  }
  if (!on) return null;

  const features = inListOrder(projectId);
  const left = features.filter((f) => f.state !== 'delivered');
  if (!left.length) { setNote(projectId, 'Finished: every feature delivered'); setRunning(projectId, false); return null; }
  const next = left.find((f) => !f.blockedBy.length && !(f.waitsOnEpics?.length) && !f.epicWaits && !activePilotForGoal(f.id));
  if (!next) {
    setNote(projectId, `Waiting: ${left.length} feature${left.length === 1 ? '' : 's'} left, none ready (waiting on another feature or epic)`);
    return null;
  }
  if (cartridgeExists(r.list_agent) && !agentServesProject(r.list_agent, projectId)) {
    setNote(projectId, "Stopped: the planner cartridge is not one of this project's — switch the list on again with one of its own");
    setRunning(projectId, false);
    return null;
  }
  if (!cartridgeExists(r.list_agent)) {
    setNote(projectId, 'Stopped: the planner cartridge no longer exists — switch the list on again');
    setRunning(projectId, false);
    return null;
  }
  const intake = intakeForFeature(next.id);
  db.prepare('UPDATE goals SET autonomy = ?, updated_at = ? WHERE id = ?').run(involvementOf(EPIC_RUN_INVOLVEMENT).goalAutonomy, new Date().toISOString(), next.id);
  const pilot = createPilotRow({ goalId: next.id, plannerAgentId: r.list_agent, intake });
  setCurrent(projectId, next.id);
  setNote(projectId, `Running: ${next.name}`);
  dispatchPlannerRequest(pilot.id, 'scope');
  return next.id;
}

/** The switch turned on, with the cartridge that plans each feature. Stops any running epic of the project. */
export function startListRun(projectId: string, agentId: string): { started: string | null; note: string } {
  if (!rowOf(projectId)) throw new RoadmapError('project not found', 404);
  if (!agentId) throw new RoadmapError('pick the cartridge that plans each feature');
  if (!cartridgeExists(agentId)) throw new RoadmapError('that cartridge no longer exists');
  assertAgentServesProject(agentId, projectId);
  const count = (db.prepare('SELECT COUNT(*) AS n FROM goals WHERE project_id = ?').get(projectId) as { n: number }).n;
  if (!count) throw new RoadmapError('this project has no features yet');
  for (const { id } of db.prepare('SELECT id FROM epics WHERE project_id = ? AND running = 1').all(projectId) as { id: string }[]) stopEpic(id);
  db.prepare("UPDATE projects SET list_running = 1, list_agent = ?, list_note = 'Starting' WHERE id = ?").run(agentId, projectId);
  const started = advanceList(projectId);
  return { started, note: listRunOf(projectId).note };
}

/** The switch turned off: nothing more starts; the feature under way carries on. */
export function stopListRun(projectId: string): void {
  if (!rowOf(projectId)) throw new RoadmapError('project not found', 404);
  db.prepare("UPDATE projects SET list_running = 0, list_note = 'Stopped' WHERE id = ?").run(projectId);
}

export function sweepListRuns(): void {
  for (const { id } of db.prepare("SELECT id FROM projects WHERE list_running = 1 OR list_current != ''").all() as { id: string }[]) {
    try { advanceList(id); } catch (err) { console.error('[list-run]', id, err); }
  }
}

let timer: NodeJS.Timeout | null = null;
export function startListRunSweep(everyMs = LIST_RUN_SWEEP_MS): void {
  if (timer || process.env.NODE_ENV === 'test') return;
  timer = setInterval(sweepListRuns, everyMs);
  timer.unref?.();
}
