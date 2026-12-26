/**
 * THE SESSION IS THE ADDRESS.
 *
 * A cartridge is one row per machine + repo + engine, and it stays that way. But several
 * sessions of one engine can run in one repo at once (two Claude Code terminals in one
 * checkout), and they all register into that one row: `agents.session_id`, `inbox_pid` and
 * `inbox_token` each hold whichever session reported last, and the "primary" relay socket is
 * whichever joined last. A message for the cartridge therefore went to whichever session
 * happened to win — a Codex peer in a confer with one Claude session wrote into the other.
 *
 * This module keeps one record per live session of a cartridge, each with its own delivery
 * channel (its relay socket and/or its addressed inbox), and decides which session a message
 * is for. `sendCommandToAgent` asks here; nothing else picks a session.
 *
 * ── How a session is recognised ────────────────────────────────────────────────────────
 * Three identities name the same session, and each reporter knows only some of them:
 *   - the relay id (`relay-<pid>`): the relay process that owns the PTY. Its socket joins
 *     with this id, so a command can be emitted to exactly that relay.
 *   - the engine pid: the claude/codex process. For Claude it is also the inbox pid
 *     (/tmp/cc-socks/<pid>.sock). Hooks and the MCP server find it by walking their own
 *     process ancestry, so a session that started before this existed gets its own record
 *     at its next hook event, with no restart.
 *   - the engine's session id (the UUID in hook payloads). It changes on /clear and survives
 *     a resume, so it is a label and a lookup key, never the physical identity.
 * `touchSession` merges records that turn out to be one session.
 *
 * ── Lone session = unchanged ───────────────────────────────────────────────────────────
 * With zero or one live session, `planDelivery` answers "legacy" and the old delivery chain
 * runs untouched. Sessions only change routing when a cartridge really has more than one.
 */
import crypto from 'node:crypto';
import db from '../db.js';
import { inboxReachable } from './inbox-client.js';
import { isLocalMachine } from './machine-locality.js';

export interface SessionRow {
  id: string;
  agent_id: string;
  engine_session_id: string;
  relay_id: string;
  engine_pid: number;
  inbox_pid: number;
  inbox_token: string;
  first_prompt: string;
  last_prompt: string;
  is_primary: number;
  started_at: string;
  last_seen: string;
  ended_at: string | null;
  ended_reason: string;
  merged_into: string;
  /** When a PERSON last typed in this terminal ('' = never: only NeonCore has sent it anything). */
  person_at: string;
}

/** What the API and the dashboard see. Never carries the inbox token or a pid. */
export interface CartridgeSession {
  /** The address: pass it as `sessionId` / `targetSessionId` to reach exactly this session. */
  id: string;
  agentId: string;
  engine: string;
  /** The engine's own session id (Claude Code's UUID), when a hook has reported it. */
  engineSessionId: string;
  /** Short form for a human to recognise: 8 chars of the engine session id, else the relay id. */
  shortId: string;
  /** What it is working on: the confer it is pinned to, else its first prompt. */
  label: string;
  labelSource: 'confer' | 'prompt' | 'none';
  startedAt: string;
  lastSeen: string;
  /** Gets workflow steps and dashboard prompts when no session is named. */
  primary: boolean;
  /** The running confer this session is pinned to, or ''. */
  conferId: string;
  /** Its own channel: 'relay' (identified socket), 'inbox' (addressed inbox), or 'shared' (none of its own). */
  channel: 'relay' | 'inbox' | 'shared';
}

// When a person last typed in a terminal. NeonCore keeps its own work (Lightspeed, a feature's
// requests) out of the terminals somebody is using: "the epic on lightspeed shouldn't require any
// interactions from me", and its prompts were landing in the chat he was typing in.

/**
 * A prompt that reached the terminal from NeonCore or another agent — a planner request, a peer's
 * message, a fresh-session /clear, a background task's notice — rather than one a person typed.
 * The relay delivers long text as a paste, so the wrapper is looked through.
 */
