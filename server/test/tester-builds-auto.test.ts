/**
 * THE TESTER LOOP, STAGE 3 — WHAT THE OWNER NO LONGER FILLS IN.
 *
 * REQUESTED (2026-12-16): "simplify this section, it has a lot of fields that aren't needed …
 * Remove what is done automatically. Make it simple for me too."
 *
 * SCOPE — every build setting that is worked out on the hub when it is left unset (AUTO below, 7),
 * and what the Testers tab is told about the project so it only offers what the project is:
 *   A. baseVersion          the repo's own version (tauri.conf.json, else package.json), else 0.1.0
 *   B. desktop.appDir       the folder that holds src-tauri, found in the checkout being built
 *   C. desktop.appleIdentity  this Mac's one "Developer ID Application" identity; none → ad-hoc
 *   D. android.dir          the folder that holds gradlew
 *   E. ios.dir              the folder that holds the .xcodeproj / .xcworkspace
 *   F. sims.iosDir          the same
 *   G. sims.androidAvd      the hub's Android Virtual Device
 *   1. every one of A–G, left unset, is filled in — one release, one phone;
 *   2. a value the owner DID set still wins (nothing saved is lost);
 *   3. the project view says what the repo holds; a web app holds nothing to build.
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

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-builds-auto-'));
process.env.NEONCORE_TESTER_DIR = path.join(TMP, 'shots');
process.env.NEONCORE_RELEASES_DIR = path.join(TMP, 'releases');

import db from '../src/db.ts';
import { fleetAuth } from '../src/lib/auth.ts';
import testerRouter, { testerPublicRouter, projectView } from '../src/routes/tester.ts';
import { enableTesting, updateTesterProject, addTester, getTesterProject } from '../src/lib/tester/store.ts';
import { DEFAULT_BUILD_SETTINGS } from '../src/lib/tester/build-settings.ts';
import { listReleases, getRelease } from '../src/lib/tester/releases.ts';
import { setBuildShellForTests, buildSettled, requestBuild } from '../src/lib/tester/builds.ts';
import { setSimDriverForTests, sessionSettled, type SimDriver } from '../src/lib/tester/sims.ts';
import * as detect from '../src/lib/tester/build-detect.ts';

const now = () => new Date().toISOString();
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const NATIVE = 'auto-native', SET = 'auto-set', WEB = 'auto-web';
const ORIGIN = path.join(TMP, 'origin.git');
const REPO = path.join(TMP, 'app');
const WEB_REPO = path.join(TMP, 'web');
const IDENTITY = 'Developer ID Application: Ann (TEAM123)';

interface Ran { command: string; cwd: string; env: NodeJS.ProcessEnv }
const ran: Ran[] = [];
setBuildShellForTests(async (command, o) => {
  ran.push({ command, cwd: o.cwd, env: o.env });
  if (command.includes('npx tauri build')) {
    const triple = /--target (\S+)/.exec(command)![1];
    const b = path.join(o.env.CARGO_TARGET_DIR!, triple, 'release', 'bundle');
    fs.mkdirSync(path.join(b, 'dmg'), { recursive: true });
    fs.writeFileSync(path.join(b, 'dmg', 'Desk.dmg'), 'DMG');
    return 0;
  }
  if (command.startsWith('xcrun altool')) return 0;
  const out = o.env.NEONCORE_OUT!;
  if (command === 'make android') { fs.writeFileSync(path.join(out, 'app-release.apk'), 'APK'); return 0; }
  if (command === 'make ipa') { fs.writeFileSync(path.join(out, 'Desk.ipa'), 'IPA'); return 0; }
  if (command === 'make sim') { fs.mkdirSync(path.join(out, 'Desk.app'), { recursive: true }); fs.writeFileSync(path.join(out, 'Desk.app', 'Info.plist'), 'x'); return 0; }
  return 127;
});

const avdsStarted: string[] = [];
const fake: SimDriver = {
  tools: async () => ({ ios: { ok: true, input: 'axe', why: '' }, android: { ok: true, avds: ['Pixel_9', 'Tablet_11'], why: '' } }),
  async start(_platform, o) { avdsStarted.push(o.settings.sims.androidAvd); return { device: `emulator-${o.port}`, name: 'Pixel_9', width: 1, height: 1, scale: 1, port: o.port }; },
  async frame() { return Buffer.from([]); },
  async input() { /* nothing */ },
  async stop() { /* nothing */ },
  async cleanupOrphans() { /* nothing */ },
};
setSimDriverForTests(fake);

