/**
 * A10 — fingerprint + incremental indexRepo. The rules:
 *   cold         a first map parses every source file and is 'ready'
 *   up-to-date   nothing changed (commit and working tree) → 'up-to-date', parsed = [], atlas untouched
 *   one file     an edit re-parses exactly that file — for EVERY source file of both practice repos —
 *                and the incremental atlas equals a cold map of the same tree
 *   dependents   a file whose target changed is re-resolved (no stale edge) without counting as parsed
 *   add/remove   a new file is parsed, a deleted one leaves the map
 *   history      a new commit (no content change) moves builtFrom and the file's commit count
 *   plain folder fingerprinted by content; an edit there is picked up too
 *   read-only    fingerprinting and indexing write nothing in the repo (.git included)
 *   errors       a missing repo is an error; an unreadable atlas is mapped again from scratch
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { indexRepo, readAtlas, fingerprint } from '../src/index.ts';
import { writeRecords, SCHEMA_VERSION, type AtlasRecords } from '../src/store.ts';

const dir = (label: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `ca-inc-${label}-`)));
const ENV = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t', GIT_AUTHOR_DATE: '2030-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2030-01-01T00:00:00Z' };
const git = (cwd: string, args: string[]) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, env: ENV, encoding: 'utf8' }).trim();
const SRC = /\.(ts|tsx|js|jsx|mjs|cjs|py)$/;
const sources = (repo: string) => git(repo, ['ls-files']).split('\n').filter((f) => SRC.test(f)).sort();
const key = (e: { kind: string; from: string; to: string | null }) => `${e.kind} ${e.from} -> ${e.to ?? '?'}`;
const view = (p: string) => {
  const a = readAtlas(p);
  return { summary: a.summary, symbols: a.symbols.map((s) => s.id).sort(), edges: a.edges.map(key).sort(), files: a.files.map((f) => [f.path, f.hash, f.fanIn, f.fanOut, f.externalCalls, f.commits]), cycles: a.cycles, hidden: a.hiddenCoupling };
};
function writeRepo(files: Record<string, string>, initGit = true): string {
  const d = dir('repo');
  for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true }); fs.writeFileSync(path.join(d, rel), text); }
  if (initGit) { git(d, ['-c', 'init.defaultBranch=main', 'init', '-q']); git(d, ['add', '-A']); git(d, ['commit', '-q', '-m', 'init']); }
  return d;
}
/** Every file's bytes and mtime under a folder, .git included. */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile()) out[path.relative(root, p)] = `${fs.statSync(p).mtimeMs}:${fs.readFileSync(p).toString('base64')}`; } };
  walk(root);
  return out;
}

let fixtures: string;
beforeAll(() => {
  fixtures = dir('fixtures');
  execFileSync(process.execPath, [path.resolve(import.meta.dirname, '..', 'fixtures', 'generate.mjs'), fixtures]);
});

describe('indexRepo on the practice repos', () => {
  for (const lang of ['ts', 'py'] as const) {
    it(`${lang}: cold → every file; unchanged → up-to-date; each file edited → exactly it, and incremental == cold`, async () => {
      const repo = path.join(fixtures, lang);
      const atlas = path.join(dir('atlas'), 'a.db');
      const all = sources(repo);
      expect(all.length).toBeGreaterThan(10);

      const cold = await indexRepo(repo, atlas);
      expect(cold.status).toBe('ready');
      expect([...cold.parsed].sort()).toEqual(all);

      const old = new Date('2026-01-01T00:00:00Z');
      fs.utimesSync(atlas, old, old);
      const again = await indexRepo(repo, atlas);
      expect(again).toEqual({ status: 'up-to-date', parsed: [] });
      expect(fs.statSync(atlas).mtimeMs).toBe(old.getTime());

      for (const file of all) {
        fs.appendFileSync(path.join(repo, file), lang === 'ts' ? '\n// touched\n' : '\n# touched\n');
        const r = await indexRepo(repo, atlas);
        expect(r, file).toEqual({ status: 'ready', parsed: [file] });
        expect((await indexRepo(repo, atlas)).status, file).toBe('up-to-date');
      }
      const fresh = path.join(dir('atlas'), 'cold.db');
      await indexRepo(repo, fresh);
      expect(view(atlas)).toEqual(view(fresh));
    }, 180_000);
  }
});

