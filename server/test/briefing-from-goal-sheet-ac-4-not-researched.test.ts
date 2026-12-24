/**
 * AC-4 — When a goal has no ready report of a kind, the briefing shall say which report was not read.
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/briefing-from-goal-sheet-ac-4-not-researched.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goal, project, start, report, MARKET_BODY, competitionBody, OPEN_LANE, vision, submitVision, section, count } from './helpers/briefing-from-goal-sheet.ts';

test("AC-4 · a ready market report and no competition report: 'competition: not researched', in the prompt and in the vision's Open questions", () => {
  const g = goal();
  report(g, 'market', MARKET_BODY, '2026-11-10T00:00:00.000Z');
  const { id, prompt } = start(project(g));
  assert.ok(prompt.includes('competition: not researched'));
  assert.ok(!prompt.includes('market: not researched'), 'the market report was read');
  const stored = submitVision(id, vision({ 'Non-goals': '- not our own coding agent\n- no hosted service', 'Open questions': '- Which team reads it first?' }));
  const open = section(stored, 'Open questions');
  assert.ok(open != null);
  assert.equal(count(open, 'competition: not researched'), 1, 'added to Open questions though the captain left it out');
  assert.equal(count(open, 'market: not researched'), 0);
});

test('AC-4 · neither report: both are named', () => {
  const { prompt } = start(project(goal()));
  assert.ok(prompt.includes('market: not researched'));
  assert.ok(prompt.includes('competition: not researched'));
});

test("AC-4 · a competition report still researching (and one that failed) is not read: 'competition: not researched'", () => {
  const g = goal();
  report(g, 'market', MARKET_BODY, '2026-11-10T00:00:00.000Z');
  report(g, 'competition', competitionBody(OPEN_LANE), '2026-11-11T00:00:00.000Z', 'failed');
  report(g, 'competition', competitionBody(OPEN_LANE), '2026-11-12T00:00:00.000Z', 'researching');
  const { prompt } = start(project(g));
  assert.ok(prompt.includes('competition: not researched'));
  assert.ok(!prompt.includes('market: not researched'));
});
