/**
 * AC-3 — every impact result carries a risk score 0..100, a Low / Medium / High band and the
 * breakdown of what raised it. With no coverage file: fan-in, blast radius, complexity, churn and
 * authors, coverage 'unknown', and the summary says "coverage unknown". With an lcov file in the
 * repo: a coverage entry too — and c() left uncovered scores higher than c() fully covered, all else
 * the same. The coverage file is read, never produced: no test command runs, the repo is unchanged.
 *
 *   node --import tsx --test acceptance/codeatlas-impact/ac-3-risk.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { C, exitWhenDone, impactOf, makeRepo, mapRepo, snapshot, startImpactServer, type ImpactResult } from './helpers.ts';

exitWhenDone();

const BASE_FACTORS = ['authors', 'blastRadius', 'churn', 'complexity', 'fanIn'];

function wellFormed(label: string, r: ImpactResult) {
  assert.ok(Number.isInteger(r.risk.score) && r.risk.score >= 0 && r.risk.score <= 100, `${label}: score ${r.risk.score}`);
  assert.ok(['Low', 'Medium', 'High'].includes(r.risk.band), `${label}: band ${r.risk.band}`);
  for (const b of r.risk.breakdown) {
    assert.ok(Number.isFinite(b.points) && b.points >= 0, `${label}: ${b.factor} points ${b.points}`);
    assert.equal(typeof b.detail, 'string');
  }
  const factors = r.risk.breakdown.map((b) => b.factor);
  assert.equal(new Set(factors).size, factors.length, `${label}: one entry per factor ${JSON.stringify(factors)}`);
}

test('AC-3: a risk score with its band and reasons; coverage only from a file the repo has', async () => {
  const { base, close } = await startImpactServer();
  try {
    const results: Record<string, ImpactResult> = {};
    for (const coverage of ['none', 'uncovered', 'covered'] as const) {
      const repo = makeRepo({ coverage });
      const map = await mapRepo(base, repo);
      const before = snapshot(repo);
      results[coverage] = await impactOf(base, map.id, { symbol: C });
      assert.deepEqual(snapshot(repo), before, `${coverage}: the impact query changed the repo`);
      assert.equal(fs.existsSync(path.join(repo, 'TESTS-RAN')), false, `${coverage}: the repo's tests were run`);
      wellFormed(coverage, results[coverage]);
    }

    const none = results.none.risk;
    assert.deepEqual(none.breakdown.map((b) => b.factor).sort(), BASE_FACTORS, 'without a coverage file: structure and history only');
    assert.equal(none.coverage, 'unknown');
    assert.match(none.summary, /coverage unknown/i);

    for (const k of ['uncovered', 'covered'] as const) {
      const risk = results[k].risk;
      assert.equal(risk.coverage, 'known', `${k}: the lcov file was not read`);
      assert.deepEqual(risk.breakdown.map((b) => b.factor).sort(), [...BASE_FACTORS, 'coverage'].sort(), `${k}: breakdown`);
      assert.doesNotMatch(risk.summary, /coverage unknown/i);
    }
    assert.ok(results.uncovered.risk.score > results.covered.risk.score,
      `uncovered c() must score higher than covered c(): ${results.uncovered.risk.score} vs ${results.covered.risk.score}`);
    const cov = (r: ImpactResult) => r.risk.breakdown.find((b) => b.factor === 'coverage')!.points;
    assert.ok(cov(results.uncovered) > cov(results.covered), 'the coverage factor is what raised it');
  } finally {
    await close();
  }
});
