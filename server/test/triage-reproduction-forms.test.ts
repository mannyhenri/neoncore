/**
 * A REPRODUCTION IS ACCEPTED IN THE FORM THE REPOSITORY'S OWN TESTS TAKE — AND ITS SUITE IS THE ONE THAT EXISTS.
 *
 * SEEN (2026-12-17, the first bugs followed through on the Gridlight board):
 *   GRD-3918 — the cartridge added a failing `#[test]` to agent/src/tflop_tracker.rs, where that
 *   module's tests live. NeonCore answered "agent/src/tflop_tracker.rs is not a test file", labelled
 *   the bug ai-not-reproduced and TOLD THE REPORTER it could not be reproduced. It had been.
 *   GRD-3901 / GRD-3918 — both cartridges noted that the source's suite, `npm test`, does not exist
 *   in a repository of several parts (no package.json at its root): every fix would have died at
 *   "the full suite (npm test) fails after the fix".
 *
 * SCOPE — 6 things:
 *   1 test files by name       EVERY naming convention in NAMED (and none of NOT_TESTS)
 *   2 tests inside the source  for EVERY language in IN_SOURCE_TESTS: a source file the branch adds a test to IS the reproduction
 *   3 a form NeonCore refuses  for EVERY refusal: the reporter is never told "not reproduced" — the cartridge is told why
 *                              (at once, or asked once more), and a second miss goes to a person
 *   4 the guardrails           for EVERY in-source language: a fix may not remove a test, switch one off or change an
 *                              assertion in that file; the reproduction's own lines do not count toward the size, the fix's do
 *   5 the suite                the cartridge may name the suite of the part it works in — at reproduce, or with its fix
 *                              (a bug already past reproduce) — NeonCore runs THAT after the fix, and says so in the fix
 *                              request and the pull request; without one, the source's command
 *   6 Retry starts the count again  a retried bug gets its two tries back (reproduce and fix)
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import { SUBMISSION_FIELDS } from '../src/lib/triage/types.ts';
import { createSource, createIssue, getIssue, eventsOf, updateIssue, updateSettings } from '../src/lib/triage/store.ts';
import { setMessengerJira } from '../src/lib/triage/messenger.ts';
import { setTriageSender, openRequest } from '../src/lib/triage/dispatch.ts';
import { commitWork, setSandbox } from '../src/lib/triage/sandbox.ts';
import { IN_SOURCE_TESTS, SKIP_PATTERNS, checkFix, isTestFile, parseDiff } from '../src/lib/triage/guardrails.ts';
import { retryIssue, setEngineJira, startStage, submitTriageResult, sweepTriage, triageSettled } from '../src/lib/triage/engine.ts';

installStubIO();
Object.assign(process.env, { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com' });

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nc-repro-forms-')));
process.on('exit', () => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* leave it */ } });
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const write = (repo: string, rel: string, text: string) => { fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true }); fs.writeFileSync(path.join(repo, rel), text); };

// ── what is played ─────────────────────────────────────────────────────────────────────────
const told: string[] = []; const labels: string[] = [];
setMessengerJira(() => ({
  addComment: async (_k: string, body: unknown) => { told.push(JSON.stringify(body)); return { id: '1' }; },
  addLabels: async (_k: string, l: string[]) => { labels.push(...l); return null; }, transitionTo: async () => true, addRemoteLink: async () => null,
}));
setEngineJira(() => ({
  search: async () => [], getIssue: async () => { throw new Error('none'); }, comments: async () => [],
  myself: async () => ({ accountId: 'svc', displayName: 'NeonCore' }), createIssue: async () => ({ key: 'X-1' }), addRemoteLink: async () => null,
}));
const sent: { agentId: string; prompt: string }[] = [];
setTriageSender((agentId, prompt) => { sent.push({ agentId, prompt }); return { ok: true }; });
const ran: string[] = []; const prBodies: string[] = [];
let fixedMarker = 'FIXED';
setSandbox({
  agentFor: (repo) => (db.prepare('SELECT id FROM agents WHERE repo_path = ?').get(repo) as { id: string } | undefined)?.id,
  // A reproduction fails until the application file carries the fix; a suite passes unless it is the one that does not exist.
  runCommand: async (cwd, command) => {
    ran.push(command);
    if (command === 'npm test') return { code: 254, output: 'npm error enoent Could not read package.json' };
    if (command.includes('suite')) return { code: 0, output: 'ok' };
    const fixed = fs.readdirSync(path.join(cwd, 'src')).some((f) => fs.readFileSync(path.join(cwd, 'src', f), 'utf8').includes(fixedMarker));
    return { code: fixed ? 0 : 1, output: `ran ${command}` };
  },
  openPr: async (cwd, i) => { await commitWork(cwd, i.title, i.ignore); prBodies.push(i.body); return `https://github.com/acme/${path.basename(cwd)}/pull/${prBodies.length}`; },
  prState: async () => ({ state: 'OPEN' as const, reviewDecision: '', mergeCommit: '', reviewComments: [] }),
  isReleased: async () => false,
});

