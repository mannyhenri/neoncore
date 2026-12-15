/**
 * CANCELLING A QA RUN. Reported in the QA check of Studio: "runs can't be cancelled" — a run that
 * went the wrong way (wrong target, a cartridge stuck writing, a replay hanging on a dead app) could
 * only be waited out.
 *
 * SCOPE — every place a run can be when it is cancelled, and what must stop:
 *   1. waiting on the cartridge (writing a test)  → its request fails, a late answer is refused (409),
 *                                                   the run does not move on;
 *   2. in the middle of a replay                  → the browser is told to stop (abort signal); what
 *                                                   it returns afterwards is NOT recorded; the tests
 *                                                   after it never run;
 *   3. holding an app instance of its own         → the instance is stopped and its data removed;
 *   4. an exploration                             → its request fails, the run ends cancelled;
 *   5. already finished / unknown                 → 409 / 404, nothing changes;
 *   6. over HTTP                                  → POST /api/qa/runs/:id/cancel.
 */
import './helpers/isolated-db.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import type { Server } from 'node:http';
import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import type { QaAction, RunnerResult, RunnerSpec } from '../src/lib/qa/types.ts';
import { createTarget, createTest, getRun, resultsOf, setTestCache } from '../src/lib/qa/store.ts';
import { startRun, submitQaResult, qaSettled, cancelRun } from '../src/lib/qa/engine.ts';
import { setQaRunner } from '../src/lib/qa/runner.ts';
import { setQaSender, requestsOf } from '../src/lib/qa/dispatch.ts';
import { stopAllInstances, heldFor } from '../src/lib/qa/instances.ts';
import qaRouter from '../src/routes/qa.ts';

installStubIO();
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-cancel-'));
process.env.NEONCORE_QA_DIR = path.join(TMP, 'qa');
process.env.NEONCORE_QA_PORT_START = String(6000 + Math.floor(Math.random() * 300));
after(() => stopAllInstances());

const AGENT = 'qa-cancel-cartridge';
db.prepare(`INSERT OR REPLACE INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, agent_type) VALUES (?, 'box/qa', 'box', '/tmp/qa', 'qa', 'idle', ?, 'claude')`)
  .run(AGENT, new Date().toISOString());
setQaSender(() => ({ ok: true }));

const CHECK: QaAction[] = [{ do: 'expect', kind: 'text', target: { css: '#x' }, equals: 'x' }];
const pass = (spec: RunnerSpec): RunnerResult => ({ status: 'passed', steps: spec.sentences.map((sentence, index) => ({ index, sentence, status: 'passed' as const })), console: [], network: [], trace: '', durationMs: 1 });

/** A replay that waits until it is released — or aborted. */
let calls = 0;
let release: (() => void) | null = null;
let aborted = false;
setQaRunner((spec, _out, signal) => {
  calls++;
  return new Promise<RunnerResult>((resolve) => {
    release = () => resolve(pass(spec));
    signal?.addEventListener('abort', () => { aborted = true; resolve({ ...pass(spec), status: 'blocked', error: 'cancelled' }); });
  });
});

let n = 0;
const target = () => createTarget({ name: `t${++n}`, baseUrl: 'http://localhost:8188/app', allowHosts: ['localhost:8188'], agentId: AGENT });
const cachedTest = (targetId: string) => {
  const t = createTest({ targetId, name: `test ${++n}`, sentences: ['Check the page says x.'] });
  setTestCache(t.id, [CHECK]);
  return t;
};
const tick = () => new Promise((r) => setTimeout(r, 30));

test('1 · waiting on the cartridge: the request fails, a late answer is refused, the run stays cancelled', async () => {
  const tg = target();
  createTest({ targetId: tg.id, name: 'new', sentences: ['Check the page says x.'] });   // no cache → authoring
  const run = startRun({ targetId: tg.id });
  await qaSettled();
  const [req] = requestsOf(run.id);
  assert.equal(req.status, 'pending');
  const out = cancelRun(run.id);
  assert.equal(out.status, 'cancelled');
  assert.ok(out.finishedAt);
  assert.match(out.summary, /^Cancelled — 0\/1 test\(s\) had finished/);
  assert.deepEqual(resultsOf(run.id).map((r) => r.status), ['cancelled']);
  assert.deepEqual(requestsOf(run.id).map((q) => [q.status, q.error]), [['failed', 'the run was cancelled']]);
  assert.throws(() => submitQaResult(req.id, { cache: [CHECK] }), /already failed/);
  await qaSettled();
  assert.equal(getRun(run.id)!.status, 'cancelled', 'nothing moved it on afterwards');
  assert.deepEqual(resultsOf(run.id).map((r) => r.status), ['cancelled'], 'the failed request did not mark the test failed');
});

