/**
 * HOW A PROJECT GETS IN FRONT OF A TESTER — the delivery profile. Per project, all optional; a project
 * with none can still cut a test build (its checks run, a test sheet is written) — it just has
 * nothing to start, nothing to build and nowhere to collect files.
 *
 *   · Run      how to start the app so it can be checked while running: a start command, a URL that
 *              answers once it is up, and how it is stopped again (a stop command, or left running).
 *   · Build    one entry per target (web, mac, android …): the command, and the pattern of the files
 *              it produces (`dist/*.zip`), relative to the repo.
 *   · Channel  `url` — the app is deployed somewhere; record where. `artifact` — collect the built
 *              files and the test sheet into a folder the owner sends on. `payload` — testers have
 *              the app installed already; a published build is fetched by it at launch
 *              (lib/payload-channel.ts).
 *   · Smoke    the short list of things a tester always tries, whatever the build contains.
 *
 * Every command here is written by the project's owner in settings — the same trust as a project's
 * test command. Nothing an agent or a tester submits ever lands in this table.
 */
import path from 'path';
import db from '../db.js';
import { normalizeRepoPath } from './resolve-agent.js';
import { RUN_TIMEOUT_MAX_MS } from './repo-access.js';
import { projectRepos } from './design-system-publish.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS delivery_profiles (
    project_id TEXT PRIMARY KEY,
    run TEXT NOT NULL DEFAULT 'null',
    build TEXT NOT NULL DEFAULT '[]',
    channel TEXT NOT NULL DEFAULT '{"kind":"none"}',
    smoke TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL
  );
`);

export const READINESS_TIMEOUT_DEFAULT_MS = 60_000;
export const READINESS_TIMEOUT_MAX_MS = 10 * 60_000;
export const BUILD_TIMEOUT_DEFAULT_MS = 15 * 60_000;
export const MAX_TARGETS = 12;
export const MAX_SMOKE = 40;
const MAX_COMMAND = 2000;

/** `command`: the stop command is run when the checks are over. `leave`: the app is left running (NeonCore's 30-minute run limit ends what it started). */
export const STOP_BEHAVIOURS = ['command', 'leave'] as const;
export type StopBehaviour = (typeof STOP_BEHAVIOURS)[number];

export interface RunProfile {
  /** Which of the project's repos the app is started in ('' = its primary repo). */
  repoPath: string;
  startCommand: string;
  /** Answers (any HTTP status below 500) once the app is up. '' = no way to tell: a short wait instead. */
  readinessUrl: string;
  readinessTimeoutMs: number;
  stop: StopBehaviour;
  stopCommand: string;
}
export interface BuildTarget {
  name: string;
  repoPath: string;
  command: string;
  /** The files the command produces, relative to the repo — a path or a glob (`dist/*.zip`). '' = nothing to collect. */
  artifact: string;
  timeoutMs: number;
}
export type Channel =
  | { kind: 'none' }
  | { kind: 'url'; url: string }
  | { kind: 'artifact'; folder: string }
  /** `folder` is what is served at `baseUrl` — directly, or once `publishCommand` (the owner's upload, '' = none) has run. */
  | { kind: 'payload'; folder: string; baseUrl: string; publishCommand: string };
export const CHANNEL_KINDS = ['none', 'url', 'artifact', 'payload'] as const;
export interface SmokeItem { id: string; text: string }

export interface DeliveryProfile {
  projectId: string;
  run: RunProfile | null;
  build: BuildTarget[];
  channel: Channel;
  smoke: SmokeItem[];
  updatedAt: string | null;
}

export class DeliveryProfileError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const json = <T,>(raw: unknown, fallback: T): T => { try { return (JSON.parse(String(raw ?? '')) as T) ?? fallback; } catch { return fallback; } };
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v : v == null ? '' : String(v)).trim().slice(0, max);
const oneLine = (v: unknown, max: number): string => text(v, max).replace(/\s+/g, ' ');

