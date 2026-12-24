/**
 * THE FOUR NUMBERS, AND A LOOK BACK PER RELEASE — the Measure stage's delivery side.
 *
 * NeonCore measured the goal (did the number move?) and each feature (what it cost, what was sent
 * back). It never added up how DELIVERY is going, though it held most of the timestamps:
 *
 *   · lead time           — from a feature's start to the release it went live in (median days)
 *   · release frequency   — how often a release is cut
 *   · change failure rate — the share of releases that caused a problem
 *   · time to restore     — how long such a problem lasted (median hours)
 *
 * A release is a version cut in the changelog, or one a release option deployed
 * (lib/release-plan.ts) — the same version counted once. The last two numbers need to know a
 * release went wrong, and NeonCore has no live signal from production: they are counted from what
 * the person records here ("it caused a problem" / "it is fixed"), and say so.
 *
 * Nothing released reads as "nothing yet" (null) — never as a zero, which would be a claim.
 */
import { randomUUID } from 'crypto';
import db from '../db.js';
import { median } from './statistics.js';

export const WINDOW_DAYS = 90;
const DAY = 86_400_000;
const HOUR = 3_600_000;
const MAX_LOOK_BACK = 12;
const KINDS = ['added', 'changed', 'fixed', 'removed', 'security'] as const;
type Kind = (typeof KINDS)[number];

export class DeliveryError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export interface ReleaseProblem { id: string; release: string; note: string; startedAt: string; restoredAt: string | null; hours: number | null }

export interface ReleaseLookBack {
  release: string;
  releasedAt: string;
  /** Counted in the four numbers (released in the last WINDOW_DAYS). */
  inWindow: boolean;
  entries: number;
  kinds: Record<Kind, number>;
  features: { id: string; name: string; leadDays: number | null }[];
  /** Times a stage of one of its features was sent back and run again. */
  sentBack: number;
  /** What testers reported on its features. */
  testerFinds: { bugs: number; changes: number };
  /** How it went out, when a release option deployed it. */
  deploy: { status: string; title: string; where: string; url: string } | null;
  problem: ReleaseProblem | null;
}

export interface DeliveryNumbers {
  windowDays: number;
  leadTime: { days: number | null; features: number };
  frequency: { last30: number; last90: number; perWeek: number | null };
  changeFailure: { rate: number | null; failed: number; total: number; failedDeploys: number };
  restore: { hours: number | null; restored: number; open: number };
  releases: ReleaseLookBack[];
}

const round = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places;
const projectExists = (id: string) => db.prepare('SELECT 1 FROM projects WHERE id = ?').get(id) !== undefined;

function problemRow(r: Record<string, unknown>): ReleaseProblem {
  const restoredAt = (r.restored_at as string | null) ?? null;
  return {
    id: String(r.id), release: String(r.release), note: String(r.note), startedAt: String(r.started_at), restoredAt,
    hours: restoredAt ? round((Date.parse(restoredAt) - Date.parse(String(r.started_at))) / HOUR, 1) : null,
  };
}

/** Every release of the project: version → when it went live. The changelog's date wins over the deploy's. */
function releaseDates(projectId: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of db.prepare(`SELECT version, MIN(finished_at) AS at FROM project_releases WHERE project_id = ? AND status = 'done' AND finished_at IS NOT NULL GROUP BY version`).all(projectId) as { version: string; at: string }[]) {
    out.set(r.version, r.at);
  }
  for (const r of db.prepare(`SELECT release, MAX(released_at) AS at FROM project_changelog WHERE project_id = ? AND release != '' AND released_at IS NOT NULL GROUP BY release`).all(projectId) as { release: string; at: string }[]) {
    out.set(r.release, r.at);
  }
  return out;
}

/** When work on a feature began: its first pilot run, else when it was written down. */
function featureStart(goalId: string): number | null {
  const p = db.prepare('SELECT MIN(started_at) AS at FROM goal_pilots WHERE goal_id = ? AND started_at IS NOT NULL').get(goalId) as { at: string | null };
  const g = db.prepare('SELECT created_at FROM goals WHERE id = ?').get(goalId) as { created_at?: string } | undefined;
  const t = Date.parse(p.at || g?.created_at || '');
  return Number.isFinite(t) ? t : null;
}

