/**
 * THE TESTER LOOP, STAGE 2 — preview links, across Macs.
 *   - a Mac LINKED to the hub sends a finished feature; the hub fetches the PUSHED branch into its
 *     own clone (found by remote, not path — the Macs' paths differ) and runs it;
 *   - each preview has its own data, seeded fresh on each build; a rebuild replaces it;
 *   - the gate: no tester link → locked; the link's key → a cookie; HTML gets the build tags and the
 *     Feedback button; the button's calls reach only /api/t/<this key>;
 *   - the tester page lists live previews; stop and expiry remove the app, worktree and data;
 *   - a wrong publish key is refused; a hub cannot also link to another hub.
 */
import './helpers/isolated-db.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import type { Server } from 'node:http';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-previews-'));
process.env.NEONCORE_TESTER_DIR = path.join(TMP, 'shots');
process.env.NEONCORE_PREVIEW_DIR = path.join(TMP, 'previews');
process.env.NEONCORE_PREVIEW_PORT_START = String(4700 + Math.floor(Math.random() * 400));

import db from '../src/db.ts';
import { fleetAuth } from '../src/lib/auth.ts';
import testerRouter, { testerPublicRouter, resetRateLimits } from '../src/routes/tester.ts';
import { enableTesting, updateTesterProject, addTester, getTesterProject } from '../src/lib/tester/store.ts';
import { getPreview, listPreviews, previewSettled, stopPreview, sweepPreviews, remoteKey, stopAllPreviewProcesses, publishKeyOf } from '../src/lib/tester/previews.ts';
import { setPreviewServerPort, injectHtml } from '../src/lib/tester/preview-gate.ts';
import { linkHub, parseHubCode, deliverPreview, hubCode } from '../src/lib/tester/hub.ts';

const now = () => new Date().toISOString();
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// The repo on "GitHub" (a bare remote), the hub's clone (Mac Pro) and the laptop's clone (MacBook) at a different path.
const ORIGIN = path.join(TMP, 'origin.git');
const HUB_CLONE = path.join(TMP, 'macpro', 'Documents', 'Git', 'app');
const LAPTOP_CLONE = path.join(TMP, 'macbook', 'Code', 'app');
const APP = `const http = require('http'); const fs = require('fs');
const seeded = fs.existsSync(process.env.NEONCORE_PREVIEW_DATA + '/seed');
http.createServer((req, res) => {
  if (req.url.startsWith('/api/')) { res.writeHead(200, {'Content-Type': 'application/json'}); res.end(JSON.stringify({ cookie: req.headers.cookie || '' })); return; }
  res.writeHead(200, {'Content-Type': 'text/html'}); res.end('<html><head><title>App</title></head><body>VERSION ' + (seeded ? 'seeded' : 'empty') + '</body></html>');
}).listen(process.env.PORT, '127.0.0.1');
`;

const HUB_PROJECT = 'proj-hub';
const LAPTOP_PROJECT = 'proj-laptop';   // the same project, as the laptop's NeonCore knows it

