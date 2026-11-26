/**
 * AC-5 — the per-run token cap. Two identical repos: the first, uncapped, shows how the run is
 * batched; the second runs with the cap set between its first batch and its first two. It sends
 * the first batch only, stops ('stopped', 'cap') without passing the cap, reports "<n> items left",
 * keeps what was done, stops its cartridge, and the next estimate covers exactly the n left.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allItems, estimate, exitWhenDone, explainAll, keys, makeRepo, mapRepo, meaning, repoDataChars, runMeaning, setTokenCap, startMeaningServer } from './helpers.ts';

exitWhenDone();
const { base, fake } = await startMeaningServer();

test('AC-5: the run stops at the token cap and keeps what it did', async () => {
  // Uncapped: how the practice repo is batched.
  const a = await mapRepo(base, makeRepo());
  const full = await explainAll(base, a.id);
  assert.equal(full.status, 'done', full.message);
  assert.deepEqual(fake.errors, []);
  const batchesA = [...fake.batches];
  assert.ok(batchesA.length >= 2, `a bottom-up run needs at least 2 batches (got ${batchesA.length})`);
  for (const b of batchesA) {
    assert.ok(Number.isInteger(b.tokens) && b.tokens > 0, `batch tokens ${b.tokens}`);
    assert.ok(b.tokens >= Math.ceil(repoDataChars(b.prompt) / 4), `batch counts ${b.tokens} tokens for ${repoDataChars(b.prompt)} chars of repo data`);
  }
  assert.equal(full.tokensUsed, batchesA.reduce((s, b) => s + b.tokens, 0), 'tokensUsed is the sum of the batches sent');

  // Capped: room for the first batch, not the second.
  const cap = batchesA[0].tokens + Math.floor(batchesA[1].tokens / 2);
  await setTokenCap(base, cap);
  const b = await mapRepo(base, makeRepo());
  const want = await allItems(b.atlasFile);
  const e = await estimate(base, b.id);
  assert.equal(e.tokenCap, cap);
  const spawnedBefore = fake.spawned.length;
  const run = await runMeaning(base, b.id, e.id);
  assert.deepEqual(fake.errors, []);
  const batchesB = fake.batches.filter((x) => x.runId === run.id);
  assert.equal(run.status, 'stopped');
  assert.equal(run.stopReason, 'cap');
  assert.equal(batchesB.length, 1, `${batchesB.length} batches sent under a cap that fits one`);
  assert.ok(run.tokensUsed <= cap, `tokensUsed ${run.tokensUsed} > cap ${cap}`);
  assert.equal(run.tokensUsed, batchesB[0].tokens);

  const done = batchesB[0].items;
  const left = want.length - done.length;
  assert.ok(left > 0);
  assert.equal(run.itemsDone, done.length);
  assert.equal(run.itemsLeft, left);
  assert.match(run.message, new RegExp(`\\b${left} items left\\b`));
  assert.equal(fake.spawned.length, spawnedBefore + 1);
  assert.equal(fake.running(), 0, 'the capped run left its cartridge running');

  const state = await meaning(base, b.id);
  assert.deepEqual(keys(state.summaries), keys(done), 'what was done is kept, nothing else');
  const next = await estimate(base, b.id);
  const doneKeys = new Set(keys(done));
  assert.deepEqual(keys(next.pending), keys(want).filter((k) => !doneKeys.has(k)));
  const n = next.items;
  assert.equal(n.functions + n.files + n.folders + n.repository, left);
});
