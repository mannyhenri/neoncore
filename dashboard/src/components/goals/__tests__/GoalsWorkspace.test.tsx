/**
 * THE GOALS SECTION — every screen it has, reached by its address, drawn from the records it is given:
 * the deck, a new goal, a briefing, a goal's page, the briefing reopened, the scout reports.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, waitFor } from '@testing-library/react';
import type { ObjectiveBriefing, ObjectiveCard, ObjectivePage, ScoutReport } from '../../../types';
import { goalsHash, type GoalsRoute } from '../../../lib/goalsSelection';
import { BRIEFING_STEPS, briefingStep, isOutcomeRound, researchStatus } from '../goalsModel';

const srv = vi.hoisted(() => ({ cards: [] as unknown[], unattached: [] as unknown[], pages: {} as Record<string, unknown>, briefings: {} as Record<string, unknown>, briefingReports: [] as unknown[], calls: [] as string[] }));
vi.mock('../../../lib/api', () => ({ api: new Proxy({}, { get: (_t, name: string) => (...args: unknown[]) => {
  srv.calls.push(name);
  if (name === 'getObjectives') return Promise.resolve({ objectives: srv.cards, unattached: srv.unattached });
  if (name === 'getObjective') { const p = srv.pages[String(args[0])]; return p ? Promise.resolve(p) : Promise.reject(new Error('No such goal')); }
  if (name === 'getObjectiveBriefing') { const b = srv.briefings[String(args[0])]; return b ? Promise.resolve({ briefing: b, reports: srv.briefingReports }) : Promise.reject(new Error('No such briefing')); }
  return Promise.resolve([]);
} }) }));
vi.mock('../../../hooks/useSocket', () => ({ useSocket: () => {} }));

import { GoalsWorkspace } from '../GoalsWorkspace';

const card = (id: string, over: Partial<ObjectiveCard> = {}): ObjectiveCard => ({
  id, name: `Goal ${id}`, why: 'Because it matters', measure: 'Days to onboard', unit: 'days', startValue: 4, targetValue: 1, currentValue: 2.5,
  targetDate: '2027-02-28', owner: 'Ops', status: 'active', doc: '', recommendations: [], measureCommand: '', createdAt: '2026-12-01', updatedAt: '2026-12-10',
  moving: 'up', progressPct: 50, projects: 1, daysLeft: 70, late: false, lastCheckinAt: '2026-12-10', needs: 0, reports: 0,
  projectList: [{ id: 'p1', name: 'Atlas', color: '#5AAEFF' }], features: { total: 9, delivered: 3, underWay: 2 }, costUsd: 120, ...over,
});
const report = (id: string, kind: ScoutReport['kind']): ScoutReport => ({
  id, objectiveId: 'g1', briefingId: '', kind, agentId: 'a1', status: 'ready', message: '', error: '', createdAt: '2026-12-11', updatedAt: '2026-12-11',
  report: {
    summary: 'A crowded sector with one open lane.', sectorSize: { value: '$2B', text: 'Sector size', source: 'https://example.com/size', readOn: '2026-12-11', verified: true }, growth: null,
    signals: [{ value: '', text: 'Buyers ask for it', source: 'https://example.com/a', readOn: '2026-12-11', verified: true }, { value: '', text: 'A claim nobody sourced', source: '', readOn: '', verified: false }],
    hazards: [], openLanes: [], contacts: [], openLane: 'Small teams', recommendation: 'Aim at small teams first.', sourced: { with: 2, total: 3 },
  },
});
const pageOf = (c: ObjectiveCard, over: Partial<ObjectivePage> = {}): ObjectivePage => ({
  objective: c,
  projects: [{ id: 'p1', name: 'Atlas', color: '#5AAEFF', scope: 'chosen', epics: [{ id: 'e1', name: 'Onboarding', serves: true, done: 2, total: 5 }, { id: 'e2', name: 'Billing', serves: false, done: 1, total: 4 }], features: { total: 5, planned: 2, underWay: 1, delivered: 2, late: 1 }, costUsd: 120 }],
  totals: { features: 5, planned: 2, underWay: 1, delivered: 2, late: 1, costUsd: 120 },
  date: { targetDate: c.targetDate, daysLeft: 70, late: false },
  measure: { name: c.measure, unit: c.unit, start: c.startValue, target: c.targetValue, now: c.currentValue, progressPct: 50, moving: c.moving,
    checkins: [{ id: 'c1', objectiveId: c.id, value: 2.5, note: 'After 1.4', source: 'typed', release: '1.4', at: '2026-12-10' }] },
  reports: [report('r1', 'market')], briefing: null, needs: [], ...over,
});
const briefing = (id: string, status: ObjectiveBriefing['status']): ObjectiveBriefing => ({
  id, objectiveId: '', agentId: 'a1', idea: 'Onboard a customer in a day', status,
  rounds: [{ questions: [{ id: 'q1', topic: 'measure', text: 'How will you know?', why: 'A goal needs a number', suggested: 'Days to onboard' }], answers: {} }],
  sheet: null, message: '', writeNow: false, error: '', createdAt: '2026-12-11', updatedAt: '2026-12-11',
});

const q = (sel: string) => document.querySelector<HTMLElement>(sel);
const all = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)];
const open = (route: GoalsRoute) => { window.location.hash = goalsHash(route); return render(<GoalsWorkspace agents={[]} />); };
const screen = () => q('[data-goals-stage]')?.dataset.goalsStage;

beforeEach(() => {
  const g1 = card('g1');
  srv.cards = [g1, card('g2', { moving: 'flat', needs: 1 }), card('g3', { status: 'reached', currentValue: 1, moving: 'up' }), card('g4', { currentValue: null, moving: 'unknown', projects: 0, projectList: [] }), card('g5', { status: 'dropped' })];
  srv.unattached = [{ id: 'p9', name: 'Loose', color: '#fff' }];
  srv.pages = { g1: pageOf(g1) };
  srv.briefings = { b1: briefing('b1', 'answering') };
  srv.briefingReports = [];
  srv.calls = [];
});
afterEach(() => { cleanup(); window.location.hash = ''; });

/** Every screen of the section: its address, the stage it draws, and one thing only that screen has. */
const SCREENS: { route: GoalsRoute; stage: string; has: string }[] = [
  { route: { screen: 'deck' }, stage: 'deck', has: '[data-goal-cards]' },
  { route: { screen: 'new' }, stage: 'briefing', has: '[data-briefing-start]' },
  { route: { screen: 'briefing', briefingId: 'b1' }, stage: 'briefing', has: '[data-briefing-question]' },
  { route: { screen: 'goal', goalId: 'g1' }, stage: 'goal', has: '[data-goal-head]' },
  { route: { screen: 'reopen', goalId: 'g1' }, stage: 'briefing', has: '[data-briefing-start]' },
  { route: { screen: 'reports', goalId: 'g1' }, stage: 'reports', has: '[data-report-tab]' },
];

