/**
 * QA BEFORE TESTERS. REQUESTED (2026-12-16): "I want automated QA to run after each feature, and
 * then once proven working the testers have the published update to test it with."
 *
 *   a feature's pipeline finishes (its branch pushed)                 goal-pilot-runner featureDelivered
 *     its project has a QA target and it has criteria a browser can check
 *       ─► its QA test runs now, off its branch (lib/qa/checkout.ts)  testers have nothing yet
 *            passed          ─► the testers get it (preview, builds)  — releaseDelivery
 *            failed          ─► not given. Sent back to be fixed (lib/qa/fix-loop.ts); when the fix
 *                               finishes the pipeline finishes again, and this starts over
 *            could not run   ─► not given; the owner is told. Any later run of it that passes gives it
 *     no QA target, or nothing a browser can check
 *       ─► the testers get it at once, as before: there is nothing to prove it with
 *
 * The epic's QA still runs when the epic is finished (lib/qa/feature-link.ts): every feature
 * together, at the end. This is the check of ONE feature, before people are asked to try it.
 *
 * A hook on the runner (setDeliveryGate), so the runner knows nothing of QA and QA nothing of testers.
 */
import db from '../../db.js';
import { getPilot } from '../goal-pilot.js';
import { announcePilot, releaseDelivery, setDeliveryGate } from '../goal-pilot-runner.js';
import { browserCriteriaOf, featureQaOf, runFeatureQa, targetForProject } from './feature-link.js';
import { getRun, onRunFinished } from './store.js';
import { QaError } from './types.js';
import { NOT_WITH_TESTERS, QA_STILL_FAILS } from './fix-loop-words.js';
import { closeGate, gateOf, openGate, openGates, setGateState } from './delivery-gate-store.js';
import { skipsFeatureQa } from '../epic-lightspeed.js';

export { gateOf } from './delivery-gate-store.js';

const lastRunOf = (goalId: string): string =>
  (db.prepare('SELECT last_run_id FROM qa_feature_links WHERE goal_id = ?').get(goalId) as { last_run_id?: string } | undefined)?.last_run_id ?? '';

function hold(goalId: string, pilotId: string, why: string): void {
  setGateState(goalId, 'held');
  const note = `${NOT_WITH_TESTERS}: ${why || 'the run did not finish'}. Run its QA again (QA → Features under test) — it goes to testers when it passes.`.slice(0, 500);
  db.prepare('UPDATE goal_pilots SET attention = ?, updated_at = ? WHERE id = ?').run(note, new Date().toISOString(), pilotId);
  announcePilot(pilotId, 'qa-gate-held', 'QA could not run — testers have not got it', note, 'action');
}

/** The runner's gate: true = held here (released when QA passes). */
export function holdForQa(pilotId: string): boolean {
  const pilot = getPilot(pilotId);
  if (!pilot) return false;
  const goalId = pilot.goalId;
  const goal = db.prepare('SELECT project_id FROM goals WHERE id = ?').get(goalId) as { project_id?: string } | undefined;
  try {
    if (!goal?.project_id || !targetForProject(goal.project_id) || browserCriteriaOf(goalId).length === 0) { closeGate(goalId); return false; }
  } catch (err) {
    console.warn(`[qa] gate ${goalId.slice(0, 8)}:`, err instanceof Error ? err.message : err);
    return false;
  }
  try {
    const run = runFeatureQa(goalId);
    openGate(goalId, pilotId, run.id, 'testing');
    console.log(`[qa] "${pilotId.slice(0, 8)}" finished: QA run ${run.id.slice(0, 8)} first, testers once it passes`);
  } catch (err) {
    // Already running for this feature: that run decides.
    if (err instanceof QaError && err.status === 409) { openGate(goalId, pilotId, lastRunOf(goalId), 'testing'); return true; }
    openGate(goalId, pilotId, '', 'held');
    hold(goalId, pilotId, err instanceof Error ? err.message : String(err));
  }
  return true;
}

