/**
 * NEEDS YOU — everything waiting on the person right now, from state.
 *
 * REQUESTED: "sometimes where I need to be notified to act on something and have no warnings."
 * The bell was the only surface, and the bell is EVENTS: the last 20 socket messages held in the
 * open tab. A "needs you" sent while the dashboard was closed was never seen; one sent before a
 * reload was gone; twenty routine notices pushed a real ask off the end. Gridlight's sharding
 * feature waited ~23 hours on a decision the person was never shown that way.
 *
 * So the question "what is waiting on me?" is answered from the rows, at any moment, the same way
 * workflow-attention.ts answers it for one run: a feature's phase, its stages, its contract, its
 * workspace, and every run's attention. Nothing here is remembered; a resolved thing leaves the
 * list because its state changed.
 *
 * Only what a PERSON must clear is listed (PERSON_REASONS). What NeonCore settles itself — a
 * feature's template decision with a recommendation, a quiet cartridge it nudges — never is.
 *
 * DISMISSED: the person can clear an item without acting on it (dismissNeedsYou). The one thing
 * remembered here, and only while the SAME thing waits: a dismissal matches the item's key AND its
 * message, so a feature that stops again for another reason is listed again, and a dismissal whose
 * item has left state is dropped.
 */
import db from '../db.js';
import { pilotsInPhase, stagesOf, type GoalPilot } from './goal-pilot.js';
import { getContract } from './acceptance-contract.js';
import { workflowNeedsAttention, PERSON_REASONS, type Attention } from './workflow-attention.js';
import { featureTakesDecisions, recommendationOf, effectiveAutonomy } from './autonomy.js';
import { personAskFrom } from './workflow-loop.js';
import { openTesterFailures, testerFailedLine } from './tester-failures.js';
import { epicQaOf } from './project-spec.js';
import { QA_STILL_FAILS, QA_COULD_NOT_RUN, NOT_WITH_TESTERS } from './qa/fix-loop-words.js';
import { gateOf } from './qa/delivery-gate-store.js';
import { inPlaceOf } from './in-place-ship.js';
import { testerNeedsYou } from './tester/needs.js';
import { objectiveNeedsYou } from './objective-link.js';
import { branchAge, BRANCH_OLD_DAYS } from './branch-age.js';

db.exec('CREATE TABLE IF NOT EXISTS needs_you_dismissed (key TEXT PRIMARY KEY, what TEXT NOT NULL, dismissed_at TEXT NOT NULL)');

export type NeedsYouKind =
  | 'questions' | 'plan' | 'start' | 'tests' | 'checklist' | 'cartridge' | 'stopped'
  | 'run' | 'mark-done' | 'merge-blocked' | 'merge-yourself' | 'tester-failed' | 'qa-failed'
  /** The feature's own branch has been open for BRANCH_OLD_DAYS or more (lib/branch-age.ts). */
  | 'branch-old'
  /** The tester loop (lib/tester/needs.ts): feedback that could not be sorted, a question, a tester's reply. */
  | 'feedback'
  /** A goal (lib/objectives.ts): a release shipped and its measure has no check-in since, or the check-in says the number did not move. */
  | 'measure-checkin' | 'measure-flat';

export interface NeedsYouItem {
  /** Stable while the same thing waits — a surface can tell new from seen. */
  key: string;
  kind: NeedsYouKind;
  /** The feature's (or run's) name. */
  title: string;
  /** What to do, in one line a person can act on. */
  what: string;
  since: string;
  projectId: string;
  goalId: string;
  pilotId: string;
  workflowId: string;
  /** A goal's measure item ('measure-checkin' / 'measure-flat'): the goal it opens. */
  objectiveId?: string;
}

/**
 * Every feature announcement that asks the person to act (goal-pilot-runner announcePilot with
 * urgency 'action') → the kind of item that stands for it here. The test reads every
 * announcePilot(…, 'action') in the code and requires it in this map: a new ask that is only an
 * event — and so can be missed — fails there.
 */
