/**
 * T8 — the "## Change impact" section a feature's Plan stage receives (docs/codeatlas-impact/plan.md D9–D11).
 *   names     SET-BASED over every way a brief can name code — a file path, a full symbol id, `name`,
 *             `name()`, name() — and the plain words that must NOT count (an article "a", "main", a
 *             longer path that only starts with a mapped one)
 *   section   named → the affected symbols, the risk band and the retest files, every repo id inside
 *             <repo-data>, and a pointer to neoncore_atlas_impact · nothing named → "No impact found" ·
 *             an unmappable repo or a map past the wait → "Impact unavailable", never a throw
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installStubIO } from './helpers/stub-io.ts';

process.env.NEONCORE_ATLAS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-impact-brief-'));
installStubIO();
const { namesIn, briefImpactSection } = await import('../src/lib/atlas/impact-brief.ts');
const { setImpactMapWait } = await import('../src/lib/atlas/impact.ts');

function repo(): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'impact-brief-repo-')));
  const files: Record<string, string> = {
    'src/c.ts': 'export function c(x: number): number {\n  return x * 2;\n}\n',
    'src/b.ts': "import { c } from './c';\n\nexport function b(x: number): number {\n  return c(x) + 1;\n}\n",
    'src/a.ts': "import { b } from './b';\n\nexport function a(x: number): number {\n  return b(x) + 1;\n}\n",
    'src/main.ts': "import { a } from './a';\n\nexport function main(): number {\n  return a(1);\n}\n",
    'test/a.test.ts': "import { a } from '../src/a';\n\nif (a(1) !== 4) throw new Error('a');\n",
  };
  for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); }
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t' };
  for (const args of [['-c', 'init.defaultBranch=main', 'init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'init']]) execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: d, env });
  return d;
}
const REPO_DATA = /<repo-data\b[^>]*>([\s\S]*?)<\/repo-data>/g;
const inside = (s: string) => [...s.matchAll(REPO_DATA)].map((m) => m[1]).join('\n');
const outside = (s: string) => s.replace(REPO_DATA, '');

const MAP = {
  files: ['src/c.ts', 'src/a.ts', 'src/main.ts', 'src/lib/util.ts'],
  symbols: [{ id: 'src/a.ts#a', name: 'a' }, { id: 'src/main.ts#main', name: 'main' }, { id: 'src/lib/util.ts#Base.greet', name: 'Base.greet' }, { id: 'src/c.ts#c', name: 'c' }],
};

test('names: every way a brief names code counts, plain words do not', () => {
  const CASES: [string, string[]][] = [
    ['Change src/c.ts so it doubles.', ['src/c.ts']],
    ['Touch (src/c.ts) and "src/main.ts".', ['src/c.ts', 'src/main.ts']],
    ['Rework src/a.ts#a.', ['src/a.ts#a']],
    ['Make `a()` add two.', ['src/a.ts#a']],
    ['Make `a` add two.', ['src/a.ts#a']],
    ['Then call main() twice.', ['src/main.ts#main']],
    ['Fix `greet()` in the base class.', ['src/lib/util.ts#Base.greet']],
    ['Add a small export of the main data to a new report page.', []],
    ['See src/c.tsx and src/c.ts.bak and lib/src/c.ts.', []],
    ['Nothing named here: a, main, c.', []],
  ];
  for (const [text, want] of CASES) assert.deepEqual(namesIn(text, MAP), want, text);
});

test('section: a named brief gets its impact, quoted as data, and the tool', async () => {
  const r = repo();
  const s = await briefImpactSection({ summary: 'Doubling.', inScope: 'Change how src/c.ts doubles its input, and make `a()` add two instead of one.' }, r);
  assert.match(s, /^## Change impact/);
  assert.match(s, /neoncore_atlas_impact/);
  assert.match(s, /\b(Low|Medium|High)\b/);
  const data = inside(s);
  for (const id of ['src/b.ts#b', 'src/a.ts#a', 'src/main.ts#main', 'test/a.test.ts']) assert.ok(data.includes(id), `${id} missing from the report:\n${s}`);
  for (const id of ['src/b.ts#b', 'src/main.ts#main', 'test/a.test.ts']) assert.ok(!outside(s).includes(id), `${id} outside <repo-data>`);
  assert.equal(s.split('\n').filter((l) => l.startsWith('## ')).length, 1, 'one heading: the next "## " ends the section');
});

test('section: nothing named → "No impact found"; unmappable or past the wait → "Impact unavailable"', async () => {
  const r = repo();
  assert.match(await briefImpactSection({ inScope: 'Add a small export of the main data to a new report page.' }, r), /^## Change impact\n[\s\S]*No impact found/);
  assert.match(await briefImpactSection({ inScope: 'Change src/c.ts.' }, '/no/such/repo/anywhere'), /^## Change impact\n[\s\S]*Impact unavailable/);
  setImpactMapWait(1);
  try {
    assert.match(await briefImpactSection({ inScope: 'Change src/c.ts.' }, repo()), /^## Change impact\n[\s\S]*Impact unavailable[\s\S]*still mapping/i);
  } finally {
    setImpactMapWait(null);
  }
});
