/**
 * THE PROMISE — "we need to find our why on everything we do from goal to features" (2.2.4).
 * "1,000 songs in your pocket" is a promise; "a 5GB drive" is the spec behind it (lib/promise.ts).
 *
 * SCOPE — the four levels NeonCore plans at, each checked for the same three things:
 *   level     asked in                         a spec handed in as the promise
 *   goal      the goal briefing                the goal sheet is refused
 *   project   the mission briefing             the vision is refused
 *   epic      plan from a document             the plan is refused
 *   feature   the planner's scope interview    the brief is refused
 * 4 levels × (it is asked, the rule with the iPod pair rides in the prompt, a spec is refused, a real
 * promise is kept). Then the chain: the 8 readers below a promise each carry the promises above them.
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import {
  createObjective, attachProject, getObjective, setObjectiveSender, startObjectiveBriefing, submitObjectiveBriefing,
  commitObjectiveBriefing, getObjectiveBriefing, buildObjectiveBriefingPrompt, updateObjective,
} from '../src/lib/objectives.ts';
import { setBriefingSender, startBriefing, submitBriefing, getBriefing, buildBriefingPrompt, BRIEFING_TOPICS } from '../src/lib/briefing.ts';
import { createImportRow, buildImportPrompt, submitImport, getImport, applyImport } from '../src/lib/project-import.ts';
import { createPilotRow, normalizeScopeResult, BRIEF_FIELDS } from '../src/lib/goal-pilot.ts';
import { buildScopePrompt } from '../src/lib/goal-pilot-prompts.ts';
import { buildGoalBrief } from '../src/lib/goal-brief.ts';
import { chartOf, createEpic, planFeature, roadmapContextFor } from '../src/lib/roadmap.ts';
import { epicBriefDocument } from '../src/lib/epic-run.ts';
import { briefPrompt } from '../src/lib/tester/briefs.ts';
import { PROMISE_RULE, promiseProblem, promiseChain, projectPromise, setProjectPromise, promiseSection } from '../src/lib/promise.ts';

installStubIO();
const sent: string[] = [];
setObjectiveSender((_a, prompt) => { sent.push(prompt); return { ok: true, queued: false }; });
setBriefingSender((_a, prompt) => { sent.push(prompt); return { ok: true, queued: false }; });
const ISO = new Date().toISOString();
let n = 0;
function project(): string {
  const id = `pr-proj-${++n}`;
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,NULL,?,'A product idea','','#fff',?,?)`).run(id, `Product ${n}`, ISO, ISO);
  return id;
}
function feature(projectId: string, name: string, promise = ''): string {
  const id = `pr-feat-${++n}`;
  db.prepare(`INSERT INTO goals (id, name, description, status, project_id, promise, created_at, updated_at) VALUES (?,?,'It is what the bookkeeper asked for.','active',?,?,?,?)`).run(id, name, projectId, promise, ISO, ISO);
  return id;
}

const P = {
  goal: 'A freelancer is paid within a week of sending an invoice',
  project: 'You never chase a late invoice yourself again',
  epic: 'Your client gets a polite nudge before you even notice they are late',
  feature: 'You see who owes you the moment you open the app',
};
const SPECS = ['A 5GB drive', 'Add an export endpoint', 'Implement reminder cron', 'Loads in 200 ms'];
const iPod = /1,000 songs in your pocket/;
const carriesRule = (prompt: string, level: string) => {
  for (const line of PROMISE_RULE) assert.ok(prompt.includes(line), `${level}: the prompt carries the rule ("${line.slice(0, 40)}…")`);
  assert.match(prompt, iPod, `${level}: the iPod pair`);
  assert.match(prompt, /5GB drive/, `${level}: the spec half of the pair`);
};

const SHEET = { name: 'Freelancers get paid on time', why: 'Late payment sinks them.', measure: 'Invoices paid within 7 days', unit: '%', startValue: 40, targetValue: 80, targetDate: '2027-06-30' };
const VISION = (promise: string | null) => ['# Ledgerly — Vision', ...(promise === null ? [] : ['', '## The promise', promise]),
  '', '## Problem', 'Freelancers lose track of who owes them.', '', '## Users', 'Freelancers.', '', '## Scope (first release)', 'Invoices, reminders.'].join('\n');
const planFeatureOf = (name: string) => ({ name, description: `${name}.`, epic: 'Nudges', area: 'Billing', workType: 'feature', size: 'small',
  criteria: [{ text: `When ${name}, the system shall work.`, expect: 'x → y' }], scope: {}, source: '', startDate: '', targetDate: '', dependsOn: [] });
const PLAN = (outcome: string) => ({ plan: { vision: 'Get freelancers paid on time.', project: {}, epics: [{ name: 'Nudges', outcome, icon: '💸', doneWhen: 'x' }], features: [planFeatureOf('Reminders')], questions: [] } });
const BRIEF = (promise?: string) => ({ status: 'complete', size: 'small',
  brief: { ...(promise === undefined ? {} : { promise }), summary: 'A list of who owes what.', successMetric: 'The list shows every open invoice.' },
  criteria: [{ text: 'When the app opens, the system shall list open invoices.', expect: '2 open → 2 rows', verify: 'test', onScreen: false }] });

/** Each level: the prompt that asks, and what handing in `promise` as its promise does ('' = accepted, else the refusal). */
const LEVELS: Record<string, { prompt: () => string; submit: (promise: string | null) => string; kept: () => string }> = (() => {
  const refusal = (fn: () => unknown): string => { try { fn(); return ''; } catch (e) { return (e as Error).message || 'refused'; } };
  let goalId = '', projId = '', epicProj = '';
  return {
    goal: {
      prompt: () => buildObjectiveBriefingPrompt(startObjectiveBriefing('a', 'We want freelancers to be paid on time, not after months').briefing),
      submit: (promise) => {
        const o = createObjective(SHEET);
        const b = startObjectiveBriefing('a', 'The promise is missing from this goal', o.id).briefing;
        const out = refusal(() => submitObjectiveBriefing(b.id, { message: 's', sheet: { ...SHEET, ...(promise === null ? {} : { promise }) } }));
        if (!out) { commitObjectiveBriefing(b.id); goalId = o.id; }
        return out;
      },
      kept: () => getObjective(goalId)!.promise,
    },
    project: {
      prompt: () => buildBriefingPrompt(startBriefing(project(), 'a', 'An app that chases late invoices for freelancers').briefing),
      submit: (promise) => {
        const pid = project();
        const b = startBriefing(pid, 'a', 'An app that chases late invoices for freelancers').briefing;
        const out = refusal(() => submitBriefing(b.id, { message: 'v', vision: VISION(promise) }));
        if (!out) { assert.equal(getBriefing(b.id)!.status, 'vision'); projId = pid; }
        return out;
      },
      kept: () => projectPromise(projId),
    },
    epic: {
      prompt: () => buildImportPrompt(createImportRow(project(), 'a', ['plan'], { name: 'spec.md', text: '# spec' })),
      submit: (promise) => {
        const pid = project();
        const imp = createImportRow(pid, 'a', ['plan'], { name: 'spec.md', text: '# spec' });
        const out = refusal(() => submitImport(imp.id, PLAN(promise ?? '')));
        if (out) return out;
        // An epic the document gives no promise for is planned all the same: the roadmap asks the person for it.
        if (promise === null) return getImport(imp.id)!.status === 'ready' ? 'missing: planned without one' : 'refused';
        applyImport(imp.id, { vision: 'Get freelancers paid on time.', epics: ['Nudges'], plan: ['Reminders'] });
        epicProj = pid;
        return '';
      },
      kept: () => chartOf(epicProj)!.epics[0].outcome,
    },
    feature: {
      prompt: () => buildScopePrompt(createPilotRow({ goalId: feature(project(), 'Who owes me'), plannerAgentId: 'a', intake: { goal: 'x', involvement: 'balanced' } }), 'req-1'),
      submit: (promise) => {
        const out = normalizeScopeResult(BRIEF(promise ?? undefined));
        if (out.error) return out.error;
        keptBrief = out.value?.status === 'complete' ? out.value.brief.promise : '';
        return '';
      },
      kept: () => keptBrief,
    },
  };
})();
let keptBrief = '';

