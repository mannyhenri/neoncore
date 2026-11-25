/**
 * CODEATLAS 2, T4 — the starmap endpoint beyond the locked contract (AC-2, AC-3 cover the payload,
 * read-only and positions): docs/codeatlas-starmap/plan.md.
 *   missing   a map marked ready whose atlas file is gone → 409 with a reason the person can act on,
 *             and no positions are written for it
 *   payload   a real map: every star has a position; files with no system sit at the top level
 *   removal   deleting a map's row removes its positions, and only its own
 *   sweep     positions of maps that no longer exist are swept (boot)
 */
import './helpers/isolated-db.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { execFileSync } from 'node:child_process';
import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import { createMap, updateMap, deleteMapRow } from '../src/lib/atlas/store.ts';
import { layoutFor, sweepOrphanPositions } from '../src/lib/atlas/layout.ts';

installStubIO();
const ATLAS = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-starmap-')));
process.env.NEONCORE_ATLAS_DIR = ATLAS;
const { default: router } = await import('../src/routes/atlas.ts');
const app = express();
app.use(express.json());
app.use('/api/atlas', router);
const server = await new Promise<import('node:http').Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => new Promise<void>((r) => server.close(() => r())));
after(() => { setTimeout(() => process.exit(), 1000).unref(); });

const get = async (url: string) => { const res = await fetch(base + url); const t = await res.text(); return { status: res.status, json: t ? JSON.parse(t) : null }; };
const rows = (id: string) => (db.prepare('SELECT COUNT(*) AS n FROM atlas_positions WHERE map_id = ?').get(id) as { n: number }).n;

test('a ready map whose atlas file is gone answers 409 with a reason, and stores no positions', async () => {
  const m = createMap({ kind: 'path', path: fs.mkdtempSync(path.join(os.tmpdir(), 'gone-')) });
  updateMap(m.id, { status: 'ready' });
  assert.equal(fs.existsSync(m.atlasFile), false);
  const r = await get(`/api/atlas/${m.id}/starmap`);
  assert.equal(r.status, 409);
  assert.match(r.json.error, /atlas.*(missing|gone)/i);
  assert.match(r.json.error, /refresh/i);
  assert.equal(rows(m.id), 0);
});

test('a real map: every star has a position, top-level files have no system', async () => {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'starmap-repo-')));
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'a.ts'), "import { b } from './b';\nexport function a(): number { return b(); }\n");
  fs.writeFileSync(path.join(repo, 'src', 'b.ts'), 'export function b(): number { return 1; }\n');
  fs.writeFileSync(path.join(repo, 'top.ts'), 'export const top = 1;\n');
  const env = { ...process.env, GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@t', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@t' };
  for (const args of [['-c', 'init.defaultBranch=main', 'init', '-q'], ['add', '-A'], ['-c', 'commit.gpgsign=false', 'commit', '-qm', 'one']]) execFileSync('git', args, { cwd: repo, env });
  const made = await fetch(`${base}/api/atlas?wait=1`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: repo }) });
  const map = await made.json();
  assert.equal(map.status, 'ready', map.error);
  const r = await get(`/api/atlas/${map.id}/starmap`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json.files.map((f: { path: string }) => f.path).sort(), ['src/a.ts', 'src/b.ts', 'top.ts']);
  assert.ok(r.json.files.every((f: { x: number; y: number; r: number }) => Number.isFinite(f.x) && Number.isFinite(f.y) && f.r > 0));
  assert.deepEqual(r.json.systems.map((s: { path: string }) => s.path), ['src']);
  assert.equal(r.json.files.find((f: { path: string }) => f.path === 'src/a.ts').mainAuthor, 'a@t');
  assert.deepEqual(r.json.edges.map((e: { from: string; to: string; kind: string }) => `${e.kind} ${e.from} -> ${e.to}`).sort(), ['call src/a.ts#a -> src/b.ts#b', 'import src/a.ts -> src/b.ts']);
  assert.equal(rows(map.id), 4); // 3 stars + 1 system
});

test('removing a map removes its positions only; orphaned positions are swept', () => {
  const a = createMap({ kind: 'path', path: '/tmp/positions-a' });
  const b = createMap({ kind: 'path', path: '/tmp/positions-b' });
  layoutFor(a.id, [{ path: 'x/one.ts', loc: 3 }]);
  layoutFor(b.id, [{ path: 'y/two.ts', loc: 5 }]);
  assert.ok(rows(a.id) > 0 && rows(b.id) > 0);
  deleteMapRow(a.id);
  assert.equal(rows(a.id), 0, 'positions outlived their map');
  assert.ok(rows(b.id) > 0, 'another map lost its positions');
  layoutFor('no-such-map', [{ path: 'z.ts', loc: 1 }]);
  assert.ok(rows('no-such-map') > 0);
  assert.equal(sweepOrphanPositions(), 1);
  assert.equal(rows('no-such-map'), 0);
  assert.ok(rows(b.id) > 0);
});
