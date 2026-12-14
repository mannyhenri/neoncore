/**
 * WHAT A TESTER SAID FAILED — one row per item of a test build's sheet that came back "fail"
 * (lib/test-builds.ts accepts the pasted results). A row is `open` until the person opens a fix
 * stage for it (`fixing`) or sets it aside (`dismissed`); while open it is listed in Needs You on
 * its feature (lib/needs-you.ts), with the tester's note.
 *
 * A leaf module on purpose: needs-you reads it, test-builds writes it, and neither imports the other.
 * Everything here is a tester's text — stored and shown, never executed.
 */
import { randomUUID } from 'crypto';
import db from '../db.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS tester_failures (
    id TEXT PRIMARY KEY,
    build_id TEXT NOT NULL,
    project_id TEXT NOT NULL DEFAULT '',
    goal_id TEXT NOT NULL DEFAULT '',
    pilot_id TEXT NOT NULL DEFAULT '',       -- '' = a smoke-list item: no feature owns it
    item_id TEXT NOT NULL,
    criterion_id TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    tester TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open',     -- open | fixing | dismissed
    fix_stage_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (build_id, item_id)
  );
  CREATE INDEX IF NOT EXISTS idx_tester_failures_pilot ON tester_failures(pilot_id, status);
`);

export type TesterFailureStatus = 'open' | 'fixing' | 'dismissed';
export interface TesterFailure {
  id: string; buildId: string; projectId: string; goalId: string; pilotId: string;
  itemId: string; criterionId: string; text: string; note: string; tester: string;
  status: TesterFailureStatus; fixStageId: string; createdAt: string; updatedAt: string;
}

function row(r: Record<string, unknown>): TesterFailure {
  return {
    id: r.id as string, buildId: r.build_id as string, projectId: r.project_id as string, goalId: r.goal_id as string, pilotId: r.pilot_id as string,
    itemId: r.item_id as string, criterionId: r.criterion_id as string, text: r.text as string, note: r.note as string, tester: r.tester as string,
    status: r.status as TesterFailureStatus, fixStageId: r.fix_stage_id as string, createdAt: r.created_at as string, updatedAt: r.updated_at as string,
  };
}

/** The open failures of one feature's pipeline — or, with '', those no feature owns (smoke items). */
export function openTesterFailures(pilotId: string): TesterFailure[] {
  return (db.prepare("SELECT * FROM tester_failures WHERE pilot_id = ? AND status = 'open' ORDER BY created_at").all(pilotId) as Record<string, unknown>[]).map(row);
}

export function failuresOfBuild(buildId: string): TesterFailure[] {
  return (db.prepare('SELECT * FROM tester_failures WHERE build_id = ? ORDER BY created_at, item_id').all(buildId) as Record<string, unknown>[]).map(row);
}

export function getTesterFailure(id: string): TesterFailure | null {
  const r = db.prepare('SELECT * FROM tester_failures WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return r ? row(r) : null;
}

/** Record (or refresh) the failure of one sheet item. A failure already being fixed keeps its state; a new note reopens a dismissed one. */
export function recordTesterFailure(input: Pick<TesterFailure, 'buildId' | 'projectId' | 'goalId' | 'pilotId' | 'itemId' | 'criterionId' | 'text' | 'note' | 'tester'>): TesterFailure {
  const t = new Date().toISOString();
  const cur = db.prepare('SELECT * FROM tester_failures WHERE build_id = ? AND item_id = ?').get(input.buildId, input.itemId) as Record<string, unknown> | undefined;
  if (cur) {
    const status = cur.status === 'dismissed' && cur.note !== input.note ? 'open' : cur.status;
    db.prepare('UPDATE tester_failures SET note = ?, tester = ?, text = ?, status = ?, updated_at = ? WHERE id = ?').run(input.note, input.tester, input.text, status, t, cur.id);
    return getTesterFailure(cur.id as string)!;
  }
  const id = randomUUID();
  db.prepare(`INSERT INTO tester_failures (id, build_id, project_id, goal_id, pilot_id, item_id, criterion_id, text, note, tester, status, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`)
    .run(id, input.buildId, input.projectId, input.goalId, input.pilotId, input.itemId, input.criterionId, input.text, input.note, input.tester, t, t);
  return getTesterFailure(id)!;
}

/** An item that came back "pass" on a later paste: its open failure no longer waits. */
export function clearTesterFailure(buildId: string, itemId: string): void {
  db.prepare("UPDATE tester_failures SET status = 'dismissed', updated_at = ? WHERE build_id = ? AND item_id = ? AND status = 'open'").run(new Date().toISOString(), buildId, itemId);
}

export function setTesterFailureStatus(id: string, status: TesterFailureStatus, fixStageId = ''): void {
  db.prepare('UPDATE tester_failures SET status = ?, fix_stage_id = CASE WHEN ? != \'\' THEN ? ELSE fix_stage_id END, updated_at = ? WHERE id = ?')
    .run(status, fixStageId, fixStageId, new Date().toISOString(), id);
}

/** The Needs You line: what failed, in whose words. */
export function testerFailedLine(f: TesterFailure): string {
  const who = f.tester ? `${f.tester} reported` : 'A tester reported';
  const what = `${f.criterionId ? `${f.criterionId}: ` : ''}${f.text}`.replace(/\s+/g, ' ').trim().slice(0, 300);
  return `${who} this failed on a test build — ${what}${f.note ? ` — "${f.note.replace(/\s+/g, ' ').slice(0, 500)}"` : ''}`;
}