export const ASKS_AS_ITEMS: Record<string, NeedsYouKind> = {
  questions: 'questions',
  plan: 'plan',
  'tests-ready': 'tests',
  'approval-blocked': 'tests',
  'checklist-ready': 'checklist',
  'tests-need-cartridge': 'cartridge',
  'review-needs-cartridge': 'cartridge',
  'stage-needs-cartridge': 'cartridge',
  paused: 'stopped',
  'tests-tampered': 'stopped',
  'planner-failed': 'stopped',
  completed: 'mark-done',
  'prs-opened': 'mark-done',
  'merge-blocked': 'merge-blocked',
  'qa-fix-limit': 'qa-failed',
  'qa-fix-held': 'qa-failed',
  'qa-gate-held': 'qa-failed',
};

interface GoalRow { name: string; project_id: string; status: string }
const goalOf = (goalId: string) => db.prepare('SELECT name, project_id, status FROM goals WHERE id = ?').get(goalId) as GoalRow | undefined;

/** The newest ask of a person an agent made in this run (its `NEXT: Person: …` line), or ''. */
export function agentAskInRun(workflowId: string): string {
  const rows = db.prepare(`SELECT result FROM workflow_steps WHERE workflow_id = ? AND result IS NOT NULL AND result != ''
                            ORDER BY COALESCE(completed_at, started_at) DESC LIMIT 6`).all(workflowId) as { result: string }[];
  for (const r of rows) { const ask = personAskFrom(r.result); if (ask) return ask; }
  return '';
}

/** A run's attention, when a person must clear it — not what NeonCore settles by itself. */
function personAttention(workflowId: string): Attention | null {
  const a = workflowNeedsAttention(workflowId);
  if (!a || !PERSON_REASONS.includes(a.reason)) return null;
  if (a.reason === 'decision' && effectiveAutonomy(workflowId).level !== 'manual' && featureTakesDecisions(workflowId)) {
    const cfg = db.prepare('SELECT executor_config FROM workflow_steps WHERE id = ?').get(a.stepId) as { executor_config?: string } | undefined;
    if (recommendationOf(cfg?.executor_config ?? '')) return null;   // taken on the next sweep, not asked
  }
  return a;
}

function runLine(workflowId: string, a: Attention): string {
  const ask = agentAskInRun(workflowId);
  return ask ? `${a.detail} The agent asks: ${ask}` : a.detail;
}

