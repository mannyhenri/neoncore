/**
 * THE PROMISE — the "why", asked at every level and carried down (2.2.4).
 *
 * "1,000 songs in your pocket" is a promise. "A 5GB drive" is the spec behind it. NeonCore asked what
 * was being built at every level (a goal's measure, a vision, an epic's outcome, a feature's summary)
 * and never who gets what. Without that, a feature can pass every criterion and still be for nobody.
 *
 *   goal      objectives.promise   — next to the business measure: the measure says the business got
 *                                    there, the promise says what somebody got
 *   project   projects.promise     — the "## The promise" section of its vision document
 *   epic      epics.outcome        — the epic's outcome IS its promise, written against the two above
 *   feature   goals.promise        — written against its epic's
 *
 * The rule is one text (PROMISE_RULE) so every prompt says it the same way, and one check
 * (promiseProblem) so a spec handed in as a promise is sent back wherever a cartridge writes one.
 * The check is narrow on purpose: it catches what is plainly a task ("Add …") or a spec ("5GB"), and
 * leaves judgement to the cartridge the rule is addressed to.
 *
 * The chain (promiseChain / promiseBlock) is what rides down: the planner of a feature reads the
 * promises above it, the cartridge that builds it reads all four, a tester reads the last two.
 */
import db from '../db.js';
import { ensureLinks, getObjective, servingOf } from './objective-link.js';

export const PROMISE_LABEL = 'The promise';
export const PROMISE_ASK = 'who gets what, said the way they would say it';
export const MAX_PROMISE_CHARS = 300;

/** The same lines in every prompt that asks for a promise. */
export const PROMISE_RULE: string[] = [
  'THE PROMISE is one sentence from the side of the person who gets it: who they are, and what they can now do or no longer',
  'have to put up with, in the words they would use themselves.',
  'A promise that names a capability, a component or a spec is NOT an answer: "1,000 songs in your pocket" is a promise,',
  '"a 5GB drive" is the spec behind it. "Add an export endpoint" is a task; "The accountant gets the month\'s numbers in one',
  'click" is the promise it keeps.',
  'If what you were given reads like a spec, do not copy it: ask who gets what, or rewrite it from their side and say you did.',
];

const BUILD_VERB = /^(add|adds|adding|implement|build|create|support|integrate|refactor|migrate|enable|introduce|set ?up|develop|expose|upgrade|install|configure|wire)\b/i;
const SPEC_UNIT = /\b\d+(?:[.,]\d+)?\s?(?:gb|mb|kb|tb|ms|px|fps|mhz|ghz|mah|kbps|mbps|rpm)\b/i;

/** Why a text is not a promise ('' = nothing plainly wrong). Empty text is not judged here. */
export function promiseProblem(text: unknown): string {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  const verb = t.match(BUILD_VERB);
  if (verb) return `it starts with what gets built ("${verb[0]} …"), not with who gets what`;
  const unit = t.match(SPEC_UNIT);
  if (unit) return `it is a spec ("${unit[0]}"), not what somebody gets`;
  return '';
}

/** What goes back to a cartridge whose promise is missing or is a spec ('' = accepted). */
export function promiseRejection(text: unknown, of: string): string {
  const t = String(text ?? '').trim();
  if (!t) return `${of} needs a promise: ${PROMISE_ASK}, in one sentence ("1,000 songs in your pocket", not "a 5GB drive")`;
  const problem = promiseProblem(t);
  return problem ? `the promise of ${of} is not a promise: ${problem}. Say ${PROMISE_ASK} ("1,000 songs in your pocket", not "a 5GB drive")` : '';
}

export const cleanPromise = (v: unknown): string => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_PROMISE_CHARS);

// ── the project's ─────────────────────────────────────────────────────────────

/** The "## The promise" section of a vision document ('' = it has none). */
export function promiseSection(doc: unknown): string {
  const m = String(doc ?? '').match(/^##\s+the promise\s*$([\s\S]*?)(?=^#{1,2}\s|(?![\s\S]))/im);
  return m ? cleanPromise(m[1].replace(/^[>\-*\s]+/, '')) : '';
}

const has = (table: string, column: string): boolean =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column);

