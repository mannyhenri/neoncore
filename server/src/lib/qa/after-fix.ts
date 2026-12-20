/**
 * AFTER AN AUTOMATIC FIX — the owner's rule: "auto-done, merge after QA".
 *
 *   the fix loop reopens a feature (lib/qa/fix-loop.ts)               qa_fix_state = 'fixing'
 *   its fix stage runs; the pipeline completes
 *     → marked done again BY ITSELF, at the moment the fix finished   qa_fix_state = 'awaiting_qa'
 *       (so QA re-runs for this finish, and the preview/build that finish started counts as
 *        "please check" for testers — lib/tester/deliveries.ts)
 *   QA for that finish passes      → its PR is merged (shipOnDone), state cleared
 *   QA fails                       → not merged; the fix loop sends it back (it sets 'fixing' again)
 *   QA could not run (error)       → held; the owner is told
 *   nothing checks it in 30 min    → merged, as marking it done by hand would have, and said so
 *
 * A person marking it done or reopening it clears the state (routes/goals.ts): only features the fix
 * loop itself reopened are ever marked done here.
 */
import db from '../../db.js';
import { pilotsForGoal, type GoalPilot } from '../goal-pilot.js';
import { announcePilot, shipOnDone } from '../goal-pilot-runner.js';
import { entryForDoneFeature } from '../project-changelog.js';
import { docsChanged } from '../project-docs.js';
import { epicProgressOf } from './feature-link.js';
import { currentEpicRun } from './epic-qa-store.js';
import { getRun } from './store.js';
import { QA_COULD_NOT_RUN } from './fix-loop-words.js';

export type FixState = '' | 'fixing' | 'awaiting_qa';
/** Nothing checked it this long after it was done again: merge it, as a person's "done" would. */
export const NO_QA_SHIP_MS = 30 * 60_000;

let ship: (goalId: string) => Promise<void> = shipOnDone;
export function setShipperForTests(fn: ((goalId: string) => Promise<void>) | null): void { ship = fn ?? shipOnDone; }

export function fixStateOf(goalId: string): FixState {
  const s = (db.prepare('SELECT qa_fix_state FROM goals WHERE id = ?').get(goalId) as { qa_fix_state?: string } | undefined)?.qa_fix_state ?? '';
  return s === 'fixing' || s === 'awaiting_qa' ? s : '';
}
const setState = (goalId: string, s: FixState) => db.prepare('UPDATE goals SET qa_fix_state = ? WHERE id = ?').run(s, goalId);
const latestPilot = (goalId: string): GoalPilot | undefined => [...pilotsForGoal(goalId)].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
const isFixStage = (key: string) => key.startsWith('qa-fix');

/** What QA said about the feature's current finish. */
export function qaVerdict(goalId: string): 'passed' | 'failed' | 'error' | 'pending' | 'none' {
  const ep = epicProgressOf(goalId);
  if (!ep.finished) return 'pending';                       // its epic is not finished: QA waits for it
  const results: string[] = [];
  const epicRun = currentEpicRun(ep.epicId || goalId);
  if (epicRun) results.push(epicRun.status === 'no-tests' || epicRun.status === 'unverified' ? 'passed' : epicRun.status);
  const link = db.prepare('SELECT last_run_id, epic_ran_for FROM qa_feature_links WHERE goal_id = ?').get(goalId) as { last_run_id: string; epic_ran_for: string } | undefined;
  if (link?.last_run_id && link.epic_ran_for === ep.finishedAt) {
    const run = getRun(link.last_run_id);
    // 'completed': the run found nothing a browser can check — no verdict either way.
    if (run && run.status !== 'completed') results.push(run.status === 'passed' ? 'passed' : run.status === 'failed' ? 'failed' : run.status === 'cancelled' ? 'error' : 'running');
  }
  if (results.includes('failed')) return 'failed';
  if (results.includes('running') || results.includes('waiting')) return 'pending';
  if (results.includes('error')) return 'error';
  if (results.includes('passed')) return 'passed';
  return 'none';
}

