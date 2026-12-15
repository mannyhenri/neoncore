/**
 * THE TESTER LOOP, STAGE 3B — phones in the browser, on the hub.
 *
 * SCOPE — a tester's phone session from start to feedback:
 *   1. start: the newest simulator build (iPhone) / .apk (Android) is installed on a fresh device;
 *      Android gets its own emulator port; a second ask reuses the session; a newer build replaces it;
 *   2. limits: maxSessions per project → 429; the hub without the tools → 503 saying what is missing;
 *      no build to try → 404;
 *   3. the screen: frames on request, shared within 250 ms; not live → refused;
 *   4. input: taps/swipes 0–1, text, keys — checked, then passed on; view-only → 409;
 *   5. ownership: another tester's link cannot see or drive the session;
 *   6. FEEDBACK FROM THE PHONE: the note, the phone's screen, the build and the feature go through the
 *      usual intake → classified → grouped ON THAT FEATURE → a plan waiting for one-tap approval;
 *   7. idle 10 min / age 60 min → ended and the device stopped; a hub restart ends them all and
 *      removes leftover devices;
 *   8. the page itself (CSP, controls, feedback panel); Android text escaping.
 */
import './helpers/isolated-db.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import type { Server } from 'node:http';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-phones-'));
process.env.NEONCORE_TESTER_DIR = path.join(TMP, 'shots');
process.env.NEONCORE_RELEASES_DIR = path.join(TMP, 'releases');

import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import { fleetAuth } from '../src/lib/auth.ts';
import testerRouter, { testerPublicRouter, resetRateLimits } from '../src/routes/tester.ts';
import { enableTesting, updateTesterProject, addTester, getTesterProject, getFeedback, TesterError } from '../src/lib/tester/store.ts';
import { createRelease, setRelease, releaseDir } from '../src/lib/tester/releases.ts';
import { setSimDriverForTests, getSession, sessionSettled, sweepSims, cleanupSimsOnBoot, adbText, SIM_IDLE_MS, type SimDriver, type SimInput, type SimTools } from '../src/lib/tester/sims.ts';
import { setTesterSender, sweepTesterRequests, requestsOfFeedback } from '../src/lib/tester/classify.ts';
import { getGroup } from '../src/lib/tester/groups.ts';
import { getPilot } from '../src/lib/goal-pilot.ts';
import { setProjectCartridges } from '../src/lib/resolve-agent.ts';
import { stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';

const io = installStubIO();
setTesterSender(() => ({ ok: true }));
const now = () => new Date().toISOString();
const P = 'ph-proj', REPO = '/tmp/nc-phones-repo';
db.prepare(`INSERT INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, 'Desk', ?, ?, ?)`).run(P, REPO, now(), now());
setProjectCartridges(P, [REPO]);
db.prepare(`INSERT INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, agent_type) VALUES ('ph-cart', 'mac/desk', 'mac', ?, 'desk', 'idle', ?, 'claude')`).run(REPO, now());
io.connect('ph-cart');
db.prepare(`INSERT INTO goals (id, name, project_id, status, created_at, updated_at) VALUES ('g-export', 'Export to PDF', ?, 'achieved', ?, ?)`).run(P, now(), now());

// ── the fake device driver ──────────────────────────────────────────────────────────────
let tools: SimTools = { ios: { ok: true, input: 'axe', why: '' }, android: { ok: true, avds: ['Pixel_9'], why: '' } };
const started: { platform: string; appPath: string; url: string; port: number }[] = [];
const stopped: string[] = [];
const inputs: SimInput[] = [];
let frames = 0; let viewOnly = false; let orphanPorts: number[] | null = null;
const fake: SimDriver = {
  tools: async () => tools,
  async start(platform, o) {
    started.push({ platform, appPath: o.appPath, url: o.url ?? '', port: o.port });
    await new Promise((r) => setTimeout(r, 20));
    return platform === 'ios'
      ? { device: `UDID-${o.sessionId.slice(0, 4)}`, name: 'iPhone 16 Pro · iOS 18.0', width: 1206, height: 2622, scale: 3, port: 0 }
      : { device: `emulator-${o.port}`, name: 'Pixel_9 · Android 15', width: 1344, height: 2992, scale: 1, port: o.port };
  },
  async frame() { frames++; return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]); },
  async input(_p, _d, ev) { if (viewOnly) throw new TesterError('this iPhone is view-only', 409); inputs.push(ev); },
  async stop(_p, d) { stopped.push(d.device); },
  async cleanupOrphans(ports) { orphanPorts = ports; },
};
setSimDriverForTests(fake);

