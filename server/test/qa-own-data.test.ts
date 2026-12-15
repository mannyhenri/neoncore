/**
 * EVERY QA TEST ON ITS OWN DATA, AND NO "REPAIR" THAT CHANGES NOTHING.
 *
 * Found on Studio (2026-12-14): QA ran every test against ONE shared sandbox. One test's fixtures
 * became the next one's world — a feature showed "passed" while its test failed on the data the
 * sandbox held next — and two "repairs" were the failed actions resubmitted unchanged, which passed
 * only because the data had moved underneath them.
 *
 * SET-BASED over every place QA reaches the app (7): a replay in a run, the replay after a test is
 * written, the replay after a repair, the cartridge writing a test, repairing one, exploring, and
 * the mockup comparison's shot — each on a fresh instance of its own on an isolating target.
 * A real app process (a tiny node server keeping its data in $NEONCORE_QA_DATA), a stubbed browser.
 */
import './helpers/isolated-db.ts';
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import { validateRepair } from '../src/lib/qa/actions.ts';
import type { QaAction, RunnerResult, RunnerSpec } from '../src/lib/qa/types.ts';
import { createTarget, createTest, getRun, getTest, resultsOf, updateTarget, updateTest, listRepairs } from '../src/lib/qa/store.ts';
import { startRun, submitQaResult, qaSettled, resumeRuns } from '../src/lib/qa/engine.ts';
import { setQaRunner } from '../src/lib/qa/runner.ts';
import { setQaSender, requestsOf, getRequest } from '../src/lib/qa/dispatch.ts';
import { stopAllInstances } from '../src/lib/qa/instances.ts';
import { setMockupShooter, compareWithMockup } from '../src/lib/qa/mockup-compare.ts';

installStubIO();
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-own-data-'));
process.env.NEONCORE_QA_DIR = path.join(TMP, 'qa');
process.env.NEONCORE_QA_PORT_START = String(5600 + Math.floor(Math.random() * 300));   // clear of the preview tests' 4700–5500
after(() => stopAllInstances());

const AGENT = 'qa-own-cartridge';
db.prepare(`INSERT OR REPLACE INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, agent_type) VALUES (?, 'box/qa', 'box', '/tmp/qa', 'qa', 'idle', ?, 'claude')`)
  .run(AGENT, new Date().toISOString());

// The app: GET /app/items lists the files in its data folder; POST /app/items?name=x adds one.
const APP_DIR = path.join(TMP, 'app');
fs.mkdirSync(APP_DIR, { recursive: true });
fs.writeFileSync(path.join(APP_DIR, 'server.js'), `
const http = require('http'); const fs = require('fs'); const path = require('path');
const dir = path.join(process.env.NEONCORE_QA_DATA || process.env.SHARED_DATA, 'items'); fs.mkdirSync(dir, { recursive: true });
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (req.method === 'POST') fs.writeFileSync(path.join(dir, u.searchParams.get('name')), '');
  res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(fs.readdirSync(dir).sort()));
}).listen(Number(process.env.PORT), '127.0.0.1');
`);
const START = 'node server.js';

/** Prompts the stubbed cartridge received. */
const sent: string[] = [];
setQaSender((_agentId, prompt) => { sent.push(prompt); return { ok: true }; });

/**
 * The stubbed browser, against the REAL app at spec.baseUrl: a sentence "Check the items are a,b"
 * passes when GET <base>/items lists exactly those; "Add junk" posts an item (a test that dirties).
 */
const seenBases: string[] = [];
setQaRunner(async (spec: RunnerSpec): Promise<RunnerResult> => {
  seenBases.push(spec.baseUrl);
  const steps: RunnerResult['steps'] = [];
  let failed = false;
  for (const [index, sentence] of spec.sentences.entries()) {
    if (failed) { steps.push({ index, sentence, status: 'skipped' }); continue; }
    const add = /^Add (\w+)/.exec(sentence);
    if (add) { await fetch(`${spec.baseUrl}/items?name=${add[1]}`, { method: 'POST' }); steps.push({ index, sentence, status: 'passed' }); continue; }
    const want = (/items are (.*)\.$/.exec(sentence)?.[1] ?? '').split(',').filter(Boolean);
    const got = await (await fetch(`${spec.baseUrl}/items`)).json() as string[];
    if (JSON.stringify(got) === JSON.stringify(want)) steps.push({ index, sentence, status: 'passed' });
    else { failed = true; steps.push({ index, sentence, status: 'failed', error: `expected items ${want.join(',') || '(none)'}, was ${got.join(',') || '(none)'}` }); }
  }
  return { status: failed ? 'failed' : 'passed', steps, console: [], network: [], trace: '', durationMs: 1 };
});

