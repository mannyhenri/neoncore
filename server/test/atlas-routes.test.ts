/**
 * CODEATLAS API (docs/codeatlas-map/plan.md step 15) — /api/atlas, behind the fleet token.
 *   body     {path} | {machineId, path} | {gitUrl} → the right source, for EVERY source kind
 *   POST     maps; ?wait=1 answers once ready/failed (200), otherwise at once (202, mapping);
 *            the same source again is the same map
 *   GET /    lists rows only: never maps, never touches an atlas
 *   GET /:id an unchanged repo → answered from the row, atlas untouched; a moved-on repo → re-mapped first
 *   refresh  re-maps; DELETE removes the atlas file and the row (204)
 *   errors   a body with no source or a relative path → 400; an unknown id → 404 on every :id route
 *   mounted  in index.ts at /api/atlas, after fleetAuth()
 */
import './helpers/isolated-db.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { installStubIO } from './helpers/stub-io.ts';
import { SOURCE_KINDS } from '../src/lib/atlas/store.ts';

installStubIO();
const ATLAS = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-routes-')));
process.env.NEONCORE_ATLAS_DIR = ATLAS;
const { default: router, bodyToSource } = await import('../src/routes/atlas.ts');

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
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-routes-repo-')));
  fs.writeFileSync(path.join(d, 'a.ts'), `export function one(): number { return 1; }\n`);
  execFileSync('git', ['-c', 'init.defaultBranch=main', 'init', '-q'], { cwd: d });
  execFileSync('git', ['add', '-A'], { cwd: d });
  execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-qm', 'init'], { cwd: d, env: ENV });
  return d;
}

test('every source kind: the body becomes that source', () => {
  const bodies: Record<(typeof SOURCE_KINDS)[number], Record<string, string>> = {
    path: { path: '/r' }, machine: { machineId: 'm1', path: '/r' }, git: { gitUrl: 'https://x/y.git' },
  };
  assert.deepEqual(Object.keys(bodies).sort(), [...SOURCE_KINDS].sort());
  for (const kind of SOURCE_KINDS) assert.equal(bodyToSource(bodies[kind]).kind, kind, kind);
});

test('POST ?wait=1 maps to ready; the same path again is the same map; GET / lists it', async () => {
  const repo = gitRepo();
  const r = await call('POST', '/api/atlas?wait=1', { path: repo });
  assert.equal(r.status, 200);
  assert.equal(r.json.status, 'ready', r.json.error);
  assert.deepEqual(r.json.summary, { files: 1, symbols: 1, connections: 0 });
  assert.ok(r.json.atlasFile.startsWith(ATLAS + path.sep));
  const again = await call('POST', '/api/atlas?wait=1', { path: repo + '/' });
  assert.equal(again.json.id, r.json.id);
  const list = await call('GET', '/api/atlas');
  assert.equal(list.status, 200);
  assert.ok(list.json.some((m: { id: string }) => m.id === r.json.id));
});

test('POST without wait answers at once (202, mapping); GET ?wait=1 then gives the ready map', async () => {
  const repo = gitRepo();
  const r = await call('POST', '/api/atlas', { path: repo });
  assert.equal(r.status, 202);
  assert.equal(r.json.status, 'mapping');
  const g = await call('GET', `/api/atlas/${r.json.id}?wait=1`);
  assert.equal(g.status, 200);
  assert.equal(g.json.status, 'ready', g.json.error);
});

test('open: unchanged → from the row, atlas untouched; edited → re-mapped first; listing never maps', async () => {
  const repo = gitRepo();
  const { json: m } = await call('POST', '/api/atlas?wait=1', { path: repo });
  const old = new Date('2026-01-01T00:00:00Z');
  fs.utimesSync(m.atlasFile, old, old);
  const same = await call('GET', `/api/atlas/${m.id}`);
  assert.equal(same.status, 200);
  assert.equal(same.json.status, 'ready');
  assert.equal(fs.statSync(m.atlasFile).mtimeMs, old.getTime(), 'an unchanged map was rebuilt on open');

  fs.appendFileSync(path.join(repo, 'a.ts'), `export function two(): number { return 2; }\n`);
  await call('GET', '/api/atlas');
  assert.equal(fs.statSync(m.atlasFile).mtimeMs, old.getTime(), 'listing mapped');
  const opened = await call('GET', `/api/atlas/${m.id}?wait=1`);
  assert.equal(opened.json.status, 'ready');
  assert.equal(opened.json.summary.symbols, 2, 'the edit was not mapped on open');
});

test('refresh re-maps; DELETE removes the atlas and the row', async () => {
  const repo = gitRepo();
  const { json: m } = await call('POST', '/api/atlas?wait=1', { path: repo });
  fs.appendFileSync(path.join(repo, 'a.ts'), `export function three(): number { return 3; }\n`);
  const r = await call('POST', `/api/atlas/${m.id}/refresh?wait=1`);
  assert.equal(r.status, 200);
  assert.equal(r.json.summary.symbols, 2);
  const d = await call('DELETE', `/api/atlas/${m.id}`);
  assert.equal(d.status, 204);
  assert.equal(fs.existsSync(m.atlasFile), false);
  assert.equal((await call('GET', '/api/atlas')).json.some((x: { id: string }) => x.id === m.id), false);
  assert.ok(fs.existsSync(path.join(repo, 'a.ts')), 'Remove touched the repo');
});

