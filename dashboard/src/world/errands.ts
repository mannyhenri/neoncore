/**
 * AN AGENT TAKES ITS WORK TO ANOTHER → it walks over, says so, and walks back.
 *
 * Two records mean it: an agent sent another one a message (the neoncore_message_agent tool), and a run moved on
 * from one agent's step to the next agent's. Only what happens while the map is open counts, both must be on this
 * map, and the same two do it at most once in three minutes, however much they write to each other.
 */
import type { Activity, Agent, Workflow } from '../types';
import type { CrewMember } from './crew';

export const ERRAND_EVERY_MS = 3 * 60_000;
/** How long it stands and talks, in milliseconds: one turn of the filmed talk. */
export const ERRAND_TALK_MS = 4000;
/** A message older than this when it is first seen is history. */
const FRESH_MS = 60_000;

export interface Handoff { from: string; to: string }

type Who = readonly Pick<CrewMember, 'key' | 'agentIds'>[];
const keyOf = (crew: Who, id: string) => crew.find((m) => m.agentIds.includes(id))?.key;

/** The figure a message is for: the terminal it names, else the agent itself, else one of that agent's terminals. */
function targetKey(crew: Who, agents: readonly Pick<Agent, 'id' | 'parentAgentId' | 'seatSession'>[], input: string): string | undefined {
  let to: { targetAgentId?: unknown; targetSessionId?: unknown };
  try { to = JSON.parse(input) as typeof to; } catch { return undefined; }
  if (typeof to?.targetAgentId !== 'string') return undefined;
  const seats = agents.filter((a) => a.parentAgentId === to.targetAgentId);
  const session = typeof to.targetSessionId === 'string' ? to.targetSessionId : '';
  const seat = session ? seats.find((a) => a.seatSession && (a.seatSession.startsWith(session) || session.startsWith(a.seatSession) || a.id.endsWith(`~${session}`))) : undefined;
  return (seat && keyOf(crew, seat.id)) ?? keyOf(crew, to.targetAgentId) ?? seats.map((a) => keyOf(crew, a.id)).find(Boolean);
}

/** Messages not seen before, as handoffs. `seen` is updated: every message counts once. */
export function messageHandoffs(calls: readonly Activity[], crew: Who, agents: readonly Pick<Agent, 'id' | 'parentAgentId' | 'seatSession'>[], seen: Set<string>, now: number): Handoff[] {
  const out: Handoff[] = [];
  for (const a of calls) {
    if (!a.toolName.endsWith('neoncore_message_agent') || seen.has(a.id)) continue;
    seen.add(a.id);
    if (now - new Date(a.timestamp).getTime() > FRESH_MS) continue;
    const from = keyOf(crew, a.agentId) ?? agents.filter((x) => x.parentAgentId === a.agentId).map((x) => keyOf(crew, x.id)).find(Boolean);
    const to = targetKey(crew, agents, a.toolInput);
    if (from && to && from !== to) out.push({ from, to });
  }
  return out;
}

type RunNow = Pick<Workflow, 'id' | 'stepSummary'>;
export const runningIn = (runs: readonly RunNow[]): Map<string, string[]> => new Map(runs.map((r) => [r.id, r.stepSummary?.runningAgentIds ?? []]));
/** Runs whose work went from one agent to another since `before`. */
export function runHandoffs(before: ReadonlyMap<string, readonly string[]>, runs: readonly RunNow[], crew: Who): Handoff[] {
  return runs.flatMap((r) => {
    const was = before.get(r.id); const is = r.stepSummary?.runningAgentIds ?? [];
    if (!was) return [];
    const from = was.filter((id) => !is.includes(id)).map((id) => keyOf(crew, id)).find(Boolean);
    const to = is.filter((id) => !was.includes(id)).map((id) => keyOf(crew, id)).find(Boolean);
    return from && to && from !== to ? [{ from, to }] : [];
  });
}

/** Of these, the ones to walk now: nobody on two errands, and no pair twice within ERRAND_EVERY_MS. `last` is updated. */
export function dueErrands(handoffs: readonly Handoff[], busy: ReadonlySet<string>, last: Map<string, number>, now: number): Handoff[] {
  const out: Handoff[] = []; const going = new Set(busy);
  for (const h of handoffs) {
    const pair = [h.from, h.to].sort().join('|');
    if (going.has(h.from) || going.has(h.to) || now - (last.get(pair) ?? -Infinity) < ERRAND_EVERY_MS) continue;
    last.set(pair, now); going.add(h.from); out.push(h);
  }
  return out;
}
