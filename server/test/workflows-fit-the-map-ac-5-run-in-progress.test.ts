/**
 * AC-5 — When a template has a run in progress, it shall not be retired.
 * Expected: 'Epic: Task by Task' has a run 'Billing epic' with status running → the boot seed keeps the
 * template and logs that it was not retired because run 'Billing epic' is in progress; after that run
 * completes, the next seed deletes the template.
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/workflows-fit-the-map-ac-5-run-in-progress.test.ts
 */
import './helpers/isolated-db.ts';
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import db from '../src/db.ts';
import { runStandardTemplateSeed } from '../src/lib/templates/index.ts';
import { insertTemplate, insertRun, templateRows } from './helpers/workflows-fit-the-map.ts';

function seedAndCapture(): string[] {
  const lines: string[] = [];
  const grab = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
  const log = mock.method(console, 'log', grab);
  const warn = mock.method(console, 'warn', grab);
  const info = mock.method(console, 'info', grab);
  try { runStandardTemplateSeed(db); } finally { log.mock.restore(); warn.mock.restore(); info.mock.restore(); }
  return lines;
}

test("AC-5 · 'Epic: Task by Task' with 'Billing epic' running is kept and the log names the run; once it completes, the next seed retires it", () => {
  const tid = templateRows('Epic: Task by Task')[0]?.id ?? insertTemplate('Epic: Task by Task');
  const { runId } = insertRun(tid, 'Billing epic', 'running');

  const lines = seedAndCapture();
  assert.equal(templateRows('Epic: Task by Task').length, 1, 'the template was removed while its run is in progress');
  assert.equal(templateRows('Epic: Task by Task')[0].id, tid, 'the template the run belongs to was replaced');
  const said = lines.find((l) => l.includes('Epic: Task by Task') && l.includes('Billing epic'));
  assert.ok(said, `no log line names the template and its run in progress:\n${lines.join('\n')}`);
  assert.match(said!, /in progress/i);
  assert.match(said!, /not retired/i);

  db.prepare("UPDATE workflows SET status = 'completed', completed_at = ? WHERE id = ?").run(new Date().toISOString(), runId);
  seedAndCapture();
  assert.deepEqual(templateRows('Epic: Task by Task'), [], 'the template is still there after its run completed');
  assert.ok(db.prepare('SELECT 1 FROM workflows WHERE id = ?').get(runId), "the run 'Billing epic' was deleted with its template");
});
