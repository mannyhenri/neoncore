/**
 * AC-3 — When a briefing is started on a project that serves a goal with no idea typed, the system shall
 * start it with the goal as the idea.
 * (The panel: dashboard/src/acceptance/briefing-from-goal-sheet/ac-3-start-empty.test.tsx)
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/briefing-from-goal-sheet-ac-3-no-idea.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startBriefing, getBriefing } from '../src/lib/briefing.ts';
import { goal, project, sent, GOAL_NAME } from './helpers/briefing-from-goal-sheet.ts';

const REFUSAL = /describe the idea in a sentence or two first/;

test("AC-3 · a project serving the goal, idea '': no refusal; the idea is the goal's name and the prompt is sent", () => {
  const pid = project(goal());
  const before = sent.length;
  let started: ReturnType<typeof startBriefing> | undefined;
  assert.doesNotThrow(() => { started = startBriefing(pid, 'captain-1', ''); }, REFUSAL);
  assert.ok(started);
  assert.equal(getBriefing(started.briefing.id)!.idea, GOAL_NAME);
  assert.equal(sent.length, before + 1, 'the briefing prompt is sent');
  assert.equal(sent[sent.length - 1].agentId, 'captain-1');
  assert.ok(sent[sent.length - 1].prompt.includes(GOAL_NAME));
});

test("AC-3 · a project with no goal, idea '': still refused", () => {
  const pid = project();
  assert.throws(() => startBriefing(pid, 'captain-1', ''), REFUSAL);
  assert.throws(() => startBriefing(pid, 'captain-1', 'short'), REFUSAL);
});
