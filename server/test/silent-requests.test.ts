/**
 * A REQUEST WHOSE CARTRIDGE ENDED ITS TURN WITHOUT ANSWERING MUST FAIL, WITH WHAT IT SAID.
 *
 * On 2026-12-21 a goal briefing and a competition scout were sent to a cartridge whose standing
 * rule was to refuse work for another company. It answered in its terminal in six seconds and
 * submitted nothing. NeonCore has no way to hear a refusal, so the briefing showed "asking" and
 * the scout "researching" until the person gave up and cancelled.
 *
 * QA, triage, design requests, the Goal Pilot and tester sorting each fail such a request. Seven
 * request kinds had no watcher at all.
 *
 * THE SETS:
 *   KINDS    — every request kind that waits on a cartridge and had no watcher (read from the
 *              lib's own list, and checked against the tables that hold them);
 *   OUTCOMES — every way the wait can stand: answered in chat and stopped, went offline, still
 *              working, asking the person something, mid-tool with no turn end, still in
 *              NeonCore's queue, delivered from the queue and then stopped, only just sent,
 *              already answered.
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import db from '../src/db.ts';
import '../src/lib/objectives.ts';
import '../src/lib/briefing.ts';
import '../src/lib/mockups.ts';
import { PLANNER_SILENT_MS } from '../src/lib/goal-pilot-runner.ts';
import { WATCHED_REQUESTS, sweepSilentRequests } from '../src/lib/request-silence.ts';

const MIN = 60_000;
const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const SENT = NOW - 10 * MIN;
const REFUSAL = 'I will not run a Gridlight goal briefing from this session.';

interface Outcome {
  name: string;
  fails: boolean;
  agent?: Record<string, unknown>;
  /** When its last hook event fired, in minutes before now. */
  lastEventMin?: number;
  sentMin?: number;
  queue?: { status: string; startedMin?: number };
  answered?: boolean;
}
const OUTCOMES: Outcome[] = [
  { name: 'answered in chat and stopped', fails: true, agent: { status: 'idle', turn_ended_at: iso(NOW - 9 * MIN) }, lastEventMin: 9 },
  { name: 'stopped, and the idle prompt reads as waiting', fails: true, agent: { status: 'waiting', turn_ended_at: iso(NOW - 9 * MIN) }, lastEventMin: 9 },
  { name: 'went offline', fails: true, agent: { status: 'offline', turn_ended_at: '' }, lastEventMin: 9 },
  { name: 'still working', fails: false, agent: { status: 'working', turn_ended_at: '' }, lastEventMin: 9 },
  { name: 'asking the person something', fails: false, agent: { status: 'waiting', turn_ended_at: '', pending_question: 'Which market?' }, lastEventMin: 9 },
  { name: 'mid-tool: idle by the staleness sweep, no turn end since it was sent', fails: false, agent: { status: 'idle', turn_ended_at: iso(NOW - 20 * MIN) }, lastEventMin: 8 },
  { name: 'stopped less than the quiet time ago', fails: false, agent: { status: 'idle', turn_ended_at: iso(NOW - 1 * MIN) }, lastEventMin: 1 },
  { name: 'only just sent', fails: false, sentMin: 1, agent: { status: 'idle', turn_ended_at: iso(NOW - 0.5 * MIN) }, lastEventMin: 0.5 },
  { name: 'still in NeonCore\'s queue behind other work that ended', fails: false, agent: { status: 'idle', turn_ended_at: iso(NOW - 8 * MIN) }, lastEventMin: 8, queue: { status: 'queued' } },
  { name: 'delivered from the queue, mid-tool since', fails: false, agent: { status: 'idle', turn_ended_at: iso(NOW - 8 * MIN) }, lastEventMin: 5, queue: { status: 'running', startedMin: 6 } },
  { name: 'delivered from the queue, then stopped without answering', fails: true, agent: { status: 'idle', turn_ended_at: iso(NOW - 5 * MIN) }, lastEventMin: 5, queue: { status: 'done', startedMin: 6 } },
  { name: 'already answered', fails: false, answered: true, agent: { status: 'idle', turn_ended_at: iso(NOW - 9 * MIN) }, lastEventMin: 9 },
];

