/**
 * MISSION BRIEFING — idea → interview → vision → plan → MVP cut line → roadmap (NeonCore 2.0 plan, §4).
 *
 * REQUESTED:
 *   - "The captain interviews you about the problem, users, scope, non-goals and success metrics."
 *   - "Claude then writes a vision doc, then epics, then features with criteria."
 *   - "You prioritise and set an MVP cut line, then launch it to the roadmap."
 *   - "It works for a brand-new product with no repo yet."
 *
 * The whole path is walked for a project with NO repo, the cartridge played by the test.
 */
import './helpers/isolated-db.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import db from '../src/db.js';
import { installStubIO } from './helpers/stub-io.js';
import {
  setBriefingSender, startBriefing, submitBriefing, answerBriefing, saveVision, planFromBriefing, prioritiseBriefing,
  briefingPlanApplied, getBriefing, latestBriefing, buildBriefingPrompt, BRIEFING_TOPICS, MAX_BRIEFING_ROUNDS,
} from '../src/lib/briefing.ts';
import { getImport, submitImport, applyImport, importDocument } from '../src/lib/project-import.ts';

installStubIO();
const sent: { agentId: string; prompt: string }[] = [];
setBriefingSender((agentId, prompt) => { sent.push({ agentId, prompt }); return { ok: true, queued: false }; });
const ISO = new Date().toISOString();
let n = 0;
function project(repo = ''): string {
  const id = `brief-${++n}`;
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, created_at, updated_at)
              VALUES (?,NULL,?,'A product idea','${repo}','#fff',?,?)`).run(id, `Product ${n}`, ISO, ISO);
  return id;
}
const VISION = '# Ledgerly — Vision\n\n## The promise\nA freelancer gets paid on time without chasing anyone.\n\n## Problem\nFreelancers lose track of who owes them.\n\n## Users\nFreelancers.\n\n## Scope (first release)\nInvoices, reminders.\n\n## Non-goals\nPayroll.\n\n## Success metrics\n50% fewer late payments.';
const last = () => sent[sent.length - 1].prompt;

test('the interview: a brand-new product, the five topics, rounds of questions with suggested answers', () => {
  const pid = project();
  const { briefing } = startBriefing(pid, 'agent-1', 'An app that chases late invoices for freelancers');
  assert.equal(briefing.status, 'asking');
  assert.equal(sent.at(-1)!.agentId, 'agent-1');
  assert.match(last(), /BRAND-NEW PRODUCT/);
  assert.match(last(), /chases late invoices/);
  for (const key of ['problem', 'users', 'scope', 'non-goals', 'metrics', 'stack']) assert.match(last(), new RegExp(`· ${key} —`), `the request does not cover ${key}`);
  assert.ok(BRIEFING_TOPICS.length >= 5);

  const b1 = submitBriefing(briefing.id, { message: 'A few questions', questions: [
    { id: 'who', topic: 'users', text: 'Who is it for?', why: 'shapes onboarding', suggested: 'Solo freelancers' },
    { id: 'kpi', topic: 'metrics', text: 'How will you measure success?', why: 'sets the bar', suggested: 'Days to get paid' },
  ] });
  assert.equal(b1.status, 'answering');
  assert.equal(b1.rounds[0].questions.length, 2);

  // One answered, one left to Claude: the next request carries both, the delegated one with the suggestion.
  answerBriefing(briefing.id, { who: { value: 'Designers who invoice monthly' }, kpi: { delegated: true } });
  assert.equal(getBriefing(briefing.id)!.status, 'asking');
  assert.match(last(), /A: Designers who invoice monthly/);
  assert.match(last(), /left to you — use your suggestion: Days to get paid/);

  // A question already asked is not asked again.
  assert.throws(() => submitBriefing(briefing.id, { questions: [{ text: 'Who is it for?' }] }), /questions/);
});

test('"write it now" and the round cap force the vision — questions are refused', () => {
  const pid = project();
  const { briefing } = startBriefing(pid, 'a', 'A tool that books meeting rooms automatically');
  submitBriefing(briefing.id, { questions: [{ id: 'q', text: 'Which calendars?' }] });
  answerBriefing(briefing.id, { q: { value: 'Google' } }, true);
  assert.match(last(), /WRITE THE VISION DOCUMENT/);
  assert.throws(() => submitBriefing(briefing.id, { questions: [{ text: 'Anything else?' }] }), /write the vision now/);

  const cap = startBriefing(project(), 'a', 'A tool that books meeting rooms automatically').briefing;
  for (let r = 0; r < MAX_BRIEFING_ROUNDS; r++) {
    submitBriefing(cap.id, { questions: [{ id: `q${r}`, text: `Question ${r}?` }] });
    answerBriefing(cap.id, { [`q${r}`]: { value: 'yes' } });
  }
  assert.match(last(), /WRITE THE VISION DOCUMENT/);
  assert.throws(() => submitBriefing(cap.id, { questions: [{ text: 'One more?' }] }), /write the vision now/);
});

test('vision → plan → prioritise with an MVP cut line → launch: the roadmap in that order, the MVP marked', () => {
  const pid = project();
  const { briefing } = startBriefing(pid, 'agent-1', 'An app that chases late invoices for freelancers');
  submitBriefing(briefing.id, { vision: VISION, message: 'Here is the vision' });
  assert.equal(getBriefing(briefing.id)!.status, 'vision');
  saveVision(briefing.id, `${VISION}\n\n## Constraints\nEU data stays in the EU.`);

  // The plan is the existing "plan from a document" import, fed the vision.
  const planned = planFromBriefing(briefing.id).briefing;
  assert.equal(planned.status, 'planned');
  const imp = getImport(planned.importId)!;
  assert.deepEqual(imp.parts, ['plan']);
  assert.match(importDocument(imp.id)!.text, /EU data stays in the EU/);
  assert.match(last(), /turning a planning document into a NeonCore project's roadmap/);

  // The cartridge proposes epics and features with criteria.
  const feature = (name: string) => ({ name, description: `${name}.`, epic: 'Get paid', area: 'Billing', workType: 'feature', size: 'small',
    criteria: [{ text: `When ${name}, the system shall work.`, expect: 'x → y' }], scope: {}, source: '', startDate: '', targetDate: '', dependsOn: [] });
  submitImport(imp.id, { plan: { vision: 'Get freelancers paid on time.', project: {}, epics: [{ name: 'Get paid', outcome: 'Invoices are paid', icon: '💸', doneWhen: 'x' }],
    features: [feature('Send invoice'), feature('Reminders'), feature('Dashboard')], questions: [] } });

  // Prioritise: Reminders first, then Send invoice; the MVP is those two.
  const p = prioritiseBriefing(briefing.id, ['Reminders', 'Send invoice', 'Dashboard'], 2);
  assert.deepEqual(p.mvp, ['Reminders', 'Send invoice']);
  assert.deepEqual(getImport(imp.id)!.proposal!.plan.features.map((f) => f.name), ['Reminders', 'Send invoice', 'Dashboard']);

  // Launch = apply the plan (the person can still untick items); the hook marks the MVP.
  const out = applyImport(imp.id, { vision: 'Get freelancers paid on time.', epics: ['Get paid'], plan: ['Reminders', 'Send invoice', 'Dashboard'] });
  briefingPlanApplied(imp.id, out.created.roadmap);
  const goals = db.prepare('SELECT name, mvp, acceptance_criteria FROM goals WHERE project_id = ? ORDER BY position').all(pid) as { name: string; mvp: number; acceptance_criteria: string }[];
  assert.deepEqual(goals.map((g) => g.name), ['Reminders', 'Send invoice', 'Dashboard'], 'the roadmap is not in the prioritised order');
  assert.deepEqual(goals.map((g) => g.mvp), [1, 1, 0], 'the MVP cut line was not applied');
  assert.ok(goals.every((g) => /AC-1/.test(g.acceptance_criteria)), 'features arrived without their criteria');
  assert.equal(latestBriefing(pid)!.status, 'launched');
});

test('a briefing on a project WITH a repo may read it, and does not ask about the stack', () => {
  const pid = project('/tmp/brief-existing-repo');
  const { briefing } = startBriefing(pid, 'a', 'Add team accounts to the existing product');
  const prompt = buildBriefingPrompt(getBriefing(briefing.id)!);
  assert.match(prompt, /REPOS: \/tmp\/brief-existing-repo/);
  assert.doesNotMatch(prompt, /· stack —/);
});

test('starting again cancels the unfinished briefing; an idea is required', () => {
  const pid = project();
  const first = startBriefing(pid, 'a', 'First idea for a product').briefing;
  startBriefing(pid, 'a', 'Second idea for a product');
  assert.equal(getBriefing(first.id)!.status, 'cancelled');
  assert.throws(() => startBriefing(pid, 'a', 'hi'), /describe the idea/);
});
