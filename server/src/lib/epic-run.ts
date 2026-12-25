/**
 * START EPIC — run an epic's features one after another, in the roadmap's order (NeonCore 2.0 plan, §4).
 *
 * The roadmap already knows which feature of an epic is next up: planned or late, nothing it waits on
 * unfinished, its epic not waiting on another, not under way (lib/roadmap.ts chartOf → nextUp). An epic
 * that is running starts that feature's Goal Pilot with the planner cartridge picked when it was started
 * and an intake built from what the feature already says (name, description, criteria, its documented
 * work type and size). One feature at a time: the next starts when no feature of the epic has a pilot in
 * progress. A sweep (and every start) moves it on; when nothing is left, the run ends.
 *
 * The pilot itself is the normal one — its questions, plan and gates still reach the person according
 * to the feature's involvement (Balanced: gates with a recommendation decide themselves).
 */
import db from '../db.js';
import { chartOf, RoadmapError } from './roadmap.js';
import { goalOutcomeLine } from './objective-link.js';
import { promiseChain } from './promise.js';
import { featureScope } from './plan-scope.js';
import { featureSize } from './acceptance-contract.js';
import { activePilotForGoal, createPilotRow, involvementOf, WORK_TYPES } from './goal-pilot.js';
import { dispatchPlannerRequest } from './goal-pilot-runner.js';
import { cartridgeExists } from './cartridge-exists.js';
import { dispatchRequest, type RequestSender } from './dispatch-request.js';
import { createImportRow, buildImportPrompt, setImportPrompt, failImport } from './project-import.js';
import { isLightspeed, advanceLightspeed, clearLightspeed } from './epic-lightspeed.js';
import { assertAgentServesProject, agentServesProject } from './project-agents.js';

for (const [col, decl] of [['run_agent', "TEXT NOT NULL DEFAULT ''"], ['running', 'INTEGER NOT NULL DEFAULT 0'], ['run_note', "TEXT NOT NULL DEFAULT ''"]] as const) {
  try { db.prepare(`SELECT ${col} FROM epics LIMIT 1`).get(); } catch { db.exec(`ALTER TABLE epics ADD COLUMN ${col} ${decl}`); }
}

export const EPIC_RUN_INVOLVEMENT = 'balanced';

/** The intake a feature's pilot starts from — everything the feature already says, nothing invented. */
export function intakeForFeature(goalId: string): Record<string, string> {
  const g = db.prepare('SELECT name, description, acceptance_criteria, success_metric, target_date FROM goals WHERE id = ?').get(goalId) as
    { name: string; description: string; acceptance_criteria: string; success_metric: string; target_date: string } | undefined;
  if (!g) throw new RoadmapError('feature not found', 404);
  const scope = featureScope(goalId);
  const workType = WORK_TYPES.some((w) => w.value === scope.workType) ? scope.workType : 'feature';
  const intake: Record<string, string> = {
    goal: g.name,
    context: (g.description || '').trim() || g.name,
    workType,
    done: (g.acceptance_criteria || '').trim() || (g.success_metric || '').trim() || `"${g.name}" works as described.`,
    involvement: EPIC_RUN_INVOLVEMENT,
  };
  const size = featureSize(scope.size);
  if (size) intake.size = size;
  if (g.target_date) intake.deadline = g.target_date;
  if (scope.outOfScope) intake.constraints = scope.outOfScope;
  return intake;
}

function epicRow(epicId: string) {
  return db.prepare('SELECT id, project_id, name, running, run_agent, run_note FROM epics WHERE id = ?').get(epicId) as
    { id: string; project_id: string; name: string; running: number; run_agent: string; run_note: string } | undefined;
}
const note = (epicId: string, text: string, running?: boolean) =>
  db.prepare(`UPDATE epics SET run_note = ?${running === undefined ? '' : ', running = ' + (running ? 1 : 0)} WHERE id = ?`).run(text, epicId);

/**
 * Move a running epic on: start its next-up feature when none of its features is in progress.
 * Returns the feature started, or null (waiting, finished, or not running).
 */
export function advanceEpic(epicId: string): string | null {
  const e = epicRow(epicId);
  if (!e || !e.running) return null;
  // A Lightspeed run moves on by its own step (lib/epic-lightspeed.ts).
  if (isLightspeed(epicId)) return advanceLightspeed(epicId);
  const features = db.prepare('SELECT id, name FROM goals WHERE epic_id = ?').all(epicId) as { id: string; name: string }[];
  const busy = features.find((f) => activePilotForGoal(f.id));
  if (busy) { note(epicId, `Running: ${busy.name}`); return null; }
  const chart = chartOf(e.project_id);
  const epic = chart?.epics.find((x) => x.id === epicId);
  const next = epic?.nextUp;
  if (!next) {
    const left = epic?.features.filter((f) => f.state !== 'delivered') ?? [];
    if (!left.length) { note(epicId, 'Finished: every feature delivered', false); return null; }
    note(epicId, `Waiting: ${left.length} feature${left.length === 1 ? '' : 's'} left, none ready (waiting on another feature or epic)`);
    return null;
  }
  if (!cartridgeExists(e.run_agent)) { note(epicId, 'Stopped: the planner cartridge no longer exists — start the epic again', false); return null; }
  if (!agentServesProject(e.run_agent, e.project_id)) { note(epicId, "Stopped: the planner cartridge is not one of this project's — start the epic again with one of its own", false); return null; }
  const intake = intakeForFeature(next);
  db.prepare('UPDATE goals SET autonomy = ?, updated_at = ? WHERE id = ?').run(involvementOf(EPIC_RUN_INVOLVEMENT).goalAutonomy, new Date().toISOString(), next);
  const pilot = createPilotRow({ goalId: next, plannerAgentId: e.run_agent, intake });
  dispatchPlannerRequest(pilot.id, 'scope');
  const name = features.find((f) => f.id === next)?.name ?? 'the next feature';
  note(epicId, `Running: ${name}`);
  return next;
}