test('the check is narrow: a task or a spec is caught, what somebody gets is not', () => {
  for (const spec of SPECS) assert.ok(promiseProblem(spec), `"${spec}" is not a promise`);
  for (const promise of [...Object.values(P), '1,000 songs in your pocket', 'A developer adds a provider without touching the core', '']) assert.equal(promiseProblem(promise), '', `"${promise}"`);
  assert.equal(promiseSection(VISION(P.project)), P.project);
  assert.equal(promiseSection(VISION(null)), '');
});

test('every level asks for the promise, with the rule and the iPod pair in its prompt', () => {
  assert.deepEqual(Object.keys(LEVELS), ['goal', 'project', 'epic', 'feature']);
  for (const [level, l] of Object.entries(LEVELS)) {
    const prompt = l.prompt();
    assert.match(prompt, /promise/i, `${level}: asks for it`);
    carriesRule(prompt, level);
  }
  assert.equal(BRIEF_FIELDS[0].key, 'promise', 'the promise is the first thing a feature brief says');
});

test('at every level a spec handed in as the promise is refused, and a real one is kept', () => {
  for (const [level, l] of Object.entries(LEVELS)) {
    for (const spec of SPECS) {
      const said = l.submit(spec);
      assert.match(said, /promise/i, `${level}: "${spec}" is refused with the reason`);
      assert.match(said, iPod, `${level}: the refusal shows what a promise looks like`);
    }
    assert.match(l.submit(null), level === 'epic' ? /^missing: planned without one$/ : /needs a promise/, `${level}: none at all`);
    assert.equal(l.submit(P[level as keyof typeof P]), '', `${level}: a real promise is accepted`);
    assert.equal(l.kept(), P[level as keyof typeof P], `${level}: and kept`);
  }
});

