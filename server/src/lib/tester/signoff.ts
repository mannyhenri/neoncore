/**
 * THE TESTER'S SIGN-OFF — "I am done with this one, it works for me."
 *
 * Answers were recorded and nothing added them up: a tester could not say they were finished with
 * a feature, the owner had no "the testers are done", and the tester's page kept every round and
 * every report it ever had. A sign-off is one row per tester per ROUND (a feature's delivery): a
 * newer delivery is a new round and needs a new one; the earlier row stays on record.
 *
 * It is only taken when there is nothing left for that tester on the feature: the round is
 * answered, and none of their own reports about it is still open. Signed-off rounds and finished
 * reports fold away on the tester's page (lib/tester/page.ts); nothing is deleted.
 */
import db from '../../db.js';
import { TesterError, nowIso, feedbackOfTester, listTesters, type Feedback } from './store.js';
import { roundDeliveryForGoal, whereToTest } from './deliveries.js';
import { getBrief, briefBeingWritten, roundsForTester, type TesterRound } from './briefs.js';
import { FINAL_STATUSES, itemStatus, getGroup, type TesterStatus } from './groups.js';

/** A report with this status needs nothing more from anyone. */
export const isFinished = (status: TesterStatus): boolean => FINAL_STATUSES.has(status);

const aboutFeature = (f: Feedback, goalId: string): boolean =>
  f.feature === goalId || (!!f.groupId && getGroup(f.groupId)?.sourceFeature === goalId);

/** This tester's own reports about the feature that are not settled yet. */
export function openItemsOf(testerId: string, goalId: string): Feedback[] {
  return feedbackOfTester(testerId).filter((f) => aboutFeature(f, goalId) && !isFinished(itemStatus(f)));
}

const signedRow = (goalId: string, key: string, testerId: string): boolean =>
  !!db.prepare('SELECT 1 FROM tester_signoffs WHERE goal_id = ? AND delivery_key = ? AND tester_id = ?').get(goalId, key, testerId);

export interface SignableRound extends TesterRound { signedOff: boolean; openItems: number }

/** The tester's rounds, each with whether they signed it off and how many of their reports hold it open. Signed-off rounds last. */
export function roundsWithSignoff(projectId: string, testerId: string): SignableRound[] {
  return roundsForTester(projectId, testerId)
    .map((r) => ({ ...r, signedOff: signedRow(r.goalId, r.deliveryKey, testerId), openItems: openItemsOf(testerId, r.goalId).length }))
    .sort((a, b) => Number(a.signedOff) - Number(b.signedOff));
}

/** The round being tested now, or a refusal the tester can read. */
function currentRound(projectId: string, goalId: string, body: unknown) {
  const b = getBrief(goalId);
  const d = roundDeliveryForGoal(projectId, goalId);
  if (!b || b.projectId !== projectId || !d || !whereToTest(projectId, d)) throw new TesterError('there is nothing to test for this feature right now', 404);
  const key = (body && typeof body === 'object' ? (body as { deliveryKey?: unknown }).deliveryKey : undefined);
  if (key !== d.key) throw new TesterError('there is a newer version to test — reload the page for this round', 409);
  return { b, d };
}

export function signOff(projectId: string, testerId: string, goalId: string, body: unknown): { ok: true; signedOff: true } {
  const { b, d } = currentRound(projectId, goalId, body);
  if (briefBeingWritten(b)) throw new TesterError('the steps for this are still being written — try again in a few minutes', 409);
  const answered = !!db.prepare('SELECT 1 FROM tester_answers WHERE goal_id = ? AND delivery_key = ? AND tester_id = ?').get(goalId, d.key, testerId);
  if (!answered && b.questions.length) throw new TesterError('answer the questions first, then sign off', 409);
  const open = openItemsOf(testerId, goalId).length;
  if (open) throw new TesterError(`${open} report${open === 1 ? '' : 's'} of yours about this feature ${open === 1 ? 'is' : 'are'} still open — sign off once ${open === 1 ? 'it is' : 'they are'} settled`, 409);
  db.prepare(`INSERT INTO tester_signoffs (project_id, goal_id, delivery_key, version, tester_id, created_at) VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT (goal_id, delivery_key, tester_id) DO NOTHING`).run(projectId, goalId, d.key, d.version, testerId, nowIso());
  return { ok: true, signedOff: true };
}

/** "Reopen": the tester found something after all. */
export function undoSignOff(projectId: string, testerId: string, goalId: string, body: unknown): { ok: true; signedOff: false } {
  const { d } = currentRound(projectId, goalId, body);
  const gone = db.prepare('DELETE FROM tester_signoffs WHERE goal_id = ? AND delivery_key = ? AND tester_id = ?').run(goalId, d.key, testerId);
  // The sign-off is gone, that it was reopened is not (lib/first-time.ts).
  if (gone.changes > 0) db.prepare('INSERT INTO tester_reopens (project_id, goal_id, delivery_key, tester_id, created_at) VALUES (?,?,?,?,?)').run(projectId, goalId, d.key, testerId, nowIso());
  return { ok: true, signedOff: false };
}

export interface RoundSignoff {
  deliveryKey: string; version: string;
  /** Who signed this round off, and who answered it and has not. */
  signed: string[]; waiting: string[];
  /** Testers with a working link. Someone who never answered does not hold the feature back. */
  testers: number;
  /** Reports about the feature that are not settled, a group counted once. */
  openIssues: number;
  /** At least one sign-off, nobody who answered still to sign, nothing open. */
  done: boolean;
}

/** What the owner reads for the round being tested now; null when nothing is delivered. */
export function signoffOf(projectId: string, goalId: string): RoundSignoff | null {
  const d = roundDeliveryForGoal(projectId, goalId);
  if (!d) return null;
  const testers = listTesters(projectId).filter((t) => !t.revokedAt);
  const ids = (table: string) => new Set((db.prepare(`SELECT tester_id FROM ${table} WHERE goal_id = ? AND delivery_key = ?`).all(goalId, d.key) as { tester_id: string }[]).map((r) => r.tester_id));
  const signedIds = ids('tester_signoffs');
  const answeredIds = ids('tester_answers');
  const signed = testers.filter((t) => signedIds.has(t.id)).map((t) => t.name);
  const waiting = testers.filter((t) => answeredIds.has(t.id) && !signedIds.has(t.id)).map((t) => t.name);
  const open = new Set<string>();
  for (const t of listTesters(projectId)) for (const f of openItemsOf(t.id, goalId)) open.add(f.groupId || f.id);
  return { deliveryKey: d.key, version: d.version, signed, waiting, testers: testers.length, openIssues: open.size, done: signed.length > 0 && waiting.length === 0 && open.size === 0 };
}