/** A ready release with a simulator .app and an .apk, for feature g-export. */
function release(feature = 'Export to PDF', goal = 'g-export') {
  const r = createRelease(P, { featureName: feature, featureGoalId: goal, branch: 'feature/export', targets: ['android', 'ios-sim'] });
  fs.mkdirSync(path.join(releaseDir(r.id), 'ios-sim-Desk.app'), { recursive: true });
  fs.writeFileSync(path.join(releaseDir(r.id), 'android-app.apk'), 'APK');
  return setRelease(r.id, { status: 'ready', files: [
    { platform: 'ios-sim', role: 'simulator', name: 'ios-sim-Desk.app', bytes: 1, sha256: '', signature: '' },
    { platform: 'android', role: 'installer', name: 'android-app.apk', bytes: 3, sha256: '', signature: '' },
  ] });
}

let server: Server; let base = ''; let KEY = ''; let DANA = ''; let EVE = '';
before(async () => {
  const app = express();
  app.use(express.json({ limit: '25mb' }));
  app.use(fleetAuth());
  app.use('/api/t', testerPublicRouter);
  app.use('/api/tester', testerRouter);
  base = await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`)); });
  process.env.NEONCORE_URL = base;
  enableTesting(P, []);
  updateTesterProject(P, { builds: { sims: { ios: true, android: true, androidAvd: 'Pixel_9', maxSessions: 2 } } });
  KEY = getTesterProject(P)!.key;
  addTester(P, 'Dana'); addTester(P, 'Eve');
  const ts = db.prepare('SELECT name, token FROM testers WHERE project_id = ? ORDER BY name').all(P) as { name: string; token: string }[];
  DANA = ts.find((t) => t.name === 'Dana')!.token; EVE = ts.find((t) => t.name === 'Eve')!.token;
});
after(() => { server?.close(); setSimDriverForTests(null); stopGoalPilotRunner(); });

const call = async (method: string, p: string, body?: unknown) => {
  const r = await fetch(`${base}${p}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text, type: r.headers.get('content-type') ?? '' };
};
const t = (token: string) => `/api/t/${KEY}/p/${token}`;

test('2a · no build to try yet → 404', async () => {
  assert.equal((await call('POST', `${t(DANA)}/phones`, { platform: 'ios' })).status, 404);
});

let rel1 = ''; let iosSession = ''; let andSession = '';
test('1 · a phone boots with the newest build; Android gets its own port; asking again reuses it', async () => {
  rel1 = release().id;
  const r = await call('POST', `${t(DANA)}/phones`, { platform: 'ios' });
  assert.equal(r.status, 201, r.text);
  iosSession = r.json.id;
  assert.equal(r.json.page, `${base}${t(DANA)}/phones/${iosSession}`);
  assert.equal((await call('GET', `${t(DANA)}/phones/${iosSession}/status`)).json.status, 'starting');
  await sessionSettled(iosSession);
  const s = await call('GET', `${t(DANA)}/phones/${iosSession}/status`);
  assert.deepEqual([s.json.status, s.json.deviceName, s.json.version, s.json.feature], ['live', 'iPhone 16 Pro · iOS 18.0', '1.4.0-tester.1'.replace('1.4.0', getTesterProject(P)!.builds.baseVersion), 'Export to PDF']);
  assert.equal(started[0].appPath, path.join(releaseDir(rel1), 'ios-sim-Desk.app'));
  assert.equal((await call('POST', `${t(DANA)}/phones`, { platform: 'ios' })).json.id, iosSession, 'the same session');
  assert.equal(started.length, 1);

  const a = await call('POST', `${t(DANA)}/phones`, { platform: 'android' });
  andSession = a.json.id;
  await sessionSettled(andSession);
  assert.deepEqual([started[1].platform, started[1].appPath, started[1].port], ['android', path.join(releaseDir(rel1), 'android-app.apk'), 5560]);
});