test('2 · mid-replay: the browser is told to stop, its result is not recorded, later tests never run', async () => {
  const tg = target();
  cachedTest(tg.id); cachedTest(tg.id); cachedTest(tg.id);
  calls = 0; aborted = false;
  const run = startRun({ targetId: tg.id });
  while (calls === 0) await tick();
  cancelRun(run.id);
  assert.equal(aborted, true, 'the replay got the abort');
  await qaSettled();
  assert.equal(calls, 1, 'tests 2 and 3 never started');
  assert.equal(getRun(run.id)!.status, 'cancelled');
  assert.deepEqual(resultsOf(run.id).map((r) => r.status), ['cancelled', 'cancelled', 'cancelled'], 'the aborted replay\'s "blocked" was not recorded as a failure');
});

test('2b · a replay that ignores the abort and passes anyway is still not recorded', async () => {
  const tg = target();
  cachedTest(tg.id);
  calls = 0;
  setQaRunner((spec) => { calls++; return new Promise<RunnerResult>((resolve) => { release = () => resolve(pass(spec)); }); });
  try {
    const run = startRun({ targetId: tg.id });
    while (calls === 0) await tick();
    cancelRun(run.id);
    release!();
    await qaSettled();
    assert.deepEqual(resultsOf(run.id).map((r) => r.status), ['cancelled']);
    assert.equal(getRun(run.id)!.status, 'cancelled');
  } finally {
    setQaRunner((spec, _out, signal) => {
      calls++;
      return new Promise<RunnerResult>((resolve) => {
        release = () => resolve(pass(spec));
        signal?.addEventListener('abort', () => { aborted = true; resolve({ ...pass(spec), status: 'blocked', error: 'cancelled' }); });
      });
    });
  }
});

test('3 · an instance the cartridge was holding is stopped and its data removed', async () => {
  const APP = path.join(TMP, 'app');
  fs.mkdirSync(APP, { recursive: true });
  fs.writeFileSync(path.join(APP, 'server.js'), `require('http').createServer((q, s) => s.end('ok')).listen(Number(process.env.PORT), '127.0.0.1');`);
  const tg = createTarget({ name: 'iso', baseUrl: 'http://localhost:8188/app', allowHosts: ['localhost:8188'], agentId: AGENT, startCommand: 'node server.js', startDir: APP, startWaitSec: 20, isolate: true });
  createTest({ targetId: tg.id, name: 'iso test', sentences: ['Check the page says x.'] });
  const run = startRun({ targetId: tg.id });
  await qaSettled();
  const [req] = requestsOf(run.id);
  const inst = heldFor(req.id);
  assert.ok(inst, 'the cartridge holds an instance while it writes');
  assert.ok(fs.existsSync(inst!.dataDir));
  cancelRun(run.id);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(heldFor(req.id), null);
  assert.equal(fs.existsSync(inst!.dataDir), false, 'its data folder is gone');
  const up = await fetch(inst!.url, { signal: AbortSignal.timeout(800) }).then(() => true, () => false);
  assert.equal(up, false, 'its app is stopped');
});

test('4 · an exploration: its request fails and the run ends cancelled', async () => {
  const tg = target();
  const run = startRun({ targetId: tg.id, kind: 'explore', goal: 'look around' });
  await qaSettled();
  assert.equal(requestsOf(run.id)[0].status, 'pending');
  const out = cancelRun(run.id);
  assert.deepEqual([out.status, out.summary], ['cancelled', 'Cancelled']);
  assert.equal(requestsOf(run.id)[0].status, 'failed');
  await qaSettled();
  assert.equal(getRun(run.id)!.status, 'cancelled', 'not turned into an error by the failed request');
});

test('5 · a finished run cannot be cancelled; an unknown one is 404', async () => {
  const tg = target();
  cachedTest(tg.id);
  calls = 0;
  const run = startRun({ targetId: tg.id });
  while (calls === 0) await tick();
  release!();
  await qaSettled();
  assert.equal(getRun(run.id)!.status, 'passed');
  assert.throws(() => cancelRun(run.id), (e: { status?: number; message: string }) => e.status === 409 && /already ended \(passed\)/.test(e.message));
  assert.throws(() => cancelRun('nope'), (e: { status?: number }) => e.status === 404);
  assert.equal(getRun(run.id)!.status, 'passed');
});

test('6 · over HTTP: POST /api/qa/runs/:id/cancel', async () => {
  const app = express(); app.use(express.json()); app.use('/api/qa', qaRouter);
  let server!: Server;
  const base = await new Promise<string>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`)); });
  try {
    const tg = target();
    createTest({ targetId: tg.id, name: 'http', sentences: ['Check the page says x.'] });
    const run = startRun({ targetId: tg.id });
    await qaSettled();
    const res = await fetch(`${base}/api/qa/runs/${run.id}/cancel`, { method: 'POST' });
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { status: string }).status, 'cancelled');
    assert.equal((await fetch(`${base}/api/qa/runs/${run.id}/cancel`, { method: 'POST' })).status, 409);
  } finally { server.close(); }
});
