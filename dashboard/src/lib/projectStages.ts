/**
 * THE PROJECT AREA, IN THE STEPS OF THE MAP — a project's page is walked in the order the work
 * moves: Goal, Plan, Design, Build, Prove, Testers, Release, Measure. Setup and the Spec sit beside
 * the stages: they are read at any step. Design is one stage in three parts: the app drawn screen
 * by screen, the design system, and the architecture.
 *
 * Pure, so it is tested without a screen. Every count is read from records: a stage with nothing
 * countable says nothing rather than a number somebody made up.
 */
import type { Goal, NeedsYouItem, NeedsYouKind, ObjectiveServing } from '../types';
import { featureStatus } from './featureStatus';

export const PROJECT_STAGES = ['goal', 'plan', 'design', 'build', 'prove', 'testers', 'release', 'measure'] as const;
export type ProjectStage = (typeof PROJECT_STAGES)[number];
export const SIDE_PAGES = ['setup', 'spec'] as const;
export type SidePage = (typeof SIDE_PAGES)[number];
export type ProjectPage = ProjectStage | SidePage;

export const STAGE_LABEL: Record<ProjectPage, string> = {
  goal: 'Goal', plan: 'Plan', design: 'Design', build: 'Build', prove: 'Prove', testers: 'Testers', release: 'Release', measure: 'Measure',
  setup: 'Setup', spec: 'Spec',
};

export const STAGE_HINT: Record<ProjectPage, string> = {
  goal: 'Why this project exists: the goal it serves, and which epics serve it',
  plan: 'Vision, epics and features on the route: plan here first',
  design: 'The app drawn screen by screen, the design system and the architecture: what every feature is built to',
  build: 'The features in build order: start the next one here',
  prove: 'How the project is tested, where the time went, and builds for a tester',
  testers: 'Let people try the app and send feedback from inside it',
  release: 'What shipped, by release',
  measure: 'Did the number move: the goal\'s measure, checked in after a release',
  setup: 'Every setting the project is given once: what is ready, and what each missing one blocks',
  spec: 'What the product does, and whether it is proven',
};

/** The three parts of the Design stage, in the order the designing goes. */
export const DESIGN_PARTS = ['app', 'system', 'architecture'] as const;
export type DesignPart = (typeof DESIGN_PARTS)[number];
export const DESIGN_PART_LABEL: Record<DesignPart, string> = { app: 'The app', system: 'Design system', architecture: 'Architecture' };
/** The link name of each part: `#project/<id>/tab/<name>`. */
export const DESIGN_PART_TAB: Record<DesignPart, string> = { app: 'screens', system: 'design-system', architecture: 'architecture' };

/** The part of Design a link asks for, or null when it names none. */
export function designPartFromTab(tab: string | null | undefined): DesignPart | null {
  return DESIGN_PARTS.find((p) => DESIGN_PART_TAB[p] === tab) ?? null;
}

/** The eight tabs the project page had before the stages, and the Architecture page that sat beside them. Their links keep working. */
const LEGACY_TAB: Record<string, ProjectPage> = {
  roadmap: 'plan', features: 'build', checks: 'prove', changelog: 'release',
  ...Object.fromEntries(DESIGN_PARTS.map((p) => [DESIGN_PART_TAB[p], 'design' as const])),
};

/** The page a `#project/<id>/tab/<name>` link asks for: a stage, a side page, or an older tab's new home. */
export function pageFromTab(tab: string | null | undefined): ProjectPage | null {
  if (!tab) return null;
  if ((PROJECT_STAGES as readonly string[]).includes(tab) || (SIDE_PAGES as readonly string[]).includes(tab)) return tab as ProjectPage;
  return LEGACY_TAB[tab] ?? null;
}

/** The stage a feature is at, from its own status. */
export function stageOfFeature(f: Parameters<typeof featureStatus>[0]): ProjectStage {
  switch (featureStatus(f).key) {
    case 'done': return 'release';
    case 'finished': return 'prove';
    case 'running': case 'review': case 'paused': return 'build';
    default: return 'plan';
  }
}

const NEED_STAGE: Record<NeedsYouKind, ProjectStage> = {
  questions: 'plan', plan: 'plan', start: 'plan',
  cartridge: 'build', stopped: 'build', run: 'build', 'merge-blocked': 'build', 'merge-yourself': 'build', 'branch-old': 'build',
  tests: 'prove', checklist: 'prove', 'mark-done': 'prove', 'qa-failed': 'prove',
  feedback: 'testers', 'tester-failed': 'testers',
  'measure-checkin': 'measure', 'measure-flat': 'measure',
};

/** The stage where a thing that waits on a person is dealt with. */
export const stageOfNeed = (kind: NeedsYouKind): ProjectStage => NEED_STAGE[kind] ?? 'build';

export interface StageReading { stage: ProjectStage; features: number; count: string; you: number }

const num = (v: number | null | undefined) => (v === null || v === undefined ? null : String(Math.round(v * 100) / 100));

/**
 * What each stage reads: how many features are at it, and how many things there wait on a person.
 * `needs` is the whole Needs-you list; only this project's items, and its goal's measure items, count.
 * `epicTests` are the epics the testers have (server lib/tester/epic-gate.ts): a feature whose report
 * waits to be checked and whose epic is out with testers, not yet tested, is counted under Testers
 * instead of Prove. null or absent = the project sends nothing to testers, and Testers reads nothing.
 */
export function stageReadings(input: {
  projectId: string;
  features: readonly Goal[];
  needs: readonly NeedsYouItem[];
  serving: ObjectiveServing | null;
  epicTests?: readonly { tested: boolean; featureIds?: readonly string[] }[] | null;
}): StageReading[] {
  const { projectId, features, needs, serving, epicTests = null } = input;
  const withTesters = new Set((epicTests ?? []).filter((e) => !e.tested).flatMap((e) => e.featureIds ?? []));
  const at: Record<ProjectStage, number> = { goal: 0, plan: 0, design: 0, build: 0, prove: 0, testers: 0, release: 0, measure: 0 };
  // Delivered is work done here: a feature imported as already in the product is history, not a delivery.
  let delivered = 0;
  for (const f of features) {
    const own = stageOfFeature(f);
    const stage = own === 'prove' && withTesters.has(f.id) ? 'testers' : own;
    at[stage] += 1;
    if (stage === 'release' && f.origin !== 'imported') delivered += 1;
  }
  const you: Record<ProjectStage, number> = { goal: 0, plan: 0, design: 0, build: 0, prove: 0, testers: 0, release: 0, measure: 0 };
  const goal = serving?.objective ?? null;
  for (const n of needs) {
    const measure = n.kind === 'measure-checkin' || n.kind === 'measure-flat';
    if (measure ? !!goal && n.objectiveId === goal.id : n.projectId === projectId) you[stageOfNeed(n.kind)] += 1;
  }
  const now = num(goal?.currentValue), target = num(goal?.targetValue);
  const count: Record<ProjectStage, string> = {
    goal: !serving ? '' : goal ? (goal.measure ? '1 measure' : 'No measure') : 'No goal',
    plan: `${at.plan} to do`,
    design: '',
    build: `${at.build} building`,
    prove: `${at.prove} to check`,
    testers: epicTests ? `${at.testers} with testers` : '',
    release: `${delivered} delivered`,
    measure: !serving ? '' : !goal ? 'No goal' : now === null ? 'Not measured' : `${now}${target === null ? '' : ` · target ${target}`}`,
  };
  return PROJECT_STAGES.map((stage) => ({ stage, features: at[stage], count: count[stage], you: you[stage] }));
}
