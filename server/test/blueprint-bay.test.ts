/**
 * BLUEPRINT BAY — a mockup per feature, approved before the build (NeonCore 2.0 plan, §5).
 *
 * REQUESTED:
 *   - "Each UI feature gets a mockup from Claude (design artifact), built on the project's design system."
 *   - "Store the mockup on the feature and approve it before the build (optional for small features)."
 *   - "Give the approved mockup to the build agents, and have QA compare the result against it."
 */
import './helpers/isolated-db.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import db from '../src/db.js';
import { installStubIO } from './helpers/stub-io.js';
import { createFeature } from '../src/routes/goals.ts';
import {
  setMockupSender, requestMockup, submitMockup, approveMockup, skipMockup, currentMockup, mockupGate, mockupStageContext, MOCKUP_FILE,
} from '../src/lib/mockups.ts';
import { listFeatureFiles } from '../src/lib/feature-files.ts';
import { createPilotRow } from '../src/lib/goal-pilot.ts';
import { startPilot } from '../src/lib/goal-pilot-runner.ts';
import { setMockupShooter, compareWithMockup, mockupComparison, comparisonShot, sweepMockupComparisons } from '../src/lib/qa/mockup-compare.ts';
import { createTarget, insertRun } from '../src/lib/qa/store.ts';