test('errors: no source or a relative path → 400; unknown id → 404 everywhere', async () => {
  for (const body of [{}, { path: 'relative/dir' }, { path: '' }, { machineId: 'm1' }]) {
    const r = await call('POST', '/api/atlas', body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.ok(r.json.error, JSON.stringify(body));
  }
  for (const [method, url] of [['GET', '/api/atlas/nope'], ['POST', '/api/atlas/nope/refresh'], ['DELETE', '/api/atlas/nope']] as const) {
    assert.equal((await call(method, url)).status, 404, `${method} ${url}`);
  }
});

test('mounted in index.ts at /api/atlas, behind fleetAuth()', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'index.ts'), 'utf8');
  const auth = src.indexOf('app.use(fleetAuth())');
  const mount = src.indexOf("app.use('/api/atlas', atlasRouter)");
  assert.ok(auth > 0, 'fleetAuth is not applied');
  assert.ok(mount > auth, 'the atlas router is not mounted after fleetAuth');
});

// ── review P2: git URLs are checked at the API boundary; credentials in them are refused ────────────
test('every refused git URL is a 400 that stores nothing; credentials never reach the list', async () => {
  const REFUSED = [
    '-oProxyCommand=x', '--upload-pack=touch /tmp/x', 'ext::sh -c touch% /tmp/pwned', 'fd::17',
    'https://alice:ghp_SECRETTOKEN123@github.com/acme/private.git', 'https://ghp_SECRETTOKEN123@github.com/acme/private.git',
    'http://u:p4ss@host/r.git', 'ssh://git:p4ss@host/r.git',
  ];
  const before = (await call('GET', '/api/atlas')).json.length;
  for (const gitUrl of REFUSED) {
    const r = await call('POST', '/api/atlas', { gitUrl });
    assert.equal(r.status, 400, `${gitUrl} → ${r.status}`);
    assert.ok(r.json.error, gitUrl);
    assert.ok(!String(r.json.error).includes('SECRETTOKEN') && !String(r.json.error).includes('p4ss'), `the refusal echoes the secret: ${r.json.error}`);
  }
  const list = await call('GET', '/api/atlas');
  assert.equal(list.json.length, before, 'a refused URL was stored as a map');
  assert.ok(!JSON.stringify(list.json).includes('SECRETTOKEN'));
});

test('accepted git URL forms still create a map (ssh user without a password, scp-style, https, file)', async () => {
  for (const gitUrl of ['git@github.com:me/r.git', 'ssh://git@host/r.git', 'https://github.com/me/r.git', 'file:///tmp/no-such-repo-for-routes.git']) {
    const r = await call('POST', '/api/atlas', { gitUrl });
    assert.ok(r.status === 202 || r.status === 200, `${gitUrl} → ${r.status} ${JSON.stringify(r.json)}`);
    assert.equal(r.json.source.gitUrl, gitUrl);
    await call('DELETE', `/api/atlas/${r.json.id}`);
  }
});

test('DELETE while mapping cancels the job: the map is gone and no atlas is left behind', async () => {
  const repo = gitRepo();
  const r = await call('POST', '/api/atlas', { path: repo });
  assert.equal(r.json.status, 'mapping');
  const d = await call('DELETE', `/api/atlas/${r.json.id}`);
  assert.equal(d.status, 204);
  await new Promise((res) => setTimeout(res, 1500)); // anything still running would have written by now
  assert.equal(fs.existsSync(r.json.atlasFile), false, 'an atlas was written after Remove');
  assert.equal((await call('GET', `/api/atlas/${r.json.id}`)).status, 404);
});

test('DELETE removes the atlas with its journal and any temp atlas a killed worker left', async () => {
  const repo = gitRepo();
  const { json: m } = await call('POST', '/api/atlas?wait=1', { path: repo });
  for (const f of [`${m.atlasFile}-journal`, `${m.atlasFile}.tmp-4242`]) fs.writeFileSync(f, 'left over');
  assert.equal((await call('DELETE', `/api/atlas/${m.id}`)).status, 204);
  const left = fs.readdirSync(path.dirname(m.atlasFile)).filter((f) => f.startsWith(path.basename(m.atlasFile)));
  assert.deepEqual(left, [], `left behind: ${left.join(', ')}`);
});

test('DELETE removes the map\'s meaning sidecar with its WAL files (codeatlas-meaning D1)', async () => {
  const repo = gitRepo();
  const { json: m } = await call('POST', '/api/atlas?wait=1', { path: repo });
  const sidecar = m.atlasFile.replace(/\.db$/, '.meaning.db');
  for (const f of [sidecar, `${sidecar}-wal`, `${sidecar}-shm`, `${sidecar}-journal`]) fs.writeFileSync(f, 'meaning');
  const other = path.join(path.dirname(m.atlasFile), 'someone-else.meaning.db');
  fs.writeFileSync(other, 'not this map');
  assert.equal((await call('DELETE', `/api/atlas/${m.id}`)).status, 204);
  const stem = path.basename(m.atlasFile, '.db');
  const left = fs.readdirSync(path.dirname(m.atlasFile)).filter((f) => f.startsWith(stem));
  assert.deepEqual(left, [], `left behind: ${left.join(', ')}`);
  assert.ok(fs.existsSync(other), 'another map\'s sidecar was removed');
  fs.rmSync(other);
});
