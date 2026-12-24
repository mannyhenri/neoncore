/**
 * TEST ROUNDS — what testers are asked to do and answer about a feature, and what NeonCore learns
 * from it across testers.
 *
 *   a ROUND      a feature that reached the testers: its newest preview or build made since it was
 *                done (lib/tester/deliveries.ts). A newer delivery OF THAT FEATURE is a new round —
 *                asked again. A round is tested on the newest version that has the feature's code
 *                (`whereToTest`), so it stays open after the next features land, and a tester who has
 *                not answered sees every round still waiting for them.
 *   the BRIEF    per feature: a short intro, the steps to try, and the questions — a yes/no per
 *                outcome (one per acceptance criterion a person can see), how easy it was, and what
 *                was confusing. Written by the project's cartridge in the words of someone USING THE
 *                APP: where to click, what to type, what they should see. The criteria are written
 *                for machines, so none of their wording reaches a tester: while the brief is being
 *                written the tester is told so and asked nothing; if nobody can write it they get a
 *                plain stand-in; a brief that talks like a spec is sent back. The owner can edit it,
 *                and an edit is never overwritten.
 *   ANSWERS      per tester per round (answering again replaces them). A "No" says what happened and
 *                becomes a feedback item about the feature — once — so it joins the normal loop:
 *                classified, grouped, planned.
 *   TRENDS       per question per round, how the testers answered; per issue, how many testers hit it
 *                (one, or several) and — for one — how many others did the same thing without trouble.
 *                The classifier sees those answers and says WHY (defect / usage / unclear): a single
 *                tester's usage issue waits for the owner; a second tester makes it a trend (classify.ts).
 */
import { randomUUID } from 'crypto';
import db from '../../db.js';
import { TesterError, nowIso, getTesterProject, createFeedback, feedbackOfGroup, listTesters, reactionsOf } from './store.js';
import { deliveryForGoal, roundDeliveryForGoal, whereToTest, type Delivery } from './deliveries.js';
import { queueTesterRequest, getTesterRequest } from './classify.js';
import { plannerFor, getGroup } from './groups.js';
import { heldForEpic, epicOfGoal } from './epic-gate.js';
import { AUTH_CURL_HEADER, getServerBaseUrl } from '../server-url.js';
import { promiseChain } from '../promise.js';

export type QuestionKind = 'yes_no' | 'rating' | 'text';
export const QUESTION_KINDS: readonly QuestionKind[] = ['yes_no', 'rating', 'text'];
export interface BriefQuestion { id: string; text: string; kind: QuestionKind; criterionId: string }
export type BriefSource = 'criteria' | 'cartridge' | 'owner';
export interface Brief {
  goalId: string; projectId: string; source: BriefSource; intro: string; steps: string[]; questions: BriefQuestion[];
  requestId: string; error: string; createdAt: string; updatedAt: string;
}
export const BRIEF_FIELDS = ['intro', 'steps', 'questions'] as const;
const MAX_STEPS = 12;
const MAX_QUESTIONS = 12;

const parse = <T>(v: unknown, d: T): T => { try { return v ? JSON.parse(String(v)) as T : d; } catch { return d; } };
const toBrief = (r: Record<string, unknown>): Brief => ({
  goalId: String(r.goal_id), projectId: String(r.project_id), source: String(r.source) as BriefSource, intro: String(r.intro ?? ''),
  steps: parse<string[]>(r.steps, []), questions: parse<BriefQuestion[]>(r.questions, []), requestId: String(r.request_id ?? ''),
  error: String(r.error ?? ''), createdAt: String(r.created_at), updatedAt: String(r.updated_at),
});
export function getBrief(goalId: string): Brief | null {
  const r = db.prepare('SELECT * FROM tester_briefs WHERE goal_id = ?').get(goalId) as Record<string, unknown> | undefined;
  return r ? toBrief(r) : null;
}
function saveBrief(goalId: string, projectId: string, b: { source: BriefSource; intro: string; steps: string[]; questions: BriefQuestion[] }): void {
  const t = nowIso();
  db.prepare(`INSERT INTO tester_briefs (goal_id, project_id, source, intro, steps, questions, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)
              ON CONFLICT(goal_id) DO UPDATE SET source = excluded.source, intro = excluded.intro, steps = excluded.steps, questions = excluded.questions, error = '', updated_at = excluded.updated_at`)
    .run(goalId, projectId, b.source, b.intro, JSON.stringify(b.steps), JSON.stringify(b.questions), t, t);
}