function featureItems(pilot: GoalPilot): NeedsYouItem[] {
  const goal = goalOf(pilot.goalId);
  if (!goal) return [];
  const base = { title: goal.name, projectId: goal.project_id ?? '', goalId: pilot.goalId, pilotId: pilot.id, workflowId: '', since: pilot.updatedAt };
  const item = (kind: NeedsYouKind, what: string, extra: Partial<NeedsYouItem> = {}): NeedsYouItem =>
    ({ ...base, key: `${pilot.id}:${kind}:${extra.workflowId ?? ''}`, kind, what, ...extra });
  const out: NeedsYouItem[] = [];

  switch (pilot.phase) {
    case 'clarifying': {
      // Name what it asks, so the person can tell from the list alone whether it is really theirs.
      const asked = (pilot.rounds[pilot.rounds.length - 1]?.questions ?? []).map((q) => q.text.trim()).filter(Boolean);
      out.push(item('questions', asked.length
        ? `Answer the planner's questions so it can scope the feature: ${asked.join(' · ')}`.slice(0, 500)
        : 'Answer the planner\'s questions so it can scope the feature.'));
      break;
    }
    case 'proposed': out.push(item('plan', 'Review the plan — its criteria and workflows — and accept it.')); break;
    case 'staffing': out.push(item('start', 'Choose the repos and start the pipeline.')); break;
    case 'paused': out.push(item('stopped', pilot.attention || 'The pipeline stopped and needs you.')); break;
    default: if (pilot.attention && pilot.phase !== 'running' && pilot.phase !== 'completed') out.push(item('stopped', pilot.attention));
  }

  if (pilot.phase === 'running' || pilot.phase === 'paused') {
    const contract = getContract(pilot.id);
    for (const s of stagesOf(pilot.id)) {
      if (s.status === 'review') {
        out.push(s.kind === 'review'
          ? item('checklist', 'Confirm or overrule the reviewer\'s checklist verdicts.')
          // Say WHY they are waiting: a stopped lock names the tests and the choice (approve anyway or ask
          // for changes) — "review them" alone sent the person to a button that only stops again.
          : item('tests', contract?.approval?.blocked ? `The acceptance tests were not locked: ${contract.approval.blocked}`
            : contract?.approval ? 'The acceptance tests are being run before they lock.'
              : 'Review the acceptance tests and approve them.'));
      } else if (s.status === 'waiting' && s.waitReason) {
        out.push(item('cartridge', s.waitReason, { key: `${pilot.id}:cartridge:${s.id}` }));
      } else if (s.status === 'running' && s.runId && pilot.phase === 'running') {
        const a = personAttention(s.runId);
        if (a) out.push(item('run', `Stage ${s.position + 1} (${s.title}): ${runLine(s.runId, a)}`, { workflowId: s.runId, key: `${pilot.id}:run:${a.reason}:${a.stepId}` }));
      }
    }
  }

  const ws = pilot.workspace;
  // Its branch has been open too long, whatever the feature waits on. The text names the day it
  // was opened, not a running count: a dismissal is matched on the text and must not come back daily.
  const age = branchAge(pilot);
  if (age?.old && ['running', 'paused', 'completed'].includes(pilot.phase)) {
    out.push(item('branch-old',
      `Branch ${age.branch} has been open since ${age.openedAt.slice(0, 10)}: past the ${BRANCH_OLD_DAYS} days a branch should stay open. Merge it, or split what is left.`,
      { since: age.openedAt }));
  }
  if (pilot.phase === 'completed') {
    if (goal.status !== 'achieved') out.push(item('mark-done', 'Read the feature report, then mark the feature done.'));
    // THE FIX LOOP gave up (lib/qa/fix-loop.ts): done, but its epic's QA still fails — until it is reopened or the epic passes.
    // Fixed by itself, but QA could not run for it: held, not merged (lib/qa/after-fix.ts).
    if (goal.status === 'achieved' && pilot.attention.startsWith(QA_COULD_NOT_RUN)) out.push(item('qa-failed', pilot.attention));
    // QA BEFORE TESTERS (lib/qa/delivery-gate.ts): built, but its QA could not run or still fails after the fixes — testers have not got it.
    // (A feature a person reopened keeps its old note: only one the gate itself holds as failed is listed.)
    if (goal.status !== 'achieved' && (pilot.attention.startsWith(NOT_WITH_TESTERS) || (pilot.attention.startsWith(QA_STILL_FAILS) && gateOf(pilot.goalId)?.state === 'failed'))) out.push(item('qa-failed', pilot.attention));
    if (goal.status === 'achieved' && pilot.attention.startsWith(QA_STILL_FAILS)) {
      const epic = (db.prepare('SELECT epic_id FROM goals WHERE id = ?').get(pilot.goalId) as { epic_id?: string } | undefined)?.epic_id ?? '';
      if (!epic || epicQaOf(epic) !== 'passed') out.push(item('qa-failed', pilot.attention));
    }
    // Built in place: its PR could not merge (lib/in-place-ship.ts).
    const ip = !ws ? inPlaceOf(pilot.id) : null;
    if (ip && !ip.mergedAt && ip.error && goal.status === 'achieved') out.push(item('merge-blocked', `Not merged: ${ip.error}${ip.pr ? ` — ${ip.pr.url}` : ''}`));
    if (ws && !ws.cleanedAt) {
      const stuck = ws.repos.filter((r) => !r.removed && r.error);
      const open = ws.repos.filter((r) => !r.removed && r.pr?.state === 'open');
      if (stuck.length) out.push(item('merge-blocked', `Not merged: ${stuck.map((r) => r.error).join(' · ')}`));
      else if (goal.status === 'achieved' && ws.mergeMyself && open.length) {
        out.push(item('merge-yourself', `Merge ${open.length === 1 ? 'its PR' : `its ${open.length} PRs`} on GitHub: ${open.map((r) => r.pr!.url).join(' · ')}`));
      }
    }
  }
  // A person who tested a build said an item of this feature failed (lib/tester-failures.ts) — until a fix stage is opened for it.
  for (const f of openTesterFailures(pilot.id)) out.push(item('tester-failed', testerFailedLine(f), { key: `tester-failed:${f.id}`, since: f.createdAt }));
  return out;
}

