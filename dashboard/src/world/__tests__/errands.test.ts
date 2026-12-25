/** Work or a message goes from one agent to another → which figure walks to which. */
import { describe, expect, it } from 'vitest';
import { dueErrands, ERRAND_EVERY_MS, messageHandoffs, runHandoffs, runningIn } from '../errands';
import { besideOf } from '../WorldScene';
import { floorAt } from '../ground';
import { PLATES } from '../sites';
import type { Activity } from '../../types';

const NOW = Date.parse('2026-12-25T12:00:00Z');
const crew = [{ key: 'A', agentIds: ['a'] }, { key: 'B1', agentIds: ['b~11'] }, { key: 'B2', agentIds: ['b~22'] }, { key: 'C', agentIds: ['c', 'c2'] }];
const agents = [{ id: 'a' }, { id: 'b' }, { id: 'b~11', parentAgentId: 'b', seatSession: 'sess-11' }, { id: 'b~22', parentAgentId: 'b', seatSession: 'sess-22' }, { id: 'c' }, { id: 'c2' }] as Parameters<typeof messageHandoffs>[2];
let n = 0;
const msg = (from: string, input: unknown, ago = 1000, tool = 'mcp__neoncore__neoncore_message_agent') => ({ id: `m${n++}`, agentId: from, toolName: tool, toolInput: typeof input === 'string' ? input : JSON.stringify(input), timestamp: new Date(NOW - ago).toISOString() }) as unknown as Activity;
const said = (...calls: Activity[]) => messageHandoffs(calls, crew, agents, new Set(), NOW).map((h) => `${h.from}>${h.to}`);

describe('handoffs', () => {
  it('a message goes to the terminal it names, else to the agent, whichever figure that is', () => {
    expect(said(msg('a', { targetAgentId: 'c2' }))).toEqual(['A>C']);
    expect(said(msg('a', { targetAgentId: 'b', targetSessionId: 'sess-22' }))).toEqual(['A>B2']);
    expect(said(msg('a', { targetAgentId: 'b' }))).toEqual(['A>B1']);
    expect(said(msg('b~22', { targetAgentId: 'a' }))).toEqual(['B2>A']);
  });

  it('nothing walks for an old one, one to itself, to nobody here, a cut-short record, or another tool', () => {
    expect(said(msg('a', { targetAgentId: 'c' }, 61_000), msg('c', { targetAgentId: 'c2' }), msg('a', { targetAgentId: 'zz' }), msg('a', '{"targetAgentId":"c'), msg('a', 'null'), msg('a', { targetAgentId: 'c' }, 0, 'Read'))).toEqual([]);
    const seen = new Set<string>(); const m = msg('a', { targetAgentId: 'c' });
    expect([messageHandoffs([m], crew, agents, seen, NOW).length, messageHandoffs([m], crew, agents, seen, NOW).length]).toEqual([1, 0]);
  });

  it('a run whose step passes from one agent to the next is a handoff; one that starts, ends or stays is not', () => {
    const run = (id: string, ...ids: string[]) => ({ id, stepSummary: { runningAgentIds: ids } }) as never;
    const go = (was: never[], is: never[]) => runHandoffs(runningIn(was), is, crew).map((h) => `${h.from}>${h.to}`);
    expect(go([run('r', 'a')], [run('r', 'c')])).toEqual(['A>C']);
    expect(go([run('r', 'a')], [run('r', 'a', 'c')])).toEqual([]);
    expect(go([run('r')], [run('r', 'a')])).toEqual([]);
    expect(go([run('r', 'a')], [run('r')])).toEqual([]);
    expect(go([], [run('r', 'c')])).toEqual([]);
    expect(go([run('r', 'c')], [run('r', 'c2')])).toEqual([]);
  });

  it('two agents who write to each other all day walk once in a while, and nobody is on two errands', () => {
    const last = new Map<string, number>(); const h = (from: string, to: string) => ({ from, to });
    expect(dueErrands([h('A', 'C'), h('A', 'B1'), h('C', 'A'), h('B1', 'B2')], new Set(), last, NOW)).toEqual([h('A', 'C'), h('B1', 'B2')]);
    expect(dueErrands([h('C', 'A')], new Set(), last, NOW + ERRAND_EVERY_MS - 1)).toEqual([]);
    expect(dueErrands([h('C', 'A')], new Set(['C']), last, NOW + ERRAND_EVERY_MS)).toEqual([]);
    expect(dueErrands([h('C', 'A')], new Set(), last, NOW + ERRAND_EVERY_MS)).toEqual([h('C', 'A')]);
  });

  it.each(PLATES.map((p) => ({ name: p.id, plate: p })))('$name: whoever it is told to, there is a floor beside them, close by and facing them', ({ plate }) => {
    const wrong: string[] = [];
    for (const a of plate.sites) for (const b of plate.sites) {
      if (a === b) continue;
      const at = besideOf(plate, new Map([['a', a], ['b', b]]), { from: 'a', to: 'b' });
      const d = Math.hypot((at.x - b.x) * plate.width, (at.y - b.y) * plate.height) / (0.2 * plate.figureScale * plate.height);
      if (!floorAt(plate.id, at) || d < 0.25 || d > 1 || at.facing !== (at.x < b.x ? 1 : -1)) wrong.push(`${a.id}→${b.id} ${d.toFixed(2)}`);
    }
    expect(wrong).toEqual([]);
  });
});
