/**
 * Shared by the acceptance tests of "Workflows that fit the map: retire, tie in or keep".
 *
 * THE CONTRACT these tests pin, in server/src/lib/templates/index.ts:
 *
 *   TEMPLATE_ANSWERS: Readonly<Record<string, 'retired' | 'kept'>>
 *       one answer for every workflow template of today (the 25 below), and nothing else
 *   RETIRED_TEMPLATE_NAMES            holds every name answered 'retired' (so each boot deletes it)
 *   STANDARD_TEMPLATE_NAMES           holds none of them (so no boot seeds one back)
 *   runStandardTemplateSeed(db)       deletes a retired template row — but NOT while a run of it is
 *                                     in progress (status running or paused): it leaves it, and logs
 *                                     a line naming the template and the run; a later seed, once no
 *                                     run of it is in progress, deletes it. Past runs are never deleted.
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/workflows-fit-the-map-ac-<n>-*.test.ts
 */
import { randomUUID } from 'node:crypto';
import db from '../../src/db.ts';

/** Retired: the goal-to-delivery flow does not use them. */
export const RETIRED = [
  'Product Strategy Session', 'Epic: Task by Task', 'Epic: Two Repos', 'CE Develop and Optimize',
  'QA Testing Guide', 'Jira Tasks Validation', 'CE: Phase 5 — QA', 'CE: Phase 6 — Ship',
] as const;

/** Kept: the feature pilot's own stages, the stage-tied ones, and the rest that still have a place. */
export const KEPT = [
  'Confer', 'Fast Lane: Build to Green', 'Resolve PR Conflicts',
  'Feature: Build', 'Feature: Plan & Build', 'CE: Phase 2 — Plan', 'CE: Phase 3 — Implement', 'CE: Phase 4 — Review',
  'Deep Research', 'Engineering Architecture Review', 'Super QA', 'Feature Validation', 'Release Documentation',
  'CE: Phase 7 — Compound', 'Bug Hunter', 'Bug Investigation', 'UX Audit & Simplify — Dashboard',
] as const;

/** A template row as an existing database holds it (template_id NULL). */
export function insertTemplate(name: string): string {
  const id = randomUUID();
  const t = new Date().toISOString();
  db.prepare(`INSERT INTO workflows (id, name, description, status, created_at, template_id)
              VALUES (?, ?, 'An older template', 'pending', ?, NULL)`).run(id, name, t);
  db.prepare(`INSERT INTO workflow_steps (id, workflow_id, name, executor_type, status, created_at)
              VALUES (?, ?, 'Work', 'agent', 'pending', ?)`).run(randomUUID(), id, t);
  return id;
}

/** A run of that template, with one step and its result. */
export function insertRun(templateId: string, name: string, status: 'running' | 'paused' | 'completed', result = 'All tasks done'): { runId: string; stepId: string } {
  const runId = randomUUID();
  const stepId = randomUUID();
  const t = new Date().toISOString();
  db.prepare(`INSERT INTO workflows (id, name, description, status, created_at, started_at, completed_at, template_id, run_number)
              VALUES (?, ?, '', ?, ?, ?, ?, ?, 1)`).run(runId, name, status, t, t, status === 'completed' ? t : null, templateId);
  db.prepare(`INSERT INTO workflow_steps (id, workflow_id, name, executor_type, status, result, created_at, completed_at)
              VALUES (?, ?, 'Work', 'agent', ?, ?, ?, ?)`).run(stepId, runId, status === 'completed' ? 'completed' : 'running', status === 'completed' ? result : '', t, status === 'completed' ? t : null);
  return { runId, stepId };
}

export const templateRows = (name: string): { id: string }[] =>
  db.prepare('SELECT id FROM workflows WHERE name = ? AND template_id IS NULL').all(name) as { id: string }[];
