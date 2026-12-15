/**
 * "HOW BIG IS IT?" CAN BE CHANGED (NeonCore 2.0, "Simplify feature runs") — the size decides the
 * process (lib/feature-tiers.ts), and the person may know better than the first guess.
 *
 *   before the build (scoping → staffing)  any size: the plan is made again for it — NeonCore's
 *                                           build for small and medium, the planner's for large —
 *                                           as long as the criteria fit the size
 *   the build under way (running, paused)  only UP: the next tier's build goes in before the review,
 *                                           as a failed check would do it, the step recorded
 *   finished (completed, cancelled)        refused
 */
import db from '../db.js';
import { getPilot, setPhase, PilotError, type GoalPilot } from './goal-pilot.js';
import { featureSize, overBudget } from './acceptance-contract.js';
import { TIER_ORDER, tierOf } from './feature-tiers.js';
import { planAfterScope, emitPilotUpdate } from './goal-pilot-runner.js';
import { raiseTierByHand } from './acceptance-runner.js';

export function resizePilot(pilotId: string, raw: unknown): GoalPilot {
  const size = featureSize(raw);
  if (!size) throw new PilotError('size must be small, medium or large', 400);
  const pilot = getPilot(pilotId);
  if (!pilot) throw new PilotError('pilot not found', 404);
  const now = tierOf(pilot);
  if (size === now) return pilot;
  if (pilot.phase === 'completed' || pilot.phase === 'cancelled') {
    throw new PilotError(`this feature's pipeline is ${pilot.phase} — its size cannot change now`, 409);
  }

  if (pilot.phase === 'running' || pilot.phase === 'paused') {
    if (TIER_ORDER.indexOf(size) < TIER_ORDER.indexOf(now)) {
      throw new PilotError(`its build is under way as a ${now} feature — it can only move up a size now`, 409);
    }
    while (TIER_ORDER.indexOf(tierOf(getPilot(pilotId)!)) < TIER_ORDER.indexOf(size)) {
      if (!raiseTierByHand(pilotId)) break;
    }
    emitPilotUpdate(pilotId);
    return getPilot(pilotId)!;
  }

  // Before the build: the size is the person's, and the plan is made again for it.
  const count = pilot.criteria?.length ?? 0;
  if (overBudget(count, size)) {
    throw new PilotError(`this feature has ${count} acceptance criteria; a ${size} feature takes at most ${budgetOf(size)} — remove or merge some first`, 400);
  }
  const intake = { ...pilot.intake, size };
  const brief = pilot.brief ? { ...pilot.brief, size } : null;
  const row = db.prepare('SELECT brief, plan FROM goal_pilots WHERE id = ?').get(pilotId) as { brief: string; plan: string };
  // An accepted plan carries the size too (it is read first): it changes with the rest.
  const plan = pilot.plan ? { ...pilot.plan, brief: { ...pilot.plan.brief, size } } : null;
  db.prepare("UPDATE goal_pilots SET intake = ?, brief = ?, plan = ?, tier = '', updated_at = ? WHERE id = ?")
    .run(JSON.stringify(intake), brief ? JSON.stringify(brief) : row.brief, plan ? JSON.stringify(plan) : row.plan, new Date().toISOString(), pilotId);
  if (pilot.phase === 'proposed' || pilot.phase === 'staffing' || pilot.phase === 'planning') {
    setPhase(pilotId, 'planning');
    planAfterScope(pilotId);
  }
  emitPilotUpdate(pilotId);
  return getPilot(pilotId)!;
}

function budgetOf(size: Parameters<typeof overBudget>[1]): number {
  for (let n = 0; ; n++) if (overBudget(n + 1, size)) return n;
}
