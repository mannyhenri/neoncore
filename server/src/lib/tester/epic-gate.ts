/**
 * TESTERS GET AN EPIC, NOT A FEATURE AT A TIME.
 *
 * A feature that belongs to an epic is HELD from the testers until the whole epic is finished: no
 * preview, no build, no brief, no round. When every feature of the epic is delivered (the roadmap's
 * word for it, lib/roadmap.ts chartOf) and QA holds none of them, ONE version of the project goes
 * out (epic-delivery.ts) and every feature of the epic becomes a round on it.
 *
 *   a feature in no epic                  not held: it goes by itself, as it always did
 *   an epic the testers already have      not held: a feature done again is a fix, sent by itself
 *   an epic with a feature still open     held, with which features it waits for
 *   finished, a branch not merged yet     held: the project's folder does not have that feature
 *
 * This file only reads; it starts nothing.
 */
import { execFileSync } from 'child_process';
import db from '../../db.js';
import { chartOf } from '../roadmap.js';
import { gateOf } from '../qa/delivery-gate-store.js';
import { pilotsForGoal } from '../goal-pilot.js';
import { inPlaceOf } from '../in-place-ship.js';
import { epicPromotions } from '../project-rewards.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS tester_epic_deliveries (
    epic_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    status TEXT NOT NULL,            -- delivered | failed
    note TEXT NOT NULL DEFAULT '',
    delivered_at TEXT NOT NULL
  );