// ── the draft, from the criteria ─────────────────────────────────────────────────────────

interface Crit { id: string; text: string; verify: string }
const goalOf = (goalId: string) => db.prepare('SELECT id, name, description, project_id, acceptance_criteria, promise FROM goals WHERE id = ?').get(goalId) as
  { id: string; name: string; description: string; project_id: string; acceptance_criteria: string; promise: string } | undefined;

/** The promise the feature keeps (lib/promise.ts): what the testers are really asked is whether it came true. */
function promiseLines(goalId: string): string[] {
  const c = promiseChain({ featureId: goalId });
  if (!c.epic && !c.feature) return [];
  return ['', 'The promise it keeps. Ask the testers, in their words, whether THIS came true for them:',
    ...(c.epic ? [`  The epic${c.epicName ? ` "${c.epicName}"` : ''}: ${c.epic}`] : []), ...(c.feature ? [`  This feature: ${c.feature}`] : [])];
}

/** The feature's criteria: its newest pipeline's numbered ones, else the free text, a line each. */
export function criteriaOf(goalId: string): Crit[] {
  const rows = db.prepare(`SELECT criteria FROM goal_pilots WHERE goal_id = ? AND criteria NOT IN ('', '[]') ORDER BY created_at DESC LIMIT 1`).all(goalId) as { criteria: string }[];
  const list = rows.length ? parse<{ id?: string; text?: string; verify?: string }[]>(rows[0].criteria, []) : [];
  if (list.length) return list.filter((c) => c?.text).map((c, i) => ({ id: String(c.id || `AC-${i + 1}`), text: String(c.text), verify: String(c.verify ?? '') }));
  const free = goalOf(goalId)?.acceptance_criteria ?? '';
  return free.split('\n').map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()).filter(Boolean).map((text, i) => ({ id: `AC-${i + 1}`, text, verify: '' }));
}

export const EASE_QUESTION = 'How easy was this to do? (1 = very hard, 5 = very easy)';
export const CONFUSING_QUESTION = 'Was anything confusing, slow, or not what you expected?';
/** What a tester reads while the cartridge writes the brief. */
export const WRITING_NOTE = 'The steps for testing this are being written — they will be here in a few minutes. You can open it and look around meanwhile.';

/**
 * The stand-in, for when nobody can write the brief (no cartridge, or it did not answer). It copies
 * NOTHING from the criteria — "Did the app give the Work agent the skill's instructions with the
 * question?" is a question for an engineer, not for the person trying the app.
 */
export function standInBrief(goalId: string): { intro: string; steps: string[]; questions: BriefQuestion[] } {
  const name = goalOf(goalId)?.name ?? 'this feature';
  return {
    intro: `There is a new version to try: "${name}".`,
    steps: ['Open it with the button above.', 'Use this part of the app the way you normally would, for a few minutes.', 'Note anything that does not work, or that surprises you.'],
    questions: [
      { id: 'q-works', text: 'Did everything you tried work the way you expected?', kind: 'yes_no', criterionId: '' },
      { id: 'q-ease', text: EASE_QUESTION, kind: 'rating', criterionId: '' },
      { id: 'q-confusing', text: CONFUSING_QUESTION, kind: 'text', criterionId: '' },
    ],
  };
}

// ── writing it: the cartridge request ────────────────────────────────────────────────────