beforeEach(() => { sent.length = 0; seenBases.length = 0; });

const CHECK: QaAction[] = [{ do: 'expect', kind: 'text', target: { css: '#items' }, equals: 'x' }];
const ADD: QaAction[] = [{ do: 'click', target: { name: 'Add' } }];

const answers = async (url: string) => { try { await fetch(url, { signal: AbortSignal.timeout(1000) }); return true; } catch { return false; } };
const isolatedTarget = (name: string) => createTarget({
  name, baseUrl: 'http://localhost:8188/app', allowHosts: ['localhost:8188'], agentId: AGENT,
  startCommand: START, startDir: APP_DIR, startWaitSec: 20, isolate: true,
});
const setupMaking = (...names: string[]) => names.map((n) => `node -e "require('fs').mkdirSync(process.env.NEONCORE_QA_DATA+'/items',{recursive:true});require('fs').writeFileSync(process.env.NEONCORE_QA_DATA+'/items/${n}','')"`).join(' && ');

// ── no-op repairs ──────────────────────────────────────────────────────────────────────────

test('a repair identical to the failed actions is refused — in any key order; a real change is still accepted', () => {
  const s = 'Click Submit.';
  const before: QaAction[] = [{ do: 'click', target: { role: 'button', name: 'Submit' } }];
  const same = validateRepair(s, before, [{ do: 'click', target: { role: 'button', name: 'Submit' } }]);
  assert.equal(same.ok, false);
  assert.match((same as { reason: string }).reason, /same actions that already failed.*impossible/);
  const reordered = JSON.parse('[{"target":{"name":"Submit","role":"button"},"do":"click"}]') as QaAction[];
  assert.equal(validateRepair(s, before, reordered).ok, false, 'the same actions with their keys in another order');
  assert.deepEqual(validateRepair(s, before, [{ do: 'click', target: { role: 'button', name: 'Send' } }]), { ok: true });
  const check = 'Check that the status is Done.';
  const was: QaAction[] = [{ do: 'expect', kind: 'text', target: { css: '#s' }, equals: 'Done' }];
  assert.equal(validateRepair(check, was, was.map((a) => ({ ...a }))).ok, false, 'a check resubmitted unchanged');
});

// ── the target ─────────────────────────────────────────────────────────────────────────────

test('a target isolates only with a start command; one that does not listen on $PORT is caught at start', async () => {
  const base = { name: 'X', baseUrl: 'http://localhost:9000', agentId: AGENT, isolate: true };
  assert.throws(() => createTarget(base), /set the start command/);
  const deaf = createTarget({ ...base, startCommand: 'sleep 30', startDir: APP_DIR, startWaitSec: 1 });
  const tst = createTest({ targetId: deaf.id, name: 'd', sentences: ['Check the items are .'], cache: [CHECK] });
  db.prepare("UPDATE qa_tests SET setup = '' WHERE id = ?").run(tst.id);
  const run = startRun({ targetId: deaf.id, testIds: [tst.id] });
  await qaSettled();
  assert.equal(resultsOf(run.id)[0].status, 'failed');
  assert.match(resultsOf(run.id)[0].error, /must listen on \$PORT/);
  const t = createTarget({ ...base, startCommand: 'DATA=$NEONCORE_QA_DATA npm start -- --port ${PORT}' });
  assert.equal(t.isolate, true);
  assert.equal(updateTarget(t.id, { isolate: false }).isolate, false);
});

// ── the bug, on a shared app, then fixed ───────────────────────────────────────────────────

