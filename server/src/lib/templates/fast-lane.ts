/**
 * Fast Lane: Build to Green — the default lane for a new feature.
 *
 *   criteria → locked tests → BUILD TO GREEN → suite → done
 *
 * One agent step that makes the locked acceptance tests pass, then a server-run `suite` step
 * (lib/suite-step.ts) that sends a red suite back to it. No Work Standard Check and no report
 * step: the locked tests and the suite ARE the verification here, and NeonCore runs both itself.
 * The Stop hook and the report validation are untouched — the build step still ends with its
 * completion report like any other dispatch.
 *
 * The attempts are counted in ONE place: three in all, whether an attempt was spent inside the run
 * (suite red → back to the build) or after it (a locked test still failing → the stage is sent
 * round again). lib/goal-pilot-runner.ts lowers this step's `maxRetries` by what the stage has
 * already used, so the two never add up to more than three.
 *
 * NO IMPORT OF `../../db.js` HERE: lib/workflow-report.ts reads the name below, and db.ts imports
 * that module in its own body.
 */
import { randomUUID } from 'crypto';
import type { SeedKit } from './kit.js';

export const FAST_LANE_TEMPLATE = 'Fast Lane: Build to Green';

/** Attempts a fast-lane build gets, suite failures included, before a person is asked. */
export const FAST_LANE_MAX_ATTEMPTS = 3;

export function seedFastLane({ now, stableId, insertWorkflow, step, cc, gate }: SeedKit): void {
  const wfId = stableId(FAST_LANE_TEMPLATE);
  const s1 = randomUUID(), s2 = randomUUID();
  insertWorkflow.run(wfId, FAST_LANE_TEMPLATE,
    'The default lane for a new feature: build until the locked acceptance tests pass → NeonCore runs the full suite. Up to 3 attempts, then it asks you. No gate step, no report step.', now);

  step(wfId, s1, 'Build to green',
    'Implement the feature until every locked acceptance test passes.',
    300, 80, 'claude-code',
    {
      ...cc('backend'),
      prompt: 'Build this feature until its locked acceptance tests pass.\n\nThe run\'s context lists the acceptance criteria, the locked test files and the command that runs each one. They are the definition of done.\n\n1. Read the criteria and the locked tests before writing anything.\n2. Implement the smallest change that makes every locked test pass. Follow the conventions of the code you are in.\n3. Run each locked test command yourself, then the repository\'s own test suite. Fix what you broke.\n4. NEVER edit, move, skip or delete a locked test file — NeonCore hashes them and stops the feature if one changes. If a test looks wrong, say so in your report instead.\n5. If the context carries the output of a previous failed attempt, start from that output: it is what is still red.\n\nNeonCore runs the locked tests and the full suite itself when you finish; a red result comes back to you with its output. Report what you changed and the real output of the commands you ran.',
    }, []);

  step(wfId, s2, 'Full suite',
    'NeonCore runs the repository\'s test suite; a red suite goes back to the build.',
    300, 255, 'suite',
    {
      ...gate('test'), maxRetries: FAST_LANE_MAX_ATTEMPTS - 1, fallbackGate: 'test',
      routingRules: [{ id: randomUUID(), condition: 'contains', value: 'STATUS: FAIL', nextStepId: s1 }],
    }, [s1]);
}