/** Look at the feature's newest QA run and act on it. Nothing while it runs, or once it went out. */
export function settleGate(goalId: string): void {
  const gate = gateOf(goalId);
  if (!gate || gate.state === 'sent') return;
  // NOTHING A BROWSER CAN CHECK is not a failure and not "could not run": the feature goes out.
  // Whether the cartridge found it so (every sentence "not a browser check") or a person marked
  // the criteria since — in which case no run of this finish is needed to say so.
  if (featureQaOf(goalId)?.state === 'no-criteria') {
    setGateState(goalId, 'sent');
    const pilot = getPilot(gate.pilotId);
    if (pilot && (pilot.attention.startsWith(NOT_WITH_TESTERS) || pilot.attention.startsWith(QA_STILL_FAILS))) db.prepare(`UPDATE goal_pilots SET attention = '' WHERE id = ?`).run(pilot.id);
    announcePilot(gate.pilotId, 'qa-gate-nothing', 'Nothing a browser can check — sent to testers', 'None of this feature\'s criteria is something a page shows, so browser QA has nothing to say. Its own tests prove them; the feature goes to its testers now.', 'info');
    releaseDelivery(gate.pilotId);
    return;
  }
  const run = getRun(lastRunOf(goalId));
  // Only a run of THIS finish counts: the one the gate started (or found running), or a later one.
  if (!run || (run.id !== gate.runId && run.createdAt < gate.createdAt)) return;
  if (run.status === 'running' || run.status === 'waiting') return;
  const state = featureQaOf(goalId)?.state;   // the run has ended: anything but passed or failed is "could not run"
  if (state === 'passed') {
    setGateState(goalId, 'sent');
    const pilot = getPilot(gate.pilotId);
    if (pilot && (pilot.attention.startsWith(NOT_WITH_TESTERS) || pilot.attention.startsWith(QA_STILL_FAILS))) db.prepare(`UPDATE goal_pilots SET attention = '' WHERE id = ?`).run(pilot.id);
    announcePilot(gate.pilotId, 'qa-gate-passed', 'QA passed — sent to testers', 'Every criterion passed in the browser, so the feature goes to its testers now.', 'info');
    releaseDelivery(gate.pilotId);
  } else if (state === 'failed') {
    // Not given. The fix loop sends it back (feature-link's own listener), or tells the owner past its limit.
    if (gate.state !== 'failed') setGateState(goalId, 'failed');
  } else if (gate.state !== 'held' || run.id !== gate.runId) {
    db.prepare('UPDATE qa_delivery_gates SET run_id = ? WHERE goal_id = ?').run(run.id, goalId);
    hold(goalId, gate.pilotId, run.error || (run.status === 'cancelled' ? 'the run was cancelled' : ''));
  }
}

onRunFinished((run) => {
  const links = db.prepare('SELECT goal_id FROM qa_feature_links WHERE last_run_id = ?').all(run.id) as { goal_id: string }[];
  for (const { goal_id } of links) {
    try { settleGate(goal_id); } catch (err) { console.warn(`[qa] gate ${goal_id.slice(0, 8)}:`, err instanceof Error ? err.message : err); }
  }
});

/** A run that ended while nobody listened (a restart): looked at again. */
export function sweepDeliveryGates(): void {
  for (const g of openGates()) {
    try { settleGate(g.goalId); } catch (err) { console.warn(`[qa] gate ${g.goalId.slice(0, 8)}:`, err instanceof Error ? err.message : err); }
  }
}

// A feature of a Lightspeed epic is not QA'd by itself: its epic's QA run is (lib/epic-lightspeed.ts).
setDeliveryGate((pilotId) => !skipsFeatureQa(pilotId) && holdForQa(pilotId));

let timer: NodeJS.Timeout | null = null;
export function startDeliveryGate(intervalMs = 30_000): void {
  if (timer || process.env.NODE_ENV === 'test') return;
  timer = setInterval(sweepDeliveryGates, intervalMs);
  timer.unref?.();
}