/** Every 15 s with the QA sweep. */
export async function sweepAfterFix(now = Date.now()): Promise<void> {
  const rows = db.prepare(`SELECT id, project_id, status, done_at, qa_fix_state FROM goals WHERE qa_fix_state IN ('fixing', 'awaiting_qa')`).all() as
    { id: string; project_id: string; status: string; done_at: string; qa_fix_state: FixState }[];
  for (const g of rows) {
    try {
      const pilot = latestPilot(g.id);
      if (!pilot) { setState(g.id, ''); continue; }
      if (g.qa_fix_state === 'fixing') {
        if (g.status === 'achieved') { setState(g.id, 'awaiting_qa'); continue; }   // done meanwhile some other way
        if (pilot.phase !== 'completed') continue;                                  // still fixing
        const at = pilot.completedAt || new Date(now).toISOString();
        db.prepare(`UPDATE goals SET status = 'achieved', done_at = ?, updated_at = ? WHERE id = ?`).run(at, new Date(now).toISOString(), g.id);
        try { entryForDoneFeature(g.id); } catch { /* the changelog is best effort */ }
        docsChanged(g.project_id);
        setState(g.id, 'awaiting_qa');
        announcePilot(pilot.id, 'qa-fix-done', 'fixed — done again; QA re-checks it',
          'The fix finished, so the feature is marked done again. QA re-checks it now; its PR is merged once QA passes.', 'info');
        continue;
      }
      // awaiting_qa
      if (g.status !== 'achieved') continue;                                          // sent back again: the loop has it
      const verdict = qaVerdict(g.id);
      if (verdict === 'passed') {
        setState(g.id, '');
        if (pilot.attention.startsWith(QA_COULD_NOT_RUN)) db.prepare(`UPDATE goal_pilots SET attention = '' WHERE id = ?`).run(pilot.id);
        announcePilot(pilot.id, 'qa-fix-passed', 'QA passes after the fix — merging', 'QA passed for the fixed feature, so its PR is merged now.', 'info');
        await ship(g.id);
      } else if (verdict === 'failed') {
        // Not merged. The fix loop sends it back (and sets 'fixing'), or, past its limit, leaves it to the owner.
        if (fixStateOf(g.id) === 'awaiting_qa' && (latestPilot(g.id)?.attention ?? '')) setState(g.id, '');
      } else if (verdict === 'error') {
        const note = `${QA_COULD_NOT_RUN}, so its PR was not merged. Look at QA → Runs, then run it again or merge it yourself.`;
        if (pilot.attention !== note) {
          db.prepare('UPDATE goal_pilots SET attention = ?, updated_at = ? WHERE id = ?').run(note, new Date(now).toISOString(), pilot.id);
          announcePilot(pilot.id, 'qa-fix-held', 'fixed, but QA could not run — not merged', note, 'action');
        }
      } else if (verdict === 'none' && now - Date.parse(g.done_at || '') > NO_QA_SHIP_MS) {
        setState(g.id, '');
        announcePilot(pilot.id, 'qa-fix-unchecked', 'fixed — merged without QA',
          'Nothing checked the fixed feature within 30 minutes (no QA target or tests for it), so its PR is merged, as marking it done would have.', 'info');
        await ship(g.id);
      }
    } catch (err) {
      console.warn(`[qa] after-fix ${g.id.slice(0, 8)}:`, err instanceof Error ? err.message : err);
    }
  }
}

/**
 * Features the fix loop reopened before this existed: reopened (not done, no done date), with a fix
 * stage in their newest pipeline — they are fixing.
 */
export function backfillFixStates(): number {
  const rows = db.prepare(`SELECT id FROM goals WHERE status != 'achieved' AND done_at = '' AND qa_fix_state = ''`).all() as { id: string }[];
  let n = 0;
  for (const { id } of rows) {
    const pilot = latestPilot(id);
    if (!pilot || (pilot.phase !== 'running' && pilot.phase !== 'completed')) continue;
    const stages = db.prepare(`SELECT stage_key FROM goal_pilot_stages WHERE pilot_id = ?`).all(pilot.id) as { stage_key: string }[];
    if (!stages.some((s) => isFixStage(s.stage_key))) continue;
    setState(id, 'fixing'); n++;
  }
  return n;
}
