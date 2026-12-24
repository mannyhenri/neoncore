/**
 * THE PROJECT PICKER and THE PROJECT'S STAGES — the Projects page is one column: the project is
 * chosen from a dropdown at the top, and its page is walked in the stages of the map.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor, screen } from '@testing-library/react';

const project = (i: number, over: object = {}) => ({ id: `p${i}`, name: `Project ${i}`, color: '#5AAEFF', primaryRepo: `/r/${i}`, cartridges: [`/r/${i}`], createdAt: `2026-01-0${i}`, featureCount: 4, featuresDone: i, featuresActive: 0, featuresNeedYou: 0, featuresExisting: 0, costUsd: 0, description: '', ...over });
const data = vi.hoisted(() => ({ projects: [] as unknown[], goals: [] as unknown[], tester: null as unknown }));
vi.mock('../../lib/api', () => ({ api: new Proxy({}, { get: (_t, name: string) => {
  if (name === 'getGoalProjects' || name === 'getProjects') return () => Promise.resolve(data.projects);
  if (name === 'getGoals') return () => Promise.resolve(data.goals);
  // The documents are not what is tested here: each stage says it could not read its own.
  if (['getProjectSpec', 'getProjectChangelog', 'getReleasePlan', 'getDeliveryNumbers'].includes(name)) return () => Promise.reject(new Error('not served in this test'));
  return () => Promise.resolve([]);
} }) }));
vi.mock('../../hooks/useSocket', () => ({ useSocket: () => {} }));
// The tester view of the project on screen (null = not served, as before this was read by the stages).
vi.mock('../../lib/testerApi', async (original) => {
  const real = await original<typeof import('../../lib/testerApi')>();
  return { ...real, testerApi: { ...real.testerApi, view: () => (data.tester ? Promise.resolve(data.tester) : Promise.reject(new Error('not served in this test'))) } };
});

import { ProjectsProvider, ProjectPicker, ProjectsWorkspace } from '../ProjectsPage';
import { PROJECT_STAGES, SIDE_PAGES, STAGE_LABEL } from '../../lib/projectStages';
import { OPEN_VIEW_EVENT } from '../../lib/views';

const page = () => render(<ProjectsProvider active agents={[]}><ProjectPicker /><ProjectsWorkspace /></ProjectsProvider>);
const picker = () => document.querySelector<HTMLButtonElement>('[data-project-picker-button]')!;
const options = () => [...document.querySelectorAll<HTMLElement>('[data-project-option]')];

beforeEach(() => { window.location.hash = ''; data.projects = [project(1), project(2, { featuresNeedYou: 2 }), project(3)]; data.goals = []; data.tester = null; });
afterEach(() => { cleanup(); window.location.hash = ''; });

describe('the project picker', () => {
  it('says the project on screen; opened, it lists every project, and choosing one puts it on screen and closes the list', async () => {
    page();
    await waitFor(() => expect(picker().textContent).toContain('Project'));
    expect(picker().getAttribute('aria-expanded')).toBe('false');
    expect(options()).toHaveLength(0);
    fireEvent.click(picker());
    expect(picker().getAttribute('aria-expanded')).toBe('true');
    expect(options().map((o) => o.dataset.projectOption)).toEqual(['p1', 'p2', 'p3']);
    // Exactly one is the selected one, and it is the one the button names.
    const selected = options().filter((o) => o.getAttribute('aria-selected') === 'true');
    expect(selected).toHaveLength(1);
    expect(picker().textContent).toContain(selected[0].textContent!.match(/Project \d/)![0]);
    // Every project can be chosen.
    for (const id of ['p3', 'p2', 'p1']) {
      if (options().length === 0) fireEvent.click(picker());
      fireEvent.click(options().find((o) => o.dataset.projectOption === id)!);
      await waitFor(() => expect(picker().textContent).toContain(`Project ${id.slice(1)}`));
      expect(options(), 'the list closes on a choice').toHaveLength(0);
      expect(window.location.hash).toBe(`#project/${id}`);
    }
  });

  it('closes on Escape and on a click outside, and a project elsewhere that needs you is said on the closed picker', async () => {
    page();
    await waitFor(() => expect(picker().textContent).toContain('Project'));
    fireEvent.click(picker());
    fireEvent.click(options().find((o) => o.dataset.projectOption === 'p1')!);
    await waitFor(() => expect(picker().textContent).toContain('Project 1'));
    // Project 2 has two features waiting: not hidden behind the closed dropdown.
    expect(document.querySelector('[data-others-need-you]')!.textContent).toBe('+2 elsewhere');
    fireEvent.click(picker());
    expect(options().find((o) => o.dataset.projectOption === 'p2')!.textContent).toContain('2 need you');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(options()).toHaveLength(0);
    fireEvent.click(picker());
    fireEvent.pointerDown(document.body);
    expect(options()).toHaveLength(0);
  });

  it('with no project it says so and still offers "+ New project"', async () => {
    data.projects = [];
    page();
    await waitFor(() => expect(picker().textContent).toContain('No projects yet'));
    expect(screen.getAllByText('+ New project').length).toBeGreaterThan(0);
  });
});

describe('the project\'s stages', () => {
  const rail = () => [...document.querySelectorAll<HTMLElement>('[role="tablist"][aria-label="Stages of the project"] [data-stage]')];
  const on = () => [...document.querySelectorAll<HTMLElement>('[data-stage][aria-selected="true"], [data-side-page][aria-current="page"]')].map((b) => b.dataset.stage ?? b.dataset.sidePage);

  it('are the eight steps of the map in order, numbered, with Setup, Spec and Architecture beside them — and the page opens on Build', async () => {
    page();
    await waitFor(() => expect(rail()).toHaveLength(PROJECT_STAGES.length));
    expect(rail().map((b) => b.dataset.stage)).toEqual([...PROJECT_STAGES]);
    expect(rail().map((b) => b.textContent!.slice(0, 2))).toEqual(['01', '02', '03', '04', '05', '06', '07', '08']);
    rail().forEach((b, i) => expect(b.textContent).toContain(STAGE_LABEL[PROJECT_STAGES[i]]));
    expect([...document.querySelectorAll<HTMLElement>('[data-beside-stages] [data-side-page]')].map((b) => b.dataset.sidePage)).toEqual([...SIDE_PAGES]);
    expect(on()).toEqual(['build']);
  });

  it('Testers counts the features of the epics out with testers, taken from the tester view, and Prove no longer counts them', async () => {
    const finished = (id: string) => ({ id, name: id, projectId: 'p1', status: 'active', health: null, pilot: { phase: 'completed', stagesDone: 4, stagesTotal: 4, plannerFailed: false, awaitingReview: false } });
    const text = (stage: string) => document.querySelector<HTMLElement>(`[data-stage="${stage}"]`)!.textContent ?? '';
    const epic = (id: string, featureIds: string[], tested: boolean) => ({ id, name: id, features: featureIds.length, signed: 0, tester: '', tested, featureIds });
    data.goals = ['a', 'b', 'c', 'd'].map(finished);
    window.location.hash = '#project/p1';
    // No tester setup: nothing is said on Testers, and all four wait under Prove.
    const first = page();
    await waitFor(() => expect(text('prove')).toContain('4 to check'));
    expect(text('testers')).not.toContain('with testers');
    first.unmount();
    // Every state the tester view can be in for the count: [the view, Testers, Prove].
    const cases: [object, string, string][] = [
      [{ enabled: true, epicTests: [epic('calendar', ['a', 'b'], false), epic('billing', ['c'], true)] }, '2 with testers', '2 to check'],
      [{ enabled: true, epicTests: [epic('billing', ['c'], true)] }, '0 with testers', '4 to check'],
      [{ enabled: true }, '0 with testers', '4 to check'],
      [{ enabled: false, epicTests: [epic('calendar', ['a', 'b'], false)] }, '', '4 to check'],
    ];
    for (const [view, testers, prove] of cases) {
      data.tester = view;
      const r = page();
      await waitFor(() => expect(text('prove')).toContain(prove));
      if (testers) await waitFor(() => expect(text('testers')).toContain(testers));
      else expect(text('testers')).not.toContain('with testers');
      r.unmount();
    }
  });

  it.each([...PROJECT_STAGES, ...SIDE_PAGES].map((p) => ({ p })))('$p: pressing it puts it, and only it, on screen', async ({ p }) => {
    page();
    await waitFor(() => expect(rail()).toHaveLength(PROJECT_STAGES.length));
    fireEvent.click(document.querySelector<HTMLElement>(`[data-stage="${p}"], [data-side-page="${p}"]`)!);
    await waitFor(() => expect(on()).toEqual([p]));
  });

  it('Design shows the app, the design system and the architecture in one stage; Prove and Release open QA and Bug Triage', async () => {
    page();
    await waitFor(() => expect(rail()).toHaveLength(PROJECT_STAGES.length));
    expect(document.querySelector('[data-design-stage]')).toBeNull();
    fireEvent.click(document.querySelector<HTMLElement>('[data-stage="design"]')!);
    await waitFor(() => expect(document.querySelector('[data-design-stage]')).not.toBeNull());
    expect([...document.querySelectorAll('[data-design-part]')].map((x) => x.getAttribute('data-design-part'))).toEqual(['app', 'system', 'architecture']);
    expect(document.querySelector('[data-testid="design-gallery"]')).not.toBeNull();
    expect(document.querySelector('[data-design-system]')).toBeNull();
    fireEvent.click(document.querySelector<HTMLElement>('[data-design-part="system"]')!);
    await waitFor(() => expect(document.querySelector('[data-design-system]')).not.toBeNull());
    expect(document.querySelector('[data-design-system]')!.textContent).toMatch(/Find the direction/);
    const opened: string[] = [];
    const listen = (e: Event) => opened.push((e as CustomEvent<string>).detail);
    window.addEventListener(OPEN_VIEW_EVENT, listen);
    for (const stage of ['prove', 'release']) {
      fireEvent.click(document.querySelector<HTMLElement>(`[data-stage="${stage}"]`)!);
      await waitFor(() => expect(document.querySelector('[data-stage-doors]')).not.toBeNull());
      fireEvent.click(document.querySelector<HTMLElement>('[data-door="qa"]')!);
      fireEvent.click(document.querySelector<HTMLElement>('[data-door="triage"]')!);
    }
    window.removeEventListener(OPEN_VIEW_EVENT, listen);
    expect(opened).toEqual(['qa', 'triage', 'qa', 'triage']);
    for (const stage of PROJECT_STAGES.filter((x) => x !== 'prove' && x !== 'release')) {
      fireEvent.click(document.querySelector<HTMLElement>(`[data-stage="${stage}"]`)!);
      await waitFor(() => expect(on()).toEqual([stage]));
      expect(document.querySelector('[data-stage-doors]'), `${stage} has no doors`).toBeNull();
    }
  });

  it.each(Object.entries({ roadmap: 'plan', features: 'build', checks: 'prove', changelog: 'release', testers: 'testers', measure: 'measure', setup: 'setup' }).map(([tab, p]) => ({ tab, p })))(
    'a link to "$tab" opens $p, also while the project is already open', async ({ tab, p }) => {
      page();
      await waitFor(() => expect(rail()).toHaveLength(PROJECT_STAGES.length));
      const id = picker().textContent!.match(/Project (\d)/)![1];
      window.location.hash = `#project/p${id}/tab/${tab}`;
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await waitFor(() => expect(on()).toEqual([p]));
    });
});
