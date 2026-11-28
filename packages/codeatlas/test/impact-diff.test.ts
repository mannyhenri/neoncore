/**
 * T5 — a change, asked as a diff, becomes changed symbols and files (docs/codeatlas-impact/plan.md D3, D4).
 *   parse      unified diffs: modify, several hunks, rename, delete, new file, count-0 hunks, quoted paths
 *   lineHunks  the JS line diff (Myers): applying its hunks to the old text gives the new text — SET-BASED
 *              over insert / delete / replace / at the start / at the end / identical / empty
 *   resolve    SET-BASED over {inside a symbol, outside every symbol, rename, delete, new file, pure
 *              insertion} as a pasted diff (old-side lines), plus the working tree with the map holding
 *              the edit (new-side lines) or not (old-side lines), plus a branch range
 *   refuse     a symbol or file not in the map, and a range that is not a plain rev…rev
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseUnifiedDiff, lineHunks, resolveChange, ImpactInputError } from '../src/impact-diff.ts';
import { indexRepo } from '../src/index.ts';

describe('parseUnifiedDiff', () => {
  it('reads paths and hunks for every kind of file entry', () => {
    const d = [
      'diff --git a/src/m.ts b/src/m.ts', 'index 1..2 100644', '--- a/src/m.ts', '+++ b/src/m.ts', '@@ -3,2 +3,3 @@ x', ' ctx', '-a', '+b', '+c', '@@ -10 +11,0 @@', '-z',
      'diff --git a/src/old.ts b/src/new.ts', 'similarity index 90%', 'rename from src/old.ts', 'rename to src/new.ts', '--- a/src/old.ts', '+++ b/src/new.ts', '@@ -1 +1 @@', '-q', '+r',
      'diff --git a/src/gone.ts b/src/gone.ts', 'deleted file mode 100644', '--- a/src/gone.ts', '+++ /dev/null', '@@ -1,4 +0,0 @@', '-1', '-2', '-3', '-4',
      'diff --git a/src/born.ts b/src/born.ts', 'new file mode 100644', '--- /dev/null', '+++ b/src/born.ts', '@@ -0,0 +1,2 @@', '+1', '+2',
      'diff --git "a/src/sp ace.ts" "b/src/sp ace.ts"', '--- "a/src/sp ace.ts"', '+++ "b/src/sp ace.ts"', '@@ -5,0 +6 @@', '+x', '',
    ].join('\n');
    expect(parseUnifiedDiff(d)).toEqual([
      { oldPath: 'src/m.ts', newPath: 'src/m.ts', hunks: [{ oldStart: 4, oldCount: 1, newStart: 4, newCount: 2 }, { oldStart: 10, oldCount: 1, newStart: 11, newCount: 0 }] }, // context line 3 is not a change
      { oldPath: 'src/old.ts', newPath: 'src/new.ts', hunks: [{ oldStart: 1, oldCount: 1, newStart: 1, newCount: 1 }] },
      { oldPath: 'src/gone.ts', newPath: null, hunks: [{ oldStart: 1, oldCount: 4, newStart: 0, newCount: 0 }] },
      { oldPath: null, newPath: 'src/born.ts', hunks: [{ oldStart: 0, oldCount: 0, newStart: 1, newCount: 2 }] },
      { oldPath: 'src/sp ace.ts', newPath: 'src/sp ace.ts', hunks: [{ oldStart: 5, oldCount: 0, newStart: 6, newCount: 1 }] },
    ]);
  });
});

describe('lineHunks', () => {
  /** Apply hunks (old/new line ranges) to `a`, taking the new lines from `b`. */
  const apply = (a: string[], b: string[], hunks: ReturnType<typeof lineHunks>) => {
    const out: string[] = [];
    let i = 0; // next old line (0-based)
    for (const h of hunks) {
      const oldFrom = h.oldCount ? h.oldStart - 1 : h.oldStart; // count 0: after old line oldStart
      out.push(...a.slice(i, oldFrom));
      out.push(...b.slice(h.newCount ? h.newStart - 1 : h.newStart, (h.newCount ? h.newStart - 1 : h.newStart) + h.newCount));
      i = oldFrom + h.oldCount;
    }
    return [...out, ...a.slice(i)];
  };
  const CASES: [string, string, string][] = [
    ['insert in the middle', 'a b c d', 'a b X c d'],
    ['delete in the middle', 'a b c d', 'a c d'],
    ['replace one line', 'a b c d', 'a B c d'],
    ['at the start', 'a b c', 'X a b c'],
    ['at the end', 'a b c', 'a b c X'],
    ['several places', 'a b c d e f g', 'a X c d Y f g Z'],
    ['identical', 'a b c', 'a b c'],
    ['from empty', '', 'a b'],
    ['to empty', 'a b', ''],
  ];
  for (const [name, x, y] of CASES) {
    it(`${name}: applying the hunks gives the new text`, () => {
      const a = x ? x.split(' ') : [], b = y ? y.split(' ') : [];
      const h = lineHunks(a, b);
      expect(apply(a, b, h)).toEqual(b);
      if (x === y) expect(h).toEqual([]);
    });
  }
  it('a one-line replace is one hunk on that line', () => {
    expect(lineHunks(['a', 'b', 'c'], ['a', 'B', 'c'])).toEqual([{ oldStart: 2, oldCount: 1, newStart: 2, newCount: 1 }]);
  });
});

