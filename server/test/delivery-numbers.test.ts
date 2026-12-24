/**
 * THE FOUR NUMBERS, AND A LOOK BACK PER RELEASE (2.2.3) — the Measure gaps on the idea-to-release
 * map: "The four numbers as such… the timestamps for two of them exist, nothing adds them up" and
 * "A look back per release. What was sent back and what testers caught is recorded per feature
 * and per build, never grouped by release."
 *
 * SCOPE (lib/delivery-numbers.ts, routes/projects.ts):
 *   N0  a project with nothing released: all 4 numbers say "nothing yet" (null), never 0
 *   N1  lead time        — median days from a feature's start to the release it went live in
 *   N2  release frequency — releases in the last 30 and 90 days, and per week
 *   N3  change failure rate — releases with a recorded problem / releases
 *   N4  time to restore  — median hours from a problem starting to it being fixed; open ones counted
 *   L   the look back: per release, its entries by kind, its features, what was sent back,
 *       what testers caught, how the deploy went, the problem it caused
 *   P   recording a problem: 5 requests (unknown release / no note / good / a second one open / unknown project)
 *       and marking it fixed: 3 requests (unknown / good / twice)
 */
import './helpers/isolated-db.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import db from '../src/db.js';
import { deliveryNumbers, recordProblem, restoreProblem, WINDOW_DAYS } from '../src/lib/delivery-numbers.ts';
import projectsRouter from '../src/routes/projects.ts';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-20T12:00:00Z');
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
let n = 0;
function project(): string {
  const id = `dn-${++n}`;
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,NULL,?,'','/tmp/dn','#fff',?,?)`).run(id, id, ago(200), ago(200));
  return id;
}
/** A feature created `created` days ago; with `started`, its pilot began then. */
function feature(pid: string, created: number, started?: number): string {
  const id = `dn-f-${++n}`;
  db.prepare(`INSERT INTO goals (id, name, description, status, created_at, updated_at, project_id, position, target_date, origin, done_at)
              VALUES (?,?,'','achieved',?,?,?,?,'','planned','')`).run(id, `Feature ${n}`, ago(created), ago(created), pid, n);
  if (started !== undefined) {
    db.prepare(`INSERT INTO goal_pilots (id, goal_id, phase, created_at, updated_at, started_at) VALUES (?,?,'completed',?,?,?)`).run(`dn-pl-${id}`, id, ago(created), ago(created), ago(started));
  }
  return id;
}
function entry(pid: string, release: string, releasedDaysAgo: number, kind = 'added', goalId = ''): void {
  db.prepare(`INSERT INTO project_changelog (id, project_id, goal_id, kind, title, release, released_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(`dn-e-${++n}`, pid, goalId, kind, `Change ${n}`, release, release ? ago(releasedDaysAgo) : null, ago(releasedDaysAgo), ago(releasedDaysAgo));
}
const stage = (goalId: string, attempts: number) =>
  db.prepare(`INSERT INTO goal_pilot_stages (id, pilot_id, position, attempts) VALUES (?,?,?,?)`).run(`dn-s-${++n}`, `dn-pl-${goalId}`, n, attempts);
const find = (pid: string, goalId: string, kind: string) =>
  db.prepare(`INSERT INTO tester_groups (id, project_id, title, kind, source_feature, created_at, updated_at) VALUES (?,?,?,?,?,?,?)`).run(`dn-g-${++n}`, pid, `Find ${n}`, kind, goalId, ago(1), ago(1));
