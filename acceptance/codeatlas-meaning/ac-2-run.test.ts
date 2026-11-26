/**
 * AC-2 — a confirmed run leaves a summary (purpose, inputs and outputs, side effects, surprises)
 * on every function, file, folder and the repository — exactly what the cartridge submitted —
 * built bottom-up in batches (a parent's prompt quotes its children's summaries), and its one
 * cartridge is stopped afterwards.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allItems, defaultSummary, exitWhenDone, explainAll, itemKey, keys, makeRepo, mapRepo, meaning, startMeaningServer, type Item } from './helpers.ts';

exitWhenDone();
const { base, fake } = await startMeaningServer();

test('AC-2: every item is summarized, bottom-up, and the cartridge is stopped', async () => {
  const map = await mapRepo(base, makeRepo());
  const want = await allItems(map.atlasFile);
  const run = await explainAll(base, map.id);
  assert.deepEqual(fake.errors, []);
  assert.equal(run.status, 'done', run.message);
  assert.equal(run.itemsTotal, want.length);
  assert.equal(run.itemsDone, want.length);
  assert.equal(run.itemsLeft, 0);
  assert.equal(fake.spawned.length, 1);
  assert.equal(fake.running(), 0, 'the run left its cartridge running');

  // Every item, exactly once across the batches, and nothing else.
  const sent = fake.batches.flatMap((b) => b.items);
  assert.deepEqual(keys(sent), keys(want), 'the items sent to the cartridge');
  assert.ok(fake.batches.length < want.length, `${fake.batches.length} prompts for ${want.length} items: batches must hold several items`);

  // Stored: exactly what was submitted, fresh.
  const state = await meaning(base, map.id);
  assert.deepEqual(keys(state.summaries), keys(want), 'the stored summaries');
  for (const s of state.summaries) {
    const d = defaultSummary(s);
    assert.deepEqual({ purpose: s.purpose, inputsOutputs: s.inputsOutputs, sideEffects: s.sideEffects, surprises: s.surprises },
      { purpose: d.purpose, inputsOutputs: d.inputsOutputs, sideEffects: d.sideEffects, surprises: d.surprises }, itemKey(s));
    assert.equal(s.stale, false, `${itemKey(s)} is stale`);
  }
  assert.equal(state.stale, 0);

  // Bottom-up: a function rides with its file; a parent comes after its children and quotes them.
  const batchOf = new Map<string, number>();
  fake.batches.forEach((b, i) => b.items.forEach((it) => batchOf.set(itemKey(it), i)));
  const children = (parent: Item): Item[] => {
    if (parent.level === 'function' || parent.level === 'file') return [];
    const dirOf = (id: string) => (id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : '.');
    return want.filter((c) => (c.level === 'file' || c.level === 'folder') && dirOf(c.id) === parent.id);
  };
  for (const it of want) {
    if (it.level === 'function') {
      assert.equal(batchOf.get(itemKey(it)), batchOf.get(`file ${it.id.split('#')[0]}`), `${it.id} is not in its file's batch`);
      continue;
    }
    const kids = children(it);
    if (it.level === 'folder' || it.level === 'repository') assert.ok(kids.length > 0, `${itemKey(it)} has no children`);
    const prompt = fake.batches[batchOf.get(itemKey(it))!].prompt;
    for (const k of kids) {
      assert.ok(batchOf.get(itemKey(k))! < batchOf.get(itemKey(it))!, `${itemKey(it)} was sent before its child ${itemKey(k)}`);
      assert.ok(prompt.includes(defaultSummary(k).purpose), `the prompt for ${itemKey(it)} does not quote ${itemKey(k)}'s summary`);
    }
  }
  assert.equal(batchOf.get('repository .'), fake.batches.length - 1, 'the repository is summarized last');
});
