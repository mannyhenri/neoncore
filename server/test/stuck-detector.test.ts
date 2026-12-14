/**
 * WHEN A CARTRIDGE IS CALLED STUCK (src/stuck-detector.ts).
 *
 * THE FAILURE THIS PREVENTS. The detector read the OUTPUT of tool calls that succeeded and called it
 * an error whenever the text held a word like "error" or "failed". An agent reading source code
 * (`class TestBuildError`), a passing test run ("0 failed"), a compiler warning or a grep for the
 * word was three "consecutive errors" — "Agent Stuck", on the dashboard and on the phone, for a
 * cartridge that was working normally. On 2026-12-09 two busy cartridges were flagged 15 and 8 times.
 *
 * The SETS this file holds to:
 *   · the 4 kinds of alert (STUCK_KINDS): each is raised by its own evidence and by nothing else;
 *   · every shape of successful output that mentions failure: never an alert;
 *   · one alert per kind per cartridge: the same condition a minute later is not a new alert.
 */
import './helpers/isolated-db.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import db from '../src/db.js';
import { analyzeAgent, alertIsNew, STUCK_KINDS, FAILURE_EVENTS, SAME_FAILURE_LIMIT, ANY_FAILURE_LIMIT, SILENCE_LIMIT_MS } from '../src/stuck-detector.ts';

