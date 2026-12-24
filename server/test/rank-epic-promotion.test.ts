/**
 * THE CAPTAIN'S RANK IS EARNED BY EPICS (2.2.3) — "to bump to the next grade from captain to
 * general, and other levels, we need the following: an epic that was delivered on time with QA
 * passing across and 1 tester having a successful test across all features delivered with the epic."
 *
 * SCOPE — an epic earns a promotion only when ALL THREE are true (lib/project-rewards.ts epicPromotions):
 *   A  delivered on or before its date           (yes / late / no date / not delivered)
 *   B  its QA passed since its last feature was done (yes / no)
 *   C  ONE tester signed off EVERY feature of it  (one tester all / split over two testers / nobody)
 * Checked as the whole set of 4 × 2 × 3 = 24 states: exactly one of them promotes, and every other
 * one says what is missing. Then:
 *   D  a sign-off made before the feature was last done is not a test of what was delivered
 *   E  k earning epics → RANKS[min(k, 4)], for k = 0..6, with what the next rank takes
 *   F  goals reached no longer promote (they stay medals)
 */
import './helpers/isolated-db.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import db from '../src/db.js';
import { createEpic, planFeature } from '../src/lib/roadmap.js';
import { RANKS, rankFor, rewardCounts, projectRewards, epicPromotions } from '../src/lib/project-rewards.js';

let n = 0;
const NOW = Date.parse('2026-11-22T12:00:00Z');
function project(name = 'P'): string {
  const id = `rk-p-${++n}`;
  db.prepare(`INSERT INTO projects (id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,?,'','/code/x','#fff',?,?)`).run(id, name, '2026-01-01', '2026-01-01');
  return id;
}
function feature(projectId: string, epicId: string, doneOn?: string): string {
  const id = `rk-f-${++n}`;
  db.prepare(`INSERT INTO goals (id, name, description, status, created_at, updated_at, project_id, position, target_date, origin, done_at)
              VALUES (?,?,'',?,?,?,?,?,'','planned',?)`)
    .run(id, `Feature ${n}`, doneOn ? 'achieved' : 'active', '2026-01-01', '2026-01-01', projectId, n, doneOn ? `${doneOn}T10:00:00Z` : '');
  planFeature(id, { epicId });
  return id;
}
function tester(projectId: string, name: string): string {
  const id = `rk-t-${++n}`;
  db.prepare(`INSERT INTO testers (id, project_id, name, token, created_at) VALUES (?,?,?,?,?)`).run(id, projectId, name, `tok-${id}`, '2026-01-01');
  return id;
}
const signs = (projectId: string, goalId: string, testerId: string, at = '2026-11-21T09:00:00Z') =>
  db.prepare(`INSERT INTO tester_signoffs (project_id, goal_id, delivery_key, version, tester_id, created_at) VALUES (?,?,?,?,?,?)`).run(projectId, goalId, `preview:${goalId}-${at}`, 'v', testerId, at);
const qaPassed = (epicId: string) => db.prepare('UPDATE epics SET qa_passed_at = ? WHERE id = ?').run('2026-11-20T12:00:00Z', epicId);

type Delivery = 'on-time' | 'late' | 'undated' | 'open';
type Testing = 'one' | 'split' | 'none';
/** An epic of three features in the given state. */
function epic(p: string, a: Delivery, qa: boolean, c: Testing, ana: string, ben: string): string {
  const e = createEpic(p, { name: `${a}/${qa ? 'qa' : 'no-qa'}/${c}`, ...(a === 'undated' ? {} : { targetDate: a === 'late' ? '2026-11-01' : '2026-11-20' }) }).id;
  const fs = [feature(p, e, '2026-11-18'), feature(p, e, '2026-11-19'), feature(p, e, a === 'open' ? undefined : '2026-11-19')];
  if (qa) qaPassed(e);
  if (c === 'one') for (const f of fs) signs(p, f, ana);
  // Every feature has a sign-off, but no one tester covers them all.
  if (c === 'split') { signs(p, fs[0], ana); signs(p, fs[1], ana); signs(p, fs[2], ben); }
  return e;
}