export function briefPrompt(requestId: string, goalId: string): string {
  const g = goalOf(goalId);
  const base = getServerBaseUrl();
  const crit = criteriaOf(goalId);
  return [
    `[NeonCore tester brief · test brief request ${requestId}]`,
    `Testers — ordinary people, not developers — are about to try the feature "${g?.name ?? goalId}". Write what they are asked`,
    'to do and to answer. Change NO code and run nothing that changes the repository; you may read the code to know where things are.',
    '',
    'What the feature is for:',
    (g?.description || '(no description)').slice(0, 1500),
    ...promiseLines(goalId),
    '',
    'Its acceptance criteria (written for machines — a brief that copies their wording is sent back):',
    ...crit.map((c) => `  ${c.id}${c.verify === 'command' ? ' (a machine check — not for testers)' : ''}: ${c.text}`),
    '',
    'Write:',
    '1. intro — one or two sentences: what changed, in the words a user would use.',
    `2. steps — up to ${MAX_STEPS} short steps, in order, that make each outcome happen: where to click, what to type (real example values),`,
    '   what to look at. Every step happens in the app\'s own screens: name the button, menu or box as it is written on the screen',
    '   (read the code to get those names right). No jargon, no code, no commands, no file names, no criterion numbers.',
    `3. questions — up to ${MAX_QUESTIONS}. Ask about the OUTCOME the person sees, one "yes_no" per criterion a person can check`,
    '   (set criterionId to it), then a "rating" (how easy it was, 1–5) and a "text" (anything confusing or unexpected).',
    '   Each yes/no must be answerable by looking at the screen: "Did only the picture you searched for stay?", not "Did filtering work?".',
    '   YES MUST MEAN IT WORKED: a "No" is what reports a problem. Never ask "Did X go wrong / disappear / break?" — ask',
    '   "Did X stay / work?" instead. One outcome per question.',
    '',
    `Submit with the neoncore_submit_tester_brief tool: requestId "${requestId}", result {intro, steps: string[], questions: [{text, kind: "yes_no"|"rating"|"text", criterionId?}]}.`,
    `Only these fields are accepted: ${BRIEF_FIELDS.join(', ')}.`,
    `Without the tool: curl -s -X POST ${base}/api/tester/requests/${requestId}/submit ${AUTH_CURL_HEADER} -H 'Content-Type: application/json' -d '{"result": …}'`,
  ].join('\n');
}

const str = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

const SPEC_TALK: [RegExp, string][] = [
  [/\bthe (?:system|application) (?:shall|should|must|will)\b|\bshall\b/i, 'spec wording'],
  [/\bAC-\d+/i, 'a criterion number'],
  [/`/, 'code'],
  [/\b[\w-]+\.(?:tsx?|jsx?|mjs|py|rb|go|rs|json|ya?ml|md|sql|sh|css|html)\b/i, 'a file name'],
  [/\b(?:npm|npx|yarn|pnpm|git|curl|node|python3?|pip) [a-z-]/, 'a command to run'],
];
const wordsOf = (t: string) => t.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
const COPIED_WORDS = 6;

/** Why a brief is not in a tester's words ('' = it is): spec talk, or a run of words copied from a criterion. */
export function specTalk(b: { intro: string; steps: string[]; questions: { text: string }[] }, criteria: readonly { text: string }[]): string {
  const lines = [b.intro, ...b.steps, ...b.questions.map((q) => q.text)];
  for (const line of lines) {
    for (const [re, what] of SPEC_TALK) if (re.test(line)) return `"${line.slice(0, 80)}" has ${what}`;
    const flat = ` ${wordsOf(line).join(' ')} `;
    for (const c of criteria) {
      const w = wordsOf(c.text);
      for (let i = 0; i + COPIED_WORDS <= w.length; i++) {
        if (flat.includes(` ${w.slice(i, i + COPIED_WORDS).join(' ')} `)) return `"${line.slice(0, 80)}" copies a criterion's wording`;
      }
    }
  }
  return '';
}

