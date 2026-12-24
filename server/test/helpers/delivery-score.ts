/**
 * Shared by the acceptance tests of "The delivery score: days per accepted epic" (delivery-score).
 *
 * THE CONTRACT these tests pin.
 *
 * 1. On the roadmap data (lib/roadmap.ts chartOf), beside the epic's clock and its first-time share,
 *    every epic carries
 *
 *      score: null                          it is not accepted, or has no feature: no score
 *           | { value: number | null        days / (first-time count / feature count), to one decimal;
 *                                           null when none of its features was first-time
 *               allSentBack: boolean        true = no finite score: it reads "all sent back"
 *               estimated: boolean }        its outcome time is the clock's estimate
 *
 *    and the chart carries  deliveryScore: the reading (below) of the default period.
 *
 * 2. A module server/src/lib/delivery-score.ts exporting
 *
 *      deliveryReading(projectId, period?: { from?: string; to?: string }): Reading
 *      resetBaseline(projectId): void       a person resets the baseline
 *      deliveryCsv(projectId, period?): string
 *
 *      Reading {
 *        from: string, to: string           the period, YYYY-MM-DD, both days included (UTC);
 *                                           no period given = the last 30 days, `to` being today
 *        epics: [{ id, name, outcomeAt, acceptedAt, days, firstTime, total, score }]
 *                                           the epics accepted in the period, earliest first;
 *                                           firstTime / total are the counts of its first-time share
 *        median: null                       no epic was accepted in the period
 *              | { value: number | null, allSentBack: boolean }
 *                                           an "all sent back" epic counts above every finite score;
 *                                           an even count takes the mean of the two middle scores,
 *                                           "all sent back" when either of them is
 *        baseline: {
 *          value: number | null             null = no baseline yet
 *          accepted: number                 how many epics of the project are accepted (the n of "n of 3")
 *          resets: [{ previous: number, at: string }]   each reset by a person: the value it replaced, and when
 *        }
 *        percent: number | null             median / baseline as a whole percent; null without a baseline,
 *                                           without a median, or when the median is "all sent back"
 *      }
 *
 *    The baseline is fixed when a read finds the project's third accepted epic: the median of the first
 *    three by acceptance time. It is stored, per project, and only resetBaseline changes it.
 *
 *    The CSV: a header line  name,outcome date,accepted date,days,first-time count,feature count,share,score
 *    then one line per accepted epic of the period; the score column of an "all sent back" epic says so.
 *
 * The epics are made the way the epic clock's and the first-time tests make them (./epic-clock.ts,
 * ./first-time.ts): real records, the clock of the process set, no test waits.
 */
import assert from 'node:assert/strict';
import { chartOf, createEpic } from '../../src/lib/roadmap.ts';
import { at, world, feature, deliver, sign, passQa, qaRun, type World } from './first-time.ts';

export { at, world, type World };

export const ALL_SENT_BACK = 'all sent back';
export const CSV_HEADER = 'name,outcome date,accepted date,days,first-time count,feature count,share,score';

export interface Score { value: number | null; allSentBack: boolean }
export interface EpicScore extends Score { estimated: boolean }
export interface ReadingEpic { id: string; name: string; outcomeAt: string; acceptedAt: string; days: number; firstTime: number; total: number; score: EpicScore }
export interface Reading {
  from: string;
  to: string;
  epics: ReadingEpic[];
  median: Score | null;
  baseline: { value: number | null; accepted: number; resets: { previous: number; at: string }[] };
  percent: number | null;
}
export interface Period { from?: string; to?: string }

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms: number): string => new Date(ms).toISOString();
/** `days` days after `from`, as an ISO time. */
export const after = (from: string, days: number): string => iso(Date.parse(from) + days * DAY);

/**
 * An epic whose outcome is written at `outcomeAt`, with `total` features all signed off by the tester:
 * the first `firstTime` of them passed their first QA run, the others failed it first (sent back).
 * Everything happens within the first day. It is not accepted until `accept`.
 */
