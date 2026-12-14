/**
 * QA COMPARES THE RESULT WITH THE MOCKUP — and says how it went (NeonCore 2.0 plan, §5). It used to
 * put two screenshots side by side and leave the judging to the person. Now the QA runner measures
 * how alike they are (packages/qa-runner compare) and the comparison carries a verdict and a picture
 * of where they differ:  ≥ 90% alike → matches · ≥ 70% → partly · below → looks different.
 * Still advisory: it never fails QA (a built page has real data a mockup does not).
 */
import './helpers/isolated-db.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import db from '../src/db.js';
import { installStubIO } from './helpers/stub-io.js';
import { createFeature } from '../src/routes/goals.ts';
import { setMockupSender, requestMockup, submitMockup, approveMockup } from '../src/lib/mockups.ts';
import { setMockupShooter, setMockupDiffer, compareWithMockup, comparisonShot, mockupVerdict } from '../src/lib/qa/mockup-compare.ts';
import { createTarget } from '../src/lib/qa/store.ts';

installStubIO();
setMockupSender(() => ({ ok: true, queued: false }));
const ISO = new Date().toISOString();
let n = 0;
function approved(): string {
  const pid = `mv-${++n}`;
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,NULL,?,'','','#fff',?,?)`).run(pid, `P${n}`, ISO, ISO);
  const gid = createFeature({ projectId: pid, name: 'Invoices', description: '' });
  const { mockup } = requestMockup(gid, 'a');
  submitMockup(mockup.id, { html: '<h1>Invoices</h1>', pagePath: '/invoices' });
  approveMockup(mockup.id);
  createTarget({ name: 'app', baseUrl: 'http://127.0.0.1:5998', allowHosts: ['127.0.0.1:5998'], projectId: pid });
  return gid;
}
setMockupShooter(async ({ outDir }) => {
  fs.mkdirSync(outDir, { recursive: true });
  for (const f of ['mockup.png', 'page.png']) fs.writeFileSync(path.join(outDir, f), 'png');
  return { mockupShot: path.join(outDir, 'mockup.png'), pageShot: path.join(outDir, 'page.png') };
});

test('every band: the verdict for how alike they are', () => {
  const CASES: [number, string][] = [[1, 'matches'], [0.9, 'matches'], [0.89, 'partly'], [0.7, 'partly'], [0.69, 'different'], [0, 'different'], [-1, '']];
  for (const [s, v] of CASES) assert.equal(mockupVerdict(s), v, String(s));
});

test('a comparison measures the two pictures, keeps the verdict and the picture of the differences', async () => {
  const seen: [string, string][] = [];
  setMockupDiffer(async ({ a, b, outDir }) => { seen.push([a, b]); fs.writeFileSync(path.join(outDir, 'diff.png'), 'png'); return { similarity: 0.74, diff: path.join(outDir, 'diff.png') }; });
  const c = await compareWithMockup(approved());
  assert.equal(seen.length, 1);
  assert.match(seen[0][0], /mockup\.png$/); assert.match(seen[0][1], /page\.png$/);
  assert.equal(c.similarity, 0.74);
  assert.equal(c.verdict, 'partly');
  assert.ok(c.hasDiffShot);
  assert.ok(comparisonShot(c.id, 'diff'));
});

test('the measuring fails, or a picture is missing: the comparison says why, and has no verdict', async () => {
  setMockupDiffer(async () => ({ error: 'chromium is not installed' }));
  const c = await compareWithMockup(approved());
  assert.equal(c.verdict, '');
  assert.match(c.error, /could not measure: chromium is not installed/);

  setMockupShooter(async () => ({ error: 'page: refused' }));
  let measured = false;
  setMockupDiffer(async () => { measured = true; return { similarity: 1 }; });
  const d = await compareWithMockup(approved());
  assert.equal(measured, false, 'nothing to measure without both pictures');
  assert.equal(d.verdict, '');
});
