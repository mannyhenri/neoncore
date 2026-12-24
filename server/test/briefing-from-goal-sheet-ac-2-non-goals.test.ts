/**
 * AC-2 — When the vision of a briefing under a goal is written, its Non-goals shall contain the goal's
 * Not this lines.
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/briefing-from-goal-sheet-ac-2-non-goals.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saveVision, getBriefing } from '../src/lib/briefing.ts';
import { goal, project, start, bothReports, vision, submitVision, section, count } from './helpers/briefing-from-goal-sheet.ts';

test("AC-2 · Non-goals holding only 'No hosted service': the stored vision holds both Not this lines, once each", () => {
  const g = goal();
  bothReports(g);
  const { id } = start(project(g));
  const stored = submitVision(id, vision({ 'Non-goals': '- No hosted service', 'Open questions': '- None yet' }));
  const nonGoals = section(stored, 'Non-goals');
  assert.ok(nonGoals != null, 'the vision has its Non-goals');
  assert.equal(count(nonGoals, 'not our own coding agent'), 1, "the goal's 'not our own coding agent' is added");
  assert.equal(count(nonGoals, 'no hosted service'), 1, "'no hosted service' is there once, not twice");
});

test('AC-2 · a vision with no Non-goals heading gets one holding both', () => {
  const g = goal();
  bothReports(g);
  const { id } = start(project(g));
  const stored = submitVision(id, vision({ Scope: 'The score and its baseline.', 'Open questions': '- None yet' }));
  const nonGoals = section(stored, 'Non-goals');
  assert.ok(nonGoals != null, 'a Non-goals section is added');
  assert.equal(count(nonGoals, 'not our own coding agent'), 1);
  assert.equal(count(nonGoals, 'no hosted service'), 1);
});

test('AC-2 · a person editing the vision cannot drop a Not this line: saving puts it back', () => {
  const g = goal();
  bothReports(g);
  const { id } = start(project(g));
  submitVision(id, vision({ 'Non-goals': '- not our own coding agent\n- no hosted service', 'Open questions': '- None yet' }));
  saveVision(id, vision({ 'Non-goals': '- not our own coding agent', 'Open questions': '- None yet' }));
  const nonGoals = section(getBriefing(id)!.visionDoc, 'Non-goals')!;
  assert.equal(count(nonGoals, 'no hosted service'), 1, 'the dropped line is back');
  assert.equal(count(nonGoals, 'not our own coding agent'), 1);
});