let n = 0;
/** A repository on `main` holding one application file, with a cartridge open in it. */
function makeRepo(file: string, body: string, testCommand = 'npm run suite') {
  sent.length = 0; ran.length = 0; told.length = 0; labels.length = 0; prBodies.length = 0;
  updateSettings({ paused: false, dailyDispatchCap: 100000 });
  const name = `part-${++n}`; const repo = path.join(ROOT, name);
  git(ROOT, 'init', '-q', '-b', 'main', repo);
  write(repo, file, body);
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'first');
  db.prepare(`INSERT OR REPLACE INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, agent_type) VALUES (?, ?, 'box', ?, ?, 'idle', ?, 'claude')`)
    .run(`cart-${name}`, `box/${name}`, repo, name, new Date().toISOString());
  const src = createSource({
    name: `src-${name}`, jiraBaseUrl: 'https://acme.atlassian.net', authEnv: { email: 'JIRA_EMAIL', token: 'JIRA_TOKEN' },
    projects: ['SHOP'], repoFor: { SHOP: repo }, triageAgentId: `cart-${name}`, testCommand,
  });
  const i = createIssue({ sourceId: src.id, issueKey: `SHOP-${n}`, projectKey: 'SHOP', summary: 'Totals are wrong', description: 'Steps…', reporterId: 'rep-1', reporterName: 'Rita' });
  updateIssue(i.id, { stage: 'reproduce', state: 'working', repoPath: repo });
  return { repo, id: i.id };
}
async function settle() { for (let i = 0; i < 4; i++) { await triageSettled(); await sweepTriage(Date.now() + i); await triageSettled(); } }
async function answer(issueId: string, result: Record<string, unknown>) {
  const req = openRequest(issueId);
  assert.ok(req && req.status === 'pending', `no request is open at ${getIssue(issueId)!.stage} (${getIssue(issueId)!.state})\n${trail(issueId)}`);
  submitTriageResult(req.id, result);
  await settle();
}
const trail = (id: string) => eventsOf(id).map((e) => e.summary).join('\n');
const at = (id: string) => { const i = getIssue(id)!; return `${i.stage}/${i.state}`; };
const toldNotReproduced = () => told.some((t) => /reproduc/i.test(t)) || labels.includes('ai-not-reproduced');

// ── 1 · test files by name ─────────────────────────────────────────────────────────────────

const NAMED: Record<string, string> = {
  'a tests/ folder': 'agent/tests/parse.rs', 'a test/ folder': 'server/test/total.js', '__tests__': 'src/components/__tests__/Total.tsx',
  'a spec/ folder': 'spec/models/total.rb', '.test.ts': 'src/total.test.ts', '.spec.jsx': 'src/Total.spec.jsx', '.test.mjs': 'lib/total.test.mjs',
  'test_*.py': 'scripts/verify/test_desktop_cloud_autoconfig_ui.py', '*_test.py': 'pkg/total_test.py', '*_test.go': 'pkg/total_test.go',
  '*_test.rb': 'lib/total_test.rb', '*_spec.rb': 'lib/total_spec.rb', '*Test.java': 'src/main/TotalTest.java', '*Tests.cs': 'Shop/TotalTests.cs',
  '*Test.kt': 'app/TotalTest.kt', '*Tests.swift': 'Shop/TotalTests.swift', '*Test.php': 'app/TotalTest.php', '*Spec.scala': 'core/TotalSpec.scala',
  '*_test.dart': 'lib/total_test.dart', '*_test.exs': 'lib/total_test.exs', '*_test.cc': 'core/total_test.cc', '*_test.cpp': 'core/total_test.cpp',
};
const NOT_TESTS = ['src/total.js', 'agent/src/tflop_tracker.rs', 'lib/contest.py', 'src/latest.ts', 'app/Attestation.java', 'docs/testing.md', 'src/protest.go', 'core/total.cc'];

