/**
 * "IT CONSTANTLY COMPLAINS IT'S STUCK WHEN IT ISN'T" — the error loop counted a step as an error when
 * the word "error" (or "failed", "Cannot ", "No such "…) appeared ANYWHERE in what the tool printed.
 * Reading a source file, a grep, a test run listing test names — four ordinary steps in a row, and the
 * cartridge was flagged "Stuck: Error loop".
 *
 * A step is an error when the TOOL says it failed, not when its output mentions errors:
 *   a structured result (Claude Code's — { stdout, stderr, … }) → only its own failure fields
 *   a plain-text result (Codex, older reporters) → only a failure the text reports about itself
 *
 * SET-BASED: every result shape × error or not; then the loop itself, both ways.
 */
import './helpers/isolated-db.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import db from '../src/db.js';
import { analyzeAgent, stepFailed } from '../src/stuck-detector.js';

const bash = (stdout: string, extra: Record<string, unknown> = {}) => JSON.stringify({ stdout, stderr: '', interrupted: false, isImage: false, ...extra });

const CASES: [string, string, boolean][] = [
  ['reading code that handles errors', bash("if (err) throw new Error('failed to read');\nconsole.error('Cannot open');"), false],
  ['a grep for "error"', bash('src/stuck-detector.ts:33:  // Pattern 1: Error loop — 3+ consecutive errors'), false],
  ['a test run that names failing cases', bash('not ok 1 - a file it cannot read (a merge conflict) is left alone\n  error: |-\n# pass 6\n# fail 1'), false],
  ['a file read', JSON.stringify({ type: 'text', file: { filePath: '/x.ts', content: 'export class NotFoundError extends Error {}' } }), false],
  ['a truncated structured result', JSON.stringify({ result: `${bash('TypeError: x is undefined\n'.repeat(400)).slice(0, 8000)}...truncated` }), false],
  ['an empty result', '{}', false],
  ['a structured failure: is_error', JSON.stringify({ is_error: true, content: 'boom' }), true],
  ['a structured failure: an error field', JSON.stringify({ error: 'Exit code 1\nnpm ERR! missing script' }), true],
  ['a structured failure: a non-zero exit code', JSON.stringify({ stdout: '', exitCode: 2 }), true],
  ['a structured failure: success false', JSON.stringify({ success: false, message: 'no' }), true],
  ['plain text: an exit code', 'Exit code: 1\nsomething went wrong', true],
  ['plain text: a traceback', 'Traceback (most recent call last):\n  File "x.py", line 1\nModuleNotFoundError: No module named foo', true],
  ['plain text: command not found', 'zsh: command not found: pnpmx', true],
  ['plain text: an error line of its own', 'error[E0425]: cannot find value `x` in this scope', true],
  ['plain text: output that mentions errors', 'src/a.ts: handles the error case; 0 failed', false],
  ['plain text: ok', 'All 12 tests passed', false],
];

test('every result shape: an error only when the tool says it failed', () => {
  for (const [what, result, failed] of CASES) assert.equal(stepFailed(result), failed, what);
});

let n = 0;
function agent(results: string[]): string {
  const id = `sd-a-${++n}`;
  db.prepare(`INSERT INTO agents (id, name, machine, repo_path, status, last_seen) VALUES (?, ?, 'here', '', 'working', ?)`).run(id, id, new Date().toISOString());
  results.forEach((r, i) => db.prepare(`INSERT INTO activity (id, agent_id, event_type, tool_name, tool_input, tool_result, timestamp) VALUES (?, ?, 'PostToolUse', 'Bash', '{}', ?, ?)`)
    .run(`${id}-${i}`, id, r, new Date(Date.now() - (results.length - i) * 1000).toISOString()));
  return id;
}

test('ordinary steps that print the word "error" are not an error loop', () => {
  const id = agent(CASES.filter(([, , f]) => !f).map(([, r]) => r));
  assert.equal(analyzeAgent(id)?.pattern.startsWith('Error loop') ?? false, false);
});

test('three real failures in a row still are', () => {
  const id = agent([bash('ok'), JSON.stringify({ error: 'Exit code 1' }), JSON.stringify({ error: 'Exit code 1' }), JSON.stringify({ error: 'Exit code 127\ncommand not found' })]);
  // The wording is the merged detector's (test/stuck-detector.test.ts): the same call, and the reason rather than the bare exit code.
  assert.match(analyzeAgent(id)?.pattern ?? '', /^Error loop: the same call failed 3 times in a row \(Bash\)\. Last: "command not found"/);
});
