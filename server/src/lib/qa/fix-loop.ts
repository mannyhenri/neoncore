/**
 * THE FIX LOOP (NeonCore 2.0, "Make QA trustworthy"): a failed check reopens the feature and sends
 * it back to be fixed — nobody has to notice, reopen it and add the work by hand.
 *
 *   epic QA failed (lib/qa/epic-acceptance.ts) ─┐
 *   browser QA of the epic failed (feature-link) ┴─► per feature with a failing check of its OWN:
 *        not done any more (goals.status active, done_at cleared, its changelog entry retracted)
 *        + one "qa-fix-N" stage in its delivered pipeline, in front of the review, focused on exactly
 *          those checks and what they printed (acceptance-runner addGapStage) ─► the pipeline runs,
 *          the review judges again; marked done again ─► a new finish ─► epic QA runs again.
 *
 * Not sent anywhere — they stay on the epic for the person: the epic's QA command failing (it is no
 * one feature's), and a locked test changed since it was approved (only a person restores or
 * accepts one). A feature already sent back MAX_QA_FIXES times is not sent again: it stays done, and
 * the person decides — a loop that cannot close must not spend forever.
 */
import db from '../../db.js';
import { pilotsForGoal } from '../goal-pilot.js';
import { addGapStage } from '../acceptance-runner.js';
import { announcePilot } from '../goal-pilot-runner.js';
import { retractEntryForReopenedFeature } from '../project-changelog.js';
import type { EpicCheck } from './epic-qa-store.js';
import { QA_STILL_FAILS } from './fix-loop-words.js';

export const MAX_QA_FIXES = 2;

export interface FailedCheck { criterionId: string; text: string; error: string }
type Outcome = 'sent' | 'reopened' | 'limit' | 'skipped';

function reopen(goalId: string): void {
  db.prepare("UPDATE goals SET status = 'active', done_at = '', updated_at = ? WHERE id = ?").run(new Date().toISOString(), goalId);
  try { retractEntryForReopenedFeature(goalId); } catch { /* no changelog entry */ }
}

/** Send one feature back. `source` names the check ("Epic QA", "Browser QA"). */
export function sendFeatureBack(goalId: string, source: string, failed: FailedCheck[]): Outcome {
  const goal = db.prepare('SELECT status FROM goals WHERE id = ?').get(goalId) as { status: string } | undefined;
  if (!goal || failed.length === 0) return 'skipped';
  const pilot = [...pilotsForGoal(goalId)].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  // Built but not marked done yet — QA ran when its pipeline finished, before testers get it
  // (lib/qa/delivery-gate.ts): fixed the same way, with nothing to reopen. Still being built: not QA's yet.
  const done = goal.status === 'achieved';
  if (!done && (!pilot || pilot.phase !== 'completed')) return 'skipped';
  if (!pilot || pilot.phase !== 'completed') { reopen(goalId); return 'reopened'; }
  const sentBefore = (db.prepare("SELECT COUNT(*) AS c FROM goal_pilot_stages WHERE pilot_id = ? AND stage_key LIKE 'qa-fix-%'").get(pilot.id) as { c: number }).c;
  if (sentBefore >= MAX_QA_FIXES) {
    const note = `${QA_STILL_FAILS} ${sentBefore} fixes (${source}): ${failed.map((f) => f.criterionId || f.text).join(', ')}. NeonCore does not send it back again — reopen it, or change the criterion.`;
    db.prepare('UPDATE goal_pilots SET attention = ?, updated_at = ? WHERE id = ?').run(note.slice(0, 500), new Date().toISOString(), pilot.id);
    announcePilot(pilot.id, 'qa-fix-limit', `${source} still fails after ${sentBefore} fixes — your call`,
      `${failed.map((f) => f.criterionId || f.text).join(', ')} still fail${failed.length === 1 ? 's' : ''}. It was sent back ${sentBefore} times; NeonCore does not send it again. Look at the epic's QA, then reopen it or change the criterion.`, 'action');
    return 'limit';
  }
  const ids = failed.map((f) => f.criterionId).filter(Boolean);
  const focus = `${source} failed for this feature after it was marked done, so it was reopened. Make each of these checks pass — and nothing else:\n\n${
    failed.map((f) => `### ${f.criterionId || 'Check'}\n${f.text}\nWhat ${source} saw:\n${f.error.slice(-1200) || '(no output)'}`).join('\n\n')
  }\n\nDo not change the locked acceptance tests. Run them, and the project's test suite, before you finish.`;
  try {
    addGapStage(pilot.id, {
      keyPrefix: 'qa-fix', title: `Fix what ${source} found${ids.length ? `: ${ids.join(', ')}` : ''}`,
      why: `${source} failed after the feature was done — sent back to be fixed (${sentBefore + 1} of ${MAX_QA_FIXES}).`, focus,
    });
  } catch (err) {
    console.warn(`[qa] sending ${goalId.slice(0, 8)} back failed:`, err instanceof Error ? err.message : err);
    if (!done) return 'skipped';
    reopen(goalId);
    return 'reopened';
  }
  if (!done) {
    announcePilot(pilot.id, 'qa-sent-back', `sent back to be fixed — ${source} failed`,
      `${ids.length ? ids.join(', ') : 'A check'} failed, so testers have not got it. A fix stage is running. When it finishes QA checks it again; testers get it once QA passes.`, 'info');
    return 'sent';
  }
  reopen(goalId);
  // When this fix completes, it is marked done again by itself and merged once QA passes (lib/qa/after-fix.ts).
  db.prepare(`UPDATE goals SET qa_fix_state = 'fixing' WHERE id = ?`).run(goalId);
  announcePilot(pilot.id, 'qa-sent-back', `sent back to be fixed — ${source} failed`,
    `${ids.length ? ids.join(', ') : 'A check'} failed. The feature is reopened and a fix stage is running. When it finishes, the feature is marked done again and QA re-checks it; its PR is merged once QA passes.`, 'info');
  return 'sent';
}

