/**
 * "USE THE APP" — THE STANDING PREVIEW (2026-12-19).
 *
 * REQUESTED: "would it be possible to have a permanent link for each tester, and they can jump at
 * any point and have a list of features they can test or simply play with the app at the stage it
 * is."
 *
 * A project can keep ONE preview of the app as it is today: its main branch (or, for a project
 * built in place, the folder as it was last delivered). It does not expire, it is rebuilt when the
 * code moves, and — because a round opens the newest version that has its feature — a feature
 * whose own preview has expired stays testable in it.
 *
 * SCOPE — 12 things:
 *   S1  off by default: nothing is started
 *   S2  turned on (the owner's settings route): a live preview of the main branch, at the address "app"
 *   S3  a feature called "App" does not take that address
 *   S4  the code moves (a feature lands on main): the next sweep rebuilds it — one standing preview, the old one gone
 *   S5  the tester's /previews says which one is the standing app
 *   S6  feedback from the tester's page that names no build is about the feature they were given, not the standing app
 *   S7  feedback that names a feature (the box under that feature) gets the version it is tested on
 *   S8  it does not expire; a feature's preview does
 *   S9  that feature is still a round — it opens the standing app — once its own preview is gone
 *   S10 a project built in place: the standing app is the folder as last delivered, not origin's older main
 *   S11 turned off: it stops; a feature nothing runs any more is listed as "earlier", without a link
 *   S12 its app stops: it is started again (not in a loop: five minutes apart), same address  [runs after S5]
 */
import './helpers/isolated-db.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import type { Server } from 'node:http';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-standing-'));
process.env.NEONCORE_TESTER_DIR = path.join(TMP, 'shots');
process.env.NEONCORE_PREVIEW_DIR = path.join(TMP, 'previews');
process.env.NEONCORE_PREVIEW_PORT_START = String(5200 + Math.floor(Math.random() * 400));

import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import { fleetAuth } from '../src/lib/auth.ts';
import testerRouter, { testerPublicRouter, resetRateLimits } from '../src/routes/tester.ts';
import { enableTesting, updateTesterProject, addTester, getTesterProject, listFeedback } from '../src/lib/tester/store.ts';
import { getPreview, listPreviews, previewSettled, startPreview, sweepPreviews, stopAllPreviewProcesses, ensureStanding, type Preview } from '../src/lib/tester/previews.ts';
import { setPreviewServerPort } from '../src/lib/tester/preview-gate.ts';
import { setTesterSender } from '../src/lib/tester/classify.ts';
import { setBriefByOwner } from '../src/lib/tester/briefs.ts';
import { folderCommit } from '../src/lib/tester/hub.ts';
import { stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';

installStubIO();
setTesterSender(() => ({ ok: true }));

const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const ORIGIN = path.join(TMP, 'origin.git');
const WORK = path.join(TMP, 'dev', 'app');     // where features are written and pushed from
const REPO = path.join(TMP, 'hub', 'app');     // the project's folder on this Mac
const APP = `const http = require('http');
http.createServer((req, res) => { res.writeHead(200, {'Content-Type': 'text/html'}); res.end('<html><head><title>App</title></head><body>app</body></html>'); }).listen(process.env.PORT, '127.0.0.1');
`;
const P = 'st-proj';
const GOAL = 'st-gallery';

let server: Server; let base = ''; let KEY = ''; let TOKEN = ''; let TESTER = '';
before(async () => {
  fs.mkdirSync(path.dirname(WORK), { recursive: true }); fs.mkdirSync(path.dirname(REPO), { recursive: true });
  execFileSync('git', ['init', '--bare', '-q', '-b', 'main', ORIGIN]);
  execFileSync('git', ['clone', '-q', ORIGIN, WORK], { stdio: 'ignore' });
  for (const [k, v] of [['user.email', 't@t'], ['user.name', 't']]) git(WORK, 'config', k, v);
  fs.writeFileSync(path.join(WORK, 'server.js'), APP);
  git(WORK, 'add', '.'); git(WORK, 'commit', '-q', '-m', 'the app'); git(WORK, 'push', '-q', 'origin', 'main');
  execFileSync('git', ['clone', '-q', ORIGIN, REPO], { stdio: 'ignore' });
  for (const [k, v] of [['user.email', 't@t'], ['user.name', 't']]) git(REPO, 'config', k, v);
  // A feature on its own branch, pushed, not on main yet.
  git(WORK, 'checkout', '-q', '-b', 'feature/gallery');
  fs.writeFileSync(path.join(WORK, 'gallery.txt'), 'gallery');
  git(WORK, 'add', '.'); git(WORK, 'commit', '-q', '-m', 'gallery'); git(WORK, 'push', '-q', 'origin', 'feature/gallery');
  git(WORK, 'checkout', '-q', 'main');

  db.prepare(`INSERT INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, 'App', ?, ?, ?)`).run(P, REPO, iso(), iso());
  const app = express();
  app.use(express.json({ limit: '25mb' }));
  app.use(fleetAuth());
  app.use('/api/t', testerPublicRouter);
  app.use('/api/tester', testerRouter);
  base = await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`)); });
  process.env.NEONCORE_URL = base;
  setPreviewServerPort(Number(new URL(base).port));
  enableTesting(P);
  updateTesterProject(P, { recipe: { command: 'node server.js', path: '/', waitSec: 20 } });
  KEY = getTesterProject(P)!.key;
  const t = addTester(P, 'Rae'); TOKEN = t.token; TESTER = t.id;
});
after(() => { stopAllPreviewProcesses(); server?.close(); stopGoalPilotRunner(); });

const standing = (): Preview[] => listPreviews(P).filter((p) => (p as Preview & { standing?: boolean }).standing);
const settleAll = async () => { for (const p of listPreviews(P)) await previewSettled(p.id); };
const live = (id: string) => { const p = getPreview(id)!; assert.equal(p.status, 'live', `${p.error}\n${p.log}`); return p; };
const mine = (pathname: string, init?: RequestInit) => { resetRateLimits(); return fetch(`${base}/api/t/${KEY}/p/${TOKEN}${pathname}`, init); };
const say = (body: Record<string, unknown>) => mine('/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
interface RoundRow { goalId: string; previewId: string; ownPreviewId: string; link: string }
const rounds = async () => (await (await mine('/rounds')).json()) as { rounds: RoundRow[]; earlier?: { goalId: string; feature: string; answered: boolean }[] };

test('S1 · off by default: nothing is started', async () => {
  assert.equal((getTesterProject(P) as unknown as { standing: boolean }).standing, false);
  await ensureStanding(P);
  await sweepPreviews();
  assert.deepEqual(listPreviews(P), []);
});

let first = '';
test('S2 · turned on in the settings: a live preview of the main branch, at the address "app"', async () => {
  const res = await fetch(`${base}/api/tester/projects/${P}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ standing: true }) });
  assert.equal(res.status, 200);
  const view = (await res.json()) as { project: { standing: boolean }; previews: { standing: boolean; slug: string }[] };
  assert.equal(view.project.standing, true);
  assert.deepEqual(view.previews.map((p) => [p.standing, p.slug]), [[true, 'app']], 'the settings answer already shows it starting');
  await settleAll();
  const [pv] = standing();
  assert.ok(pv, 'there is a standing preview');
  const p = live(pv.id);
  assert.deepEqual([p.slug, p.branch, p.featureGoalId, p.commitSha], ['app', 'main', '', git(WORK, 'rev-parse', 'main')]);
  first = p.id;
  // Asked again with nothing changed: the same one, not another build.
  await ensureStanding(P); await sweepPreviews(); await settleAll();
  assert.deepEqual(standing().map((s) => s.id), [first]);
});