export function deliveryNumbers(projectId: string, now = Date.now()): DeliveryNumbers | null {
  if (!projectExists(projectId)) return null;
  const dates = releaseDates(projectId);
  const since = now - WINDOW_DAYS * DAY;
  const problems = (db.prepare('SELECT * FROM project_release_problems WHERE project_id = ? ORDER BY started_at DESC').all(projectId) as Record<string, unknown>[]).map(problemRow);

  const all: ReleaseLookBack[] = [...dates.entries()]
    .sort((a, b) => Date.parse(b[1]) - Date.parse(a[1]) || b[0].localeCompare(a[0]))
    .map(([release, releasedAt]) => {
      const rows = db.prepare(`SELECT c.kind, c.goal_id, g.name FROM project_changelog c LEFT JOIN goals g ON g.id = c.goal_id
                               WHERE c.project_id = ? AND c.release = ? ORDER BY c.created_at, c.rowid`).all(projectId, release) as { kind: string; goal_id: string; name: string | null }[];
      const kinds = Object.fromEntries(KINDS.map((k) => [k, rows.filter((r) => r.kind === k).length])) as Record<Kind, number>;
      const goalIds = [...new Set(rows.map((r) => r.goal_id).filter(Boolean))];
      const features = goalIds.map((id) => {
        const start = featureStart(id);
        return { id, name: rows.find((r) => r.goal_id === id)?.name ?? '', leadDays: start === null ? null : round(Math.max(0, Date.parse(releasedAt) - start) / DAY, 1) };
      });
      const marks = goalIds.map(() => '?').join(',');
      const sentBack = goalIds.length
        ? (db.prepare(`SELECT COALESCE(SUM(MAX(s.attempts - 1, 0)), 0) AS n FROM goal_pilot_stages s JOIN goal_pilots p ON p.id = s.pilot_id WHERE p.goal_id IN (${marks})`).get(...goalIds) as { n: number }).n
        : 0;
      const finds = goalIds.length
        ? db.prepare(`SELECT kind, COUNT(*) AS n FROM tester_groups WHERE project_id = ? AND source_feature IN (${marks}) GROUP BY kind`).all(projectId, ...goalIds) as { kind: string; n: number }[]
        : [];
      const dep = db.prepare(`SELECT status, title, place, url FROM project_releases WHERE project_id = ? AND version = ? AND status = 'done' ORDER BY finished_at DESC LIMIT 1`)
        .get(projectId, release) as { status: string; title: string; place: string; url: string } | undefined;
      return {
        release, releasedAt, inWindow: Date.parse(releasedAt) >= since, entries: rows.length, kinds, features, sentBack,
        testerFinds: { bugs: finds.find((f) => f.kind === 'bug')?.n ?? 0, changes: finds.find((f) => f.kind === 'change')?.n ?? 0 },
        deploy: dep ? { status: dep.status, title: dep.title, where: dep.place, url: dep.url } : null,
        // An open problem first, else the latest one.
        problem: problems.find((p) => p.release === release && !p.restoredAt) ?? problems.find((p) => p.release === release) ?? null,
      };
    });

  const inWindow = all.filter((r) => r.inWindow);
  const leads = inWindow.flatMap((r) => r.features.map((f) => f.leadDays)).filter((d): d is number => d !== null);
  const last30 = inWindow.filter((r) => Date.parse(r.releasedAt) >= now - 30 * DAY).length;
  const failed = inWindow.filter((r) => problems.some((p) => p.release === r.release)).length;
  const failedDeploys = (db.prepare(`SELECT COUNT(*) AS n FROM project_releases WHERE project_id = ? AND status = 'failed' AND created_at >= ?`).get(projectId, new Date(since).toISOString()) as { n: number }).n;
  const recent = problems.filter((p) => Date.parse(p.startedAt) >= since);
  const restored = recent.filter((p) => p.hours !== null);

  return {
    windowDays: WINDOW_DAYS,
    leadTime: { days: leads.length ? round(median(leads), 1) : null, features: leads.length },
    frequency: { last30, last90: inWindow.length, perWeek: inWindow.length ? round(inWindow.length / (WINDOW_DAYS / 7), 2) : null },
    changeFailure: { rate: inWindow.length ? round(failed / inWindow.length, 2) : null, failed, total: inWindow.length, failedDeploys },
    restore: { hours: restored.length ? round(median(restored.map((p) => p.hours!)), 1) : null, restored: restored.length, open: problems.filter((p) => !p.restoredAt).length },
    releases: all.slice(0, MAX_LOOK_BACK),
  };
}

/** "It caused a problem": the release went wrong in production, from now until it is marked fixed. */
export function recordProblem(projectId: string, input: { release?: unknown; note?: unknown }, at = Date.now()): ReleaseProblem {
  if (!projectExists(projectId)) throw new DeliveryError('Project not found', 404);
  const release = String(input.release ?? '').trim();
  const note = String(input.note ?? '').trim().slice(0, 500);
  if (!releaseDates(projectId).has(release)) throw new DeliveryError(`this project has no release called "${release}"`, 404);
  if (!note) throw new DeliveryError('say what went wrong, in a line', 400);
  if (db.prepare('SELECT 1 FROM project_release_problems WHERE project_id = ? AND release = ? AND restored_at IS NULL').get(projectId, release)) {
    throw new DeliveryError(`"${release}" already has an open problem — mark it fixed first`, 409);
  }
  const id = randomUUID();
  db.prepare('INSERT INTO project_release_problems (id, project_id, release, note, started_at) VALUES (?, ?, ?, ?, ?)').run(id, projectId, release, note, new Date(at).toISOString());
  return problemRow(db.prepare('SELECT * FROM project_release_problems WHERE id = ?').get(id) as Record<string, unknown>);
}

/** "It is fixed": the problem stopped now. */
export function restoreProblem(projectId: string, problemId: string, at = Date.now()): ReleaseProblem {
  const r = db.prepare('SELECT * FROM project_release_problems WHERE id = ? AND project_id = ?').get(problemId, projectId) as Record<string, unknown> | undefined;
  if (!r) throw new DeliveryError('problem not found', 404);
  if (r.restored_at) throw new DeliveryError('this problem is already marked fixed', 409);
  db.prepare('UPDATE project_release_problems SET restored_at = ? WHERE id = ?').run(new Date(at).toISOString(), problemId);
  return problemRow(db.prepare('SELECT * FROM project_release_problems WHERE id = ?').get(problemId) as Record<string, unknown>);
}
