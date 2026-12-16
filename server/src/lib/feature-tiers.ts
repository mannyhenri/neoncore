/**
 * SMALL / MEDIUM / LARGE CHANGE THE PROCESS, not just how many criteria a feature may have
 * (NeonCore 2.0 plan, "Simplify feature runs").
 *
 * A feature used to cost ~18 agent runs whatever its size: a planner request proposed the
 * pipeline; the plan stage ran a CEO and an eng review; the tests were written by the acceptance
 * stage AND again by the build's "Write Failing Tests"; the work was verified by the build summary,
 * the suite gate, the checklist review and the report; and it was reported by the build summary,
 * every stage's completion report and the planner's report summary.
 *
 *                     small                 medium                      large
 *   pipeline          NeonCore picks it     NeonCore picks it           the planner proposes it
 *   build             Feature: Build        Feature: Plan & Build       the planner's stages (CE plan
 *                     (one step)            (plan, build)               with CEO + eng reviews allowed)
 *   tests written     once (stage 0)        once                        once ("Write Failing Tests" left out)
 *   report            the stage's own       the stage's own             + the planner's summary
 *
 * At EVERY size: the locked acceptance tests that NeonCore runs itself after each stage, the
 * independent checklist review, a "done" without verification refused, and merge on done.
 *
 * A FAILED CHECK MOVES THE FEATURE UP A TIER: the locked tests still failing after the last build
 * stage, or the checklist reviewer judging a criterion not met. The next tier's build is added to
 * close the gaps — so a feature sized too small cannot skip the scrutiny a bigger one gets. At large
 * a failed check goes to the person, as before.
 */
import db from '../db.js';
import { DEFAULT_FEATURE_SIZE, featureSize, type FeatureSize } from './acceptance-contract.js';
import { SMALL_BUILD_TEMPLATE, MEDIUM_BUILD_TEMPLATE } from './templates/feature.js';

export const TIER_ORDER: readonly FeatureSize[] = ['small', 'medium', 'large'];

export interface TierProcess {
  /** The planner proposes the pipeline (one request) — else NeonCore picks `build`. */
  plannerPlans: boolean;
  /** The build workflows NeonCore runs, in order (null = the planner's). */
  build: string[] | null;
  /** The planner writes a summary of the finished feature (one request) — else the compiled report is the report. */
  plannerReport: boolean;
  /** What a person reads in the size picker. */
  summary: string;
}

export const TIER_PROCESS: Record<FeatureSize, TierProcess> = {
  small: {
    plannerPlans: false, build: [SMALL_BUILD_TEMPLATE], plannerReport: false,
    summary: 'Scope → tests → one build step. About 4-5 agent runs.',
  },
  medium: {
    plannerPlans: false, build: [MEDIUM_BUILD_TEMPLATE], plannerReport: false,
    summary: 'Scope → tests → plan and build → independent review. About 6-7 agent runs.',
  },
  large: {
    plannerPlans: true, build: null, plannerReport: true,
    summary: 'The planner designs the pipeline, with CEO and engineering plan reviews. About 13-16 agent runs.',
  },
};

/**
 * What the FAST LANE runs, whatever the feature's size: on it a size only caps the criteria, so the
 * pipeline panel must not describe a size's process (it once said "CEO and engineering plan
 * reviews, 13-16 agent runs" over a two-stage fast-lane feature).
 */
export const FAST_LANE_SUMMARY = 'Fast lane: criteria → locked tests → build until they pass → NeonCore runs the full suite. No planner pipeline, no plan reviews.';

/** The build workflows added when a failed check moves a feature UP to this tier. */
export const TIER_FIX_BUILD: Record<FeatureSize, string[]> = {
  small: [SMALL_BUILD_TEMPLATE],
  medium: [MEDIUM_BUILD_TEMPLATE],
  large: ['CE: Phase 2 — Plan', 'CE: Phase 3 — Implement'],
};

/**
 * Steps of the standard templates that repeat what the pipeline already does — left out of every
 * feature stage. "Write Failing Tests" only when the feature has locked acceptance tests (they are
 * the failing tests); "Build Summary" always (the stage's completion report is its one report, and
 * NeonCore runs the locked tests after it).
 */
export function duplicateSkips(hasLockedTests: boolean): string[] {
  return [...(hasLockedTests ? ['Write Failing Tests'] : []), 'Build Summary'];
}

export interface TierStep { from: FeatureSize; to: FeatureSize; reason: string; at: string }

export function nextTier(t: FeatureSize): FeatureSize | null {
  const i = TIER_ORDER.indexOf(t);
  return i >= 0 && i < TIER_ORDER.length - 1 ? TIER_ORDER[i + 1] : null;
}

interface PilotLike {
  intake: Record<string, string>;
  brief?: { size?: string } | null;
  plan?: { brief?: { size?: string } } | null;
  tier?: string;
}

/** The size the feature was given (the plan's, else the scope's, else the person's). */
export function sizeOf(p: PilotLike): FeatureSize {
  return featureSize(p.plan?.brief?.size ?? p.brief?.size ?? p.intake.size) || DEFAULT_FEATURE_SIZE;
}
/** The process it runs now: its size, raised by any failed check. */
export function tierOf(p: PilotLike): FeatureSize {
  return featureSize(p.tier) || sizeOf(p);
}

/** Raise the pilot one tier and record why. Null when it is already large. */
export function escalateTier(pilotId: string, reason: string): TierStep | null {
  const row = db.prepare('SELECT tier, tier_log, intake, brief, plan FROM goal_pilots WHERE id = ?').get(pilotId) as Record<string, string> | undefined;
  if (!row) return null;
  const parse = <T>(s: string, d: T): T => { try { return s ? JSON.parse(s) as T : d; } catch { return d; } };
  const from = tierOf({ intake: parse(row.intake, {}), brief: parse(row.brief, null), plan: parse(row.plan, null), tier: row.tier });
  const to = nextTier(from);
  if (!to) return null;
  const step: TierStep = { from, to, reason: reason.slice(0, 500), at: new Date().toISOString() };
  db.prepare('UPDATE goal_pilots SET tier = ?, tier_log = ?, updated_at = ? WHERE id = ?')
    .run(to, JSON.stringify([...parse<TierStep[]>(row.tier_log, []), step]), step.at, pilotId);
  return step;
}

/** What a small or medium feature runs — NeonCore's proposal in place of a planner request. */
export function tierProposal(tier: FeatureSize, brief: { summary?: string } | null): { message: string; stages: { key: string; template: string; title: string; why: string; focus: string; optional: boolean; skipSteps: string[] }[]; alternatives: { template: string; why: string }[] } | null {
  const build = TIER_PROCESS[tier].build;
  if (!build) return null;
  return {
    message: `A ${tier} feature: ${TIER_PROCESS[tier].summary} If a check fails, it moves up a tier by itself.`,
    stages: build.map((template, i) => ({
      key: `s${i + 1}`, template, title: tier === 'small' ? 'Build it' : 'Plan and build it',
      why: `The ${tier} build: the acceptance tests are written and locked first; NeonCore runs them after this stage.`,
      focus: brief?.summary ?? '', optional: false, skipSteps: [],
    })),
    alternatives: [],
  };
}
