/**
 * CODEATLAS — the atlas_maps rows, where atlases live, and the boot sweep (docs/codeatlas-map/plan.md
 * step 13). SET-BASED over the registries: every status for the sweep, every source kind for dedupe.
 *   paths    NEONCORE_ATLAS_DIR, else ~/.neoncore/atlas; one <id>.db per map; clones under <dir>/clones/<id>
 *   rows     create → queued, with its atlas file under the atlas dir; the same source again → the same map
 *   sweep    a map left queued or mapping by a dead server is failed "interrupted"; ready/failed untouched
 *   errors   an unknown id is null; a bad status or an empty source is refused
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import db from '../src/db.ts';
import { atlasDir, atlasFileFor, clonesDir, cloneDirFor } from '../src/lib/atlas/paths.ts';
import {
  ATLAS_STATUSES, SOURCE_KINDS, AtlasError, createMap, getMap, listMaps, updateMap, deleteMapRow, sourceKey, sweepInterruptedMaps,
  type AtlasSource,
} from '../src/lib/atlas/store.ts';

const SAMPLE: Record<(typeof SOURCE_KINDS)[number], AtlasSource> = {
  path: { kind: 'path', path: '/tmp/some/repo' },
  machine: { kind: 'machine', machineId: 'box-2', path: '/home/me/repo' },
  git: { kind: 'git', gitUrl: 'https://example.com/me/repo.git' },
};

test('paths: NEONCORE_ATLAS_DIR when set, else ~/.neoncore/atlas', () => {
  const saved = process.env.NEONCORE_ATLAS_DIR;
  try {
    process.env.NEONCORE_ATLAS_DIR = '/tmp/atlas-here';
    assert.equal(atlasDir(), '/tmp/atlas-here');
    assert.equal(atlasFileFor('m1'), path.join('/tmp/atlas-here', 'm1.db'));
    assert.equal(clonesDir(), path.join('/tmp/atlas-here', 'clones'));
    assert.equal(cloneDirFor('m1'), path.join('/tmp/atlas-here', 'clones', 'm1'));
    delete process.env.NEONCORE_ATLAS_DIR;
    assert.equal(atlasDir(), path.join(os.homedir(), '.neoncore', 'atlas'));
    assert.throws(() => atlasFileFor('../escape'), /map id/);
  } finally {
    if (saved === undefined) delete process.env.NEONCORE_ATLAS_DIR; else process.env.NEONCORE_ATLAS_DIR = saved;
  }
});

test('the table exists with the planned columns', () => {
  const cols = (db.prepare(`PRAGMA table_info(atlas_maps)`).all() as { name: string }[]).map((c) => c.name);
  for (const c of ['id', 'source_json', 'source_key', 'status', 'error', 'atlas_file', 'clone_path', 'fingerprint', 'built_from', 'summary_json', 'created_at', 'updated_at']) assert.ok(cols.includes(c), c);
});

test('every source kind: create → queued with an atlas file; the same source again → the same map', () => {
  process.env.NEONCORE_ATLAS_DIR = '/tmp/atlas-rows';
  for (const kind of SOURCE_KINDS) {
    const m = createMap(SAMPLE[kind]);
    assert.equal(m.status, 'queued', kind);
    assert.deepEqual(m.source, SAMPLE[kind], kind);
    assert.equal(m.atlasFile, path.join('/tmp/atlas-rows', `${m.id}.db`), kind);
    assert.equal(createMap({ ...SAMPLE[kind] }).id, m.id, `${kind}: a second create must reuse the map`);
    assert.deepEqual(getMap(m.id), m, kind);
  }
  assert.equal(new Set(SOURCE_KINDS.map((k) => sourceKey(SAMPLE[k]))).size, SOURCE_KINDS.length, 'every kind has its own key');
  assert.equal(sourceKey({ kind: 'path', path: '/tmp/some/repo/' }), sourceKey(SAMPLE.path), 'a trailing slash is the same folder');
  assert.equal(sourceKey({ kind: 'git', gitUrl: ' https://example.com/me/repo.git ' }), sourceKey(SAMPLE.git));
  assert.notEqual(sourceKey({ kind: 'machine', machineId: 'box-3', path: '/home/me/repo' }), sourceKey(SAMPLE.machine), 'another machine is another map');
  assert.ok(listMaps().length >= SOURCE_KINDS.length);
});

test('update stores status, error, fingerprint, builtFrom and the summary; delete removes the row', () => {
  const m = createMap({ kind: 'path', path: '/tmp/update-me' });
  const summary = { summary: { files: 2, symbols: 3, connections: 4 }, cycles: [['a', 'b']], hotspots: [{ file: 'a', score: 9 }], hiddenCoupling: [{ a: 'a', b: 'c', support: 1 }], singleAuthor: ['c'] };
  const u = updateMap(m.id, { status: 'ready', fingerprint: 'fp', builtFrom: 'abc123', summary, clonePath: '/tmp/clone' })!;
  assert.equal(u.status, 'ready');
  assert.deepEqual(u.builtFrom, { commit: 'abc123' });
  assert.deepEqual(u.summary, summary.summary);
  assert.deepEqual(u.cycles, summary.cycles);
  assert.deepEqual(u.hotspots, summary.hotspots);
  assert.deepEqual(u.hiddenCoupling, summary.hiddenCoupling);
  assert.deepEqual(u.singleAuthor, summary.singleAuthor);
  assert.equal(u.clonePath, '/tmp/clone');
  assert.equal(u.fingerprint, 'fp');
  assert.equal(u.error, undefined, 'no error is no error field');
  assert.equal(updateMap(m.id, { status: 'failed', error: 'boom' })!.error, 'boom');
  assert.equal(deleteMapRow(m.id), true);
  assert.equal(getMap(m.id), null);
  assert.equal(deleteMapRow(m.id), false);
});

test('boot sweep, every status: queued and mapping → failed "interrupted"; ready and failed stay', () => {
  const byStatus = new Map<string, string>();
  for (const status of ATLAS_STATUSES) {
    const m = createMap({ kind: 'path', path: `/tmp/sweep-${status}` });
    updateMap(m.id, { status, error: status === 'failed' ? 'old reason' : '' });
    byStatus.set(status, m.id);
  }
  const swept = sweepInterruptedMaps();
  for (const status of ATLAS_STATUSES) {
    const m = getMap(byStatus.get(status)!)!;
    if (status === 'queued' || status === 'mapping') {
      assert.equal(m.status, 'failed', status);
      assert.match(m.error ?? '', /interrupted/, status);
      assert.ok(swept.includes(m.id), status);
    } else {
      assert.equal(m.status, status, status);
      assert.ok(!swept.includes(m.id), status);
      if (status === 'failed') assert.equal(m.error, 'old reason');
    }
  }
  assert.deepEqual(sweepInterruptedMaps(), [], 'a second sweep finds nothing');
});

test('errors: unknown ids are null; a bad status or an empty source is refused', () => {
  assert.equal(getMap('nope'), null);
  assert.equal(updateMap('nope', { status: 'ready' }), null);
  const m = createMap({ kind: 'path', path: '/tmp/errors' });
  assert.throws(() => updateMap(m.id, { status: 'done' as never }), AtlasError);
  assert.throws(() => createMap({ kind: 'path', path: '' }), AtlasError);
  assert.throws(() => createMap({ kind: 'path', path: 'relative/dir' }), /absolute/);
  assert.throws(() => createMap({ kind: 'machine', machineId: '', path: '/x' }), AtlasError);
  assert.throws(() => createMap({ kind: 'git', gitUrl: '' }), AtlasError);
  assert.throws(() => createMap({ kind: 'other' } as never), AtlasError);
});

// ── review P2: map changes are pushed over the socket, like the QA and Triage sections ──────────────
test('every row change emits atlas_map_updated: create, each status, and delete (removed)', async () => {
  const { installStubIO } = await import('./helpers/stub-io.ts');
  const { emissions } = installStubIO();
  const seen = () => emissions.filter((e) => e.event === 'atlas_map_updated').map((e) => e.payload as { id: string; status?: string; removed?: boolean });
  const m = createMap({ kind: 'path', path: '/tmp/emits' });
  assert.deepEqual(seen().at(-1), { ...m });
  for (const status of ATLAS_STATUSES) {
    updateMap(m.id, { status });
    assert.equal(seen().at(-1)!.status, status, `no event for ${status}`);
  }
  deleteMapRow(m.id);
  assert.deepEqual(seen().at(-1), { id: m.id, removed: true });
});