describe('incremental re-resolution', () => {
  const A = `import { helper } from './b';\nexport function main(): number { return helper(); }\n`;
  const B = `export function helper(): number { return 1; }\n`;

  it('a renamed target leaves no stale edge in its callers (re-resolved, not re-parsed)', async () => {
    const repo = writeRepo({ 'a.ts': A, 'b.ts': B });
    const atlas = path.join(dir('atlas'), 'a.db');
    await indexRepo(repo, atlas);
    expect(readAtlas(atlas).edges.map(key)).toContain('call a.ts#main -> b.ts#helper');

    fs.writeFileSync(path.join(repo, 'b.ts'), `export function helper2(): number { return 1; }\n`);
    const r = await indexRepo(repo, atlas);
    expect(r).toEqual({ status: 'ready', parsed: ['b.ts'] });
    const keys = readAtlas(atlas).edges.map(key);
    expect(keys).not.toContain('call a.ts#main -> b.ts#helper');
    const fresh = path.join(dir('atlas'), 'cold.db');
    await indexRepo(repo, fresh);
    expect(view(atlas)).toEqual(view(fresh));
  });

  it('a target that appears later resolves its earlier unresolved callers', async () => {
    const repo = writeRepo({ 'a.py': 'from b import helper\n\ndef main():\n    return helper()\n', 'b.py': 'def other():\n    return 1\n' });
    const atlas = path.join(dir('atlas'), 'a.db');
    await indexRepo(repo, atlas);
    expect(readAtlas(atlas).edges.map(key)).not.toContain('call a.py#main -> b.py#helper');
    fs.appendFileSync(path.join(repo, 'b.py'), '\n\ndef helper():\n    return 2\n');
    expect(await indexRepo(repo, atlas)).toEqual({ status: 'ready', parsed: ['b.py'] });
    expect(readAtlas(atlas).edges.map(key)).toContain('call a.py#main -> b.py#helper');
  });

  it('a name added behind a re-export resolves its caller two imports away', async () => {
    const repo = writeRepo({
      'a.ts': `import { late } from './hub';\nexport function main(): number { return late(); }\n`,
      'hub.ts': `export * from './c';\n`,
      'c.ts': `export function early(): number { return 1; }\n`,
    });
    const atlas = path.join(dir('atlas'), 'a.db');
    await indexRepo(repo, atlas);
    expect(readAtlas(atlas).edges.map(key)).not.toContain('call a.ts#main -> c.ts#late');
    fs.appendFileSync(path.join(repo, 'c.ts'), `export function late(): number { return 2; }\n`);
    expect(await indexRepo(repo, atlas)).toEqual({ status: 'ready', parsed: ['c.ts'] });
    expect(readAtlas(atlas).edges.map(key)).toContain('call a.ts#main -> c.ts#late');
    const fresh = path.join(dir('atlas'), 'cold.db');
    await indexRepo(repo, fresh);
    expect(view(atlas)).toEqual(view(fresh));
  });

  it('an added file is parsed; a deleted one leaves the map with its edges', async () => {
    const repo = writeRepo({ 'a.ts': A, 'b.ts': B });
    const atlas = path.join(dir('atlas'), 'a.db');
    await indexRepo(repo, atlas);
    fs.writeFileSync(path.join(repo, 'c.ts'), `export function third(): number { return 3; }\n`);
    expect(await indexRepo(repo, atlas)).toEqual({ status: 'ready', parsed: ['c.ts'] });
    expect(readAtlas(atlas).symbols.map((s) => s.id)).toContain('c.ts#third');

    fs.rmSync(path.join(repo, 'b.ts'));
    expect(await indexRepo(repo, atlas)).toEqual({ status: 'ready', parsed: [] });
    const a = readAtlas(atlas);
    expect(a.files.map((f) => f.path)).toEqual(['a.ts', 'c.ts']);
    expect(a.edges.filter((e) => e.to?.startsWith('b.ts'))).toEqual([]);
  });

  it('a new commit with no content change moves builtFrom and the history', async () => {
    const repo = writeRepo({ 'a.ts': A, 'b.ts': B });
    const atlas = path.join(dir('atlas'), 'a.db');
    await indexRepo(repo, atlas);
    fs.appendFileSync(path.join(repo, 'b.ts'), '// more\n');
    await indexRepo(repo, atlas);
    git(repo, ['commit', '-qam', 'more']);
    const head = git(repo, ['rev-parse', 'HEAD']);
    expect(await indexRepo(repo, atlas)).toEqual({ status: 'ready', parsed: [] });
    const a = readAtlas(atlas);
    expect(a.builtFrom.commit).toBe(head);
    expect(a.files.find((f) => f.path === 'b.ts')!.commits).toBe(2);
  });

  it('a plain folder (no git) is fingerprinted by content', async () => {
    const repo = writeRepo({ 'a.ts': A, 'b.ts': B }, false);
    const atlas = path.join(dir('atlas'), 'a.db');
    expect((await indexRepo(repo, atlas)).status).toBe('ready');
    expect(readAtlas(atlas).builtFrom.commit).toBeNull();
    expect(await indexRepo(repo, atlas)).toEqual({ status: 'up-to-date', parsed: [] });
    fs.appendFileSync(path.join(repo, 'a.ts'), '// x\n');
    expect(await indexRepo(repo, atlas)).toEqual({ status: 'ready', parsed: ['a.ts'] });
  });
});

