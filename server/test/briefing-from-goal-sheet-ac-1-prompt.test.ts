/**
 * AC-1 — When a briefing starts on a project that serves a goal, the prompt shall carry the goal's
 * promise, measure, whole sheet and the latest market and competition reports.
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/briefing-from-goal-sheet-ac-1-prompt.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  goal, project, start, bothReports, PROMISE, MEASURE, NOT_THIS, RISK, OPEN, MARKET_SUMMARY, OPEN_LANE, OLD_LANE,
} from './helpers/briefing-from-goal-sheet.ts';

test('AC-1 · the prompt carries the promise, the measure, the why in full, the whole sheet and the newest report of each kind', () => {
  const g = goal();
  bothReports(g);
  const { prompt } = start(project(g));
  assert.ok(prompt.includes(PROMISE), 'the promise');
  assert.ok(prompt.includes(MEASURE), 'the measure');
  assert.ok(prompt.includes('END-OF-THE-WHY'), 'the why, not cut at 300 characters');
  for (const line of NOT_THIS) assert.ok(prompt.includes(line), `the Not this line "${line}"`);
  assert.ok(prompt.includes(RISK), 'the Risks line');
  assert.ok(prompt.includes(OPEN), 'the Open questions line');
  assert.ok(prompt.includes(MARKET_SUMMARY), "the market report's summary");
  assert.ok(prompt.includes('MARKET-LANE: release outcome dashboards'), "the market report's open lanes");
  assert.ok(prompt.includes(OPEN_LANE), "the newest competition report's open lane");
  assert.ok(!prompt.includes(OLD_LANE), 'not the older competition report');
});

test('AC-1 · a project with no goal is sent no goal and no research', () => {
  const g = goal();
  bothReports(g);
  const { prompt } = start(project());
  for (const text of [PROMISE, MEASURE, 'END-OF-THE-WHY', ...NOT_THIS, RISK, MARKET_SUMMARY, OPEN_LANE, 'not researched']) {
    assert.ok(!prompt.includes(text), `no "${text}" in the prompt of a project with no goal`);
  }
  assert.match(prompt, /BRAND-NEW PRODUCT/, "today's briefing prompt");
});