test('on a SHARED app one test’s data leaks into the next (the bug); isolated, each test sees only its own', async () => {
  // Shared: QA starts one app at the base URL and every test uses it.
  const sharedPort = Number(process.env.NEONCORE_QA_PORT_START) - 50;
  const shared = createTarget({ name: 'Shared', baseUrl: `http://127.0.0.1:${sharedPort}/app`, agentId: AGENT,
    startCommand: `SHARED_DATA=${path.join(TMP, 'shared')} PORT=${sharedPort} node server.js`, startDir: APP_DIR, startWaitSec: 20 });
  const dirty = createTest({ targetId: shared.id, name: 'dirties', sentences: ['Add junk.'], cache: [ADD] });
  const clean = createTest({ targetId: shared.id, name: 'expects nothing', sentences: ['Check the items are .'], cache: [CHECK] });
  const r1 = startRun({ targetId: shared.id, testIds: [dirty.id, clean.id] });
  await qaSettled();
  const [, b1] = resultsOf(r1.id);
  assert.equal(b1.status, 'repairing', 'the clean test FAILED on the shared app — it saw the other test’s junk, and QA asked for a "repair"');
  assert.match(b1.error, /was junk/);
  const { stopApp } = await import('../src/lib/qa/app-start.ts');
  await stopApp(shared.id);
  const { failRequest } = await import('../src/lib/qa/dispatch.ts');
  for (const q of requestsOf(r1.id)) failRequest(q.id, 'test over');

  // Isolated: the same two tests, each on a fresh instance.
  const t = isolatedTarget('Isolated');
  const d2 = createTest({ targetId: t.id, name: 'dirties', sentences: ['Add junk.'], cache: [ADD] });
  db.prepare("UPDATE qa_tests SET setup = '' WHERE id = ?").run(d2.id);
  const c2 = createTest({ targetId: t.id, name: 'expects its own', sentences: ['Check the items are a,b.'], cache: [CHECK] });
  db.prepare('UPDATE qa_tests SET setup = ? WHERE id = ?').run(setupMaking('a', 'b'), c2.id);
  const r2 = startRun({ targetId: t.id, testIds: [d2.id, c2.id] });
  await qaSettled();
  assert.deepEqual(resultsOf(r2.id).map((r) => [r.status, r.error]), [['passed', ''], ['passed', '']]);
  assert.equal(getRun(r2.id)!.status, 'passed');
  for (const b of seenBases.slice(-2)) {
    assert.match(b, /^http:\/\/127\.0\.0\.1:\d+\/app$/, 'the base URL keeps its path on the instance');
    assert.equal(await answers(b + '/items'), false, 'the instance is stopped after its replay');
  }
  assert.deepEqual(fs.readdirSync(path.join(process.env.NEONCORE_QA_DIR!, 'instances')), [], 'and its data folder removed');
});

// ── writing a test: its setup comes with its actions ───────────────────────────────────────