installStubIO();
const sent: string[] = [];
setMockupSender((_a, prompt) => { sent.push(prompt); return { ok: true, queued: false }; });
const ISO = new Date().toISOString();
let n = 0;
function feature(): { pid: string; gid: string } {
  const pid = `bp-${++n}`;
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,NULL,?,'','','#fff',?,?)`).run(pid, `P${n}`, ISO, ISO);
  const gid = createFeature({ projectId: pid, name: 'Export invoices as CSV', description: 'A button on the invoices page' });
  db.prepare("UPDATE goals SET acceptance_criteria = 'AC-1: When there are no invoices, the system shall show an empty state.' WHERE id = ?").run(gid);
  return { pid, gid };
}
const PAGE = '<!doctype html><html><head><style>.b{color:red}</style></head><body><h1>Invoices</h1><button class="b">Export CSV</button><script>steal()</script></body></html>';

test('the request: the feature, its criteria, the design system (or how to do without), one HTML page back', () => {
  const { gid } = feature();
  const { mockup } = requestMockup(gid, 'agent-1');
  assert.equal(mockup.status, 'pending');
  const prompt = sent.at(-1)!;
  assert.match(prompt, /\[NeonCore mockup request /);
  assert.match(prompt, /Export invoices as CSV/);
  assert.match(prompt, /AC-1: When there are no invoices/);
  assert.match(prompt, /no design system yet/);
  assert.match(prompt, /neoncore_submit_mockup/);
  assert.match(prompt, /canvasUrl/, 'the request does not offer a Claude design artifact link');
});

test('a submitted page is kept without its scripts; a bad link or path is dropped with a note', () => {
  const { gid } = feature();
  const { mockup } = requestMockup(gid, 'a');
  const out = submitMockup(mockup.id, { html: PAGE, pagePath: 'invoices', canvasUrl: 'http://not-https.example', notes: 'Two states' });
  assert.equal(out.mockup.status, 'ready');
  assert.doesNotMatch(out.mockup.html, /<script|steal\(\)/);
  assert.equal(out.mockup.pagePath, '/invoices');
  assert.equal(out.mockup.canvasUrl, '');
  assert.ok(out.notes.some((x) => /canvasUrl/.test(x)));
  assert.throws(() => submitMockup(mockup.id, { html: PAGE }), /not waiting/);
});

test('approve: the page goes to the build as a file of the feature, and the stage context says to build to it', () => {
  const { gid } = feature();
  const { mockup } = requestMockup(gid, 'a');
  submitMockup(mockup.id, { html: PAGE, pagePath: '/invoices' });
  assert.equal(mockupStageContext(gid), '', 'a mockup not yet approved reached the build');
  approveMockup(mockup.id);
  const files = listFeatureFiles(gid).filter((f) => f.name === MOCKUP_FILE);
  assert.equal(files.length, 1);
  const ctx = mockupStageContext(gid);
  assert.match(ctx, /## Approved mockup/);
  assert.match(ctx, new RegExp(MOCKUP_FILE.replace('.', '\\.')));
  assert.match(ctx, /\/invoices/);
});

test('a new round carries the notes and the previous page; the old approval stops reaching the build', () => {
  const { gid } = feature();
  const first = requestMockup(gid, 'a').mockup;
  submitMockup(first.id, { html: PAGE });
  approveMockup(first.id);
  const second = requestMockup(gid, 'a', 'Make the button primary').mockup;
  assert.equal(second.round, 2);
  assert.match(sent.at(-1)!, /Make the button primary/);
  assert.ok(sent.at(-1)!.includes(`/api/mockups/${first.id}/html`), 'the previous page is not offered');
  assert.equal(listFeatureFiles(gid).filter((f) => f.name === MOCKUP_FILE).length, 0, 'the replaced mockup still goes to the build');
  assert.equal(mockupStageContext(gid), '');
  assert.throws(() => requestMockup(feature().gid, 'a', 'notes without a mockup'), /no mockup to change/);
});

test('the gate: medium and large wait for a mockup in progress; small never waits; approve or skip opens it', () => {
  const { gid } = feature();
  assert.equal(mockupGate(gid, 'medium'), '', 'a feature with no mockup was held');
  const { mockup } = requestMockup(gid, 'a');
  assert.match(mockupGate(gid, 'medium'), /still being drawn/);
  assert.match(mockupGate(gid, 'large'), /still being drawn/);
  assert.equal(mockupGate(gid, 'small'), '', 'a small feature waited for its mockup');
  submitMockup(mockup.id, { html: PAGE });
  assert.match(mockupGate(gid, 'medium'), /waiting for your review/);
  approveMockup(mockup.id);
  assert.equal(mockupGate(gid, 'medium'), '');

  const other = feature().gid;
  requestMockup(other, 'a');
  skipMockup(other);
  assert.equal(currentMockup(other)!.status, 'skipped');
  assert.equal(mockupGate(other, 'medium'), '');
});

test('the gate holds the build where it starts: startPilot refuses while the mockup waits', () => {
  const { gid } = feature();
  const pilot = createPilotRow({ goalId: gid, plannerAgentId: '', intake: { goal: 'Export', workType: 'feature', size: 'medium' } });
  const plan = {
    brief: { slug: 'export', summary: 'x.', successMetric: '', inScope: '', outOfScope: '', invariants: '', assumptions: '', size: 'medium' },
    stages: [], criteria: [{ id: 'AC-1', text: 'When x, the system shall y.', expect: 'x → y', verify: 'checklist' }],
  };
  db.prepare("UPDATE goal_pilots SET phase = 'staffing', plan = ? WHERE id = ?").run(JSON.stringify(plan), pilot.id);
  requestMockup(gid, 'a');
  assert.throws(() => startPilot(pilot.id, { repos: [], assignments: {} }), /Not yet: its mockup is still being drawn/);
});

test('QA puts the built page beside the approved mockup — after a finished QA run, once per run', async () => {
  const { pid, gid } = feature();
  const { mockup } = requestMockup(gid, 'a');
  submitMockup(mockup.id, { html: PAGE, pagePath: '/invoices' });
  await assert.rejects(compareWithMockup(gid), /no approved mockup/);
  approveMockup(mockup.id);
  await assert.rejects(compareWithMockup(gid), /no QA target/);

  const target = createTarget({ name: 'app', baseUrl: 'http://127.0.0.1:5999', allowHosts: ['127.0.0.1:5999'], projectId: pid });
  const shots: { url: string; html: string }[] = [];
  setMockupShooter(async ({ html, url, outDir }) => {
    shots.push({ url, html });
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'mockup.png'), 'png'); fs.writeFileSync(path.join(outDir, 'page.png'), 'png');
    return { mockupShot: path.join(outDir, 'mockup.png'), pageShot: path.join(outDir, 'page.png') };
  });
  const c = await compareWithMockup(gid);
  assert.equal(shots[0].url, 'http://127.0.0.1:5999/invoices', 'the built page was not taken at the mockup\'s path');
  assert.doesNotMatch(shots[0].html, /<script/);
  assert.ok(c.hasMockupShot && c.hasPageShot);
  assert.equal(mockupComparison(gid)!.id, c.id);
  assert.ok(comparisonShot(c.id, 'page'));

  // After a finished feature QA run: compared once for that run.
  const run = insertRun(target.id, 'run', [], '', '');
  db.prepare("UPDATE qa_runs SET status = 'passed' WHERE id = ?").run(run.id);
  db.prepare(`INSERT INTO qa_feature_links (goal_id, target_id, test_id, criteria_hash, epic_ran_for, last_run_id, updated_at) VALUES (?,?,?,?,?,?,?)`)
    .run(gid, target.id, 't', 'h', '', run.id, ISO);
  assert.deepEqual(await sweepMockupComparisons(), [gid]);
  assert.deepEqual(await sweepMockupComparisons(), [], 'the same run was compared twice');
  setMockupShooter(null);
});