/** A written or edited brief, checked: only the known fields, real kinds, at least one yes/no about the outcome. */
export function normaliseBrief(raw: unknown, criterionIds: ReadonlySet<string>): { intro: string; steps: string[]; questions: BriefQuestion[] } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new TesterError('the brief must be an object');
  const r = raw as Record<string, unknown>;
  const extra = Object.keys(r).filter((k) => !(BRIEF_FIELDS as readonly string[]).includes(k));
  if (extra.length) throw new TesterError(`fields not accepted here: ${extra.join(', ')}`, 422);
  const steps = (Array.isArray(r.steps) ? r.steps : []).map((s) => str(s, 400)).filter(Boolean).slice(0, MAX_STEPS);
  if (!steps.length) throw new TesterError('at least one step', 422);
  const qs = Array.isArray(r.questions) ? r.questions : [];
  const questions: BriefQuestion[] = [];
  qs.slice(0, MAX_QUESTIONS).forEach((q, i) => {
    const o = (q && typeof q === 'object' ? q : {}) as Record<string, unknown>;
    const text = str(o.text, 300);
    const kind = str(o.kind, 20) as QuestionKind;
    if (!text) throw new TesterError(`question ${i + 1} has no text`, 422);
    if (!QUESTION_KINDS.includes(kind)) throw new TesterError(`question ${i + 1}: kind must be yes_no, rating or text`, 422);
    const cid = str(o.criterionId, 40);
    questions.push({ id: `q${i + 1}`, text, kind, criterionId: criterionIds.has(cid) ? cid : '' });
  });
  if (!questions.some((q) => q.kind === 'yes_no')) throw new TesterError('at least one yes/no question about the outcome', 422);
  return { intro: str(r.intro, 600), steps, questions };
}

function requestBrief(goalId: string, projectId: string): void {
  const agentId = plannerFor(projectId);
  if (!agentId) {
    db.prepare(`UPDATE tester_briefs SET request_id = '', error = ? WHERE goal_id = ?`).run('no cartridge to write the steps for this feature — testers get general ones. Write them here, or start a cartridge and press Rewrite.', goalId);
    return;
  }
  const req = queueTesterRequest({ kind: 'brief', goalId, agentId, prompt: (id) => briefPrompt(id, goalId) });
  db.prepare(`UPDATE tester_briefs SET request_id = ?, error = '' WHERE goal_id = ?`).run(req.id, goalId);
}

/** A brief request failed (classify.ts): say so on the brief; testers get the stand-in. */
export function briefRequestFailed(requestId: string, error: string): void {
  db.prepare('UPDATE tester_briefs SET error = ? WHERE request_id = ?').run(error, requestId);
}

/** The cartridge's brief. Never over the owner's own words. */
export function submitBrief(requestId: string, raw: unknown): { kept: 'cartridge' | 'owner' } {
  const req = getTesterRequest(requestId);
  if (!req || req.kind !== 'brief') throw new TesterError('request not found', 404);
  if (req.status !== 'pending') throw new TesterError(`this request is ${req.status} — it takes no answer now`, 409);
  const b = getBrief(req.goalId);
  if (!b) throw new TesterError('this feature has no brief', 404);
  let value: ReturnType<typeof normaliseBrief>;
  const crit = criteriaOf(req.goalId);
  try { value = normaliseBrief(raw, new Set(crit.map((c) => c.id))); } catch (err) {
    throw new TesterError(`brief not accepted: ${err instanceof Error ? err.message : String(err)}`, 422);
  }
  const spec = specTalk(value, crit);
  if (spec) throw new TesterError(`brief not accepted: ${spec}. Write it in plain words for a person using the app — what to click, what to type, what they should see — and submit again.`, 422);
  db.prepare(`UPDATE tester_requests SET status = 'ready', result = ?, completed_at = ? WHERE id = ?`).run(JSON.stringify(value), nowIso(), requestId);
  if (b.source === 'owner') return { kept: 'owner' };
  saveBrief(req.goalId, b.projectId, { source: 'cartridge', ...value });
  return { kept: 'cartridge' };
}

