/**
 * THE DELIVERY SCORE: days per accepted epic, over the share of its features that were first-time.
 *
 * The score of an accepted epic is COUNTED ON READ, never stored: its days (lib/epic-clock.ts)
 * divided by first-time count / feature count (lib/first-time.ts), to one decimal. 10 days with 2 of
 * 4 first-time scores 20. An epic none of whose features was first-time has no finite score: it
 * reads "all sent back", and counts above every finite score in a median.
 *
 * A READING is a period of a project, by the day (UTC) its epics were accepted, both days included:
 * the epics accepted in it, their median, the project's baseline, and the median as a whole percent
 * of it. No period given = the last 30 days.
 *
 * THE BASELINE is the one thing stored (delivery_baselines), once per project: the median of the
 * first three accepted epics, fixed by the read that finds the third. When that median is itself
 * "all sent back" there is none yet, and the next reads take the median of the first four, five...
 * until it is finite. Once fixed, only a person moves it (resetBaseline): the median of the three
 * most recently accepted then, the value it replaced and the day kept on record.
 */
import db from '../db.js';
import { chartOf, RoadmapError, type ChartEpic } from './roadmap.js';
import { untiedTokens } from './goal-cost.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS delivery_baselines (
    project_id TEXT PRIMARY KEY,
    value REAL NOT NULL,
    fixed_at TEXT NOT NULL,
    resets TEXT NOT NULL DEFAULT '[]'
  );
