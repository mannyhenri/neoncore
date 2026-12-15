/**
 * "FIXED — PLEASE CHECK": a tester's answer about the fix that reached them.
 *
 *   Works now     → their item is Fixed (final; the screenshot clock starts) — only theirs.
 *   Still broken  → what they saw goes in the thread, and the feature goes back to be fixed through
 *                   the same fix loop as a failed QA check (lib/qa/fix-loop.ts): reopened, a fix stage
 *                   added in front of the review, running at once — no approval. Past the fix limit
 *                   it is the owner's call, and the tester reads "Still broken — with the team".
 */
import db from '../../db.js';
import { TesterError, nowIso, getFeedback, addMessage } from './store.js';
import { getGroup, itemStatus, markClosed, CHECK_DAYS, type TesterStatus } from './groups.js';
import { deliveryForGoal } from './deliveries.js';
import { sendFeatureBack } from '../qa/fix-loop.js';

export { CHECK_DAYS };

export function checkFix(feedbackId: string, testerId: string, verdict: unknown, note: unknown = ''): { status: TesterStatus; outcome: 'confirmed' | 'sent' | 'reopened' | 'limit' | 'skipped' } {
  const f = getFeedback(feedbackId);
  if (!f || f.testerId !== testerId) throw new TesterError('item not found', 404);
  if (verdict !== 'works' && verdict !== 'broken') throw new TesterError('say whether it works now or is still broken');
  const said = String(note ?? '').trim().slice(0, 2000);
  if (verdict === 'broken' && !said) throw new TesterError('say what you still see, so it can be fixed');
  if (itemStatus(f) !== 'to_check') throw new TesterError('there is nothing to check on this one right now', 409);
  const g = getGroup(f.groupId)!;
  const d = deliveryForGoal(g.projectId, g.goalId)!;
  const mark = (state: 'confirmed' | 'still_broken') =>
    db.prepare('UPDATE tester_feedback SET check_state = ?, checked_delivery = ?, checked_at = ?, updated_at = ? WHERE id = ?').run(state, d.key, nowIso(), nowIso(), f.id);

  if (verdict === 'works') {
    mark('confirmed');
    if (said) addMessage(f.id, 'tester', `Works now in ${d.version}: ${said}`);
    markClosed(g.projectId);
    return { status: itemStatus(getFeedback(f.id)!), outcome: 'confirmed' };
  }
  mark('still_broken');
  addMessage(f.id, 'tester', `Still broken in ${d.version}: ${said}`);
  const tester = (db.prepare('SELECT name FROM testers WHERE id = ?').get(testerId) as { name?: string } | undefined)?.name ?? 'A tester';
  const outcome = sendFeatureBack(g.goalId, 'a tester\'s check', [{
    criterionId: '',
    text: `${tester} tried the fix in ${d.version} and it is still broken. The original report: "${f.note.slice(0, 500)}"`,
    error: `What ${tester} sees now: ${said}`,
  }]);
  return { status: itemStatus(getFeedback(f.id)!), outcome };
}
