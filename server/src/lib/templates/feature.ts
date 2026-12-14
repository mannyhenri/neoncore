/**
 * The build workflows of a SMALL and a MEDIUM feature (lib/feature-tiers.ts) — NeonCore picks
 * them itself; no planner request proposes them.
 *
 * They are lean on purpose. Around them the pipeline already: wrote the acceptance tests and
 * locked them (stage 0), runs those tests itself after the stage, has the checklist reviewed
 * independently, compiles the feature report, and opens / merges the PR on done. So these do
 * not write tests (the locked ones ARE the failing tests), do not write a build summary (the
 * completion report every workflow ends with is the one report), and do not review themselves.
 *
 *   Feature: Build          Build → completion report
 *   Feature: Plan & Build   Plan the change → Build → Run Tests (the whole suite, regressions) → completion report
 */
import { randomUUID } from 'crypto';
import type { SeedKit } from './kit.js';

export const SMALL_BUILD_TEMPLATE = 'Feature: Build';
export const MEDIUM_BUILD_TEMPLATE = 'Feature: Plan & Build';

const BUILD_PROMPT = `Build this feature. The brief, the acceptance criteria and the LOCKED acceptance tests are in the workflow context above.

1. The locked acceptance tests are the failing tests for this work (REPRODUCE is done): run them first and watch them fail. Do NOT write other tests for the same criteria, and do NOT edit a locked test file — NeonCore runs them itself after this stage and stops the pipeline if one changed.
2. Make every criterion true — the whole set, not the first few. Follow the repo's own conventions (read CLAUDE.md and the code around what you change).
3. Run the locked tests again, then the project's own test suite, type check and lint: nothing that passed before may fail now.
4. Commit on the current branch. Do NOT open a PR — NeonCore opens and merges it when the feature is marked done.

Output:
\`\`\`
## Built
Criteria: [AC-1 ✅ / ❌ …]
Files changed: [list]
Suite: [N passing / N failing] · Type check: [clean / N errors] · Lint: [clean / N issues]
Not done: [list, or "nothing"]
\`\`\``;

const PLAN_PROMPT = `Plan the change before any code is written. The brief and the acceptance criteria are in the workflow context above — treat them as settled; do not re-scope.

Read CLAUDE.md, docs/solutions/ and the code the feature touches. Then output:
\`\`\`
## Plan
Approach: [two or three sentences]
### Steps
1. [file or module — what changes]
…
### Each criterion → where it is made true
AC-1: [step N]
…
### Risks
[list, or "None"]
\`\`\`
Change nothing in the repo in this step.`;

export function seedFeatureBuilds({ now, stableId, insertWorkflow, step, cc, gate }: SeedKit): void {
  {
    const wfId = stableId(SMALL_BUILD_TEMPLATE);
    insertWorkflow.run(wfId, SMALL_BUILD_TEMPLATE,
      'A small feature: build it to its locked acceptance tests, in one step. NeonCore runs the tests after it and has the checklist reviewed.', now);
    step(wfId, randomUUID(), 'Build',
      'Make the locked acceptance tests pass without touching them; run the suite; commit.',
      300, 80, 'claude-code', { ...cc('backend'), workflowContext: true, prompt: BUILD_PROMPT }, []);
  }
  {
    const wfId = stableId(MEDIUM_BUILD_TEMPLATE);
    const s1 = randomUUID(), s2 = randomUUID(), s3 = randomUUID();
    insertWorkflow.run(wfId, MEDIUM_BUILD_TEMPLATE,
      'A medium feature: plan the change, build it to its locked acceptance tests, then the whole test suite must pass.', now);
    step(wfId, s1, 'Plan the change',
      'Map each acceptance criterion to the code that makes it true. Changes nothing.',
      300, 80, 'claude-code', { ...cc('architect'), workflowContext: true, prompt: PLAN_PROMPT }, []);
    step(wfId, s2, 'Build',
      'Make the locked acceptance tests pass without touching them, following the plan; commit.',
      300, 255, 'claude-code', { ...cc('backend'), prompt: `${BUILD_PROMPT}\n\nThe plan is above: follow it, and say where you deviated and why.` }, [s1]);
    step(wfId, s3, 'Run Tests',
      'The whole test suite — regressions included. Routes back to Build when anything fails (at most 2 more tries).',
      300, 430, 'quality-gate',
      { ...gate('test'), routingRules: [{ id: randomUUID(), condition: 'contains', value: 'STATUS: FAIL', nextStepId: s2 }], maxCycles: 2 }, [s2]);
  }
}
