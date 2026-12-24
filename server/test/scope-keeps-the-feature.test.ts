/**
 * SCOPING DOES NOT GROW A FEATURE.
 *
 * REQUESTED (2026-12-16): "11 acceptance criteria for a simple skill-goes-to-work-agent feature?
 * this is also overkill … why did it balloon to this?" The feature came out of its epic with TWO
 * criteria. The scoping request never showed them to the planner (only the description), nothing
 * said that a "proposed alternative, not built and the owner's call" in a description is not the
 * work, and nothing refused a brief that came back with eleven — sized large to make room. And the
 * pipeline panel then described the large PROCESS (planner, CEO and engineering reviews) although
 * the feature was on the fast lane, which runs none of it.
 *
 * SET-BASED:
 *   OWN — for a feature that already has 1, 2 or 3 criteria: every one is in the scoping prompt as
 *     decided, with the count; a brief with that many is accepted, one MORE is refused with the
 *     reason — until the person answered a round of questions (then it is their call).
 *   a feature with no criteria of its own is scoped as before.
 *   RULES — every scoping prompt, with or without own criteria, carries the scope rules.
 *   FEATURE_SIZES × lanes — on the fast lane the view never describes a size's process; on the
 *     full pipeline it always does.
 */
import './helpers/isolated-db.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import db from '../src/db.js';
import { installStubIO } from './helpers/stub-io.js';
import { FEATURE_SIZES } from '../src/lib/acceptance-contract.ts';
import { createPilotRow, createRequestRow, submitPlannerResult, getPilot, featureOwnCriteria, SCOPE_RULES } from '../src/lib/goal-pilot.ts';
import { buildScopePrompt } from '../src/lib/goal-pilot-prompts.ts';
import { pilotView } from '../src/lib/goal-pilot-runner.ts';
import { TIER_PROCESS, FAST_LANE_SUMMARY } from '../src/lib/feature-tiers.ts';
import { createFeature } from '../src/routes/goals.ts';

