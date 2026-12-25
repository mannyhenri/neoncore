/**
 * EVERY TERMINAL IS ITS OWN AGENT (server: lib/session-agents.ts).
 *
 * A cartridge with two or more live terminals has one more agent per terminal — a seat
 * (`parentAgentId` set). On the map and in the grid the seats stand in for their cartridge, each
 * as its own figure, so two Claude terminals and one Codex in a repo are three agents. The
 * cartridge itself ("any terminal of this repo") stays in the pickers.
 */
import type { Agent } from '../types';

/** Cartridges whose terminals are shown instead of them. */
export function seatedCartridges(agents: readonly Pick<Agent, 'parentAgentId'>[]): Set<string> {
  return new Set(agents.map((a) => a.parentAgentId || '').filter(Boolean));
}

/** The map's grouping key: one figure per repo, except that each terminal of a seated cartridge is its own. */
export function mapGroupKey(a: Pick<Agent, 'id' | 'machine' | 'repoName' | 'parentAgentId'>): string {
  return a.parentAgentId ? `seat:${a.id}` : `${a.machine}:${a.repoName}`;
}

/** How a picker names an agent: its repo, and for a terminal's own agent which terminal and what it is on ("gridlight-work · terminal 2 — “fix the login flake”"). */
export function agentLabel(a: { name: string; repoName?: string; parentAgentId?: string; seatLabel?: string }): string {
  const base = a.repoName || a.name;
  if (!a.parentAgentId) return base;
  const which = /· (terminal \d+)$/.exec(a.name || '')?.[1];
  const named = which ? `${base} · ${which}` : a.name || base;
  // "terminal 2" alone does not say which window it is: what it is working on does.
  const on = (a.seatLabel || '').trim();
  return on ? `${named} — “${on.length > 40 ? `${on.slice(0, 39)}…` : on}”` : named;
}