for (const [convention, file] of Object.entries(NAMED)) {
  test(`1 · ${convention} is a test file (${file})`, () => assert.equal(isTestFile(file), true));
}
test('1 · an application file is not a test file by its name', () => {
  for (const f of NOT_TESTS) assert.equal(isTestFile(f), false, f);
});

// ── 2–4 · tests that live inside the source file ───────────────────────────────────────────

/** Per language: the application file, the test the cartridge adds to it, and what a fix may not do there. */
const SAMPLES: Record<string, { file: string; app: string; existingTest: string; newTest: string; fix: [string, string]; switchOff: [string, string]; assertion: [string, string] }> = {
  Rust: {
    file: 'src/total.rs',
    app: 'pub fn total(a: i32, b: i32) -> i32 { a - b }\n',
    existingTest: '#[cfg(test)]\nmod tests {\n    use super::*;\n    #[test]\n    fn zero() {\n        assert_eq!(total(0, 0), 0);\n    }\n}\n',
    newTest: '#[cfg(test)]\nmod repro {\n    use super::*;\n    #[tokio::test]\n    async fn adds() {\n        assert_eq!(total(1, 2), 3);\n    }\n}\n',
    fix: ['a - b }', 'a + b } // FIXED'], switchOff: ['    #[test]', '    #[ignore]\n    #[test]'], assertion: ['assert_eq!(total(0, 0), 0);', 'assert_eq!(total(0, 0), 1);'],
  },
  Zig: {
    file: 'src/total.zig',
    app: 'pub fn total(a: i32, b: i32) i32 { return a - b; }\n',
    existingTest: 'test "zero" {\n    try std.testing.expectEqual(@as(i32, 0), total(0, 0));\n}\n',
    newTest: 'test "adds" {\n    try std.testing.expectEqual(@as(i32, 3), total(1, 2));\n}\n',
    fix: ['a - b; }', 'a + b; } // FIXED'], switchOff: ['test "zero" {', 'test "zero" {\n    return error.SkipZigTest;'], assertion: ['expectEqual(@as(i32, 0), total(0, 0))', 'expectEqual(@as(i32, 1), total(0, 0))'],
  },
  D: {
    file: 'src/total.d',
    app: 'int total(int a, int b) { return a - b; }\n',
    existingTest: 'unittest\n{\n    assert(total(0, 0) == 0);\n}\n',
    newTest: 'unittest\n{\n    assert(total(1, 2) == 3);\n}\n',
    fix: ['a - b; }', 'a + b; } // FIXED'], switchOff: ['unittest\n{', 'version(none) unittest\n{'], assertion: ['assert(total(0, 0) == 0);', 'assert(total(0, 0) == 1);'],
  },
};

test('2 · every in-source language has a sample here, and nothing else does', () => {
  assert.deepEqual(IN_SOURCE_TESTS.map((l) => l.label).sort(), Object.keys(SAMPLES).sort());
});

