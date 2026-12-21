import './helpers/isolated-db.js';
/**
 * PROJECT SETUP: ONE READINESS LIST — every set-once setting of a project, whether it is ready, and
 * the stage a missing one blocks (lib/project-readiness.ts, GET /api/project-readiness/:projectId).
 *
 * Set-based: every assertion runs over READINESS_ITEMS, and `configure` must name every item, so an
 * item added to the registry later fails here until it is covered.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import db from '../src/db.js';
import { installStubIO } from './helpers/stub-io.js';
import { READINESS_ITEMS, READINESS_STAGES, projectReadiness } from '../src/lib/project-readiness.js';
import readinessRouter from '../src/routes/project-readiness.js';
import { setProjectCartridges } from '../src/lib/resolve-agent.js';
import { saveCheckSettings } from '../src/lib/project-checks.js';
import { createTarget } from '../src/lib/qa/store.js';
import { keepServerPart, type FinalSystem } from '../src/lib/design-system.js';
import { enableTesting, updateTesterProject } from '../src/lib/tester/store.js';
import { saveDeliveryProfile } from '../src/lib/delivery-profile.js';
import { updateMailSettings } from '../src/lib/mail/intake.js';

installStubIO();
const app = express();
app.use(express.json());
app.use('/api/project-readiness', readinessRouter);
let server!: Server;
const base = await new Promise<string>((resolve) => {
  server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`));
});
after(() => server.close());
const get = async (route: string) => {
  const res = await fetch(`${base}${route}`);
  return { status: res.status, json: await res.json() as any };
};

let n = 0;
function bareProject(name: string): string {
  const id = `ready-p-${++n}`;
  db.prepare('INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id, name, '2026-01-01', '2026-01-01');
  return id;
}

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ready-repo-'));

/** How each item is set, through the lib function that the product itself uses where there is one. */
const configure: Record<string, (projectId: string) => void> = {
  repos: (id) => {
    db.prepare('UPDATE projects SET primary_repo = ? WHERE id = ?').run(repo, id);   // set by the projects route, no lib setter
    setProjectCartridges(id, [repo]);
  },
  cartridge: () => {
    db.prepare(`INSERT INTO agents (id,name,machine,repo_path,repo_name,agent_type,status,last_seen,session_id,pending_question,inbox_pid,inbox_token,active_queue_item_id)
                VALUES ('ready-agent','Beam cartridge','m',?,'beam','claude','idle',?,'s-ready','',0,'tok','')`).run(repo, new Date().toISOString());
  },
  'test-commands': (id) => { saveCheckSettings(id, { repos: { [repo]: { testCommand: 'npm test' } } }); },
  'qa-command': (id) => { db.prepare('UPDATE projects SET qa_command = ? WHERE id = ?').run('bash scripts/run_gates.sh {n}', id); },   // projects route, no lib setter
  'qa-target': (id) => { createTarget({ projectId: id, name: 'Beam local', baseUrl: 'http://127.0.0.1:5999' }); },
  'design-system': (id) => {
    const system: FinalSystem = { version: 1, finalizedAt: '2026-01-02', from: { roundId: 'r1', variationId: 'v1' }, name: 'Night Glass', spec: {}, files: [], html: '' };
    keepServerPart(id, { system });
  },
  'tester-access': (id) => { enableTesting(id); },
  'preview-recipe': (id) => { updateTesterProject(id, { recipe: { command: 'npm run dev -- --port $PORT' } }); },
  'tester-builds': (id) => { updateTesterProject(id, { builds: { android: { enabled: true, command: './gradlew assembleRelease' } } }); },
  'run-profile': (id) => { saveDeliveryProfile(id, { run: { startCommand: 'npm start' } }); },
  'build-targets': (id) => { saveDeliveryProfile(id, { build: [{ name: 'web', command: 'npm run build', artifact: 'dist/*.zip' }] }); },
  'delivery-channel': (id) => { saveDeliveryProfile(id, { channel: { kind: 'url', url: 'https://beam.example.test' } }); },
  'mail-name': () => {
    process.env.MAIL_INTAKE_PASSWORD = 'not-a-real-password';
    updateMailSettings({ enabled: true, address: 'dev@example.com' });
  },
  'plan-sync': (id) => { db.prepare('UPDATE projects SET plan_sync = 1 WHERE id = ?').run(id); },   // on by default; ready once there is a repo
};

