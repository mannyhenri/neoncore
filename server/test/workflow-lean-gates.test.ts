/**
 * THE FOUR OPEN ITEMS OF THE WORKFLOW REVIEW, CLOSED (docs/analysis/workflow-prompt-review.md, 2026-12-15).
 *
 * The owner's answers: "Yes to 1 and 3. 2. yes done is right. 4. Make the process leaner."
 *
 * SCOPE:
 *   L1 a decision choice can skip what follows: `skip: 'next'` skips the steps that wait on the
 *      decision, `skip: 'rest'` ends the run; reopening the decision puts them back;
 *   L2 no agent step only asks the person a question: Deep Research's "Create in Jira?" and CE Phase 6's
 *      "Merge Gate" are decision steps; "Recovery Action" does not run when the canary is all clear;
 *      no agent prompt asks the person to reply YES / NO;
 *   L3 Jira Tasks Validation moves a task that meets its requirements to "Done" — no "In QA" anywhere;
 *   L4 no gate carries a loop-back rule that changes nothing (its target is the step the gate already
 *      retries);
 *   L5 the progress-doc format is written once (templates/kit.ts), and every epic loop still gets it.
 * SET-BASED: L2–L5 iterate the seeded registry or the template sources.
 */
import './helpers/isolated-db.ts';
import './helpers/with-retired-templates.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import db from '../src/db.ts';
import { decideStep, undecideStep } from '../src/lib/workflow-resolve.ts';

type Row = { wfId: string; wf: string; id: string; name: string; description: string; type: string; cfg: string; deps: string };
const rows = db.prepare(`
  SELECT w.id wfId, w.name wf, w.description wfDesc, s.id, s.name, s.description, s.executor_type type, s.executor_config cfg, s.depends_on deps
    FROM workflows w JOIN workflow_steps s ON s.workflow_id = w.id
   WHERE w.template_id IS NULL`).all() as (Row & { wfDesc: string })[];
const steps = rows.map((r) => ({ ...r, c: JSON.parse(r.cfg || '{}') as Record<string, unknown>, dependsOn: JSON.parse(r.deps || '[]') as string[] }));
const stepOf = (wf: string, name: string) => steps.find((s) => s.wf === wf && s.name === name);
const AGENT_TYPES = new Set(['claude-code', 'agent', 'codex']);

test('L1 · a decision choice skips the next step, or ends the run; reopening it puts them back', () => {
  const now = new Date().toISOString();
  const ins = db.prepare(`INSERT INTO workflow_steps (id, workflow_id, name, status, executor_type, executor_id, executor_config, auto_advance, position_y, created_at, depends_on)
                          VALUES (?, 'lg-wf', ?, ?, ?, '', ?, 1, ?, ?, ?)`);
  db.prepare(`INSERT INTO workflows (id, name, description, status, created_at) VALUES ('lg-wf', 'Lean', '', 'running', ?)`).run(now);
  const opts = JSON.stringify({ question: 'Go?', options: [
    { id: 'go', label: 'Go' }, { id: 'skip', label: 'Skip it', skip: 'next' }, { id: 'stop', label: 'Stop here', skip: 'rest' }] });
  ins.run('d', 'Decide', 'running', 'decision', opts, 0, now, '[]');
  ins.run('a', 'Act', 'pending', 'claude-code', '{}', 1, now, '["d"]');
  ins.run('n', 'Notify', 'pending', 'connector', '{}', 2, now, '["a"]');
  const st = (id: string) => (db.prepare('SELECT status FROM workflow_steps WHERE id = ?').get(id) as { status: string }).status;

  assert.ok(decideStep('d', 'skip').ok);
  assert.equal(st('a'), 'skipped', 'the step waiting on the decision is skipped');
  assert.equal(st('n'), 'pending', 'what comes after it still runs');
  assert.ok(undecideStep('d').ok);
  assert.equal(st('a'), 'pending', 'reopening the decision puts it back');

  assert.ok(decideStep('d', 'stop').ok);
  assert.deepEqual([st('a'), st('n')], ['skipped', 'skipped'], 'the rest of the run is skipped');
  assert.ok(undecideStep('d').ok);
  assert.deepEqual([st('a'), st('n')], ['pending', 'pending']);

  assert.ok(decideStep('d', 'go').ok);
  assert.deepEqual([st('a'), st('n')], ['pending', 'pending'], 'a plain choice skips nothing');
});

test('L2 · no agent step only asks the person something', () => {
  const jira = stepOf('Deep Research', 'Create in Jira?')!;
  assert.equal(jira.type, 'decision');
  assert.ok((jira.c.options as { skip?: string }[]).some((o) => o.skip === 'next'), 'No skips the Jira work');
  const create = steps.find((s) => s.wf === 'Deep Research' && s.dependsOn.includes(jira.id))!;
  assert.ok(AGENT_TYPES.has(create.type) && !/AskUserQuestion/.test(String(create.c.prompt)), 'the Jira work runs only on Yes, and asks nothing');

  const merge = stepOf('CE: Phase 6 — Ship', 'Merge Gate')!;
  assert.equal(merge.type, 'decision');
  assert.ok(!merge.c.recommendation, 'a merge is always a person\'s call');
  assert.ok((merge.c.options as { skip?: string }[]).some((o) => o.skip === 'rest'));

  const canary = stepOf('CE: Phase 6 — Ship', 'Canary Decision')!;
  assert.equal((canary.c.options as { id: string; skip?: string }[]).find((o) => o.id === 'all-clear')?.skip, 'next', 'all clear: no recovery run');
  assert.doesNotMatch(String(stepOf('CE: Phase 6 — Ship', 'Recovery Action')!.c.prompt), /ALL CLEAR/i);

  const asks = steps.filter((s) => AGENT_TYPES.has(s.type) && /Reply YES|YES\/NO|\bYES or NO\b/i.test(String(s.c.prompt ?? '')));
  assert.deepEqual(asks.map((s) => `${s.wf} / ${s.name}`), []);
});

test('L3 · Jira Tasks Validation moves a task that meets its requirements to Done', () => {
  const jira = rows.filter((r) => r.wf === 'Jira Tasks Validation');
  const text = [jira[0].wfDesc, ...jira.map((r) => `${r.description}\n${r.cfg}`)].join('\n');
  assert.doesNotMatch(text, /In QA/);
  assert.match(text, /"Done"|to Done/);
});

test('L4 · no gate has a loop-back rule that changes nothing', () => {
  const dead: string[] = [];
  for (const s of steps) {
    for (const r of (s.c.routingRules as { nextStepId: string }[] | undefined) ?? []) {
      if (['suite', 'quality-gate', 'review-gate'].includes(s.type) && s.dependsOn.includes(r.nextStepId)) dead.push(`${s.wf} / ${s.name}`);
    }
  }
  assert.deepEqual(dead, []);
});

test('L5 · the progress-doc format is written once, and every epic loop gets it', () => {
  const dir = path.join(import.meta.dirname, '../src/lib/templates');
  const defs = fs.readdirSync(dir).filter((f) => /ID \| Title \|/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
  assert.deepEqual(defs, ['kit.ts']);
  for (const wf of ['Epic: Task by Task', 'CE Develop and Optimize', 'Epic: Two Repos']) {
    assert.ok(steps.some((s) => s.wf === wf && /docs\/progress\/<[A-Z-]+>\.md.*ID \| Title \|.*TODO, DONE, BLOCKED/s.test(String(s.c.prompt ?? ''))), `${wf} lost the format`);
  }
});