for (const [lang, s] of Object.entries(SAMPLES)) {
  const start = async () => { const made = makeRepo(s.file, s.app + s.existingTest); await startStage(made.id); await settle(); return made; };
  const REPRO = { reproduced: true, testFile: s.file, command: `run-one ${s.file} adds`, tried: 'gave it 1 and 2' };
  const read = (repo: string) => fs.readFileSync(path.join(repo, s.file), 'utf8');
  const diffOf = (repo: string) => git(repo, 'diff', 'main', '--');
  const LIMITS = { protectedPaths: [], maxFiles: 5, maxLines: 200 };

  test(`2 · ${lang}: a test added to ${s.file} is the reproduction — the bug goes on to its fix`, async () => {
    const { repo, id } = await start();
    write(repo, s.file, read(repo) + s.newTest);
    await answer(id, REPRO);
    assert.equal(at(id), 'fix/working', trail(id));
    assert.equal(getIssue(id)!.repro.testFile, s.file);
    assert.equal(toldNotReproduced(), false, 'the reporter was told it could not be reproduced');
    assert.ok(labels.includes('ai-reproduced'));
  });

  test(`3 · ${lang}: ${s.file} named, but the branch adds no test to it → asked once more with the reason, then a person; the reporter is never told "not reproduced"`, async () => {
    const { repo, id } = await start();
    write(repo, s.file, read(repo) + '// a note, not a test\n');
    await answer(id, REPRO);
    assert.equal(at(id), 'reproduce/working', trail(id));
    assert.match(sent.at(-1)!.prompt, /adds no test to it/);
    assert.equal(toldNotReproduced(), false);
    await answer(id, REPRO);
    assert.equal(at(id), 'reproduce/handed_over', trail(id));
    assert.equal(toldNotReproduced(), false, 'a form problem was told to the reporter as "not reproduced"');
    assert.equal(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main', 'the folder was given back');
  });

  test(`4 · ${lang}: the reproduction's lines in ${s.file} do not count toward the fix's size — the fix's own lines do`, async () => {
    const { repo, id } = await start();
    write(repo, s.file, read(repo) + s.newTest);
    await answer(id, REPRO);
    const reproLines = getIssue(id)!.repro.lines;
    assert.equal(reproLines, s.newTest.trimEnd().split('\n').length);
    write(repo, s.file, read(repo).replace(s.fix[0], s.fix[1]));
    // 2 changed lines of fix + the reproduction: inside a limit of 2 only if the reproduction is not counted.
    assert.deepEqual(checkFix(diffOf(repo), { ...LIMITS, maxLines: 2, reproTestFile: s.file, reproLines }).problems, []);
    assert.match(checkFix(diffOf(repo), { ...LIMITS, maxLines: 1, reproTestFile: s.file, reproLines }).problems.join(), /changes 2 lines \(limit 1\)/);
    // And the whole flow: the fix is confirmed and goes to a pull request.
    await answer(id, { fixed: true, cause: 'a minus instead of a plus', summary: 'use +' });
    assert.equal(at(id), 'follow_up/waiting_review', trail(id));
  });

  for (const [what, breakIt] of Object.entries({
    'removes an existing test': (text: string) => text.replace(s.existingTest, ''),
    'switches a test off': (text: string) => text.replace(s.switchOff[0], s.switchOff[1]),
    'changes an existing assertion': (text: string) => text.replace(s.assertion[0], s.assertion[1]),
  })) {
    test(`4 · ${lang}: a fix that ${what} in ${s.file} is refused`, () => {
      const { repo } = makeRepo(s.file, s.app + s.existingTest);
      git(repo, 'checkout', '-q', '-b', 'bug/X');
      const before = read(repo);
      const after = breakIt(before).replace(s.fix[0], s.fix[1]);
      assert.notEqual(breakIt(before), before, 'the sample did not change the file');
      write(repo, s.file, after);
      const v = checkFix(diffOf(repo), LIMITS);
      assert.equal(v.ok, false, `got through:\n${diffOf(repo)}`);
    });
  }

  test(`4 · ${lang}: a plain fix in ${s.file}, tests untouched, is accepted`, () => {
    const { repo } = makeRepo(s.file, s.app + s.existingTest);
    write(repo, s.file, read(repo).replace(s.fix[0], s.fix[1]));
    assert.deepEqual(checkFix(diffOf(repo), LIMITS).problems, []);
  });
}

test('4 · every way of switching a test off has a sample that parses as one', () => {
  const samples: Record<string, string> = { '#[ignore]': '    #[ignore = "later"]', 'error.SkipZigTest': '    return error.SkipZigTest;', 'version(none)': 'version(none) unittest' };
  for (const [label, sample] of Object.entries(samples)) {
    const re = SKIP_PATTERNS.find(([l]) => l === label)?.[1];
    assert.ok(re, `no skip pattern called ${label}`);
    assert.match(sample, re);
  }
});

// ── 3 · a file that is no test at all ──────────────────────────────────────────────────────

for (const file of ['src/total.js', 'README.md']) {
  test(`3 · ${file} submitted as the test: refused at once with the reason — nothing told to the reporter, the request stays open`, async () => {
    const { id } = makeRepo('src/total.js', 'module.exports = (a, b) => a - b;\n');
    await startStage(id); await settle();
    const req = openRequest(id)!;
    assert.throws(() => submitTriageResult(req.id, { reproduced: true, testFile: file, command: 'node x', tried: 't' }), /is not a test file/);
    await settle();
    assert.equal(openRequest(id)!.id, req.id, 'the request was closed');
    assert.equal(at(id), 'reproduce/working');
    assert.equal(toldNotReproduced(), false);
  });
}

// ── 5 · the suite ──────────────────────────────────────────────────────────────────────────

test('5 · a reproduce answer may name the suite — it is one of the stage\'s fields', () => {
  assert.ok(SUBMISSION_FIELDS.reproduce.includes('suite'));
});

for (const [name, suite, expected] of [
  ['the cartridge named the suite of its part', 'cargo suite --manifest-path agent/Cargo.toml', 'cargo suite --manifest-path agent/Cargo.toml'],
  ['no suite named', '', 'npm run suite'],
] as const) {
  test(`5 · ${name}: NeonCore runs \`${expected}\` after the fix, and the fix request and the pull request say so`, async () => {
    const { repo, id } = makeRepo('src/total.js', 'module.exports = (a, b) => a - b;\n', suite ? 'npm test' : 'npm run suite');
    await startStage(id); await settle();
    assert.match(sent.at(-1)!.prompt, /`suite`/, 'the reproduce request does not say a suite can be named');
    write(repo, 'test/total.test.js', "test('adds', () => { expect(total(1, 2)).toBe(3); });\n");
    await answer(id, { reproduced: true, testFile: 'test/total.test.js', command: 'node --test total', tried: 't', ...(suite ? { suite } : {}) });
    assert.equal(at(id), 'fix/working', trail(id));
    assert.ok(sent.at(-1)!.prompt.includes(`\`${expected}\``), 'the fix request names another suite');
    write(repo, 'src/total.js', 'module.exports = (a, b) => a + b; // FIXED\n');
    ran.length = 0;
    await answer(id, { fixed: true, cause: 'a minus instead of a plus', summary: 'use +' });
    assert.deepEqual(ran, ['node --test total', expected]);
    assert.equal(at(id), 'follow_up/waiting_review', trail(id));
    assert.ok(prBodies[0].includes(`\`${expected}\` passes`), prBodies[0]);
  });
}

test('5 · a bug already past reproduce: the suite named WITH THE FIX is the one run, and the pull request says so', async () => {
  assert.ok(SUBMISSION_FIELDS.fix.includes('suite'));
  const { repo, id } = makeRepo('src/total.js', 'module.exports = (a, b) => a - b;\n', 'npm test');
  await startStage(id); await settle();
  write(repo, 'test/total.test.js', "test('adds', () => { expect(total(1, 2)).toBe(3); });\n");
  await answer(id, { reproduced: true, testFile: 'test/total.test.js', command: 'node --test total', tried: 't' });
  assert.match(sent.at(-1)!.prompt, /`suite`/, 'the fix request does not say a suite can be named');
  write(repo, 'src/total.js', 'module.exports = (a, b) => a + b; // FIXED\n');
  ran.length = 0;
  await answer(id, { fixed: true, cause: 'a minus instead of a plus', summary: 'use +', suite: 'just suite-scripts' });
  assert.deepEqual(ran, ['node --test total', 'just suite-scripts']);
  assert.equal(at(id), 'follow_up/waiting_review', trail(id));
  assert.ok(prBodies[0].includes('`just suite-scripts` passes'), prBodies[0]);
});

// ── 6 · Retry ──────────────────────────────────────────────────────────────────────────────

test('6 · Retry gives a bug its two tries back, at reproduce and at fix', async () => {
  const s = SAMPLES.Rust;
  const { repo, id } = makeRepo(s.file, s.app + s.existingTest);
  await startStage(id); await settle();
  const REPRO = { reproduced: true, testFile: s.file, command: 'run-one adds', tried: 't' };
  await answer(id, REPRO); await answer(id, REPRO);
  assert.equal(at(id), 'reproduce/handed_over', trail(id));
  await retryIssue(id); await settle();
  await answer(id, REPRO);
  assert.equal(at(id), 'reproduce/working', `after a retry the first miss handed it over again\n${trail(id)}`);
  write(repo, s.file, fs.readFileSync(path.join(repo, s.file), 'utf8') + s.newTest);
  await answer(id, REPRO);
  assert.equal(at(id), 'fix/working', trail(id));
  // The fix: claimed twice without being made → handed over; retried → the first unconfirmed claim asks again.
  const FIX = { fixed: true, cause: 'c', summary: 's' };
  await answer(id, FIX); await answer(id, FIX);
  assert.equal(at(id), 'fix/handed_over', trail(id));
  await retryIssue(id); await settle();
  await answer(id, FIX);
  assert.equal(at(id), 'fix/working', `after a retry the first unconfirmed fix handed it over again\n${trail(id)}`);
});
