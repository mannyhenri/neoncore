import { describe, it, expect } from 'vitest';
import type { Agent } from '../../types';
import { buildCrew } from '../crew';
import { agentLabel, seatedCartridges } from '../../lib/terminalAgents';

/**
 * EVERY TERMINAL IS ITS OWN AGENT (server: lib/session-agents.ts).
 *
 * Two Claude terminals and one Codex in gridlight-work were drawn as one figure for the repo. The
 * server now lists each Claude terminal as its own agent (a seat, `parentAgentId` = the cartridge);
 * the map draws those instead of their cartridge, so the repo shows three agents.
 */
const NOW = Date.parse('2026-12-25T12:00:00Z');
function agent(over: Partial<Agent> & { id: string }): Agent {
  return {
    name: over.id, machine: 'box', repoPath: '/r/gridlight-work', repoName: 'gridlight-work', branch: 'main',
    currentTask: '', status: 'idle', trustMode: false, plansIncluded: false, mode: 'manual',
    agentType: 'claude', lastSeen: new Date(NOW).toISOString(), sessionId: '', lastMessage: '',
    pendingQuestion: '', recoveryStatus: '', interruptedAt: '', activeObjective: '',
    ...over,
  } as Agent;
}

const cartridge = agent({ id: 'gw-claude', name: 'box/gridlight-work', status: 'working' });
const t1 = agent({ id: 'gw-claude~a1', name: 'box/gridlight-work · terminal 1', parentAgentId: 'gw-claude', seatSession: 'a1', status: 'working' });
const t2 = agent({ id: 'gw-claude~b2', name: 'box/gridlight-work · terminal 2', parentAgentId: 'gw-claude', seatSession: 'b2', status: 'waiting', pendingQuestion: 'Merge it?' });
const codex = agent({ id: 'gw-codex', name: 'box/gridlight-work', agentType: 'codex' });

describe('the map: every terminal is its own figure', () => {
  it('two Claude terminals and one Codex in one repo → three figures: terminal 1, terminal 2 and the Codex', () => {
    const crew = buildCrew({ agents: [cartridge, t1, t2, codex], activitiesByAgent: {}, pendingPermissions: [], stuckAlerts: [], now: NOW });
    const ids = crew.map((m) => m.agentIds.slice().sort().join(','));
    expect(crew).toHaveLength(3);
    expect(ids).toContain('gw-claude~a1');
    expect(ids).toContain('gw-claude~b2');
    expect(ids).toContain('gw-codex');
    expect(ids.some((x) => x.includes('gw-claude,') || x === 'gw-claude')).toBe(false);
  });

  it('a cartridge with one terminal is drawn as before: one figure for the repo', () => {
    const crew = buildCrew({ agents: [cartridge, codex], activitiesByAgent: {}, pendingPermissions: [], stuckAlerts: [], now: NOW });
    expect(crew).toHaveLength(1);
    expect(crew[0].agentIds.sort()).toEqual(['gw-claude', 'gw-codex']);
  });

  it('pickers tell the terminals apart; a cartridge keeps its name', () => {
    expect(agentLabel(t1)).toBe('gridlight-work · terminal 1');
    expect(agentLabel(t2)).toBe('gridlight-work · terminal 2');
    expect(agentLabel(cartridge)).toBe('gridlight-work');
    // Which window it is: what it is working on.
    expect(agentLabel({ ...t2, seatLabel: 'fix the login flake on the sign-in page' })).toBe('gridlight-work · terminal 2 — “fix the login flake on the sign-in page”');
    expect([...seatedCartridges([cartridge, t1, t2, codex])]).toEqual(['gw-claude']);
  });

  it("the cartridge's own question shows on the terminal that is waiting, not nowhere", () => {
    const parentAsks = { ...cartridge, pendingQuestion: 'Which Google project?' };
    const perm = { id: 'p1', agentId: 'gw-claude', toolName: 'AskUserQuestion', toolInput: '{}', description: 'Which Google project?', status: 'pending', createdAt: new Date(NOW).toISOString(), decidedAt: null, response: '' } as const;
    const crew = buildCrew({ agents: [parentAsks, t1, t2, codex], activitiesByAgent: {}, pendingPermissions: [perm as never], stuckAlerts: [], now: NOW });
    const waiting = crew.find((m) => m.agentIds.includes('gw-claude~b2'))!;
    const other = crew.find((m) => m.agentIds.includes('gw-claude~a1'))!;
    expect(waiting.attention).not.toBeNull();
    expect(other.attention).toBeNull();
    expect(waiting.agentIds).not.toContain('gw-claude');
  });
});