let featurePreview = '';
test('S3 · a feature called "App" does not take the standing app\'s address', async () => {
  const pv = await startPreview({ projectId: P, branch: 'feature/gallery', featureName: 'App' });
  assert.notEqual(pv.slug, 'app');
  await previewSettled(pv.id);
  assert.equal(getPreview(first)!.status, 'live', 'the standing app was not replaced by it');
  const { stopPreview } = await import('../src/lib/tester/previews.ts');
  await stopPreview(pv.id);

  // The feature the testers are given: done, with its steps, previewed from its branch.
  db.prepare(`INSERT INTO goals (id, name, status, created_at, updated_at, project_id, origin, done_at) VALUES (?, 'Gallery', 'achieved', ?, ?, ?, 'planned', ?)`).run(GOAL, iso(), iso(), P, iso(60_000));
  setBriefByOwner(GOAL, { intro: 'The gallery is new.', steps: ['Open the gallery'], questions: [{ text: 'Did it open?', kind: 'yes_no' }] });
  const f = await startPreview({ projectId: P, branch: 'feature/gallery', featureName: 'Gallery', featureGoalId: GOAL });
  await previewSettled(f.id);
  featurePreview = live(f.id).id;
  const r = (await rounds()).rounds.find((x) => x.goalId === GOAL)!;
  assert.equal(r.previewId, featurePreview, 'main does not have the gallery yet: it is tested on its own preview');
});

let second = '';
test('S4 · the code moves: the next sweep rebuilds the standing app — one of them, the old one gone', async () => {
  git(WORK, 'merge', '-q', '--no-ff', '-m', 'gallery lands', 'feature/gallery'); git(WORK, 'push', '-q', 'origin', 'main');
  await sweepPreviews();
  await settleAll();
  const now = standing();
  assert.equal(now.length, 1, 'exactly one standing preview');
  second = now[0].id;
  assert.notEqual(second, first);
  assert.equal(live(second).commitSha, git(WORK, 'rev-parse', 'main'), 'built from the new main');
  assert.equal(getPreview(first)!.status, 'stopped', 'the build it replaced is gone');
  assert.equal(live(featurePreview).id, featurePreview, 'the feature\'s own preview is untouched');
});

test('S5 · the tester\'s /previews says which one is the standing app', async () => {
  const { previews } = (await (await mine('/previews')).json()) as { previews: { id: string; standing: boolean; link: string }[] };
  assert.deepEqual(previews.map((p) => [p.id, p.standing]).sort(), [[featurePreview, false], [second, true]].sort());
  assert.match(previews.find((p) => p.standing)!.link, /nc_tester=/);
});

