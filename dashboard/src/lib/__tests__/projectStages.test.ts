import { describe, it, expect } from 'vitest';
import type { Goal, NeedsYouItem, NeedsYouKind, ObjectiveServing } from '../../types';
import { featureStatus, type FeatureStatus } from '../featureStatus';
import { PROJECT_STAGES, SIDE_PAGES, STAGE_HINT, STAGE_LABEL, DESIGN_PARTS, DESIGN_PART_LABEL, DESIGN_PART_TAB, designPartFromTab, pageFromTab, stageOfFeature, stageOfNeed, stageReadings, type ProjectStage } from '../projectStages';

/** Every kind the Needs-you list can carry, and the stage where it is dealt with. Typed as a Record, so a new kind fails to compile until it is placed. */
const NEED: Record<NeedsYouKind, ProjectStage> = {
  questions: 'plan', plan: 'plan', start: 'plan',
  cartridge: 'build', stopped: 'build', run: 'build', 'merge-blocked': 'build', 'merge-yourself': 'build', 'branch-old': 'build',
  tests: 'prove', checklist: 'prove', 'mark-done': 'prove', 'qa-failed': 'prove',
  feedback: 'testers', 'tester-failed': 'testers',
  'measure-checkin': 'measure', 'measure-flat': 'measure',
};
/** The eight tabs the project page had, and where each one's content now lives. */
const OLD_TABS: Record<string, string> = { roadmap: 'plan', design: 'design', features: 'build', spec: 'spec', changelog: 'release', architecture: 'design', checks: 'prove', testers: 'testers' };

let seq = 0;
const feature = (over: object): Goal => ({ id: `f${seq++}`, name: 'f', projectId: 'p1', status: 'active', pilot: null, health: null, ...over } as unknown as Goal);
const pilot = (phase: string, over: object = {}) => ({ pilot: { phase, stagesDone: 1, stagesTotal: 4, plannerFailed: false, awaitingReview: false, ...over } });
/** Every status a feature row can show (lib/featureStatus.ts), how to make one, and the stage it is at. Typed as a Record: a new status fails to compile until it is placed. */
const STATUS: Record<FeatureStatus['key'], { make: () => Goal; stage: ProjectStage }> = {
  backlog: { make: () => feature({}), stage: 'plan' },
  thinking: { make: () => feature(pilot('scoping')), stage: 'plan' },
  stuck: { make: () => feature(pilot('planning', { plannerFailed: true })), stage: 'plan' },
  questions: { make: () => feature(pilot('clarifying')), stage: 'plan' },
  plan: { make: () => feature(pilot('proposed')), stage: 'plan' },
  repos: { make: () => feature(pilot('staffing')), stage: 'plan' },
  cancelled: { make: () => feature(pilot('cancelled')), stage: 'plan' },
  running: { make: () => feature(pilot('running')), stage: 'build' },
  review: { make: () => feature(pilot('running', { awaitingReview: true })), stage: 'build' },
  paused: { make: () => feature(pilot('paused')), stage: 'build' },
  finished: { make: () => feature(pilot('completed')), stage: 'prove' },
  done: { make: () => feature({ status: 'achieved' }), stage: 'release' },
};
const need = (kind: NeedsYouKind, over: Partial<NeedsYouItem> = {}): NeedsYouItem => ({ key: `${kind}-${over.projectId ?? ''}-${over.objectiveId ?? ''}`, kind, title: kind, what: '', since: '', projectId: 'p1', goalId: '', pilotId: '', workflowId: '', ...over } as NeedsYouItem);
const serving = (over: Partial<NonNullable<ObjectiveServing['objective']>> | null): ObjectiveServing => ({
  objective: over === null ? null : { id: 'g1', name: 'Onboard in a day', measure: 'Days to onboard', unit: 'days', startValue: 4, targetValue: 1, currentValue: 2.5, targetDate: '2027-02-28', status: 'active', ...over },
  scope: 'all', epics: {}, features: {}, mvp: { total: 0, serving: 0 },
});