test('a test with actions but no setup is written again — on an instance of its own; "setup" is required; then it replays on fresh data', async () => {
  const t = isolatedTarget('Author');
  const tst = createTest({ targetId: t.id, name: 'items', sentences: ['Check the items are a.'], cache: [CHECK] });
  assert.equal(getTest(tst.id)!.setup, null);
  const run = startRun({ targetId: t.id, testIds: [tst.id] });
  await qaSettled();
  const [res] = resultsOf(run.id);
  assert.equal(res.status, 'authoring');
  const req = requestsOf(run.id).find((q) => q.kind === 'author')!;
  const addr = /address:\s+(\S+)/.exec(req.prompt)![1];
  const dataDir = /data folder:\s+(\S+)/.exec(req.prompt)![1];
  assert.match(req.prompt, /FIRST, THE TEST'S DATA/);
  assert.match(req.prompt, /"setup": "<command>"/);
  assert.match(req.prompt, /self-contained shell command .*no new files/, 'a setup that needs an uncommitted file breaks on the next machine');
  assert.ok(await answers(`${addr}/items`), 'the cartridge’s instance runs while it works');
  assert.ok(fs.existsSync(dataDir));

  assert.throws(() => submitQaResult(req.id, { cache: [CHECK] }), /send "setup"/);
  assert.equal(getRequest(req.id)!.status, 'pending', 'refused, so the cartridge can submit again');
  submitQaResult(req.id, { setup: setupMaking('a'), cache: [CHECK] });
  await qaSettled();
  assert.equal(getTest(tst.id)!.setup, setupMaking('a'));
  assert.equal(resultsOf(run.id)[0].status, 'passed', resultsOf(run.id)[0].error);
  assert.equal(await answers(`${addr}/items`), false, 'the cartridge’s instance stopped once it submitted');
  assert.ok(!fs.existsSync(dataDir));
});

test('changing a test’s sentences clears its setup (the data was for the old words)', () => {
  const t = isolatedTarget('Words');
  const tst = createTest({ targetId: t.id, name: 'w', sentences: ['Check the items are a.'], cache: [CHECK] });
  updateTest(tst.id, { setup: 'echo a' });
  assert.equal(getTest(tst.id)!.setup, 'echo a');
  updateTest(tst.id, { name: 'renamed' });
  assert.equal(getTest(tst.id)!.setup, 'echo a', 'a rename keeps it');
  updateTest(tst.id, { sentences: ['Check the items are b.'] });
  assert.equal(getTest(tst.id)!.setup, null);
});

// ── repairing: its own instance; nothing changed → refused ─────────────────────────────────

test('a repair works on an instance with the test’s data; resubmitting the failed actions is refused; "impossible" fails the test and stops the instance', async () => {
  const t = isolatedTarget('Repair');
  const tst = createTest({ targetId: t.id, name: 'r', sentences: ['Check the items are a,b.'], cache: [CHECK] });
  db.prepare('UPDATE qa_tests SET setup = ? WHERE id = ?').run(setupMaking('a'), tst.id);   // its data lacks b
  const run = startRun({ targetId: t.id, testIds: [tst.id] });
  await qaSettled();
  assert.equal(resultsOf(run.id)[0].status, 'repairing');
  const req = requestsOf(run.id).find((q) => q.kind === 'repair')!;
  const prompt = req.prompt;
  assert.match(prompt, /A repair must CHANGE the actions/);
  assert.match(prompt, /Never change the app's data/);
  const addr = /address:\s+(\S+)/.exec(prompt)![1];
  assert.deepEqual(await (await fetch(`${addr}/items`)).json(), ['a'], 'the instance holds the test’s setup data');

  assert.throws(() => submitQaResult(req.id, { sentenceIndex: 0, actions: CHECK }), /repair rejected: the repair is the same actions/);
  assert.equal(getRequest(req.id)!.status, 'pending');
  assert.equal(listRepairs({ runId: run.id }).length, 0, 'nothing recorded for review');

  submitQaResult(req.id, { impossible: 'the data is not what the test expects: only a' });
  await qaSettled();
  assert.equal(resultsOf(run.id)[0].status, 'failed');
  assert.equal(await answers(`${addr}/items`), false);
});

// ── exploring, the mockup shot, and a restart ──────────────────────────────────────────────

test('an exploration gets its own instance, released when it reports', async () => {
  const t = isolatedTarget('Explore');
  const run = startRun({ targetId: t.id, kind: 'explore' });
  await qaSettled();
  const req = requestsOf(run.id)[0];
  const addr = /address:\s+(\S+)/.exec(req.prompt)![1];
  assert.ok(await answers(`${addr}/items`));
  submitQaResult(req.id, { findings: [] });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(await answers(`${addr}/items`), false);
});

test('the mockup comparison shoots a fresh instance, not a shared app', async () => {
  const t = isolatedTarget('Mockup');
  const pid = 'proj-mockup';
  db.prepare(`INSERT OR IGNORE INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, 'M', '', ?, ?)`).run(pid, new Date().toISOString(), new Date().toISOString());
  updateTarget(t.id, { projectId: pid });
  db.prepare(`INSERT INTO goals (id, name, project_id, status, created_at, updated_at) VALUES ('g-mock', 'Mock', ?, 'active', ?, ?)`).run(pid, new Date().toISOString(), new Date().toISOString());
  db.prepare(`INSERT INTO mockups (id, goal_id, project_id, status, html, page_path, created_at) VALUES ('m1', 'g-mock', ?, 'approved', '<p>x</p>', '/items', ?)`).run(pid, new Date().toISOString());
  let shotUrl = ''; let alive = false;
  const prev = setMockupShooter(async ({ url }) => { shotUrl = url; alive = await answers(url); return { error: 'stub' }; });
  try { await compareWithMockup('g-mock'); } finally { setMockupShooter(prev); }
  assert.match(shotUrl, /^http:\/\/127\.0\.0\.1:\d+\//);
  assert.ok(alive, 'the instance answered while it was shot');
  assert.equal(await answers(shotUrl), false, 'and stopped after');
});

test('after a restart, a cartridge’s request on a vanished instance is asked again on a new one', async () => {
  const t = isolatedTarget('Restart');
  const tst = createTest({ targetId: t.id, name: 'x', sentences: ['Check the items are .'], cache: [CHECK] });
  const run = startRun({ targetId: t.id, testIds: [tst.id] });
  await qaSettled();
  const first = requestsOf(run.id).find((q) => q.kind === 'author')!;
  stopAllInstances();                                  // what a restart leaves
  resumeRuns();
  await qaSettled();
  const reqs = requestsOf(run.id).filter((q) => q.kind === 'author');
  assert.equal(getRequest(first.id)!.status, 'failed');
  assert.match(getRequest(first.id)!.error, /restarted/);
  assert.equal(reqs.length, 2);
  const addr = /address:\s+(\S+)/.exec(reqs[1].prompt)![1];
  assert.ok(await answers(`${addr}/items`), 'the new request has a live instance');
  submitQaResult(reqs[1].id, { setup: '', cache: [CHECK] });
  await qaSettled();
  assert.equal(resultsOf(run.id)[0].status, 'passed', resultsOf(run.id)[0].error);
});

test('a port held on 127.0.0.1 only is NOT free — an app could not take it, and the holder would answer instead', async () => {
  const { firstFreePort, portFree } = await import('../src/lib/free-port.ts');
  const net = await import('node:net');
  const holder = net.createServer();
  const port = await new Promise<number>((resolve) => holder.listen(0, '127.0.0.1', () => resolve((holder.address() as { port: number }).port)));
  try {
    assert.equal(await portFree(port), false);
    assert.notEqual(await firstFreePort(port, new Set(), 20), port);
  } finally { holder.close(); }
});
