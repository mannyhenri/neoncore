/**
 * EVERY TERMINAL IS ITS OWN AGENT.
 *
 * REQUESTED: "I started two terminals with claude for gridlight work and one codex... I'd see 3
 * agents on the map and could use one for one task, maybe the other two for a confer."
 *
 * A cartridge is one row per machine + repo + engine, and its terminals are SESSIONS of it
 * (lib/cartridge-sessions.ts): each one recorded and reachable on its own, but listed only inside
 * the cartridge's window. Everything that hands out work — a workflow step, Confer's participants,
 * Start epic, Run the list, the send box — picks an AGENT, so two terminals could never be given
 * two different things.
 *
 * So a cartridge with two or more live terminals (each with a channel of its own) gets one more
 * agent row per terminal — a SEAT:
 *   id               `<cartridge id>~<session id>`, stable for the life of that terminal
 *   parent_agent_id  the cartridge
 *   seat_session     the terminal's session — everything sent to the seat goes to exactly it
 * The cartridge row itself stays as it is: "any terminal of this repo", reached at its primary
 * session, so every assignment made before this keeps working. The map draws the seats instead of
 * it; the pickers offer both.
 *
 * A seat's status (working, waiting, its question) comes from ITS terminal's hooks (seatReport),
 * not from whichever terminal reported last. When the terminal ends, or the cartridge is down to one
 * terminal, its seat row goes: a step still assigned to it then says the cartridge is gone.
 *
 * Seat rows never answer "which agent is this repo": every lookup by machine, repo or engine
 * session skips rows with a parent (routes/agents.ts register, resolve-agent.ts, ws.ts).
 */
import db from '../db.js';
import { listSessions, type CartridgeSession } from './cartridge-sessions.js';

export const SEAT_SEPARATOR = '~';
export const seatIdFor = (parentId: string, sessionId: string): string => `${parentId}${SEAT_SEPARATOR}${sessionId}`;

interface AgentRow {
  id: string; name: string; machine: string; repo_path: string; repo_name: string; branch: string;
  status: string; agent_type: string; model: string; trust_mode: number; agent_mode: string; last_seen: string;
  parent_agent_id: string; seat_session: string;
}

/** The cartridge and the terminal a seat stands for, or null for an agent that is not a seat. */
export function seatOf(agentId: string): { parentId: string; sessionId: string } | null {
  if (!agentId) return null;
  const r = db.prepare('SELECT parent_agent_id, seat_session FROM agents WHERE id = ?').get(agentId) as
    { parent_agent_id?: string; seat_session?: string } | undefined;
  return r?.parent_agent_id && r.seat_session ? { parentId: r.parent_agent_id, sessionId: r.seat_session } : null;
}

/** The seats of a cartridge, oldest first. */
export function seatsOf(parentId: string): { id: string; seatSession: string; name: string }[] {
  return (db.prepare("SELECT id, seat_session, name FROM agents WHERE parent_agent_id = ? ORDER BY name").all(parentId) as
    { id: string; seat_session: string; name: string }[]).map((r) => ({ id: r.id, seatSession: r.seat_session, name: r.name }));
}

/** The seat of this terminal, if it has one. */
export function seatForSession(parentId: string, sessionId: string): string | null {
  if (!parentId || !sessionId) return null;
  const r = db.prepare('SELECT id FROM agents WHERE parent_agent_id = ? AND seat_session = ?').get(parentId, sessionId) as { id: string } | undefined;
  return r?.id ?? null;
}

/** Terminals that can be told apart: live, with a channel of their own. */
const ownChannel = (s: CartridgeSession) => s.channel !== 'shared';

/**
 * Bring a cartridge's seats in line with its live terminals: one seat per terminal while it has two
 * or more, none otherwise. Returns true when a seat was added or removed.
 */
export function syncSeats(parentId: string, sessions: CartridgeSession[] = listSessions(parentId)): boolean {
  const parent = db.prepare('SELECT * FROM agents WHERE id = ?').get(parentId) as AgentRow | undefined;
  if (!parent || parent.parent_agent_id) return false;
  const live = sessions.filter(ownChannel);
  const wanted = live.length >= 2 ? live : [];
  const have = seatsOf(parentId);
  let changed = false;

  const keep = new Set(wanted.map((s) => seatIdFor(parentId, s.id)));
  for (const seat of have) {
    if (keep.has(seat.id)) continue;
    db.prepare('DELETE FROM agents WHERE id = ?').run(seat.id);
    changed = true;
  }
  const used = new Set(have.filter((s) => keep.has(s.id)).map((s) => s.name));
  let n = 0;
  for (const s of wanted) {
    const id = seatIdFor(parentId, s.id);
    if (have.some((h) => h.id === id)) continue;
    // Its name is given once and kept: "terminal 2" stays terminal 2 while it lives.
    let name = '';
    do { n += 1; name = `${parent.name} · terminal ${n}`; } while (used.has(name));
    used.add(name);
    db.prepare(`INSERT INTO agents (id, name, machine, repo_path, repo_name, branch, current_task, status, pending_question,
                  trust_mode, agent_mode, last_seen, session_id, agent_type, model, inbox_pid, inbox_token, parent_agent_id, seat_session)
                VALUES (?, ?, ?, ?, ?, ?, '', 'idle', '', ?, ?, ?, '', ?, ?, 0, '', ?, ?)`)
      .run(id, name, parent.machine, parent.repo_path, parent.repo_name, parent.branch || '', parent.trust_mode || 0,
        parent.agent_mode || 'manual', s.lastSeen || parent.last_seen, parent.agent_type, parent.model || '', parentId, s.id);
    changed = true;
  }
  return changed;
}

/**
 * A terminal's hook reported: its seat (if it has one) takes the status, question, task and branch,
 * as the register route does for a cartridge. Returns the seat's id, or null.
 */
export function seatReport(parentId: string, sessionId: string | undefined, report: {
  status?: string; pendingQuestion?: string; currentTask?: string; branch?: string; model?: string;
}): string | null {
  const seatId = sessionId ? seatForSession(parentId, sessionId) : null;
  if (!seatId) return null;
  const seat = db.prepare('SELECT status, pending_question, current_task, branch FROM agents WHERE id = ?').get(seatId) as
    { status: string; pending_question: string; current_task: string; branch: string };
  const status = report.status || (seat.status === 'offline' ? 'idle' : seat.status) || 'working';
  const question = report.status === 'waiting' ? (report.pendingQuestion || '') : report.status ? '' : seat.pending_question;
  db.prepare(`UPDATE agents SET status = ?, pending_question = ?, current_task = ?, branch = ?, model = COALESCE(NULLIF(?, ''), model),
                last_seen = ?, dismissed_at = NULL WHERE id = ?`)
    .run(status, question, report.currentTask || seat.current_task, report.branch || seat.branch, report.model || '', new Date().toISOString(), seatId);
  return seatId;
}

/** The seat of the terminal with this engine session id (a hook's `sessionId`), if any. */
export function seatForEngineSession(parentId: string, engineSessionId: string): string | null {
  if (!parentId || !engineSessionId) return null;
  const r = db.prepare(
    "SELECT a.id FROM agents a JOIN cartridge_sessions s ON s.id = a.seat_session WHERE a.parent_agent_id = ? AND s.engine_session_id = ? AND s.ended_at IS NULL",
  ).get(parentId, engineSessionId) as { id: string } | undefined;
  return r?.id ?? null;
}