describe('the Goals section', () => {
  it('has a screen for each of its six addresses', () => {
    expect(SCREENS.map((s) => s.route.screen).sort()).toEqual(['briefing', 'deck', 'goal', 'new', 'reopen', 'reports']);
  });

  it.each(SCREENS.map((s) => ({ name: s.route.screen, ...s })))('$name: opens at its address, on the bridge with the captain', async ({ route, stage, has }) => {
    open(route);
    await waitFor(() => expect(q(has), `${has} on screen`).not.toBeNull());
    expect(screen()).toBe(stage);
    // The game layer: the captain at the head of the stage, and the bar beside him.
    expect(q('[data-goals-stage] .stage-captain [data-goals-captain]')).not.toBeNull();
    expect(q('[data-goals-bar]')).not.toBeNull();
  });

  it('the deck: one card per goal with its measure and whether it is moving; dropped goals are archived; loose projects are counted', async () => {
    open({ screen: 'deck' });
    await waitFor(() => expect(q('[data-goal-cards]')).not.toBeNull());
    const live = (srv.cards as ObjectiveCard[]).filter((c) => c.status !== 'dropped');
    expect(all('[data-goal-cards] [data-goal-card]').map((c) => c.dataset.goalCard)).toEqual(live.map((c) => c.id));
    for (const c of live) {
      const el = q(`[data-goal-card="${c.id}"]`)!;
      expect(el.dataset.goalMoving).toBe(c.moving);
      expect(el.textContent).toContain(c.measure);
      expect(el.querySelector('[data-goal-moving-label]')!.textContent).toBe(c.status === 'reached' ? 'Reached' : { up: 'Moving', flat: 'Not moving', down: 'Moving the wrong way', unknown: 'Not measured yet' }[c.moving]);
    }
    expect(all('[data-goals-archived] [data-goal-card]').map((c) => c.dataset.goalCard)).toEqual(['g5']);
    expect(q('[data-unattached-count]')!.textContent).toContain('1');
    expect(q('[data-goals-plate]')!.textContent).toBe('1 goal reached');
  });

  it('the deck with no goal says so and offers the first one', async () => {
    srv.cards = [];
    open({ screen: 'deck' });
    await waitFor(() => expect(q('[data-goals-empty]')).not.toBeNull());
    expect(q('[data-goal-cards]')).toBeNull();
    expect(q('[data-goals-plate]')).toBeNull();
  });

  it('a goal\'s page: its measure, its totals, its projects with the epics that serve it, its check-ins and its research', async () => {
    open({ screen: 'goal', goalId: 'g1' });
    await waitFor(() => expect(q('[data-goal-head]')).not.toBeNull());
    for (const sel of ['[data-goal-measure]', '[data-goal-totals]', '[data-goal-projects]', '[data-goal-checkins]', '[data-goal-research]', '[data-checkin]']) expect(q(sel), sel).not.toBeNull();
    expect(q('[data-goal-measure] [data-moving]')!.dataset.moving).toBe('up');
    expect(all('[data-course-project]')).toHaveLength(1);
    // Only the epics that serve the goal are listed under the project.
    expect(all('[data-serving-epic]').map((e) => e.dataset.servingEpic)).toEqual(['e1']);
    expect(q('[data-open-project]')).not.toBeNull();
    expect(all('[data-checkin-row]')).toHaveLength(1);
    expect(q('[data-goal-reached]')).toBeNull();
  });

  it('a goal that is reached says so on its page', async () => {
    const g3 = (srv.cards as ObjectiveCard[])[2];
    srv.pages = { g3: pageOf(g3) };
    open({ screen: 'goal', goalId: 'g3' });
    await waitFor(() => expect(q('[data-goal-head]')).not.toBeNull());
    expect(q('[data-goal-reached]')).not.toBeNull();
    expect(q('[data-goals-plate]')!.textContent).toBe('Goal reached');
  });

  it('a goal that does not exist says so instead of an empty page', async () => {
    open({ screen: 'goal', goalId: 'nope' });
    await waitFor(() => expect(q('[role="alert"]')).not.toBeNull());
    expect(screen()).toBe('loading');
    expect(q('[data-goal-head]')).toBeNull();
  });

  it('the scout reports: a finding with no source is marked unverified, and the count of sourced findings is shown', async () => {
    open({ screen: 'reports', goalId: 'g1' });
    await waitFor(() => expect(q('[data-report-tab]')).not.toBeNull());
    expect(all('[data-report-tab]').map((t) => t.dataset.reportTab)).toEqual(['market', 'competition']);
    await waitFor(() => expect(all('[data-finding]').length).toBeGreaterThan(0));
    const findings = all('[data-finding]');
    const unsourced = findings.filter((f) => f.dataset.verified === 'false');
    expect(unsourced.length).toBeGreaterThan(0);
    for (const f of findings) expect(!!f.querySelector('[data-unverified]'), f.textContent ?? '').toBe(f.dataset.verified === 'false');
    expect(q('[data-sourced]')!.textContent).toMatch(/2.*3/);
  });
});

