/**
 * THE TESTER LOOP, STAGE 3 — the desktop install channel.
 *
 * SCOPE — every step from "feature delivered" to "the tester's app updates itself":
 *   1. versions: <base>-tester.<n> counts up per project, and SemVer order puts each after the last;
 *   2. settings: desktop kind / base version / app folder are validated;
 *   3. delivery on the hub → GitHub Actions is asked for a build of the branch (even with no web preview);
 *      a non-GitHub repo or a missing workflow is recorded on the release with what to do;
 *   4. delivery from another Mac → the hub asks for the build;
 *   5. CI reports back: a wrong publish key is refused; the hub downloads the artifacts and sorts each
 *      platform's signed update and installer; a failed build is recorded with the Actions link;
 *   6. the Tauri updater: newer → JSON (version, url, signature, notes); same/newer/unknown/revoked → 204;
 *   7. downloads: only files the release lists, never a made-up path;
 *   8. the tester page: the newest installer per platform;
 *   9. the workflow NeonCore adds: valid YAML, the right secrets, never overwrites by accident;
 *  10. desktop installs off → nothing is built.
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
import YAML from 'yaml';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-releases-'));
process.env.NEONCORE_TESTER_DIR = path.join(TMP, 'shots');
process.env.NEONCORE_RELEASES_DIR = path.join(TMP, 'releases');

import db from '../src/db.ts';
import { fleetAuth } from '../src/lib/auth.ts';
import testerRouter, { testerPublicRouter, resetRateLimits } from '../src/routes/tester.ts';
import { enableTesting, updateTesterProject, addTester, getTesterProject, revokeProjectKey } from '../src/lib/tester/store.ts';
import { publishKeyOf } from '../src/lib/tester/previews.ts';
import { linkHub, deliverPreview, hubCode } from '../src/lib/tester/hub.ts';
import {
  compareVersions, setReleaseGitHubForTests, listReleases, getRelease, releaseSettled, workflowYaml, WORKFLOW_PATH, githubSlug,
} from '../src/lib/tester/releases.ts';

const now = () => new Date().toISOString();
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const HUB = 'rel-hub';
const LAPTOP = 'rel-laptop';
const OFF = 'rel-off';
const HUB_REPO = path.join(TMP, 'hub', 'app');
const LAPTOP_REPO = path.join(TMP, 'laptop', 'app');
const REMOTE = 'git@github.com:acme/desk-app.git';

/** GitHub, faked: what was triggered, and what a run's artifacts contain. */
const triggered: { repo: string; branch: string; inputs: Record<string, string> }[] = [];
let triggerError: (Error & { stderr?: string }) | null = null;
const runs = new Map<string, Record<string, Record<string, string>>>();   // runId → artifact → file → contents
setReleaseGitHubForTests({
  trigger(repo, branch, inputs) { if (triggerError) throw triggerError; triggered.push({ repo, branch, inputs }); },
  async download(_repo, runId, dir) {
    const arts = runs.get(runId);
    if (!arts) throw Object.assign(new Error('no run'), { stderr: `run ${runId} not found` });
    for (const [art, files] of Object.entries(arts)) for (const [rel, body] of Object.entries(files)) {
      const f = path.join(dir, art, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body);
    }
  },
});

let server: Server; let base = '';
before(async () => {
  for (const r of [HUB_REPO, LAPTOP_REPO]) {
    fs.mkdirSync(r, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', r]);
    git(r, 'remote', 'add', 'origin', REMOTE);
  }
  for (const [id, repo] of [[HUB, HUB_REPO], [LAPTOP, LAPTOP_REPO], [OFF, HUB_REPO]]) {
    db.prepare(`INSERT INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, 'Desk', ?, ?, ?)`).run(id, repo, now(), now());
  }
  const app = express();
  app.use(express.json());
  app.use(fleetAuth());
  app.use('/api/t', testerPublicRouter);
  app.use('/api/tester', testerRouter);
  base = await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`)); });
  process.env.NEONCORE_URL = base;
});
after(() => { server?.close(); setReleaseGitHubForTests(null); });

const owner = (p: string, init: RequestInit = {}) => fetch(`${base}/api/tester${p}`, { ...init, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.NEONCORE_FLEET_TOKEN ?? 'dev-token'}`, ...(init.headers ?? {}) } });

test('1 · versions: prerelease numbers compare as numbers; a release is newer than its testers', () => {
  const sorted = ['1.4.0', '1.4.0-tester.10', '0.9.9', '1.4.0-tester.2', '1.4.1-tester.1', 'junk', '1.4.0-tester.1'].sort(compareVersions);
  assert.deepEqual(sorted, ['junk', '0.9.9', '1.4.0-tester.1', '1.4.0-tester.2', '1.4.0-tester.10', '1.4.0', '1.4.1-tester.1']);
  assert.equal(compareVersions('v1.2.3', '1.2.3'), 0);
  assert.equal(githubSlug('git@github.com:acme/desk-app.git'), 'acme/desk-app');
  assert.equal(githubSlug('https://github.com/acme/desk-app'), 'acme/desk-app');
  assert.equal(githubSlug('https://gitlab.com/acme/desk-app.git'), '');
});

