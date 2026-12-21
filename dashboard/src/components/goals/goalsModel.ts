/**
 * What the Goals screens read off a goal. Pure, so it is tested without a screen.
 *
 * NEVER INVENT PROGRESS (docs/DESIGN.md): a goal's bar lights only for movement someone measured.
 * A goal with no check-in has no lit cell, however many features shipped for it.
 */
import type { Objective, ObjectiveCard, ObjectiveMoving, ObjectiveSheet } from '../../types';

type Measured = Pick<Objective, 'unit' | 'startValue' | 'targetValue' | 'currentValue'>;

/** A measured value with its unit: "$" and other one-character signs lead, words follow. */
export function formatValue(value: number | null | undefined, unit = ''): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  const n = Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);
  const u = unit.trim();
  if (!u) return n;
  if (u === '%') return `${n}%`;
  return /^[^\w\s]$/.test(u) ? `${u}${n}` : `${n} ${u}`;
}

/** How many of `cells` are lit: the share of the way from start to target that was MEASURED. */
export function cellsLit(o: Measured, cells = 12): number {
  if (o.currentValue === null || o.startValue === null || o.targetValue === null || o.targetValue === o.startValue) return 0;
  const share = (o.currentValue - o.startValue) / (o.targetValue - o.startValue);
  return Math.round(Math.max(0, Math.min(1, share)) * cells);
}

/** "0.5 of 1.5 gained": how far the number has come, in its own unit. Empty until it was measured. */
export function gainedLine(o: Measured): string {
  if (o.currentValue === null || o.startValue === null || o.targetValue === null) return '';
  const span = Math.abs(o.targetValue - o.startValue);
  const gained = Math.abs(o.currentValue - o.startValue);
  const towards = (o.targetValue >= o.startValue) === (o.currentValue >= o.startValue);
  const r = (n: number) => String(Math.round(n * 100) / 100);
  return towards ? `${r(Math.min(gained, span))} of ${r(span)} gained` : `${r(gained)} the wrong way`;
}

export const MOVING_LABEL: Record<ObjectiveMoving, string> = { up: 'Moving', flat: 'Not moving', down: 'Moving the wrong way', unknown: 'Not measured yet' };