test('2 · limits: a third phone is refused; missing tools say what is missing', async () => {
  const r = await call('POST', `${t(EVE)}/phones`, { platform: 'ios' });
  assert.deepEqual([r.status, r.json.error], [429, 'all 2 test phones are in use — try again in a few minutes']);
  tools = { ios: { ok: false, input: '', why: 'Xcode (with an iOS simulator runtime) is not installed on the hub' }, android: tools.android };
  updateTesterProject(P, { builds: { sims: { maxSessions: 4 } } });
  const n = await call('POST', `${t(EVE)}/phones`, { platform: 'ios' });
  assert.deepEqual([n.status, n.json.error], [503, 'the iPhone simulator is not available: Xcode (with an iOS simulator runtime) is not installed on the hub']);
  tools = { ios: { ok: true, input: 'axe', why: '' }, android: tools.android };
  assert.equal((await call('POST', `${t(EVE)}/phones`, { platform: 'windows' })).status, 400);
});

test('3 · the screen: JPEG frames, shared within 250 ms', async () => {
  frames = 0;
  const [a, b] = await Promise.all([call('GET', `${t(DANA)}/phones/${iosSession}/frame.jpg?w=400`), call('GET', `${t(DANA)}/phones/${iosSession}/frame.jpg?w=400`)]);
  assert.equal(a.status, 200);
  assert.match(a.type, /image\/jpeg/);
  assert.equal(b.status, 200);
  assert.equal(frames, 1, 'one capture for both');
});

