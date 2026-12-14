/**
 * "THE NEXT EPIC WAITS FOR QA" CAN BE SWITCHED ON (NeonCore 2.0, "Make QA trustworthy"): the gate
 * existed in the database (projects.epic_qa_gate, read by epicOrderWait) but nothing could turn it
 * on. It is now a project setting — PUT /api/projects/:id { epicQaGate } — and the project says
 * whether it is on.
 */
import './helpers/isolated-db.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { Server } from 'node:http';
import db from '../src/db.js';
import { installStubIO } from './helpers/stub-io.js';
import projectsRouter from '../src/routes/projects.ts';
import { createEpic, planFeature } from '../src/lib/roadmap.js';
import { epicOrderWait } from '../src/lib/qa/epic-qa-store.js';

installStubIO();
const app = express();
app.use(express.json());
app.use('/api/projects', projectsRouter);
let server!: Server;
const base = await new Promise<string>((resolve) => {
  server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`));
});
after(() => server.close());
const call = async (method: string, route: string, body?: unknown) => {
  const res = await fetch(`${base}${route}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: await res.json() as any };
};

let n = 0;
function goal(projectId: string, epicId: string, done: boolean): string {
  const id = `gs-g-${++n}`;
  db.prepare(`INSERT INTO goals (id, name, description, status, created_at, updated_at, project_id, position, origin, done_at) VALUES (?,?,'',?,?,?,?,?,'planned',?)`)
    .run(id, `G${n}`, done ? 'achieved' : 'active', '2026-01-01', '2026-01-01', projectId, n, done ? new Date().toISOString() : '');
  planFeature(id, { epicId });
  return id;
}

test('the switch: off for a new project, turned on and off through the API, and the next epic waits only while it is on', async () => {
  const created = await call('POST', '/api/projects', { name: 'Beam' });
  assert.equal(created.status, 201);
  const id = created.json.id as string;
  assert.equal(created.json.epicQaGate, false, 'a new project does not wait');

  const first = createEpic(id, { name: 'Phase 0' }).id;
  const second = createEpic(id, { name: 'Phase 1' }).id;
  goal(id, first, true);                                   // finished, QA not passed
  const next = goal(id, second, false);
  assert.equal(epicOrderWait(next), null);

  const on = await call('PUT', `/api/projects/${id}`, { epicQaGate: true });
  assert.equal(on.status, 200, JSON.stringify(on.json));
  assert.equal(on.json.epicQaGate, true);
  assert.equal((await call('GET', `/api/projects/${id}`)).json.project.epicQaGate, true, 'it reads back');
  assert.match(epicOrderWait(next)!, /Waiting for "Phase 0" to pass QA/);

  // Another field saved without it leaves it alone.
  assert.equal((await call('PUT', `/api/projects/${id}`, { description: 'x' })).json.epicQaGate, true);

  const off = await call('PUT', `/api/projects/${id}`, { epicQaGate: false });
  assert.equal(off.json.epicQaGate, false);
  assert.equal(epicOrderWait(next), null);

  const bad = await call('PUT', `/api/projects/${id}`, { epicQaGate: 'yes' });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /epicQaGate must be true or false/);
});

test('a project can be created with the gate on', async () => {
  const created = await call('POST', '/api/projects', { name: 'FacetDB', epicQaGate: true });
  assert.equal(created.json.epicQaGate, true);
});