/** The owner's own brief — kept from then on. */
export function setBriefByOwner(goalId: string, raw: unknown): Brief {
  const g = goalOf(goalId);
  if (!g?.project_id) throw new TesterError('feature not found', 404);
  saveBrief(goalId, g.project_id, { source: 'owner', ...normaliseBrief(raw, new Set(criteriaOf(goalId).map((c) => c.id))) });
  return getBrief(goalId)!;
}

/** Start again: the stand-in, and the cartridge asked to write it. */
export function rewriteBrief(goalId: string): Brief {
  const g = goalOf(goalId);
  if (!g?.project_id) throw new TesterError('feature not found', 404);
  saveBrief(goalId, g.project_id, { source: 'criteria', ...standInBrief(goalId) });
  requestBrief(goalId, g.project_id);
  return getBrief(goalId)!;
}

/** Features delivered to testers that have no brief yet. Every 15 s with the tester engine. */
export function sweepBriefs(): string[] {
  const made: string[] = [];
  const projects = db.prepare('SELECT project_id FROM tester_projects WHERE revoked_at IS NULL').all() as { project_id: string }[];
  for (const { project_id: projectId } of projects) {
    for (const goalId of deliveredFeatures(projectId)) {
      if (getBrief(goalId) || !deliveryForGoal(projectId, goalId)) continue;
      try {
        saveBrief(goalId, projectId, { source: 'criteria', ...standInBrief(goalId) });
        requestBrief(goalId, projectId);
        made.push(goalId);
      } catch (err) { console.warn(`[tester] brief for ${goalId.slice(0, 8)}:`, err instanceof Error ? err.message : err); }
    }
  }
  return made;
}

/**
 * The features testers have something of: their own preview or build, or the one version of their
 * finished epic. Never one whose epic the testers do not have yet (epic-gate.ts) — whatever was
 * made of it earlier, it is tested with the rest of its epic.
 */
function deliveredFeatures(projectId: string): string[] {
  return (db.prepare(`SELECT feature_goal_id AS g FROM tester_previews WHERE project_id = ? AND status IN ('live', 'starting', 'stopped') AND feature_goal_id != ''
                      UNION SELECT feature_goal_id AS g FROM tester_releases WHERE project_id = ? AND status = 'ready' AND feature_goal_id != ''
                      UNION SELECT id AS g FROM goals WHERE project_id = ? AND epic_id != '' AND epic_id IN (
                        SELECT epic_id FROM tester_previews WHERE project_id = ? AND status IN ('live', 'starting', 'stopped')
                        UNION SELECT epic_id FROM tester_releases WHERE project_id = ? AND status = 'ready')`)
    .all(projectId, projectId, projectId, projectId, projectId) as { g: string }[]).map((r) => r.g).filter((g) => !!goalOf(g) && !heldForEpic(g));
}

// ── the tester's round and answers ───────────────────────────────────────────────────────

export interface Answer { value: string; note: string }
export interface TesterRound {
  /** `delivery` is the round (the feature's own delivery, what answers are counted under); `open` is what the tester opens — the newest version with its code. `version` is `open`'s. */
  goalId: string; feature: string;
  /** The epic the feature is part of ('' = none): a tester's page groups its rounds by it. */
  epicId: string; epicName: string; epicOutcome: string;
  /** The feature's promise ('' = none): what the tester should get. */
  promise: string; version: string; deliveryKey: string; delivery: Delivery; open: Delivery;
  /** The cartridge is still writing the brief: nothing to follow or answer yet. */
  writing: boolean;
  intro: string; steps: string[]; questions: BriefQuestion[]; answered: boolean; answers: Record<string, Answer>;
}
/** The stand-in is in place and the cartridge has not answered yet. */
export const briefBeingWritten = (b: Brief): boolean => b.source === 'criteria' && !!b.requestId && getTesterRequest(b.requestId)?.status === 'pending';
const answerRow = (goalId: string, key: string, testerId: string) =>
  db.prepare('SELECT * FROM tester_answers WHERE goal_id = ? AND delivery_key = ? AND tester_id = ?').get(goalId, key, testerId) as Record<string, unknown> | undefined;