test('4 · input: checked, then passed on; a view-only iPhone answers 409', async () => {
  inputs.length = 0;
  for (const ev of [{ type: 'tap', x: 0.5, y: 0.25 }, { type: 'swipe', x: 0.5, y: 0.8, x2: 0.5, y2: 0.2 }, { type: 'text', text: 'hello there' }, { type: 'key', key: 'home' }]) {
    assert.equal((await call('POST', `${t(DANA)}/phones/${iosSession}/input`, ev)).status, 200, JSON.stringify(ev));
  }
  assert.equal(inputs.length, 4);
  for (const bad of [{ type: 'tap', x: 2, y: 0 }, { type: 'key', key: 'power' }, { type: 'text', text: '' }, { type: 'drag' }]) {
    assert.equal((await call('POST', `${t(DANA)}/phones/${iosSession}/input`, bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal(inputs.length, 4, 'nothing bad reached the phone');
  viewOnly = true;
  try { assert.equal((await call('POST', `${t(DANA)}/phones/${iosSession}/input`, { type: 'tap', x: 0.1, y: 0.1 })).status, 409); } finally { viewOnly = false; }
});

test('5 · another tester\'s link cannot see or drive the session', async () => {
  for (const [m, p] of [['GET', ''], ['GET', '/status'], ['GET', '/frame.jpg'], ['POST', '/input'], ['POST', '/feedback'], ['POST', '/end']] as const) {
    assert.equal((await call(m, `${t(EVE)}/phones/${iosSession}${p}`, m === 'POST' ? { type: 'tap', x: 0, y: 0, note: 'x' } : undefined)).status, 404, `${m} ${p}`);
  }
  assert.equal((await call('GET', `/api/t/${KEY}/p/not-a-token/phones/${iosSession}/status`)).status, 404);
});

test('6 · feedback from the phone: screen + build + feature → grouped on that feature → a plan awaiting approval', async () => {
  resetRateLimits();
  const r = await call('POST', `${t(DANA)}/phones/${iosSession}/feedback`, { note: 'Export does nothing when I tap it' });
  assert.equal(r.status, 201, r.text);
  const f = getFeedback(r.json.id)!;
  assert.equal(f.note, 'Export does nothing when I tap it');
  assert.ok(f.screenshot.endsWith('.jpg'), 'the phone\'s screen is attached');
  assert.ok(fs.existsSync(path.join(process.env.NEONCORE_TESTER_DIR!, f.screenshot)));
  assert.equal(f.feature, 'g-export');
  assert.match(f.build, /-tester\.1$/);
  assert.match(f.url, /^simulator:\/\/ios\//);
  assert.match(f.userAgent, /iPhone simulator · iPhone 16 Pro/);

  sweepTesterRequests();
  const [req] = requestsOfFeedback(f.id);
  assert.ok(req, 'it was sent to the cartridge to classify');
  const ok = await fetch(`${base}/api/tester/requests/${req.id}/submit`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.NEONCORE_FLEET_TOKEN ?? 'dev-token'}` },
    body: JSON.stringify({ result: { kind: 'bug', title: 'Export: tapping Export does nothing', summary: 'Nothing happens.', size: 'small', reason: 'clear bug' } }),
  });
  assert.equal(ok.status, 200, await ok.clone().text());
  const g = getGroup(getFeedback(f.id)!.groupId)!;
  assert.equal(g.sourceFeature, 'g-export', 'tied to the feature the phone was running');
  const pilot = getPilot(g.pilotId)!;
  assert.equal(pilot.phase, 'scoping', 'a plan is being written; nothing is built until it is approved');
});

test('7 · idle and old sessions end and their devices stop; a restart ends all and removes leftovers', async () => {
  stopped.length = 0;
  db.prepare('UPDATE tester_sim_sessions SET last_seen = ? WHERE id = ?').run(new Date(Date.now() - SIM_IDLE_MS - 1000).toISOString(), iosSession);
  assert.equal(await sweepSims(), 1);
  assert.equal(getSession(iosSession)!.status, 'ended');
  assert.match(getSession(iosSession)!.error, /10 minutes without use/);
  assert.equal(stopped.length, 1);
  assert.equal((await call('GET', `${t(DANA)}/phones/${iosSession}/frame.jpg`)).status, 410);

  db.prepare('UPDATE tester_sim_sessions SET created_at = ? WHERE id = ?').run(new Date(Date.now() - 61 * 60_000).toISOString(), andSession);
  await sweepSims();
  assert.match(getSession(andSession)!.error, /after an hour/);

  // A newer build replaces a tester's open phone.
  const s1 = (await call('POST', `${t(EVE)}/phones`, { platform: 'android' })).json.id;
  await sessionSettled(s1);
  release('Dark mode', '');
  const s2 = (await call('POST', `${t(EVE)}/phones`, { platform: 'android' })).json.id;
  assert.notEqual(s2, s1);
  assert.equal(getSession(s1)!.status, 'ended');
  await sessionSettled(s2);
  assert.equal(getSession(s2)!.status, 'live');

  await cleanupSimsOnBoot();
  assert.equal(getSession(s2)!.status, 'ended');
  assert.deepEqual(orphanPorts, [getSession(s2)!.port], 'the emulator it left is killed');
});

test('8 · the page; Android text escaping; the owner sees the sessions', async () => {
  const s = (await call('POST', `${t(DANA)}/phones`, { platform: 'android' })).json.id;
  const page = await fetch(`${base}${t(DANA)}/phones/${s}`);
  const html = await page.text();
  assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  for (const x of ['Send feedback', 'data-key="back"', 'data-key="home"', '/frame.jpg?w=']) assert.ok(html.includes(x), x);
  assert.equal(adbText('a b&c'), 'a%sb\\&c');
  const list = await fetch(`${base}/api/tester/projects/${P}/phones`, { headers: { Authorization: `Bearer ${process.env.NEONCORE_FLEET_TOKEN ?? 'dev-token'}` } });
  assert.ok(((await list.json()) as unknown[]).length >= 4);
});

// ── phones for WEB apps: the feature's preview, in the phone's own browser ───────────────────
function livePreview(goal = 'g-export', feature = 'Export to PDF') {
  const id = `pv-${Math.random().toString(36).slice(2, 10)}`;
  const t = new Date().toISOString();
  db.prepare(`INSERT INTO tester_previews (id, project_id, slug, feature_name, feature_goal_id, repo_path, branch, commit_sha, source_machine, changes, worktree, data_dir, port, gateway_port, status, public_url, created_at, updated_at, expires_at)
    VALUES (?, ?, ?, ?, ?, '/r', 'feature/x', 'deadbeefcafe', 'hub', '', '', '', 4100, 4101, 'live', 'https://pv.example.com', ?, ?, ?)`)
    .run(id, P, id, feature, goal, t, t, new Date(Date.now() + 86_400_000).toISOString());
  return id;
}

test('W1 · a preview offers phones; each opens the preview in the phone browser, at an address that phone reaches', async () => {
  resetRateLimits();
  started.length = 0;
  updateTesterProject(P, { recipe: { path: '/app' } });
  const pv = livePreview();
  const list = await call('GET', `${t(DANA)}/previews`);
  const mine = list.json.previews.find((x: { id: string }) => x.id === pv);
  assert.deepEqual(mine.phones, ['ios', 'android'], 'phones turned on for the project → offered on every preview');

  const i = await call('POST', `${t(DANA)}/phones`, { platform: 'ios', previewId: pv });
  assert.equal(i.status, 201, i.text);
  await sessionSettled(i.json.id);
  const a = await call('POST', `${t(DANA)}/phones`, { platform: 'android', previewId: pv });
  await sessionSettled(a.json.id);
  const [ios, and] = started.slice(-2);
  assert.equal(ios.appPath, '');
  assert.match(ios.url, new RegExp(`^http://127\\.0\\.0\\.1:4101/app\\?nc_key=${KEY}&nc_tester=${DANA}$`), 'the iPhone simulator shares the Mac\'s localhost');
  assert.match(and.url, new RegExp(`^http://10\\.0\\.2\\.2:4101/app\\?nc_key=${KEY}&nc_tester=${DANA}$`), 'the emulator reaches the Mac at 10.0.2.2');
  const s = await call('GET', `${t(DANA)}/phones/${a.json.id}/status`);
  assert.deepEqual([s.json.status, s.json.version, s.json.feature], ['live', 'deadbee', 'Export to PDF']);
  assert.equal((await call('POST', `${t(DANA)}/phones`, { platform: 'android', previewId: pv })).json.id, a.json.id, 'same preview → same phone');
  for (const id of [i.json.id, a.json.id]) await call('POST', `${t(DANA)}/phones/${id}/end`);
});

test('W2 · feedback from a phone running a preview is tied to that preview\'s feature and commit', async () => {
  resetRateLimits();
  const pv = livePreview();
  const a = await call('POST', `${t(EVE)}/phones`, { platform: 'android', previewId: pv });
  await sessionSettled(a.json.id);
  const r = await call('POST', `${t(EVE)}/phones/${a.json.id}/feedback`, { note: 'The export button is cut off on a phone' });
  assert.equal(r.status, 201, r.text);
  const f = getFeedback(r.json.id)!;
  assert.equal(f.feature, 'g-export');
  assert.equal(f.build, 'deadbee');
  assert.match(f.url, /^simulator:\/\/android\/preview\//);
  assert.ok(f.screenshot);
  await call('POST', `${t(EVE)}/phones/${a.json.id}/end`);
});

test('W3 · refused: a stopped preview, another project\'s preview, phones turned off', async () => {
  resetRateLimits();
  const pv = livePreview();
  db.prepare(`UPDATE tester_previews SET status = 'stopped' WHERE id = ?`).run(pv);
  assert.equal((await call('POST', `${t(DANA)}/phones`, { platform: 'ios', previewId: pv })).status, 404);
  const other = livePreview();
  db.prepare(`UPDATE tester_previews SET project_id = 'someone-else' WHERE id = ?`).run(other);
  assert.equal((await call('POST', `${t(DANA)}/phones`, { platform: 'ios', previewId: other })).status, 404);
  const ok = livePreview();
  updateTesterProject(P, { builds: { sims: { ios: false } } });
  assert.equal((await call('POST', `${t(DANA)}/phones`, { platform: 'ios', previewId: ok })).status, 404, 'phones not turned on for iPhone');
  const list = await call('GET', `${t(DANA)}/previews`);
  assert.deepEqual(list.json.previews.find((x: { id: string }) => x.id === ok).phones, ['android']);
  updateTesterProject(P, { builds: { sims: { ios: true } } });
});
