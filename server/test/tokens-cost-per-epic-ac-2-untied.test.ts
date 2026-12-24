/**
 * AC-2 — When usage of the project's cartridges cannot be tied to a feature, the system shall leave it
 * out of every epic and show how much was left out on the delivery score line for its period.
 * (The line: dashboard/src/acceptance/tokens-cost-per-epic/ac-2-line-untied.test.tsx)
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/tokens-cost-per-epic-ac-2-untied.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, world, reportsEpic, usage, cartridgeOf, spendOf, untiedOf, chartUntiedOf } from './helpers/tokens-cost-per-epic.ts';

test('AC-2 · 400,000 tokens outside every work window: the epic still reads 6,000,000, the reading leaves 400,000 out', async () => {
  const w = world();
  const { epicId } = reportsEpic(w);
  const c = cartridgeOf(w);
  usage(c, '2026-11-03T09:00:00.000Z', 250_000);
  usage(c, '2026-11-04T09:00:00.000Z', 150_000);
  // Another project's cartridge: not this project's usage at all.
  const other = world();
  usage(cartridgeOf(other), '2026-11-03T09:00:00.000Z', 900_000);
  at('2026-11-10T00:00:00Z');

  assert.equal(spendOf(w.projectId, epicId)!.tokens, 6_000_000, 'the untied usage is in no epic');
  assert.equal(await untiedOf(w.projectId), 400_000, 'the default period (the last 30 days) leaves 400,000 out');
  assert.equal(chartUntiedOf(w.projectId), 400_000, 'the roadmap data carries the same figure');
});

test('AC-2 · the figure follows the period: 2026-11-04 alone → 150,000; 2026-11-05 to 2026-11-10 → 0', async () => {
  const w = world();
  reportsEpic(w);
  const c = cartridgeOf(w);
  usage(c, '2026-11-03T09:00:00.000Z', 250_000);
  usage(c, '2026-11-04T09:00:00.000Z', 150_000);
  at('2026-11-10T00:00:00Z');

  assert.equal(await untiedOf(w.projectId, { from: '2026-11-01', to: '2026-11-10' }), 400_000);
  assert.equal(await untiedOf(w.projectId, { from: '2026-11-04', to: '2026-11-04' }), 150_000, 'both days of the period included');
  assert.equal(await untiedOf(w.projectId, { from: '2026-11-05', to: '2026-11-10' }), 0, 'a period that holds none of it');
});
