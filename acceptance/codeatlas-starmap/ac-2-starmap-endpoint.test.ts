/**
 * AC-2 — GET /api/atlas/:id/starmap returns a ready map's structure and metrics (contract.ts),
 * reading the atlas only: the atlas file's bytes and mtime and the mapped repo are unchanged after.
 * An unknown map is 404; a map still mapping, or failed, is 409.
 * The atlas itself (readAtlas, CodeAtlas 1) and git are the oracle.
 */
import '../codeatlas-map/setup-env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import Database from 'better-sqlite3';
import { call, edgeKey, engine, exitWhenDone, generateFixtures, mapVia, readExpected, snapshot, sorted, startAtlasServer, tmp } from '../codeatlas-map/helpers.ts';
import type { StarmapPayload } from './contract.ts';

exitWhenDone();
const { base } = await startAtlasServer();
const sha = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

test('AC-2: the starmap of a ready map, read-only; 404 unknown; 409 not ready', async () => {
  const { ts } = generateFixtures(tmp('fixtures'));
  const want = readExpected().ts;
  const { map } = await mapVia(base, { path: ts });
  assert.equal(map.status, 'ready', `map failed: ${map.error ?? ''}`);

  const atlasBefore = { sha: sha(map.atlasFile), mtime: fs.statSync(map.atlasFile).mtimeMs };
  const repoBefore = snapshot(ts);
  const res = await call(base, 'GET', `/api/atlas/${map.id}/starmap`);
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.deepEqual({ sha: sha(map.atlasFile), mtime: fs.statSync(map.atlasFile).mtimeMs }, atlasBefore, 'the atlas file changed');
  assert.deepEqual(snapshot(ts), repoBefore, 'the mapped repo changed');

  const p = res.json as StarmapPayload;
  const { readAtlas } = await engine();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const atlas: any = await readAtlas(map.atlasFile);
  assert.equal(p.mapId, map.id);
  assert.equal(p.builtFrom.commit, map.builtFrom!.commit);

  // Files: every fixture file, with the atlas's own metrics.
  assert.deepEqual(sorted(p.files.map((f) => f.path)), sorted(atlas.files.map((f: { path: string }) => f.path)), 'files');
  assert.equal(p.files.length, want.files);
  for (const a of atlas.files) {
    const f = p.files.find((x) => x.path === a.path);
    assert.ok(f, `${a.path} missing`);
    for (const k of ['language', 'loc', 'complexity', 'commits', 'authors', 'mainAuthorShare', 'firstSeen', 'lastChanged', 'fanIn', 'fanOut'] as const) assert.deepEqual(f[k], a[k], `${a.path}.${k}`);
    for (const k of ['x', 'y', 'r'] as const) assert.ok(Number.isFinite(f[k]), `${a.path}.${k} is not a number`);
    assert.ok(f.r > 0, `${a.path} has no radius`);
  }

  // Main author: the author with the most non-bulk commits touching the file (any of them on a tie).
  const db = new Database(map.atlasFile, { readonly: true, fileMustExist: true });
  try {
    for (const f of p.files) {
      const rows = db.prepare('SELECT c.author AS author, COUNT(*) AS n FROM changes ch JOIN commits c ON c.sha = ch.sha WHERE ch.path = ? AND c.bulk = 0 GROUP BY c.author').all(f.path) as { author: string; n: number }[];
      if (!rows.length) { assert.equal(f.mainAuthor, null, `${f.path} has no history`); continue; }
      const top = Math.max(...rows.map((r) => r.n));
      assert.ok(rows.filter((r) => r.n === top).map((r) => r.author).includes(f.mainAuthor!), `${f.path}: main author ${f.mainAuthor} is not one of ${JSON.stringify(rows)}`);
      assert.ok(Math.abs(f.mainAuthorShare - top / rows.reduce((s, r) => s + r.n, 0)) < 1e-9, `${f.path}: share`);
    }
  } finally { db.close(); }
  const authors = new Set(p.files.map((f) => f.mainAuthor).filter(Boolean));
  assert.ok(authors.size >= 2, `the practice repo has two authors; main authors: ${[...authors]}`);

  // Systems: one per folder, nested like the folders.
  const folders = new Set<string>();
  for (const f of p.files) { let d = f.path.split('/').slice(0, -1); while (d.length) { folders.add(d.join('/')); d = d.slice(0, -1); } }
  assert.deepEqual(sorted(p.systems.map((s) => s.path)), sorted(folders), 'systems');
  for (const s of p.systems) {
    const parent = s.path.includes('/') ? s.path.slice(0, s.path.lastIndexOf('/')) : null;
    assert.equal(s.parent, parent, `${s.path}.parent`);
  }

  // Symbols: every symbol in the atlas, with its fields.
  assert.deepEqual(sorted(p.symbols.map((s) => s.id)), sorted(atlas.symbols.map((s: { id: string }) => s.id)), 'symbols');
  assert.deepEqual(sorted(p.symbols.map((s) => s.id)), sorted(want.symbolIds));
  for (const a of atlas.symbols) {
    const s = p.symbols.find((x) => x.id === a.id);
    assert.ok(s, `${a.id} missing`);
    for (const k of ['file', 'name', 'kind', 'line', 'loc', 'complexity'] as const) assert.deepEqual(s[k], a[k], `${a.id}.${k}`);
  }

  // Edges: exactly the resolved ones (so every import and call), and the unresolved count.
  assert.ok(p.edges.every((e) => e.certainty === 'resolved' && typeof e.to === 'string'), 'only resolved edges');
  assert.deepEqual(sorted(p.edges.map(edgeKey)), sorted(want.resolvedEdges), 'resolved edges');
  for (const k of want.resolvedEdges.filter((e) => /^(import|call) /.test(e))) assert.ok(p.edges.map(edgeKey).includes(k), k);
  assert.equal(p.unresolvedEdges, want.unresolvedEdges.length, 'unresolved edge count');

  // Cycles, hotspots, coupling.
  assert.deepEqual(p.cycles.map((c) => sorted(c)), [sorted(want.cycle)], 'cycles');
  assert.equal(p.hotspots[0]?.file, want.hotspot, 'top hotspot');
  assert.deepEqual(p.hotspots, atlas.hotspots, 'hotspot scores');
  const hiddenKey = (x: { a: string; b: string }) => sorted([x.a, x.b]).join(' ');
  assert.deepEqual(sorted(p.coupling.filter((c) => c.hidden).map(hiddenKey)), sorted(atlas.hiddenCoupling.map(hiddenKey) as string[]), 'hidden pairs');
  assert.ok(p.coupling.some((c) => c.hidden && hiddenKey(c) === sorted(want.coupledPair).join(' ')), 'the planted pair is flagged hidden');

  // Refusals.
  assert.equal((await call(base, 'GET', '/api/atlas/no-such-map/starmap')).status, 404, 'unknown map');
  const { createMap, updateMap } = await import('../../server/src/lib/atlas/store.ts');
  for (const status of ['mapping', 'failed'] as const) {
    const m = createMap({ kind: 'path', path: tmp(`not-ready-${status}`) });
    updateMap(m.id, { status, error: status === 'failed' ? 'boom' : '' });
    const r = await call(base, 'GET', `/api/atlas/${m.id}/starmap`);
    assert.equal(r.status, 409, `a ${status} map answered ${r.status}`);
  }
});
