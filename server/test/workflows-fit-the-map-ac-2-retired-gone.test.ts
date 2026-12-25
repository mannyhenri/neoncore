/**
 * AC-2 — When a template is retired, it shall leave the list to start from, and its past runs shall stay readable.
 * Expected: a database with the 'Epic: Task by Task' template and one finished run of it → after the boot
 * seed: no template named 'Epic: Task by Task' (GET /api/workflows lists none of the 8 as a template, the
 * planner is offered none of them), the run and its steps still returned by GET /api/workflows/<run id>.
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/workflows-fit-the-map-ac-2-retired-gone.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import db from '../src/db.ts';
import { runStandardTemplateSeed } from '../src/lib/templates/index.ts';
import { templateCatalogue } from '../src/lib/goal-pilot-prompts.ts';
import { startWorkflowApp } from './helpers/workflow-app.ts';
import { RETIRED, insertTemplate, insertRun, templateRows } from './helpers/workflows-fit-the-map.ts';

test("AC-2 · 'Epic: Task by Task' leaves the list after the seed; its finished run and its steps still read back", async () => {
  // An existing database: the old template, and a finished run of it.
  // (Today the boot seeds it; once retired it is not seeded, so the test puts the old row back itself.)
  const tid = templateRows('Epic: Task by Task')[0]?.id ?? insertTemplate('Epic: Task by Task');
  const { runId } = insertRun(tid, 'Epic: Task by Task', 'completed', 'DONE billing-1 · commit abc1');

  runStandardTemplateSeed(db);

  assert.deepEqual(templateRows('Epic: Task by Task'), [], "the template 'Epic: Task by Task' is still there after the seed");

  const app = await startWorkflowApp('fit-map-agent-2');
  try {
    const list = await (await fetch(`${app.base}/api/workflows?templates=true`)).json() as { name: string; templateId: string | null }[];
    const offered = list.filter((w) => !w.templateId).map((w) => w.name);
    for (const n of RETIRED) assert.ok(!offered.includes(n), `GET /api/workflows still offers "${n}" as a template`);

    const run = await fetch(`${app.base}/api/workflows/${runId}`);
    assert.equal(run.status, 200, 'the past run no longer reads back');
    const body = await run.json() as { id: string; name: string };
    assert.equal(body.id, runId);
    assert.equal(body.name, 'Epic: Task by Task');

    const v2 = await (await fetch(`${app.base}/api/workflows/v2/${runId}`)).json() as { workflow?: { id: string }; steps?: { result?: string }[] };
    assert.equal(v2.workflow?.id, runId);
    assert.ok(v2.steps && v2.steps.length === 1, "the past run's steps are gone");
    assert.equal(v2.steps![0].result, 'DONE billing-1 · commit abc1');
  } finally { app.close(); }

  const catalogue = templateCatalogue().map((t) => t.name);
  for (const n of RETIRED) assert.ok(!catalogue.includes(n), `the planner is still offered "${n}"`);
});