export function roundsForTester(projectId: string, testerId: string): TesterRound[] {
  const out: TesterRound[] = [];
  for (const goalId of deliveredFeatures(projectId)) {
    const b = getBrief(goalId);
    const d = b && roundDeliveryForGoal(projectId, goalId);
    const open = d && whereToTest(projectId, d);
    if (!d || !b || !open) continue;
    const row = answerRow(goalId, d.key, testerId);
    const epic = epicOfGoal(goalId);
    const head = { goalId, feature: goalOf(goalId)?.name ?? '', epicId: epic?.id ?? '', epicName: epic?.name ?? '', epicOutcome: epic?.outcome ?? '', promise: goalOf(goalId)?.promise ?? '', version: open.version, deliveryKey: d.key, delivery: d, open };
    if (briefBeingWritten(b)) { out.push({ ...head, writing: true, intro: WRITING_NOTE, steps: [], questions: [], answered: false, answers: {} }); continue; }
    out.push({
      ...head, writing: false,
      intro: b.intro, steps: b.steps, questions: b.questions, answered: !!row, answers: row ? parse<Record<string, Answer>>(row.answers, {}) : {},
    });
  }
  // What is still to answer first; newest first within each.
  return out.sort((a, b) => Number(a.answered) - Number(b.answered) || b.delivery.at.localeCompare(a.delivery.at));
}

/**
 * What this tester was given before and cannot open now: nothing running has its code any more.
 * Listed on their page so the feature does not simply vanish. Newest first.
 */
export function earlierForTester(projectId: string, testerId: string): { goalId: string; feature: string; answered: boolean }[] {
  const out: { goalId: string; feature: string; answered: boolean; at: string }[] = [];
  for (const goalId of deliveredFeatures(projectId)) {
    const b = getBrief(goalId);
    const d = b && roundDeliveryForGoal(projectId, goalId);
    if (!b || !d || whereToTest(projectId, d)) continue;
    out.push({ goalId, feature: goalOf(goalId)?.name ?? '', answered: !!answerRow(goalId, d.key, testerId), at: d.at });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 20).map(({ at: _at, ...r }) => r);
}

const VALUES_YN = new Set(['yes', 'no', 'unsure']);

export function answerRound(projectId: string, testerId: string, goalId: string, body: unknown): { ok: true; reported: number } {
  const b = getBrief(goalId);
  const d = roundDeliveryForGoal(projectId, goalId);
  const open = d && whereToTest(projectId, d);
  if (!b || b.projectId !== projectId || !d || !open) throw new TesterError('there is nothing to test for this feature right now', 404);
  const o = (body && typeof body === 'object' ? body : {}) as { deliveryKey?: unknown; answers?: unknown };
  if (o.deliveryKey !== d.key) throw new TesterError('there is a newer version to test — reload the page for this round', 409);
  if (briefBeingWritten(b)) throw new TesterError('the steps for this are still being written — try again in a few minutes', 409);
  const raw = (o.answers && typeof o.answers === 'object' && !Array.isArray(o.answers) ? o.answers : {}) as Record<string, unknown>;
  const byId = new Map(b.questions.map((q) => [q.id, q]));
  const answers: Record<string, Answer> = {};
  for (const [id, a] of Object.entries(raw)) {
    const q = byId.get(id);
    if (!q) throw new TesterError(`unknown question ${id}`);
    const x = (a && typeof a === 'object' ? a : { value: a }) as { value?: unknown; note?: unknown };
    const value = String(x.value ?? '').trim().toLowerCase();
    const note = str(x.note, 2000);
    if (q.kind === 'yes_no') {
      if (!VALUES_YN.has(value)) throw new TesterError(`"${q.text}" — answer yes, no or not sure`);
      if (value === 'no' && !note) throw new TesterError(`"${q.text}" — you said no: say what happened`);
    } else if (q.kind === 'rating') {
      if (value && !/^[1-5]$/.test(value)) throw new TesterError(`"${q.text}" — rate it from 1 to 5`);
    }
    answers[id] = { value: q.kind === 'text' ? str(x.value, 2000) : value, note };
  }
  const t = nowIso();
  db.prepare(`INSERT INTO tester_answers (id, project_id, goal_id, delivery_key, version, tester_id, answers, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)
              ON CONFLICT(goal_id, delivery_key, tester_id) DO UPDATE SET answers = excluded.answers, updated_at = excluded.updated_at`)
    .run(randomUUID(), projectId, goalId, d.key, open.version, testerId, JSON.stringify(answers), t, t);

  // A "No" is an issue: it joins the normal loop as feedback about this feature — once per tester, round and question.
  let reported = 0;
  const feature = goalOf(goalId)?.name ?? 'the feature';
  for (const [id, a] of Object.entries(answers)) {
    const q = byId.get(id)!;
    if (q.kind !== 'yes_no' || a.value !== 'no') continue;
    const sq = `${d.key}:${id}`;
    if (db.prepare('SELECT 1 FROM tester_feedback WHERE tester_id = ? AND source_question = ?').get(testerId, sq)) continue;
    const f = createFeedback(projectId, testerId, { note: `While testing "${feature}" (${open.version}): ${q.text} — No. ${a.note}`, feature: goalId, build: open.version });
    db.prepare('UPDATE tester_feedback SET source_question = ? WHERE id = ?').run(sq, f.id);
    reported++;
  }
  return { ok: true, reported };
}