/** Everything waiting on the person, most recent first — less what the person dismissed. */
export function needsYou(): NeedsYouItem[] {
  const all = everythingWaiting();
  const dismissed = new Map((db.prepare('SELECT key, what FROM needs_you_dismissed').all() as { key: string; what: string }[]).map((r) => [r.key, r.what]));
  if (!dismissed.size) return all;
  // A dismissal whose item left state, or whose message changed, no longer applies.
  const live = new Map(all.map((i) => [i.key, i.what]));
  for (const [key, what] of dismissed) if (live.get(key) !== what) db.prepare('DELETE FROM needs_you_dismissed WHERE key = ?').run(key);
  return all.filter((i) => dismissed.get(i.key) !== i.what);
}

/** Clear one item that waits now, by its key. False when nothing with that key waits. */
export function dismissNeedsYou(key: string): boolean {
  const item = everythingWaiting().find((i) => i.key === key);
  if (!item) return false;
  db.prepare('INSERT OR REPLACE INTO needs_you_dismissed (key, what, dismissed_at) VALUES (?, ?, ?)').run(key, item.what, new Date().toISOString());
  return true;
}

function everythingWaiting(): NeedsYouItem[] {
  const out: NeedsYouItem[] = [];
  const featureRuns = new Set<string>();
  for (const pilot of pilotsInPhase('scoping', 'clarifying', 'planning', 'proposed', 'staffing', 'running', 'paused', 'completed')) {
    for (const s of stagesOf(pilot.id)) if (s.runId) featureRuns.add(s.runId);
    try { out.push(...featureItems(pilot)); } catch (err) { console.warn(`[needs-you] feature ${pilot.id.slice(0, 8)}:`, err); }
  }
  // Runs that are no feature's stage.
  const runs = db.prepare("SELECT id, name, run_number, project_id, started_at, created_at FROM workflows WHERE status = 'running'").all() as
    { id: string; name: string; run_number: number | null; project_id: string | null; started_at: string | null; created_at: string }[];
  for (const r of runs) {
    if (featureRuns.has(r.id)) continue;
    try {
      const a = personAttention(r.id);
      if (!a) continue;
      out.push({ key: `run:${r.id}:${a.reason}:${a.stepId}`, kind: 'run', title: `${r.name}${r.run_number ? ` #${r.run_number}` : ''}`, what: runLine(r.id, a),
        since: r.started_at ?? r.created_at, projectId: r.project_id ?? '', goalId: '', pilotId: '', workflowId: r.id });
    } catch (err) { console.warn(`[needs-you] run ${r.id.slice(0, 8)}:`, err); }
  }
  // A failed smoke-list item belongs to no feature: it waits on its project.
  for (const f of openTesterFailures('')) {
    out.push({ key: `tester-failed:${f.id}`, kind: 'tester-failed', title: 'Smoke check on a test build', what: testerFailedLine(f),
      since: f.createdAt, projectId: f.projectId, goalId: '', pilotId: '', workflowId: '' });
  }
  try { out.push(...testerNeedsYou()); } catch (err) { console.warn('[needs-you] tester feedback:', err); }
  try {
    for (const n of objectiveNeedsYou()) out.push({ key: n.key, kind: n.kind, title: n.title, what: n.what, since: n.since, projectId: '', goalId: '', pilotId: '', workflowId: '', objectiveId: n.objectiveId });
  } catch (err) { console.warn('[needs-you] goals:', err); }
  return out.sort((a, b) => b.since.localeCompare(a.since));
}
