/**
 * THE TESTER LOOP — the rows (docs/plans/tester-loop.md, design: "Stage 1 — Feedback in, plan out").
 *
 * A project opts in with one PROJECT KEY (it goes into the feedback script and every tester link)
 * and the app ORIGINS allowed to post. The owner names testers; each gets a PERSONAL LINK
 * (/api/t/<key>/p/<token>) that their "my items" page and status rest on.
 *
 * Revoking:
 *   · a tester → their page is gone; what they sent stays;
 *   · the project key → intake answers 410; what is already queued is kept and still worked.
 *
 * Feedback text is the tester's — it is stored as written and only ever shown to a cartridge
 * fenced as untrusted data (classify.ts). Screenshots are files capped at 2 MB, deleted 90 days
 * after their item closes (sweepRetention).
 */
import { randomBytes, randomUUID, timingSafeEqual } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import db from '../../db.js';
import { readBuildSettings, mergeBuildSettings, type BuildSettings } from './build-settings.js';

export class TesterError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export const nowIso = () => new Date().toISOString();
export const SCREENSHOT_MAX_BYTES = 2 * 1024 * 1024;
export const NOTE_MAX = 4000;
export const CONSOLE_MAX = 20;
export const RETENTION_DAYS = 90;

/** Where screenshots live. Outside the repo and the database: they are the testers' pictures. */
export function screenshotDir(): string {
  const dir = process.env.NEONCORE_TESTER_DIR?.trim() || path.join(os.homedir(), '.neoncore', 'tester', 'screenshots');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const parse = <T>(s: unknown, fallback: T): T => { try { return s ? JSON.parse(String(s)) as T : fallback; } catch { return fallback; } };
const secret = () => randomBytes(18).toString('base64url');

/** Constant-time compare of two secrets. */
export function same(a: string, b: string): boolean {
  const x = Buffer.from(a); const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// ── the project's tester settings ────────────────────────────────────────────────────────

/** How to run the app for a preview (Stage 2, lib/tester/previews.ts). */
export interface PreviewRecipe {
  command: string; setup: string; dir: string; path: string; waitSec: number; backendUrl: string;
}

export interface TesterProject {
  projectId: string; key: string; origins: string[]; appUrl: string; plannerAgentId: string;
  revokedAt: string | null; createdAt: string; updatedAt: string;
  recipe: PreviewRecipe;
  /** Other Macs present it to send this hub their previews. */
  publishKey: string;
  /** Stage 3 — what the hub builds for testers: desktop, phones, simulators (lib/tester/build-settings.ts). */
  builds: BuildSettings;
  /** Keep "the app today" running for testers: a preview of the main branch that does not expire (previews.ts ensureStanding). */
  standing: boolean;
}

function toProject(r: Record<string, unknown>): TesterProject {
  return {
    projectId: String(r.project_id), key: String(r.key), origins: parse<string[]>(r.origins, []), appUrl: String(r.app_url ?? ''),
    plannerAgentId: String(r.planner_agent_id ?? ''), revokedAt: (r.revoked_at as string | null) ?? null,
    createdAt: String(r.created_at), updatedAt: String(r.updated_at),
    recipe: {
      command: String(r.preview_command ?? ''), setup: String(r.preview_setup ?? ''), dir: String(r.preview_dir ?? ''),
      path: String(r.preview_path ?? '') || '/', waitSec: Number(r.preview_wait_sec) || 90, backendUrl: String(r.preview_backend_url ?? ''),
    },
    publishKey: String(r.publish_key ?? ''),
    builds: readBuildSettings(r.build_settings, { kind: r.desktop_kind, baseVersion: r.desktop_base_version, appDir: r.desktop_app_dir }),
    standing: Number(r.preview_standing) === 1,
  };
}

export function getTesterProject(projectId: string): TesterProject | null {
  const r = db.prepare('SELECT * FROM tester_projects WHERE project_id = ?').get(projectId) as Record<string, unknown> | undefined;
  return r ? toProject(r) : null;
}

/** The project a key opens, revoked or not — the caller decides what a revoked key may still do. */
export function projectByKey(key: string): TesterProject | null {
  if (!key || key.length > 64) return null;
  const rows = db.prepare('SELECT * FROM tester_projects').all() as Record<string, unknown>[];
  const hit = rows.find((r) => same(String(r.key), key));
  return hit ? toProject(hit) : null;
}

/** An origin as the browser sends it: scheme://host[:port], nothing after. '' when it is not one. */
export function normaliseOrigin(raw: string): string {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:' && u.protocol !== 'tauri:') return '';
    return u.origin === 'null' ? `${u.protocol}//${u.host}` : u.origin;
  } catch { return ''; }
}

/** The origins a QA target of the project already names — the sensible first guess. */
function qaOriginsOf(projectId: string): string[] {
  try {
    const rows = db.prepare('SELECT base_url FROM qa_targets WHERE project_id = ?').all(projectId) as { base_url: string }[];
    return [...new Set(rows.map((r) => normaliseOrigin(r.base_url)).filter(Boolean))];
  } catch { return []; }
}

/**
 * A first guess at the preview recipe from the project's QA target: its start command (its port
 * made $PORT when it names the target's port), its folder inside the repo, and the landing path.
 */
function qaStartOf(projectId: string): { command: string; dir: string; path: string; waitSec: number } {
  try {
    const r = db.prepare(`SELECT base_url, start_command, start_dir, start_wait_sec FROM qa_targets WHERE project_id = ? ORDER BY created_at LIMIT 1`).get(projectId) as
      { base_url: string; start_command: string; start_dir: string; start_wait_sec: number } | undefined;
    if (!r) return { command: '', dir: '', path: '/', waitSec: 90 };
    let landing = '/'; let port = '';
    try { const u = new URL(r.base_url); landing = u.pathname || '/'; port = u.port; } catch { /* not a URL */ }
    const command = port ? r.start_command.replace(new RegExp(`\\b${port}\\b`, 'g'), '$PORT') : r.start_command;
    const repo = (db.prepare('SELECT primary_repo FROM projects WHERE id = ?').get(projectId) as { primary_repo?: string } | undefined)?.primary_repo ?? '';
    const dir = r.start_dir && repo && r.start_dir.startsWith(repo) ? r.start_dir.slice(repo.length).replace(/^\/+/, '') : '';
    return { command, dir, path: landing, waitSec: Math.max(30, Number(r.start_wait_sec) || 90) };
  } catch { return { command: '', dir: '', path: '/', waitSec: 90 }; }
}

/** Turn testing on for a project (idempotent): a key, and the QA target's origins as a start. */
export function enableTesting(projectId: string): TesterProject {
  if (!db.prepare('SELECT 1 FROM projects WHERE id = ?').get(projectId)) throw new TesterError('project not found', 404);
  // Epics finished while the project sent nothing to testers were recorded as delivered with that note
  // (epic-delivery.ts): turning testing on sends them now, like any finished epic — a tester can then
  // test them and sign them off. Nothing a tester already has is sent again.
  try {
    db.prepare(`DELETE FROM tester_epic_deliveries WHERE project_id = ? AND status = 'delivered' AND note = 'the project sends nothing to testers'`).run(projectId);
  } catch { /* no epic was ever held */ }
  const have = getTesterProject(projectId);
  if (have && !have.revokedAt) return have;
  const t = nowIso();
  if (have) {
    // Re-enabling after a revoke is a NEW key: the old one was revoked because it leaked or was done.
    db.prepare('UPDATE tester_projects SET key = ?, publish_key = ?, revoked_at = NULL, updated_at = ? WHERE project_id = ?').run(secret(), secret(), t, projectId);
  } else {
    const origins = qaOriginsOf(projectId);
    const qa = qaStartOf(projectId);
    db.prepare(`INSERT INTO tester_projects (project_id, key, origins, app_url, publish_key, preview_command, preview_dir, preview_path, preview_wait_sec, created_at, updated_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run(projectId, secret(), JSON.stringify(origins), origins[0] ?? '', secret(), qa.command, qa.dir, qa.path, qa.waitSec, t, t);
  }
  return getTesterProject(projectId)!;
}

export function updateTesterProject(projectId: string, patch: { origins?: unknown; appUrl?: unknown; plannerAgentId?: unknown; recipe?: unknown; builds?: unknown; standing?: unknown }): TesterProject {
  const have = getTesterProject(projectId);
  if (!have) throw new TesterError('testing is not turned on for this project', 404);
  const sets: string[] = []; const vals: unknown[] = [];
  if (patch.origins !== undefined) {
    if (!Array.isArray(patch.origins)) throw new TesterError('origins must be a list');
    const bad = patch.origins.filter((o) => !normaliseOrigin(String(o ?? '')));
    if (bad.length) throw new TesterError(`not an origin (scheme://host[:port]): ${bad.join(', ')}`);
    sets.push('origins = ?'); vals.push(JSON.stringify([...new Set(patch.origins.map((o) => normaliseOrigin(String(o))))]));
  }
  if (patch.appUrl !== undefined) {
    const u = String(patch.appUrl ?? '').trim();
    if (u && !normaliseOrigin(u)) throw new TesterError('the app URL must be an http(s) address');
    sets.push('app_url = ?'); vals.push(u);
  }
  if (patch.plannerAgentId !== undefined) { sets.push('planner_agent_id = ?'); vals.push(String(patch.plannerAgentId ?? '').trim()); }
  if (patch.standing !== undefined) { sets.push('preview_standing = ?'); vals.push(patch.standing === true ? 1 : 0); }
  if (patch.recipe !== undefined) {
    if (!patch.recipe || typeof patch.recipe !== 'object') throw new TesterError('recipe must be an object');
    const r = patch.recipe as Record<string, unknown>;
    const text = (k: string, n = 2000) => String(r[k] ?? '').trim().slice(0, n);
    if ('command' in r) { sets.push('preview_command = ?'); vals.push(text('command')); }
    if ('setup' in r) { sets.push('preview_setup = ?'); vals.push(text('setup')); }
    if ('dir' in r) {
      const d = text('dir', 300).replace(/^\/+/, '');
      if (d.split(/[\\/]/).includes('..')) throw new TesterError('the preview folder must be inside the repo');
      sets.push('preview_dir = ?'); vals.push(d);
    }
    if ('path' in r) { const lp = text('path', 300) || '/'; sets.push('preview_path = ?'); vals.push(lp.startsWith('/') ? lp : `/${lp}`); }
    if ('waitSec' in r) { sets.push('preview_wait_sec = ?'); vals.push(Math.min(900, Math.max(5, Number(r.waitSec) || 90))); }
    if ('backendUrl' in r) {
      const u = text('backendUrl', 500);
      if (u && !normaliseOrigin(u)) throw new TesterError('the backend URL must be an http(s) address');
      sets.push('preview_backend_url = ?'); vals.push(u);
    }
  }
  if (patch.builds !== undefined) {
    const cur = getTesterProject(projectId)!.builds;
    sets.push('build_settings = ?'); vals.push(JSON.stringify(mergeBuildSettings(cur, patch.builds)));
  }
  if (sets.length) db.prepare(`UPDATE tester_projects SET ${sets.join(', ')}, updated_at = ? WHERE project_id = ?`).run(...vals, nowIso(), projectId);
  return getTesterProject(projectId)!;
}

/** Revoke the project key: intake stops (410); queued and grouped feedback is kept and still worked. */
export function revokeProjectKey(projectId: string): TesterProject {
  if (!getTesterProject(projectId)) throw new TesterError('testing is not turned on for this project', 404);
  db.prepare('UPDATE tester_projects SET revoked_at = ?, updated_at = ? WHERE project_id = ?').run(nowIso(), nowIso(), projectId);
  return getTesterProject(projectId)!;
}

// ── testers ──────────────────────────────────────────────────────────────────────────────

export interface Tester { id: string; projectId: string; name: string; token: string; revokedAt: string | null; createdAt: string }

const toTester = (r: Record<string, unknown>): Tester => ({
  id: String(r.id), projectId: String(r.project_id), name: String(r.name), token: String(r.token),
  revokedAt: (r.revoked_at as string | null) ?? null, createdAt: String(r.created_at),
});

export function listTesters(projectId: string): Tester[] {
  return (db.prepare('SELECT * FROM testers WHERE project_id = ? ORDER BY created_at').all(projectId) as Record<string, unknown>[]).map(toTester);
}
export function getTester(id: string): Tester | null {
  const r = db.prepare('SELECT * FROM testers WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return r ? toTester(r) : null;
}

export function addTester(projectId: string, name: unknown): Tester {
  if (!getTesterProject(projectId)) throw new TesterError('turn testing on for this project first', 404);
  const n = String(name ?? '').trim().slice(0, 80);
  if (!n) throw new TesterError('give the tester a name');
  const id = randomUUID();
  db.prepare('INSERT INTO testers (id, project_id, name, token, created_at) VALUES (?,?,?,?,?)').run(id, projectId, n, secret(), nowIso());
  return getTester(id)!;
}

export function revokeTester(id: string): Tester {
  if (!getTester(id)) throw new TesterError('tester not found', 404);
  db.prepare('UPDATE testers SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?').run(nowIso(), id);
  return getTester(id)!;
}

/** The live (unrevoked) tester a token names inside a project, or null. */
export function testerByToken(projectId: string, token: string): Tester | null {
  if (!token || token.length > 64) return null;
  const rows = db.prepare('SELECT * FROM testers WHERE project_id = ? AND revoked_at IS NULL').all(projectId) as Record<string, unknown>[];
  const hit = rows.find((r) => same(String(r.token), token));
  return hit ? toTester(hit) : null;
}

// ── feedback ─────────────────────────────────────────────────────────────────────────────

export type FeedbackState = 'received' | 'classifying' | 'grouped' | 'failed';

export interface ConsoleLine { kind: 'error' | 'request'; text: string; at?: number }

export interface Feedback {
  id: string; projectId: string; testerId: string; note: string; url: string; build: string; feature: string;
  console: ConsoleLine[]; userAgent: string; screenshot: string; groupId: string; state: FeedbackState;
  classification: Classification | null; error: string; createdAt: string; updatedAt: string; closedAt: string | null;
  /** What this tester said about the fix that reached them (lib/tester/checks.ts). */
  checkState: '' | 'confirmed' | 'still_broken'; checkedDelivery: string; checkedAt: string | null;
}

export interface Classification {
  kind: 'bug' | 'change' | 'question' | 'noise';
  title: string;
  summary: string;
  duplicateOf: string;
  sourceFeature: string;
  size: 'small' | 'medium' | 'large';
  reason: string;
  /** WHY (lib/tester/briefs.ts trends): the app is wrong, the tester used it differently (a learning curve), or unclear. */
  cause?: 'defect' | 'usage' | 'unclear';
  causeReason?: string;
}

function toFeedback(r: Record<string, unknown>): Feedback {
  return {
    id: String(r.id), projectId: String(r.project_id), testerId: String(r.tester_id ?? ''), note: String(r.note),
    url: String(r.url ?? ''), build: String(r.build ?? ''), feature: String(r.feature ?? ''),
    console: parse<ConsoleLine[]>(r.console, []), userAgent: String(r.user_agent ?? ''), screenshot: String(r.screenshot ?? ''),
    groupId: String(r.group_id ?? ''), state: String(r.state) as FeedbackState,
    classification: parse<Classification | null>(r.classification, null), error: String(r.error ?? ''),
    createdAt: String(r.created_at), updatedAt: String(r.updated_at), closedAt: (r.closed_at as string | null) ?? null,
    checkState: r.check_state === 'confirmed' || r.check_state === 'still_broken' ? r.check_state : '',
    checkedDelivery: String(r.checked_delivery ?? ''), checkedAt: (r.checked_at as string | null) ?? null,
  };
}

export function getFeedback(id: string): Feedback | null {
  const r = db.prepare('SELECT * FROM tester_feedback WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return r ? toFeedback(r) : null;
}
export function listFeedback(projectId: string, limit = 200): Feedback[] {
  return (db.prepare('SELECT * FROM tester_feedback WHERE project_id = ? ORDER BY created_at DESC LIMIT ?').all(projectId, limit) as Record<string, unknown>[]).map(toFeedback);
}
export function feedbackOfTester(testerId: string): Feedback[] {
  return (db.prepare('SELECT * FROM tester_feedback WHERE tester_id = ? ORDER BY created_at DESC LIMIT 200').all(testerId) as Record<string, unknown>[]).map(toFeedback);
}
export function feedbackOfGroup(groupId: string): Feedback[] {
  return (db.prepare('SELECT * FROM tester_feedback WHERE group_id = ? ORDER BY created_at').all(groupId) as Record<string, unknown>[]).map(toFeedback);
}

/**
 * What other testers said about an issue: "me too" (same) or "didn't experience this" (works).
 * Said on feedback before it was sorted (kept under `f:<feedback id>`), it follows that feedback
 * into its issue. One answer per tester: the one given on the issue itself wins, else their newest.
 */
export interface Reaction { testerId: string; verdict: 'same' | 'works'; note: string; at: string }
export function reactionsOf(groupId: string): Reaction[] {
  const rows = db.prepare(`SELECT group_id, tester_id, verdict, note, updated_at FROM tester_confirmations
                           WHERE group_id = ? OR group_id IN (SELECT 'f:' || id FROM tester_feedback WHERE group_id = ?) ORDER BY updated_at`)
    .all(groupId, groupId) as { group_id: string; tester_id: string; verdict: 'same' | 'works'; note: string; updated_at: string }[];
  const by = new Map<string, (typeof rows)[number]>();
  for (const r of rows) { const had = by.get(r.tester_id); if (!had || r.group_id === groupId || had.group_id !== groupId) by.set(r.tester_id, r); }
  return [...by.values()].map((r) => ({ testerId: r.tester_id, verdict: r.verdict, note: r.note, at: r.updated_at }));
}

export function setFeedback(id: string, fields: Partial<{ state: FeedbackState; groupId: string; classification: Classification | null; error: string; closedAt: string | null }>): void {
  const map: Record<string, string> = { state: 'state', groupId: 'group_id', classification: 'classification', error: 'error', closedAt: 'closed_at' };
  const sets: string[] = []; const vals: unknown[] = [];
  for (const [k, v] of Object.entries(fields)) {
    sets.push(`${map[k]} = ?`);
    vals.push(k === 'classification' ? (v ? JSON.stringify(v) : '') : v);
  }
  if (!sets.length) return;
  db.prepare(`UPDATE tester_feedback SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).run(...vals, nowIso(), id);
}

/**
 * The page address as stored: the tester's personal token (?nc_tester=…, in the query or the hash)
 * is removed — it is their credential, and the address is shown to cartridges and the owner.
 */
export function cleanUrl(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.slice(0, 1000) : '';
  if (!s) return '';
  try {
    const u = new URL(s);
    u.searchParams.delete('nc_tester');
    if (u.hash.includes('nc_tester=')) {
      const h = new URLSearchParams(u.hash.replace(/^#/, ''));
      if (h.has('nc_tester')) { h.delete('nc_tester'); u.hash = h.toString(); }
      else u.hash = u.hash.replace(/[?&]?nc_tester=[^&]*/g, '');
    }
    return u.toString();
  } catch { return s.replace(/nc_tester=[^&#]*/g, 'nc_tester=removed'); }
}

const clip = (v: unknown, n: number) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, n);

/** What a console capture may hold: at most 20 lines of at most 500 characters, of two kinds. */
export function cleanConsole(raw: unknown): ConsoleLine[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(-CONSOLE_MAX).flatMap((e): ConsoleLine[] => {
    if (!e || typeof e !== 'object') return [];
    const o = e as Record<string, unknown>;
    const kind = o.kind === 'request' ? 'request' : o.kind === 'error' ? 'error' : null;
    const text = clip(o.text, 500).trim();
    if (!kind || !text) return [];
    return [{ kind, text, ...(typeof o.at === 'number' ? { at: o.at } : {}) }];
  });
}

/** A screenshot as a data URL (png/jpeg/webp) → its bytes; throws over 2 MB or on anything else. */
export function decodeScreenshot(raw: unknown): { buf: Buffer; ext: string } | null {
  if (raw == null || raw === '') return null;
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(raw));
  if (!m) throw new TesterError('the screenshot must be a PNG, JPEG or WebP image');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > SCREENSHOT_MAX_BYTES) throw new TesterError('the screenshot is larger than 2 MB', 413);
  if (buf.length === 0) throw new TesterError('the screenshot is empty');
  return { buf, ext: m[1] === 'jpeg' ? 'jpg' : m[1] };
}

export interface FeedbackInput {
  note?: unknown; url?: unknown; build?: unknown; feature?: unknown; console?: unknown; screenshot?: unknown; userAgent?: unknown;
}

export function createFeedback(projectId: string, testerId: string, input: FeedbackInput): Feedback {
  const note = clip(input.note, NOTE_MAX).trim();
  if (!note) throw new TesterError('write what you noticed');
  const shot = decodeScreenshot(input.screenshot);
  const id = randomUUID(); const t = nowIso();
  let file = '';
  if (shot) {
    file = `${id}.${shot.ext}`;
    fs.writeFileSync(path.join(screenshotDir(), file), shot.buf, { mode: 0o600 });
  }
  const unknownish = (v: unknown) => { const s = clip(v, 120).trim(); return s.toLowerCase() === 'unknown' ? '' : s; };
  db.prepare(`INSERT INTO tester_feedback (id, project_id, tester_id, note, url, build, feature, console, user_agent, screenshot, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, projectId, testerId, note, cleanUrl(input.url), unknownish(input.build), unknownish(input.feature),
      JSON.stringify(cleanConsole(input.console)), clip(input.userAgent, 300), file, t, t);
  return getFeedback(id)!;
}

export function screenshotPath(f: Pick<Feedback, 'screenshot'>): string | null {
  if (!f.screenshot || f.screenshot.includes('/') || f.screenshot.includes('\\')) return null;
  const p = path.join(screenshotDir(), f.screenshot);
  return fs.existsSync(p) ? p : null;
}

// ── messages (the "needs info" thread) ───────────────────────────────────────────────────

export interface TesterMessage { id: string; feedbackId: string; author: 'owner' | 'tester'; text: string; createdAt: string }

export function messagesOf(feedbackId: string): TesterMessage[] {
  return (db.prepare('SELECT * FROM tester_messages WHERE feedback_id = ? ORDER BY created_at, rowid').all(feedbackId) as Record<string, unknown>[])
    .map((r) => ({ id: String(r.id), feedbackId: String(r.feedback_id), author: r.author === 'owner' ? 'owner' : 'tester', text: String(r.text), createdAt: String(r.created_at) }));
}

export function addMessage(feedbackId: string, author: 'owner' | 'tester', text: unknown): TesterMessage {
  if (!getFeedback(feedbackId)) throw new TesterError('feedback not found', 404);
  const body = clip(text, 2000).trim();
  if (!body) throw new TesterError('write a message');
  const id = randomUUID();
  db.prepare('INSERT INTO tester_messages (id, feedback_id, author, text, created_at) VALUES (?,?,?,?,?)').run(id, feedbackId, author, body, nowIso());
  return messagesOf(feedbackId).find((m) => m.id === id)!;
}

// ── retention ────────────────────────────────────────────────────────────────────────────

/** Delete screenshots of items closed more than 90 days ago. Returns how many went. */
export function sweepRetention(now = Date.now()): number {
  const cutoff = new Date(now - RETENTION_DAYS * 86_400_000).toISOString();
  const rows = db.prepare(`SELECT id, screenshot FROM tester_feedback WHERE screenshot != '' AND closed_at IS NOT NULL AND closed_at < ?`).all(cutoff) as { id: string; screenshot: string }[];
  for (const r of rows) {
    const p = screenshotPath(r);
    try { if (p) fs.unlinkSync(p); } catch { /* already gone */ }
    db.prepare(`UPDATE tester_feedback SET screenshot = '' WHERE id = ?`).run(r.id);
  }
  return rows.length;
}
