/**
 * AC-5 — When a plan is proposed for a project that serves a goal, each epic shall say which finding or
 * part of the goal it answers, and its roadmap card shall show it.
 * (The card: dashboard/src/acceptance/briefing-from-goal-sheet/ac-5-card-answers.test.tsx)
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/briefing-from-goal-sheet-ac-5-epic-answers.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFromBriefing } from '../src/lib/briefing.ts';
import { getImport, submitImport, applyImport } from '../src/lib/project-import.ts';
import { chartOf } from '../src/lib/roadmap.ts';
import { goal, project, start, bothReports, vision, submitVision, lastPrompt, OPEN_LANE } from './helpers/briefing-from-goal-sheet.ts';

const ANSWERS = `Open lane: ${OPEN_LANE}`;
const feature = (name: string, epic: string) => ({
  name, description: `${name}.`, epic, area: 'Roadmap', workType: 'feature', size: 'small',
  criteria: [{ text: `When ${name}, the system shall work.`, expect: 'x → y' }], scope: {}, source: '', startDate: '', targetDate: '', dependsOn: [],
});
const plan = (epics: Record<string, unknown>[]) => ({
  message: 'The plan',
  plan: { vision: 'Show what each release did.', project: {}, epics, features: epics.map((e) => feature(`${e.name} first`, String(e.name))), questions: [] },
});

function planned(): { pid: string; importId: string; prompt: string } {
  const g = goal();
  bothReports(g);
  const pid = project(g);
  const { id } = start(pid);
  submitVision(id, vision({ 'Non-goals': '- not our own coding agent\n- no hosted service', 'Open questions': '- None yet' }));
  const b = planFromBriefing(id).briefing;
  return { pid, importId: b.importId, prompt: lastPrompt() };
}

test("AC-5 · the plan prompt carries the open lane and asks for 'answers' on each epic", () => {
  const { prompt } = planned();
  assert.ok(prompt.includes(OPEN_LANE), "the competition report's open lane reaches the plan step");
  assert.match(prompt, /"answers"/, 'each epic is asked for its answers');
});

test("AC-5 · an epic with no answers is refused, naming it; 'Release outcomes' answering the open lane is kept on the proposal, the epic and the roadmap", () => {
  const { pid, importId } = planned();
  assert.throws(
    () => submitImport(importId, plan([
      { name: 'Release outcomes', outcome: 'A team lead sees what each release did', icon: '📈', doneWhen: 'x', answers: ANSWERS },
      { name: 'Quiet epic', outcome: 'Something else gets done', icon: '🔇', doneWhen: 'x' },
    ])),
    /Quiet epic/,
  );
  submitImport(importId, plan([{ name: 'Release outcomes', outcome: 'A team lead sees what each release did', icon: '📈', doneWhen: 'x', answers: ANSWERS }]));
  const proposed = getImport(importId)!.proposal!.plan.epics as unknown as { name: string; answers?: string }[];
  assert.equal(proposed.find((e) => e.name === 'Release outcomes')?.answers, ANSWERS, 'the proposal keeps the answers line');

  applyImport(importId, { vision: 'Show what each release did.', epics: ['Release outcomes'], plan: ['Release outcomes first'] });
  const epic = chartOf(pid)!.epics.find((e) => e.name === 'Release outcomes') as unknown as { answers?: string } | undefined;
  assert.ok(epic, 'the epic is on the roadmap');
  assert.equal(epic.answers, ANSWERS, 'the roadmap carries the answers line on the epic');
});
