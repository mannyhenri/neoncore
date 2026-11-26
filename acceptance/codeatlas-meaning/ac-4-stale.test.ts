/**
 * AC-4 — after one function's body changes and the map is refreshed, exactly that function, its
 * file, its ancestor folder and the repository are stale (k = 4 on the practice repo); siblings
 * stay fresh; the next estimate lists exactly those k items; the run sends only them; then
 * nothing is stale.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, editFoo, estimate, exitWhenDone, explainAll, itemKey, keys, makeRepo, mapRepo, meaning, runMeaning, startMeaningServer, type Item } from './helpers.ts';

exitWhenDone();
const { base, fake } = await startMeaningServer();

test('AC-4: a changed function makes only it, its file, its folders and the repository stale', async () => {
  const repo = makeRepo();
  const map = await mapRepo(base, repo);
  const first = await explainAll(base, map.id);
  assert.equal(first.status, 'done', first.message);
  const all = (await meaning(base, map.id)).summaries;

  editFoo(repo);
  const r = await call(base, 'POST', `/api/atlas/${map.id}/refresh?wait=1`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.status, 'ready');
  assert.equal(fake.spawned.length, 1, 'a refresh started a meaning run');

  const want: Item[] = [
    { level: 'function', id: 'src/a.ts#foo' }, { level: 'file', id: 'src/a.ts' },
    { level: 'folder', id: 'src' }, { level: 'repository', id: '.' },
  ];
  const state = await meaning(base, map.id);
  assert.equal(state.stale, 4);
  assert.deepEqual(keys(state.staleItems), keys(want));
  assert.deepEqual(keys(state.summaries.filter((s) => s.stale)), keys(want), 'summaries marked stale');
  assert.deepEqual(keys(state.summaries), keys(all), 'stale summaries are kept, not dropped');
  for (const fresh of ['function src/a.ts#bar', 'function src/deep/d.ts#deepThing', 'file src/deep/d.ts', 'folder src/deep', 'file lib/b.ts', 'folder lib', 'function lib/b.ts#invoiceTotal']) {
    const s = state.summaries.find((x) => itemKey(x) === fresh);
    assert.ok(s, `${fresh} lost its summary`);
    assert.equal(s.stale, false, `${fresh} is stale`);
  }

  const e = await estimate(base, map.id);
  assert.deepEqual(e.items, { functions: 1, files: 1, folders: 1, repository: 1 });
  assert.deepEqual(keys(e.pending), keys(want));
  const sentBefore = fake.batches.length;
  const run = await runMeaning(base, map.id, e.id);
  assert.equal(run.status, 'done', run.message);
  assert.deepEqual(fake.errors, []);
  assert.deepEqual(keys(fake.batches.slice(sentBefore).flatMap((b) => b.items)), keys(want), 'the re-run sent other items');
  assert.equal(fake.running(), 0);
  const after = await meaning(base, map.id);
  assert.equal(after.stale, 0);
  assert.deepEqual(after.staleItems, []);
});
