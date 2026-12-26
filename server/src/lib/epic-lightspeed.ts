/**
 * LIGHTSPEED — run a whole epic in one go.
 *
 * "Start epic" (lib/epic-run.ts) starts each feature's normal Goal Pilot: every feature is scoped with
 * the person, its plan accepted and started by the person, and QA'd by itself. Lightspeed is the same
 * run with the person asked ONCE, up front, and then only when something breaks:
 *
 *   1. the criteria of every feature that has none are written in ONE request to the planner
 *      cartridge (a plan request for this epic — lib/project-import.ts — whose answer fills the
 *      features already there), and approved once in the Roadmap's plan review;
 *   2. each feature then runs in roadmap order on the fast lane, hands-off: NeonCore accepts the
 *      plan and starts it, the tests lock on their red baseline after the fast lane's own check,
 *      and no feature is QA'd or sent to testers by itself;
 *   3. when the last one is done the epic's QA run and the testers' version of the whole epic
 *      happen as for any epic (lib/qa/epic-acceptance.ts, lib/tester/epic-delivery.ts).
 *
 * Every place a feature of an epic run stops for a person is in LIGHTSPEED_STOPS, with what happens
 * there. What still stops it (LIGHTSPEED_HARD_STOPS) leaves the reason in the epic's note.
 *
 * The pilots are the normal ones, so the records rewards and ranks are counted from are the usual.
 */
import { assertAgentServesProject, agentServesProject } from './project-agents.js';
import db from '../db.js';
import { chartOf, RoadmapError } from './roadmap.js';
import { intakeForFeature, epicBriefDocument } from './epic-run.js';
import {
  activePilotForGoal, createPilotRow, acceptPlan, featureOwnCriteria, involvementOf, getPilot, stagesOf, updateStage,
  PilotError, type GoalPilot,
} from './goal-pilot.js';
import { dispatchPlannerRequest, startPilot, emitPilotUpdate } from './goal-pilot-runner.js';
import { confirmChecklist } from './acceptance-runner.js';
import { getContract, checklistCriteria, featureSize, DEFAULT_FEATURE_SIZE } from './acceptance-contract.js';
import { currentMockup, mockupGate, skipMockup } from './mockups.js';
import { docsChangedForGoal } from './project-docs.js';
import { cartridgeExists } from './cartridge-exists.js';
import { dispatchRequest, type RequestSender } from './dispatch-request.js';
import { createImportRow, buildImportPrompt, setImportPrompt, failImport, getImport } from './project-import.js';
import { closeGate } from './qa/delivery-gate-store.js';
import { isPlainWait } from './acceptance-runner.js';
import { cartridgeOf, ownTerminal } from './work-terminal.js';
import { openDirectory } from './open-directory.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS epic_lightspeed (
    epic_id TEXT PRIMARY KEY,
    import_id TEXT NOT NULL DEFAULT '',   -- the criteria request still to be approved ('' = none)
    started_at TEXT NOT NULL
  );