/** A row with every NOT NULL column filled, so the test does not depend on each table's shape. */
function insert(table: string, values: Record<string, unknown>): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string; notnull: number; dflt_value: unknown }[];
  const row: Record<string, unknown> = {};
  for (const c of cols) {
    if (c.name in values) row[c.name] = values[c.name];
    else if (c.notnull && c.dflt_value === null) row[c.name] = /INT/i.test(c.type) ? 0 : '';
  }
  const names = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...names.map((n) => row[n]));
}

function arrange(kind: (typeof WATCHED_REQUESTS)[number], o: Outcome) {
  const agentId = randomUUID();
  const id = randomUUID();
  const sent = iso(NOW - (o.sentMin ?? 10) * MIN);
  db.pragma('foreign_keys = OFF');
  insert('agents', { id: agentId, name: `s-${agentId.slice(0, 6)}`, machine: 'test', repo_path: `/tmp/${agentId}`, agent_type: 'claude', last_seen: sent, last_message: REFUSAL, pending_question: '', ...o.agent });
  insert(kind.table, { id, agent_id: agentId, status: o.answered ? kind.answered : kind.waiting, created_at: sent, updated_at: sent, dispatched_at: o.queue ? null : sent });
  if (o.queue) {
    insert('queue_items', { id: randomUUID(), kind: 'prompt', payload_json: '{}', targets_json: JSON.stringify([agentId]), lane: `agent:${agentId}`, status: o.queue.status,
      created_at: sent, started_at: o.queue.startedMin === undefined ? null : iso(NOW - o.queue.startedMin * MIN) });
  }
  insert('activity', { id: randomUUID(), agent_id: agentId, event_type: 'Stop', tool_name: '', tool_input: '{}', timestamp: iso(NOW - (o.lastEventMin ?? 9) * MIN) });
  db.pragma('foreign_keys = ON');
  return { id, agentId };
}
const rowOf = (table: string, id: string) => db.prepare(`SELECT status, error FROM ${table} WHERE id = ?`).get(id) as { status: string; error: string };

test('the quiet time is the one every other watcher uses', () => {
  assert.equal(PLANNER_SILENT_MS, 3 * MIN);
  assert.ok(SENT < NOW - PLANNER_SILENT_MS);
});

test('the seven request kinds that had no watcher — and the release plan and the release — are all watched, each on a table that exists', () => {
  const names = WATCHED_REQUESTS.map((k) => k.name).sort();
  assert.deepEqual(names, ['feature breakdown', 'feature draft', 'goal briefing', 'mission briefing', 'mockup', 'project import', 'release', 'release plan', 'scout'].sort());
  assert.equal(names.length, 9);
  for (const k of WATCHED_REQUESTS) {
    const cols = (db.prepare(`PRAGMA table_info(${k.table})`).all() as { name: string }[]).map((c) => c.name);
    for (const need of ['id', 'agent_id', 'status', 'error']) assert.ok(cols.includes(need), `${k.table} has no ${need}`);
  }
});

for (const kind of WATCHED_REQUESTS) {
  for (const o of OUTCOMES) {
    test(`${kind.name} — ${o.name}: ${o.fails ? 'failed, with what the cartridge said' : 'left alone'}`, () => {
      const { id } = arrange(kind, o);
      sweepSilentRequests(NOW);
      const row = rowOf(kind.table, id);
      if (!o.fails) { assert.equal(row.status, o.answered ? kind.answered : kind.waiting); return; }
      assert.equal(row.status, 'failed');
      assert.ok(row.error.includes('without answering'), row.error);
      assert.ok(row.error.includes(REFUSAL), `the error does not carry what the cartridge said: ${row.error}`);
      // A second pass changes nothing: the failure is not rewritten or re-timed.
      sweepSilentRequests(NOW + MIN);
      assert.deepEqual(rowOf(kind.table, id), row);
    });
  }
}