let server: Server; let base = '';
before(async () => {
  execFileSync('git', ['init', '--bare', '-q', '-b', 'main', ORIGIN]);
  execFileSync('git', ['clone', '-q', ORIGIN, REPO], { stdio: 'ignore' });
  for (const [k, v] of [['user.email', 't@t'], ['user.name', 't']]) git(REPO, 'config', k, v);
  const write = (rel: string, body: string) => { fs.mkdirSync(path.dirname(path.join(REPO, rel)), { recursive: true }); fs.writeFileSync(path.join(REPO, rel), body); };
  write('package.json', '{"version":"9.9.9"}');
  write('apps/desk/package.json', '{"version":"2.3.1"}');
  write('apps/desk/src-tauri/tauri.conf.json', '{"productName":"Desk"}');
  write('mobile/android/gradlew', '#!/bin/sh\n');
  write('mobile/ios/App.xcodeproj/project.pbxproj', '// x\n');
  write('node_modules/other/src-tauri/tauri.conf.json', '{}');   // never looked into
  write('.gitignore', 'node_modules\n');
  git(REPO, 'add', '.'); git(REPO, 'commit', '-q', '-m', 'init'); git(REPO, 'push', '-q', 'origin', 'main');
  fs.mkdirSync(WEB_REPO, { recursive: true });
  fs.writeFileSync(path.join(WEB_REPO, 'package.json'), '{"version":"0.4.2","dependencies":{"electron":"1"}}');

  for (const [id, repo] of [[NATIVE, REPO], [SET, REPO], [WEB, WEB_REPO]]) {
    db.prepare(`INSERT INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, 'Desk', ?, ?, ?)`).run(id, repo, now(), now());
    enableTesting(id, []);
  }
  detect.setAppleIdentityFinderForTests(() => IDENTITY);
  const app = express();
  app.use(express.json());
  app.use(fleetAuth());
  app.use('/api/t', testerPublicRouter);
  app.use('/api/tester', testerRouter);
  base = await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`)); });
  process.env.NEONCORE_URL = base;
});
after(() => { server?.close(); setBuildShellForTests(null); setSimDriverForTests(null); detect.setAppleIdentityFinderForTests(null); });

/** Everything on, and NOT ONE of A–G set. */
const ON = {
  desktop: { enabled: true },
  android: { enabled: true, command: 'make android' },
  ios: { enabled: true, command: 'make ipa', apiKeyId: '2X9R4HXF34', apiIssuer: '69a6de70-03db-47e3-e053-5b8c7c11a4d1' },
  sims: { ios: true, iosCommand: 'make sim', android: true },
};

async function build(projectId: string) {
  ran.length = 0;
  const rel = requestBuild({ projectId, repoPath: REPO, branch: 'main' })!;
  await buildSettled(rel.id);
  const r = getRelease(rel.id)!;
  assert.equal(r.status, 'ready', r.error);
  assert.equal(r.error, '');
  const cwd = (re: RegExp) => { const x = ran.find((c) => re.test(c.command))!; return path.relative(path.join(process.env.NEONCORE_RELEASES_DIR!, 'work', r.id), x.cwd); };
  return { r, cwd, tauri: ran.find((c) => c.command.includes('npx tauri build'))! };
}
async function phoneAvd(projectId: string): Promise<string> {
  avdsStarted.length = 0;
  const key = getTesterProject(projectId)!.key;
  addTester(projectId, 'Dana');
  const token = (db.prepare('SELECT token FROM testers WHERE project_id = ?').get(projectId) as { token: string }).token;
  const res = await fetch(`${base}/api/t/${key}/p/${token}/phones`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ platform: 'android' }) });
  const json = await res.json() as { id: string; error?: string };
  assert.equal(res.status, 201, JSON.stringify(json));
  await sessionSettled(json.id);
  return avdsStarted[0];
}

test('1 · every setting the owner no longer fills in is worked out on the hub (7 of 7)', async () => {
  assert.equal(DEFAULT_BUILD_SETTINGS.baseVersion, '', 'no base version until the owner names one');
  updateTesterProject(NATIVE, { builds: ON });
  const b = getTesterProject(NATIVE)!.builds;
  assert.deepEqual([b.baseVersion, b.desktop.appDir, b.desktop.appleIdentity, b.android.dir, b.ios.dir, b.sims.iosDir, b.sims.androidAvd], ['', '', '', '', '', '', ''], 'none of them is set');

  const { r, cwd, tauri } = await build(NATIVE);
  const avd = await phoneAvd(NATIVE);
  const got: Record<string, string> = {
    'baseVersion': r.version,
    'desktop.appDir': cwd(/npx tauri build/),
    'desktop.appleIdentity': String(tauri.env.APPLE_SIGNING_IDENTITY),
    'android.dir': cwd(/^make android$/),
    'ios.dir': cwd(/^make ipa$/),
    'sims.iosDir': cwd(/^make sim$/),
    'sims.androidAvd': avd,
  };
  assert.deepEqual(got, {
    'baseVersion': '2.3.1-tester.1',
    'desktop.appDir': path.join('apps', 'desk'),
    'desktop.appleIdentity': IDENTITY,
    'android.dir': path.join('mobile', 'android'),
    'ios.dir': path.join('mobile', 'ios'),
    'sims.iosDir': path.join('mobile', 'ios'),
    'sims.androidAvd': 'Pixel_9',
  });
  assert.equal(ran.find((c) => c.command === 'make android')!.env.NEONCORE_BASE_VERSION, '2.3.1');
  assert.equal(JSON.parse(fs.readFileSync(/--config '([^']+)'/.exec(tauri.command)![1], 'utf8')).version, '2.3.1-tester.1');
});

test('1b · no Developer ID on this Mac → ad-hoc, as before; no version in the repo → 0.1.0', async () => {
  detect.setAppleIdentityFinderForTests(() => '');
  try {
    const { tauri } = await build(NATIVE);
    assert.equal(tauri.env.APPLE_SIGNING_IDENTITY, '-');
  } finally { detect.setAppleIdentityFinderForTests(() => IDENTITY); }
  assert.equal(detect.detectBuilds(path.join(TMP, 'nowhere')).version, '0.1.0');
});

test('2 · what the owner did set still wins (7 of 7)', async () => {
  fs.mkdirSync(path.join(REPO, 'alt', 'src-tauri'), { recursive: true });
  fs.writeFileSync(path.join(REPO, 'alt', 'src-tauri', 'tauri.conf.json'), '{}');
  for (const d of ['alt/and', 'alt/ios', 'alt/sim']) { fs.mkdirSync(path.join(REPO, d), { recursive: true }); fs.writeFileSync(path.join(REPO, d, 'keep'), ''); }
  git(REPO, 'add', '.'); git(REPO, 'commit', '-q', '-m', 'alt'); git(REPO, 'push', '-q', 'origin', 'main');
  updateTesterProject(SET, { builds: {
    baseVersion: '1.4.0',
    desktop: { enabled: true, appDir: 'alt', appleIdentity: 'Developer ID Application: Mine (ME)' },
    android: { enabled: true, command: 'make android', dir: 'alt/and' },
    ios: { ...ON.ios, dir: 'alt/ios' },
    sims: { ios: true, iosCommand: 'make sim', iosDir: 'alt/sim', android: true, androidAvd: 'Tablet_11' },
  } });
  const { r, cwd, tauri } = await build(SET);
  const avd = await phoneAvd(SET);
  assert.deepEqual(
    [r.version, cwd(/npx tauri build/), tauri.env.APPLE_SIGNING_IDENTITY, cwd(/^make android$/), cwd(/^make ipa$/), cwd(/^make sim$/), avd],
    ['1.4.0-tester.1', 'alt', 'Developer ID Application: Mine (ME)', path.join('alt', 'and'), path.join('alt', 'ios'), path.join('alt', 'sim'), 'Tablet_11'],
  );
  assert.equal(listReleases(SET).length, 1);
});

test('3 · the project view says what the repo holds — a web app holds nothing to build', () => {
  const native = (projectView(NATIVE) as { detected?: unknown }).detected;
  assert.deepEqual(native, { tauriDir: 'alt', androidDir: 'mobile/android', iosDir: 'mobile/ios', version: '9.9.9' }, 'the shallowest src-tauri; node_modules never looked into');
  const web = (projectView(WEB) as { detected?: unknown }).detected;
  assert.deepEqual(web, { tauriDir: null, androidDir: null, iosDir: null, version: '0.4.2' });
});
