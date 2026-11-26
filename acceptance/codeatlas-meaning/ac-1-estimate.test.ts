/**
 * AC-1 — asking to explain a map gives an estimate and starts nothing: the counts per level are the
 * map's own (the atlas is the oracle), tokens and time are positive, and no cartridge is started
 * or prompted. A cancelled estimate can never run. Confirming starts exactly one dedicated cartridge.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allItems, call, estimate, exitWhenDone, keys, makeRepo, mapRepo, runMeaning, startMeaningServer } from './helpers.ts';

exitWhenDone();
const { base, fake } = await startMeaningServer();

test('AC-1: an estimate first; nothing starts until the person confirms', async () => {
  const map = await mapRepo(base, makeRepo());
  const want = await allItems(map.atlasFile);
  const n = (l: string) => want.filter((i) => i.level === l).length;
  assert.deepEqual({ functions: n('function'), files: n('file'), folders: n('folder'), repository: n('repository') }, { functions: 4, files: 3, folders: 3, repository: 1 }, 'the practice repo');

  const e = await estimate(base, map.id);
  assert.equal(e.mapId, map.id);
  assert.deepEqual(e.items, { functions: 4, files: 3, folders: 3, repository: 1 });
  assert.deepEqual(keys(e.pending), keys(want), 'the estimate lists every item of a map with no summaries');
  assert.ok(e.estimatedTokens > 0, `estimatedTokens ${e.estimatedTokens}`);
  assert.ok(e.estimatedMinutes > 0, `estimatedMinutes ${e.estimatedMinutes}`);
  assert.equal(e.tokenCap, 1_000_000, 'the default cap');
  assert.equal(fake.spawned.length, 0, 'a cartridge was started by an estimate');
  assert.equal(fake.prompts.length, 0, 'a prompt was sent by an estimate');

  // Cancel: nothing starts, and the cancelled estimate can never run.
  const c = await call(base, 'POST', `/api/atlas/${map.id}/meaning/estimate/${e.id}/cancel`);
  assert.equal(c.status, 200, JSON.stringify(c.json));
  const late = await call(base, 'POST', `/api/atlas/${map.id}/meaning/run?wait=1`, { estimateId: e.id });
  assert.equal(late.status, 409, `running a cancelled estimate → ${late.status}`);
  const none = await call(base, 'POST', `/api/atlas/${map.id}/meaning/run?wait=1`, {});
  assert.equal(none.status, 400, `running with no estimate → ${none.status}`);
  assert.equal(fake.spawned.length, 0, 'a cartridge started without a confirmed estimate');

  // Confirm: exactly one dedicated meaning cartridge, for this map.
  const e2 = await estimate(base, map.id);
  assert.equal(fake.spawned.length, 0);
  const run = await runMeaning(base, map.id, e2.id);
  assert.equal(run.status, 'done', run.message);
  assert.equal(fake.spawned.length, 1, `confirming started ${fake.spawned.length} cartridges`);
  assert.equal(fake.spawned[0].spec.purpose, 'meaning');
  assert.equal(fake.spawned[0].spec.mapId, map.id);
  const used = await call(base, 'POST', `/api/atlas/${map.id}/meaning/run?wait=1`, { estimateId: e2.id });
  assert.equal(used.status, 409, 'an estimate runs once');
  assert.equal(fake.spawned.length, 1);
  assert.deepEqual(fake.errors, []);
});
