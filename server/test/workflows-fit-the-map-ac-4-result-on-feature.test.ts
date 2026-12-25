/**
 * AC-4 (GUARD) — When a workflow tied to a stage finishes, its result shall be recorded on the feature's own page.
 * Expected: a Super QA run for 'Send invoice' completes with result 'QA passed: 4 of 4' → the feature's own
 * page data lists that run with 'QA passed: 4 of 4'; this works today and must keep working.
 *
 * The feature's page data: its row in GET /api/goals?projectId=… (its runs counted, its progress) and the
 * run it lists, read back with its steps from GET /api/workflows/v2/<run id>.
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/workflows-fit-the-map-ac-4-result-on-feature.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { Server } from 'node:http';
import db from '../src/db.ts';
import goalsRouter, { createFeature } from '../src/routes/goals.ts';
import workflowsRouter from '../src/routes/workflows.ts';
import { cloneTemplateAsRun } from '../src/lib/workflow-from-template.ts';
import { goalRunIds } from '../src/lib/goal-scope.ts';
import { installStubIO } from './helpers/stub-io.ts';

installStubIO();

test("AC-4 · Super QA for 'Send invoice' finishes with 'QA passed: 4 of 4' → the feature lists that run and its result", async () => {
  const t = new Date().toISOString();
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, created_at, updated_at)
              VALUES ('fit-billing-4', NULL, 'Billing', '', '/tmp/billing', '#fff', ?, ?)`).run(t, t);
  const feature = createFeature({ projectId: 'fit-billing-4', name: 'Send invoice', description: 'Email a PDF invoice' });
  const tpl = db.prepare("SELECT id FROM workflows WHERE name = 'Super QA' AND template_id IS NULL").get() as { id: string };
  const runId = cloneTemplateAsRun(tpl.id, 'fit-billing-4', '', { goalId: feature })!;

  // It finishes: every step done, the last with its result.
  const steps = db.prepare('SELECT id FROM workflow_steps WHERE workflow_id = ? ORDER BY position_y, position_x').all(runId) as { id: string }[];
  assert.ok(steps.length > 0);
  db.prepare("UPDATE workflow_steps SET status = 'completed', completed_at = ? WHERE workflow_id = ?").run(t, runId);
  db.prepare('UPDATE workflow_steps SET result = ? WHERE id = ?').run('QA passed: 4 of 4', steps[steps.length - 1].id);
  db.prepare("UPDATE workflows SET status = 'completed', completed_at = ? WHERE id = ?").run(t, runId);

  const app = express();
  app.use(express.json());
  app.use('/api/goals', goalsRouter);
  app.use('/api/workflows', workflowsRouter);
  let server!: Server;
  const base = await new Promise<string>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`)); });
  try {
    const list = await (await fetch(`${base}/api/goals?projectId=fit-billing-4`)).json() as { id: string; name: string; runCount: number; progress: { fraction: number | null; runsCounted: number } }[];
    const mine = list.find((g) => g.id === feature);
    assert.ok(mine, "the feature is not on its project's list");
    assert.equal(mine!.name, 'Send invoice');
    assert.equal(mine!.runCount, 1, 'the Super QA run is not counted on the feature');
    assert.equal(mine!.progress.runsCounted, 1);
    assert.equal(mine!.progress.fraction, 1, 'the finished run does not show as done on the feature');
    assert.deepEqual(goalRunIds(feature), [runId]);

    const run = await (await fetch(`${base}/api/workflows/v2/${runId}`)).json() as { workflow: { name: string; status: string }; steps: { result?: string }[] };
    assert.equal(run.workflow.name, 'Super QA');
    assert.equal(run.workflow.status, 'completed');
    assert.ok(run.steps.some((s) => s.result === 'QA passed: 4 of 4'), "the run's result 'QA passed: 4 of 4' is not recorded");
  } finally { server.close(); }
});