function httpUrl(v: unknown, what: string): string {
  const s = text(v, 2000);
  if (!s) return '';
  let u: URL;
  try { u = new URL(s); } catch { throw new DeliveryProfileError(`${what} is not a URL: ${s.slice(0, 80)}`); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new DeliveryProfileError(`${what} must start with http:// or https://`);
  return u.toString();
}

/** An artifact pattern: inside the repo, and only characters that need no quoting on any shell. */
export function validArtifactPattern(v: unknown): string | null {
  const s = text(v, 300).replace(/\\/g, '/');
  if (!s) return '';
  if (s.startsWith('/') || s.startsWith('-') || s.split('/').includes('..') || !/^[A-Za-z0-9._\-/*?+@]+$/.test(s)) return null;
  return s;
}

function clampMs(v: unknown, dflt: number, max: number): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return dflt;
  return Math.min(Math.max(Math.round(n), 1000), max);
}

/** One of the project's repos, as the project spells it ('' stays '' = the primary repo). */
function repoOf(projectId: string, v: unknown, what: string): string {
  const s = text(v, 1000).replace(/\/+$/, '');
  if (!s) return '';
  const hit = projectRepos(projectId).find((r) => normalizeRepoPath(r) === normalizeRepoPath(s));
  if (!hit) throw new DeliveryProfileError(`${what}: ${s} is not one of this project's repos`);
  return hit;
}

function normalizeRun(projectId: string, raw: unknown): RunProfile | null {
  if (raw == null || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const startCommand = text(r.startCommand, MAX_COMMAND);
  if (!startCommand) return null;                       // Run without a start command is Run not set
  const stopCommand = text(r.stopCommand, MAX_COMMAND);
  const stop: StopBehaviour = r.stop === 'command' || (r.stop === undefined && stopCommand) ? 'command' : 'leave';
  if (r.stop !== undefined && !(STOP_BEHAVIOURS as readonly string[]).includes(String(r.stop))) throw new DeliveryProfileError(`stop behaviour must be one of: ${STOP_BEHAVIOURS.join(', ')}`);
  if (stop === 'command' && !stopCommand) throw new DeliveryProfileError('stop behaviour "command" needs the stop command');
  return {
    repoPath: repoOf(projectId, r.repoPath, 'Run'), startCommand,
    readinessUrl: httpUrl(r.readinessUrl, 'The readiness URL'),
    readinessTimeoutMs: clampMs(r.readinessTimeoutMs, READINESS_TIMEOUT_DEFAULT_MS, READINESS_TIMEOUT_MAX_MS),
    stop, stopCommand: stop === 'command' ? stopCommand : '',
  };
}

function normalizeBuild(projectId: string, raw: unknown): BuildTarget[] {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw new DeliveryProfileError('build is a list of targets');
  if (raw.length > MAX_TARGETS) throw new DeliveryProfileError(`at most ${MAX_TARGETS} build targets`);
  const out: BuildTarget[] = [];
  for (const t of raw) {
    const r = (t ?? {}) as Record<string, unknown>;
    const name = oneLine(r.name, 60);
    const command = text(r.command, MAX_COMMAND);
    if (!name && !command) continue;
    if (!name || !/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/.test(name)) throw new DeliveryProfileError('a build target needs a name (letters, digits, spaces, . _ -)');
    if (!command) throw new DeliveryProfileError(`build target "${name}" needs its command`);
    if (out.some((x) => x.name.toLowerCase() === name.toLowerCase())) throw new DeliveryProfileError(`two build targets are called "${name}"`);
    const artifact = validArtifactPattern(r.artifact);
    if (artifact === null) throw new DeliveryProfileError(`build target "${name}": the artifact pattern is a path inside the repo (letters, digits, . _ - / * ? + @), like dist/*.zip`);
    out.push({ name, repoPath: repoOf(projectId, r.repoPath, `Build target "${name}"`), command, artifact, timeoutMs: clampMs(r.timeoutMs, BUILD_TIMEOUT_DEFAULT_MS, RUN_TIMEOUT_MAX_MS) });
  }
  return out;
}

function normalizeChannel(raw: unknown): Channel {
  if (raw == null || typeof raw !== 'object') return { kind: 'none' };
  const r = raw as Record<string, unknown>;
  const kind = String(r.kind ?? 'none');
  if (!(CHANNEL_KINDS as readonly string[]).includes(kind)) throw new DeliveryProfileError(`channel is one of: ${CHANNEL_KINDS.join(', ')}`);
  if (kind === 'url') {
    const url = httpUrl(r.url, 'The channel URL');
    if (!url) throw new DeliveryProfileError('channel "url" needs the URL');
    return { kind: 'url', url };
  }
  if (kind === 'artifact') {
    const folder = text(r.folder, 1000);
    if (!folder || !path.isAbsolute(folder) || /[\0\n\r]/.test(folder)) throw new DeliveryProfileError('channel "artifact" needs a folder, as a full path');
    return { kind: 'artifact', folder: path.normalize(folder) };
  }
  if (kind === 'payload') {
    const folder = text(r.folder, 1000);
    if (!folder || !path.isAbsolute(folder) || /[\0\n\r]/.test(folder)) throw new DeliveryProfileError('channel "payload" needs the folder that is published, as a full path');
    const base = httpUrl(r.baseUrl, 'The public URL');
    if (!base) throw new DeliveryProfileError('channel "payload" needs the public URL the folder is served at');
    const u = new URL(base);
    // The manifest and every file URL are built on it, and all of them are public.
    if (u.search || u.hash || u.username || u.password) throw new DeliveryProfileError('the public URL is an address only: no ?query, no #fragment, no user:password');
    return { kind: 'payload', folder: path.normalize(folder), baseUrl: u.toString().replace(/\/+$/, ''), publishCommand: text(r.publishCommand, MAX_COMMAND) };
  }
  return { kind: 'none' };
}

function normalizeSmoke(raw: unknown): SmokeItem[] {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw new DeliveryProfileError('the smoke list is a list');
  const out: SmokeItem[] = [];
  const used = new Set<string>();
  for (const s of raw) {
    const r = (typeof s === 'string' ? { text: s } : s ?? {}) as Record<string, unknown>;
    const t = oneLine(r.text, 300);
    if (!t) continue;
    let id = /^[A-Za-z0-9_-]{1,24}$/.test(String(r.id ?? '')) ? String(r.id) : '';
    if (!id || used.has(id)) { let n = out.length + 1; while (used.has(`s${n}`)) n++; id = `s${n}`; }
    used.add(id);
    out.push({ id, text: t });
  }
  if (out.length > MAX_SMOKE) throw new DeliveryProfileError(`at most ${MAX_SMOKE} smoke items — a smoke list is short`);
  return out;
}

export function deliveryProfile(projectId: string): DeliveryProfile {
  const r = projectId ? db.prepare('SELECT * FROM delivery_profiles WHERE project_id = ?').get(projectId) as Record<string, unknown> | undefined : undefined;
  // Stored values were validated on the way in; a repo since removed from the project falls back to the primary.
  const safe = <T,>(fn: () => T, fallback: T): T => { try { return fn(); } catch { return fallback; } };
  return {
    projectId,
    run: safe(() => normalizeRun(projectId, json(r?.run, null)), null),
    build: safe(() => normalizeBuild(projectId, json(r?.build, [])), []),
    channel: safe(() => normalizeChannel(json(r?.channel, null)), { kind: 'none' } as Channel),
    smoke: safe(() => normalizeSmoke(json(r?.smoke, [])), []),
    updatedAt: (r?.updated_at as string) ?? null,
  };
}

export interface DeliveryProfilePatch { run?: unknown; build?: unknown; channel?: unknown; smoke?: unknown }

/** Save the parts given; a part not named is kept. `run: null`, `build: []`, `channel: {kind:'none'}`, `smoke: []` clear one. */
export function saveDeliveryProfile(projectId: string, patch: DeliveryProfilePatch): DeliveryProfile {
  const cur = deliveryProfile(projectId);
  const next = {
    run: patch.run !== undefined ? normalizeRun(projectId, patch.run) : cur.run,
    build: patch.build !== undefined ? normalizeBuild(projectId, patch.build) : cur.build,
    channel: patch.channel !== undefined ? normalizeChannel(patch.channel) : cur.channel,
    smoke: patch.smoke !== undefined ? normalizeSmoke(patch.smoke) : cur.smoke,
  };
  db.prepare(`INSERT INTO delivery_profiles (project_id, run, build, channel, smoke, updated_at) VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(project_id) DO UPDATE SET run = excluded.run, build = excluded.build, channel = excluded.channel, smoke = excluded.smoke, updated_at = excluded.updated_at`)
    .run(projectId, JSON.stringify(next.run), JSON.stringify(next.build), JSON.stringify(next.channel), JSON.stringify(next.smoke), new Date().toISOString());
  return deliveryProfile(projectId);
}