let server: Server; let base = '';
before(async () => {
  fs.mkdirSync(path.dirname(HUB_CLONE), { recursive: true });
  fs.mkdirSync(path.dirname(LAPTOP_CLONE), { recursive: true });
  execFileSync('git', ['init', '--bare', '-q', '-b', 'main', ORIGIN]);
  execFileSync('git', ['clone', '-q', ORIGIN, LAPTOP_CLONE], { stdio: 'ignore' });
  for (const [k, v] of [['user.email', 't@t'], ['user.name', 't']]) git(LAPTOP_CLONE, 'config', k, v);
  fs.writeFileSync(path.join(LAPTOP_CLONE, 'README.md'), 'app\n');
  git(LAPTOP_CLONE, 'add', '.'); git(LAPTOP_CLONE, 'commit', '-q', '-m', 'init'); git(LAPTOP_CLONE, 'push', '-q', 'origin', 'main');
  execFileSync('git', ['clone', '-q', ORIGIN, HUB_CLONE], { stdio: 'ignore' });
  // The feature, built on the laptop and pushed — the hub's clone has never seen this branch.
  git(LAPTOP_CLONE, 'checkout', '-q', '-b', 'feature/gallery-search');
  fs.writeFileSync(path.join(LAPTOP_CLONE, 'server.js'), APP);
  git(LAPTOP_CLONE, 'add', '.'); git(LAPTOP_CLONE, 'commit', '-q', '-m', 'gallery search'); git(LAPTOP_CLONE, 'push', '-q', 'origin', 'feature/gallery-search');

  db.prepare(`INSERT INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, 'App', ?, ?, ?)`).run(HUB_PROJECT, HUB_CLONE, now(), now());
  db.prepare(`INSERT INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, 'App', ?, ?, ?)`).run(LAPTOP_PROJECT, LAPTOP_CLONE, now(), now());

  const app = express();
  app.use(express.json({ limit: '25mb' }));
  app.use(fleetAuth());
  app.use('/api/t', testerPublicRouter);
  app.use('/api/tester', testerRouter);
  base = await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`)); });
  setPreviewServerPort(Number(new URL(base).port));
});
after(() => { stopAllPreviewProcesses(); server?.close(); });

const gateUrl = (id: string) => `http://127.0.0.1:${getPreview(id)!.gatewayPort}`;

test('remotes match across ssh and https spellings; hub codes round-trip', () => {
  assert.equal(remoteKey('git@github.com:Acme/App.git'), remoteKey('https://github.com/acme/app'));
  assert.notEqual(remoteKey('git@github.com:acme/app.git'), remoteKey('git@github.com:acme/other.git'));
  const code = hubCode('https://t.example.com/', 'KEY123', 'p'.repeat(24));
  assert.deepEqual(parseHubCode(code), { hubUrl: 'https://t.example.com/api/t/KEY123', publishKey: 'p'.repeat(24) });
  assert.throws(() => parseHubCode('https://t.example.com/api/t/KEY123'), /not a hub code/);
  assert.throws(() => parseHubCode('nonsense#' + 'p'.repeat(24)), /not a hub code/);
});

let previewId = '';
test('a feature built on another Mac becomes a preview on the hub, with its own seeded data', async () => {
  enableTesting(HUB_PROJECT, ['http://localhost:3000']);
  updateTesterProject(HUB_PROJECT, { recipe: {
    command: 'node server.js', setup: `node -e "require('fs').writeFileSync(process.env.NEONCORE_PREVIEW_DATA + '/seed', '1')"`, path: '/', waitSec: 20,
  } });
  const hub = getTesterProject(HUB_PROJECT)!;

  // The laptop links with the hub's code, then its feature finishes.
  linkHub(LAPTOP_PROJECT, hubCode(base, hub.key, publishKeyOf(HUB_PROJECT)));
  const out = await deliverPreview({ projectId: LAPTOP_PROJECT, goalId: 'g-laptop', featureName: 'Gallery search', changes: 'Search no longer shows stale results.',
    repos: [{ repoPath: LAPTOP_CLONE, branch: 'feature/gallery-search' }] });
  assert.deepEqual(out, [{ where: 'hub' }]);

  const [pv] = listPreviews(HUB_PROJECT);
  assert.ok(pv, 'the hub has the preview');
  assert.equal(pv.repoPath, HUB_CLONE, 'found the hub’s own clone by its remote, not the laptop’s path');
  await previewSettled(pv.id);
  const live = getPreview(pv.id)!;
  assert.equal(live.status, 'live', live.error + '\n' + live.log);
  assert.equal(live.commitSha, git(LAPTOP_CLONE, 'rev-parse', 'HEAD'), 'runs exactly the pushed commit');
  assert.ok(fs.existsSync(path.join(live.dataDir, 'seed')), 'its own data was seeded');
  assert.ok(live.publicUrl.startsWith('http'), live.publicUrl);
  previewId = pv.id;
});

test('the gate: locked without a tester link; the link sets a cookie; pages get the build tags and the Feedback button', async () => {
  const hub = getTesterProject(HUB_PROJECT)!;
  const g = gateUrl(previewId);
  const locked = await fetch(`${g}/`, { redirect: 'manual' });
  assert.equal(locked.status, 403);
  assert.match(await locked.text(), /opens from your tester link/);
  assert.equal((await fetch(`${g}/?nc_key=wrong`, { redirect: 'manual' })).status, 403);

  const enter = await fetch(`${g}/page?nc_key=${hub.key}&nc_tester=tok1`, { redirect: 'manual' });
  assert.equal(enter.status, 302);
  assert.equal(enter.headers.get('location'), '/page?nc_tester=tok1', 'the key leaves the address; the tester token stays for the button');
  const cookie = String(enter.headers.get('set-cookie')).split(';')[0];
  assert.match(cookie, /^nc_preview_/);

  const page = await fetch(`${g}/page`, { headers: { cookie } });
  const html = await page.text();
  assert.match(html, /VERSION seeded/);
  assert.match(html, /<head><meta name="neoncore-build" content="[0-9a-f]{12}"><meta name="neoncore-feature" content="Gallery search"><script src="\/__neoncore\/t\/[^"]+\/feedback\.js" defer><\/script><title>/);

  // The app never sees the gate's cookie; its own cookies pass.
  const api = await (await fetch(`${g}/api/x`, { headers: { cookie: `${cookie}; app=1` } })).json() as { cookie: string };
  assert.equal(api.cookie, 'app=1');

  // The button's script and its calls go to NeonCore's /api/t/<this key> only.
  const js = await fetch(`${g}/__neoncore/t/${hub.key}/feedback.js`);
  assert.equal(js.status, 200);
  assert.match(await js.text(), /currentScript/);
  assert.equal((await fetch(`${g}/__neoncore/t/other-key/feedback.js`)).status, 404);
  // A raw path (fetch would resolve the dots away before sending): the gate refuses it itself.
  const raw = await new Promise<number>((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: Number(new URL(g).port), path: `/__neoncore/t/${hub.key}/../../tester/tunnel` }, (r) => { r.resume(); resolve(r.statusCode ?? 0); }).on('error', reject);
  });
  assert.equal(raw, 404);
});

