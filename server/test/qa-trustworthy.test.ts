/**
 * MAKE QA TRUSTWORTHY (NeonCore 2.0 plan) — the browser QA parts:
 *
 *   1. "Add a project picker to the QA target setup. Today browser QA can't be linked to a project
 *      from the dashboard." — the server keeps a target's project; it must be a real one.
 *   4a. "Let QA start the app itself." — a target's start command runs, in the project's repo, when
 *      its URL does not answer; the run waits until it does, and the app is stopped afterwards.
 *   4b. "add 'Send to triage' on findings" — a finding goes into the triage pipeline once, and says
 *      where it went.
 *
 * The app is a real process: a one-line node HTTP server on a free port.
 */
import './helpers/isolated-db.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import express from 'express';
import type { Server } from 'node:http';
import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import qaRouter from '../src/routes/qa.ts';
import triageRouter from '../src/routes/triage.ts';
import { setQaRunner } from '../src/lib/qa/runner.ts';
import { setQaSender } from '../src/lib/qa/dispatch.ts';
import { setTriageSender } from '../src/lib/triage/dispatch.ts';
import { qaSettled } from '../src/lib/qa/engine.ts';
import { setTestCache } from '../src/lib/qa/store.ts';
import { stopAllApps } from '../src/lib/qa/app-start.ts';
import { appsSettled } from '../src/lib/qa/app-start.ts';

installStubIO();
process.env.NEONCORE_QA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-trust-'));
setQaSender(() => ({ ok: true }));
setTriageSender(() => ({ ok: true }));
db.prepare(`INSERT OR REPLACE INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, agent_type) VALUES ('qt-a', 'box/qa', 'box', '/tmp/qa', 'qa', 'idle', ?, 'claude')`).run(new Date().toISOString());

/** Did the app answer when the runner drove the browser? */
const answeredAtRun: boolean[] = [];
const answers = (url: string) => new Promise<boolean>((resolve) => {
  const req = http.get(url, (res) => { res.resume(); resolve(true); });
  req.on('error', () => resolve(false));
  req.setTimeout(1000, () => { req.destroy(); resolve(false); });
});
setQaRunner(async (spec) => {
  answeredAtRun.push(await answers(spec.baseUrl));
  return { status: 'passed', steps: spec.sentences.map((sentence, index) => ({ index, sentence, status: 'passed' as const })), console: [], network: [], trace: '', durationMs: 1 };
});

let server: Server; let base = '';
before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/qa', qaRouter);
  app.use('/api/triage', triageRouter);
  base = await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`)); });
});
after(async () => { server.close(); await stopAllApps(); });

async function call(method: string, route: string, body?: unknown) {
  const res = await fetch(`${base}${route}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  let json: any = text; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json };
}
const freePort = () => new Promise<number>((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); }); });
let n = 0;
function project(repo: string): string {
  const id = `qt-p-${++n}`;
  db.prepare(`INSERT INTO projects (id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,?,'',?,'#fff',?,?)`).run(id, `P${n}`, repo, '2026-01-01', '2026-01-01');
  return id;
}
const NODE = JSON.stringify(process.execPath);
/** A start command: writes started.txt where it runs, then serves on `port`. */
const serveCmd = (port: number) => `${NODE} -e "require('fs').writeFileSync('started.txt', process.cwd()); require('http').createServer((q, s) => s.end('ok')).listen(${port}, '127.0.0.1')"`;

async function target(body: Record<string, unknown>) {
  const t = await call('POST', '/api/qa/targets', { name: `T${++n}`, agentId: 'qt-a', ...body });
  assert.ok(t.status < 300, JSON.stringify(t.json));
  const tc = await call('POST', '/api/qa/tests', { targetId: t.json.id, sentences: '1. Go to the home page.' });
  assert.ok(tc.status < 300, JSON.stringify(tc.json));
  setTestCache(tc.json.id, [[{ do: 'goto', path: '/' }]]);      // replays: no cartridge needed
  return t.json as { id: string; baseUrl: string };
}
async function runOnce(targetId: string) {
  const r = await call('POST', '/api/qa/runs', { targetId, kind: 'run' });
  assert.ok(r.status < 300, JSON.stringify(r.json));
  await qaSettled();
  await appsSettled();
  return (await call('GET', `/api/qa/runs/${r.json.id}`)).json;
}

