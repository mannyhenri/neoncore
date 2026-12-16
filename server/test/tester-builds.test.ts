/**
 * THE TESTER LOOP, STAGE 3 — tester builds made ON THE HUB (no CI, nothing billed).
 *
 * SCOPE — every step from "feature delivered" to "a tester installs or updates it":
 *   1. versions: <base>-tester.<n> counts up per project; SemVer order puts each after the last;
 *   2. settings: every field checked; unknown fields refused; a private key pasted as the public one
 *      refused; the PR #14 desktop columns carried over;
 *   3. delivery on the hub → ONE queued release builds every platform turned on, from the PUSHED
 *      branch in a throwaway worktree: Tauri Mac (with --config: version + updater at this hub, the
 *      signing key read from its file, the Apple identity, a kept cargo cache), Android (.apk),
 *      iOS (.ipa → altool upload to TestFlight), iOS simulator (.app); builds never overlap; the
 *      worktree and the scratch output are removed;
 *   4. failures: one platform failing does not lose the others; a branch that is not here, no
 *      src-tauri, a missing signing key, no .apk — each says what to do;
 *   5. delivery on another Mac → the hub builds it (found by remote);
 *   6. the updater: a universal Mac build serves Apple silicon and Intel; same/newer → 204;
 *   7. downloads: only installers and updates — never the simulator build or the .ipa;
 *   8. the tester page: Mac/Android downloads with how-to, iPhone = the TestFlight link, recent builds;
 *   9. the owner's Build button; nothing turned on → nothing built, web previews unchanged.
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

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-builds-'));
process.env.NEONCORE_TESTER_DIR = path.join(TMP, 'shots');
process.env.NEONCORE_RELEASES_DIR = path.join(TMP, 'releases');

import db from '../src/db.ts';
import { fleetAuth } from '../src/lib/auth.ts';
import testerRouter, { testerPublicRouter, resetRateLimits } from '../src/routes/tester.ts';
import { enableTesting, updateTesterProject, addTester, getTesterProject, revokeProjectKey } from '../src/lib/tester/store.ts';
import { readBuildSettings } from '../src/lib/tester/build-settings.ts';
import { publishKeyOf } from '../src/lib/tester/previews.ts';
import { linkHub, deliverPreview, hubCode } from '../src/lib/tester/hub.ts';
import { compareVersions, listReleases, getRelease, releasesRoot } from '../src/lib/tester/releases.ts';
import { setBuildShellForTests, buildSettled, targetsOf } from '../src/lib/tester/builds.ts';

const now = () => new Date().toISOString();
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const HUB = 'b-hub', LAPTOP = 'b-laptop', WEB = 'b-web';
const ORIGIN = path.join(TMP, 'origin.git');
const HUB_REPO = path.join(TMP, 'macpro', 'app');
const LAPTOP_REPO = path.join(TMP, 'macbook', 'Code', 'app');
const KEY_FILE = path.join(TMP, 'testers.key');
fs.writeFileSync(KEY_FILE, 'SECRET-TAURI-KEY\n');

// ── the fake shell: checks each command and leaves what a real build would ──────────────
interface Ran { command: string; cwd: string; env: NodeJS.ProcessEnv }
const ran: Ran[] = [];
let running = 0, overlapped = false;
const failing = new Set<string>();   // 'android', 'tauri', …
setBuildShellForTests(async (command, o) => {
  ran.push({ command, cwd: o.cwd, env: o.env });
  running++; if (running > 1) overlapped = true;
  await new Promise((r) => setTimeout(r, 15));
  try {
    o.onOutput(`building in ${o.cwd}\n`);
    if (command.includes('npx tauri build')) {
      if (failing.has('tauri')) return 1;
      const triple = /--target (\S+)/.exec(command)![1];
      const b = path.join(o.env.CARGO_TARGET_DIR!, triple, 'release', 'bundle');
      fs.mkdirSync(path.join(b, 'dmg'), { recursive: true }); fs.mkdirSync(path.join(b, 'macos', 'Desk.app', 'Contents'), { recursive: true });
      fs.writeFileSync(path.join(b, 'dmg', 'Desk_1.4.0_universal.dmg'), 'DMG');
      fs.writeFileSync(path.join(b, 'macos', 'Desk.app', 'Contents', 'Info.plist'), 'x');
      fs.writeFileSync(path.join(b, 'macos', 'Desk.app.tar.gz'), 'MACUPDATE');
      fs.writeFileSync(path.join(b, 'macos', 'Desk.app.tar.gz.sig'), 'SIG-MAC\n');
      return 0;
    }
    if (command.startsWith('xcrun altool')) return failing.has('altool') ? 1 : 0;
    const out = o.env.NEONCORE_OUT!;
    if (command === 'make android') { if (failing.has('android')) return 1; if (!failing.has('no-apk')) fs.writeFileSync(path.join(out, 'app-release.apk'), 'APK'); return 0; }
    if (command === 'make ipa') { fs.writeFileSync(path.join(out, 'Desk.ipa'), 'IPA'); return 0; }
    if (command === 'make sim') { fs.mkdirSync(path.join(out, 'Build', 'Desk.app'), { recursive: true }); fs.writeFileSync(path.join(out, 'Build', 'Desk.app', 'Info.plist'), 'x'); return 0; }
    return 127;
  } finally { running--; }
});

let server: Server; let base = '';
before(async () => {
  execFileSync('git', ['init', '--bare', '-q', '-b', 'main', ORIGIN]);
  fs.mkdirSync(path.dirname(LAPTOP_REPO), { recursive: true });
  execFileSync('git', ['clone', '-q', ORIGIN, LAPTOP_REPO], { stdio: 'ignore' });
  for (const [k, v] of [['user.email', 't@t'], ['user.name', 't']]) git(LAPTOP_REPO, 'config', k, v);
  fs.writeFileSync(path.join(LAPTOP_REPO, 'README.md'), 'app\n');
  git(LAPTOP_REPO, 'add', '.'); git(LAPTOP_REPO, 'commit', '-q', '-m', 'init'); git(LAPTOP_REPO, 'push', '-q', 'origin', 'main');
  fs.mkdirSync(path.dirname(HUB_REPO), { recursive: true });
  execFileSync('git', ['clone', '-q', ORIGIN, HUB_REPO], { stdio: 'ignore' });
  // The feature: a Tauri app in apps/desk, pushed from the laptop — the hub's clone has never seen it.
  git(LAPTOP_REPO, 'checkout', '-q', '-b', 'feature/export');
  fs.mkdirSync(path.join(LAPTOP_REPO, 'apps', 'desk', 'src-tauri'), { recursive: true });
  fs.writeFileSync(path.join(LAPTOP_REPO, 'apps', 'desk', 'src-tauri', 'tauri.conf.json'), '{"productName":"Desk"}');
  fs.writeFileSync(path.join(LAPTOP_REPO, 'apps', 'desk', 'package.json'), '{}');
  fs.writeFileSync(path.join(LAPTOP_REPO, 'apps', 'desk', 'package-lock.json'), '{}');
  git(LAPTOP_REPO, 'add', '.'); git(LAPTOP_REPO, 'commit', '-q', '-m', 'export'); git(LAPTOP_REPO, 'push', '-q', 'origin', 'feature/export');

  for (const [id, repo] of [[HUB, HUB_REPO], [LAPTOP, LAPTOP_REPO], [WEB, HUB_REPO]]) {
    db.prepare(`INSERT INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, 'Desk', ?, ?, ?)`).run(id, repo, now(), now());
  }
  db.prepare(`INSERT INTO goals (id, name, project_id, status, created_at, updated_at) VALUES ('g-export', 'Export to PDF', ?, 'achieved', ?, ?)`).run(HUB, now(), now());
  const app = express();
  app.use(express.json());
  app.use(fleetAuth());
  app.use('/api/t', testerPublicRouter);
  app.use('/api/tester', testerRouter);
  base = await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`)); });
  process.env.NEONCORE_URL = base;
});
after(() => { server?.close(); setBuildShellForTests(null); });

const owner = (p: string, init: RequestInit = {}) => fetch(`${base}/api/tester${p}`, { ...init, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.NEONCORE_FLEET_TOKEN ?? 'dev-token'}`, ...(init.headers ?? {}) } });
const ALL_ON = {
  baseVersion: '1.4.0',
  desktop: { enabled: true, appDir: 'apps/desk', mac: 'universal', signingKeyPath: KEY_FILE, updaterPubkey: 'dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk=', appleIdentity: 'Developer ID Application: Ann (TEAM123)' },
  android: { enabled: true, command: 'make android', dir: 'apps/desk' },
  ios: { enabled: true, command: 'make ipa', apiKeyId: '2X9R4HXF34', apiIssuer: '69a6de70-03db-47e3-e053-5b8c7c11a4d1', testflightLink: 'https://testflight.apple.com/join/AbCd1234' },
  sims: { ios: true, iosCommand: 'make sim', android: true, androidAvd: 'Pixel_9' },
};

test('1 · versions: prerelease numbers compare as numbers; a release is newer than its tester builds', () => {
  const sorted = ['1.4.0', '1.4.0-tester.10', '0.9.9', '1.4.0-tester.2', '1.4.1-tester.1', 'junk', '1.4.0-tester.1'].sort(compareVersions);
  assert.deepEqual(sorted, ['junk', '0.9.9', '1.4.0-tester.1', '1.4.0-tester.2', '1.4.0-tester.10', '1.4.0', '1.4.1-tester.1']);
});

test('2 · settings: every field is checked; unknown ones refused; PR #14 settings carried over', () => {
  enableTesting(HUB, []);
  const bad: [unknown, RegExp][] = [
    [{ baseVersion: '1.4' }, /MAJOR\.MINOR\.PATCH/],
    [{ desktop: { appDir: '../x' } }, /inside the repo/],
    [{ desktop: { mac: 'intel' } }, /apple-silicon/],
    [{ desktop: { signingKeyPath: 'keys/k' } }, /full path/],
    [{ desktop: { updaterPubkey: '-----BEGIN PRIVATE KEY-----' } }, /PRIVATE key/],
    [{ android: { packageId: 'nope' } }, /com\.acme\.app/],
    [{ ios: { apiKeyId: 'x' } }, /10 letters/],
    [{ ios: { testflightLink: 'https://evil.example/join/x' } }, /testflight\.apple\.com/],
    [{ sims: { androidAvd: 'a b' } }, /AVD name/],
    [{ desktop: { signingKey: 'x' } }, /unknown desktop setting: signingKey/],
    [{ github: true }, /unknown build setting: github/],
  ];
  for (const [patch, re] of bad) assert.throws(() => updateTesterProject(HUB, { builds: patch }), re, JSON.stringify(patch));
  assert.deepEqual(targetsOf(getTesterProject(HUB)!.builds), [], 'everything off until turned on');
  updateTesterProject(HUB, { builds: ALL_ON });
  const b = getTesterProject(HUB)!.builds;
  assert.deepEqual(targetsOf(b), ['mac', 'android', 'ios', 'ios-sim']);
  assert.equal(b.sims.maxSessions, 2);
  // A project set up with PR #14's desktop columns keeps its settings.
  const legacy = readBuildSettings('', { kind: 'tauri', baseVersion: '2.0.0', appDir: 'desk' });
  assert.deepEqual([legacy.baseVersion, legacy.desktop.enabled, legacy.desktop.appDir], ['2.0.0', true, 'desk']);
});

let first = '';
test('3 · delivery on the hub: one release, every platform, from the pushed branch — signing stays on the hub', async () => {
  const out = await deliverPreview({ projectId: HUB, goalId: 'g-export', featureName: 'Export to PDF', changes: 'Adds File → Export.', repos: [{ repoPath: HUB_REPO, branch: 'feature/export' }] });
  assert.deepEqual(out, [{ where: 'here' }], 'no "no preview command" error for an app that only builds');
  const [rel] = listReleases(HUB);
  first = rel.id;
  assert.deepEqual([rel.version, rel.featureGoalId, rel.targets.map((t) => t.target)], ['1.4.0-tester.1', 'g-export', ['mac', 'android', 'ios', 'ios-sim']]);
  await buildSettled(rel.id);
  const r = getRelease(rel.id)!;
  assert.equal(r.status, 'ready', r.error);
  assert.equal(r.error, '');
  assert.deepEqual(r.targets.map((t) => t.status), ['done', 'done', 'done', 'done']);
  assert.match(r.commitSha, /^[0-9a-f]{40}$/);

  const tauri = ran.find((x) => x.command.includes('npx tauri build'))!;
  assert.ok(tauri.command.startsWith('npm ci && npx tauri build --ci --target universal-apple-darwin --config '), tauri.command);
  assert.ok(tauri.command.endsWith('--bundles app,dmg'));
  assert.ok(tauri.cwd.endsWith(path.join('apps', 'desk')) && fs.existsSync(tauri.cwd) === false, 'built in the worktree, which is gone now');
  assert.equal(tauri.env.TAURI_SIGNING_PRIVATE_KEY, 'SECRET-TAURI-KEY', 'read from the key file on the hub');
  assert.equal(tauri.env.APPLE_SIGNING_IDENTITY, 'Developer ID Application: Ann (TEAM123)');
  assert.ok(tauri.env.CARGO_TARGET_DIR!.startsWith(path.join(releasesRoot(), 'cache')), 'a cargo cache kept between builds');
  assert.equal(Object.keys(tauri.env).filter((k) => k.startsWith('NEONCORE_')).length, 0, 'no NeonCore tokens in a build');
  const cfg = JSON.parse(fs.readFileSync(/--config '([^']+)'/.exec(tauri.command)![1], 'utf8'));
  assert.equal(cfg.version, '1.4.0-tester.1');
  assert.equal(cfg.bundle.createUpdaterArtifacts, true);
  assert.deepEqual(cfg.plugins.updater.endpoints, [`${base}/api/t/${getTesterProject(HUB)!.key}/updates/{{target}}/{{arch}}/{{current_version}}`]);

  const android = ran.find((x) => x.command === 'make android')!;
  assert.deepEqual([android.env.NEONCORE_VERSION, android.env.NEONCORE_BASE_VERSION, android.env.NEONCORE_BUILD_NUMBER], ['1.4.0-tester.1', '1.4.0', '1']);
  const altool = ran.find((x) => x.command.startsWith('xcrun altool'))!;
  assert.match(altool.command, /--upload-app -f '.*Desk\.ipa' -t ios --apiKey '2X9R4HXF34' --apiIssuer '69a6de70-03db-47e3-e053-5b8c7c11a4d1'/);

  assert.deepEqual(r.files.map((f) => [f.platform, f.role, f.name]), [
    ['darwin-universal', 'installer', 'darwin-universal-Desk_1.4.0_universal.dmg'],
    ['darwin-universal', 'update', 'darwin-universal-Desk.app.tar.gz'],
    ['android', 'installer', 'android-app-release.apk'],
    ['ios', 'testflight', 'Desk.ipa'],
    ['ios-sim', 'simulator', 'ios-sim-Desk.app'],
  ]);
  assert.equal(r.files[1].signature, 'SIG-MAC');
  assert.ok(fs.statSync(path.join(releasesRoot(), r.id, 'ios-sim-Desk.app')).isDirectory(), 'the simulator .app is kept whole');
  assert.equal(fs.existsSync(path.join(releasesRoot(), 'work', r.id)), false, 'the worktree is removed');
  assert.equal(fs.existsSync(path.join(releasesRoot(), 'out', r.id)), false, 'scratch output is removed');
  assert.equal(git(HUB_REPO, 'worktree', 'list').split('\n').length, 1, 'git forgets the worktree too');
});

test('3b · builds never overlap, and the version counts up', async () => {
  ran.length = 0; overlapped = false;
  const a = await deliverPreview({ projectId: HUB, goalId: 'g-export', featureName: 'A', changes: '', repos: [{ repoPath: HUB_REPO, branch: 'feature/export' }] });
  const b = await deliverPreview({ projectId: HUB, goalId: 'g-export', featureName: 'B', changes: '', repos: [{ repoPath: HUB_REPO, branch: 'feature/export' }] });
  assert.deepEqual([a, b], [[{ where: 'here' }], [{ where: 'here' }]]);
  const [rb, ra] = listReleases(HUB);
  assert.deepEqual([ra.version, rb.version], ['1.4.0-tester.2', '1.4.0-tester.3']);
  await buildSettled(ra.id); await buildSettled(rb.id);
  assert.equal(overlapped, false, 'one build at a time');
  assert.deepEqual([getRelease(ra.id)!.status, getRelease(rb.id)!.status], ['ready', 'ready']);
});

test('4 · failures: one platform failing keeps the others; each failure says what to do', async () => {
  failing.add('android');
  try {
    const [rel] = [await owner(`/projects/${HUB}/releases`, { method: 'POST', body: JSON.stringify({ branch: 'feature/export' }) }).then((r) => r.json() as Promise<{ id: string }>)];
    await buildSettled(rel.id);
    const r = getRelease(rel.id)!;
    assert.equal(r.status, 'ready', 'the Mac, iOS and simulator builds still count');
    assert.match(r.error, /^android: the Android build failed \(exit 1\) — see its log$/);
    assert.equal(r.targets.find((t) => t.target === 'android')!.status, 'failed');
    assert.match(r.targets.find((t) => t.target === 'android')!.log, /building in .*apps\/desk/);
  } finally { failing.delete('android'); }

  failing.add('no-apk');
  try {
    const rel = (await (await owner(`/projects/${HUB}/releases`, { method: 'POST', body: JSON.stringify({ branch: 'feature/export' }) })).json()) as { id: string };
    await buildSettled(rel.id);
    assert.match(getRelease(rel.id)!.error, /put no \.apk in \$NEONCORE_OUT/);
  } finally { failing.delete('no-apk'); }

  const missing = (await (await owner(`/projects/${HUB}/releases`, { method: 'POST', body: JSON.stringify({ branch: 'feature/never-pushed' }) })).json()) as { id: string };
  await buildSettled(missing.id);
  assert.deepEqual([getRelease(missing.id)!.status, getRelease(missing.id)!.error], ['failed', 'feature/never-pushed is not on this Mac — was it pushed? (git push -u origin feature/never-pushed)']);

  updateTesterProject(HUB, { builds: { desktop: { appDir: 'apps/other' }, android: { enabled: false }, ios: { enabled: false }, sims: { ios: false } } });
  const noTauri = (await (await owner(`/projects/${HUB}/releases`, { method: 'POST', body: JSON.stringify({ branch: 'feature/export' }) })).json()) as { id: string };
  await buildSettled(noTauri.id);
  assert.match(getRelease(noTauri.id)!.error, /no src-tauri\/tauri\.conf\.json in apps\/other — set the app folder/);
  assert.equal(getRelease(noTauri.id)!.status, 'failed');

  updateTesterProject(HUB, { builds: { desktop: { appDir: 'apps/desk', signingKeyPath: '~/no/such.key' } } });
  const noKey = (await (await owner(`/projects/${HUB}/releases`, { method: 'POST', body: JSON.stringify({ branch: 'feature/export' }) })).json()) as { id: string };
  await buildSettled(noKey.id);
  assert.match(getRelease(noKey.id)!.error, /the signing key is not at ~\/no\/such\.key on this Mac/);
  updateTesterProject(HUB, { builds: ALL_ON });
});

test('5 · a feature delivered on another Mac is built on the hub', async () => {
  const hub = getTesterProject(HUB)!;
  linkHub(LAPTOP, hubCode(base, hub.key, publishKeyOf(HUB)));
  resetRateLimits();
  const before = listReleases(HUB).length;
  const out = await deliverPreview({ projectId: LAPTOP, goalId: 'g-laptop', featureName: 'Shortcuts', changes: 'Cmd+K.', repos: [{ repoPath: LAPTOP_REPO, branch: 'feature/export' }] });
  assert.deepEqual(out, [{ where: 'hub' }]);
  const [rel] = listReleases(HUB);
  assert.equal(listReleases(HUB).length, before + 1);
  assert.deepEqual([rel.featureName, rel.repoPath], ['Shortcuts', HUB_REPO], 'the hub\'s own clone, found by remote');
  await buildSettled(rel.id);
  assert.equal(getRelease(rel.id)!.status, 'ready');
});

test('6 · the updater: a universal build serves both Mac chips; same or newer → 204', async () => {
  const hub = getTesterProject(HUB)!;
  const ask = (t: string, a: string, v: string) => fetch(`${base}/api/t/${hub.key}/updates/${t}/${a}/${v}`);
  for (const arch of ['aarch64', 'x86_64']) {
    const res = await ask('darwin', arch, '1.3.0');
    assert.equal(res.status, 200, arch);
    const u = await res.json() as Record<string, string>;
    assert.equal(u.signature, 'SIG-MAC');
    assert.equal(await (await fetch(u.url)).text(), 'MACUPDATE', 'the URL it gives works');
  }
  const newest = (await (await ask('darwin', 'aarch64', '1.3.0')).json() as { version: string }).version;
  assert.equal((await ask('darwin', 'aarch64', newest)).status, 204, 'already on it');
  assert.equal((await ask('darwin', 'aarch64', '1.4.0')).status, 204, 'a full release is newer than any tester build');
  assert.equal((await ask('windows', 'x86_64', '0.0.1')).status, 204, 'no Windows build');
});

test('7 · downloads: only installers and updates — never the simulator build, the .ipa, or a made-up path', async () => {
  const hub = getTesterProject(HUB)!;
  const dl = (name: string) => fetch(`${base}/api/t/${hub.key}/downloads/${first}/${encodeURIComponent(name)}`);
  assert.equal(await (await dl('android-app-release.apk')).text(), 'APK');
  for (const n of ['ios-sim-Desk.app', 'Desk.ipa', '../../neoncore.db', 'tauri.mac.json']) assert.equal((await dl(n)).status, 404, n);
});

test('8 · the tester page: what to install per platform, the TestFlight link, recent builds to name in feedback', async () => {
  const hub = getTesterProject(HUB)!;
  addTester(HUB, 'Dana');
  const token = (db.prepare('SELECT token FROM testers WHERE project_id = ?').get(HUB) as { token: string }).token;
  const j = await (await fetch(`${base}/api/t/${hub.key}/p/${token}/installs`)).json() as { installs: { platform: string; label: string; url: string; how: string }[]; phones: { platform: string }[]; builds: { version: string; feature: string; featureId: string }[] };
  assert.deepEqual(j.installs.map((i) => [i.platform, i.label]), [['darwin-universal', 'Mac'], ['android', 'Android'], ['ios', 'iPhone (TestFlight)']]);
  assert.equal(j.installs[2].url, 'https://testflight.apple.com/join/AbCd1234');
  assert.ok(j.installs.every((i) => i.how.length > 20), 'each says how to install it');
  assert.deepEqual(j.phones.map((p) => p.platform), ['ios', 'android']);
  assert.ok(j.builds.length >= 3);
  assert.ok(j.builds.some((b) => b.featureId === 'g-export'));
  const page = await (await fetch(`${base}/api/t/${hub.key}/p/${token}`, { headers: { Accept: 'text/html' } })).text();
  for (const s of ['Try it on a phone', 'Install the app', "post('/phones'"]) assert.ok(page.includes(s), s);
  // A tester is never asked which build they are on — the server works it out (test/tester-feed.test.ts F3).
  assert.ok(!page.includes('Which build?'));
});

test('9 · nothing turned on → nothing built; web previews unchanged; revoked → no updates', async () => {
  enableTesting(WEB, []);
  updateTesterProject(WEB, { recipe: { command: '' } });
  const before = ran.length;
  assert.deepEqual(await deliverPreview({ projectId: WEB, goalId: 'g', featureName: 'Y', changes: '', repos: [{ repoPath: HUB_REPO, branch: 'feature/export' }] }), [{ where: 'none', error: 'no preview command set' }]);
  assert.equal(ran.length, before);
  assert.equal((await owner(`/projects/${WEB}/releases`, { method: 'POST', body: JSON.stringify({ branch: 'feature/export' }) })).status, 409);
  const hub = getTesterProject(HUB)!;
  revokeProjectKey(HUB);
  assert.equal((await fetch(`${base}/api/t/${hub.key}/updates/darwin/aarch64/0.0.1`)).status, 204);
  assert.equal((await fetch(`${base}/api/t/${hub.key}/downloads/${first}/android-app-release.apk`)).status, 410);
});