/** A goal, a project that serves it, an epic and a feature, each with its promise. */
function world() {
  const o = createObjective({ ...SHEET, promise: P.goal });
  const p = project();
  setProjectPromise(p, P.project);
  attachProject(o.id, p, 'all');
  const e = createEpic(p, { name: 'Nudges', outcome: P.epic });
  const f = feature(p, 'Who owes me', P.feature);
  planFeature(f, { epicId: e.id });
  return { o, p, e, f };
}

test('the chain rides down: every reader below a promise carries the promises above it', () => {
  const w = world();
  assert.deepEqual(promiseChain({ featureId: w.f }), { goal: P.goal, goalName: SHEET.name, project: P.project, epic: P.epic, epicName: 'Nudges', feature: P.feature });
  const chart = chartOf(w.p)!;
  const READERS: Record<string, { said: string; carries: (keyof typeof P)[] }> = {
    'the roadmap (chart)': { said: `${chart.goalPromise}\n${chart.promise}\n${chart.epics[0].outcome}`, carries: ['goal', 'project', 'epic'] },
    'plan from a document': { said: buildImportPrompt(createImportRow(w.p, 'a', ['plan'], { name: 'spec.md', text: '# spec' })), carries: ['goal', 'project'] },
    'break this epic into features': { said: epicBriefDocument(w.e.id).text, carries: ['goal', 'project', 'epic'] },
    'the planner of a feature': { said: buildScopePrompt(createPilotRow({ goalId: w.f, plannerAgentId: 'a', intake: { goal: 'x', involvement: 'balanced' } }), 'req-2'), carries: ['goal', 'project', 'epic'] },
    'where this fits': { said: roadmapContextFor(w.f), carries: ['epic'] },
    'the dispatched brief': { said: buildGoalBrief(w.f), carries: ['goal', 'project', 'epic', 'feature'] },
    'the tester brief request': { said: briefPrompt('req-3', w.f), carries: ['epic', 'feature'] },
    'the mission briefing of the project': { said: buildBriefingPrompt(startBriefing(w.p, 'a', 'Add nudges before an invoice is late').briefing), carries: ['goal'] },
  };
  assert.equal(Object.keys(READERS).length, 8);
  for (const [name, r] of Object.entries(READERS)) {
    for (const level of r.carries) assert.ok(r.said.includes(P[level]), `${name}: the ${level}'s promise`);
  }
});

test('a goal the work does not serve does not lend it its promise, and editing a promise changes every reader', () => {
  const w = world();
  const other = createEpic(w.p, { name: 'Speed' });
  attachProject(w.o.id, w.p, [other.id]);
  assert.equal(promiseChain({ featureId: w.f }).goal, '', 'the epic was left out of the goal');
  assert.ok(!buildGoalBrief(w.f).includes(P.goal));
  attachProject(w.o.id, w.p, 'all');
  updateObjective(w.o.id, { promise: 'A freelancer never waits a month for money they earned' });
  assert.ok(buildGoalBrief(w.f).includes('never waits a month'));
  assert.ok(!buildGoalBrief(w.f).includes(P.goal));
  // No promise anywhere: nothing is said, never a placeholder.
  const bare = feature(project(), 'lonely');
  assert.ok(!/PROMISE/.test(buildGoalBrief(bare)));
});

// REQUESTED (2.2.4): "I don't think the mission briefing in the project has a purpose anymore if the goal sets all these
// elements". It keeps the product questions; what the goal already settled is not asked a second time.
// SCOPE: 9 briefing topics × 2 projects (serves a goal / serves none). 3 are the goal's: why-now, metrics, non-goals.
test('a mission briefing under a goal asks only the product questions; with no goal it asks all of them', () => {
  const GOALS = ['why-now', 'metrics', 'non-goals'];
  const asked = (prompt: string) => BRIEFING_TOPICS.map((t) => t.key).filter((k) => prompt.includes(`· ${k} —`));
  const w = world();
  const under = buildBriefingPrompt(startBriefing(w.p, 'a', 'An app that chases late invoices').briefing);
  const alone = buildBriefingPrompt(startBriefing(project(), 'a', 'An app that chases late invoices').briefing);
  const all = BRIEFING_TOPICS.map((t) => t.key);
  assert.deepEqual(asked(alone), all, 'a project with no goal keeps the whole interview');
  assert.deepEqual(asked(under), all.filter((k) => !GOALS.includes(k)), 'the goal\'s three are not asked again');
  assert.match(under, /SETTLED BY THE GOAL/);
  assert.doesNotMatch(alone, /SETTLED BY THE GOAL/);
  // The vision still has those sections: they are written from the goal.
  for (const prompt of [under, alone]) assert.match(prompt, /## Why now[\s\S]*## Non-goals, ## Success metrics/);
});
