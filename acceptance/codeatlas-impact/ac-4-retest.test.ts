/**
 * AC-4 — what to retest after a change to c(): test/a.test.ts, because it reaches a() (affected)
 * through the graph, and test/hist.test.ts, because it co-changes with c's file in history — each
 * labelled with why. test/d.test.ts reaches only d() and is not listed. Nothing else is.
 *
 *   node --import tsx --test acceptance/codeatlas-impact/ac-4-retest.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { C, D, exitWhenDone, impactOf, makeRepo, mapRepo, startImpactServer } from './helpers.ts';

exitWhenDone();

const listed = (r: { retest: { file: string; why: string }[] }) => r.retest.map((x) => `${x.file}:${x.why}`).sort();

test('AC-4: retest the graph-reached test and the history co-change test, each with its reason', async () => {
  const { base, close } = await startImpactServer();
  try {
    const repo = makeRepo();
    const map = await mapRepo(base, repo);

    const r = await impactOf(base, map.id, { symbol: C });
    assert.deepEqual(listed(r), ['test/a.test.ts:graph', 'test/hist.test.ts:history'], `retest: ${JSON.stringify(r.retest)}`);
    assert.equal(new Set(r.retest.map((x) => x.file)).size, r.retest.length, 'one entry per test file');

    // The other way round: a change to d() is retested by d's test, through the graph — and
    // not by a.test.ts or hist.test.ts, which have nothing to do with d.
    const d = await impactOf(base, map.id, { symbol: D });
    assert.deepEqual(listed(d), ['test/d.test.ts:graph'], `retest for d(): ${JSON.stringify(d.retest)}`);
  } finally {
    await close();
  }
});