`);
// Once, when this rule arrived: an epic that was already finished is one the testers already have.
if (!db.prepare(`SELECT 1 FROM tester_epic_deliveries WHERE epic_id = '(since)'`).get()) {
  const at = new Date().toISOString();
  db.prepare(`INSERT INTO tester_epic_deliveries (epic_id, project_id, status, delivered_at) VALUES ('(since)', '', 'marker', ?)`).run(at);
  db.prepare(`INSERT OR IGNORE INTO tester_epic_deliveries (epic_id, project_id, status, note, delivered_at)
              SELECT e.id, e.project_id, 'delivered', 'finished before epics were sent whole', ? FROM epics e
              WHERE EXISTS (SELECT 1 FROM goals g WHERE g.epic_id = e.id)
                AND NOT EXISTS (SELECT 1 FROM goals g WHERE g.epic_id = e.id AND g.status != 'achieved' AND COALESCE(g.done_at, '') = '')`).run(at);
}

export interface EpicRef { id: string; name: string; outcome: string; projectId: string }

/** The epic a feature belongs to, or null. */
export function epicOfGoal(goalId: string): EpicRef | null {
  if (!goalId) return null;
  const r = db.prepare(`SELECT e.id, e.name, e.outcome, e.project_id FROM goals g JOIN epics e ON e.id = g.epic_id WHERE g.id = ?`).get(goalId) as
    { id: string; name: string; outcome: string | null; project_id: string } | undefined;
  return r ? { id: r.id, name: r.name, outcome: r.outcome ?? '', projectId: r.project_id } : null;
}

export const epicDelivered = (epicId: string): boolean =>
  !!db.prepare(`SELECT 1 FROM tester_epic_deliveries WHERE epic_id = ? AND status = 'delivered'`).get(epicId);

/**
 * Whether the version of its epic the testers got already holds this feature as it is now: it was
 * done before the epic went out. (Two features finishing together: the second must not also go by itself.)
 */
export function inEpicVersion(goalId: string): boolean {
  const r = db.prepare(`SELECT g.done_at AS done, d.delivered_at AS at FROM goals g JOIN tester_epic_deliveries d ON d.epic_id = g.epic_id AND d.status = 'delivered'
                        WHERE g.id = ? AND d.note = ''`).get(goalId) as { done: string | null; at: string } | undefined;
  return !!r && !!r.done && r.done <= r.at;
}

/** Whether the testers must not get this feature yet: it is part of an epic they do not have. */
export function heldForEpic(goalId: string): boolean {
  const e = epicOfGoal(goalId);
  return !!e && !epicDelivered(e.id);
}

export type EpicHoldStatus = 'building' | 'waiting' | 'ready' | 'failed';
export interface EpicHold {
  id: string; name: string; outcome: string;
  /** Features that are delivered and QA does not hold, of all the epic has. */
  ready: number; total: number;
  /** building: features still open · waiting: finished, a branch is not merged · ready: goes out now · failed: sending it failed. */
  status: EpicHoldStatus;
  /** One sentence for the owner. */
  reason: string;
  features: { id: string; name: string; ready: boolean }[];
}

const names = (xs: string[]) => xs.length <= 3 ? xs.join(', ') : `${xs.slice(0, 3).join(', ')} and ${xs.length - 3} more`;

/** Why the project's folder does not hold this feature yet ('' = it does). */
function notMerged(goalId: string, repo: string): boolean {
  const pilot = [...pilotsForGoal(goalId)].filter((p) => p.phase === 'completed').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (!pilot) return false;
  const ws = pilot.workspace;
  if (ws) return ws.repos.some((r) => !r.removed) && !ws.mergedAt;
  const ip = inPlaceOf(pilot.id);
  if (!ip || ip.mergedAt) return false;
  // Built in the folder on a branch that is not merged: the folder has it only while it is on that branch.
  try { return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repo, encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() !== ip.branch; } catch { return false; }
}

/** The project's epics the testers do not have yet, each with how far it is. An epic with no feature is not one. */
export function epicHolds(projectId: string): EpicHold[] {
  const chart = chartOf(projectId);
  if (!chart) return [];
  const repo = (db.prepare('SELECT primary_repo FROM projects WHERE id = ?').get(projectId) as { primary_repo?: string } | undefined)?.primary_repo ?? '';
  const out: EpicHold[] = [];
  for (const e of chart.epics) {
    if (!e.features.length || epicDelivered(e.id)) continue;
    const qaHeld: string[] = []; const open: string[] = [];
    const features = e.features.map((f) => {
      const gate = gateOf(f.id);
      const delivered = f.state === 'delivered';
      const held = delivered && !!gate && gate.state !== 'sent';
      if (!delivered) open.push(f.name); else if (held) qaHeld.push(f.name);
      return { id: f.id, name: f.name, ready: delivered && !held };
    });
    const ready = features.filter((f) => f.ready).length;
    const head = { id: e.id, name: e.name, outcome: e.outcome, ready, total: features.length, features };
    const failed = db.prepare(`SELECT note FROM tester_epic_deliveries WHERE epic_id = ? AND status = 'failed'`).get(e.id) as { note: string } | undefined;
    if (ready < features.length) {
      const parts = [open.length ? `still to finish: ${names(open)}` : '', qaHeld.length ? `QA has not passed: ${names(qaHeld)}` : ''].filter(Boolean);
      out.push({ ...head, status: 'building', reason: `Testers get "${e.name}" when all ${features.length} features are finished — ${parts.join('; ')}.` });
      continue;
    }
    const unmerged = features.filter((f) => notMerged(f.id, repo)).map((f) => f.name);
    if (unmerged.length) out.push({ ...head, status: 'waiting', reason: `"${e.name}" is finished, but ${names(unmerged)} ${unmerged.length === 1 ? 'is' : 'are'} not merged into the project's folder yet — the testers' version is built once ${unmerged.length === 1 ? 'it is' : 'they are'}.` });
    else if (failed) out.push({ ...head, status: 'failed', reason: `Sending "${e.name}" to the testers failed: ${failed.note}` });
    else out.push({ ...head, status: 'ready', reason: `"${e.name}" is finished: its version for the testers is being made.` });
  }
  return out;
}

export function holdOfEpic(epicId: string): EpicHold | null {
  const projectId = (db.prepare('SELECT project_id FROM epics WHERE id = ?').get(epicId) as { project_id?: string } | undefined)?.project_id;
  return projectId ? epicHolds(projectId).find((h) => h.id === epicId) ?? null : null;
}

export function markEpicDelivery(epicId: string, projectId: string, status: 'delivered' | 'failed', note = ''): void {
  db.prepare(`INSERT INTO tester_epic_deliveries (epic_id, project_id, status, note, delivered_at) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT (epic_id) DO UPDATE SET status = excluded.status, note = excluded.note, delivered_at = excluded.delivered_at`)
    .run(epicId, projectId, status, note.slice(0, 1000), new Date().toISOString());
}
export function clearEpicFailure(epicId: string): void {
  db.prepare(`DELETE FROM tester_epic_deliveries WHERE epic_id = ? AND status = 'failed'`).run(epicId);
}

/** What the owner reads per epic the testers have: has ONE tester signed off every feature of it? */
export interface EpicTest {
  id: string; name: string; features: number; signed: number; tester: string; tested: boolean;
  /** The features it covers, so the project's stages can count them (dashboard lib/projectStages.ts). */
  featureIds: string[];
}
export function epicTests(projectId: string): EpicTest[] {
  const covers = new Map((chartOf(projectId)?.epics ?? []).map((e) => [e.id, e.features.map((f) => f.id)]));
  const has = new Set((db.prepare(`SELECT DISTINCT g.epic_id AS id FROM tester_briefs b JOIN goals g ON g.id = b.goal_id WHERE b.project_id = ? AND COALESCE(g.epic_id, '') != ''`).all(projectId) as { id: string }[]).map((r) => r.id));
  return epicPromotions(projectId).filter((e) => has.has(e.id)).map((e) => ({ id: e.id, name: e.name, features: e.features, signed: e.signed, tester: e.tester, tested: e.tested, featureIds: covers.get(e.id) ?? [] }));
}