export function startEpic(epicId: string, agentId: string): { started: string | null; note: string } {
  const e = epicRow(epicId);
  if (!e) throw new RoadmapError('epic not found', 404);
  if (!agentId) throw new RoadmapError('pick the cartridge that plans each feature');
  if (!cartridgeExists(agentId)) throw new RoadmapError('that cartridge no longer exists');
  assertAgentServesProject(agentId, e.project_id);
  const count = (db.prepare('SELECT COUNT(*) AS n FROM goals WHERE epic_id = ?').get(epicId) as { n: number }).n;
  if (!count) throw new RoadmapError('this epic has no features yet — break it into features first');
  clearLightspeed(epicId);
  db.prepare("UPDATE epics SET running = 1, run_agent = ?, run_note = 'Starting' WHERE id = ?").run(agentId, epicId);
  const started = advanceEpic(epicId);
  return { started, note: epicRow(epicId)!.run_note };
}

/** Stop starting new features. A feature already running carries on. */
export function stopEpic(epicId: string): void {
  if (!epicRow(epicId)) throw new RoadmapError('epic not found', 404);
  note(epicId, 'Stopped', false);
}

export function sweepEpicRuns(): void {
  for (const { id } of db.prepare('SELECT id FROM epics WHERE running = 1').all() as { id: string }[]) {
    try { advanceEpic(id); } catch (err) { console.error('[epic-run]', id, err); }
  }
}

let timer: NodeJS.Timeout | null = null;
export function startEpicRunSweep(everyMs = 20_000): void {
  if (timer || process.env.NODE_ENV === 'test') return;
  timer = setInterval(sweepEpicRuns, everyMs);
  timer.unref?.();
}

// ── Break this epic into features ─────────────────────────────────────────────

/**
 * "Break this epic into features": the plan-from-a-document request, scoped to one epic. The document
 * is the epic itself (outcome, gate, the project's vision, the features it already has); the request
 * tells the cartridge to file every feature under that epic. The proposal is reviewed and applied
 * like any plan (the Roadmap's plan review).
 */
export function epicBriefDocument(epicId: string): { projectId: string; name: string; text: string } {
  const e = db.prepare('SELECT project_id, name, outcome, done_when FROM epics WHERE id = ?').get(epicId) as
    { project_id: string; name: string; outcome: string; done_when: string } | undefined;
  if (!e) throw new RoadmapError('epic not found', 404);
  const p = db.prepare('SELECT name, description, vision FROM projects WHERE id = ?').get(e.project_id) as { name: string; description: string; vision: string };
  const has = db.prepare('SELECT name, description FROM goals WHERE epic_id = ? ORDER BY position').all(epicId) as { name: string; description: string }[];
  const text = [
    `# Epic: ${e.name}`,
    '',
    `Project: ${p.name}${p.description ? ` — ${p.description}` : ''}`,
    ...(goalOutcomeLine(e.project_id, { epicId }) ? [goalOutcomeLine(e.project_id, { epicId })] : []),
    ...(p.vision ? [`Project vision: ${p.vision}`] : []),
    ...(promiseChain({ epicId }).goal ? [`The goal's promise: ${promiseChain({ epicId }).goal}`] : []),
    ...(promiseChain({ epicId }).project ? [`The product's promise: ${promiseChain({ epicId }).project}`] : []),
    '',
    `This epic's promise (who gets what when it is done; every feature below is written against it): ${e.outcome || '(not written yet)'}`,
    `Done when: ${e.done_when || '(not written yet)'}`,
    '',
    has.length ? 'Features this epic already has:' : 'This epic has no features yet.',
    ...has.map((f) => `- ${f.name}${f.description ? ` — ${f.description.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`),
  ].join('\n');
  return { projectId: e.project_id, name: e.name, text };
}

export function breakDownEpic(epicId: string, agentId: string, send: RequestSender = dispatchRequest): { importId: string; queued: boolean } {
  if (!agentId) throw new RoadmapError('pick the cartridge that breaks the epic down');
  if (!cartridgeExists(agentId)) throw new RoadmapError('that cartridge no longer exists');
  const doc = epicBriefDocument(epicId);
  assertAgentServesProject(agentId, doc.projectId);
  const imp = createImportRow(doc.projectId, agentId, ['plan'], { name: `Epic — ${doc.name}.md`, text: doc.text }, { focusEpic: doc.name });
  const prompt = buildImportPrompt(imp);
  const out = send(agentId, prompt, (error) => failImport(imp.id, error));
  if (!out.ok) { failImport(imp.id, out.error); throw new RoadmapError(out.error, out.status); }
  setImportPrompt(imp.id, prompt, !out.queued);
  return { importId: imp.id, queued: out.queued };
}