export function epic(w: World, name: string, outcomeAt: string, firstTime: number, total: number): string {
  at(outcomeAt);
  const e = createEpic(w.projectId, { name, outcome: `${name} works` }).id;
  const t0 = Date.parse(outcomeAt);
  for (let i = 0; i < total; i++) {
    const base = t0 + i * 5 * HOUR;
    const f = feature(w, e, `${name} ${i + 1}`, iso(base + HOUR / 2));
    if (i >= firstTime) qaRun(w, f, 'failed', iso(base + HOUR));
    qaRun(w, f, 'passed', iso(base + 2 * HOUR));
    deliver(w, f, iso(base + 3 * HOUR));
    sign(w, f, iso(base + 4 * HOUR));
  }
  return e;
}
/** The epic passes QA at `iso`: with every feature signed off before, that is when it is accepted. */
export const accept = (epicId: string, when: string): void => { passQa(epicId, when); };
/** An epic accepted `days` days after its outcome was written at `outcomeAt`. */
export function accepted(w: World, name: string, outcomeAt: string, days: number, firstTime: number, total: number): string {
  const e = epic(w, name, outcomeAt, firstTime, total);
  accept(e, after(outcomeAt, days));
  return e;
}

/** The score of one epic, as the roadmap data carries it: null when it has none. */
export function scoreOf(projectId: string, epicId: string): EpicScore | null {
  const e = chartOf(projectId)!.epics.find((x) => x.id === epicId) as unknown as { score?: EpicScore | null } | undefined;
  assert.ok(e, 'the epic is on the roadmap');
  assert.notEqual(e.score, undefined, 'the roadmap data carries score for the epic');
  assertNoInfinity(e.score, 'score');
  return e.score ? { value: e.score.value, allSentBack: e.score.allSentBack, estimated: e.score.estimated } : null;
}
/** A finite score, as the roadmap data and a reading carry it. */
export const finite = (value: number, estimated = false): EpicScore => ({ value, allSentBack: false, estimated });
export const SENT_BACK_SCORE: EpicScore = { value: null, allSentBack: true, estimated: false };

interface Lib {
  deliveryReading: (projectId: string, period?: Period) => Reading;
  resetBaseline: (projectId: string) => void;
  deliveryCsv: (projectId: string, period?: Period) => string;
}
const MODULE = '../../src/lib/delivery-score.ts';
async function lib(): Promise<Lib> {
  let m: Partial<Lib>;
  try { m = await import(MODULE) as Partial<Lib>; } catch (err) { assert.fail(`server/src/lib/delivery-score.ts does not load: ${(err as Error).message}`); }
  for (const name of ['deliveryReading', 'resetBaseline', 'deliveryCsv'] as const) assert.equal(typeof m[name], 'function', `server/src/lib/delivery-score.ts exports ${name}`);
  return m as Lib;
}
/** The reading the roadmap data carries for the project: the one of the default period. */
export function chartReading(projectId: string): Reading {
  const r = (chartOf(projectId) as unknown as { deliveryScore?: Reading }).deliveryScore;
  assert.ok(r, 'the roadmap data carries deliveryScore');
  assertNoInfinity(r, 'deliveryScore');
  return JSON.parse(JSON.stringify(r)) as Reading;
}
/** The reading of a period of the project; no period = the default one. */
export async function reading(projectId: string, period?: Period): Promise<Reading> {
  const r = (await lib()).deliveryReading(projectId, period);
  assert.ok(r, 'the project has a reading');
  assertNoInfinity(r, 'reading');
  // Through JSON, as the dashboard gets it: nothing in it may be lost on the way (Infinity, NaN).
  return JSON.parse(JSON.stringify(r)) as Reading;
}
/** The median of a reading as { value, allSentBack }, null when no epic was accepted in the period. */
export const medianOf = (r: Reading): Score | null => (r.median ? { value: r.median.value, allSentBack: r.median.allSentBack } : null);
/** A person resets the baseline of the project. */
export async function reset(projectId: string): Promise<void> { (await lib()).resetBaseline(projectId); }
/** The CSV of a period, as rows of cells; the first row is the header. */
export async function csv(projectId: string, period?: Period): Promise<{ header: string; rows: Record<string, string>[] }> {
  const text = (await lib()).deliveryCsv(projectId, period);
  assert.equal(typeof text, 'string', 'the export is text');
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
  const names = CSV_HEADER.split(',');
  const rows = lines.slice(1).map((l) => {
    const cells = l.split(',').map((c) => c.trim().replace(/^"(.*)"$/, '$1'));
    assert.equal(cells.length, names.length, `a row has ${names.length} cells: ${l}`);
    return Object.fromEntries(names.map((n, i) => [n, cells[i]]));
  });
  return { header: lines[0] ?? '', rows };
}
/** Every number anywhere in a reading or a score is a finite one: no Infinity, no NaN. */
export function assertNoInfinity(value: unknown, where: string): void {
  const walk = (v: unknown, p: string): void => {
    if (typeof v === 'number') assert.ok(Number.isFinite(v), `${p} is a finite number, got ${v}`);
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${p}[${i}]`));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${p}.${k}`);
  };
  walk(value, where);
}