`);
// The epics the value was fixed from (ids, by acceptance): a goal that reads the score names them.
if (!(db.prepare('PRAGMA table_info(delivery_baselines)').all() as { name: string }[]).some((c) => c.name === 'epics')) {
  db.exec(`ALTER TABLE delivery_baselines ADD COLUMN epics TEXT NOT NULL DEFAULT '[]'`);
}

export interface Score {
  /** null when none of its features was first-time. */
  value: number | null;
  /** No finite score: it reads "all sent back". */
  allSentBack: boolean;
}
export interface EpicScore extends Score {
  /** Its outcome time is the clock's estimate. */
  estimated: boolean;
}
export interface ScoredEpic {
  id: string; name: string; outcomeAt: string; acceptedAt: string;
  days: number; firstTime: number; total: number; score: EpicScore;
}
export interface BaselineReset { previous: number; at: string }
export interface DeliveryBaseline {
  /** null = no baseline yet. */
  value: number | null;
  /** How many epics of the project are accepted: the n of "n of 3". */
  accepted: number;
  resets: BaselineReset[];
}
export interface DeliveryReading {
  /** YYYY-MM-DD, both days included (UTC). */
  from: string;
  to: string;
  /** The epics accepted in the period, earliest first. */
  epics: ScoredEpic[];
  /** null when no epic was accepted in the period. */
  median: Score | null;
  baseline: DeliveryBaseline;
  /** median / baseline as a whole percent; null without a baseline or a finite median. */
  percent: number | null;
  /**
   * The tokens the project's cartridges spent in the period that no feature's work can be tied to
   * (lib/goal-cost.ts untiedTokens). Beside the score, never in it: on the roadmap's and deliveryReading's readings.
   */
  untiedTokens?: number;
}
export interface Period { from?: string; to?: string }

export const ALL_SENT_BACK = 'all sent back';
export const CSV_HEADER = 'name,outcome date,accepted date,days,first-time count,feature count,share,score';
export const BASELINE_EPICS = 3;
export const DEFAULT_PERIOD_DAYS = 30;

const DAY_MS = 86_400_000;
const round1 = (n: number): number => Math.round(n * 10) / 10;
const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

type Scorable = Pick<ChartEpic, 'clock' | 'firstTimeShare'>;

/** The score of an epic: null when it is not accepted or has no feature. */
export function epicScore(e: Scorable): EpicScore | null {
  const { firstTime, total } = e.firstTimeShare;
  if (e.clock.days == null || !e.clock.acceptedAt || total === 0) return null;
  const estimated = e.clock.outcomeEstimated;
  if (firstTime === 0) return { value: null, allSentBack: true, estimated };
  return { value: round1(e.clock.days / (firstTime / total)), allSentBack: false, estimated };
}

/** The accepted epics of a chart with their scores, in the order they were accepted. */
function scoredEpics(epics: (Scorable & Pick<ChartEpic, 'id' | 'name'>)[]): ScoredEpic[] {
  return epics.flatMap((e) => {
    const score = epicScore(e);
    return score ? [{
      id: e.id, name: e.name, outcomeAt: e.clock.outcomeAt ?? '', acceptedAt: e.clock.acceptedAt!,
      days: e.clock.days!, firstTime: e.firstTimeShare.firstTime, total: e.firstTimeShare.total, score,
    }] : [];
  }).sort((a, b) => Date.parse(a.acceptedAt) - Date.parse(b.acceptedAt));
}

/**
 * The median of some scores; null for none. "All sent back" counts above every finite score; an even
 * count takes the mean of the two middle ones, "all sent back" when either of them is.
 */
export function medianScore(scores: Score[]): Score | null {
  if (scores.length === 0) return null;
  const sorted = scores.map((s) => (s.value == null ? Infinity : s.value)).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const m = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return Number.isFinite(m) ? { value: round1(m), allSentBack: false } : { value: null, allSentBack: true };
}

function parseResets(stored: unknown): BaselineReset[] {
  try {
    const v = JSON.parse(String(stored || '[]'));
    return Array.isArray(v) ? v.filter((r): r is BaselineReset => typeof r?.previous === 'number' && typeof r?.at === 'string') : [];
  } catch { return []; }
}

/** The project's baseline, fixed now if this read finds enough accepted epics for it. */
function baselineOf(projectId: string, accepted: ScoredEpic[]): DeliveryBaseline {
  const row = db.prepare('SELECT value, resets FROM delivery_baselines WHERE project_id = ?').get(projectId) as { value: number; resets: string } | undefined;
  if (row) return { value: row.value, accepted: accepted.length, resets: parseResets(row.resets) };
  // The first three by acceptance; while their median is "all sent back", one more each time.
  for (let n = BASELINE_EPICS; n <= accepted.length; n++) {
    const m = medianScore(accepted.slice(0, n).map((e) => e.score));
    if (m?.value != null) {
      db.prepare(`INSERT OR IGNORE INTO delivery_baselines (project_id, value, fixed_at, resets, epics) VALUES (?, ?, ?, '[]', ?)`)
        .run(projectId, m.value, new Date().toISOString(), JSON.stringify(accepted.slice(0, n).map((e) => e.id)));
      return { value: m.value, accepted: accepted.length, resets: [] };
    }
  }
  return { value: null, accepted: accepted.length, resets: [] };
}

function dayOrThrow(value: unknown, what: string): string {
  const s = String(value ?? '').trim();
  if (s === '') return '';
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T00:00:00Z`) : NaN;
  if (Number.isNaN(ms) || day(ms) !== s) throw new RoadmapError(`${what} must be a date like 2026-12-24`);
  return s;
}

/** The two days of a period: no `to` = today, no `from` = thirty days before `to`. */
function periodOf(period: Period | undefined, now: number): { from: string; to: string } {
  const to = dayOrThrow(period?.to, 'to') || day(now);
  const from = dayOrThrow(period?.from, 'from') || day(Date.parse(`${to}T00:00:00Z`) - DEFAULT_PERIOD_DAYS * DAY_MS);
  if (from > to) throw new RoadmapError('the period must start before it ends');
  return { from, to };
}

