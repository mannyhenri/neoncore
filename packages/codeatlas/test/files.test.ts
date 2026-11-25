/**
 * A3 — which files a map reads, their content hashes, and the parser bootstrap.
 * The set of rules, each checked:
 *   · a git repo: tracked + untracked-not-ignored source files, never ignored ones, never other
 *     extensions; sorted repo-relative '/' paths;
 *   · a plain folder: the same rules from its .gitignore files, and nothing is written into it;
 *   · files over the size cap and symlinks are skipped, each with a warning;
 *   · listing a git repo writes nothing to it, not even .git/index;
 *   · a missing folder is an error;
 *   · every extension maps to its language and grammar, and parsing never throws on bad code.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listSourceFiles, hashText, MAX_FILE_BYTES } from '../src/files.ts';
import { languageFor, LANGUAGES } from '../src/languages.ts';
import { parse } from '../src/parser.ts';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-files-')));
const write = (root: string, files: Record<string, string>) => {
  for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); }
};
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });
/** Every file under a folder (including .git) → sha256: proof that nothing was written. */
const fingerprintDir = (root: string): Record<string, string> => {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r); else if (!e.isSymbolicLink()) out[r] = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, r))).digest('hex');
    }
  };
  walk('');
  return out;
};

const TREE = {
  '.gitignore': 'dist/\n*.gen.ts\n',
  'src/a.ts': 'export const a = 1;\n',
  'src/b.tsx': 'export const B = () => null;\n',
  'src/c.js': 'export function c() {}\n',
  'src/d.mjs': 'export const d = 1;\n',
  'src/skip.gen.ts': 'export const x = 1;\n',
  'dist/out.js': 'console.log(1);\n',
  'tools/run.py': 'def run():\n    pass\n',
  'README.md': '# hi\n',
  'data.json': '{}\n',
};
const EXPECTED = ['src/a.ts', 'src/b.tsx', 'src/c.js', 'src/d.mjs', 'tools/run.py'];

describe('listSourceFiles', () => {
  it('a git repo: tracked and untracked source files, never ignored ones, sorted', async () => {
    const repo = tmp();
    write(repo, TREE);
    git(repo, 'init', '-q');
    git(repo, 'add', '.gitignore', 'src/a.ts', 'src/b.tsx', 'tools/run.py');
    git(repo, 'commit', '-q', '-m', 'x');
    const r = await listSourceFiles(repo);
    expect(r.isGit).toBe(true);
    expect(r.files).toEqual(EXPECTED);
  });

  it('listing a git repo writes nothing into it, not even .git/index', async () => {
    const repo = tmp();
    write(repo, TREE);
    git(repo, 'init', '-q');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'x');
    fs.utimesSync(path.join(repo, 'src/a.ts'), new Date(), new Date(Date.now() + 5000)); // a stale stat would make git refresh the index
    const before = fingerprintDir(repo);
    await listSourceFiles(repo);
    expect(fingerprintDir(repo)).toEqual(before);
  });

  it('a plain folder: the same rules from its .gitignore, and nothing is created in it', async () => {
    const dir = tmp();
    write(dir, TREE);
    const before = fingerprintDir(dir);
    const r = await listSourceFiles(dir);
    expect(r.isGit).toBe(false);
    expect(r.files).toEqual(EXPECTED);
    expect(fingerprintDir(dir)).toEqual(before);
  });

  it('skips a file over the size cap and a symlink, each with a warning', async () => {
    const dir = tmp();
    write(dir, { 'src/ok.ts': 'export const ok = 1;\n', 'src/huge.js': 'x'.repeat(MAX_FILE_BYTES + 1) });
    fs.symlinkSync('/etc/hosts', path.join(dir, 'src/link.ts'));
    const r = await listSourceFiles(dir);
    expect(r.files).toEqual(['src/ok.ts']);
    expect(r.warnings.join('\n')).toMatch(/src\/huge\.js.*too large/);
    expect(r.warnings.join('\n')).toMatch(/src\/link\.ts.*symlink/);
  });

  it('a folder that does not exist is an error', async () => {
    await expect(listSourceFiles(path.join(tmp(), 'nope'))).rejects.toThrow(/not a folder|does not exist/i);
  });
});

describe('hashText', () => {
  it('same text, same hash; one byte changed, a different hash', () => {
    expect(hashText('abc')).toBe(hashText('abc'));
    expect(hashText('abc')).not.toBe(hashText('abd'));
    expect(hashText('abc')).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('languages and parsing', () => {
  const cases: [string, 'ts' | 'py' | null, string | null][] = [
    ['a.ts', 'ts', 'typescript'], ['a.tsx', 'ts', 'tsx'], ['a.js', 'ts', 'javascript'], ['a.jsx', 'ts', 'javascript'],
    ['a.mjs', 'ts', 'javascript'], ['a.cjs', 'ts', 'javascript'], ['a.py', 'py', 'python'], ['a.md', null, null], ['Makefile', null, null],
  ];
  it.each(cases)('%s → %s (%s)', (file, lang, grammar) => {
    const l = languageFor(file);
    expect(l?.id ?? null).toBe(lang);
    expect(l ? l.grammarFor(file) : null).toBe(grammar);
  });

  it('every listed extension belongs to exactly one language', () => {
    const seen = LANGUAGES.flatMap((l) => l.extensions);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('parses each grammar, and broken code gives a tree with errors instead of throwing', async () => {
    for (const [file, text] of [['a.ts', 'export function f(): number { return 1; }'], ['a.tsx', 'const x = <div/>;'], ['a.js', 'function f() {}'], ['a.py', 'def f():\n    return 1\n']] as const) {
      const tree = await parse(file, text);
      expect(tree.rootNode.hasError, file).toBe(false);
      tree.delete();
    }
    const broken = await parse('a.ts', 'export function (');
    expect(broken.rootNode.hasError).toBe(true);
    broken.delete();
  });

  it('a file with no language cannot be parsed', async () => {
    await expect(parse('a.md', '# x')).rejects.toThrow(/no language/i);
  });
});
