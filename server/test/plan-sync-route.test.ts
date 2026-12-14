/**
 * THE PLAN, IN THE REPO — the project's side of it: the project says whether its plan is kept in
 * the repo and when it last synced; the switch turns it off and on; "Sync now" syncs at once; a new
 * project on a repo that already holds a plan loads it straight away (another computer, after a pull).
 */
import './helpers/isolated-db.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import type { Server } from 'node:http';
import db from '../src/db.js';
import { installStubIO } from './helpers/stub-io.js';
import projectsRouter from '../src/routes/projects.ts';
import { stopPlanSync } from '../src/lib/plan-sync.js';

installStubIO();
const app = express();
app.use(express.json());
app.use('/api/projects', projectsRouter);
let server!: Server;
const base = await new Promise<string>((resolve) => {
  server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`));
});
after(() => { server.close(); stopPlanSync(); });
const call = async (method: string, route: string, body?: unknown) => {
  const res = await fetch(`${base}${route}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: await res.json() as any };
};
const until = async (ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20)); return ok(); };

test('the switch, the status and Sync now', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-route-'));
  const made = await call('POST', '/api/projects', { name: 'Beam', primaryRepo: dir });
  assert.ok(made.status < 300);
  const id = made.json.id;
  assert.equal(made.json.planSync.enabled, true, 'on by default');
  assert.equal(made.json.planSync.dir, 'neoncore');

  const synced = await call('POST', `/api/projects/${id}/plan-sync`);
  assert.equal(synced.status, 200);
  assert.deepEqual(synced.json.errors, []);
  assert.ok(fs.existsSync(path.join(dir, 'neoncore/project.json')));
  const got = await call('GET', `/api/projects/${id}`);
  assert.ok(got.json.project.planSync.syncedAt, 'when it last synced');
  assert.equal(got.json.project.planSync.error, '');

  const off = await call('PUT', `/api/projects/${id}`, { planSync: false });
  assert.equal(off.json.planSync.enabled, false);
  assert.equal((await call('PUT', `/api/projects/${id}`, { name: 'Beam' })).json.planSync.enabled, false, 'kept when not sent');
  assert.equal((await call('PUT', `/api/projects/${id}`, { planSync: 'yes' })).status, 400);
});

test('another computer: a project made on a repo that holds a plan loads it at once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-route-'));
  fs.mkdirSync(path.join(dir, 'neoncore/features'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'neoncore/project.json'), JSON.stringify({ id: 'from-the-desktop', name: 'Beam', description: 'A ledger', updated_at: '2026-01-01T00:00:00.000Z' }));
  fs.writeFileSync(path.join(dir, 'neoncore/vision.md'), 'Expenses in one place');
  fs.writeFileSync(path.join(dir, 'neoncore/features/pulled-feature.json'), JSON.stringify({ name: 'Add an expense', description: '', status: 'active', created_at: '2026-01-01', updated_at: '2026-01-01', position: 0, origin: 'planned' }));
  const made = await call('POST', '/api/projects', { name: 'Beam', primaryRepo: dir });
  const id = made.json.id;
  assert.ok(await until(() => !!db.prepare('SELECT 1 FROM goals WHERE id = ? AND project_id = ?').get('pulled-feature', id)), 'the feature is loaded');
  assert.equal((db.prepare('SELECT vision FROM projects WHERE id = ?').get(id) as { vision: string }).vision, 'Expenses in one place');
});
