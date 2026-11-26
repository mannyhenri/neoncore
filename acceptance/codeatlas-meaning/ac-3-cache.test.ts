/**
 * AC-3 — unchanged code is never summarized again: after a full run, and after refreshing the
 * unchanged map, the estimate is 0 at every level, and confirming it starts no cartridge, sends no
 * prompt and leaves every stored summary exactly as it was.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, estimate, exitWhenDone, explainAll, makeRepo, mapRepo, meaning, runMeaning, startMeaningServer } from './helpers.ts';

exitWhenDone();
const { base, fake } = await startMeaningServer();

test('AC-3: a second run on unchanged code re-summarizes nothing', async () => {
  const map = await mapRepo(base, makeRepo());
  const first = await explainAll(base, map.id);
  assert.equal(first.status, 'done', first.message);
  assert.deepEqual(fake.errors, []);
  const before = await meaning(base, map.id);
  assert.ok(before.summaries.length > 0, 'the first run stored nothing');
  const spawned = fake.spawned.length; const prompts = fake.prompts.length;

  for (const step of ['as it is', 'after a refresh of the unchanged repo']) {
    if (step !== 'as it is') {
      const r = await call(base, 'POST', `/api/atlas/${map.id}/refresh?wait=1`);
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.equal(r.json.status, 'ready');
    }
    const e = await estimate(base, map.id);
    assert.deepEqual(e.items, { functions: 0, files: 0, folders: 0, repository: 0 }, step);
    assert.deepEqual(e.pending, [], step);
    const run = await runMeaning(base, map.id, e.id);
    assert.equal(run.status, 'done', `${step}: ${run.message}`);
    assert.equal(run.itemsTotal, 0, step);
    assert.equal(fake.spawned.length, spawned, `${step}: a cartridge was started`);
    assert.equal(fake.prompts.length, prompts, `${step}: a prompt was sent`);
    assert.deepEqual(await meaning(base, map.id), before, `${step}: the stored meaning changed`);
  }
});