/** A project's promise: what was typed or planned, else the one in its latest vision document. */
export function projectPromise(projectId: string): string {
  if (!projectId) return '';
  ensureLinks();
  const own = String((db.prepare('SELECT promise FROM projects WHERE id = ?').get(projectId) as { promise?: string } | undefined)?.promise || '').trim();
  if (own) return own;
  if (!has('briefings', 'vision_doc')) return '';
  const b = db.prepare(`SELECT vision_doc FROM briefings WHERE project_id = ? AND vision_doc != '' AND status != 'cancelled' ORDER BY created_at DESC, rowid DESC LIMIT 1`)
    .get(projectId) as { vision_doc?: string } | undefined;
  return promiseSection(b?.vision_doc);
}

export function setProjectPromise(projectId: string, promise: unknown): void {
  ensureLinks();
  db.prepare('UPDATE projects SET promise = ?, updated_at = ? WHERE id = ?').run(cleanPromise(promise), new Date().toISOString(), projectId);
}

// ── the chain ─────────────────────────────────────────────────────────────────

export interface PromiseChain {
  /** The goal the work serves ('' = it serves none, or the goal has no promise yet). */
  goal: string; goalName: string;
  project: string;
  epic: string; epicName: string;
  feature: string;
}

/** The promises above (and of) a project, an epic or a feature. A goal the epic or feature does not serve is left out. */
export function promiseChain(about: { projectId?: string; epicId?: string; featureId?: string }): PromiseChain {
  const out: PromiseChain = { goal: '', goalName: '', project: '', epic: '', epicName: '', feature: '' };
  let projectId = about.projectId || '';
  let epicId = about.epicId || '';
  if (about.featureId) {
    const f = db.prepare('SELECT * FROM goals WHERE id = ?').get(about.featureId) as { project_id?: string; epic_id?: string; promise?: string } | undefined;
    if (!f) return out;
    projectId = f.project_id || projectId;
    epicId = f.epic_id || '';
    out.feature = String(f.promise || '').trim();
  }
  if (epicId && has('epics', 'outcome')) {
    const e = db.prepare('SELECT project_id, name, outcome FROM epics WHERE id = ?').get(epicId) as { project_id: string; name: string; outcome: string } | undefined;
    if (e) { out.epic = String(e.outcome || '').trim(); out.epicName = e.name; projectId = projectId || e.project_id; }
  }
  if (!projectId) return out;
  out.project = projectPromise(projectId);
  const serving = servingOf(projectId);
  const serves = about.featureId ? serving.features[about.featureId] : epicId ? serving.epics[epicId] : !!serving.objective;
  const o = serves && serving.objective ? getObjective(serving.objective.id) : null;
  if (o && o.status !== 'dropped') { out.goal = (o.promise || '').trim(); out.goalName = o.name; }
  return out;
}

/**
 * The chain as the lines that ride along with a prompt. `own` names the level being worked on, so
 * the block reads "the promise this keeps"; '' when no level has one.
 */
export function promiseBlock(c: PromiseChain, own: 'project' | 'epic' | 'feature' | 'none' = 'none'): string {
  const lines = [
    c.goal ? `  The goal${c.goalName ? ` "${c.goalName.replace(/\s+/g, ' ').slice(0, 120)}"` : ''}: ${c.goal}` : '',
    c.project ? `  The product${own === 'project' ? ' (this one)' : ''}: ${c.project}` : '',
    c.epic ? `  The epic${c.epicName ? ` "${c.epicName}"` : ''}${own === 'epic' ? ' (this one)' : ''}: ${c.epic}` : '',
    c.feature ? `  This feature: ${c.feature}` : '',
  ].filter(Boolean);
  if (!lines.length) return '';
  return ['THE PROMISE THIS WORK KEEPS (who gets what, in their words). Each level keeps the one above it; when a choice is open, make the one that keeps it:', ...lines].join('\n');
}