test('2 · settings: kind, base version and app folder are checked', () => {
  enableTesting(HUB, []);
  assert.throws(() => updateTesterProject(HUB, { desktop: { kind: 'electron' } }), /must be "tauri"/);
  assert.throws(() => updateTesterProject(HUB, { desktop: { baseVersion: '1.4' } }), /MAJOR\.MINOR\.PATCH/);
  assert.throws(() => updateTesterProject(HUB, { desktop: { appDir: '../elsewhere' } }), /inside the repo/);
  assert.equal(getTesterProject(HUB)!.desktop.kind, '', 'off until turned on');
  updateTesterProject(HUB, { desktop: { kind: 'tauri', baseVersion: '1.4.0', appDir: '/apps/desktop/' } });
  assert.deepEqual(getTesterProject(HUB)!.desktop, { kind: 'tauri', baseVersion: '1.4.0', appDir: 'apps/desktop' });
});

let firstRelease = '';
test('3 · a feature delivered on the hub asks GitHub Actions for a build — no web preview needed — and versions count up', async () => {
  const out = await deliverPreview({ projectId: HUB, goalId: 'g1', featureName: 'Export to PDF', changes: 'Adds File → Export.', repos: [{ repoPath: HUB_REPO, branch: 'feature/export' }] });
  assert.deepEqual(out, [{ where: 'here' }], 'built; no "no preview command" error for a desktop app');
  assert.equal(triggered.length, 1);
  const [t] = triggered;
  assert.deepEqual([t.repo, t.branch, t.inputs.version, t.inputs.feature], ['acme/desk-app', 'feature/export', '1.4.0-tester.1', 'Export to PDF']);
  const rel = getRelease(t.inputs.release_id)!;
  assert.deepEqual([rel.status, rel.version, rel.repo, rel.notes], ['building', '1.4.0-tester.1', 'acme/desk-app', 'Adds File → Export.']);
  firstRelease = rel.id;

  await deliverPreview({ projectId: HUB, goalId: 'g2', featureName: 'Dark mode', changes: '', repos: [{ repoPath: HUB_REPO, branch: 'feature/dark' }] });
  assert.equal(triggered[1].inputs.version, '1.4.0-tester.2');
});

test('3b · a missing workflow or a repo that is not on GitHub is recorded with what to do', async () => {
  triggerError = Object.assign(new Error('gh failed'), { stderr: 'could not find any workflows named neoncore-tester-build.yml' });
  try {
    const out = await deliverPreview({ projectId: HUB, goalId: 'g3', featureName: 'X', changes: '', repos: [{ repoPath: HUB_REPO, branch: 'feature/x' }] });
    assert.match(out[0].error ?? '', /neoncore-tester-build\.yml is not on feature\/x — add it/);
    assert.equal(listReleases(HUB)[0].status, 'failed');
  } finally { triggerError = null; }
  const res = await owner(`/projects/${HUB}/releases`, { method: 'POST', body: JSON.stringify({ remote: 'https://gitlab.com/acme/desk.git', branch: 'main' }) });
  const rel = await res.json() as { status: string; error: string };
  assert.deepEqual([res.status, rel.status], [200, 'failed']);
  assert.match(rel.error, /not on GitHub/);
});

test('4 · a feature delivered on another Mac: the hub asks for the build', async () => {
  const hub = getTesterProject(HUB)!;
  linkHub(LAPTOP, hubCode(base, hub.key, publishKeyOf(HUB)));
  const before = triggered.length;
  const out = await deliverPreview({ projectId: LAPTOP, goalId: 'g9', featureName: 'Shortcuts', changes: 'Cmd+K.', repos: [{ repoPath: LAPTOP_REPO, branch: 'feature/shortcuts' }] });
  assert.deepEqual(out, [{ where: 'hub' }]);
  assert.equal(triggered.length, before + 1);
  assert.deepEqual([triggered.at(-1)!.repo, triggered.at(-1)!.branch], ['acme/desk-app', 'feature/shortcuts'], 'by the remote, not the laptop path');
});

const MAC = { 'bundle/macos/Desk.app.tar.gz': 'MACUPDATE', 'bundle/macos/Desk.app.tar.gz.sig': 'SIG-MAC\n', 'bundle/dmg/Desk_1.4.0_aarch64.dmg': 'DMG' };
const WIN = { 'nsis/Desk_1.4.0_x64-setup.exe': 'EXE', 'nsis/Desk_1.4.0_x64-setup.exe.sig': 'SIG-WIN' };

