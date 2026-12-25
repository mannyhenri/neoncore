/**
 * AC-3 (GUARD) — When a workflow tied to a stage is started from that stage, it shall open with the
 * project, goal and feature filled in.
 * Expected: Super QA started for feature 'Send invoice' of project 'Billing' (as the stage starts it
 * today) → the run carries project 'Billing' and feature 'Send invoice' with nothing typed; this works
 * today and must keep working.
 *
 * "As it starts today": a run launched for a feature goes through cloneTemplateAsRun with the project
 * and the feature (opts.goalId) — the one path every launch for a feature uses (lib/workflow-from-template.ts).
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/workflows-fit-the-map-ac-3-stage-start.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import db from '../src/db.ts';
import { cloneTemplateAsRun } from '../src/lib/workflow-from-template.ts';
import { createFeature } from '../src/routes/goals.ts';
import { goalRunIds } from '../src/lib/goal-scope.ts';

test("AC-3 · Super QA for 'Send invoice' of 'Billing' carries the project and the feature, with nothing typed", () => {
  const t = new Date().toISOString();
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, created_at, updated_at)
              VALUES ('fit-billing', NULL, 'Billing', '', '/tmp/billing', '#fff', ?, ?)`).run(t, t);
  const feature = createFeature({ projectId: 'fit-billing', name: 'Send invoice', description: 'Email a PDF invoice' });
  const tpl = db.prepare("SELECT id FROM workflows WHERE name = 'Super QA' AND template_id IS NULL").get() as { id: string } | undefined;
  assert.ok(tpl, 'Super QA is not a template');

  const runId = cloneTemplateAsRun(tpl!.id, 'fit-billing', '', { goalId: feature });
  assert.ok(runId, 'the run was not created');

  const run = db.prepare(`SELECT w.name, w.template_id, p.name AS project, g.name AS feature
                            FROM workflows w LEFT JOIN projects p ON p.id = w.project_id LEFT JOIN goals g ON g.id = w.goal_id
                           WHERE w.id = ?`).get(runId) as { name: string; template_id: string; project: string; feature: string };
  assert.equal(run.name, 'Super QA');
  assert.equal(run.template_id, tpl!.id);
  assert.equal(run.project, 'Billing');
  assert.equal(run.feature, 'Send invoice');
  assert.deepEqual(goalRunIds(feature), [runId], "the run is not one of the feature's runs");
});
