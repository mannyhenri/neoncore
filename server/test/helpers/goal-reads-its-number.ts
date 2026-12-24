/**
 * Shared by the acceptance tests of "The goal reads its own number" (goal-reads-its-number).
 *
 * THE CONTRACT these tests pin (server/src/lib/objectives.ts):
 *
 * 1. A goal has a measure source:
 *      createObjective({ ..., measureSource: 'delivery-score' })      (also updateObjective)
 *      Objective.measureSource: 'typed' | 'command' | 'delivery-score'   ('typed' when not set)
 *    Only a goal whose source is 'delivery-score' reads its number from the delivery score of the
 *    projects that serve it (attachProject). Every other goal behaves as before.
 *
 * 2. The goal page (objectivePage) reads its projects' roadmaps first, so the baseline and every
 *    acceptance are recorded before the number is shown. Its measure carries, beside what it has today:
 *
 *      measure.reading: null                       the goal does not read the delivery score
 *                     | { baselineEpics: string[]  the names of the epics its start 100 came from,
 *                                                  in the order they were accepted
 *                         why: string }            '' when the number can be read; else why not, in the
 *                                                  delivery line's words: 'no baseline yet (2 of 3)'
 *      measure.verdict: string                     '' until the target date has passed; then the reading
 *                                                  on that date (the last check-in on or before it)
 *                                                  against the target: 'not reached, 82 against 70'
 *                                                  or 'reached, 68 against 70'
 *
 * 3. When the baseline of the goal's project is fixed, the goal's start value is 100.
 *    When an epic of that project is accepted after it, ONE check-in is written for that acceptance:
 *      value    the median of the epics accepted in the 30 days ending on that acceptance (the roadmap
 *               line's default reading), as a whole percent of the baseline
 *      source   'delivery-score'
 *      epics    the names of the epics of that reading, earliest accepted first
 *    and the goal's current value is that value. Reading again never writes a second one.
 *
 * The epics are made the way the delivery score's tests make them (./delivery-score.ts): real
 * records, the clock of the process set, no test waits.
 */
import assert from 'node:assert/strict';
import { chartOf } from '../../src/lib/roadmap.ts';
import { createObjective, attachProject, objectivePage, checkIn, getObjective } from '../../src/lib/objectives.ts';
import { at, world, accepted, type World } from './delivery-score.ts';

export { at, world, accepted, checkIn, type World };

export const DELIVERY_SCORE = 'delivery-score';

export interface GoalCheckIn { value: number; source: string; epics: string[]; at: string }
export interface GoalReading { baselineEpics: string[]; why: string }
export interface GoalNumber {
  start: number | null;
  now: number | null;
  checkins: GoalCheckIn[];
  reading: GoalReading | null;
  verdict: string;
}

/** The goal "Cut our own delivery score by 30%": start not set, target 70 by 2027-01-30. */
export function goal(over: Record<string, unknown> = {}): string {
  return createObjective({
    name: 'Cut our own delivery score by 30%', measure: 'Median delivery score as a percent of its baseline',
    unit: '% of baseline', targetValue: 70, targetDate: '2027-01-30', measureSource: DELIVERY_SCORE, ...over,
  }).id;
}
/** The goal, served by every epic of the project. */
export function serve(goalId: string, w: World): void { attachProject(goalId, w.projectId, 'all'); }

/** The goal as its page shows it: opening the page is the read. */
export function open(goalId: string): GoalNumber {
  const page = objectivePage(goalId);
  assert.ok(page, 'the goal has a page');
  const m = page.measure as unknown as {
    start: number | null; now: number | null; checkins: (GoalCheckIn & Record<string, unknown>)[];
    reading?: GoalReading | null; verdict?: string;
  };
  assert.notEqual(m.reading, undefined, "the goal page's measure carries reading");
  assert.equal(typeof m.verdict, 'string', "the goal page's measure carries verdict");
  const checkins = m.checkins
    .map((c) => ({ value: c.value, source: String(c.source), epics: Array.isArray(c.epics) ? c.epics.map(String) : [], at: String(c.at) }))
    .sort((a, b) => a.at.localeCompare(b.at));
  const reading = m.reading ? { baselineEpics: [...m.reading.baselineEpics], why: m.reading.why } : null;
  return { start: m.start, now: m.now, checkins, reading, verdict: m.verdict! };
}
/** The goal record itself. */
export function record(goalId: string): { startValue: number | null; currentValue: number | null; measureSource: unknown } {
  const o = getObjective(goalId);
  assert.ok(o, 'the goal exists');
  return { startValue: o.startValue, currentValue: o.currentValue, measureSource: (o as unknown as { measureSource?: unknown }).measureSource };
}
/** The roadmap of the project read, as the Roadmap screen reads it. */
export function readRoadmap(w: World): void { assert.ok(chartOf(w.projectId), 'the project has a roadmap'); }