// ── 1. the project ──────────────────────────────────────────────────────────────

test('a target is linked to a project — a real one; unlinking is allowed', async () => {
  const p = project('/tmp/nowhere');
  const bad = await call('POST', '/api/qa/targets', { name: 'X', baseUrl: 'http://localhost:4061', projectId: 'no-such-project' });
  assert.equal(bad.status, 404);
  assert.match(bad.json.error, /project not found/);
  const t = await call('POST', '/api/qa/targets', { name: 'X', baseUrl: 'http://localhost:4061', projectId: p });
  assert.equal(t.json.projectId, p);
  assert.equal((await call('PUT', `/api/qa/targets/${t.json.id}`, { projectId: 'gone' })).status, 404);
  assert.equal((await call('PUT', `/api/qa/targets/${t.json.id}`, { projectId: '' })).json.projectId, '');
});

// ── 4a. QA starts the app ───────────────────────────────────────────────────────

test('the app is down: QA starts it in the project\'s repo, the run sees it up, and it is stopped after', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-app-'));
  const port = await freePort();
  const t = await target({ baseUrl: `http://127.0.0.1:${port}`, projectId: project(repo), startCommand: serveCmd(port), startWaitSec: 20 });
  answeredAtRun.length = 0;
  const run = await runOnce(t.id);
  assert.equal(run.status, 'passed', JSON.stringify(run));
  assert.deepEqual(answeredAtRun, [true], 'the app answered when the browser ran');
  assert.equal(fs.realpathSync(fs.readFileSync(path.join(repo, 'started.txt'), 'utf8')), fs.realpathSync(repo), 'started in the project repo');
  assert.equal(await answers(t.baseUrl), false, 'stopped once the run finished');
});

test('the app is already up: QA does not start another, and does not stop the one it found', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-up-'));
  const port = await freePort();
  const mine = http.createServer((_q, s) => s.end('mine')).listen(port, '127.0.0.1');
  try {
    const t = await target({ baseUrl: `http://127.0.0.1:${port}`, startCommand: serveCmd(port), startDir: dir });
    const run = await runOnce(t.id);
    assert.equal(run.status, 'passed');
    assert.equal(fs.existsSync(path.join(dir, 'started.txt')), false, 'the command was not run');
    assert.equal(await answers(t.baseUrl), true, 'the app it found is still up');
  } finally { mine.close(); }
});

test('the app does not come up: the run says why — the wait ran out, or the command exited with its output — and nothing is left running', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-bad-'));
  const cases = [
    { name: 'never listens', cmd: `${NODE} -e "require('fs').writeFileSync('pid.txt', String(process.pid)); setTimeout(() => {}, 60000)"`, error: /did not answer at http:\/\/127\.0\.0\.1:\d+ within 1s/ },
    { name: 'exits', cmd: `${NODE} -e "console.error('port is taken'); process.exit(3)"`, error: /exited with code 3[\s\S]*port is taken/ },
  ];
  for (const c of cases) {
    const port = await freePort();
    const t = await target({ baseUrl: `http://127.0.0.1:${port}`, startCommand: c.cmd, startDir: dir, startWaitSec: 1 });
    const run = await runOnce(t.id);
    assert.equal(run.status, 'error', c.name);
    assert.match(run.error, c.error, c.name);
    assert.match(run.error, /QA could not start the app/, c.name);
  }
  const pid = Number(fs.readFileSync(path.join(dir, 'pid.txt'), 'utf8'));
  assert.throws(() => process.kill(pid, 0), 'the process that never answered was killed');
});