test('the tester page lists live previews with their personal link', async () => {
  const hub = getTesterProject(HUB_PROJECT)!;
  const t = addTester(HUB_PROJECT, 'Dana');
  const j = await (await fetch(`${base}/api/t/${hub.key}/p/${t.token}/previews`)).json() as { previews: { feature: string; changes: string; link: string }[] };
  assert.equal(j.previews.length, 1);
  assert.equal(j.previews[0].feature, 'Gallery search');
  assert.equal(j.previews[0].changes, 'Search no longer shows stale results.');
  const link = new URL(j.previews[0].link);
  assert.equal(link.searchParams.get('nc_key'), hub.key);
  assert.equal(link.searchParams.get('nc_tester'), t.token);
});

test('a wrong publish key is refused; the hub cannot link to another hub', async () => {
  resetRateLimits();
  const hub = getTesterProject(HUB_PROJECT)!;
  const res = await fetch(`${base}/api/t/${hub.key}/previews`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-NeonCore-Publish': 'x'.repeat(24) }, body: '{"branch":"main"}' });
  assert.equal(res.status, 403);
  assert.throws(() => linkHub(HUB_PROJECT, hubCode(base, 'k', 'p'.repeat(24))), /already the hub/);
});

test('building the same feature again replaces its preview and starts its data fresh', async () => {
  const before = getPreview(previewId)!;
  fs.writeFileSync(path.join(before.dataDir, 'tester-made'), 'x');
  fs.appendFileSync(path.join(LAPTOP_CLONE, 'server.js'), '// v2\n');
  git(LAPTOP_CLONE, 'commit', '-q', '-am', 'v2'); git(LAPTOP_CLONE, 'push', '-q', 'origin', 'feature/gallery-search');
  await deliverPreview({ projectId: LAPTOP_PROJECT, goalId: 'g-laptop', featureName: 'Gallery search', changes: 'v2', repos: [{ repoPath: LAPTOP_CLONE, branch: 'feature/gallery-search' }] });
  // While the new build is under way the one testers have stays up (tester-preview-keeps-serving.test.ts) …
  const during = listPreviews(HUB_PROJECT);
  assert.deepEqual(during.map((p) => p.status).sort(), ['live', 'starting']);
  assert.equal(getPreview(previewId)!.status, 'live');
  const next = during.find((p) => p.id !== previewId)!;
  await previewSettled(next.id);
  // … and is replaced the moment the new one is live.
  const live = listPreviews(HUB_PROJECT);
  assert.equal(live.length, 1, 'one preview per feature');
  assert.equal(live[0].id, next.id);
  assert.equal(getPreview(previewId)!.status, 'stopped');
  const now2 = getPreview(live[0].id)!;
  assert.equal(now2.status, 'live', now2.error);
  assert.equal(now2.commitSha, git(LAPTOP_CLONE, 'rev-parse', 'HEAD'));
  assert.ok(!fs.existsSync(path.join(now2.dataDir, 'tester-made')), 'the old preview’s data is gone');
  assert.ok(fs.existsSync(path.join(now2.dataDir, 'seed')));
  previewId = now2.id;
});

test('stop removes the app, its worktree and its data; expiry stops it too', async () => {
  const pv = getPreview(previewId)!;
  const appUrl = `http://127.0.0.1:${pv.port}/`;
  assert.equal((await fetch(appUrl)).status, 200);
  await stopPreview(pv.id);
  assert.equal(getPreview(pv.id)!.status, 'stopped');
  await assert.rejects(fetch(appUrl, { signal: AbortSignal.timeout(1500) }), 'the app is gone');
  assert.ok(!fs.existsSync(pv.worktree) && !fs.existsSync(pv.dataDir));
  assert.ok(!git(HUB_CLONE, 'worktree', 'list').includes(pv.worktree), 'the git worktree is pruned');

  // A preview past its 7 days goes at the next sweep.
  const hub = getTesterProject(HUB_PROJECT)!;
  const res = await fetch(`${base}/api/t/${hub.key}/previews`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-NeonCore-Publish': publishKeyOf(HUB_PROJECT) },
    body: JSON.stringify({ remote: git(LAPTOP_CLONE, 'remote', 'get-url', 'origin'), branch: 'feature/gallery-search', featureName: 'Old one' }) });
  assert.equal(res.status, 202);
  const { id } = await res.json() as { id: string };
  await previewSettled(id);
  assert.equal(getPreview(id)!.status, 'live', getPreview(id)!.error);
  db.prepare('UPDATE tester_previews SET expires_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), id);
  await sweepPreviews();
  assert.equal(getPreview(id)!.status, 'stopped');
});

test('a preview whose app is gone after a NeonCore restart comes back at the sweep, data kept', async () => {
  const hub = getTesterProject(HUB_PROJECT)!;
  const res = await fetch(`${base}/api/t/${hub.key}/previews`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-NeonCore-Publish': publishKeyOf(HUB_PROJECT) },
    body: JSON.stringify({ repoName: 'app', branch: 'feature/gallery-search', featureName: 'Restart me' }) });
  const { id } = await res.json() as { id: string };
  await previewSettled(id);
  const pv = getPreview(id)!;
  fs.writeFileSync(path.join(pv.dataDir, 'tester-made'), 'x');
  stopAllPreviewProcesses();                           // the app died with the Mac: rows say live, nothing runs
  await new Promise((r) => setTimeout(r, 500));
  await sweepPreviews();
  await previewSettled(id);
  const back = getPreview(id)!;
  assert.equal(back.status, 'live', back.error);
  assert.ok(fs.existsSync(path.join(back.dataDir, 'tester-made')), 'a restart keeps the testers’ data');
  await stopPreview(id);
});

test('injection lands after <head>, else <html>, else first', () => {
  assert.equal(injectHtml('<html><head x="1"><title>a</title></head></html>', 'X'), '<html><head x="1">X<title>a</title></head></html>');
  assert.equal(injectHtml('<html lang="en"><body></body></html>', 'X'), '<html lang="en">X<body></body></html>');
  assert.equal(injectHtml('<p>hi</p>', 'X'), 'X<p>hi</p>');
});
