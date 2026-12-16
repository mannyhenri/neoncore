/**
 * A PREVIEW SAYS WHERE ITS BUILD IS, AND WHO IS TESTING IT.
 *
 * The owner's Testers tab showed a preview as "starting" for minutes with nothing else, and "live"
 * with no word on whether anyone had opened it.
 *
 *   while it builds     the step it is on: code → install → seed → start → address → live
 *   when it fails       the step it failed at stays (so the screen says WHERE)
 *   when it is live     each tester who came in through their own link: name, first and last seen,
 *                       and whether they are in it now. Someone with the link but no tester token
 *                       (the owner's "Open") is nobody.
 */
import './helpers/isolated-db.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-progress-'));
process.env.NEONCORE_TESTER_DIR = path.join(TMP, 'shots');
process.env.NEONCORE_PREVIEW_DIR = path.join(TMP, 'previews');
process.env.NEONCORE_PREVIEW_PORT_START = String(5700 + Math.floor(Math.random() * 300));

import db from '../src/db.ts';
import testerRouter from '../src/routes/tester.ts';
import { enableTesting, updateTesterProject, addTester, getTesterProject } from '../src/lib/tester/store.ts';
import { getPreview, startPreview, previewSettled, stopAllPreviewProcesses, PREVIEW_STAGES } from '../src/lib/tester/previews.ts';
import { testingNow, ACTIVE_MS } from '../src/lib/tester/presence.ts';
import { setInstallerForTests } from '../src/lib/qa/checkout.ts';

const now = () => new Date().toISOString();
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const PROJECT = 'pg-p';
const REPO = path.join(TMP, 'app');

let seenWhileInstalling = '';
before(() => {
  execFileSync('git', ['init', '-q', '-b', 'main', REPO]);
  for (const [k, v] of [['user.email', 't@t'], ['user.name', 't']]) git(REPO, 'config', k, v);
  fs.writeFileSync(path.join(REPO, 'package.json'), '{"name":"app","private":true}');
  fs.writeFileSync(path.join(REPO, 'server.js'), `require('http').createServer((q, s) => { s.writeHead(200, {'Content-Type': 'text/html'}); s.end('<html><head></head><body>APP</body></html>'); }).listen(process.env.PORT, '127.0.0.1');\n`);
  git(REPO, 'add', '.'); git(REPO, 'commit', '-q', '-m', 'init');
  db.prepare(`INSERT INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, 'App', ?, ?, ?)`).run(PROJECT, REPO, now(), now());
  enableTesting(PROJECT, []);
  setInstallerForTests(async (dir) => {
    const row = db.prepare('SELECT stage FROM tester_previews WHERE worktree = ?').get(dir) as { stage: string };
    seenWhileInstalling = row.stage;
  });
});
after(() => { stopAllPreviewProcesses(); setInstallerForTests(null); });

const recipe = (r: Record<string, unknown>) => updateTesterProject(PROJECT, { recipe: { command: 'node server.js', setup: '', path: '/', waitSec: 15, ...r } });

test(`progress: a preview names its step — ${PREVIEW_STAGES.length} steps, in order; a failed one keeps the step it failed at`, async () => {
  assert.deepEqual([...PREVIEW_STAGES], ['code', 'install', 'seed', 'start', 'address', 'live']);

  // It gets through: seen at "install" while installing, "live" at the end.
  recipe({});
  const ok = await startPreview({ projectId: PROJECT, branch: 'main', featureName: 'Works' });
  assert.equal(ok.stage, 'code', 'it starts at the first step');
  await previewSettled(ok.id);
  assert.equal(seenWhileInstalling, 'install');
  assert.deepEqual([getPreview(ok.id)!.status, getPreview(ok.id)!.stage], ['live', 'live'], getPreview(ok.id)!.error);

  // Each step it can fail at, and the step the screen is left showing.
  const FAILS: { name: string; recipe: Record<string, unknown>; stage: string }[] = [
    { name: 'the seed command fails', recipe: { setup: 'exit 3' }, stage: 'seed' },
    { name: 'the app exits before it answers', recipe: { command: 'exit 1' }, stage: 'start' },
  ];
  for (const f of FAILS) {
    recipe(f.recipe);
    const pv = await startPreview({ projectId: PROJECT, branch: 'main', featureName: f.name });
    await previewSettled(pv.id);
    assert.deepEqual([getPreview(pv.id)!.status, getPreview(pv.id)!.stage], ['failed', f.stage], `${f.name}: ${getPreview(pv.id)!.error}`);
  }
});

test('who is testing: testers who came in by their own link are named, with when; the owner\'s Open is nobody', async () => {
  recipe({});
  const rae = addTester(PROJECT, 'Rae'); const sam = addTester(PROJECT, 'Sam'); addTester(PROJECT, 'Never opened it');
  const pv = await startPreview({ projectId: PROJECT, branch: 'main', featureName: 'Presence' });
  await previewSettled(pv.id);
  const live = getPreview(pv.id)!;
  assert.equal(live.status, 'live', live.error);
  const gate = `http://127.0.0.1:${live.gatewayPort}`;
  const key = getTesterProject(PROJECT)!.key;
  assert.deepEqual(testingNow(pv.id), [], 'nobody yet');

  /** Open the preview as a browser would: the link, then a page with the cookies it was given. */
  const open = async (token: string) => {
    const enter = await fetch(`${gate}/?nc_key=${key}${token ? `&nc_tester=${token}` : ''}`, { redirect: 'manual' });
    assert.equal(enter.status, 302);
    const cookies = enter.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const page = await fetch(`${gate}${enter.headers.get('location')}`, { headers: { cookie: cookies } });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /APP/);
    return cookies;
  };
  const raeCookies = await open(rae.token);
  await open(sam.token);
  await open('');                      // the owner's "Open": the key, no tester
  await open('not-a-tester-token');    // a made-up token is nobody too

  const who = testingNow(pv.id);
  assert.deepEqual(who.map((w) => w.name).sort(), ['Rae', 'Sam']);
  assert.ok(who.every((w) => w.active && w.firstSeen && w.lastSeen), 'both are in it now');
  assert.doesNotMatch(raeCookies, new RegExp(rae.token), 'the cookie does not carry the tester\'s secret link token');

  // Sam went quiet; Rae is still clicking around.
  const longAgo = new Date(Date.now() - ACTIVE_MS - 60_000).toISOString();
  db.prepare('UPDATE tester_preview_visits SET last_seen = ? WHERE preview_id = ? AND tester_id = ?').run(longAgo, pv.id, sam.id);
  assert.deepEqual(testingNow(pv.id).map((w) => [w.name, w.active]).sort(), [['Rae', true], ['Sam', false]]);

  // The owner's screen gets it with the preview.
  const app = express(); app.use(express.json()); app.use('/api/tester', testerRouter);
  const server = app.listen(0);
  try {
    const view = await (await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/tester/projects/${PROJECT}`)).json() as { previews: { id: string; stage: string; testing: { name: string; active: boolean }[] }[] };
    const row = view.previews.find((p) => p.id === pv.id)!;
    assert.equal(row.stage, 'live');
    assert.deepEqual(row.testing.map((w) => [w.name, w.active]).sort(), [['Rae', true], ['Sam', false]]);
  } finally { server.close(); }
});