// ── trends ───────────────────────────────────────────────────────────────────────────────

export interface QuestionSummary {
  id: string; text: string; kind: QuestionKind; yes: number; no: number; unsure: number; average: number | null;
  /** What each tester said (for "no", "not sure", ratings and text) — the owner's view only. */
  said: { tester: string; value: string; note: string }[];
}
export interface RoundSummary { deliveryKey: string; version: string; current: boolean; testers: number; questions: QuestionSummary[] }

export function roundSummary(goalId: string): { goalId: string; rounds: RoundSummary[] } {
  const b = getBrief(goalId);
  if (!b) return { goalId, rounds: [] };
  const names = new Map(listTesters(b.projectId).map((t) => [t.id, t.name]));
  const round = roundDeliveryForGoal(b.projectId, goalId);
  const current = round && whereToTest(b.projectId, round) ? round : null;
  const rows = db.prepare('SELECT * FROM tester_answers WHERE goal_id = ? ORDER BY created_at').all(goalId) as Record<string, unknown>[];
  const keys = [...new Set(rows.map((r) => String(r.delivery_key)))];
  if (current && !keys.includes(current.key)) keys.push(current.key);
  // The round being tested now first, then the earlier ones, newest first.
  const firstAt = (k: string) => (k === current?.key ? '\uffff' : String(rows.find((r) => r.delivery_key === k)?.created_at ?? ''));
  keys.sort((a, c) => (firstAt(a) < firstAt(c) ? 1 : firstAt(a) > firstAt(c) ? -1 : 0));
  return {
    goalId,
    rounds: keys.map((k) => {
      const its = rows.filter((r) => r.delivery_key === k);
      const version = k === current?.key ? current.version : String(its[0]?.version ?? '');
      const parsed = its.map((r) => ({ tester: names.get(String(r.tester_id)) ?? 'A tester', a: parse<Record<string, Answer>>(r.answers, {}) }));
      return {
        deliveryKey: k, version, current: k === current?.key, testers: its.length,
        questions: b.questions.map((q) => {
          const vals = parsed.map((p) => ({ tester: p.tester, ...(p.a[q.id] ?? { value: '', note: '' }) })).filter((v) => v.value || v.note);
          const ratings = q.kind === 'rating' ? vals.map((v) => Number(v.value)).filter((x) => x >= 1 && x <= 5) : [];
          return {
            id: q.id, text: q.text, kind: q.kind,
            yes: vals.filter((v) => v.value === 'yes').length, no: vals.filter((v) => v.value === 'no').length, unsure: vals.filter((v) => v.value === 'unsure').length,
            average: ratings.length ? Math.round((ratings.reduce((s, x) => s + x, 0) / ratings.length) * 10) / 10 : null,
            said: vals.filter((v) => q.kind !== 'yes_no' || v.value !== 'yes').map((v) => ({ tester: v.tester, value: v.value, note: v.note })),
          };
        }),
      };
    }),
  };
}