test('S12 · its app stops: a later sweep starts it again, at the same address', async () => {
  const was = getPreview(second)!;
  process.kill(-was.pid, 'SIGKILL');
  for (let i = 0; i < 100 && getPreview(second)!.status !== 'failed'; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(getPreview(second)!.status, 'failed');
  await sweepPreviews(); await settleAll();
  assert.equal(getPreview(second)!.status, 'failed', 'not at once: an app that keeps stopping is not started in a loop');
  await sweepPreviews(Date.now() + 6 * 60_000); await settleAll();
  const p = live(second);
  assert.deepEqual([p.slug, p.commitSha], [was.slug, was.commitSha]);
  assert.notEqual(p.pid, was.pid);
  assert.deepEqual(standing().map((x) => x.id), [second]);
});

test('S6 · feedback that names no build is about the feature they were given, not the standing app', async () => {
  assert.ok(getPreview(second)!.createdAt > getPreview(featurePreview)!.createdAt, 'the standing app is the newest preview');
  assert.equal((await say({ note: 'The gallery is slow' })).status, 201);
  const fb = listFeedback(P).find((f) => f.note === 'The gallery is slow')!;
  assert.deepEqual([fb.build, fb.feature], [getPreview(featurePreview)!.commitSha.slice(0, 12), GOAL]);
});

test('S7 · feedback from the box under a feature gets the version that feature is tested on', async () => {
  const r = (await rounds()).rounds.find((x) => x.goalId === GOAL)!;
  assert.equal(r.previewId, second, 'the gallery is on main now: it is tested in the standing app');
  assert.equal((await say({ note: 'The gallery has no back button', feature: GOAL })).status, 201);
  const fb = listFeedback(P).find((f) => f.note === 'The gallery has no back button')!;
  assert.deepEqual([fb.feature, fb.build], [GOAL, getPreview(second)!.commitSha.slice(0, 7)]);
  // What the app's own button reports is kept as it is.
  assert.equal((await say({ note: 'From the button', feature: GOAL, build: 'abc123' })).status, 201);
  assert.equal(listFeedback(P).find((f) => f.note === 'From the button')!.build, 'abc123');
});

test('S8 · it does not expire; a feature\'s preview does', async () => {
  await sweepPreviews(Date.now() + 30 * 86_400_000);
  await settleAll();
  assert.equal(getPreview(featurePreview)!.status, 'stopped');
  assert.equal(getPreview(second)!.status, 'live');
  assert.deepEqual(standing().map((s) => s.id), [second]);
});

test('S9 · the feature is still a round — in the standing app — once its own preview is gone', async () => {
  const got = await rounds();
  const r = got.rounds.find((x) => x.goalId === GOAL);
  assert.ok(r, 'still to test');
  assert.deepEqual([r!.previewId, r!.ownPreviewId], [second, featurePreview]);
  assert.match(r!.link, /^http/);
  assert.deepEqual(got.earlier, [], 'nothing is "earlier" while it can be tested');
});

test('S10 · a project built in place: the standing app is the folder as last delivered', async () => {
  git(REPO, 'pull', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(REPO, 'notes.txt'), 'built in place, never committed');
  const SNAP = folderCommit(REPO, 'st-notes');
  assert.notEqual(SNAP, git(REPO, 'rev-parse', 'HEAD'));
  const f = await startPreview({ projectId: P, repoPath: REPO, branch: 'main', commit: SNAP, featureName: 'Notes', featureGoalId: 'st-notes' });
  await previewSettled(f.id); live(f.id);
  await sweepPreviews();
  await settleAll();
  const now = standing();
  assert.equal(now.length, 1);
  assert.equal(live(now[0].id).commitSha, SNAP, 'origin\'s main does not have the notes; the folder does');
  assert.ok(fs.existsSync(path.join(now[0].worktree, 'notes.txt')), 'and the app testers use has them');
  // Nothing moved since: it is left alone.
  await sweepPreviews(); await settleAll();
  assert.deepEqual(standing().map((s) => s.id), [now[0].id]);
  const { stopPreview } = await import('../src/lib/tester/previews.ts');
  await stopPreview(f.id);
});

test('S11 · turned off: it stops; a feature nothing runs any more is "earlier", without a link', async () => {
  const res = await fetch(`${base}/api/tester/projects/${P}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ standing: false }) });
  assert.equal(((await res.json()) as { project: { standing: boolean } }).project.standing, false);
  assert.deepEqual(listPreviews(P).filter((p) => p.status !== 'failed'), []);
  await sweepPreviews(); await settleAll();
  assert.deepEqual(standing(), [], 'and it is not started again');
  const got = await rounds();
  assert.deepEqual(got.rounds.map((r) => r.goalId), []);
  assert.deepEqual(got.earlier, [{ goalId: GOAL, feature: 'Gallery', answered: false }]);
  assert.equal(TESTER.length > 0, true);
});
