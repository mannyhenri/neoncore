/**
 * A PREVIEW TESTERS ARE USING IS NOT TAKEN AWAY.
 *
 * 2026-12-17: a new build of a feature stopped the old preview first, so testers had nothing while it
 * built — and nothing at all when it failed ("the app exited (code 1) … EADDRINUSE … port 4100").
 * Every NeonCore restart killed every preview's app and built it again, on a new address.
 *
 * SCOPE — what took a serving preview away (9), each kept serving here:
 *   a new build of the same feature   × 6 ways it can go: fails at the code · the install · the seed ·
 *                                       the start (the app exits) · the start (it never answers) · it succeeds
 *   "Restart with fresh data"         × 2: the new one fails · it succeeds
 *   a NeonCore restart                × 1: the app is still running → kept, same process, same address
 *     (and the 3 shapes that cannot be kept are built again, data kept: the app died · the build was
 *      cut off half-way · its pid now belongs to another program, which is left alone)
 * and the cause of the EADDRINUSE (2): builds that start together each get their own port · a port
 * taken by another program between the pick and the app's start is tried again on another.
 * TEST — in each: the old preview's gate answers with the old build on every request made while the
 * new one builds; after a failure it is still the live one; after a success the new one is, and only
 * then is the old one stopped.
 */
import './helpers/isolated-db.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-keeps-'));
process.env.NEONCORE_TESTER_DIR = path.join(TMP, 'shots');
process.env.NEONCORE_PREVIEW_DIR = path.join(TMP, 'previews');
process.env.NEONCORE_PREVIEW_PORT_START = String(5200 + Math.floor(Math.random() * 300));

import db from '../src/db.ts';
import { enableTesting, updateTesterProject, getTesterProject } from '../src/lib/tester/store.ts';
import * as P from '../src/lib/tester/previews.ts';
import { setPreviewServerPort } from '../src/lib/tester/preview-gate.ts';

const { getPreview, listPreviews, livePreviews, previewSettled, startPreview, restartPreview, stopPreview, sweepPreviews, stopAllPreviewProcesses, gateToken } = P;
const now = () => new Date().toISOString();
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const REPO = path.join(TMP, 'app');
const PROJECT = 'proj-keeps';
const SETUP = 'node seed.js';

/** The app: says which build it is and which process (a number made when it started). */
const appJs = (name: string, how: 'serves' | 'exits' | 'silent' = 'serves') => how === 'exits' ? `console.error('boom'); process.exit(3);\n`
  : how === 'silent' ? `setInterval(() => {}, 1000);\n`
  : `const http = require('http'); const boot = String(process.pid) + '-' + Date.now();
http.createServer((req, res) => { res.writeHead(200, {'Content-Type': 'text/plain'}); res.end('BUILD ${name} ' + boot); }).listen(process.env.PORT, '127.0.0.1');
`;
/** The seed: takes a moment (so there is a "while it builds"), or fails. */
const seedJs = (ok = true, ms = 900) => ok
  ? `setTimeout(() => require('fs').writeFileSync(process.env.NEONCORE_PREVIEW_DATA + '/seed', '1'), ${ms});\n`
  : `process.exit(1);\n`;

const shas: Record<string, string> = {};
function commit(name: string, files: Record<string, string | null>) {
  for (const [f, body] of Object.entries(files)) { if (body === null) fs.rmSync(path.join(REPO, f), { force: true }); else fs.writeFileSync(path.join(REPO, f), body); }
  git(REPO, 'add', '-A'); git(REPO, 'commit', '-q', '-m', name);
  shas[name] = git(REPO, 'rev-parse', 'HEAD');
}