installStubIO();
const ISO = new Date().toISOString();
const BRIEF = { slug: 's', promise: 'The owner sees the month\'s profit without opening a spreadsheet', summary: 'Skill instructions reach the Work agent.' };
const OWN = [
  'AC-1: When a message is sent with an instructions-only skill on, the system shall give the Work agent the skill’s instructions. Expected: answer in French',
  'AC-2: When a skill has no instructions, the system shall route and answer exactly as today. Expected: same route',
  'AC-3: When two skills are on, the system shall give both sets of instructions in order. Expected: both present',
];
const crit = (n: number) => Array.from({ length: n }, (_, i) => ({ text: `When check ${i + 1} runs, the system shall pass.`, expect: `check ${i + 1} → ok`, verify: 'test', onScreen: true }));
let n = 0;
function feature(own: string[], intake: Record<string, string> = {}) {
  const pid = `keep-${++n}`;
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, created_at, updated_at)
              VALUES (?,NULL,?,'','/tmp/keep-repo','#fff',?,?)`).run(pid, `proj ${pid}`, ISO, ISO);
  const goalId = createFeature({ projectId: pid, name: 'Skill instructions reach the Work agent' });
  db.prepare('UPDATE goals SET acceptance_criteria = ? WHERE id = ?').run(own.join('\n'), goalId);
  const pilot = createPilotRow({ goalId, plannerAgentId: 'a', intake: { goal: 'x', involvement: 'balanced', workType: 'feature', lane: 'fast', ...intake } });
  return { goalId, pilot };
}
/** Submit a finished brief with `count` criteria; '' when it was taken, else why it was refused. */
function submit(pilotId: string, count: number, size = 'small'): string {
  const req = createRequestRow(getPilot(pilotId)!, 'scope', 'a');
  db.prepare('UPDATE goal_pilots SET current_request_id = ? WHERE id = ?').run(req.id, pilotId);
  try { submitPlannerResult(req.id, { status: 'complete', size, screen: false, brief: BRIEF, criteria: crit(count) }); return ''; }
  catch (e) { return e instanceof Error ? e.message : String(e); }
}

test('own criteria are read whatever list marks they carry; a feature without any has none', () => {
  for (const marks of ['', '- ', '* ']) {
    const f = feature(OWN.map((c) => `${marks}${c}`));
    assert.deepEqual(featureOwnCriteria(f.goalId), OWN, `marks "${marks}"`);
  }
  assert.deepEqual(featureOwnCriteria(feature([]).goalId), []);
  // A criterion written over two lines is one criterion.
  assert.equal(featureOwnCriteria(feature(['AC-1: first', '  Expected: x', 'AC-2: second']).goalId).length, 2);
});

test('OWN: every criterion the feature has is in the scoping prompt as decided, with the count', () => {
  for (const k of [1, 2, 3]) {
    const f = feature(OWN.slice(0, k));
    const prompt = buildScopePrompt(f.pilot, 'r1');
    assert.match(prompt, new RegExp(`ALREADY HAS ITS ACCEPTANCE CRITERIA \\(${k}\\)`), `${k}`);
    for (const c of OWN.slice(0, k)) assert.ok(prompt.includes(c), `${k}: missing "${c.slice(0, 20)}"`);
    assert.match(prompt, new RegExp(`more than ${k} is rejected`), `${k}`);
  }
  assert.doesNotMatch(buildScopePrompt(feature([]).pilot, 'r1'), /ALREADY HAS ITS ACCEPTANCE CRITERIA/);
});

test('OWN: a brief with as many criteria is taken; one more is refused, and says to ask instead', () => {
  for (const k of [1, 2, 3]) {
    const same = feature(OWN.slice(0, k));
    assert.equal(submit(same.pilot.id, k), '', `${k} of ${k}`);
    const fewer = feature(OWN.slice(0, k));
    if (k > 1) assert.equal(submit(fewer.pilot.id, k - 1), '', `${k - 1} of ${k}`);
    const more = feature(OWN.slice(0, k));
    const why = submit(more.pilot.id, k + 1, 'large');
    assert.match(why, new RegExp(`came with ${k} acceptance criteri`), `${k + 1} of ${k}: ${why}`);
    assert.match(why, /ask/i);
    assert.equal(getPilot(more.pilot.id)!.brief, null, 'nothing was recorded');
    // The planner may fix it and submit again on the same request.
  }
});

test('OWN: eleven for a feature that came with two — the case that was reported — is refused', () => {
  const f = feature(OWN.slice(0, 2));
  assert.match(submit(f.pilot.id, 11, 'large'), /came with 2 acceptance criteria; 11 were sent/);
});

test('once the person answered a round of questions, more criteria are their call', () => {
  const f = feature(OWN.slice(0, 2));
  const round = { round: 1, requestId: 'r0', message: '', questions: [{ id: 'tools', text: 'Also pass connections?', kind: 'boolean' }], answers: { tools: { value: 'yes' } }, askedAt: ISO, answeredAt: ISO };
  db.prepare('UPDATE goal_pilots SET rounds = ? WHERE id = ?').run(JSON.stringify([round]), f.pilot.id);
  assert.equal(submit(f.pilot.id, 5, 'large'), '');
});

// REQUESTED (2026-12-16): "yes close the second case too" — a feature with NO criteria of its own was
// still only held by the size cap, and the planner picked the size.
test('FEATURE_SIZES: nobody chose a size → the planner may not size above small by itself', () => {
  const small = FEATURE_SIZES[0];
  for (const s of FEATURE_SIZES) {
    const why = submit(feature([]).pilot.id, 1, s.value);
    if (s.value === small.value) { assert.equal(why, '', s.value); continue; }
    assert.match(why, new RegExp(`nobody chose a size.*${s.value}`), `${s.value}: ${why}`);
    assert.match(why, /ask/i, s.value);
    // The person chose it: taken, up to that size's cap.
    assert.equal(submit(feature([], { size: s.value }).pilot.id, s.maxCriteria, s.value), '', `person chose ${s.value}`);
    // The person answered a round of questions: the size is what came out of that.
    const f = feature([]);
    const round = { round: 1, requestId: 'r0', message: '', questions: [{ id: 'big', text: 'Is this bigger than a small change?', kind: 'boolean' }], answers: { big: { value: 'yes' } }, askedAt: ISO, answeredAt: ISO };
    db.prepare('UPDATE goal_pilots SET rounds = ? WHERE id = ?').run(JSON.stringify([round]), f.pilot.id);
    assert.equal(submit(f.pilot.id, s.maxCriteria, s.value), '', `answered, ${s.value}`);
  }
  // No size sent at all is not a way round it (the default is medium).
  const f = feature([]);
  const req = createRequestRow(getPilot(f.pilot.id)!, 'scope', 'a');
  db.prepare('UPDATE goal_pilots SET current_request_id = ? WHERE id = ?').run(req.id, f.pilot.id);
  assert.throws(() => submitPlannerResult(req.id, { status: 'complete', screen: false, brief: BRIEF, criteria: crit(1) }), /nobody chose a size/);
});

test('FEATURE_SIZES: a feature\'s own criteria justify the size that holds them, and no bigger', () => {
  for (let i = 1; i < FEATURE_SIZES.length; i++) {
    const s = FEATURE_SIZES[i];
    const own = Array.from({ length: FEATURE_SIZES[i - 1].maxCriteria + 1 }, (_, k) => `AC-${k + 1}: behaviour ${k + 1}`);
    assert.equal(submit(feature(own).pilot.id, own.length, s.value), '', `${own.length} own → ${s.value}`);
    const bigger = FEATURE_SIZES[i + 1];
    if (bigger) assert.match(submit(feature(own).pilot.id, own.length, bigger.value), /nobody chose a size/, `${own.length} own → not ${bigger.value}`);
  }
});

test('the scoping prompt says so, unless the person chose the size', () => {
  assert.match(buildScopePrompt(feature([]).pilot, 'r1'), /above small.*rejected/i);
  assert.doesNotMatch(buildScopePrompt(feature([], { size: 'large' }).pilot, 'r1'), /above small.*rejected/i);
});

test('RULES: every scoping prompt carries the scope rules — a proposal is not the work, and no "suite passes" criterion', () => {
  assert.ok(SCOPE_RULES.length >= 2);
  assert.ok(SCOPE_RULES.some((l) => /proposal|alternative/i.test(l)) && SCOPE_RULES.some((l) => /owner.s call/i.test(l)));
  assert.ok(SCOPE_RULES.some((l) => /suite/i.test(l)));
  for (const f of [feature([]), feature(OWN.slice(0, 2)), feature([], { lane: 'pipeline' })]) {
    const prompt = buildScopePrompt(f.pilot, 'r1');
    for (const l of SCOPE_RULES) assert.ok(prompt.includes(l.trim()), `missing rule: ${l}`);
  }
});

test('FEATURE_SIZES × lanes: the fast lane is described as the fast lane, never as a size\'s process', () => {
  assert.doesNotMatch(FAST_LANE_SUMMARY, /CEO|planner designs|agent runs/);
  for (const s of FEATURE_SIZES) {
    const fast = feature([], { lane: 'fast' });
    db.prepare('UPDATE goal_pilots SET brief = ? WHERE id = ?').run(JSON.stringify({ ...BRIEF, size: s.value }), fast.pilot.id);
    const v = pilotView(getPilot(fast.pilot.id)!);
    assert.equal(v.lane, 'fast');
    assert.equal(v.process.summary, FAST_LANE_SUMMARY, `fast, ${s.value}`);
    assert.equal(v.process.size, s.value);

    const full = feature([], { lane: 'pipeline' });
    db.prepare('UPDATE goal_pilots SET brief = ? WHERE id = ?').run(JSON.stringify({ ...BRIEF, size: s.value }), full.pilot.id);
    assert.equal(pilotView(getPilot(full.pilot.id)!).process.summary, TIER_PROCESS[s.value].summary, `pipeline, ${s.value}`);
  }
});
