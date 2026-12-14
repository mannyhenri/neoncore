/**
 * The architecture page is drawn FROM the planner notes, and says when the two have drifted.
 *
 * REQUESTED (NeonCore 2.0 plan, §6): "Generate the architecture diagram page from the notes so the two
 * stay in sync." The project keeps the architecture twice — `architecture` (plain-text notes the
 * planner reads) and `architecture_html` (the page with diagrams). Before this, only Generate with AI
 * wrote the page, so editing the notes by hand, or a plan import replacing them, left the page
 * describing something else with nothing to say so.
 *
 * SET-BASED: every path that writes `projects.architecture` must leave the page flagged as out of
 * date, and every path that draws the page must clear it:
 *   writers of the notes  PUT /api/projects/:id · applyImport (codebase) · writeProjectContext (plan)
 *   writer of the page    applyImport with the page kept
 * And the request that draws the page hands the cartridge the current notes to draw it from.
 */
import './helpers/isolated-db.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import db from '../src/db.js';
import { installStubIO } from './helpers/stub-io.js';
import { createImportRow, submitImport, applyImport, buildImportPrompt } from '../src/lib/project-import.ts';
import { writeProjectContext } from '../src/lib/plan-scope.ts';
import projectsRouter from '../src/routes/projects.ts';

installStubIO();
const ISO = new Date().toISOString();
let n = 0;
function project(architecture = ''): string {
  const id = `archsync-${++n}`;
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, created_at, updated_at, architecture)
              VALUES (?,NULL,?,'','/tmp/archsync-repo','#fff',?,?,?)`).run(id, `proj ${id}`, ISO, ISO, architecture);
  return id;
}
const PAGE = '<!doctype html><html><body><h1>How it is built</h1><svg viewBox="0 0 10 10"></svg></body></html>';

const app = express();
app.use(express.json());
app.use('/api/projects', projectsRouter);
const server = app.listen(0, '127.0.0.1');
const base = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

async function stale(pid: string): Promise<boolean | undefined> {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  const body = await (await fetch(`${base()}/api/projects/${pid}`)).json() as { project: { architecturePageStale?: boolean } };
  return body.project.architecturePageStale;
}
function drawPage(pid: string, notes: string) {
  const imp = createImportRow(pid, 'a', ['architecture']);
  submitImport(imp.id, { architecture: notes, architectureHtml: PAGE });
  applyImport(imp.id, { architecture: notes, architectureHtml: true });
}
async function putNotes(pid: string, architecture: string) {
  const r = await fetch(`${base()}/api/projects/${pid}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ architecture }) });
  assert.equal(r.status, 200);
}

test('a page drawn with its notes is in sync', async () => {
  const pid = project();
  drawPage(pid, 'API → queue → workers');
  assert.equal(await stale(pid), false);
});

test('no page: nothing to be out of date', async () => {
  const pid = project('notes only');
  assert.equal(await stale(pid), false);
});

test('every writer of the notes flags the page: PUT, the codebase import, the plan import', async () => {
  // 1. Edited by hand.
  const a = project();
  drawPage(a, 'API → queue → workers');
  await putNotes(a, 'API → queue → workers → cache');
  assert.equal(await stale(a), true, 'editing the notes by hand left the page looking current');

  // 2. A codebase import that keeps new notes but NOT the page.
  const b = project();
  drawPage(b, 'v1');
  const imp = createImportRow(b, 'a', ['architecture']);
  submitImport(imp.id, { architecture: 'v2', architectureHtml: PAGE });
  applyImport(imp.id, { architecture: 'v2' });
  assert.equal(await stale(b), true, 'notes kept without the page left the page looking current');

  // 3. A plan read from a document replaces the notes.
  const c = project();
  drawPage(c, 'v1');
  writeProjectContext(c, { architecture: 'from the plan document' }, new Set(['architecture']), ISO);
  assert.equal(await stale(c), true, 'a plan import replacing the notes left the page looking current');
});

test('saving the project without touching the notes does not flag the page', async () => {
  const pid = project();
  drawPage(pid, 'API → queue → workers');
  await putNotes(pid, 'API → queue → workers');
  const r = await fetch(`${base()}/api/projects/${pid}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'renamed' }) });
  assert.equal(r.status, 200);
  assert.equal(await stale(pid), false);
});

test('redrawing the page brings it back in sync — also when only the page is kept', async () => {
  const pid = project();
  drawPage(pid, 'v1');
  await putNotes(pid, 'v2 edited by hand');
  assert.equal(await stale(pid), true);
  // The cartridge drew the page from the current notes (see the prompt test); the person keeps the page only.
  const imp = createImportRow(pid, 'a', ['architecture']);
  submitImport(imp.id, { architecture: 'v2 edited by hand', architectureHtml: PAGE });
  applyImport(imp.id, { architectureHtml: true });
  assert.equal(await stale(pid), false);
});

test('the request that draws the page hands over the current notes to draw it from', () => {
  const pid = project('## Components\n- api/ — the REST layer\n- worker/ — the queue consumer');
  const prompt = buildImportPrompt(createImportRow(pid, 'a', ['architecture']));
  assert.match(prompt, /worker\/ — the queue consumer/, 'the current notes are not in the request');
  assert.match(prompt, /draw the page from (them|these notes)/i, 'the request does not say the page is drawn from the notes');
  // Not when the architecture is not being drawn.
  assert.doesNotMatch(buildImportPrompt(createImportRow(pid, 'a', ['changelog'])), /worker\/ — the queue consumer/);
});