/** The reading of a period from the epics of a chart (chartOf carries the default one). */
export function readingOf(projectId: string, epics: (Scorable & Pick<ChartEpic, 'id' | 'name'>)[], period?: Period, now: number = Date.now()): DeliveryReading {
  const { from, to } = periodOf(period, now);
  const accepted = scoredEpics(epics);
  const baseline = baselineOf(projectId, accepted);
  const inPeriod = accepted.filter((e) => { const d = day(Date.parse(e.acceptedAt)); return d >= from && d <= to; });
  const median = medianScore(inPeriod.map((e) => e.score));
  const percent = median?.value != null && baseline.value != null && baseline.value > 0 ? Math.round((median.value / baseline.value) * 100) : null;
  return { from, to, epics: inPeriod, median, baseline, percent };
}

function epicsOf(projectId: string): ChartEpic[] {
  const chart = chartOf(projectId);
  if (!chart) throw new RoadmapError('Project not found', 404);
  return chart.epics;
}

/** The reading of a period of the project; no period = the last 30 days. */
export function deliveryReading(projectId: string, period?: Period): DeliveryReading {
  return withUntied(projectId, readingOf(projectId, epicsOf(projectId), period));
}

/** The reading with what was left out of it: the period's usage tied to no feature. */
export function withUntied(projectId: string, r: DeliveryReading): DeliveryReading {
  return { ...r, untiedTokens: untiedTokens(projectId, r.from, r.to) };
}

/** A person resets the baseline: the median of the three most recently accepted epics, fixed again. */
export function resetBaseline(projectId: string): void {
  const accepted = scoredEpics(epicsOf(projectId));
  const before = baselineOf(projectId, accepted);
  if (accepted.length < BASELINE_EPICS) throw new RoadmapError(`a baseline needs ${BASELINE_EPICS} accepted epics: this project has ${accepted.length}`);
  const m = medianScore(accepted.slice(-BASELINE_EPICS).map((e) => e.score));
  if (m?.value == null) throw new RoadmapError(`the ${BASELINE_EPICS} most recently accepted epics have no finite median: the baseline stays as it is`);
  const at = new Date().toISOString();
  const resets = before.value == null ? before.resets : [...before.resets, { previous: before.value, at }];
  db.prepare(`INSERT INTO delivery_baselines (project_id, value, fixed_at, resets, epics) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(project_id) DO UPDATE SET value = excluded.value, fixed_at = excluded.fixed_at, resets = excluded.resets, epics = excluded.epics`)
    .run(projectId, m.value, at, JSON.stringify(resets), JSON.stringify(accepted.slice(-BASELINE_EPICS).map((e) => e.id)));
}

/**
 * The stored baseline of a project as a goal reads it: the value, when it was fixed (a reset fixes it
 * again), and the ids of the epics it was fixed from. null = none yet. A row fixed before the epics
 * were kept gives its first three accepted.
 */
export function storedBaseline(projectId: string, epics: (Scorable & Pick<ChartEpic, 'id' | 'name'>)[]): { value: number; fixedAt: string; epicIds: string[] } | null {
  const row = db.prepare('SELECT value, fixed_at, epics FROM delivery_baselines WHERE project_id = ?').get(projectId) as { value: number; fixed_at: string; epics: string } | undefined;
  if (!row) return null;
  let ids: string[] = [];
  try { const v = JSON.parse(row.epics || '[]'); if (Array.isArray(v)) ids = v.map(String); } catch { /* none kept */ }
  if (!ids.length) ids = scoredEpics(epics).slice(0, BASELINE_EPICS).map((e) => e.id);
  return { value: row.value, fixedAt: row.fixed_at, epicIds: ids };
}

const cell = (v: string | number): string => { const s = String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

/** The epics of a period as CSV, one row each: what the score on the screen is counted from. */
export function deliveryCsv(projectId: string, period?: Period): string {
  const rows = deliveryReading(projectId, period).epics.map((e) => [
    e.name, e.outcomeAt, e.acceptedAt, e.days, e.firstTime, e.total, `${Math.round((e.firstTime / e.total) * 100)}%`,
    `${e.score.value == null ? ALL_SENT_BACK : e.score.value}${e.score.estimated ? ' est.' : ''}`,
  ].map(cell).join(','));
  return [CSV_HEADER, ...rows].join('\n') + '\n';
}