let n = 0;
function agent(status = 'working'): string {
  const id = `stuck-a-${++n}`;
  db.prepare('INSERT INTO agents (id, name, machine, status, last_seen) VALUES (?, ?, ?, ?, ?)').run(id, id, 'test', status, new Date().toISOString());
  return id;
}
let clock = Date.now() - 60_000;
/** One activity row, each a little later than the one before. */
function act(agentId: string, eventType: string, toolName: string, input: unknown, result: unknown, at?: number): void {
  clock += 10;
  db.prepare('INSERT INTO activity (id, agent_id, event_type, tool_name, tool_input, tool_result, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(randomUUID(), agentId, eventType, toolName, JSON.stringify(input), typeof result === 'string' ? result : JSON.stringify(result), new Date(at ?? clock).toISOString());
}
const ok = (agentId: string, result: unknown, tool = 'Bash', input: unknown = { command: `cmd ${Math.random()}` }) => act(agentId, 'PostToolUse', tool, input, result);
const failed = (agentId: string, input: unknown, error = 'Exit code 1', tool = 'Bash') => act(agentId, 'PostToolUseFailure', tool, input, { error });

test('the declared sets are the ones this file covers', () => {
  assert.deepEqual([...STUCK_KINDS], ['error-loop', 'failing', 'silence', 'permission']);
  assert.deepEqual([...FAILURE_EVENTS], ['PostToolUseFailure']);
});

// Every one of these is the output of a tool call that SUCCEEDED. Each was, or would have been, an "error".
const MENTIONS_FAILURE: [string, unknown][] = [
  ['source code read with Read', { type: 'text', file: { filePath: '/r/test-builds.ts', content: 'export class TestBuildError extends Error {}\nthrow new TypeError("failed")' } }],
  ['source code read with cat', { stdout: "catch (err) { return `Failed to run: ${err instanceof Error ? err.message : String(err)}`; }", stderr: '' }],
  ['a passing test run', { stdout: 'ℹ tests 2043\nℹ pass 2043\nℹ fail 0\n0 failed', stderr: '' }],
  ['a compiler warning', { stdout: 'warning: constant `OMISSION_DURABLE_READ_FAILED` is never used', stderr: '' }],
  ['a grep for the word', { stdout: 'src/a.ts:12:  /error/i, /Error:/, /failed/i, /Cannot /, /ENOENT/', stderr: '' }],
  ['a log being read', { stdout: '[stuck] Agent 0e9f: Error loop: 4 consecutive errors. exit code 1. command not found', stderr: '' }],
  ['a truncated result', { result: '{"stdout": "SyntaxError ImportError ModuleNotFoundError EACCES EPERM No such file"}...truncated' }],
  ['a web page', { bytes: 708, code: 301, codeText: 'Moved Permanently', result: 'REDIRECT DETECTED: Cannot follow. Error: none' }],
  ['a file written', { type: 'create', filePath: '/r/errors.ts', content: 'export class AppError extends Error {}' }],
];

test('output that mentions failure is not a failure: a working cartridge is never called stuck for what it read', () => {
  // Each shape alone, many times over…
  for (const [name, result] of MENTIONS_FAILURE) {
    const a = agent();
    for (let i = 0; i < 12; i++) ok(a, result);
    assert.equal(analyzeAgent(a), null, `${name}: 12 successful calls whose output mentions failure`);
  }
  // …and all of them one after the other, as a real session reads.
  const a = agent();
  for (const [, result] of MENTIONS_FAILURE) ok(a, result);
  assert.equal(analyzeAgent(a), null);
});

test('error-loop: the same call failing over and over — and only that', () => {
  const same = { command: 'npm test' };
  const a = agent();
  for (let i = 0; i < SAME_FAILURE_LIMIT - 1; i++) failed(a, same);
  assert.equal(analyzeAgent(a), null, 'one short of the limit');
  failed(a, same, 'Exit code 1\nAssertionError: expected 2');
  const alert = analyzeAgent(a)!;
  assert.equal(alert.kind, 'error-loop');
  assert.equal(alert.severity, 'high');
  assert.match(alert.pattern, new RegExp(`${SAME_FAILURE_LIMIT} times in a row`));
  assert.match(alert.pattern, /npm test/);
  assert.match(alert.pattern, /AssertionError: expected 2|Exit code 1/);

  // A success ends the run of failures: the cartridge moved on.
  ok(a, { stdout: 'ok', stderr: '' });
  assert.equal(analyzeAgent(a), null, 'a success after the failures');

  // Working on a failing test is not a loop: the command fails, the agent edits, it fails again.
  const b = agent();
  for (let i = 0; i < SAME_FAILURE_LIMIT + 2; i++) { failed(b, same); ok(b, { type: 'update', filePath: '/r/a.ts' }, 'Edit', { file_path: '/r/a.ts' }); }
  failed(b, same);
  assert.equal(analyzeAgent(b), null, 'fail · edit · fail · edit is work, not a loop');

  // Different calls failing are not "the same call".
  const c = agent();
  for (let i = 0; i < SAME_FAILURE_LIMIT + 1; i++) failed(c, { command: `try ${i}` });
  assert.equal(analyzeAgent(c), null, 'different commands, under the any-failure limit');

  // What is neither a tool call nor its result does not break or make a run.
  const d = agent();
  failed(d, same); act(d, 'notification', '', {}, {}); failed(d, same); act(d, 'SubagentStop', '', {}, {});
  for (let i = 2; i < SAME_FAILURE_LIMIT; i++) failed(d, same);
  assert.equal(analyzeAgent(d)?.kind, 'error-loop');
});

test('failing: nothing has worked for a long run of calls, whatever they were', () => {
  const a = agent();
  for (let i = 0; i < ANY_FAILURE_LIMIT - 1; i++) failed(a, { command: `try ${i}` });
  assert.equal(analyzeAgent(a), null);
  failed(a, { command: 'the last one' });
  const alert = analyzeAgent(a)!;
  assert.equal(alert.kind, 'failing');
  assert.equal(alert.severity, 'medium');
  assert.match(alert.pattern, new RegExp(`${ANY_FAILURE_LIMIT} tool calls in a row failed`));
});

test('silence: "working" with no sign of life for the limit — and not while it waits on background work', () => {
  const old = Date.now() - SILENCE_LIMIT_MS - 60_000;
  const a = agent('working');
  for (let i = 0; i < 3; i++) act(a, 'PostToolUse', 'Bash', {}, { stdout: 'x' }, old + i);
  assert.equal(analyzeAgent(a)?.kind, 'silence');

  const recent = agent('working');
  for (let i = 0; i < 3; i++) act(recent, 'PostToolUse', 'Bash', {}, { stdout: 'x' }, Date.now() - SILENCE_LIMIT_MS + 120_000 + i);
  assert.equal(analyzeAgent(recent), null, 'inside the limit');

  for (const status of ['waiting', 'background', 'idle', 'offline']) {
    const b = agent(status);
    for (let i = 0; i < 3; i++) act(b, 'PostToolUse', 'Bash', {}, { stdout: 'x' }, old + i);
    assert.equal(analyzeAgent(b), null, `${status} is not "working and silent"`);
  }
});

test('permission: a request nobody answered — raised whatever the cartridge last did', () => {
  const a = agent('waiting');
  db.prepare("INSERT INTO permissions (id, agent_id, tool_name, status, created_at) VALUES (?, ?, 'Bash', 'pending', ?)").run(randomUUID(), a, new Date(Date.now() - 6 * 60_000).toISOString());
  assert.equal(analyzeAgent(a)?.kind, 'permission');
  const b = agent('waiting');
  db.prepare("INSERT INTO permissions (id, agent_id, tool_name, status, created_at) VALUES (?, ?, 'Bash', 'pending', ?)").run(randomUUID(), b, new Date(Date.now() - 60_000).toISOString());
  assert.equal(analyzeAgent(b), null, 'a minute old');
});

test('one alert per kind: the same condition, reworded a minute later, is not announced again', () => {
  const old = Date.now() - SILENCE_LIMIT_MS - 60_000;
  const a = agent('working');
  for (let i = 0; i < 3; i++) act(a, 'PostToolUse', 'Bash', {}, { stdout: 'x' }, old + i);
  const first = analyzeAgent(a)!;
  assert.equal(alertIsNew(a, first), true, 'the first time');
  // The wording counts minutes, so it differs on a later tick; the condition is the same.
  const later = { ...first, pattern: first.pattern.replace(/\d+ minutes/, '999 minutes') };
  assert.notEqual(later.pattern, first.pattern);
  assert.equal(alertIsNew(a, later), false, 'a minute later');
  assert.equal(alertIsNew(a, { ...first, kind: 'permission' }), true, 'another kind is another alert');
});