function deploy(pid: string, version: string, status: string, daysAgo: number): void {
  db.prepare(`INSERT INTO project_releases (id, project_id, plan_id, option_id, title, place, agent_id, version, status, url, created_at, finished_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(`dn-r-${++n}`, pid, 'pl', 'o1', 'Vercel, production', 'vercel.com', 'a', version, status, status === 'done' ? 'https://shop.example' : '', ago(daysAgo), ago(daysAgo));
}

test('N0: nothing released — the four numbers say "nothing yet", not zero', () => {
  const pid = project();
  entry(pid, '', 3);                       // unreleased work is not a release
  const d = deliveryNumbers(pid, NOW)!;
  assert.equal(WINDOW_DAYS, 90);
  assert.deepEqual([d.leadTime.days, d.frequency.perWeek, d.changeFailure.rate, d.restore.hours], [null, null, null, null]);
  assert.deepEqual([d.leadTime.features, d.frequency.last30, d.frequency.last90, d.changeFailure.total, d.restore.open, d.releases.length], [0, 0, 0, 0, 0, 0]);
  assert.equal(deliveryNumbers('no-such-project', NOW), null);
});

test('N1–N4 + L: the four numbers add up, and each release looks back on what went into it', () => {
  const pid = project();
  // 1.0 — 80 days ago. One feature, started 90 days ago → 10 days.
  const f1 = feature(pid, 95, 90); entry(pid, '1.0', 80, 'added', f1);
  // 1.1 — 40 days ago. Two features: started 44 days ago → 4 days; no pilot, created 60 days ago → 20 days. Plus a fix tied to no feature.
  const f2 = feature(pid, 50, 44); const f3 = feature(pid, 60);
  entry(pid, '1.1', 40, 'added', f2); entry(pid, '1.1', 40, 'changed', f3); entry(pid, '1.1', 40, 'fixed');
  // 1.2 — 10 days ago. One feature, started 16 days ago → 6 days.
  const f4 = feature(pid, 20, 16); entry(pid, '1.2', 10, 'added', f4); entry(pid, '1.2', 10, 'security');
  // 0.9 — 120 days ago: outside the window, in no number, still in the look back.
  const f0 = feature(pid, 190, 180); entry(pid, '0.9', 120, 'added', f0);
  // 1.3 — deployed 2 days ago by a release option, with no changelog entry of its own: still a release.
  deploy(pid, '1.3', 'done', 2);
  deploy(pid, '1.2', 'done', 10);
  deploy(pid, '1.4', 'failed', 1);         // never went out: not a release
  entry(pid, '', 1);
  // What was sent back, and what testers caught, on the features of 1.1.
  stage(f2, 3); stage(f2, 1); stage(f4, 0);          // f2: two re-runs; a stage never run sends nothing back
  find(pid, f2, 'bug'); find(pid, f2, 'change'); find(pid, f3, 'bug'); find(pid, f3, 'noise'); find(pid, f4, 'question');
  // Problems: 1.1 caused one that lasted 6 hours; 1.2 one that lasted 2 hours; 1.3 has one still open.
  const p1 = recordProblem(pid, { release: '1.1', note: 'Checkout returned 500' }, NOW - 39 * DAY);
  restoreProblem(pid, p1.id, NOW - 39 * DAY + 6 * 3_600_000);
  const p2 = recordProblem(pid, { release: '1.2', note: 'Slow search' }, NOW - 9 * DAY);
  restoreProblem(pid, p2.id, NOW - 9 * DAY + 2 * 3_600_000);
  recordProblem(pid, { release: '1.3', note: 'Blank page on Safari' }, NOW - 1 * DAY);

  const d = deliveryNumbers(pid, NOW)!;
  // N1: leads in the window are 10, 4, 20, 6 → median 8.
  assert.deepEqual([d.leadTime.days, d.leadTime.features], [8, 4]);
  // N2: in 90 days: 1.0, 1.1, 1.2, 1.3 → 4; in 30 days: 1.2, 1.3 → 2; per week = 4 / (90/7).
  assert.deepEqual([d.frequency.last30, d.frequency.last90, d.frequency.perWeek], [2, 4, 0.31]);
  // N3: 3 of the 4 releases caused a problem.
  assert.deepEqual([d.changeFailure.rate, d.changeFailure.failed, d.changeFailure.total, d.changeFailure.failedDeploys], [0.75, 3, 4, 1]);
  // N4: restored in 6 h and 2 h → median 4; one still open.
  assert.deepEqual([d.restore.hours, d.restore.restored, d.restore.open], [4, 2, 1]);

  // L: newest first, every release once.
  assert.deepEqual(d.releases.map((r) => r.release), ['1.3', '1.2', '1.1', '1.0', '0.9']);
  const by = Object.fromEntries(d.releases.map((r) => [r.release, r]));
  assert.deepEqual([by['1.1'].entries, by['1.1'].kinds], [3, { added: 1, changed: 1, fixed: 1, removed: 0, security: 0 }]);
  assert.deepEqual(by['1.1'].features.map((f) => [f.id, f.leadDays]), [[f2, 4], [f3, 20]]);
  assert.deepEqual([by['1.1'].sentBack, by['1.1'].testerFinds], [2, { bugs: 2, changes: 1 }]);
  assert.deepEqual([by['1.1'].deploy, by['1.1'].problem?.note, by['1.1'].problem?.hours], [null, 'Checkout returned 500', 6]);
  assert.deepEqual([by['1.2'].entries, by['1.2'].sentBack, by['1.2'].testerFinds, by['1.2'].deploy?.title, by['1.2'].deploy?.url], [2, 0, { bugs: 0, changes: 0 }, 'Vercel, production', 'https://shop.example']);
  assert.deepEqual([by['1.3'].entries, by['1.3'].features.length, by['1.3'].deploy?.status, by['1.3'].problem?.restoredAt, by['1.3'].problem?.hours], [0, 0, 'done', null, null]);
  assert.deepEqual([by['1.0'].problem, by['0.9'].features[0].leadDays, by['0.9'].inWindow, by['1.0'].inWindow], [null, 60, false, true]);
});

const app = express();
app.use(express.json());
app.use('/api/projects', projectsRouter);
const server = app.listen(0, '127.0.0.1');
const base = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
before(() => new Promise<void>((ok) => (server.listening ? ok() : server.once('listening', () => ok()))));
after(() => server.close());
const post = (path: string, body: unknown) => fetch(`${base()}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('P: recording a problem (5 requests) and marking it fixed (3 requests)', async () => {
  const pid = project();
  entry(pid, '2.0', 5);
  const recs: { name: string; path: string; body: unknown; status: number; error?: RegExp }[] = [
    { name: 'unknown release', path: `/api/projects/${pid}/release-problems`, body: { release: '9.9', note: 'x' }, status: 404, error: /no release/ },
    { name: 'no note', path: `/api/projects/${pid}/release-problems`, body: { release: '2.0', note: ' ' }, status: 400, error: /what went wrong/ },
    { name: 'good', path: `/api/projects/${pid}/release-problems`, body: { release: '2.0', note: 'Login loop' }, status: 201 },
    { name: 'a second one while the first is open', path: `/api/projects/${pid}/release-problems`, body: { release: '2.0', note: 'Again' }, status: 409, error: /already/ },
    { name: 'unknown project', path: '/api/projects/nope/release-problems', body: { release: '2.0', note: 'x' }, status: 404, error: /not found/i },
  ];
  assert.equal(recs.length, 5);
  let problemId = '';
  for (const c of recs) {
    const r = await post(c.path, c.body);
    assert.equal(r.status, c.status, `${c.name}: ${await r.clone().text()}`);
    const j = await r.json() as Record<string, any>;
    if (c.error) { assert.match(j.error ?? '', c.error, c.name); continue; }
    problemId = j.releases.find((x: { release: string }) => x.release === '2.0').problem.id;
    assert.deepEqual([j.changeFailure.failed, j.changeFailure.total, j.restore.open, j.restore.hours], [1, 1, 1, null]);
  }
  const fixes: { name: string; id: string; status: number }[] = [
    { name: 'unknown', id: 'nope', status: 404 }, { name: 'good', id: problemId, status: 200 }, { name: 'twice', id: problemId, status: 409 },
  ];
  assert.equal(fixes.length, 3);
  for (const c of fixes) {
    const r = await post(`/api/projects/${pid}/release-problems/${c.id}/restored`, {});
    assert.equal(r.status, c.status, `${c.name}: ${await r.clone().text()}`);
    if (c.status !== 200) continue;
    const j = await r.json() as Record<string, any>;
    assert.deepEqual([j.restore.open, j.restore.restored, typeof j.restore.hours], [0, 1, 'number']);
  }
  const view = await (await fetch(`${base()}/api/projects/${pid}/delivery-numbers`)).json() as Record<string, any>;
  assert.deepEqual([view.windowDays, view.frequency.last30, view.releases.length], [90, 1, 1]);
  assert.equal((await fetch(`${base()}/api/projects/nope/delivery-numbers`)).status, 404);
});