test('5 · CI reports back: wrong key refused; the hub downloads and sorts each platform\'s update and installer', async () => {
  resetRateLimits();
  const hub = getTesterProject(HUB)!;
  const post = (body: unknown, key = publishKeyOf(HUB)) => fetch(`${base}/api/t/${hub.key}/releases`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-NeonCore-Publish': key }, body: JSON.stringify(body) });
  assert.equal((await post({ releaseId: firstRelease, runId: '1', repo: 'acme/desk-app' }, 'wrong')).status, 403);
  runs.set('777', { 'tester-darwin-aarch64': MAC, 'tester-windows-x86_64': WIN, 'not-ours': { 'x.dmg': 'no' } });
  const res = await post({ releaseId: firstRelease, runId: '777', repo: 'acme/desk-app', branch: 'feature/export', failed: false });
  assert.equal(res.status, 202);
  await releaseSettled(firstRelease);
  const rel = getRelease(firstRelease)!;
  assert.equal(rel.status, 'ready', rel.error);
  assert.deepEqual(rel.files.map((f) => [f.platform, f.role, f.name, f.signature]).sort(), [
    ['darwin-aarch64', 'installer', 'darwin-aarch64-Desk_1.4.0_aarch64.dmg', ''],
    ['darwin-aarch64', 'update', 'darwin-aarch64-Desk.app.tar.gz', 'SIG-MAC'],
    ['windows-x86_64', 'installer', 'windows-x86_64-Desk_1.4.0_x64-setup.exe', ''],
    ['windows-x86_64', 'update', 'windows-x86_64-Desk_1.4.0_x64-setup.exe', 'SIG-WIN'],
  ]);

  // A failed CI build is recorded with where to look.
  const second = listReleases(HUB).find((r) => r.version === '1.4.0-tester.2')!;
  await post({ releaseId: second.id, runId: '778', repo: 'acme/desk-app', failed: true });
  assert.equal(getRelease(second.id)!.status, 'failed');
  assert.match(getRelease(second.id)!.error, /github\.com\/acme\/desk-app\/actions\/runs\/778/);
  // A run with nothing usable in it.
  const third = listReleases(HUB).find((r) => r.featureName === 'Shortcuts')!;
  runs.set('779', { 'tester-darwin-aarch64': { 'README.txt': 'hi' } });
  await post({ releaseId: third.id, runId: '779', repo: 'acme/desk-app' });
  await releaseSettled(third.id);
  assert.match(getRelease(third.id)!.error, /no tester-<platform> artifacts/);
});

test('6 · the Tauri updater: newer → JSON; same, newer or unknown platform → 204', async () => {
  const hub = getTesterProject(HUB)!;
  const ask = (t: string, a: string, v: string) => fetch(`${base}/api/t/${hub.key}/updates/${t}/${a}/${v}`);
  const res = await ask('darwin', 'aarch64', '1.3.0');
  assert.equal(res.status, 200);
  const u = await res.json() as Record<string, string>;
  assert.equal(u.version, '1.4.0-tester.1');
  assert.equal(u.signature, 'SIG-MAC');
  assert.match(u.notes, /Export to PDF — Adds File → Export\./);
  assert.ok(u.url.endsWith(`/api/t/${hub.key}/downloads/${firstRelease}/darwin-aarch64-Desk.app.tar.gz`));
  assert.equal((await fetch(u.url)).status, 200);
  assert.equal(await (await fetch(u.url)).text(), 'MACUPDATE', 'the URL it gives works');
  assert.equal((await ask('darwin', 'aarch64', '1.4.0-tester.1')).status, 204, 'already on it');
  assert.equal((await ask('darwin', 'aarch64', '1.4.0')).status, 204, 'a full release is newer than any tester build');
  assert.equal((await ask('linux', 'x86_64', '0.0.1')).status, 204, 'nothing built for it');
  assert.equal((await ask('windows', 'x86_64', '1.4.0-tester.0')).status, 200);
});

test('7 · downloads: only a file the release lists', async () => {
  const hub = getTesterProject(HUB)!;
  const dl = (rel: string, name: string) => fetch(`${base}/api/t/${hub.key}/downloads/${rel}/${encodeURIComponent(name)}`);
  assert.equal(await (await dl(firstRelease, 'windows-x86_64-Desk_1.4.0_x64-setup.exe')).text(), 'EXE');
  assert.equal((await dl(firstRelease, '../../neoncore.db')).status, 404);
  assert.equal((await dl(firstRelease, 'other.dmg')).status, 404);
  assert.equal((await dl('nope', 'windows-x86_64-Desk_1.4.0_x64-setup.exe')).status, 404);
});

test('8 · a tester\'s page lists the newest installer per platform', async () => {
  const hub = getTesterProject(HUB)!;
  addTester(HUB, 'Dana');
  const token = (db.prepare('SELECT token FROM testers WHERE project_id = ?').get(HUB) as { token: string }).token;
  const r = await (await fetch(`${base}/api/t/${hub.key}/p/${token}/installs`)).json() as { installs: { platform: string; label: string; version: string; url: string }[] };
  assert.deepEqual(r.installs.map((i) => [i.platform, i.label, i.version]), [
    ['darwin-aarch64', 'Mac (Apple silicon)', '1.4.0-tester.1'], ['windows-x86_64', 'Windows (x86_64)', '1.4.0-tester.1'],
  ]);
  assert.ok(r.installs[0].url.endsWith('.dmg'));
  assert.equal((await fetch(`${base}/api/t/${hub.key}/p/not-a-token/installs`)).status, 404);
  const page = await (await fetch(`${base}/api/t/${hub.key}/p/${token}`, { headers: { Accept: 'text/html' } })).text();
  assert.match(page, /Install the app/);
  assert.match(page, /BASE \+ '\/installs'/, 'the page loads them');
});

test('9 · the workflow: valid YAML with the right secrets; added to the repo once; owner gets the two NeonCore secrets', async () => {
  const doc = YAML.parse(workflowYaml('apps/desktop')) as Record<string, any>;
  assert.deepEqual(Object.keys(doc.on.workflow_dispatch.inputs), ['release_id', 'version', 'feature']);
  assert.equal(doc.jobs.build.defaults.run['working-directory'], 'apps/desktop');
  assert.deepEqual(doc.jobs.build.strategy.matrix.include.map((m: { platform: string }) => m.platform), ['darwin-aarch64', 'darwin-x86_64', 'windows-x86_64']);
  const text = workflowYaml('apps/desktop');
  for (const s of ['NEONCORE_HUB_URL', 'NEONCORE_PUBLISH_KEY', 'TAURI_SIGNING_PRIVATE_KEY', 'TAURI_UPDATER_PUBKEY', 'APPLE_CERTIFICATE', 'APPLE_ID', 'APPLE_TEAM_ID']) assert.ok(text.includes(`secrets.${s}`), s);
  assert.ok(text.includes('/updates/{{target}}/{{arch}}/{{current_version}}'), 'the updater endpoint in Tauri\'s own template');
  assert.ok(text.includes('name: tester-${{ matrix.platform }}'), 'artifact names the hub sorts by');
  assert.equal(YAML.parse(workflowYaml('')).jobs.build.defaults.run['working-directory'], '.');

  const w = await (await owner(`/projects/${HUB}/desktop-workflow`)).json() as { path: string; secrets: Record<string, string> };
  assert.equal(w.path, WORKFLOW_PATH);
  assert.equal(w.secrets.NEONCORE_HUB_URL, `${base}/api/t/${getTesterProject(HUB)!.key}`);
  assert.equal(w.secrets.NEONCORE_PUBLISH_KEY, publishKeyOf(HUB));
  const add = await owner(`/projects/${HUB}/desktop-workflow`, { method: 'POST', body: '{}' });
  assert.equal(add.status, 200);
  assert.ok(fs.readFileSync(path.join(HUB_REPO, WORKFLOW_PATH), 'utf8').includes('NeonCore tester build'));
  fs.appendFileSync(path.join(HUB_REPO, WORKFLOW_PATH), '# my edit\n');
  const again = await owner(`/projects/${HUB}/desktop-workflow`, { method: 'POST', body: '{}' });
  assert.equal(again.status, 409, 'never overwrites by accident');
  assert.ok(fs.readFileSync(path.join(HUB_REPO, WORKFLOW_PATH), 'utf8').endsWith('# my edit\n'));
  assert.equal((await owner(`/projects/${HUB}/desktop-workflow`, { method: 'POST', body: '{"overwrite":true}' })).status, 200);
});

test('10 · desktop installs off → nothing is built; revoked → the updater offers nothing', async () => {
  enableTesting(OFF, []);
  updateTesterProject(OFF, { recipe: { command: '' } });
  const before = triggered.length;
  const out = await deliverPreview({ projectId: OFF, goalId: 'g', featureName: 'Y', changes: '', repos: [{ repoPath: HUB_REPO, branch: 'feature/y' }] });
  assert.deepEqual(out, [{ where: 'none', error: 'no preview command set' }], 'unchanged for a web project');
  assert.equal(triggered.length, before);

  const hub = getTesterProject(HUB)!;
  revokeProjectKey(HUB);
  assert.equal((await fetch(`${base}/api/t/${hub.key}/updates/darwin/aarch64/0.0.1`)).status, 204);
  assert.equal((await fetch(`${base}/api/t/${hub.key}/downloads/${firstRelease}/darwin-aarch64-Desk.app.tar.gz`)).status, 410);
});
