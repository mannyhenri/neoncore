/**
 * AC-6 — When the score is recomputed from the exported epic rows, it shall equal the figure shown.
 * (The line's "Download CSV": dashboard/src/acceptance/delivery-score/ac-6-line-download.test.tsx)
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/delivery-score-ac-6-export.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, world, accepted, reading, csv, scoreOf, medianOf, CSV_HEADER, ALL_SENT_BACK } from './helpers/delivery-score.ts';

const DECEMBER = { from: '2026-12-01', to: '2026-12-31' };
const round1 = (n: number): number => Math.round(n * 10) / 10;
/** The score of a row, counted again from its own cells; Infinity when none of its features was first-time. */
const recount = (row: Record<string, string>): number => {
  const first = Number(row['first-time count']);
  return first === 0 ? Infinity : round1(Number(row.days) / (first / Number(row['feature count'])));
};
/** The median as the brief counts it: the middle one, or the mean of the two middle ones. */
const median = (scores: number[]): number => {
  const s = [...scores].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : round1((s[mid - 1] + s[mid]) / 2);
};

test('AC-6 · a period with 3 accepted epics: the header, 3 rows, and each row recounts to its score, the card\'s score and the median shown (6, 9, 15 → 9)', async () => {
  const w = world();
  accepted(w, 'Outside', '2026-11-10T00:00:00Z', 10, 1, 4);              // accepted 2026-11-20
  const six = accepted(w, 'Six', '2026-12-01T00:00:00Z', 3, 1, 2);         // accepted 2026-12-04
  const nine = accepted(w, 'Nine', '2026-12-02T00:00:00Z', 6, 2, 3);       // accepted 2026-12-08
  const fifteen = accepted(w, 'Fifteen', '2026-12-10T00:00:00Z', 5, 1, 3); // accepted 2026-12-15
  at('2026-12-31T12:00:00Z');
  const file = await csv(w.projectId, DECEMBER);
  assert.equal(file.header, CSV_HEADER);
  assert.deepEqual(file.rows.map((r) => r.name), ['Six', 'Nine', 'Fifteen']);
  assert.deepEqual(file.rows.map((r) => [r.days, r['first-time count'], r['feature count']].map(Number)), [[3, 1, 2], [6, 2, 3], [5, 1, 3]]);
  assert.deepEqual(file.rows.map((r) => [r['outcome date'].slice(0, 10), r['accepted date'].slice(0, 10)]), [['2026-12-01', '2026-12-04'], ['2026-12-02', '2026-12-08'], ['2026-12-10', '2026-12-15']]);
  for (const r of file.rows) assert.notEqual(r.share, '', `${r.name} has its share`);

  const ids = [six, nine, fifteen];
  file.rows.forEach((row, i) => {
    assert.equal(recount(row), Number(row.score), `${row.name}: the recount is the row's score`);
    assert.equal(recount(row), scoreOf(w.projectId, ids[i])!.value, `${row.name}: the recount is the score the roadmap shows`);
  });
  assert.deepEqual(file.rows.map(recount), [6, 9, 15]);
  const shown = await reading(w.projectId, DECEMBER);
  assert.deepEqual(medianOf(shown), { value: 9, allSentBack: false });
  assert.equal(median(file.rows.map(recount)), shown.median!.value);
});

test('AC-6 · a row with first-time count 0 says "all sent back", and the recount still gives the median shown (6, all sent back, 15 → 15)', async () => {
  const w = world();
  accepted(w, 'Six', '2026-12-01T00:00:00Z', 3, 1, 2);
  const none = accepted(w, 'None', '2026-12-02T00:00:00Z', 4, 0, 2);
  accepted(w, 'Fifteen', '2026-12-10T00:00:00Z', 5, 1, 3);
  at('2026-12-31T12:00:00Z');
  const file = await csv(w.projectId, DECEMBER);
  assert.equal(file.header, CSV_HEADER);
  assert.equal(file.rows.length, 3);
  const row = file.rows.find((r) => r.name === 'None')!;
  assert.equal(row['first-time count'], '0');
  assert.equal(row['feature count'], '2');
  assert.equal(row.score, ALL_SENT_BACK);
  assert.deepEqual(scoreOf(w.projectId, none), { value: null, allSentBack: true, estimated: false });
  const shown = await reading(w.projectId, DECEMBER);
  assert.equal(median(file.rows.map(recount)), 15);
  assert.deepEqual(medianOf(shown), { value: 15, allSentBack: false });
});

test('AC-6 · the export follows the period: a period with no accepted epic is the header alone', async () => {
  const w = world();
  accepted(w, 'Six', '2026-12-01T00:00:00Z', 3, 1, 2);
  at('2026-12-31T12:00:00Z');
  const file = await csv(w.projectId, { from: '2027-02-01', to: '2027-02-28' });
  assert.equal(file.header, CSV_HEADER);
  assert.deepEqual(file.rows, []);
});
