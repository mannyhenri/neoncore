/**
 * AC-1 — When an accepted epic is read, the system shall give the tokens and cost of all its features
 * together, beside its score and not inside it.
 * (The card: dashboard/src/acceptance/tokens-cost-per-epic/ac-1-card-spend.test.tsx)
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/tokens-cost-per-epic-ac-1-epic.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, world, epic, accepted, reportsEpic, featuresOf, work, usage, priceOf, cartridgeOf, spendOf, scoreOf, finite } from './helpers/tokens-cost-per-epic.ts';

const close = (actual: number, expected: number, what: string): void => {
  assert.ok(Math.abs(actual - expected) < 1e-6, `${what}: expected ${expected}, got ${actual}`);
};

test('AC-1 · 3 features at 1M, 2M and 3M tokens: the accepted epic reads 6,000,000 tokens and the price of those rows, beside its score', () => {
  const w = world();
  const { epicId, rows } = reportsEpic(w);
  at('2026-11-10T00:00:00Z');
  const spend = spendOf(w.projectId, epicId);
  assert.ok(spend, 'an accepted epic has its spend');
  assert.equal(spend.tokens, 6_000_000);
  close(spend.costUsd, priceOf(rows), 'the cost is the pricing of the same rows');
  assert.ok(spend.costUsd > 0, 'the rows have a price');
  assert.deepEqual(scoreOf(w.projectId, epicId), finite(4), 'the score is still its own: 4 days, all first-time');
});

test('AC-1 · a usage row inside two features\' windows counts once: 1M + 1M shared + 1M → 3,000,000', () => {
  const w = world();
  const epicId = accepted(w, 'Overlap', '2026-11-01T00:00:00Z', 4, 2, 2);
  const [a, b] = featuresOf(w, epicId);
  work(w, a, '2026-11-02T10:00:00.000Z', '2026-11-02T12:00:00.000Z');
  work(w, b, '2026-11-02T11:00:00.000Z', '2026-11-02T13:00:00.000Z');
  const c = cartridgeOf(w);
  const rows = [
    usage(c, '2026-11-02T10:30:00.000Z', 1_000_000),
    usage(c, '2026-11-02T11:30:00.000Z', 1_000_000),
    usage(c, '2026-11-02T12:30:00.000Z', 1_000_000),
  ];
  at('2026-11-10T00:00:00Z');
  const spend = spendOf(w.projectId, epicId);
  assert.ok(spend);
  assert.equal(spend.tokens, 3_000_000, 'the shared row is not counted twice');
  close(spend.costUsd, priceOf(rows), 'the cost of the three rows, once each');
});

test('AC-1 · an epic not yet accepted shows no tokens, even with usage on its features', () => {
  const w = world();
  const { epicId } = reportsEpic(w);
  const later = epic(w, 'Later', '2026-11-03T00:00:00Z', 1, 1);
  const [f] = featuresOf(w, later);
  work(w, f, '2026-11-04T10:00:00.000Z', '2026-11-04T11:00:00.000Z');
  usage(cartridgeOf(w), '2026-11-04T10:30:00.000Z', 500_000);
  at('2026-11-10T00:00:00Z');
  assert.equal(spendOf(w.projectId, later), null, 'not accepted: no spend');
  assert.equal(spendOf(w.projectId, epicId)!.tokens, 6_000_000, "the other epic's usage stays out of the accepted one");
});