// ── resolveChange on a real, indexed repo ─────────────────────────────────────────────────────
const ENV = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd: string, args: string[]) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, env: ENV, encoding: 'utf8' });
const FILES: Record<string, string> = {
  // f: lines 3-6, g: lines 8-10; lines 1-2 are a header outside every symbol.
  'src/m.ts': '// header\n// more header\nexport function f(x: number): number {\n  const y = x + 1;\n  return y;\n}\n\nexport function g(): number {\n  return 2;\n}\n',
  'src/old.ts': 'export function moved(): number {\n  return 1;\n}\n',
  'src/gone.ts': 'export function gone(): number {\n  return 1;\n}\n',
};
async function repoAndAtlas() {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-diff-')));
  for (const [f, t] of Object.entries(FILES)) { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), t); }
  git(repo, ['-c', 'init.defaultBranch=main', 'init', '-q']); git(repo, ['add', '-A']); git(repo, ['commit', '-q', '-m', 'init']);
  const atlas = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-diff-atlas-')), 'a.db');
  await indexRepo(repo, atlas);
  return { repo, atlas };
}
/** A pasted diff of an edit, made in a scratch clone. */
function diffOf(repo: string, edit: (dir: string) => void): string {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-diff-copy-'));
  git(copy, ['clone', '-q', repo, '.']);
  edit(copy);
  git(copy, ['add', '-A']);
  return git(copy, ['diff', '--cached', '--no-color', '-M', 'HEAD']);
}
const replaceIn = (dir: string, f: string, a: string, b: string) => { const p = path.join(dir, f); fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(a, b)); };

describe('resolveChange', () => {
  const EDITS: [string, (dir: string) => void, string[]][] = [
    ['inside a symbol', (d) => replaceIn(d, 'src/m.ts', 'x + 1', 'x + 2'), ['src/m.ts#f']],
    ['outside every symbol', (d) => replaceIn(d, 'src/m.ts', '// more header', '// header, more'), ['src/m.ts']],
    ['a pure insertion inside a symbol', (d) => replaceIn(d, 'src/m.ts', '  return y;\n', '  // note\n  return y;\n'), ['src/m.ts#f']],
    ['two symbols', (d) => { replaceIn(d, 'src/m.ts', 'x + 1', 'x + 2'); replaceIn(d, 'src/m.ts', 'return 2;', 'return 3;'); }, ['src/m.ts#f', 'src/m.ts#g']],
    ['a rename with an edit (old path)', (d) => { fs.renameSync(path.join(d, 'src/old.ts'), path.join(d, 'src/new.ts')); replaceIn(d, 'src/new.ts', 'return 1;', 'return 9;'); }, ['src/old.ts#moved']],
    ['a deleted file', (d) => fs.rmSync(path.join(d, 'src/gone.ts')), ['src/gone.ts#gone']],
    ['a new file (not in the map)', (d) => fs.writeFileSync(path.join(d, 'src/born.ts'), 'export const born = 1;\n'), ['src/born.ts']],
  ];
  for (const [name, edit, want] of EDITS) {
    it(`pasted diff, ${name} → ${want.join(', ')}`, async () => {
      const { repo, atlas } = await repoAndAtlas();
      const r = await resolveChange(atlas, repo, { diff: diffOf(repo, edit) });
      expect(r.changed).toEqual(want);
      if (name.startsWith('a new file')) expect(r.warnings.join(' ')).toMatch(/src\/born\.ts.*not in the map/);
    }, 60_000);
  }

  it('working tree: old-side lines while the map is from HEAD, new-side once the map holds the edit', async () => {
    const { repo, atlas } = await repoAndAtlas();
    // Two lines inserted inside f push g down by two; g's return changes too. Old lines: f 3-6, g 8-10
    // (the edit at old line 9). New lines: f 3-8, g 10-12 (the edit at new line 11). Reading a side
    // against the wrong map would put g's edit on a blank line and give the file instead of g.
    replaceIn(repo, 'src/m.ts', '  return y;\n', '  // one\n  // two\n  return y;\n');
    replaceIn(repo, 'src/m.ts', 'return 2;', 'return 3;');
    expect((await resolveChange(atlas, repo, { workingTree: true })).changed).toEqual(['src/m.ts#f', 'src/m.ts#g']);
    await indexRepo(repo, atlas); // the map now holds the working tree: its lines are the new ones
    expect((await resolveChange(atlas, repo, { workingTree: true })).changed).toEqual(['src/m.ts#f', 'src/m.ts#g']);
  }, 60_000);

  it('a branch range, and the symbol / file inputs', async () => {
    const { repo, atlas } = await repoAndAtlas();
    git(repo, ['checkout', '-q', '-b', 'feature']);
    replaceIn(repo, 'src/m.ts', 'return 2;', 'return 3;');
    git(repo, ['commit', '-q', '-am', 'g']);
    git(repo, ['checkout', '-q', 'main']);
    expect((await resolveChange(atlas, repo, { range: 'main...feature' })).changed).toEqual(['src/m.ts#g']);
    expect((await resolveChange(atlas, repo, { range: 'main..feature' })).changed).toEqual(['src/m.ts#g']);
    expect((await resolveChange(atlas, repo, { symbol: 'src/m.ts#f' })).changed).toEqual(['src/m.ts#f']);
    expect((await resolveChange(atlas, repo, { file: 'src/m.ts' })).changed).toEqual(['src/m.ts']);
  }, 60_000);

  it('refuses what is not in the map, and a range that is not a plain rev…rev', async () => {
    const { repo, atlas } = await repoAndAtlas();
    const BAD: unknown[] = [
      { symbol: 'src/m.ts#nope' }, { file: 'src/nope.ts' },
      { range: '--output=/tmp/x...main' }, { range: 'main...--output=x' }, { range: 'main feature' }, { range: 'main' }, { range: 'a;b...c' },
      { diff: '' }, {}, { symbol: 'src/m.ts#f', file: 'src/m.ts' },
    ];
    for (const input of BAD) await expect(resolveChange(atlas, repo, input as never), JSON.stringify(input)).rejects.toBeInstanceOf(ImpactInputError);
  }, 60_000);
});