describe('fingerprint', () => {
  it('is stable while nothing changes and moves on a commit, an edit, or a new untracked file', async () => {
    const repo = writeRepo({ 'a.ts': 'export const a = 1;\n', 'n/b.ts': 'export const b = 2;\n' });
    const f0 = await fingerprint(repo);
    expect(f0.head).toBe(git(repo, ['rev-parse', 'HEAD']));
    expect(await fingerprint(repo)).toEqual(f0);
    fs.appendFileSync(path.join(repo, 'a.ts'), '//1\n');
    const f1 = await fingerprint(repo);
    expect(f1).not.toEqual(f0);
    expect(Object.keys(f1.dirty)).toEqual(['a.ts']);
    fs.appendFileSync(path.join(repo, 'a.ts'), '//2\n'); // still just " M a.ts": only the hash tells
    const f2 = await fingerprint(repo);
    expect(f2.status).toBe(f1.status);
    expect(f2).not.toEqual(f1);
    fs.mkdirSync(path.join(repo, 'new'));
    fs.writeFileSync(path.join(repo, 'new', 'c.py'), 'x = 1\n');
    expect(Object.keys((await fingerprint(repo)).dirty).sort()).toEqual(['a.ts', 'new/c.py']);
    git(repo, ['add', '-A']); git(repo, ['commit', '-qm', 'two']);
    const f3 = await fingerprint(repo);
    expect(f3.head).toBe(git(repo, ['rev-parse', 'HEAD']));
    expect(f3.dirty).toEqual({});
  });

  it('fingerprinting and indexing write nothing in the repo', async () => {
    const repo = writeRepo({ 'a.ts': 'export const a = 1;\n' });
    fs.appendFileSync(path.join(repo, 'a.ts'), '//dirty\n');
    const before = snapshot(repo);
    await fingerprint(repo);
    await indexRepo(repo, path.join(dir('atlas'), 'a.db'));
    await indexRepo(repo, path.join(dir('atlas'), 'b.db'));
    expect(snapshot(repo)).toEqual(before);
  });
});

describe('errors', () => {
  it('a missing repo is a clear error and writes no atlas', async () => {
    const atlas = path.join(dir('atlas'), 'a.db');
    await expect(indexRepo(path.join(os.tmpdir(), 'ca-no-such-repo-xyz'), atlas)).rejects.toThrow(/does not exist/);
    expect(fs.existsSync(atlas)).toBe(false);
    await expect(fingerprint(path.join(os.tmpdir(), 'ca-no-such-repo-xyz'))).rejects.toThrow(/does not exist/);
  });

  it('an atlas of another schema version is mapped again from scratch', async () => {
    const repo = writeRepo({ 'a.ts': 'export const a = 1;\n' });
    const atlas = path.join(dir('atlas'), 'a.db');
    writeRecords(atlas, { schemaVersion: SCHEMA_VERSION + 1, meta: { builtFromCommit: null, fingerprint: 'x', warnings: [], isGit: true, shallow: false }, files: [], symbols: [], edges: [], commits: [], changes: [], coupling: [] } as AtlasRecords);
    expect(await indexRepo(repo, atlas)).toEqual({ status: 'ready', parsed: ['a.ts'] });
    expect(readAtlas(atlas).symbols.map((s) => s.id)).toEqual(['a.ts#a']);
  });
});