/**
 * RESEARCH BEFORE THE NUMBER — round 1 of a new goal sets the outcome, the scouts go out on it, and
 * the interview waits for them. Every state the room can be in while that happens:
 */
const RESEARCH_STATES = ['outcome-round', 'scouts-out', 'one-back', 'interview-with-findings', 'sheet-without-research', 'reopened-goal', 'goal-brief'] as const;
describe('research before the number', () => {
  const walked = new Set<string>();
  const out = (id: string, kind: ScoutReport['kind'], status: ScoutReport['status'] = 'researching'): ScoutReport => ({ ...report(id, kind), objectiveId: '', briefingId: 'b1', status, report: status === 'ready' ? report(id, kind).report : null, error: status === 'failed' ? 'the cartridge is offline' : '' });
  const answered = (status: ObjectiveBriefing['status']): ObjectiveBriefing => { const b = briefing('b1', status); b.rounds[0].answers = { q1: { value: 'Onboarded in a day', delegated: false } }; return b; };
  const step = () => q('[aria-current="step"]')?.dataset.step;

  it('the steps name the research, between the outcome and the interview', () => {
    expect([...BRIEFING_STEPS]).toEqual(['Outcome', 'Research', 'Interview', 'Goal sheet', 'Commit', 'Projects']);
    expect(['asking', 'researching', 'answering', 'failed', 'sheet', 'committed', 'cancelled', null].map((s) => BRIEFING_STEPS[briefingStep(s)]))
      .toEqual(['Interview', 'Research', 'Interview', 'Interview', 'Goal sheet', 'Projects', 'Outcome', 'Outcome']);
    expect(BRIEFING_STEPS[briefingStep('answering', true)]).toBe('Outcome');
  });

  it('outcome-round: the first round says the scouts go out on it, and the buttons say what each does', async () => {
    walked.add('outcome-round');
    open({ screen: 'briefing', briefingId: 'b1' });
    await waitFor(() => expect(q('[data-outcome-round]')).not.toBeNull());
    expect(step()).toBe('Outcome');
    expect(q('[data-briefing-interview]')!.textContent).toContain('Agree the outcome, send the scouts');
    expect(q('[data-briefing-interview]')!.textContent).toContain('Skip the research, write the goal sheet');
  });

  it('scouts-out: the briefing waits, shows each scout, and offers the two ways out', async () => {
    walked.add('scouts-out');
    srv.briefings = { b1: answered('researching') };
    srv.briefingReports = [out('s1', 'market'), out('s2', 'competition')];
    open({ screen: 'briefing', briefingId: 'b1' });
    await waitFor(() => expect(q('[data-briefing-researching]')).not.toBeNull());
    expect(step()).toBe('Research');
    expect(all('[data-research]').map((e) => `${e.dataset.research}:${e.dataset.state}`)).toEqual(['market:out', 'competition:out']);
    expect(q('[data-briefing-question]'), 'no question is asked while the scouts are out').toBeNull();
    q('[data-continue-without]')!.click();
    await waitFor(() => expect(srv.calls).toContain('continueObjectiveBriefing'));
    q('[data-recall-scout="s1"]')!.click();
    await waitFor(() => expect(srv.calls).toContain('cancelScoutReport'));
  });

  it('one-back: a report that is filed and a scout that failed are told apart', async () => {
    walked.add('one-back');
    srv.briefings = { b1: answered('researching') };
    srv.briefingReports = [out('s1', 'market', 'ready'), out('s2', 'competition', 'failed'), out('s3', 'competition')];
    open({ screen: 'briefing', briefingId: 'b1' });
    await waitFor(() => expect(q('[data-briefing-researching]')).not.toBeNull());
    expect(all('[data-research]').map((e) => `${e.dataset.research}:${e.dataset.state}`)).toEqual(['market:ready', 'competition:out']);
    const r = researchStatus([out('s2', 'competition', 'failed')]);
    expect(r.map((k) => [k.kind, !!k.ready, !!k.out, !!k.failed])).toEqual([['market', false, false, false], ['competition', false, false, true]]);
  });

  it('interview-with-findings: once the outcome is answered the round is the interview, not the outcome', async () => {
    walked.add('interview-with-findings');
    const b = answered('answering');
    b.rounds.push({ questions: [{ id: 'q2', topic: 'target', text: 'Which number?', why: 'The market report says 18% a year', suggested: '20' }], answers: {} });
    srv.briefings = { b1: b };
    srv.briefingReports = [out('s1', 'market', 'ready'), out('s2', 'competition', 'ready')];
    open({ screen: 'briefing', briefingId: 'b1' });
    await waitFor(() => expect(q('[data-briefing-question="q2"]')).not.toBeNull());
    expect(step()).toBe('Interview');
    expect(q('[data-outcome-round]')).toBeNull();
    expect(q('[data-briefing-interview]')!.textContent).toContain('Send answers');
    expect(q('[data-briefing-question="q2"]')!.textContent).toContain('The market report says 18% a year');
  });

  it('sheet-without-research: a sheet written with a report missing says which one', async () => {
    walked.add('sheet-without-research');
    const b = answered('sheet');
    b.sheet = { name: 'Onboard in a day', why: 'w', measure: 'Days', unit: 'days', startValue: 4, targetValue: 1, targetDate: '', owner: '', doc: '' };
    srv.briefings = { b1: b };
    srv.briefingReports = [out('s1', 'market', 'ready')];
    open({ screen: 'briefing', briefingId: 'b1' });
    await waitFor(() => expect(q('[data-sheet-unresearched]')).not.toBeNull());
    expect(q('[data-sheet-unresearched]')!.textContent).toContain('the competition report');
    expect(q('[data-sheet-unresearched]')!.textContent).not.toContain('the market report');
    cleanup();
    srv.briefingReports = [out('s1', 'market', 'ready'), out('s2', 'competition', 'ready')];
    open({ screen: 'briefing', briefingId: 'b1' });
    await waitFor(() => expect(q('[data-briefing-sheet]')).not.toBeNull());
    expect(q('[data-sheet-unresearched]')).toBeNull();
  });

  it('reopened-goal: a goal that exists has its outcome, and a room with both reports has nothing to wait for', () => {
    walked.add('reopened-goal');
    const none = researchStatus([]);
    expect(isOutcomeRound(briefing('b1', 'answering'), none)).toBe(true);
    expect(isOutcomeRound({ ...briefing('b1', 'answering'), objectiveId: 'g1' }, none)).toBe(false);
    expect(isOutcomeRound({ ...briefing('b1', 'answering'), writeNow: true }, none)).toBe(false);
    expect(isOutcomeRound(answered('answering'), none)).toBe(false);
    expect(isOutcomeRound(briefing('b1', 'answering'), researchStatus([out('s1', 'market', 'ready'), out('s2', 'competition', 'ready')]))).toBe(false);
    expect(isOutcomeRound(null, none)).toBe(false);
  });

  it('goal-brief: the goal page opens the page for executives and offers it as a file; editing and reopening are beside it', async () => {
    walked.add('goal-brief');
    open({ screen: 'goal', goalId: 'g1' });
    await waitFor(() => expect(q('[data-goal-head]')).not.toBeNull());
    expect(q('[data-goal-brief]')!.getAttribute('href')).toBe('/api/objectives/g1/brief');
    expect(q('[data-goal-brief]')!.getAttribute('target')).toBe('_blank');
    expect(q('[data-goal-brief-download]')!.getAttribute('href')).toBe('/api/objectives/g1/brief?download=1');
    const head = q('[data-goal-head]')!.textContent!;
    expect(head).toContain('Edit the goal');
    expect(head).toContain('Reopen the briefing');
  });

  it('every research state was walked', () => {
    expect(RESEARCH_STATES.filter((s) => !walked.has(s))).toEqual([]);
    expect(RESEARCH_STATES.length).toBe(7);
  });
});
