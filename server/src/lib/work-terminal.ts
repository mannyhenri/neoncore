/**
 * WHICH TERMINAL GETS A FEATURE'S WORK.
 *
 * REPORTED: "the directing and isolating the calls to the proper terminal/session/agent when multiple
 * are open on a single repo doesn't seem to work properly — one of the query for this session got
 * sent to another." A feature's requests were addressed to the CARTRIDGE (any terminal of the repo),
 * and the cartridge's primary terminal moved between two of them: its tests were written in one
 * terminal and redrafted in another. And Lightspeed — "shouldn't require any interactions from me
 * until the end" — sent its prompts, and a /clear, into the chat the person was typing in.
 *
 * So:
 *   · a feature's work stays in ONE terminal: the first request of a feature addressed to a cartridge
 *     with several terminals is pinned to the seat (lib/session-agents.ts) it reached, and every later
 *     request, test, stage and review of that feature in that repo goes to the same seat;
 *   · Lightspeed runs in a terminal of its own: one nobody has typed in (cartridge-sessions person_at),
 *     opened for it when there is none — never in one a person is using.
 */
import db from '../db.js';
import { liveSessions, primarySession, personUses, PERSON_QUIET_MS } from './cartridge-sessions.js';
import { seatOf, seatForSession, seatsOf, SEAT_SEPARATOR } from './session-agents.js';
import { agentIdForRepoAndType } from './resolve-agent.js';

const agentRow = (id: string) =>
  db.prepare('SELECT id, status, repo_path, agent_type, parent_agent_id FROM agents WHERE id = ?').get(id) as
    { id: string; status: string; repo_path: string; agent_type: string; parent_agent_id: string } | undefined;

const isUp = (id: string): boolean => { const a = id ? agentRow(id) : undefined; return !!a && a.status !== 'offline'; };

/** The cartridge a seat id stands for (the seat row may already be gone), or the id itself. */
export const cartridgeOf = (agentId: string): string => seatOf(agentId)?.parentId ?? String(agentId || '').split(SEAT_SEPARATOR)[0];

/**
 * The agent a request to `agentId` should go to so it stays in one terminal: a cartridge with
 * several terminals is resolved to the seat of the one that would get it now (its primary). Any
 * other agent — a seat, a cartridge with one terminal — is returned as it is.
 */
export function terminalFor(agentId: string): string {
  if (!agentId || seatOf(agentId) || !seatsOf(agentId).length) return agentId;
  const target = primarySession(agentId);
  return (target && seatForSession(agentId, target.id)) || agentId;
}

/** Pin the pilot's planner to one terminal (see terminalFor). Returns the agent to send to. */
export function pinPlanner(pilotId: string, agentId: string): string {
  const pinned = terminalFor(agentId);
  if (pinned !== agentId) {
    db.prepare('UPDATE goal_pilots SET planner_agent_id = ? WHERE id = ? AND planner_agent_id = ?').run(pinned, pilotId, agentId);
  }
  return pinned;
}

/**
 * The live agent that does a pilot's work in `repoPath` with `agentType`: its planner's terminal
 * when the planner is a seat of that very cartridge, else the cartridge (null when none is up).
 */
export function pilotCartridge(plannerAgentId: string, repoPath: string, agentType: string): string | null {
  const base = agentIdForRepoAndType(repoPath, agentType);
  if (!base || !isUp(base)) return null;
  const seat = seatOf(plannerAgentId);
  if (seat && seat.parentId === base && isUp(plannerAgentId)) return plannerAgentId;
  return base;
}

/** A seat a person typed in lately, or a cartridge whose work would land in such a terminal. */
export function personIsUsing(agentId: string, now = Date.now()): boolean {
  const seat = seatOf(agentId);
  if (seat) return personUses(seat.sessionId, PERSON_QUIET_MS, now);
  const live = liveSessions(agentId);
  if (!live.length) return false;
  const target = live.length === 1 ? live[0] : primarySession(agentId, live);
  return !!target && personUses(target.id, PERSON_QUIET_MS, now);
}

/**
 * A terminal of this cartridge that is NeonCore's alone — live, and nobody has ever typed in it:
 * its seat, or the cartridge itself when that terminal is its only one. null when there is none.
 */
export function ownTerminal(cartridgeId: string, prefer = ''): string | null {
  const all = liveSessions(cartridgeId);
  // No terminal records at all (a cartridge whose relay predates them): it is all there is.
  if (!all.length) return isUp(cartridgeId) ? cartridgeId : null;
  const free = all.filter((s) => !personUses(s.id));
  if (!free.length) return null;
  if (all.length === 1) return isUp(cartridgeId) ? cartridgeId : null;
  const seats = free.map((s) => seatForSession(cartridgeId, s.id)).filter((id): id is string => !!id && isUp(id));
  return seats.find((id) => id === prefer) ?? seats[0] ?? null;
}