/** A date as the deck says it: "14 Mar 2027". The raw string when it is not a date. */
export function formatDay(iso: string): string {
  if (!iso) return '';
  const t = Date.parse(iso.length <= 10 ? `${iso}T12:00:00Z` : iso);
  if (Number.isNaN(t)) return iso;
  return new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export const formatUsd = (usd: number): string => (usd >= 1000 ? `$${(usd / 1000).toFixed(1)}K` : `$${Math.round(usd)}`);

export interface DeckGauges { goals: number; onCourse: number; features: number; delivered: number; spentUsd: number; needYou: number }

/** The deck's three readings, over the goals still being pursued or reached (dropped ones are left out). */
export function deckGauges(cards: readonly ObjectiveCard[]): DeckGauges {
  const live = cards.filter((c) => c.status !== 'dropped');
  return {
    goals: live.length,
    // On course: reached, or measured and moving the right way, and not past its date.
    onCourse: live.filter((c) => c.status === 'reached' || (c.moving === 'up' && !c.late)).length,
    features: live.reduce((n, c) => n + (c.features?.total ?? 0), 0),
    delivered: live.reduce((n, c) => n + (c.features?.delivered ?? 0), 0),
    spentUsd: live.reduce((n, c) => n + (c.costUsd ?? 0), 0),
    needYou: live.reduce((n, c) => n + (c.needs ?? 0), 0),
  };
}

export type GoalsCaptainAnim = 'call' | 'celebrate' | 'brief' | 'worry' | 'log' | 'idle';

/**
 * The captain on the Goals deck, most urgent first:
 *   call       a goal needs you (a number to check in, or shipped and not moved), or his briefing has questions
 *   brief      a goal briefing is under way
 *   celebrate  the goal on screen is reached
 *   worry      a goal is past its date, or its number moves the wrong way
 *   log        goals are being pursued
 *   idle       there is no goal yet
 */
export function goalsCaptainAnim(s: { needYou: number; briefing?: 'questions' | 'open' | null; reached?: boolean; late?: boolean; wrongWay?: boolean; goals: number }): GoalsCaptainAnim {
  if (s.briefing === 'questions' || s.needYou > 0) return 'call';
  if (s.briefing === 'open') return 'brief';
  if (s.reached) return 'celebrate';
  if (s.late || s.wrongWay) return 'worry';
  return s.goals > 0 ? 'log' : 'idle';
}

/** The five parts of a goal sheet, in the order the briefing agrees them. */
export const SHEET_PARTS = ['Outcome', 'Why', 'Measure', 'Start · target', 'Owner · date'] as const;

/** Which of the five parts a sheet (or a goal) has. */
export function sheetParts(s: Partial<ObjectiveSheet> | null | undefined): boolean[] {
  const has = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
  const num = (v: unknown) => typeof v === 'number' && !Number.isNaN(v);
  return [has(s?.name), has(s?.why), has(s?.measure), num(s?.startValue) && num(s?.targetValue), has(s?.owner) && has(s?.targetDate)];
}

/** A number typed into a field: null when it is blank or not a number. */
export function parseNumber(raw: string): number | null {
  const t = raw.trim().replace(/,/g, '');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** The briefing topics the captain asks about (server lib/objectives.ts OBJECTIVE_TOPICS). */
export const TOPIC_LABEL: Record<string, string> = {
  outcome: 'The outcome', 'why-now': 'Why now', measure: 'The measure', baseline: 'Where it starts',
  target: 'Where it must get to', date: 'By when', owner: 'Owner', 'non-goals': 'Not this', other: 'Also',
};

/** Which topics make each of the five sheet parts, in SHEET_PARTS order. */
const PART_TOPICS: readonly (readonly string[])[] = [['outcome'], ['why-now'], ['measure'], ['baseline', 'target'], ['owner', 'date']];

interface Round { questions: { id: string; topic: string }[]; answers: Record<string, { value: string; delegated: boolean }> }

/**
 * The goal sheet "taking shape" during the interview: what was said for each of the five parts, read
 * from the answers given so far. A part is agreed once every topic it needs has an answer (typed, or
 * left to the captain). Once the captain has written the sheet, the sheet itself is what counts.
 */
export function sheetTakingShape(rounds: readonly Round[], sheet?: Partial<ObjectiveSheet> | null): { part: string; agreed: boolean; said: string }[] {
  if (sheet) {
    const has = sheetParts(sheet);
    const said = [sheet.name ?? '', sheet.why ?? '', sheet.measure ?? '',
      has[3] ? `${formatValue(sheet.startValue, sheet.unit)} to ${formatValue(sheet.targetValue, sheet.unit)}` : '',
      [sheet.owner, sheet.targetDate ? formatDay(sheet.targetDate) : ''].filter(Boolean).join(' · ')];
    return SHEET_PARTS.map((part, i) => ({ part, agreed: has[i], said: said[i] }));
  }
  const byTopic = new Map<string, string>();
  for (const r of rounds) for (const q of r.questions) {
    const a = r.answers?.[q.id];
    if (!a) continue;
    if (a.delegated) byTopic.set(q.topic, 'Left to the captain');
    else if (a.value?.trim()) byTopic.set(q.topic, a.value.trim());
  }
  return SHEET_PARTS.map((part, i) => {
    const topics = PART_TOPICS[i];
    return { part, agreed: topics.every((t) => byTopic.has(t)), said: topics.map((t) => byTopic.get(t)).filter(Boolean).join(' · ') };
  });
}

/** Where each kind of research stands for a briefing or a goal: the newest report on file, a scout still out, the last failure. */
export interface KindResearch<R> { kind: 'market' | 'competition'; ready: R | null; out: R | null; failed: R | null }
export function researchStatus<R extends { kind: string; status: string; report: unknown }>(reports: readonly R[]): KindResearch<R>[] {
  return (['market', 'competition'] as const).map((kind) => {
    const mine = reports.filter((r) => r.kind === kind);
    const ready = mine.find((r) => r.status === 'ready' && r.report) ?? null;
    return { kind, ready, out: mine.find((r) => r.status === 'researching') ?? null, failed: ready ? null : mine.find((r) => r.status === 'failed') ?? null };
  });
}
/**
 * Round 1 of a NEW goal sets the outcome and nothing else (server: lib/objectives.ts isOutcomeRound):
 * the scouts go out on the answer, and the rest of the interview is asked with their findings.
 */
export function isOutcomeRound(b: { objectiveId: string; writeNow: boolean; rounds: { answers: Record<string, unknown> }[] } | null | undefined, research: readonly { ready: unknown }[]): boolean {
  if (!b || b.objectiveId || b.writeNow) return false;
  return !b.rounds.some((r) => Object.keys(r.answers).length > 0) && research.some((k) => !k.ready);
}

/** The step of the briefing a status stands for: 0 Outcome, 1 Research, 2 Interview, 3 Goal sheet, 4 Commit, 5 Projects. */
export const BRIEFING_STEPS = ['Outcome', 'Research', 'Interview', 'Goal sheet', 'Commit', 'Projects'] as const;
export function briefingStep(status: string | null | undefined, outcomeRound = false): number {
  if (!status || status === 'cancelled') return 0;
  if (status === 'researching') return 1;
  if (status === 'asking' || status === 'answering' || status === 'failed') return outcomeRound ? 0 : 2;
  if (status === 'sheet') return 3;
  return 5;
}
