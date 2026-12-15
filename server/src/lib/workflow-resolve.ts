/**
 * Resolving a step — the operations behind both the dashboard's buttons and a remote one.
 *
 * N3 of docs/plans/build-order.md says actions "resolve through the endpoints that already
 * exist". Taken literally that would mean the server making HTTP calls to itself; taken as
 * intended it means ONE implementation, not a second copy that drifts. So the bodies moved out
 * of routes/workflows.ts and both callers land here.
 *
 * That matters more for remote than for the dashboard. A divergence between "Advance" on the
 * grid and "Advance" on your phone is a bug nobody finds until the two disagree about a run
 * that is already blocked.
 */
import db from '../db.js';
import { getIO } from '../ws.js';
import { normalizeStep } from './workflow-executor-v2.js';
import { parseExecutorConfig } from './workflow-normalize.js';
import { REPORT_STEP_NAME } from './workflow-report.js';

export interface ResolveResult {
  ok: boolean;
  error?: string;
  step?: ReturnType<typeof normalizeStep>;
}

interface StepRow { id: string; workflow_id: string; name: string; status: string; executor_config: string; result: string }

function stepById(stepId: string): StepRow | undefined {
  return db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(stepId) as StepRow | undefined;
}

/**
 * Broadcast the change, but never let the broadcast undo it.
 *
 * The database write has already happened by the time this runs. `getIO()` THROWS when the
 * socket server is not up, so an unguarded emit turns a successful advance into a half-done
 * one: the step is released, and the audit row and the notification that were supposed to
 * follow never happen — the single worst outcome, because the run moves and nobody is told.
 * Caught live by an autonomy test, where the socket is stubbed and momentarily was not.
 */
function emit(stepId: string): ReturnType<typeof normalizeStep> {
  const updated = db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(stepId) as Record<string, unknown>;
  const step = normalizeStep(updated);
  try {
    getIO().emit('workflow_step_updated', step);
  } catch (err) {
    console.warn(`[workflow-resolve] step ${stepId} updated but not broadcast: ${err instanceof Error ? err.message : String(err)}`);
  }
  return step;
}

export interface DecisionOption {
  id: string; label: string; description?: string; nextStepId?: string;
  /**
   * What choosing it skips, so a choice that needs no work runs no agent: 'next' — the steps that wait
   * on this decision (what comes after them still runs); 'rest' — every step left in the run.
   */
  skip?: 'next' | 'rest';
}

/** Skip what a choice says to, and return the ids skipped — kept with the choice so reopening it can undo. */
function skipFor(row: { id: string; workflow_id: string; name: string }, chosen: DecisionOption): string[] {
  if (chosen.skip !== 'next' && chosen.skip !== 'rest') return [];
  // The run's own completion report still runs: it says how the run ended.
  const pending = db.prepare("SELECT id, depends_on FROM workflow_steps WHERE workflow_id = ? AND status = 'pending' AND name != ?").all(row.workflow_id, REPORT_STEP_NAME) as { id: string; depends_on: string }[];
  const ids = chosen.skip === 'rest' ? pending.map((p) => p.id)
    : pending.filter((p) => { try { return (JSON.parse(p.depends_on || '[]') as string[]).includes(row.id); } catch { return false; } }).map((p) => p.id);
  const at = new Date().toISOString();
  const mark = db.prepare("UPDATE workflow_steps SET status = 'skipped', error = ?, completed_at = ? WHERE id = ? AND status = 'pending'");
  for (const id of ids) { mark.run(`Skipped: "${chosen.label}" was chosen at "${row.name}"`, at, id); emit(id); }
  return ids;
}

/** The choices a decision gate is offering. Empty for any other kind of step. */
export function decisionOptions(stepId: string): DecisionOption[] {
  const row = stepById(stepId);
  if (!row) return [];
  // Through the shared parser: its own try/catch was a third place that decided what an
  // unreadable config means, and three answers to that question is how they diverge.
  const cfg = parseExecutorConfig(row.executor_config, stepId);
  return (cfg.options as DecisionOption[]) || [];
}

/** Answer a decision gate. */
export function decideStep(stepId: string, optionId: string): ResolveResult {
  const row = stepById(stepId);
  if (!row) return { ok: false, error: 'Step not found' };

  const chosen = decisionOptions(stepId).find((o) => o.id === optionId);
  if (!chosen) return { ok: false, error: 'Unknown optionId' };

  const skipped = skipFor(row, chosen);
  const resultText = JSON.stringify({
    choice: chosen.label, optionId: chosen.id, description: chosen.description || '', ...(skipped.length ? { skipped } : {}),
  });
  db.prepare('UPDATE workflow_steps SET status = ?, result = ?, completed_at = ? WHERE id = ?')
    .run('completed', resultText, new Date().toISOString(), stepId);

  return { ok: true, step: emit(stepId) };
}

/** Release a completed step that was held for a human. */
export function advanceStep(stepId: string): ResolveResult {
  const row = stepById(stepId);
  if (!row) return { ok: false, error: 'Step not found' };

  db.prepare('UPDATE workflow_steps SET auto_advance = 1 WHERE id = ?').run(stepId);
  return { ok: true, step: emit(stepId) };
}

/** The run a step belongs to — action ids carry only the step, so this recovers the rest. */
export function workflowIdOfStep(stepId: string): string | null {
  return stepById(stepId)?.workflow_id ?? null;
}

/**
 * Undo an auto-advance: hold the step again.
 *
 * Reversal is per-step and deliberately narrow. It puts the gate BACK; it does not attempt to
 * unwind anything a dependent step started in the seconds since. That is why the override
 * window is minutes rather than hours — past it, this is no longer an undo, it is a repair.
 */
export function unadvanceStep(stepId: string): ResolveResult {
  if (!stepById(stepId)) return { ok: false, error: 'Step not found' };
  db.prepare('UPDATE workflow_steps SET auto_advance = 0 WHERE id = ?').run(stepId);
  return { ok: true, step: emit(stepId) };
}

/** Undo an auto-decision: reopen the gate so a person chooses. */
export function undecideStep(stepId: string): ResolveResult {
  const was = stepById(stepId);
  if (!was) return { ok: false, error: 'Step not found' };
  // Put back what the choice skipped.
  let skipped: string[] = [];
  try { skipped = (JSON.parse(String(was.result || '{}')) as { skipped?: string[] }).skipped ?? []; } catch { /* no choice recorded */ }
  const back = db.prepare("UPDATE workflow_steps SET status = 'pending', error = '', completed_at = NULL WHERE id = ? AND status = 'skipped'");
  for (const id of skipped) { back.run(id); emit(id); }
  db.prepare(
    "UPDATE workflow_steps SET status = 'running', result = '', completed_at = NULL WHERE id = ?",
  ).run(stepId);
  return { ok: true, step: emit(stepId) };
}

/** A step's raw executor_config, for reading a decision gate's recommendation. */
export function executorConfigOf(stepId: string): string {
  return stepById(stepId)?.executor_config ?? '';
}