export interface Reach {
  /** Testers who hit it: who reported it, and who said "Me too" (lib/tester/confirm.ts). */
  testers: number; spread: 'single' | 'several';
  /** Of the other testers who answered the same round, how many did it fine. */
  othersFine: number; answered: number;
  /** Testers who looked at it and said "Didn't experience this". */
  worksFor: number;
}

/** How many testers hit an issue — and, when one did, how many others did the same thing fine. */
export function groupReach(groupId: string): Reach {
  const g = getGroup(groupId);
  const items = g ? feedbackOfGroup(groupId) : [];
  const who = new Set(items.map((f) => f.testerId || `anon:${f.id}`));
  const words = reactionsOf(groupId);
  for (const c of words) if (c.verdict === 'same') who.add(c.testerId);
  const worksFor = words.filter((c) => c.verdict === 'works' && !who.has(c.testerId)).length;
  const testers = who.size;
  let othersFine = 0; let answered = 0;
  const goalId = g?.sourceFeature || items.find((f) => f.feature)?.feature || '';
  if (goalId) {
    const fromQ = items.map((f) => (db.prepare('SELECT source_question FROM tester_feedback WHERE id = ?').get(f.id) as { source_question?: string } | undefined)?.source_question ?? '').find(Boolean) ?? '';
    const [kind, id, qid] = fromQ ? fromQ.split(':') : [];
    const key = fromQ ? `${kind}:${id}` : latestRoundKey(goalId);
    const rows = key ? db.prepare('SELECT tester_id, answers FROM tester_answers WHERE goal_id = ? AND delivery_key = ?').all(goalId, key) as { tester_id: string; answers: string }[] : [];
    const others = rows.filter((r) => !who.has(r.tester_id));
    answered = others.length;
    othersFine = others.filter((r) => {
      const a = parse<Record<string, Answer>>(r.answers, {});
      if (qid) return a[qid]?.value === 'yes';
      const yn = Object.values(a).filter((x) => VALUES_YN.has(x.value));
      return yn.length > 0 && yn.every((x) => x.value === 'yes');
    }).length;
  }
  return { testers, spread: testers >= 2 ? 'several' : 'single', othersFine, answered, worksFor };
}

function latestRoundKey(goalId: string): string {
  return (db.prepare('SELECT delivery_key FROM tester_answers WHERE goal_id = ? ORDER BY created_at DESC LIMIT 1').get(goalId) as { delivery_key?: string } | undefined)?.delivery_key ?? '';
}

/** For the classifier: what the other testers answered about this feature's questions, newest round. */
export function answersForPrompt(goalId: string): string {
  const s = roundSummary(goalId).rounds.find((r) => r.testers > 0);
  if (!s) return '';
  return [
    `${s.testers} tester${s.testers === 1 ? '' : 's'} answered this feature's test questions (version ${s.version}):`,
    ...s.questions.filter((q) => q.kind === 'yes_no').map((q) => `   - ${q.text} — ${q.yes} yes, ${q.no} no, ${q.unsure} not sure`),
    ...s.questions.filter((q) => q.kind === 'rating' && q.average !== null).map((q) => `   - ${q.text} — average ${q.average}`),
  ].join('\n');
}

/** The owner's view of every round in the project. */
export function roundsView(projectId: string) {
  if (!getTesterProject(projectId)) return [];
  return (db.prepare('SELECT goal_id FROM tester_briefs WHERE project_id = ? ORDER BY updated_at DESC').all(projectId) as { goal_id: string }[]).map(({ goal_id: goalId }) => {
    const b = getBrief(goalId)!;
    return { feature: goalOf(goalId)?.name ?? '', brief: b, writing: briefBeingWritten(b), ...roundSummary(goalId) };
  });
}