before(() => {
  fs.mkdirSync(REPO, { recursive: true });
  git(REPO, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.email', 't@t'], ['user.name', 't']]) git(REPO, 'config', k, v);
  commit('v1', { 'server.js': appJs('v1'), 'seed.js': seedJs(true, 50) });
  commit('bad-install', { 'package.json': '{ this is not json' });
  commit('bad-seed', { 'package.json': null, 'seed.js': seedJs(false) });
  commit('bad-exit', { 'seed.js': seedJs(), 'server.js': appJs('x', 'exits') });
  commit('bad-silent', { 'server.js': appJs('x', 'silent') });
  commit('v2', { 'server.js': appJs('v2') });
  db.prepare(`INSERT INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, 'App', ?, ?, ?)`).run(PROJECT, REPO, now(), now());
  enableTesting(PROJECT, ['http://localhost:3000']);
  updateTesterProject(PROJECT, { recipe: { command: 'node server.js', setup: SETUP, path: '/', waitSec: 4 } });
  setPreviewServerPort(1);
});
after(() => { stopAllPreviewProcesses(); });

/** What a tester's browser gets from a preview's gate (their cookie is already set). */
async function through(id: string): Promise<string> {
  const p = getPreview(id)!; const project = getTesterProject(p.projectId)!;
  try {
    const r = await fetch(`http://127.0.0.1:${p.gatewayPort}/`, { headers: { cookie: `nc_preview_${id.slice(0, 8)}=${gateToken(id, project.key)}` }, redirect: 'manual', signal: AbortSignal.timeout(2000) });
    return `${r.status} ${await r.text()}`;
  } catch (err) { return `no answer (${err instanceof Error ? err.message : err})`; }
}
/**
 * Ask the old preview over and over while the new one builds; every answer. An answer counts when the
 * new one was still not live once it arrived — from the moment it is live, the old one may go.
 */
async function watch(oldId: string, newId: string): Promise<string[]> {
  const seen: string[] = []; let done = false;
  void previewSettled(newId).then(() => { done = true; });
  while (!done) {
    const answer = await through(oldId);
    if (getPreview(newId)!.status === 'live') break;
    seen.push(answer); await sleep(60);
  }
  await previewSettled(newId);
  assert.ok(seen.length >= 1, `the old preview was asked ${seen.length} time(s) while the new one built`);
  return seen;
}
async function liveBuild(feature: string, sha = shas.v1) {
  const pv = await startPreview({ projectId: PROJECT, repoPath: REPO, commit: sha, featureName: feature });
  await previewSettled(pv.id);
  const p = getPreview(pv.id)!;
  assert.equal(p.status, 'live', `${p.error}\n${p.log}`);
  return p;
}

const NEW_BUILDS: { name: string; commit: () => string; ends: 'failed' | 'live'; stage: string }[] = [
  { name: 'fails at the code (a commit this Mac does not have)', commit: () => 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', ends: 'failed', stage: 'code' },
  { name: 'fails at the install', commit: () => shas['bad-install'], ends: 'failed', stage: 'install' },
  { name: 'fails at the seed', commit: () => shas['bad-seed'], ends: 'failed', stage: 'seed' },
  { name: 'fails at the start: the app exits', commit: () => shas['bad-exit'], ends: 'failed', stage: 'start' },
  { name: 'fails at the start: the app never answers', commit: () => shas['bad-silent'], ends: 'failed', stage: 'start' },
  { name: 'succeeds', commit: () => shas.v2, ends: 'live', stage: 'live' },
];

test('the scope is 6 ways a new build can go', () => assert.equal(NEW_BUILDS.length, 6));

NEW_BUILDS.forEach((b, i) => {
  test(`a new build of the feature that ${b.name}: the old preview serves until then`, async () => {
    const feature = `Keeps ${i}`;
    const old = await liveBuild(feature);
    assert.match(await through(old.id), /^200 BUILD v1 /);

    const next = await startPreview({ projectId: PROJECT, repoPath: REPO, commit: b.commit(), featureName: feature });
    assert.notEqual(next.id, old.id);
    const seen = await watch(old.id, next.id);
    const lost = seen.filter((s) => !/^200 BUILD v1 /.test(s));
    assert.deepEqual(lost, [], `the old preview answered every one of ${seen.length} request(s) made while the new one built`);

    const ended = getPreview(next.id)!;
    assert.equal(ended.status, b.ends, `${ended.error}\n${ended.log}`);
    assert.equal(ended.stage, b.stage, ended.error);
    const live = livePreviews(PROJECT).filter((p) => p.slug === old.slug);
    assert.equal(live.length, 1, 'testers are shown exactly one preview of the feature');
    if (b.ends === 'failed') {
      assert.equal(live[0].id, old.id, 'the old preview is still the live one');
      assert.match(await through(old.id), /^200 BUILD v1 /);
      assert.ok(ended.error, 'the failed build says why');
    } else {
      assert.equal(live[0].id, next.id);
      assert.match(await through(next.id), /^200 BUILD v2 /);
      assert.equal(getPreview(old.id)!.status, 'stopped', 'only now is the old one stopped');
      await assert.rejects(fetch(`http://127.0.0.1:${old.port}/`, { signal: AbortSignal.timeout(1500) }), 'the old app is gone');
      assert.ok(!fs.existsSync(old.worktree) && !fs.existsSync(old.dataDir), 'and its files');
    }
    for (const p of listPreviews(PROJECT).filter((x) => x.slug === old.slug)) await stopPreview(p.id);
  });
});

test('a failed build is cleared by the next one, which still does not touch the live preview', async () => {
  const old = await liveBuild('Twice');
  const bad = await startPreview({ projectId: PROJECT, repoPath: REPO, commit: shas['bad-seed'], featureName: 'Twice' });
  await previewSettled(bad.id);
  const good = await startPreview({ projectId: PROJECT, repoPath: REPO, commit: shas.v2, featureName: 'Twice' });
  assert.equal(getPreview(bad.id)!.status, 'stopped', 'the failed attempt is put away');
  const seen = await watch(old.id, good.id);
  assert.deepEqual(seen.filter((s) => !/^200 BUILD v1 /.test(s)), []);
  assert.deepEqual(listPreviews(PROJECT).filter((p) => p.slug === old.slug).map((p) => [p.id, p.status]), [[good.id, 'live']]);
  await stopPreview(good.id);
});

for (const ok of [false, true]) {
  test(`"Restart with fresh data" on a live preview that ${ok ? 'succeeds' : 'fails'}: the old one serves until then`, async () => {
    const old = await liveBuild(`Fresh ${ok}`);
    fs.writeFileSync(path.join(old.dataDir, 'tester-made'), 'x');
    if (!ok) updateTesterProject(PROJECT, { recipe: { command: 'node server.js', setup: 'node seed.js && exit 1', path: '/', waitSec: 4 } });
    try {
      const next = await restartPreview(old.id, true);
      const seen = await watch(old.id, next.id);
      assert.deepEqual(seen.filter((s) => !/^200 BUILD v1 /.test(s)), [], `${seen.length} request(s) while it rebuilt`);
      const live = livePreviews(PROJECT).filter((p) => p.slug === old.slug);
      assert.equal(live.length, 1);
      if (ok) {
        assert.notEqual(live[0].id, old.id);
        assert.equal(live[0].commitSha, old.commitSha, 'the same commit');
        assert.ok(fs.existsSync(path.join(live[0].dataDir, 'seed')) && !fs.existsSync(path.join(live[0].dataDir, 'tester-made')), 'its data is fresh');
        assert.match(await through(live[0].id), /^200 BUILD v1 /);
      } else {
        assert.equal(live[0].id, old.id, 'the old preview is still the live one');
        assert.ok(fs.existsSync(path.join(old.dataDir, 'tester-made')), 'and what testers did in it is still there');
        assert.match(await through(old.id), /^200 BUILD v1 /);
      }
    } finally { updateTesterProject(PROJECT, { recipe: { command: 'node server.js', setup: SETUP, path: '/', waitSec: 4 } }); }
    for (const p of listPreviews(PROJECT).filter((x) => x.slug === old.slug)) await stopPreview(p.id);
  });
}

// ── a NeonCore restart ──

/** What a restart leaves: the rows as they were, the apps running, nothing in the server's memory. */
const serverRestarts = () => (P as unknown as { releasePreviewProcesses: () => void }).releasePreviewProcesses();
const bootOf = (answer: string) => answer.split(' ')[3];

test('a NeonCore restart: a preview whose app is still running is kept — same process, same address, same data', async () => {
  const pv = await liveBuild('Survives');
  fs.writeFileSync(path.join(pv.dataDir, 'tester-made'), 'x');
  const before = await through(pv.id);
  serverRestarts();
  assert.match(await through(pv.id), /^no answer/, 'the gate is part of NeonCore: it is down while NeonCore is');
  assert.equal((await fetch(`http://127.0.0.1:${pv.port}/`)).status, 200, 'the app itself never stopped');

  await sweepPreviews();
  await previewSettled(pv.id);
  const back = getPreview(pv.id)!;
  assert.equal(back.status, 'live', back.error);
  assert.deepEqual([back.pid, back.port, back.gatewayPort, back.publicUrl], [pv.pid, pv.port, pv.gatewayPort, pv.publicUrl], 'nothing about it changed');
  assert.equal(bootOf(await through(pv.id)), bootOf(before), 'the same process answers, through the same gate, with the cookie the tester already had');
  assert.ok(fs.existsSync(path.join(back.dataDir, 'tester-made')));

  // And it is still a preview NeonCore owns: stopping it stops the app.
  await stopPreview(pv.id);
  await assert.rejects(fetch(`http://127.0.0.1:${pv.port}/`, { signal: AbortSignal.timeout(1500) }));
});

const CANNOT_KEEP = ['the app died while NeonCore was down', 'the build was cut off half-way', 'its pid now belongs to another program'] as const;
test('the scope is 3 shapes a restart cannot keep', () => assert.equal(CANNOT_KEEP.length, 3));

for (const shape of CANNOT_KEEP) {
  test(`a NeonCore restart: ${shape} → built again, data kept`, async () => {
    const pv = await liveBuild(`Rebuilt ${CANNOT_KEEP.indexOf(shape)}`);
    fs.writeFileSync(path.join(pv.dataDir, 'tester-made'), 'x');
    const before = await through(pv.id);
    serverRestarts();
    let other: ReturnType<typeof spawn> | null = null;
    if (shape !== 'the build was cut off half-way') {
      process.kill(-pv.pid, 'SIGKILL');
      for (let i = 0; i < 40 && (await fetch(`http://127.0.0.1:${pv.port}/`).then(() => true, () => false)); i++) await sleep(50);
    }
    if (shape === 'the build was cut off half-way') db.prepare(`UPDATE tester_previews SET status = 'starting', stage = 'seed', public_url = '' WHERE id = ?`).run(pv.id);
    if (shape === 'its pid now belongs to another program') {
      other = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
      db.prepare('UPDATE tester_previews SET pid = ? WHERE id = ?').run(other.pid, pv.id);
    }
    await sweepPreviews();
    await previewSettled(pv.id);
    const back = getPreview(pv.id)!;
    assert.equal(back.status, 'live', `${back.error}\n${back.log}`);
    const answer = await through(pv.id);
    assert.match(answer, /^200 BUILD v1 /);
    assert.notEqual(bootOf(answer), bootOf(before), 'a new process');
    assert.ok(fs.existsSync(path.join(back.dataDir, 'tester-made')), 'what testers did is kept');
    if (other) { assert.equal(other.exitCode, null, 'the other program is left alone'); assert.doesNotThrow(() => process.kill(other!.pid!, 0)); other.kill('SIGKILL'); }
    await stopPreview(pv.id);
  });
}

// ── the port ──

test('3 builds that start together each get a port of their own', async () => {
  const started = await Promise.all(['Together a', 'Together b', 'Together c'].map((f) => startPreview({ projectId: PROJECT, repoPath: REPO, commit: shas.v1, featureName: f })));
  await Promise.all(started.map((p) => previewSettled(p.id)));
  const done = started.map((p) => getPreview(p.id)!);
  assert.deepEqual(done.map((p) => p.status), ['live', 'live', 'live'], done.map((p) => p.error).join(' | '));
  assert.equal(new Set(done.flatMap((p) => [p.port, p.gatewayPort])).size, 6, 'six different ports');
  for (const p of done) await stopPreview(p.id);
});

test('a port another program takes between the pick and the app\'s start: the build moves to another port', async () => {
  // The seed takes a while; the port is known before it. Something else takes it meanwhile.
  const pv = await startPreview({ projectId: PROJECT, repoPath: REPO, commit: shas.v2, featureName: 'Port taken' });
  let port = 0;
  for (let i = 0; i < 100 && !port; i++) { port = getPreview(pv.id)!.port; if (!port) await sleep(20); }
  assert.ok(port, 'the build picked its port');
  const squatter = net.createServer();
  await new Promise<void>((resolve, reject) => { squatter.once('error', reject); squatter.listen(port, '127.0.0.1', () => resolve()); });
  try {
    await previewSettled(pv.id);
    const p = getPreview(pv.id)!;
    assert.equal(p.status, 'live', `${p.error}\n${p.log}`);
    assert.notEqual(p.port, port, 'it is on another port');
    assert.match(await through(pv.id), /^200 BUILD v2 /);
    assert.match(p.log, new RegExp(`port ${port} was taken`), 'and its log says what happened');
  } finally { squatter.close(); await stopPreview(pv.id); }
});
