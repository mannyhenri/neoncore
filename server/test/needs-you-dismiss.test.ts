/**
 * DISMISSING A "NEEDS YOU" ITEM — the person can clear an item from the list without acting on it.
 *
 * SCOPE (from the code): every kind lib/needs-you.ts derives from a feature's state that this suite
 * can build directly — questions, plan, start, stopped, tests, checklist, cartridge (7) — plus the
 * route POST /api/needs-you/dismiss. For EACH: dismissing its key removes exactly that item from
 * needsYou() (every surface reads it), and leaves every other item. A dismissal holds only while the
 * same thing waits: when the item's message changes it is listed again, and once the item is gone
 * from state its dismissal is forgotten.
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import { needsYou, dismissNeedsYou } from '../src/lib/needs-you.ts';
import needsYouRouter from '../src/routes/needs-you.ts';
import { createFeature } from '../src/routes/goals.ts';
import { createPilotRow } from '../src/lib/goal-pilot.ts';

installStubIO();
const ISO = new Date().toISOString();

let k = 0;
function feature(phase: string, attention = '') {
  const id = ++k;
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, created_at, updated_at) VALUES (?, NULL, ?, '', '/tmp/r', '#fff', ?, ?)`).run(`dp${id}`, `P${id}`, ISO, ISO);
  const goalId = createFeature({ projectId: `dp${id}`, name: `Dismiss ${id}` });
  const pilot = createPilotRow({ goalId, plannerAgentId: '', intake: { goal: 'x', involvement: 'balanced' } });
  db.prepare('UPDATE goal_pilots SET phase = ?, attention = ? WHERE id = ?').run(phase, attention, pilot.id);
  return pilot.id;
}
let st = 0;
function stage(pilotId: string, kind: string, status: string, wait = '') {
  db.prepare(`INSERT INTO goal_pilot_stages (id, pilot_id, position, kind, stage_key, template_id, template_name, title, why, focus, repo_path, agent_type, project_id, run_id, agent_id, status, wait_reason)
              VALUES (?, ?, ?, ?, ?, '', '', ?, '', '', '/tmp/r', 'claude', '', '', '', ?, ?)`)
    .run(`dst${++st}`, pilotId, st, kind, `dk${st}`, `Stage ${st}`, status, wait);
}

/** One pilot per kind, each showing exactly that item. */
function world(): Record<string, string> {
  const pilots: Record<string, string> = {
    questions: feature('clarifying'),
    plan: feature('proposed'),
    start: feature('staffing'),
    stopped: feature('paused', 'Stage 2 (Leg 1) failed. Open its run to see why, then retry or skip it.'),
  };
  pilots.tests = feature('running'); stage(pilots.tests, 'acceptance', 'review');
  pilots.checklist = feature('running'); stage(pilots.checklist, 'review', 'review');
  pilots.cartridge = feature('running'); stage(pilots.cartridge, 'workflow', 'waiting', 'No Claude Code cartridge is running in r. Launch one.');
  return pilots;
}
const mine = (pilots: Record<string, string>) => needsYou().filter((i) => Object.values(pilots).includes(i.pilotId));

test('every kind: dismissing it removes exactly that item and leaves the others', () => {
  const pilots = world();
  const before = mine(pilots);
  assert.deepEqual(before.map((i) => i.kind).sort(), Object.keys(pilots).sort(), 'the world shows one item of each kind');
  const dismissed = new Set<string>();
  for (const item of before) {
    assert.equal(dismissNeedsYou(item.key), true, `${item.kind}: dismiss`);
    dismissed.add(item.key);
    const now = mine(pilots).map((i) => i.key).sort();
    assert.deepEqual(now, before.map((i) => i.key).filter((key) => !dismissed.has(key)).sort(), `after dismissing ${item.kind}`);
  }
  assert.equal(mine(pilots).length, 0);
});

test('a dismissal holds only while the same thing waits: a new message is listed again', () => {
  const pilot = feature('paused', 'Stage 2 (Leg 1) failed. Open its run to see why, then retry or skip it.');
  const [item] = needsYou().filter((i) => i.pilotId === pilot);
  assert.equal(dismissNeedsYou(item.key), true);
  assert.equal(needsYou().filter((i) => i.pilotId === pilot).length, 0);
  db.prepare('UPDATE goal_pilots SET attention = ? WHERE id = ?').run('Stage 3 (Live eval) failed. Open its run to see why, then retry or skip it.', pilot);
  const again = needsYou().filter((i) => i.pilotId === pilot);
  assert.equal(again.length, 1, 'a different stop is a new ask');
  assert.match(again[0].what, /Stage 3/);
  // …and the old dismissal is gone: if it stops for the first reason again, that is listed too.
  db.prepare('UPDATE goal_pilots SET attention = ? WHERE id = ?').run('Stage 2 (Leg 1) failed. Open its run to see why, then retry or skip it.', pilot);
  assert.equal(needsYou().filter((i) => i.pilotId === pilot).length, 1, 'a dismissal does not come back with an old message');
});

test('once an item leaves state its dismissal is forgotten; an unknown key is refused', () => {
  const pilot = feature('proposed');
  const [item] = needsYou().filter((i) => i.pilotId === pilot);
  assert.equal(dismissNeedsYou(item.key), true);
  db.prepare("UPDATE goal_pilots SET phase = 'running' WHERE id = ?").run(pilot);
  needsYou(); // the plan was accepted: nothing waits, the dismissal is dropped
  assert.equal((db.prepare('SELECT COUNT(*) AS c FROM needs_you_dismissed WHERE key = ?').get(item.key) as { c: number }).c, 0);
  db.prepare("UPDATE goal_pilots SET phase = 'proposed' WHERE id = ?").run(pilot);
  assert.equal(needsYou().filter((i) => i.pilotId === pilot).length, 1, 'a new plan to approve is listed');
  assert.equal(dismissNeedsYou('no-such-key'), false);
});

test('POST /api/needs-you/dismiss {key}: 200 and gone; 400 without a key; 404 for one not waiting', async () => {
  const pilot = feature('staffing');
  const [item] = needsYou().filter((i) => i.pilotId === pilot);
  const app = express(); app.use(express.json()); app.use('/api/needs-you', needsYouRouter);
  const server = await new Promise<import('node:http').Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/needs-you`;
  const post = (body: unknown) => fetch(`${base}/dismiss`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await post({})).status, 400);
    assert.equal((await post({ key: 'nothing-waits-here' })).status, 404);
    assert.equal((await post({ key: item.key })).status, 200);
    const list = await (await fetch(base)).json() as { key: string }[];
    assert.ok(!list.some((i) => i.key === item.key), 'GET still lists the dismissed item');
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
