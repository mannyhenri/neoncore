/**
 * T6 — the impact routes (docs/codeatlas-impact/plan.md D1, D8).
 *   POST /api/atlas/:id/impact   one change input → ImpactResult
 *   POST /api/atlas/impact       {repoPath | mapId} + one change input → ImpactResult, mapping first
 * Refused, SET-BASED: no input, two inputs, an id not in the map, a bad range → 400; a pasted diff over
 * 5 MB → 413; an unknown map → 404. Mapping first: a repo with no map is mapped ONCE even when two
 * calls race; past the wait the answer is 503 "still mapping", and the next call answers. Both routes
 * give the same result for the same map and change; the answer carries the map it came from.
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

process.env.NEONCORE_ATLAS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-impact-'));
installStubIO();
const { default: router } = await import('../src/routes/atlas.ts');
const { setImpactMapWait } = await import('../src/lib/atlas/impact.ts');
const app = express();
app.use(express.json({ limit: '50mb' }));
app.use('/api/atlas', router);
const server = await new Promise<import('node:http').Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => new Promise<void>((r) => server.close(() => r())));

async function call(method: string, url: string, body?: unknown) {
  const res = await fetch(base + url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const t = await res.text();
  let json: any = null; try { json = t ? JSON.parse(t) : null; } catch { json = t; }
  return { status: res.status, json };
}
function repo(): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'impact-route-repo-')));
  const files: Record<string, string> = {
    'src/c.ts': 'export function c(x: number): number {\n  return x * 2;\n}\n',
    'src/b.ts': "import { c } from './c';\n\nexport function b(x: number): number {\n  return c(x) + 1;\n}\n",
  };
  for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); }
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t' };
  for (const args of [['-c', 'init.defaultBranch=main', 'init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'init']]) execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: d, env });
  return d;
}
const mapped = async () => { const r = await call('POST', '/api/atlas?wait=1', { path: repo() }); assert.equal(r.json.status, 'ready'); return r.json as { id: string; source: { path: string }; updatedAt: string; builtFrom: { commit: string } }; };

test('both routes: the same result, the map it came from, and the blast radius', async () => {
  const map = await mapped();
  const byId = await call('POST', `/api/atlas/${map.id}/impact`, { symbol: 'src/c.ts#c' });
  assert.equal(byId.status, 200, JSON.stringify(byId.json));
  assert.deepEqual(byId.json.affected.map((a: { id: string; distance: number }) => [a.id, a.distance]), [['src/b.ts#b', 1]]);
  assert.deepEqual(byId.json.map, { id: map.id, madeAt: map.updatedAt, commit: map.builtFrom.commit });
  for (const body of [{ repoPath: map.source.path, symbol: 'src/c.ts#c' }, { mapId: map.id, symbol: 'src/c.ts#c' }]) {
    const r = await call('POST', '/api/atlas/impact', body);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json, byId.json, `${Object.keys(body)[0]}: differs from the map route`);
  }
});

test('refused: every bad input is 400, an oversized diff 413, an unknown map 404', async () => {
  const map = await mapped();
  const BAD: unknown[] = [
    {}, { symbol: 'src/c.ts#c', file: 'src/c.ts' }, { symbol: 'src/c.ts#nope' }, { file: 'src/nope.ts' },
    { range: '--output=/tmp/x...main' }, { range: 'main' }, { diff: '' }, { workingTree: 'yes' },
  ];
  for (const body of BAD) {
    const r = await call('POST', `/api/atlas/${map.id}/impact`, body);
    assert.equal(r.status, 400, `${JSON.stringify(body)} → ${r.status} ${JSON.stringify(r.json)}`);
    assert.equal(typeof r.json.error, 'string');
  }
  const big = await call('POST', `/api/atlas/${map.id}/impact`, { diff: 'x'.repeat(5 * 1024 * 1024 + 1) });
  assert.equal(big.status, 413);
  assert.equal((await call('POST', '/api/atlas/no-such-map/impact', { symbol: 'x' })).status, 404);
  assert.equal((await call('POST', '/api/atlas/impact', { mapId: 'no-such-map', symbol: 'x' })).status, 404);
  assert.equal((await call('POST', '/api/atlas/impact', { symbol: 'x' })).status, 400, 'no repoPath or mapId');
});

test('mapping first: one map for racing first calls; past the wait 503, then the answer', async () => {
  const r1 = repo();
  const [a, b] = await Promise.all([
    call('POST', '/api/atlas/impact', { repoPath: r1, symbol: 'src/c.ts#c' }),
    call('POST', '/api/atlas/impact', { repoPath: r1, file: 'src/c.ts' }),
  ]);
  assert.equal(a.status, 200, JSON.stringify(a.json));
  assert.equal(b.status, 200, JSON.stringify(b.json));
  assert.equal(a.json.map.id, b.json.map.id);
  const maps = (await call('GET', '/api/atlas')).json as { id: string; source: { path?: string } }[];
  assert.equal(maps.filter((m) => m.source.path === r1).length, 1, 'mapped once');

  const r2 = repo();
  setImpactMapWait(1);
  try {
    const slow = await call('POST', '/api/atlas/impact', { repoPath: r2, symbol: 'src/c.ts#c' });
    assert.equal(slow.status, 503, JSON.stringify(slow.json));
    assert.match(slow.json.error, /still mapping/i);
  } finally {
    setImpactMapWait(null);
  }
  const later = await call('POST', '/api/atlas/impact', { repoPath: r2, symbol: 'src/c.ts#c' });
  assert.equal(later.status, 200, JSON.stringify(later.json));
});
