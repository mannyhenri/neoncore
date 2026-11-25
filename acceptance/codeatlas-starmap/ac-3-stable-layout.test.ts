/**
 * AC-3 — a star keeps its place. The server owns the positions (contract.ts): the same map gives
 * the same (x, y) on every request and from a restarted server process; a re-map after a small
 * change keeps every existing star where it was and puts the new file inside its folder's system
 * without overlapping any star; a deleted file's star goes and no other star moves.
 * (The browser tests check that the Atlas draws exactly the server's positions.)
 */
import '../codeatlas-map/setup-env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, call, commitAll, exitWhenDone, generateFixtures, mapVia, startAtlasServer, tmp } from '../codeatlas-map/helpers.ts';
import type { StarmapPayload } from './contract.ts';

exitWhenDone();
const { base } = await startAtlasServer();

const starmap = async (id: string): Promise<StarmapPayload> => {
  const r = await call(base, 'GET', `/api/atlas/${id}/starmap`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
};
const where = (p: StarmapPayload) => Object.fromEntries(p.files.map((f) => [f.path, { x: f.x, y: f.y }]));

/** The same request, answered by a NEW server process over the same NeonCore database and atlas dir. */
function starmapFromRestartedServer(id: string): StarmapPayload {
  const script = `
    const { installStubIO } = await import(${JSON.stringify(path.join(ROOT, 'server/test/helpers/stub-io.ts'))});
    installStubIO();
    const express = (await import('express')).default;
    const router = (await import(${JSON.stringify(path.join(ROOT, 'server/src/routes/atlas.ts'))})).default;
    const app = express(); app.use('/api/atlas', router);
    const server = app.listen(0, '127.0.0.1', async () => {
      const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/atlas/${id}/starmap');
      // Exit only once the write has flushed: on macOS a pipe write over 8 KB completes later, and exiting at once cuts it off.
      process.stdout.write('\\n@@' + res.status + '@@' + (await res.text()), () => process.exit(0));
    });`;
  const out = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { cwd: ROOT, env: process.env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120_000 });
  const m = out.match(/@@(\d+)@@([\s\S]*)$/);
  assert.ok(m, `no answer from the restarted server: ${out.slice(-500)}`);
  assert.equal(m![1], '200', m![2].slice(0, 500));
  return JSON.parse(m![2]);
}

test('AC-3: every star keeps its place across visits, restarts and re-maps', async () => {
  const { ts } = generateFixtures(tmp('fixtures'));
  const { map } = await mapVia(base, { path: ts });
  assert.equal(map.status, 'ready', `map failed: ${map.error ?? ''}`);

  const first = await starmap(map.id);
  const pos0 = where(first);
  assert.equal(Object.keys(pos0).length, first.files.length);
  assert.deepEqual(where(await starmap(map.id)), pos0, 'opened again: positions changed');
  assert.deepEqual(where(starmapFromRestartedServer(map.id)), pos0, 'after a server restart: positions changed');
  const systems0 = Object.fromEntries(first.systems.map((s) => [s.path, { x: s.x, y: s.y }]));

  // A small change: one file added in src/, one file edited.
  fs.writeFileSync(path.join(ts, 'src/new.ts'), 'export function brandNew(): number { return 42; }\n');
  fs.appendFileSync(path.join(ts, 'src/orders.ts'), '\nexport function ordersCount(): number { return 0; }\n');
  commitAll(ts, 'add new.ts, edit orders.ts');
  const re = await call(base, 'POST', `/api/atlas/${map.id}/refresh?wait=1`);
  assert.equal(re.json.status, 'ready', `re-map failed: ${re.json.error ?? ''}`);
  const second = await starmap(map.id);
  const pos1 = where(second);
  for (const [file, at] of Object.entries(pos0)) assert.deepEqual(pos1[file], at, `${file} moved after a re-map`);
  for (const s of second.systems.filter((x) => systems0[x.path])) assert.deepEqual({ x: s.x, y: s.y }, systems0[s.path], `system ${s.path} moved`);
  const added = second.files.find((f) => f.path === 'src/new.ts');
  assert.ok(added, 'src/new.ts has no star');
  const src = second.systems.find((s) => s.path === 'src')!;
  assert.ok(Math.hypot(added.x - src.x, added.y - src.y) + added.r <= src.r + 1e-6, 'src/new.ts is not inside the src system');
  for (const f of second.files) {
    if (f.path === added.path) continue;
    const gap = Math.hypot(added.x - f.x, added.y - f.y) - (added.r + f.r);
    assert.ok(gap >= -1e-6, `src/new.ts overlaps ${f.path} by ${-gap}`);
  }

  // A deleted file: its star goes, no other star moves.
  fs.rmSync(path.join(ts, 'src/dynamic.ts'));
  commitAll(ts, 'delete dynamic.ts');
  const re2 = await call(base, 'POST', `/api/atlas/${map.id}/refresh?wait=1`);
  assert.equal(re2.json.status, 'ready', `re-map failed: ${re2.json.error ?? ''}`);
  const pos2 = where(await starmap(map.id));
  assert.equal(pos2['src/dynamic.ts'], undefined, 'the deleted file still has a star');
  for (const [file, at] of Object.entries(pos1)) if (file !== 'src/dynamic.ts') assert.deepEqual(pos2[file], at, `${file} moved after a file was deleted`);
  assert.equal(Object.keys(pos2).length, Object.keys(pos1).length - 1);
});
