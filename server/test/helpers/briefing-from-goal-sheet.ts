/**
 * Shared by the acceptance tests of "Mission Briefing under a goal plans from the whole goal sheet and
 * the research" (briefing-from-goal-sheet).
 *
 * THE CONTRACT these tests pin (server/src/lib/briefing.ts, lib/project-import.ts, lib/roadmap.ts):
 *
 * 1. A briefing on a project that serves a goal (projects.objective_id, set by attachProject) is sent a
 *    prompt carrying the goal's name, promise, measure, its why in full and its whole sheet (objectives.doc),
 *    and the newest READY scout report of each kind for the goal (objective_reports): market and
 *    competition, with its summary, findings, open lane and recommendation. A kind with no ready report
 *    is named in the prompt as '<kind>: not researched'.
 * 2. When the vision of such a briefing is stored (submitBriefing with a vision, saveVision), every
 *    bullet of the goal's '## Not this' that its '## Non-goals' lacks is added there, and every
 *    '<kind>: not researched' its '## Open questions' lacks is added there.
 * 3. startBriefing on such a project accepts an empty idea: the idea stored is the goal's name.
 * 4. The plan prompt (planFromBriefing) carries the same goal sheet and reports and asks for "answers"
 *    on each epic. A plan for such a project (submitImport) is refused when an epic has no answers, the
 *    refusal naming the epic; the answers line is kept on the proposal's epic, on the epic once the plan
 *    is applied, and on the roadmap's epic (chartOf: epic.answers).
 *
 * The cartridge is played by the test: every prompt the briefing sends is caught here.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import db from '../../src/db.ts';
import { installStubIO } from './stub-io.ts';
import { setBriefingSender, startBriefing, submitBriefing, getBriefing } from '../../src/lib/briefing.ts';
import { createObjective, attachProject } from '../../src/lib/objectives.ts';

installStubIO();
export const sent: { agentId: string; prompt: string }[] = [];
setBriefingSender((agentId, prompt) => { sent.push({ agentId, prompt }); return { ok: true, queued: false }; });
export const lastPrompt = (): string => { assert.ok(sent.length, 'a prompt was sent'); return sent[sent.length - 1].prompt; };

export const GOAL_NAME = 'Cut our own delivery score by 30%';
export const PROMISE = 'Teams can see what each release did, without asking anyone.';
export const MEASURE = 'Median delivery score as a percent of its baseline';
/** A why longer than 300 characters: its end must reach the prompt. */
export const WHY = `Only a fifth of teams measure AI work against outcomes today. ${'Showing a measured improvement on our own epics first is the evidence everything after it rests on. '.repeat(4)}END-OF-THE-WHY`;
export const NOT_THIS = ['not our own coding agent', 'no hosted service'];
export const RISK = 'RISK-LINE: the baseline is read from too few epics';
export const OPEN = 'OPEN-LINE: which team reads the score first';
export const SHEET = [
  `# ${GOAL_NAME}`, '', '## Why now', 'Outcome measurement is where the tools are moving.', '',
  '## The measure', 'Read on the Roadmap, as a percent of the baseline.', '',
  '## Not this', ...NOT_THIS.map((l) => `- ${l}`), '',
  '## Risks', `- ${RISK}`, '', '## Open questions', `- ${OPEN}`, '',
].join('\n');

export const MARKET_SUMMARY = 'MARKET-SUMMARY: teams pay for proof that a release worked';
export const OPEN_LANE = 'outcome-measured releases';
export const OLD_LANE = 'old lane';