test('where it cannot start the app, it says so: no folder, a folder not on this machine', async () => {
  const port = await freePort();
  const noDir = await target({ baseUrl: `http://127.0.0.1:${port}`, startCommand: 'npm run dev' });
  assert.match((await runOnce(noDir.id)).error, /no folder to start the app in/);
  const away = await target({ baseUrl: `http://127.0.0.1:${port}`, startCommand: 'npm run dev', startDir: '/no/such/folder/here' });
  assert.match((await runOnce(away.id)).error, /\/no\/such\/folder\/here is not a folder on this machine/);
});

test('the start settings are checked when saved', async () => {
  for (const [body, error] of [
    [{ startCommand: 'npm run dev\nrm -rf /' }, /one line/],
    [{ startWaitSec: 0 }, /startWaitSec must be 1 to 600/],
    [{ startWaitSec: 601 }, /startWaitSec must be 1 to 600/],
  ] as const) {
    const r = await call('POST', '/api/qa/targets', { name: 'S', baseUrl: 'http://localhost:4061', ...body });
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(r.json.error, error);
  }
  const ok = await call('POST', '/api/qa/targets', { name: 'S', baseUrl: 'http://localhost:4061', startCommand: ' npm run dev ' });
  assert.deepEqual([ok.json.startCommand, ok.json.startDir, ok.json.startWaitSec], ['npm run dev', '', 60]);
});

test('an Explorer run starts the app too, before the cartridge is asked to explore', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-ex-'));
  const port = await freePort();
  const t = await target({ baseUrl: `http://127.0.0.1:${port}`, projectId: project(repo), startCommand: serveCmd(port), startWaitSec: 20 });
  const r = await call('POST', '/api/qa/runs', { targetId: t.id, kind: 'explore' });
  await qaSettled();
  const detail = (await call('GET', `/api/qa/runs/${r.json.id}`)).json;
  assert.equal(detail.requests.length, 1, 'the cartridge was asked');
  assert.equal(await answers(t.baseUrl), true, 'up while the cartridge explores');
  await call('POST', `/api/qa/requests/${detail.requests[0].id}/submit`, { result: { findings: [] } });
  await qaSettled();
  await appsSettled();
  assert.equal(await answers(t.baseUrl), false, 'stopped when the exploring is done');
});

// ── 4b. send a finding to triage ────────────────────────────────────────────────

test('Send to triage: the finding goes into the pipeline once, and says where it went', async () => {
  const t = await target({ baseUrl: 'http://localhost:4061' });
  const r = await call('POST', '/api/qa/runs', { targetId: t.id, kind: 'explore' });
  await qaSettled();
  const req = (await call('GET', `/api/qa/runs/${r.json.id}`)).json.requests[0];
  await call('POST', `/api/qa/requests/${req.id}/submit`, { result: { findings: [{ title: 'Save does nothing', page: '/expenses', steps: ['Open /expenses', 'Press Save'], sentences: ['Go to /expenses.'] }] } });
  await qaSettled();
  const finding = (await call('GET', `/api/qa/findings?targetId=${t.id}`)).json[0];
  assert.equal(finding.triage ?? null, null, 'not sent yet');

  const src = await call('POST', '/api/triage/sources', { name: 'In-house', projects: ['WEB'], repoFor: { WEB: '/tmp/web' }, triageAgentId: 'qt-a' });
  assert.ok(src.status < 300, JSON.stringify(src.json));
  const sent = await call('POST', `/api/triage/from-qa-finding/${finding.id}`, { sourceId: src.json.id });
  assert.equal(sent.status, 200, JSON.stringify(sent.json));
  const after = (await call('GET', `/api/qa/findings?targetId=${t.id}`)).json[0];
  assert.deepEqual(after.triage, { issueId: sent.json.id, key: sent.json.issueKey, sourceId: src.json.id });

  const again = await call('POST', `/api/triage/from-qa-finding/${finding.id}`, { sourceId: src.json.id });
  assert.equal(again.status, 409);
  assert.match(again.json.error, new RegExp(`already in triage as ${sent.json.issueKey}`));
});