export const sentByNeonCore = (text: string): boolean =>
  /^\s*(<pasted_content[^>]*>\s*)?(\[NeonCore\b|\[Message from\b|\/clear\b|<task-notification>|<system-reminder>)/i.test(String(text || ''));

try { db.prepare('SELECT person_at FROM cartridge_sessions LIMIT 1').get(); } catch {
  db.exec("ALTER TABLE cartridge_sessions ADD COLUMN person_at TEXT NOT NULL DEFAULT ''");
  // A terminal that already had a person's prompt: theirs from the start.
  const mark = db.prepare('UPDATE cartridge_sessions SET person_at = last_seen WHERE id = ?');
  for (const r of db.prepare('SELECT id, first_prompt, last_prompt FROM cartridge_sessions').all() as { id: string; first_prompt: string; last_prompt: string }[]) {
    if ([r.first_prompt, r.last_prompt].some((t) => t && !sentByNeonCore(t))) mark.run(r.id);
  }
}

/** How long a terminal a person typed in stays theirs: NeonCore sends it none of its own work. */
export const PERSON_QUIET_MS = 30 * 60_000;

/** Did a person type in this session within `withinMs` (any time at all, when omitted)? */
export function personUses(sessionId: string, withinMs?: number, now = Date.now()): boolean {
  const r = db.prepare('SELECT person_at FROM cartridge_sessions WHERE id = ?').get(sessionId) as { person_at?: string } | undefined;
  if (!r?.person_at) return false;
  return withinMs === undefined || now - new Date(r.person_at).getTime() < withinMs;
}

// ── Seams (set by ws.ts; this module must not import it — ws.ts imports us) ────────────
let relaySocketLive: (agentId: string, relayId: string) => boolean = () => false;
let notifyChanged: (agentId: string) => void = () => {};

/** ws.ts tells us how to ask "is this relay's own socket connected right now?". */
export function setRelaySocketProbe(fn: (agentId: string, relayId: string) => boolean): void {
  relaySocketLive = fn;
}
/** ws.ts tells us how to push a cartridge's session list to the dashboards. */
export function setSessionsChangedNotifier(fn: (agentId: string) => void): void {
  notifyChanged = fn;
}
function changed(agentId: string): void {
  try { notifyChanged(agentId); } catch { /* a dashboard push must never break a register */ }
}

/** How long a session with no channel of its own counts as live after its last report. */
function liveWindowMs(): number {
  const v = Number(process.env.NEONCORE_SESSION_LIVE_MS);
  return Number.isFinite(v) && v > 0 ? v : 10 * 60_000;
}
/** A record nobody has heard from for this long is closed rather than kept forever. */
const STALE_MS = 24 * 60 * 60_000;

const RELAY_ID = /^relay-\d+$/;
const posInt = (v: unknown): number => (Number.isSafeInteger(v) && (v as number) > 0 ? (v as number) : 0);
const clip = (s: string, n: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

function agentInfo(agentId: string): { machine: string; agent_type: string } | undefined {
  return db.prepare('SELECT machine, agent_type FROM agents WHERE id = ?').get(agentId) as
    | { machine: string; agent_type: string } | undefined;
}

function openRows(agentId: string): SessionRow[] {
  return db.prepare(
    "SELECT * FROM cartridge_sessions WHERE agent_id = ? AND ended_at IS NULL ORDER BY last_seen DESC",
  ).all(agentId) as SessionRow[];
}

function rowById(id: string): SessionRow | undefined {
  let row = db.prepare('SELECT * FROM cartridge_sessions WHERE id = ?').get(id) as SessionRow | undefined;
  // Follow merges: two records that turned out to be one session keep both ids valid.
  for (let hops = 0; row && row.merged_into && hops < 5; hops++) {
    row = db.prepare('SELECT * FROM cartridge_sessions WHERE id = ?').get(row.merged_into) as SessionRow | undefined;
  }
  return row;
}

// ── Recording ──────────────────────────────────────────────────────────────────────────

export interface SessionReport {
  /** The engine's session id from a hook payload. An old relay's `relay-<pid>` placeholder is read as its relay id. */
  engineSessionId?: unknown;
  relayId?: unknown;
  enginePid?: unknown;
  inboxPid?: unknown;
  inboxToken?: unknown;
}

/**
 * A reporter (relay, hook, MCP) said something about a session of this cartridge: find its
 * record or open one, fold in what the report knows, and mark it seen. Returns the record, or
 * null when the report names no session at all (nothing to hang a record on).
 */
export function touchSession(agentId: string, report: SessionReport): SessionRow | null {
  const info = agentInfo(agentId);
  if (!info) return null;
  let sid = typeof report.engineSessionId === 'string' ? report.engineSessionId.trim() : '';
  let relayId = typeof report.relayId === 'string' && RELAY_ID.test(report.relayId.trim()) ? report.relayId.trim() : '';
  if (RELAY_ID.test(sid)) { relayId = relayId || sid; sid = ''; }
  // Only Claude Code binds an addressed inbox (routes/agents.ts INBOX_ENGINES).
  const inboxCapable = info.agent_type === 'claude';
  const inboxPid = inboxCapable ? posInt(report.inboxPid) : 0;
  const inboxToken = inboxCapable && typeof report.inboxToken === 'string' ? report.inboxToken : '';
  const enginePid = posInt(report.enginePid) || inboxPid;
  if (!sid && !relayId && !enginePid) return null;
  // A record is opened for a PROCESS (a relay, an engine): an engine session id alone says
  // nothing about where it runs, and a headless run in the repo would count as a second session
  // of a cartridge that has one. Known ids are still refreshed.
  if (!relayId && !enginePid) {
    const known = (db.prepare(
      "SELECT * FROM cartridge_sessions WHERE agent_id = ? AND engine_session_id = ? AND ended_at IS NULL AND merged_into = ''",
    ).get(agentId, sid) as SessionRow | undefined);
    if (!known) return null;
    db.prepare('UPDATE cartridge_sessions SET last_seen = ? WHERE id = ?').run(new Date().toISOString(), known.id);
    return rowById(known.id)!;
  }

  const now = new Date().toISOString();
  const all = db.prepare(
    "SELECT * FROM cartridge_sessions WHERE agent_id = ? AND merged_into = '' ORDER BY (ended_at IS NULL) DESC, last_seen DESC",
  ).all(agentId) as SessionRow[];
  const byRelay = relayId ? all.find((r) => r.relay_id === relayId) : undefined;
  const byPid = enginePid ? all.find((r) => !r.ended_at && (r.engine_pid === enginePid || r.inbox_pid === enginePid)) : undefined;
  const bySid = sid ? all.find((r) => r.engine_session_id === sid) : undefined;
  let target = byRelay ?? byPid ?? bySid;
  let structural = false;

  if (!target) {
    const id = crypto.randomBytes(4).toString('hex');
    db.prepare(
      `INSERT INTO cartridge_sessions (id, agent_id, engine_session_id, relay_id, engine_pid, inbox_pid, inbox_token, started_at, last_seen)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, agentId, sid, relayId, enginePid, inboxPid, inboxToken, now, now);
    changed(agentId);
    return rowById(id)!;
  }

  // The same session seen under two identities (an old relay's record and the one a hook
  // opened, or a resumed session's earlier record): keep `target`, fold the others in.
  for (const other of [byRelay, byPid, bySid]) {
    if (!other || other.id === target.id) continue;
    // A different relay or a different live process is a different session, not a duplicate.
    if (other.relay_id && target.relay_id && other.relay_id !== target.relay_id && !other.ended_at) continue;
    target = {
      ...target,
      relay_id: target.relay_id || other.relay_id,
      engine_pid: target.engine_pid || other.engine_pid,
      inbox_pid: target.inbox_pid || other.inbox_pid,
      inbox_token: target.inbox_token || other.inbox_token,
      first_prompt: target.first_prompt || other.first_prompt,
      last_prompt: target.last_prompt || other.last_prompt,
      is_primary: target.is_primary || (other.ended_at ? 0 : other.is_primary),
      started_at: other.started_at < target.started_at && !other.ended_at ? other.started_at : target.started_at,
    };
    db.prepare("UPDATE cartridge_sessions SET ended_at = COALESCE(ended_at, ?), ended_reason = 'merged', merged_into = ?, is_primary = 0 WHERE id = ?")
      .run(now, target.id, other.id);
    db.prepare('UPDATE cartridge_session_links SET session_key = ? WHERE session_key = ?').run(target.id, other.id);
    db.prepare('UPDATE cartridge_session_links SET peer_session_key = ? WHERE peer_session_key = ?').run(target.id, other.id);
    structural = true;
  }

  // A new engine session id on a known process is /clear (or a fresh session in the same
  // terminal): the same address, a new conversation — so what it "is working on" starts over.
  const sidChanged = Boolean(sid && target.engine_session_id && target.engine_session_id !== sid);
  if (sidChanged) { target.first_prompt = ''; target.last_prompt = ''; }
  if (target.ended_at || sidChanged || (sid && !target.engine_session_id) || (relayId && !target.relay_id)) structural = true;

  db.prepare(
    `UPDATE cartridge_sessions SET engine_session_id = ?, relay_id = ?, engine_pid = ?, inbox_pid = ?, inbox_token = ?,
       first_prompt = ?, last_prompt = ?, is_primary = ?, started_at = ?, last_seen = ?, ended_at = NULL, ended_reason = ''
     WHERE id = ?`,
  ).run(
    sid || target.engine_session_id, relayId || target.relay_id, enginePid || target.engine_pid,
    inboxPid || target.inbox_pid, inboxToken || target.inbox_token,
    target.first_prompt, target.last_prompt, target.is_primary, target.started_at, now, target.id,
  );
  if (structural) changed(agentId);
  return rowById(target.id)!;
}

/** The session is gone (SessionEnd, or its relay stayed disconnected). Its record is closed, not deleted. */
export function endSessionRecord(agentId: string, ref: { engineSessionId?: string; relayId?: string }, reason: string): void {
  const rows = openRows(agentId).filter((r) =>
    (ref.relayId && r.relay_id === ref.relayId) || (ref.engineSessionId && r.engine_session_id === ref.engineSessionId));
  if (!rows.length) return;
  const now = new Date().toISOString();
  for (const r of rows) {
    db.prepare('UPDATE cartridge_sessions SET ended_at = ?, ended_reason = ?, is_primary = 0 WHERE id = ?').run(now, reason, r.id);
  }
  changed(agentId);
}

/**
 * A relay's socket stayed gone past the grace window. Its session is closed — unless its inbox
 * still answers: the relay's websocket and the session's own inbox fail independently, and a
 * session we can still write to has not ended.
 */
export function relayDisconnected(agentId: string, relayId: string): void {
  const info = agentInfo(agentId);
  const local = info ? isLocalMachine(info.machine) : false;
  const gone = openRows(agentId).filter((r) => r.relay_id === relayId && !hasInbox(r, local));
  if (!gone.length) return;
  const now = new Date().toISOString();
  for (const r of gone) {
    db.prepare("UPDATE cartridge_sessions SET ended_at = ?, ended_reason = 'relay-disconnected', is_primary = 0 WHERE id = ?").run(now, r.id);
  }
  changed(agentId);
}

/** A prompt reached this session (UserPromptSubmit): the first one is its label. */
export function noteSessionPrompt(agentId: string, engineSessionId: string, text: string): void {
  const prompt = clip(String(text || ''), 200);
  if (!engineSessionId || !prompt) return;
  const row = openRows(agentId).find((r) => r.engine_session_id === engineSessionId);
  if (!row) return;
  db.prepare('UPDATE cartridge_sessions SET first_prompt = CASE WHEN first_prompt = \'\' THEN ? ELSE first_prompt END, last_prompt = ? WHERE id = ?')
    .run(prompt, prompt, row.id);
  if (!sentByNeonCore(prompt)) db.prepare('UPDATE cartridge_sessions SET person_at = ? WHERE id = ?').run(new Date().toISOString(), row.id);
  if (!row.first_prompt) changed(agentId);
}

// ── Liveness and channels ──────────────────────────────────────────────────────────────

function hasRelaySocket(row: SessionRow): boolean {
  return Boolean(row.relay_id) && relaySocketLive(row.agent_id, row.relay_id);
}
function hasInbox(row: SessionRow, local: boolean): boolean {
  return local && row.inbox_pid > 0 && inboxReachable(row.inbox_pid);
}

/**
 * Is this session still there?
 *   - its own relay socket is connected, or
 *   - its addressed inbox answers (a local Claude session: the socket file exists exactly as
 *     long as the process does, so this is exact, and a missing one means gone), or
 *   - it has no channel of its own to probe, and reported within the live window.
 */
function isLive(row: SessionRow, local: boolean, now: number): boolean {
  if (row.ended_at) return false;
  if (hasRelaySocket(row)) return true;
  if (local && row.inbox_pid > 0) return inboxReachable(row.inbox_pid);
  return now - new Date(row.last_seen).getTime() < liveWindowMs();
}

/** The cartridge's live sessions, most recently seen first. */
export function liveSessions(agentId: string): SessionRow[] {
  const info = agentInfo(agentId);
  if (!info) return [];
  const local = isLocalMachine(info.machine);
  const now = Date.now();
  const live: SessionRow[] = [];
  for (const row of openRows(agentId)) {
    if (isLive(row, local, now)) { live.push(row); continue; }
    if (now - new Date(row.last_seen).getTime() > STALE_MS) {
      db.prepare("UPDATE cartridge_sessions SET ended_at = ?, ended_reason = 'stale', is_primary = 0 WHERE id = ?")
        .run(new Date(now).toISOString(), row.id);
    }
  }
  return live;
}

/** Session ids pinned to a running confer → that confer's id and task. */
function conferPins(): Map<string, { conferId: string; task: string }> {
  const pins = new Map<string, { conferId: string; task: string }>();
  const rows = db.prepare(
    "SELECT id, task, participant_sessions FROM confer_sessions WHERE status = 'running' AND participant_sessions != '{}'",
  ).all() as Array<{ id: string; task: string; participant_sessions: string }>;
  for (const c of rows) {
    try {
      for (const key of Object.values(JSON.parse(c.participant_sessions || '{}') as Record<string, string>)) {
        const row = key ? rowById(key) : undefined;
        if (row) pins.set(row.id, { conferId: c.id, task: c.task });
      }
    } catch { /* a malformed pin map pins nothing */ }
  }
  return pins;
}

/**
 * The session that gets what is addressed to the cartridge with no session named (a workflow
 * step, a dashboard prompt): the one marked primary. With no mark, or when the marked one has
 * ended or joined a confer, the mark moves to the most recently active live session that is
 * not in a confer (any live session when all are). The mark is sticky so it does not flip
 * every time another session runs a tool.
 */
export function primarySession(agentId: string, live: SessionRow[] = liveSessions(agentId)): SessionRow | undefined {
  if (!live.length) return undefined;
  const pins = conferPins();
  const marked = live.find((r) => r.is_primary === 1);
  if (marked && (!pins.has(marked.id) || live.every((r) => pins.has(r.id)))) return marked;
  const pick = live.find((r) => !pins.has(r.id)) ?? live[0];
  if (live.length > 1) setPrimaryMark(agentId, pick.id);
  return pick;
}

function setPrimaryMark(agentId: string, sessionId: string): void {
  db.prepare('UPDATE cartridge_sessions SET is_primary = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE agent_id = ?').run(sessionId, agentId);
}

/** The person chose which session is primary. False when it is not a live session of this cartridge. */
export function markPrimary(agentId: string, ref: string): boolean {
  const row = findSession(agentId, ref);
  if (!row || row.ended_at) return false;
  setPrimaryMark(agentId, row.id);
  changed(agentId);
  return true;
}

/**
 * A session of this cartridge by any name a caller may hold: its id, the engine's session id
 * (or the first 6+ chars of either), or its relay id. Ended sessions are found too — the
 * caller decides what an ended target means.
 */
export function findSession(agentId: string, ref: string): SessionRow | undefined {
  const r = String(ref || '').trim();
  if (!r) return undefined;
  const direct = rowById(r);
  if (direct && direct.agent_id === agentId) return direct;
  const all = db.prepare(
    "SELECT * FROM cartridge_sessions WHERE agent_id = ? AND merged_into = '' ORDER BY (ended_at IS NULL) DESC, last_seen DESC",
  ).all(agentId) as SessionRow[];
  const exact = all.find((s) => s.engine_session_id === r || s.relay_id === r);
  if (exact) return exact;
  if (r.length < 6) return undefined;
  const prefixed = all.filter((s) => s.id.startsWith(r) || (s.engine_session_id && s.engine_session_id.startsWith(r)));
  return prefixed.length === 1 ? prefixed[0] : undefined;
}

/** The session a sender is, from what its MCP server can say about itself. */
export function sessionOfSender(agentId: string, hint: { session?: unknown; enginePid?: unknown }): SessionRow | undefined {
  const live = liveSessions(agentId);
  if (typeof hint.session === 'string' && hint.session.trim()) {
    const named = findSession(agentId, hint.session);
    if (named && !named.ended_at) return named;
  }
  const pid = posInt(hint.enginePid);
  if (pid) {
    const byPid = live.find((r) => r.engine_pid === pid || r.inbox_pid === pid);
    if (byPid) return byPid;
  }
  return live.length === 1 ? live[0] : undefined;
}

// ── What callers see ───────────────────────────────────────────────────────────────────

function present(row: SessionRow, engine: string, local: boolean, pins: Map<string, { conferId: string; task: string }>, primaryId: string): CartridgeSession {
  const pin = pins.get(row.id);
  const label = pin ? `Confer: ${clip(pin.task, 80)}` : clip(row.first_prompt, 90);
  return {
    id: row.id,
    agentId: row.agent_id,
    engine,
    engineSessionId: row.engine_session_id,
    shortId: row.engine_session_id ? row.engine_session_id.slice(0, 8) : (row.relay_id || row.id),
    label,
    labelSource: pin ? 'confer' : label ? 'prompt' : 'none',
    startedAt: row.started_at,
    lastSeen: row.last_seen,
    primary: row.id === primaryId,
    conferId: pin?.conferId ?? '',
    channel: hasRelaySocket(row) ? 'relay' : hasInbox(row, local) ? 'inbox' : 'shared',
  };
}

/** The cartridge's live sessions, as the API returns them (oldest first, so the list is stable). */
export function listSessions(agentId: string): CartridgeSession[] {
  const info = agentInfo(agentId);
  if (!info) return [];
  const live = liveSessions(agentId);
  if (!live.length) return [];
  const local = isLocalMachine(info.machine);
  const primaryId = primarySession(agentId, live)?.id ?? '';
  const pins = conferPins();
  return [...live]
    .sort((a, b) => a.started_at.localeCompare(b.started_at))
    .map((r) => present(r, info.agent_type, local, pins, primaryId));
}

/** One line per session, for a refusal or a tool listing. */
export function describeSessions(sessions: CartridgeSession[]): string {
  return sessions.map((s) =>
    `- session ${s.id} (${s.engine} ${s.shortId}${s.primary ? ', primary' : ''}): ${s.label || 'no prompt yet'}`,
  ).join('\n');
}

// ── Deciding where a dispatch goes ─────────────────────────────────────────────────────

export type DeliveryPlan =
  /** Zero or one live session, or the chosen one has no channel of its own: the old chain, untouched. */
  | { kind: 'legacy' }
  /** Deliver to exactly this session, over `channel`. */
  | { kind: 'session'; session: SessionRow; channel: 'relay' | 'inbox' }
  /** A named session that is gone or unreachable on its own. Never handed to another session. */
  | { kind: 'unreachable'; session?: SessionRow; reason: string };

/**
 * Where a dispatch to this cartridge goes.
 *   - `sessionRef` names the session (an explicit target, a confer pin, a reply). It is strict:
 *     it reaches that session or nobody.
 *   - no `sessionRef`: the lone live session, else the primary one.
 * `wantInbox` is `deliverNow`: prefer the inbox, the only mid-turn road.
 */
export function planDelivery(agentId: string, opts: { sessionRef?: string; wantInbox?: boolean } = {}): DeliveryPlan {
  const info = agentInfo(agentId);
  if (!info) return { kind: 'legacy' };
  const local = isLocalMachine(info.machine);
  const live = liveSessions(agentId);
  const strict = Boolean(opts.sessionRef);
  let target: SessionRow | undefined;

  if (strict) {
    target = findSession(agentId, opts.sessionRef!);
    if (!target) return { kind: 'unreachable', reason: `no session "${opts.sessionRef}" on this cartridge` };
    if (target.ended_at) return { kind: 'unreachable', session: target, reason: `session ${target.id} has ended` };
  } else {
    if (live.length <= 1) return { kind: 'legacy' };
    target = primarySession(agentId, live);
    if (!target) return { kind: 'legacy' };
  }

  // The only live session of its cartridge owns every channel the cartridge has.
  if (!live.some((r) => r.id !== target!.id)) return { kind: 'legacy' };

  const relay = hasRelaySocket(target);
  // A channel needs the session's own token: the inbox of a session started outside a relay
  // proves it is alive, but nothing says it would accept a write.
  const inbox = hasInbox(target, local) && Boolean(target.inbox_token);
  if (opts.wantInbox && inbox) return { kind: 'session', session: target, channel: 'inbox' };
  if (relay) return { kind: 'session', session: target, channel: 'relay' };
  if (inbox) return { kind: 'session', session: target, channel: 'inbox' };
  return strict
    ? { kind: 'unreachable', session: target, reason: `session ${target.id} has no channel of its own (its relay predates session addressing — restart it)` }
    : { kind: 'legacy' };
}

// ── Peer messages: a reply goes back to the session that wrote ─────────────────────────

/** A cartridge with no session record (its relay and hooks predate them) is linked as a whole. */
const cartridgeKey = (agentId: string) => `agent:${agentId}`;

/**
 * Session `from` wrote to cartridge `toAgentId` (its session `to`, when the server knows which):
 * when that side answers `from`'s cartridge without naming a session, it means `from`.
 */
export function notePeerLink(toAgentId: string, to: SessionRow | undefined, from: SessionRow): void {
  const upsert = db.prepare(
    `INSERT INTO cartridge_session_links (session_key, peer_agent_id, peer_session_key, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(session_key, peer_agent_id) DO UPDATE SET peer_session_key = excluded.peer_session_key, updated_at = excluded.updated_at`,
  );
  const now = new Date().toISOString();
  if (to) upsert.run(to.id, from.agent_id, from.id, now);
  // Also at cartridge level when the recipient is one session at most: the reply may come from a
  // sender that cannot say which session it is (an MCP server older than this).
  if (!to || liveSessions(toAgentId).length <= 1) upsert.run(cartridgeKey(toAgentId), from.agent_id, from.id, now);
}

/** The session of `targetAgentId` that last wrote to this sender — unambiguous, or nothing. */
function replyTarget(senderAgentId: string, senderSession: SessionRow | undefined, targetAgentId: string): SessionRow | undefined {
  const linked = (key: string): SessionRow | undefined => {
    const link = db.prepare('SELECT peer_session_key FROM cartridge_session_links WHERE session_key = ? AND peer_agent_id = ?')
      .get(key, targetAgentId) as { peer_session_key: string } | undefined;
    const row = link ? rowById(link.peer_session_key) : undefined;
    return row && !row.ended_at ? row : undefined;
  };
  // The sender's own session is known: only what was written to IT counts.
  if (senderSession) return linked(senderSession.id) ?? (liveSessions(senderAgentId).length <= 1 ? linked(cartridgeKey(senderAgentId)) : undefined);
  // Unknown: every session of the sender must agree, or it is a guess.
  const found = new Set<string>();
  for (const key of [...liveSessions(senderAgentId).map((r) => r.id), cartridgeKey(senderAgentId)]) {
    const row = linked(key);
    if (row) found.add(row.id);
  }
  return found.size === 1 ? rowById([...found][0]) : undefined;
}

/** The session of `agentId` pinned to a running confer that also has `otherAgentId`, if any. */
function conferPeerPin(agentId: string, otherAgentId: string): SessionRow | undefined {
  const rows = db.prepare(
    "SELECT participant_ids, participant_sessions FROM confer_sessions WHERE status = 'running' ORDER BY created_at DESC",
  ).all() as Array<{ participant_ids: string; participant_sessions: string }>;
  // A participant may be ONE TERMINAL of a cartridge (a seat, lib/session-agents.ts: id
  // `<cartridge>~<session>`): a confer of terminal 1 with a Codex pins terminal 1, so a peer writing
  // to the cartridge as a whole means that terminal. Either side may be a seat.
  const seatSession = (id: string, cartridge: string): string | undefined =>
    id.startsWith(`${cartridge}~`) ? id.slice(cartridge.length + 1) : undefined;
  const isOrSeatOf = (id: string, cartridge: string) => id === cartridge || !!seatSession(id, cartridge);
  for (const c of rows) {
    try {
      const ids = JSON.parse(c.participant_ids || '[]') as string[];
      if (!ids.some((id) => isOrSeatOf(id, agentId)) || !ids.some((id) => isOrSeatOf(id, otherAgentId))) continue;
      const key = (JSON.parse(c.participant_sessions || '{}') as Record<string, string>)[agentId];
      const row = key ? rowById(key) : undefined;
      if (row && !row.ended_at) return row;
      const seats = ids.map((id) => seatSession(id, agentId)).filter((s): s is string => !!s);
      if (seats.length === 1) {
        const seat = rowById(seats[0]);
        if (seat && !seat.ended_at) return seat;
      }
    } catch { /* skip a malformed row */ }
  }
  return undefined;
}

export type PeerTarget =
  | { ok: true; sessionRef?: string; session?: SessionRow }
  | { ok: false; error: string; sessions: CartridgeSession[] };

/**
 * Which session of `targetAgentId` a peer's message is for.
 *   1. the session the sender named;
 *   2. the lone live session (nothing to choose);
 *   3. the session pinned to a confer the two share;
 *   4. the session that last wrote to this sender (a reply);
 *   5. otherwise REFUSED, with the sessions to choose from — a peer message is never guessed.
 */
export function resolvePeerTarget(
  senderAgentId: string,
  senderSession: SessionRow | undefined,
  targetAgentId: string,
  explicitRef?: string,
): PeerTarget {
  const live = liveSessions(targetAgentId);
  if (explicitRef) {
    const named = findSession(targetAgentId, explicitRef);
    if (!named || named.ended_at) {
      return {
        ok: false,
        error: named ? `Session ${named.id} of that cartridge has ended.` : `That cartridge has no session "${explicitRef}".`,
        sessions: listSessions(targetAgentId),
      };
    }
    return { ok: true, sessionRef: named.id, session: named };
  }
  if (live.length <= 1) return { ok: true, session: live[0] };
  const pinned = conferPeerPin(targetAgentId, senderAgentId);
  if (pinned) return { ok: true, sessionRef: pinned.id, session: pinned };
  const reply = replyTarget(senderAgentId, senderSession, targetAgentId);
  if (reply) return { ok: true, sessionRef: reply.id, session: reply };
  return {
    ok: false,
    error: `That cartridge has ${live.length} live sessions and this message does not say which one it is for. `
      + 'Send it again with targetSessionId set to one of them.',
    sessions: listSessions(targetAgentId),
  };
}

// ── Confer pins ────────────────────────────────────────────────────────────────────────

function readPins(conferId: string): Record<string, string> {
  const row = db.prepare('SELECT participant_sessions FROM confer_sessions WHERE id = ?').get(conferId) as
    | { participant_sessions: string } | undefined;
  try { return row ? (JSON.parse(row.participant_sessions || '{}') as Record<string, string>) : {}; } catch { return {}; }
}
function writePin(conferId: string, agentId: string, sessionId: string): void {
  const pins = readPins(conferId);
  pins[agentId] = sessionId;
  db.prepare('UPDATE confer_sessions SET participant_sessions = ? WHERE id = ?').run(JSON.stringify(pins), conferId);
  changed(agentId);
}

/** The session that already holds this confer's prompts in its transcript, if the transcript says. */
function sessionHoldingConfer(agentId: string, conferId: string, live: SessionRow[]): SessionRow | undefined {
  try {
    const hit = db.prepare(
      "SELECT session_id FROM messages WHERE agent_id = ? AND session_id != '' AND content LIKE ? ORDER BY ts DESC LIMIT 1",
    ).get(agentId, `%/api/confer/${conferId}/%`) as { session_id: string } | undefined;
    return hit ? live.find((r) => r.engine_session_id === hit.session_id) : undefined;
  } catch { return undefined; }
}

/**
 * Pin each participant's session for the life of a confer, at launch. `chosen` is the
 * person's pick per cartridge; without one a cartridge's primary session is pinned. A
 * cartridge with no session record is left unpinned and pinned at its first turn.
 */
export function pinConferSessions(conferId: string, participantIds: string[], chosen: Record<string, string> = {}): void {
  for (const agentId of participantIds) {
    const named = chosen[agentId] ? findSession(agentId, chosen[agentId]) : undefined;
    const pick = named && !named.ended_at ? named : primarySession(agentId);
    if (pick) writePin(conferId, agentId, pick.id);
  }
}

/**
 * The session a confer's turn for `agentId` goes to — the same one every time.
 *   - pinned and alive: that session.
 *   - pinned and ended: if exactly one live session remains (the cartridge was restarted),
 *     the pin moves to it; with several live sessions it stays where it was, so the turn
 *     reaches nobody rather than a session that is not in the confer; with none, undefined.
 *   - not pinned yet (a confer older than pins): the session whose transcript holds this
 *     confer, else the primary session — and that choice is pinned.
 * Undefined means "no session record": the cartridge-level delivery chain runs as before.
 */
export function conferSessionFor(conferId: string, agentId: string): string | undefined {
  const live = liveSessions(agentId);
  const pinnedKey = readPins(conferId)[agentId];
  const pinned = pinnedKey ? rowById(pinnedKey) : undefined;
  if (pinned && !pinned.ended_at) return pinned.id;
  if (pinned) {
    if (live.length === 1) { writePin(conferId, agentId, live[0].id); return live[0].id; }
    return live.length > 1 ? pinned.id : undefined;
  }
  if (!live.length) return undefined;
  const pick = sessionHoldingConfer(agentId, conferId, live) ?? primarySession(agentId, live);
  if (!pick) return undefined;
  writePin(conferId, agentId, pick.id);
  return pick.id;
}

/** Sessions of every cartridge at once, for the agent list. */
export function sessionsByAgent(agentIds: string[]): Map<string, CartridgeSession[]> {
  const out = new Map<string, CartridgeSession[]>();
  const withOpen = new Set((db.prepare('SELECT DISTINCT agent_id FROM cartridge_sessions WHERE ended_at IS NULL').all() as Array<{ agent_id: string }>).map((r) => r.agent_id));
  for (const id of agentIds) out.set(id, withOpen.has(id) ? listSessions(id) : []);
  return out;
}