let n = 0;
/** The goal, with its sheet. */
export function goal(over: Record<string, unknown> = {}): string {
  return createObjective({ name: GOAL_NAME, why: WHY, promise: PROMISE, measure: MEASURE, unit: '%', targetValue: 70, targetDate: '2027-01-30', doc: SHEET, ...over }).id;
}
/** A project with no repo; serving `objectiveId` when one is given. */
export function project(objectiveId = ''): string {
  const id = `bfgs-${++n}`;
  const iso = new Date().toISOString();
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, created_at, updated_at) VALUES (?, NULL, ?, 'A product idea', '', '#fff', ?, ?)`)
    .run(id, `Product ${n}`, iso, iso);
  if (objectiveId) attachProject(objectiveId, id, 'all');
  return id;
}

/** A scout report of the goal, filed at `createdAt` with `status`. */
export function report(objectiveId: string, kind: 'market' | 'competition', body: Record<string, unknown>, createdAt: string, status: 'ready' | 'researching' | 'failed' = 'ready'): string {
  const id = randomUUID();
  db.prepare(`INSERT INTO objective_reports (id, objective_id, briefing_id, kind, agent_id, status, message, report, created_at, updated_at) VALUES (?, ?, '', ?, 'scout-1', ?, '', ?, ?, ?)`)
    .run(id, objectiveId, kind, status, status === 'ready' ? JSON.stringify(body) : '', createdAt, createdAt);
  return id;
}
const finding = (text: string) => ({ value: '', text, source: 'https://example.com/report', readOn: '2026-11-20', verified: true });
export const MARKET_BODY = {
  summary: MARKET_SUMMARY, sectorSize: null, growth: null,
  signals: [finding('MARKET-SIGNAL: buyers ask for outcome reports')], hazards: [finding('MARKET-HAZARD: vendors bundle dashboards for free')],
  openLanes: [finding('MARKET-LANE: release outcome dashboards')], contacts: [], openLane: '',
  recommendation: 'MARKET-RECOMMENDATION: lead with the score', sourced: { with: 3, total: 3 },
};
export const competitionBody = (openLane: string) => ({
  summary: `COMPETITION-SUMMARY: three contacts, lane ${openLane}`, sectorSize: null, growth: null, signals: [], hazards: [], openLanes: [],
  contacts: [{ name: 'Kiro', class: 'direct', strongAt: 'specs', gap: 'no outcome measure', price: '$20', source: 'https://example.com/kiro', readOn: '2026-11-20', verified: true }],
  openLane, recommendation: 'COMPETITION-RECOMMENDATION: own the outcome lane', sourced: { with: 1, total: 1 },
});
/** Both reports ready; an older competition report says the old lane. */
export function bothReports(objectiveId: string): void {
  report(objectiveId, 'competition', competitionBody(OLD_LANE), '2026-11-01T00:00:00.000Z');
  report(objectiveId, 'market', MARKET_BODY, '2026-11-10T00:00:00.000Z');
  report(objectiveId, 'competition', competitionBody(OPEN_LANE), '2026-11-12T00:00:00.000Z');
}

/** A briefing started on the project; the prompt it sent. */
export function start(projectId: string, idea = 'An app that shows what each release did for the goal'): { id: string; prompt: string } {
  const before = sent.length;
  const { briefing } = startBriefing(projectId, 'captain-1', idea);
  assert.ok(sent.length > before, 'the briefing prompt was sent');
  return { id: briefing.id, prompt: lastPrompt() };
}

/** A vision the captain writes, with the sections given (Markdown bodies), always with its promise. */
export function vision(sections: Record<string, string>): string {
  return [
    '# Release outcomes — Vision', '', '## The promise', 'A team lead can see what each release did for the goal, without asking anyone.', '',
    '## Problem', 'Nobody can say which release moved the number.', '', '## Users', 'Team leads.', '',
    ...Object.entries(sections).flatMap(([h, body]) => [`## ${h}`, body, '']),
    '## Success metrics', 'The score reads 70% of its baseline.',
  ].join('\n');
}
/** The captain submits the vision; the vision as stored. */
export function submitVision(briefingId: string, doc: string): string {
  submitBriefing(briefingId, { message: 'The vision', vision: doc });
  return getBriefing(briefingId)!.visionDoc;
}
/** The body of one '## <heading>' section of a Markdown document; null when it has none. */
export function section(doc: string, heading: string): string | null {
  const lines = doc.split('\n');
  const at = lines.findIndex((l) => l.trim().toLowerCase() === `## ${heading}`.toLowerCase());
  if (at < 0) return null;
  const end = lines.findIndex((l, i) => i > at && /^##\s/.test(l));
  return lines.slice(at + 1, end < 0 ? undefined : end).join('\n');
}
/** How many times `text` appears in `body`, ignoring case. */
export const count = (body: string, text: string): number => body.toLowerCase().split(text.toLowerCase()).length - 1;