`);
try { db.prepare('SELECT terminal_opened_at FROM epic_lightspeed LIMIT 1').get(); } catch {
  db.exec("ALTER TABLE epic_lightspeed ADD COLUMN terminal_opened_at TEXT NOT NULL DEFAULT ''");
}

/**
 * Opens a terminal of the run's cartridge (the same launcher as + Launch). Swapped in tests.
 * Returns an error, or null when the terminal was opened.
 */
type TerminalLauncher = (repoPath: string, agentType: string) => string | null;
let launchTerminal: TerminalLauncher = (repoPath, agentType) => openDirectory(repoPath, `${agentType}-cli`);
export function setLightspeedLauncher(fn: TerminalLauncher): void { launchTerminal = fn; }
/** How long an opened terminal is waited for before another is opened. */
export const TERMINAL_LAUNCH_WAIT_MS = 3 * 60_000;

/** Hands-off: "Only breakage stops it" (lib/goal-pilot.ts INVOLVEMENT_LEVELS). */
export const LIGHTSPEED_INVOLVEMENT = 'hands-off';
const TAG = 'Lightspeed · ';

/**
 * Every place a feature of an epic run stops for a person, or runs QA / tester delivery by itself.
 *   auto     NeonCore does what the person would have done
 *   skipped  it does not happen per feature
 *   reused   the code already does the right thing for a feature in an epic
 *   stop     still the person's — the epic's note says why
 */
export const LIGHTSPEED_STOPS = [
  { key: 'scope-questions', does: 'stop', where: 'goal-pilot.ts applyScopeResult → clarifying',
    rule: 'the fast lane asks one round at most, and only when the scope is unclear — then the person answers' },
  { key: 'plan-acceptance', does: 'auto', where: 'goal-pilot.ts acceptPlan (routes/goal-pilots.ts accept-plan, approve)',
    rule: 'the proposed plan is accepted as proposed' },
  { key: 'start', does: 'auto', where: 'goal-pilot-runner.ts startPilot (routes/goal-pilots.ts start, approve)',
    rule: 'the accepted plan starts in the feature\'s repos, else its project\'s' },
  { key: 'mockup', does: 'auto', where: 'goal-pilot-runner.ts startPilot → mockups.ts mockupGate',
    rule: 'a screen with no mockup is built without a blueprint; a mockup being drawn or waiting for review is still waited for' },
  { key: 'test-approval', does: 'reused', where: 'acceptance-runner.ts evaluateApproval / askOwnerToReview',
    rule: 'the fast lane locks the tests on a red baseline once a session that did not write them approves; a rejection goes back to the test writer (twice at most, then the person)' },
  { key: 'checklist', does: 'auto', where: 'acceptance-runner.ts submitReview → confirmChecklist',
    rule: 'a checklist the independent reviewer found met in full is confirmed; one criterion not met waits for the person' },
  { key: 'feature-qa', does: 'skipped', where: 'qa/delivery-gate.ts holdForQa (goal-pilot-runner.ts featureDelivered)',
    rule: 'no QA gate per feature — the epic\'s QA run at the end is the one that counts' },
  { key: 'tester-delivery', does: 'reused', where: 'tester/epic-gate.ts heldForEpic',
    rule: 'a feature of an epic is already held from the testers until the whole epic goes out' },
  { key: 'mark-done', does: 'reused', where: 'goal-pilot-runner.ts finishWithReport ("read it, then mark the feature done")',
    rule: 'a finished pilot is a delivered feature on the roadmap, so the next one starts without it' },
] as const;

/** What still stops a Lightspeed epic. Each leaves its reason in the epic's note. */
export const LIGHTSPEED_HARD_STOPS = [
  { key: 'unclear-scope', where: 'goal-pilot.ts applyScopeResult → clarifying' },
  { key: 'tampered-tests', where: 'acceptance-runner.ts verifyStage → stopPilot' },
  { key: 'red-after-cap', where: 'acceptance-runner.ts (FAST_LANE_MAX_ATTEMPTS) → stopPilot' },
  { key: 'missing-cartridge', where: 'epic-run.ts advanceEpic (cartridgeExists)' },
] as const;

function epicRow(epicId: string) {
  return db.prepare('SELECT id, project_id, name, running, run_agent, run_note FROM epics WHERE id = ?').get(epicId) as
    { id: string; project_id: string; name: string; running: number; run_agent: string; run_note: string } | undefined;
}
const note = (epicId: string, text: string, running?: boolean) =>
  db.prepare(`UPDATE epics SET run_note = ?${running === undefined ? '' : ', running = ' + (running ? 1 : 0)} WHERE id = ?`).run(`${TAG}${text}`.slice(0, 600), epicId);
const plural = (k: number, word: string) => `${k} ${word}${k === 1 ? '' : 's'}`;

export function lightspeedOf(epicId: string): { importId: string; startedAt: string } | null {
  const r = db.prepare('SELECT import_id, started_at FROM epic_lightspeed WHERE epic_id = ?').get(epicId) as { import_id: string; started_at: string } | undefined;
  return r ? { importId: r.import_id, startedAt: r.started_at } : null;
}
export const isLightspeed = (epicId: string): boolean => !!lightspeedOf(epicId);
/** "Start epic" on the same epic: a normal run from then on. */
export function clearLightspeed(epicId: string): void {
  db.prepare('DELETE FROM epic_lightspeed WHERE epic_id = ?').run(epicId);
}

/** The pilot is one a Lightspeed epic started (its intake says which). */
const ofLightspeed = (pilot: Pick<GoalPilot, 'intake'> | null | undefined): boolean => !!pilot?.intake.lightspeed;

/**
 * The runner's delivery gate asks this first (lib/qa/delivery-gate.ts): a Lightspeed feature is not
 * QA'd by itself, so nothing is held and no gate row is left to hold its epic from the testers.
 */
export function skipsFeatureQa(pilotId: string): boolean {
  const pilot = getPilot(pilotId);
  if (!ofLightspeed(pilot)) return false;
  closeGate(pilot!.goalId);
  return true;
}

/** The intake of a Lightspeed feature: what the feature says (lib/epic-run.ts), on the fast lane, hands-off. */
export function lightspeedIntake(goalId: string, epicId: string): Record<string, string> {
  return { ...intakeForFeature(goalId), lane: 'fast', involvement: LIGHTSPEED_INVOLVEMENT, lightspeed: epicId };
}

// ── 1. the criteria of the whole epic ─────────────────────────────────────────

/** The epic's features that are not delivered and have no criteria of their own. */
function withoutCriteria(projectId: string, epicId: string): { id: string; name: string }[] {
  const epic = chartOf(projectId)?.epics.find((x) => x.id === epicId);
  return (epic?.features ?? []).filter((f) => f.state !== 'delivered' && featureOwnCriteria(f.id).length === 0).map((f) => ({ id: f.id, name: f.name }));
}

/** ONE request for all of them: the epic's plan request, told to write criteria and add nothing. */
function requestCriteria(epicId: string, agentId: string, missing: { name: string }[], send: RequestSender): string {
  const doc = epicBriefDocument(epicId);
  const text = [
    doc.text,
    '',
    'Features that need acceptance criteria written (each is already on the project):',
    ...missing.map((f) => `- ${f.name}`),
  ].join('\n');
  const imp = createImportRow(doc.projectId, agentId, ['plan'], { name: `Epic — ${doc.name} (criteria).md`, text }, { focusEpic: doc.name });
  const [header, ...rest] = buildImportPrompt(imp).split('\n');
  const prompt = [
    header,
    `LIGHTSPEED — THIS REQUEST WRITES ACCEPTANCE CRITERIA, NOTHING ELSE. The epic "${doc.name}" is about to be built in one go,`,
    `feature after feature, with nobody asked in between. ${plural(missing.length, 'feature')} of it ${missing.length === 1 ? 'has' : 'have'} no acceptance criteria yet:`,
    ...missing.map((f) => `  · ${f.name}`),
    'Return EXACTLY these features in `features`, each under EXACTLY this name, each with its `criteria` (observable, with',
    'real values in `expect`), its `size` and `workType`. Propose no new feature and no new epic. Everything below is the',
    'usual plan request and says how to submit.',
    '',
    ...rest,
  ].join('\n');
  const out = send(agentId, prompt, (error) => failImport(imp.id, error));
  if (!out.ok) { failImport(imp.id, out.error); throw new RoadmapError(out.error, out.status); }
  setImportPrompt(imp.id, prompt, !out.queued);
  return imp.id;
}

/** Where the criteria request stands: '' = nothing to wait for. Otherwise the note, and whether the run ends. */
function criteriaWait(epicId: string, importId: string): { text: string; stop?: boolean } | null {
  const imp = importId ? getImport(importId) : null;
  if (!imp || imp.status === 'applied') {
    if (importId) db.prepare("UPDATE epic_lightspeed SET import_id = '' WHERE epic_id = ?").run(epicId);
    return null;
  }
  if (imp.status === 'pending') return { text: 'Writing the criteria for the whole epic — one request to the planner' };
  if (imp.status === 'ready') return { text: 'Needs you: the criteria for the whole epic are written — approve them once in the Roadmap\'s plan review, then every feature is built' };
  if (imp.status === 'failed') return { text: `Stopped: the criteria could not be written — ${imp.error || 'the request failed'}. Start Lightspeed again`, stop: true };
  return { text: 'Stopped: the criteria request was replaced by a newer plan request — start Lightspeed again', stop: true };
}

// ── 2. a feature, moved past what the person would have done ──────────────────

/** Move one Lightspeed pilot on. Answers the epic's note. */
function drive(pilot: GoalPilot, name: string): string {
  const needs = (why: string) => `Needs you — ${name}: ${why}`;
  let p = pilot;
  if (p.phase === 'clarifying') {
    const asked = p.rounds[p.rounds.length - 1]?.questions?.length ?? 0;
    return needs(`the scope is unclear — ${plural(asked || 1, 'question')} from the planner to answer`);
  }
  if (p.phase === 'proposed') {
    try { acceptPlan(p.id, {}); } catch (err) { if (err instanceof PilotError) return needs(err.message); throw err; }
    emitPilotUpdate(p.id);
    docsChangedForGoal(p.goalId);
    p = getPilot(p.id)!;
  }
  if (p.phase === 'staffing') {
    // Build without a blueprint — unless one is being drawn or waits for review (the person asked for it).
    const size = featureSize(p.plan?.brief?.size ?? p.brief?.size ?? p.intake.size) || DEFAULT_FEATURE_SIZE;
    const mockup = currentMockup(p.goalId);
    if (mockupGate(p.goalId, size, !!(p.plan?.brief?.screen ?? p.brief?.screen)) && (!mockup || mockup.status === 'failed')) skipMockup(p.goalId);
    try { startPilot(p.id, {}); } catch (err) {
      if (!(err instanceof PilotError)) throw err;
      const why = err.message.replace(/^Not yet: /, '');
      return isPlainWait(why) ? `Running: ${name} — ${why}` : needs(why);
    }
    emitPilotUpdate(p.id);
    return `Running: ${name}`;
  }
  if (p.phase === 'paused') return needs(p.attention || 'its pipeline stopped');
  if (p.phase === 'running') {
    const c = getContract(p.id);
    const review = stagesOf(p.id).find((s) => s.kind === 'review');
    if (c?.checklist && review?.status === 'review') {
      const asked = checklistCriteria(c);
      const unmet = asked.filter((cr) => c.checklist!.verdicts.find((v) => v.criterionId === cr.id)?.verdict !== 'met');
      if (unmet.length) return needs(`the reviewer found ${unmet.map((cr) => cr.id).join(', ')} not met — confirm or overrule the checklist`);
      const who = c.checklist.reviewerName || 'an independent cartridge';
      try {
        confirmChecklist(p.id, Object.fromEntries(asked.map((cr) => [cr.id, { accepted: true, note: 'Accepted by Lightspeed: the reviewer found it met.' }])));
      } catch (err) { if (err instanceof PilotError) return needs(err.message); throw err; }
      updateStage(review.id, { result_summary: `${asked.length}/${asked.length} checklist criteria met (reviewed by ${who}, accepted by Lightspeed — the person was not asked).` });
      return `Running: ${name}`;
    }
    // The tests' own asks (a reviewer who rejected them, nobody to review, no cartridge to write them).
    if (c && c.status !== 'locked' && c.waitReason) return isPlainWait(c.waitReason) ? `Running: ${name} — ${c.waitReason}` : needs(c.waitReason);
  }
  return `Running: ${name}`;
}

// ── the run ───────────────────────────────────────────────────────────────────

/**
 * Put the run in a terminal of its own: one of its cartridge's that nobody has typed in. Kept while
 * it lasts; when there is none, one is opened (once per TERMINAL_LAUNCH_WAIT_MS) and the run waits
 * for it — nothing is sent to a terminal a person is using. The feature under way follows it.
 * Returns false while there is none.
 */
function runTerminal(epicId: string): boolean {
  const e = epicRow(epicId)!;
  const cartridge = cartridgeOf(e.run_agent);
  if (!cartridgeExists(cartridge)) return true;            // the run's own checks stop it
  const own = ownTerminal(cartridge, e.run_agent);
  if (own) {
    if (own !== e.run_agent) {
      db.prepare('UPDATE epics SET run_agent = ? WHERE id = ?').run(own, epicId);
      // The Lightspeed feature under way moves with it; one the person started by hand stays theirs.
      for (const { id } of db.prepare('SELECT id FROM goals WHERE epic_id = ?').all(epicId) as { id: string }[]) {
        const p = activePilotForGoal(id);
        if (p && ofLightspeed(p) && cartridgeOf(p.plannerAgentId) === cartridge && p.plannerAgentId !== own) {
          db.prepare('UPDATE goal_pilots SET planner_agent_id = ? WHERE id = ?').run(own, p.id);
        }
      }
    }
    db.prepare("UPDATE epic_lightspeed SET terminal_opened_at = '' WHERE epic_id = ?").run(epicId);
    return true;
  }
  const a = db.prepare('SELECT repo_path, agent_type FROM agents WHERE id = ?').get(cartridge) as { repo_path: string; agent_type: string };
  const opened = (db.prepare('SELECT terminal_opened_at FROM epic_lightspeed WHERE epic_id = ?').get(epicId) as { terminal_opened_at: string }).terminal_opened_at;
  if (!opened || Date.now() - new Date(opened).getTime() > TERMINAL_LAUNCH_WAIT_MS) {
    const err = launchTerminal(a.repo_path, a.agent_type || 'claude');
    if (err) { note(epicId, `Needs you: Lightspeed could not open a terminal of its own in ${a.repo_path} (${err}) — open one there (Agents → + Launch) and leave it to the run`); return false; }
    db.prepare('UPDATE epic_lightspeed SET terminal_opened_at = ? WHERE epic_id = ?').run(new Date().toISOString(), epicId);
  }
  note(epicId, 'Opening a terminal of its own — nothing is sent to the terminals you are using');
  return false;
}

/**
 * Move a Lightspeed epic on (the epic sweep calls this in place of its own step — lib/epic-run.ts).
 * Returns the feature started, or null (waiting, needs the person, finished, or not a Lightspeed run).
 */
export function advanceLightspeed(epicId: string): string | null {
  const e = epicRow(epicId);
  const ls = lightspeedOf(epicId);
  if (!e || !e.running || !ls) return null;
  // Its planner must still be one of the project's own (lib/project-agents.ts) — no exceptions.
  if (cartridgeExists(e.run_agent) && !agentServesProject(e.run_agent, e.project_id)) {
    note(epicId, "Stopped: the planner cartridge is not one of this project's — start Lightspeed again with one of its own", false);
    return null;
  }

  // The run works in a terminal of its own — never one somebody is typing in (lib/work-terminal.ts).
  if (!runTerminal(epicId)) return null;

  const wait = criteriaWait(epicId, ls.importId);
  if (wait) { note(epicId, wait.text, wait.stop ? false : undefined); return null; }

  const features = db.prepare('SELECT id, name FROM goals WHERE epic_id = ?').all(epicId) as { id: string; name: string }[];
  for (const f of features) {
    const pilot = activePilotForGoal(f.id);
    if (!pilot) continue;
    // A pilot the person started by hand is theirs: waited for, never moved.
    note(epicId, ofLightspeed(pilot) ? drive(pilot, f.name) : `Running: ${f.name}`);
    return null;
  }
  const chart = chartOf(e.project_id);
  const epic = chart?.epics.find((x) => x.id === epicId);
  const next = epic?.nextUp;
  if (!next) {
    const left = epic?.features.filter((f) => f.state !== 'delivered') ?? [];
    if (!left.length) { note(epicId, 'Finished: every feature delivered — the epic\'s QA run and the testers\' version follow', false); return null; }
    note(epicId, `Waiting: ${plural(left.length, 'feature')} left, none ready (waiting on another feature or epic)`);
    return null;
  }
  const runAgent = epicRow(epicId)!.run_agent;
  if (!cartridgeExists(runAgent)) { note(epicId, 'Stopped: the planner cartridge no longer exists — start Lightspeed again', false); return null; }
  const intake = lightspeedIntake(next, epicId);
  db.prepare('UPDATE goals SET autonomy = ?, updated_at = ? WHERE id = ?').run(involvementOf(LIGHTSPEED_INVOLVEMENT).goalAutonomy, new Date().toISOString(), next);
  const pilot = createPilotRow({ goalId: next, plannerAgentId: runAgent, intake });
  dispatchPlannerRequest(pilot.id, 'scope');
  note(epicId, `Running: ${features.find((f) => f.id === next)?.name ?? 'the next feature'}`);
  return next;
}

/**
 * Start the epic at Lightspeed. Refuses what "Start epic" refuses. Features with no criteria get them
 * written first, in one request; nothing is built until that is approved.
 */
export function startLightspeed(epicId: string, agentId: string, send: RequestSender = dispatchRequest): { started: string | null; note: string } {
  const e = epicRow(epicId);
  if (!e) throw new RoadmapError('epic not found', 404);
  if (!agentId) throw new RoadmapError('pick the cartridge that plans each feature');
  if (!cartridgeExists(agentId)) throw new RoadmapError('that cartridge no longer exists');
  // Only the project's own cartridges run it — no exceptions (lib/project-agents.ts).
  assertAgentServesProject(agentId, e.project_id);
  const count = (db.prepare('SELECT COUNT(*) AS n FROM goals WHERE epic_id = ?').get(epicId) as { n: number }).n;
  if (!count) throw new RoadmapError('this epic has no features yet — break it into features first');

  const missing = withoutCriteria(e.project_id, epicId);
  const importId = missing.length ? requestCriteria(epicId, agentId, missing, send) : '';
  db.prepare(`INSERT INTO epic_lightspeed (epic_id, import_id, started_at) VALUES (?, ?, ?)
              ON CONFLICT (epic_id) DO UPDATE SET import_id = excluded.import_id, started_at = excluded.started_at`).run(epicId, importId, new Date().toISOString());
  db.prepare('UPDATE epics SET running = 1, run_agent = ? WHERE id = ?').run(agentId, epicId);
  if (importId) {
    note(epicId, `Writing the criteria for ${plural(missing.length, 'feature')} — one request to the planner; you approve them once, then every feature is built`);
    return { started: null, note: epicRow(epicId)!.run_note };
  }
  note(epicId, 'Starting');
  const started = advanceLightspeed(epicId);
  return { started, note: epicRow(epicId)!.run_note };
}