function said(results: { name: string; outcome: Outcome }[]): string {
  const of = (o: Outcome) => results.filter((r) => r.outcome === o).map((r) => `"${r.name}"`);
  return [
    of('sent').length ? `Sent back to be fixed: ${of('sent').join(', ')}.` : '',
    of('reopened').length ? `Reopened, with no pipeline to send it back to: ${of('reopened').join(', ')}.` : '',
    of('limit').length ? `Not sent again — already sent back ${MAX_QA_FIXES} times, your call: ${of('limit').join(', ')}.` : '',
  ].filter(Boolean).join(' ');
}
const nameOf = (goalId: string) => (db.prepare('SELECT name FROM goals WHERE id = ?').get(goalId) as { name?: string } | undefined)?.name ?? goalId;

/** A failed epic QA run: every feature with a failing check of its own. Answers what was done, in a sentence ('' for nothing). */
export function sendBackFromEpicRun(checks: EpicCheck[]): string {
  const byGoal = new Map<string, FailedCheck[]>();
  for (const c of checks) {
    if (c.passed || !c.goalId || c.kind === 'tamper' || c.kind === 'qa-command') continue;
    if (checks.some((x) => x.goalId === c.goalId && x.kind === 'tamper')) continue;   // a changed locked test: the person's
    byGoal.set(c.goalId, [...(byGoal.get(c.goalId) ?? []), { criterionId: c.criterionId, text: c.text, error: [c.command ? `$ ${c.command}` : '', c.output].filter(Boolean).join('\n') }]);
  }
  return said([...byGoal].map(([goalId, failed]) => ({ name: nameOf(goalId), outcome: sendFeatureBack(goalId, 'Epic QA', failed) })));
}

/** A failed browser QA run of an epic: each feature with a criterion whose step failed. */
export function sendBackFromBrowserRun(features: { goalId: string; failed: FailedCheck[] }[]): string {
  return said(features.filter((f) => f.failed.length).map((f) => ({ name: nameOf(f.goalId), outcome: sendFeatureBack(f.goalId, 'Browser QA', f.failed) })));
}