describe('the project\'s stages', () => {
  it('are the eight steps of the map, in order, with Setup and the reference documents beside them', () => {
    expect([...PROJECT_STAGES]).toEqual(['goal', 'plan', 'design', 'build', 'prove', 'testers', 'release', 'measure']);
    expect([...SIDE_PAGES]).toEqual(['setup', 'spec']);
    for (const p of [...PROJECT_STAGES, ...SIDE_PAGES]) { expect(STAGE_LABEL[p]).toBeTruthy(); expect(STAGE_HINT[p]).toBeTruthy(); }
  });

  it.each(Object.entries(OLD_TABS).map(([tab, page]) => ({ tab, page })))('the old "$tab" tab\'s link opens $page', ({ tab, page }) => {
    expect(pageFromTab(tab)).toBe(page);
  });
  it.each([...PROJECT_STAGES, ...SIDE_PAGES].map((p) => ({ p })))('"$p" is a link of its own', ({ p }) => { expect(pageFromTab(p)).toBe(p); });
  it('Design is one stage in three parts: the app, the design system, the architecture', () => {
    expect([...DESIGN_PARTS]).toEqual(['app', 'system', 'architecture']);
    for (const part of DESIGN_PARTS) expect(DESIGN_PART_LABEL[part]).toBeTruthy();
    expect(STAGE_HINT.design).toMatch(/screen/i); expect(STAGE_HINT.design).toMatch(/design system/i); expect(STAGE_HINT.design).toMatch(/architecture/i);
  });
  it.each(DESIGN_PARTS.map((part) => ({ part })))('the "$part" part has a link of its own, which opens the Design stage on it', ({ part }) => {
    const tab = DESIGN_PART_TAB[part];
    expect(pageFromTab(tab)).toBe('design');
    expect(designPartFromTab(tab)).toBe(part);
  });
  it('the old architecture link opens Design on the architecture; any other link names no part', () => {
    expect(designPartFromTab('architecture')).toBe('architecture');
    for (const t of [null, undefined, '', 'design', 'plan', 'nope']) expect(designPartFromTab(t)).toBeNull();
  });
  it('an unknown tab, or none, is no page', () => { for (const t of [null, undefined, '', 'nope']) expect(pageFromTab(t)).toBeNull(); });

  it.each(Object.entries(NEED).map(([kind, stage]) => ({ kind: kind as NeedsYouKind, stage })))('a "$kind" waits at $stage, and is counted there for its own project only', ({ kind, stage }) => {
    expect(stageOfNeed(kind)).toBe(stage);
    const measure = kind.startsWith('measure-');
    const mine = measure ? need(kind, { projectId: '', objectiveId: 'g1' }) : need(kind);
    const other = measure ? need(kind, { projectId: '', objectiveId: 'g2' }) : need(kind, { projectId: 'p2' });
    const r = stageReadings({ projectId: 'p1', features: [], needs: [mine, other], serving: serving({}) });
    expect(Object.fromEntries(r.map((x) => [x.stage, x.you]))).toEqual({ ...Object.fromEntries(PROJECT_STAGES.map((s) => [s, 0])), [stage]: 1 });
  });

  it('a measure that waits is not counted on a project that serves no goal', () => {
    const r = stageReadings({ projectId: 'p1', features: [], needs: [need('measure-checkin', { projectId: '', objectiveId: 'g1' })], serving: serving(null) });
    expect(r.every((x) => x.you === 0)).toBe(true);
  });

  it.each(Object.entries(STATUS).map(([key, v]) => ({ key, ...v })))('a feature that is "$key" is at $stage', ({ key, make, stage }) => {
    const f = make();
    expect(featureStatus(f).key).toBe(key);
    expect(stageOfFeature(f)).toBe(stage);
  });

  it('every feature is counted at exactly one stage, and an imported one is not a delivery', () => {
    const features = [...Object.values(STATUS).map((v) => v.make()), feature({ status: 'achieved', origin: 'imported' })];
    const r = stageReadings({ projectId: 'p1', features, needs: [], serving: null });
    expect(r.map((x) => x.stage)).toEqual([...PROJECT_STAGES]);
    expect(r.reduce((n, x) => n + x.features, 0)).toBe(features.length);
    const by = Object.fromEntries(r.map((x) => [x.stage, x]));
    expect(by.release.features).toBe(2);
    expect(by.release.count).toBe('1 delivered');
    expect([by.plan.count, by.build.count, by.prove.count]).toEqual(['7 to do', '3 building', '1 to check']);
    expect([by.design.count, by.testers.count]).toEqual(['', '']);
  });

  it('the Goal and Measure stages say what is on record, never a number nobody checked in', () => {
    const read = (s: ObjectiveServing | null) => { const r = stageReadings({ projectId: 'p1', features: [], needs: [], serving: s }); return [r[0].count, r[7].count]; };
    expect(read(null)).toEqual(['', '']);
    expect(read(serving(null))).toEqual(['No goal', 'No goal']);
    expect(read(serving({ currentValue: null }))).toEqual(['1 measure', 'Not measured']);
    expect(read(serving({ measure: '' }))).toEqual(['No measure', '2.5 · target 1']);
    expect(read(serving({}))).toEqual(['1 measure', '2.5 · target 1']);
  });
});
