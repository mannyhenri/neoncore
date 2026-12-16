/**
 * WHO IS TESTING A PREVIEW. A tester opens a preview from their own link (?nc_tester=<their token>);
 * the gate (preview-gate.ts) names them in a cookie of its own and notes each request here. The
 * owner's Testers tab then says "2 testing now: Rae, Sam" instead of a bare "live".
 *
 * One row per preview and tester: when they first came in, and when they were last seen. Someone
 * with the link but no tester token (the owner's own "Open") is nobody, and is not counted.
 */
import { createHmac, timingSafeEqual } from 'crypto';
import db from '../../db.js';

/** Seen within this long = "testing now". */
export const ACTIVE_MS = 2 * 60_000;
/** One write per tester and preview in this long, however many requests a page makes. */
const TOUCH_MS = 15_000;

export interface PreviewTester { testerId: string; name: string; firstSeen: string; lastSeen: string; active: boolean }

const touched = new Map<string, number>();

/** Note that a tester is in a preview, now. */
export function recordVisit(previewId: string, testerId: string, now = Date.now()): void {
  const k = `${previewId}:${testerId}`;
  if (now - (touched.get(k) ?? 0) < TOUCH_MS) return;
  touched.set(k, now);
  const t = new Date(now).toISOString();
  db.prepare(`INSERT INTO tester_preview_visits (preview_id, tester_id, first_seen, last_seen) VALUES (?,?,?,?)
              ON CONFLICT(preview_id, tester_id) DO UPDATE SET last_seen = excluded.last_seen`).run(previewId, testerId, t, t);
}

/** The testers who have opened a preview, the most recently seen first. */
export function testingNow(previewId: string, now = Date.now()): PreviewTester[] {
  const rows = db.prepare(`SELECT v.tester_id, v.first_seen, v.last_seen, t.name FROM tester_preview_visits v JOIN testers t ON t.id = v.tester_id
                           WHERE v.preview_id = ? ORDER BY v.last_seen DESC`).all(previewId) as { tester_id: string; first_seen: string; last_seen: string; name: string }[];
  return rows.map((r) => ({ testerId: r.tester_id, name: r.name, firstSeen: r.first_seen, lastSeen: r.last_seen, active: now - Date.parse(r.last_seen) < ACTIVE_MS }));
}

// The gate's cookie for "this browser is tester X": their id and a signature — never their link token.
const sign = (previewId: string, projectKey: string, testerId: string) =>
  createHmac('sha256', projectKey).update(`tester:${previewId}:${testerId}`).digest('base64url').slice(0, 32);

export function visitorCookie(previewId: string, projectKey: string, testerId: string): string {
  return `${testerId}.${sign(previewId, projectKey, testerId)}`;
}

/** The tester a visitor cookie names, '' when it is not one of ours. */
export function visitorOf(previewId: string, projectKey: string, cookie: string): string {
  const i = cookie.lastIndexOf('.');
  if (i <= 0) return '';
  const testerId = cookie.slice(0, i);
  const a = Buffer.from(cookie.slice(i + 1)); const b = Buffer.from(sign(previewId, projectKey, testerId));
  return a.length === b.length && timingSafeEqual(a, b) ? testerId : '';
}