test('the registry: unique keys, a label, a hint and one of the eight stages for every item', () => {
  assert.deepEqual([...READINESS_STAGES], ['goal', 'plan', 'design', 'build', 'prove', 'testers', 'release', 'measure']);
  assert.ok(READINESS_ITEMS.length >= 8, `the eight named settings at least, got ${READINESS_ITEMS.length}`);
  assert.equal(new Set(READINESS_ITEMS.map((i) => i.key)).size, READINESS_ITEMS.length, 'keys are unique');
  for (const item of READINESS_ITEMS) {
    assert.ok(item.label.trim(), `${item.key} has a label`);
    assert.ok(item.hint.trim(), `${item.key} has a hint`);
    assert.ok((READINESS_STAGES as readonly string[]).includes(item.blocks), `${item.key} blocks a real stage, got "${item.blocks}"`);
    assert.equal(typeof item.check, 'function');
  }
  assert.deepEqual(Object.keys(configure).sort(), READINESS_ITEMS.map((i) => i.key).sort(), 'this test configures every item of the registry');
});

test('a bare project: every item is not ready, says why, and names the stage it blocks', () => {
  const id = bareProject('Bare');
  const r = projectReadiness(id);
  assert.equal(r.projectId, id);
  assert.equal(r.total, READINESS_ITEMS.length);
  assert.equal(r.items.length, READINESS_ITEMS.length);
  assert.equal(r.ready, 0);
  for (const item of READINESS_ITEMS) {
    const got = r.items.find((i) => i.key === item.key);
    assert.ok(got, `${item.key} is in the list`);
    assert.equal(got.ready, false, `${item.key} is not ready on a bare project (it said: ${got.detail})`);
    assert.ok(got.detail.trim(), `${item.key} says why`);
    assert.equal(got.label, item.label);
    assert.equal(got.hint, item.hint);
    assert.equal(got.blocks, item.blocks);
    assert.ok((READINESS_STAGES as readonly string[]).includes(got.blocks));
  }
  assert.deepEqual(r.items.map((i) => i.key), READINESS_ITEMS.map((i) => i.key), 'in the registry order');
});

test('configured: each item flips to ready when its setting is made, and the count follows', async () => {
  const id = bareProject('Beam');
  for (const item of READINESS_ITEMS) {
    configure[item.key](id);
    const got = projectReadiness(id).items.find((i) => i.key === item.key)!;
    assert.equal(got.ready, true, `${item.key} is ready once configured (it said: ${got.detail})`);
    assert.ok(got.detail.trim(), `${item.key} says what is set`);
  }
  const r = projectReadiness(id);
  for (const item of r.items) assert.equal(item.ready, true, `${item.key} stays ready (it said: ${item.detail})`);
  assert.equal(r.ready, READINESS_ITEMS.length);
  assert.equal(r.total, READINESS_ITEMS.length);
  assert.doesNotMatch(JSON.stringify(r), /not-a-real-password/, 'no secret in the answer');

  // Another project is untouched by this one's settings (mail and the cartridge aside, nothing is shared).
  const other = projectReadiness(bareProject('Other'));
  assert.ok(other.ready < other.total);

  const res = await get(`/api/project-readiness/${id}`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, JSON.parse(JSON.stringify(r)));
});

test('an unknown project: the lib throws a clear error and the route answers 404', async () => {
  assert.throws(() => projectReadiness('no-such-project'), /project not found/i);
  const res = await get('/api/project-readiness/no-such-project');
  assert.equal(res.status, 404);
  assert.match(res.json.error, /project not found/i);
});
