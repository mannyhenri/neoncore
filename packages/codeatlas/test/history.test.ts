/**
 * A7 — the history miner. Its rules, each checked on a repo built for it:
 *   churn         commits per current file, following renames; merge and bulk commits (> bulkLimit
 *                 files, lock files not counted) are left out
 *   coupling      pairs changed together in ≥ minShared commits and ≥ minCoupling of the busier file's
 *                 commits; hidden when the code does not link the two files
 *   hotspots      commits × complexity, highest first
 *   ownership     authors per file, the main author's share, files with a single author
 *   age           first and last commit time per file
 *   edge cases    a shallow clone warns; a folder that is not a git repo, or a repo with no commits, has
 *                 an empty history (with a warning), never an error
 * and on both practice repos: the planted hotspot, hidden pair and single-author file.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mineHistory } from '../src/history.ts';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-hist-')));
let clock = Date.parse('2026-02-01T00:00:00Z') / 1000;
function git(cwd: string, args: string[], who = 'ann') {
  const t = `${clock++} +0000`;
  return execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: who, GIT_AUTHOR_EMAIL: `${who}@t`, GIT_COMMITTER_NAME: who, GIT_COMMITTER_EMAIL: `${who}@t`, GIT_AUTHOR_DATE: t, GIT_COMMITTER_DATE: t, GIT_CONFIG_GLOBAL: '/dev/null' },
  }).trim();
}
function newRepo(): string { const r = tmp(); git(r, ['-c', 'init.defaultBranch=main', 'init', '-q']); return r; }
function commit(repo: string, files: Record<string, string>, who = 'ann', msg = 'c') {
  for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), t); }
  git(repo, ['add', '-A'], who); git(repo, ['commit', '-q', '-m', msg], who);
}
const noLinks = () => false;

describe('mineHistory', () => {
  it('follows renames: commits before a rename count for the new name', async () => {
    const repo = newRepo();
    for (let i = 0; i < 3; i++) commit(repo, { 'old.ts': `export const v = ${i};\n// padding so the rename is detected\n` });
    git(repo, ['mv', 'old.ts', 'new.ts']); git(repo, ['commit', '-q', '-m', 'rename']);
    commit(repo, { 'new.ts': 'export const v = 9;\n// padding so the rename is detected\n' });
    const h = await mineHistory(repo, { files: ['new.ts'], complexity: { 'new.ts': 1 }, linked: noLinks });
    expect(h.files['new.ts'].commits).toBe(5);
  });

  it('leaves out merge commits and bulk commits; lock files do not make a commit bulk', async () => {
    const repo = newRepo();
    const many = (v: number, n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`f${i}.ts`, `export const x = ${v};\n`]));
    commit(repo, many(1, 31));                                         // bulk: 31 source files
    commit(repo, { ...many(2, 30), 'package-lock.json': '{"v":2}' });  // 30 files + a lock file: not bulk
    git(repo, ['checkout', '-q', '-b', 'side']); commit(repo, { 'f0.ts': 'export const x = 3;\n' });
    git(repo, ['checkout', '-q', 'main']); commit(repo, { 'f1.ts': 'export const x = 4;\n' });
    git(repo, ['merge', '-q', '--no-ff', '-m', 'merge', 'side']);
    const files = Array.from({ length: 31 }, (_, i) => `f${i}.ts`);
    const h = await mineHistory(repo, { files, complexity: {}, linked: noLinks });
    expect(h.files['f0.ts'].commits).toBe(2);   // the 30-file commit + side; not the bulk one, not the merge
    expect(h.files['f30.ts'].commits).toBe(0);  // only ever in the bulk commit
    expect(h.commits.filter((c) => c.bulk).length).toBe(1);
  });

  it('coupling: together ≥ minShared and ≥ minCoupling of the busier file; hidden only when unlinked', async () => {
    const repo = newRepo();
    for (let i = 0; i < 4; i++) commit(repo, { 'a.ts': `${i}`, 'b.ts': `${i}`, 'c.ts': `${i}`, 'd.ts': `${i}` });
    for (let i = 0; i < 6; i++) commit(repo, { 'c.ts': `c${i}` });                 // c: 10 commits, 4 with d → 40 %
    commit(repo, { 'e.ts': '1', 'f.ts': '1' }); commit(repo, { 'e.ts': '2', 'f.ts': '2' }); // only 2 together
    const linked = (x: string, y: string) => [x, y].sort().join(' ') === 'a.ts b.ts';
    const h = await mineHistory(repo, { files: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'], complexity: {}, linked });
    const pairs = Object.fromEntries(h.coupling.map((p) => [`${p.a} ${p.b}`, p]));
    expect(pairs['a.ts b.ts']).toMatchObject({ together: 4, support: 1, hidden: false });
    expect(pairs['a.ts d.ts']).toMatchObject({ together: 4, support: 1, hidden: true });
    expect(pairs['c.ts d.ts']).toBeUndefined();
    expect(pairs['e.ts f.ts']).toBeUndefined();
  });

  it('hotspots: commits × complexity, highest first; ownership, single authors and age', async () => {
    const repo = newRepo();
    commit(repo, { 'x.ts': '1', 'y.ts': '1' }, 'ann');
    commit(repo, { 'x.ts': '2' }, 'bob');
    commit(repo, { 'x.ts': '3' }, 'bob');
    const h = await mineHistory(repo, { files: ['x.ts', 'y.ts'], complexity: { 'x.ts': 2, 'y.ts': 10 }, linked: noLinks });
    expect(h.hotspots).toEqual([{ file: 'y.ts', score: 10 }, { file: 'x.ts', score: 6 }]);
    expect(h.files['x.ts']).toMatchObject({ commits: 3, authors: 2 });
    expect(h.files['x.ts'].mainAuthorShare).toBeCloseTo(2 / 3);
    expect(h.singleAuthor).toEqual(['y.ts']);
    expect(h.files['x.ts'].firstSeen!).toBeLessThan(h.files['x.ts'].lastChanged!);
    expect(h.files['y.ts'].firstSeen).toBe(h.files['y.ts'].lastChanged);
  });

  it('a shallow clone warns that history is incomplete', async () => {
    const src = newRepo();
    for (let i = 0; i < 3; i++) commit(src, { 'a.ts': `${i}` });
    const clone = path.join(tmp(), 'c');
    execFileSync('git', ['clone', '-q', '--depth', '1', `file://${src}`, clone]);
    const h = await mineHistory(clone, { files: ['a.ts'], complexity: {}, linked: noLinks });
    expect(h.shallow).toBe(true);
    expect(h.warnings.join('\n')).toMatch(/shallow/i);
  });

  it('a plain folder and a repo with no commits: empty history with a warning, no error', async () => {
    const plain = tmp(); fs.writeFileSync(path.join(plain, 'a.ts'), '1');
    const p = await mineHistory(plain, { files: ['a.ts'], complexity: {}, linked: noLinks });
    expect(p.isGit).toBe(false); expect(p.commits).toEqual([]); expect(p.files['a.ts'].commits).toBe(0); expect(p.warnings.join()).toMatch(/not a git repo/i);
    const empty = newRepo(); fs.writeFileSync(path.join(empty, 'a.ts'), '1');
    const e = await mineHistory(empty, { files: ['a.ts'], complexity: {}, linked: noLinks });
    expect(e.commits).toEqual([]); expect(e.warnings.join()).toMatch(/no commits/i);
  });
});

describe('on the practice repos', () => {
  const out = tmp();
  execFileSync(process.execPath, [path.resolve(import.meta.dirname, '..', 'fixtures', 'generate.mjs'), out]);
  const planted = {
    ts: { hot: 'src/engine.ts', pair: ['src/invoice-template.ts', 'src/pricing.ts'], lonely: 'src/legacy-export.ts', ext: /\.(ts|js)$/ },
    py: { hot: 'pkg/engine.py', pair: ['pkg/invoice_template.py', 'pkg/pricing.py'], lonely: 'pkg/legacy_export.py', ext: /\.py$/ },
  } as const;
  for (const lang of ['ts', 'py'] as const) {
    it(`${lang}: engine is the top hotspot, the pair is hidden coupling, legacy-export the only single-author file`, async () => {
      const repo = path.join(out, lang);
      const p = planted[lang];
      const files = execFileSync('git', ['ls-files'], { cwd: repo, encoding: 'utf8' }).split('\n').filter((f) => p.ext.test(f));
      const complexity = Object.fromEntries(files.map((f) => [f, f === p.hot ? 12 : 1]));
      const h = await mineHistory(repo, { files, complexity, linked: noLinks });
      expect(h.hotspots[0].file).toBe(p.hot);
      expect(h.files[p.hot].commits).toBe(21);
      expect(h.coupling.filter((c) => c.hidden).map((c) => [c.a, c.b])).toEqual([[...p.pair]]);
      expect(h.coupling[0]).toMatchObject({ together: 7, support: 1 });
      expect(h.singleAuthor).toEqual([p.lonely]);
      expect(h.shallow).toBe(false);
    });
  }
});
