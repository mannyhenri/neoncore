/**
 * CODEATLAS SOURCES — every source kind × every handler operation (lib/atlas/sources.ts), through the
 * API. SET-BASED: iterates SOURCE_HANDLERS, so a kind or an operation without a case fails here.
 *   prepare      POST ?wait=1 maps it to ready
 *   fingerprint  unchanged → opening answers at once from the row (200, ready, no job, atlas untouched);
 *                moved on (folder edit / clone gone / the remote repo edited) → opening re-maps it first
 *   remove       DELETE → 204: the atlas goes, the git clone goes, the folder and the other machine's
 *                repo stay exactly as they were
 */
import './helpers/isolated-db.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { installStubIO } from './helpers/stub-io.ts';
import { setMachineCall } from '../src/lib/repo-access.ts';
import { SOURCE_HANDLERS } from '../src/lib/atlas/sources.ts';
import { SOURCE_KINDS } from '../src/lib/atlas/store.ts';
// @ts-expect-error — the runner is plain JS
import * as runner from '../../agent/runner/repo-ops.js';

installStubIO();
const ATLAS = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-sources-')));
process.env.NEONCORE_ATLAS_DIR = ATLAS;
const { default: router } = await import('../src/routes/atlas.ts');
const app = express();
app.use(express.json());
app.use('/api/atlas', router);
const server = await new Promise<import('node:http').Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => new Promise<void>((r) => server.close(() => r())));
after(() => { setTimeout(() => process.exit(), 1000).unref(); });

async function call(method: string, url: string, body?: unknown) {
  const res = await fetch(base + url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}
const ENV = { ...process.env, GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@t', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@t' };
function gitRepo(): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-sources-repo-')));
  fs.writeFileSync(path.join(d, 'a.ts'), `export function one(): number { return 1; }\n`);
  execFileSync('git', ['-c', 'init.defaultBranch=main', 'init', '-q'], { cwd: d });
  execFileSync('git', ['add', '-A'], { cwd: d });
  execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-qm', 'init'], { cwd: d, env: ENV });
  return d;
}
/** Every file under a folder (.git included) → sha256. */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile() && path.relative(root, p) !== '.git/index') out[path.relative(root, p)] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); } };
  walk(root);
  return out;
}

// The other machine: m1's runner answers through its own handler, with this repo exposed.
const remoteRepo = gitRepo();
setMachineCall(async (machineId, request) => {
  if (machineId !== 'm1') return { ok: false, error: 'its runner is not connected' };
  return runner.handleRepoOp({ ...(request as object), machineId }, { repos: [{ path: remoteRepo, name: 'remote' }] });
});

/** Per kind: the body that maps it, how its source moves on, and what it alone owns on disk. */
interface Case { body: () => Record<string, string>; repo: string; moveOn: (map: { clonePath?: string }) => void; movedOnCheck: (map: Record<string, any>) => void }
const localRepo = gitRepo();
const urlRepo = gitRepo();
const addFunction = (repo: string) => fs.appendFileSync(path.join(repo, 'a.ts'), `export function two(): number { return 2; }\n`);
const CASES: Record<(typeof SOURCE_KINDS)[number], Case> = {
  path: {
    body: () => ({ path: localRepo }), repo: localRepo,
    moveOn: () => addFunction(localRepo),
    movedOnCheck: (m) => assert.equal(m.summary.symbols, 2, 'the folder edit was not mapped on open'),
  },
  git: {
    body: () => ({ gitUrl: `file://${urlRepo}` }), repo: urlRepo,
    // The clone is CodeAtlas's own copy: gone means the map no longer matches it.
    moveOn: (m) => fs.rmSync(m.clonePath!, { recursive: true, force: true }),
    movedOnCheck: (m) => assert.ok(fs.existsSync(path.join(m.clonePath, '.git')), 'opening did not make the clone again'),
  },
  machine: {
    body: () => ({ machineId: 'm1', path: remoteRepo }), repo: remoteRepo,
    moveOn: () => addFunction(remoteRepo),
    movedOnCheck: (m) => assert.equal(m.summary.symbols, 2, 'the remote edit was not mapped on open'),
  },
};

test('there is a case for every source kind, and every kind has prepare, fingerprint and remove', () => {
  assert.deepEqual(Object.keys(SOURCE_HANDLERS).sort(), [...SOURCE_KINDS].sort());
  assert.deepEqual(Object.keys(CASES).sort(), [...SOURCE_KINDS].sort());
  for (const kind of SOURCE_KINDS) for (const op of ['prepare', 'fingerprint', 'remove'] as const) assert.equal(typeof SOURCE_HANDLERS[kind][op], 'function', `${kind}.${op}`);
});

for (const kind of SOURCE_KINDS) {
  test(`${kind}: prepare maps it; fingerprint keeps an unchanged map and re-maps a moved-on one; remove deletes only what it owns`, async () => {
    const c = CASES[kind];
    const sourceBefore = snapshot(c.repo);

    // prepare
    const made = await call('POST', '/api/atlas?wait=1', c.body());
    assert.equal(made.status, 200);
    assert.equal(made.json.status, 'ready', made.json.error);
    const map = made.json;
    assert.ok(fs.existsSync(map.atlasFile));

    // fingerprint, unchanged: answered at once from the row — no job, atlas untouched
    const old = new Date('2026-01-01T00:00:00Z');
    fs.utimesSync(map.atlasFile, old, old);
    const opened = await call('GET', `/api/atlas/${map.id}`);
    assert.equal(opened.status, 200, `${kind}: an unchanged map started a job on open`);
    assert.equal(opened.json.status, 'ready');
    assert.equal(fs.statSync(map.atlasFile).mtimeMs, old.getTime(), `${kind}: an unchanged map was rebuilt on open`);

    // fingerprint, moved on: opening re-maps first
    c.moveOn(map);
    const reopened = await call('GET', `/api/atlas/${map.id}?wait=1`);
    assert.equal(reopened.status, 200);
    assert.equal(reopened.json.status, 'ready', reopened.json.error);
    c.movedOnCheck(reopened.json);

    // remove: the atlas (and a git clone) go; the source repo is left exactly as it is now
    const sourceNow = snapshot(c.repo);
    const removed = await call('DELETE', `/api/atlas/${map.id}`);
    assert.equal(removed.status, 204, `${kind}: remove answered ${removed.status} ${JSON.stringify(removed.json)}`);
    assert.equal(fs.existsSync(map.atlasFile), false, `${kind}: the atlas file is still there`);
    if (map.clonePath) assert.equal(fs.existsSync(map.clonePath), false, `${kind}: the clone is still there`);
    assert.deepEqual(snapshot(c.repo), sourceNow, `${kind}: remove touched the source repo`);
    assert.equal((await call('GET', `/api/atlas/${map.id}`)).status, 404);
    if (kind === 'git') assert.deepEqual(snapshot(c.repo), sourceBefore, 'the git source repo was never written');
  });
}
