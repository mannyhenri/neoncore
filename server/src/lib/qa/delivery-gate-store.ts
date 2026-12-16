/**
 * Where a finished feature stands between QA and the testers (lib/qa/delivery-gate.ts). One row
 * per feature, for its newest finish.
 *
 *   testing  its QA is running — testers have nothing yet
 *   sent     QA passed — the testers were given it
 *   failed   QA failed — not given; the fix loop has it, or, past its limit, the owner
 *   held     QA could not run — not given; a run that passes gives it
 */
import db from '../../db.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS qa_delivery_gates (
    goal_id TEXT PRIMARY KEY,
    pilot_id TEXT NOT NULL,
    run_id TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`);

export type GateState = 'testing' | 'sent' | 'failed' | 'held';
export interface Gate { goalId: string; pilotId: string; runId: string; state: GateState; createdAt: string }

export function gateOf(goalId: string): Gate | null {
  const r = db.prepare('SELECT * FROM qa_delivery_gates WHERE goal_id = ?').get(goalId) as Record<string, string> | undefined;
  return r ? { goalId, pilotId: r.pilot_id, runId: r.run_id, state: r.state as GateState, createdAt: r.created_at } : null;
}
/** A new finish of the feature: its gate starts over. */
export function openGate(goalId: string, pilotId: string, runId: string, state: GateState): void {
  const at = new Date().toISOString();
  db.prepare(`INSERT INTO qa_delivery_gates (goal_id, pilot_id, run_id, state, created_at, updated_at) VALUES (?,?,?,?,?,?)
              ON CONFLICT(goal_id) DO UPDATE SET pilot_id = excluded.pilot_id, run_id = excluded.run_id, state = excluded.state, created_at = excluded.created_at, updated_at = excluded.updated_at`)
    .run(goalId, pilotId, runId, state, at, at);
}
export function setGateState(goalId: string, state: GateState): void {
  db.prepare('UPDATE qa_delivery_gates SET state = ?, updated_at = ? WHERE goal_id = ?').run(state, new Date().toISOString(), goalId);
}
export function closeGate(goalId: string): void { db.prepare('DELETE FROM qa_delivery_gates WHERE goal_id = ?').run(goalId); }
export const openGates = (): Gate[] => (db.prepare(`SELECT goal_id FROM qa_delivery_gates WHERE state != 'sent'`).all() as { goal_id: string }[]).map((r) => gateOf(r.goal_id)!);

/** What the QA page says about the testers, per state ('' = nothing is held: no gate). */
export const TESTERS_NOTE: Record<GateState, string> = {
  testing: 'Testers get it once QA passes.',
  sent: 'QA passed — sent to testers.',
  failed: 'QA failed — not sent to testers.',
  held: 'QA could not run — not sent to testers. Run it again: it goes out when it passes.',
};
