/**
 * Shared by the acceptance tests of "Tokens and cost per epic, beside the score" (tokens-cost-per-epic).
 *
 * THE CONTRACT these tests pin.
 *
 * 1. On the roadmap data (lib/roadmap.ts chartOf), beside its score and NOT inside it, every epic carries
 *
 *      spend: null                         the epic is not accepted
 *           | { tokens: number             input + output + cache read + cache write of every usage row
 *                                          tied to one of its features, each row counted once
 *               costUsd: number }          those same rows priced by lib/pricing.ts totalCostUsd
 *
 *    A usage row (session_usage) is tied to a feature the way lib/goal-cost.ts featureCostUsd ties it:
 *    recorded by the cartridge of a step of one of the feature's runs, or of a request of its pilot,
 *    while that work was in flight (to its end plus the same 90-second grace).
 *
 * 2. The delivery reading (lib/delivery-score.ts deliveryReading, and the chart's deliveryScore)
 *    carries, beside what it has today,
 *
 *      untiedTokens: number                the tokens of the usage rows of the project's cartridges
 *                                          (the agents lib/goal-cost.ts projectTotalCostUsd reads)
 *                                          recorded inside the period, both days included (UTC), that
 *                                          no feature's work window holds
 *
 * The epics are made the way the delivery score's tests make them (./delivery-score.ts): real records,
 * the clock of the process set, no test waits. The work windows are requests of the feature's pilot.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import db from '../../src/db.ts';
import { chartOf } from '../../src/lib/roadmap.ts';
import { totalCostUsd, type UsageRow } from '../../src/lib/pricing.ts';
import { at, world, epic, accept, accepted, after, reading, chartReading, scoreOf, medianOf, finite, type World, type Period } from './delivery-score.ts';

export { at, world, epic, accept, accepted, after, reading, chartReading, scoreOf, medianOf, finite, type World, type Period };

export const MODEL = 'claude-sonnet-4-5';
export interface Spend { tokens: number; costUsd: number }

/** The project's own cartridge, the one its features' work runs on. */
export const cartridgeOf = (w: World): string => w.projectId.replace('ec-p-', 'ec-cart-');

/** The features of an epic, in the order the roadmap lists them. */
export function featuresOf(w: World, epicId: string): string[] {
  const e = chartOf(w.projectId)!.epics.find((x) => x.id === epicId);
  assert.ok(e, 'the epic is on the roadmap');
  return e.features.map((f) => f.id);
}

/** A request of the feature's pilot, put to the project's cartridge from `from` to `to`: a work window. */
export function work(w: World, goalId: string, from: string, to: string): void {
  const pilot = db.prepare('SELECT id FROM goal_pilots WHERE goal_id = ?').get(goalId) as { id: string } | undefined;
  assert.ok(pilot, 'the feature has a pilot');
  db.prepare(`INSERT INTO goal_pilot_requests (id, pilot_id, kind, round, status, agent_id, created_at, dispatched_at, completed_at) VALUES (?, ?, 'tests', 0, 'ready', ?, ?, ?, ?)`)
    .run(randomUUID(), pilot.id, cartridgeOf(w), from, from, to);
}

/**
 * One usage row of `tokens` tokens recorded by `agentId` at `iso`, split over the four kinds:
 * 40% input, 10% output, 30% cache read, 20% cache write. Returns the row, for its price.
 */
export function usage(agentId: string, iso: string, tokens: number): UsageRow {
  const row = {
    input_tokens: tokens * 0.4, output_tokens: tokens * 0.1, cache_read_tokens: tokens * 0.3, cache_creation_tokens: tokens * 0.2, model: MODEL, speed: '',
  };
  db.prepare(`INSERT INTO session_usage (id, session_id, agent_id, input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, model, speed, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(randomUUID(), `s-${agentId}`, agentId, row.input_tokens, row.output_tokens, row.cache_read_tokens, row.cache_creation_tokens, row.model, row.speed, new Date(iso).toISOString());
  return row;
}
/** The price of rows, as lib/pricing.ts gives it. */
export const priceOf = (rows: UsageRow[]): number => totalCostUsd(rows);

/**
 * The epic "Reports": outcome written 2026-11-01, 3 features all first-time, accepted 4 days later.
 * On 2026-11-02 its features' work windows hold 1,000,000, 2,000,000 and 3,000,000 tokens (the third in
 * two rows). Returns the epic, its features and the rows tied to it.
 */
export function reportsEpic(w: World): { epicId: string; features: string[]; rows: UsageRow[] } {
  const epicId = accepted(w, 'Reports', '2026-11-01T00:00:00Z', 4, 3, 3);
  const features = featuresOf(w, epicId);
  assert.equal(features.length, 3, 'the epic has 3 features');
  const c = cartridgeOf(w);
  work(w, features[0], '2026-11-02T10:00:00.000Z', '2026-11-02T11:00:00.000Z');
  work(w, features[1], '2026-11-02T12:00:00.000Z', '2026-11-02T13:00:00.000Z');
  work(w, features[2], '2026-11-02T14:00:00.000Z', '2026-11-02T16:00:00.000Z');
  const rows = [
    usage(c, '2026-11-02T10:30:00.000Z', 1_000_000),
    usage(c, '2026-11-02T12:30:00.000Z', 2_000_000),
    usage(c, '2026-11-02T14:30:00.000Z', 1_000_000),
    usage(c, '2026-11-02T15:30:00.000Z', 2_000_000),
  ];
  return { epicId, features, rows };
}

/** The spend of one epic, as the roadmap data carries it: null when it has none. */
export function spendOf(projectId: string, epicId: string): Spend | null {
  const e = chartOf(projectId)!.epics.find((x) => x.id === epicId) as unknown as { spend?: Spend | null; score?: Record<string, unknown> | null } | undefined;
  assert.ok(e, 'the epic is on the roadmap');
  assert.notEqual(e.spend, undefined, 'the roadmap data carries spend for the epic');
  if (e.score) {
    for (const k of Object.keys(e.score)) assert.ok(!/token|cost|spend/i.test(k), `the score holds no tokens or cost (found ${k})`);
  }
  return e.spend ? { tokens: e.spend.tokens, costUsd: e.spend.costUsd } : null;
}

/** The untied tokens of a reading of the project; no period = the default one. */
export async function untiedOf(projectId: string, period?: Period): Promise<number> {
  const r = (await reading(projectId, period)) as unknown as { untiedTokens?: number };
  assert.equal(typeof r.untiedTokens, 'number', 'the delivery reading carries untiedTokens');
  return r.untiedTokens!;
}
/** The untied tokens of the reading the roadmap data carries. */
export function chartUntiedOf(projectId: string): number {
  const r = chartReading(projectId) as unknown as { untiedTokens?: number };
  assert.equal(typeof r.untiedTokens, 'number', "the roadmap data's deliveryScore carries untiedTokens");
  return r.untiedTokens!;
}