test('A × B × C: of the 24 states an epic can be in, only "on time + QA passed + one tester signed every feature" promotes', () => {
  const states: { a: Delivery; qa: boolean; c: Testing }[] = [];
  for (const a of ['on-time', 'late', 'undated', 'open'] as const) for (const qa of [true, false]) for (const c of ['one', 'split', 'none'] as const) states.push({ a, qa, c });
  assert.equal(states.length, 24);
  let earning = 0;
  for (const s of states) {
    const p = project(`S ${s.a} ${s.qa} ${s.c}`);
    const ana = tester(p, 'Ana'); const ben = tester(p, 'Ben');
    const e = epic(p, s.a, s.qa, s.c, ana, ben);
    const row = epicPromotions(p, NOW).find((x) => x.id === e)!;
    const want = s.a === 'on-time' && s.qa && s.c === 'one';
    const label = `${s.a} / qa ${s.qa} / ${s.c}`;
    assert.equal(row.earned, want, `${label}: earned`);
    assert.equal(row.onTime, s.a === 'on-time', `${label}: on time`);
    // QA cannot have passed for an epic with a feature still open.
    assert.equal(row.qaPassed, s.qa && s.a !== 'open', `${label}: QA`);
    assert.equal(row.tested, s.c === 'one', `${label}: one tester on every feature`);
    assert.equal(row.tester, s.c === 'one' ? 'Ana' : '', `${label}: who`);
    assert.equal(row.features, 3);
    assert.equal(row.signed, s.c === 'one' ? 3 : s.c === 'split' ? 2 : 0, `${label}: the most one tester signed`);
    assert.equal(row.missing.length === 0, want, `${label}: says what is missing — ${row.missing.join(' | ')}`);
    assert.equal(row.missing.some((m) => /date|delivered/i.test(m)), s.a !== 'on-time', `${label}: names the delivery`);
    assert.equal(row.missing.some((m) => /QA/.test(m)), !(s.qa && s.a !== 'open'), `${label}: names QA`);
    assert.equal(row.missing.some((m) => /tester/i.test(m)), s.c !== 'one', `${label}: names the testers`);
    const r = projectRewards(p, NOW)!;
    assert.equal(r.rank.epics, want ? 1 : 0, `${label}: epics counted`);
    assert.equal(r.rank.title, want ? 'General' : 'Captain', `${label}: rank`);
    if (want) earning++;
  }
  assert.equal(earning, 1, 'exactly one state promotes');
});

test('D: a sign-off from before the feature was last done is not a test of what was delivered', () => {
  const p = project('Stale');
  const ana = tester(p, 'Ana');
  const e = createEpic(p, { name: 'E', targetDate: '2026-11-20' }).id;
  const f1 = feature(p, e, '2026-11-18'); const f2 = feature(p, e, '2026-11-19');
  qaPassed(e);
  signs(p, f1, ana);
  signs(p, f2, ana, '2026-11-10T09:00:00Z');       // an earlier round of f2, before it was reopened and done again
  let row = epicPromotions(p, NOW).find((x) => x.id === e)!;
  assert.deepEqual([row.earned, row.tested, row.signed], [false, false, 1]);
  signs(p, f2, ana, '2026-11-21T10:00:00Z');
  row = epicPromotions(p, NOW).find((x) => x.id === e)!;
  assert.deepEqual([row.earned, row.tested, row.signed, row.tester], [true, true, 2, 'Ana']);
});

test('E: k earning epics make the rank RANKS[min(k, 4)], for k = 0 to 6', () => {
  const p = project('Ladder');
  const ana = tester(p, 'Ana'); const ben = tester(p, 'Ben');
  // Epics that earn nothing are there throughout.
  epic(p, 'late', true, 'one', ana, ben); epic(p, 'on-time', false, 'one', ana, ben); epic(p, 'on-time', true, 'split', ana, ben);
  for (let k = 0; k <= 6; k++) {
    if (k > 0) epic(p, 'on-time', true, 'one', ana, ben);
    const r = projectRewards(p, NOW)!;
    const want = Math.min(k, RANKS.length - 1);
    assert.deepEqual([r.rank.index, r.rank.id, r.rank.title, r.rank.epics], [want, RANKS[want].id, RANKS[want].title, k], `${k}: rank`);
    assert.deepEqual(r.rank.next, want < RANKS.length - 1 ? { title: RANKS[want + 1].title, at: want + 1 } : null, `${k}: next`);
    assert.deepEqual(rankFor(k, r.rank.commendations).index, want);
    assert.equal(epicPromotions(p, NOW).filter((x) => x.earned).length, k);
    // The epic nearest to earning, of those that still can: never one that already earned, never a late one.
    if (r.rank.closest) { assert.equal(r.rank.closest.earned, false); assert.ok(r.rank.closest.missing.length > 0); assert.ok(!/after its date/.test(r.rank.closest.missing.join(' '))); }
  }
});

test('F: goals reached are medals, not rank', () => {
  const p = project('Goals');
  for (let k = 1; k <= 3; k++) {
    const id = `rk-o-${++n}`;
    db.prepare(`INSERT INTO objectives (id, name, status, created_at, updated_at) VALUES (?,?,?,?,?)`).run(id, `Goal ${n}`, 'reached', 'x', 'x');
    db.prepare(`INSERT INTO objective_service (objective_id, project_id, at) VALUES (?,?,?)`).run(id, p, 'x');
    const r = projectRewards(p, NOW)!;
    assert.equal(rewardCounts(p, NOW)!.goal, k);
    assert.deepEqual(r.families.find((f) => f.id === 'goal')!.tiers.map((t) => t.earned), [1, 2, 3, 4].map((t) => k >= t), `${k}: medals`);
    assert.deepEqual([r.rank.title, r.rank.epics], ['Captain', 0], `${k} goals reached: still a Captain`);
  }
});
