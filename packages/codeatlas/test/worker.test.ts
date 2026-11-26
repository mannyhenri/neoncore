/**
 * A11 — the worker, the child process the server spawns (one job per map), and the package build.
 *   input   ONE JSON object on stdin: { repoPath, atlasPath } (map that folder) or { records, atlasPath }
 *           (records a runner collected on another machine: write them, read nothing)
 *   output  ONE JSON line on stdout: { ok: true, status, parsed, summary, builtFrom, fingerprint, cycles,
 *           hotspots (top 20), hiddenCoupling, singleAuthor } — what the server keeps in its row —
 *           or { ok: false, error } with a non-zero exit. Nothing else is printed on stdout.
 *   build   `npm run build` emits dist/worker.js (and the rest), and dist/worker.js works the same as
 *           src/worker.ts under tsx — for EVERY entry: both input kinds and the error path.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readAtlas } from '../src/index.ts';
import { SCHEMA_VERSION, type AtlasRecords } from '../src/store.ts';

const PKG = path.resolve(import.meta.dirname, '..');
const dir = (label: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `ca-worker-${label}-`)));
const ENTRIES = {
  'src (tsx)': [process.execPath, '--import', 'tsx', path.join(PKG, 'src', 'worker.ts')],
  'dist (built)': [process.execPath, path.join(PKG, 'dist', 'worker.js')],
} as const;

function run(entry: readonly string[], input: string) {
  const r = spawnSync(entry[0], entry.slice(1), { input, encoding: 'utf8', cwd: PKG, timeout: 120_000 });
  const lines = r.stdout.split('\n').filter(Boolean);
  return { code: r.status, lines, out: lines.length === 1 ? JSON.parse(lines[0]) : undefined, stderr: r.stderr };
}

let fixtures: string;
beforeAll(() => {
  fixtures = dir('fixtures');
  execFileSync(process.execPath, [path.join(PKG, 'fixtures', 'generate.mjs'), fixtures]);
  fs.rmSync(path.join(PKG, 'dist'), { recursive: true, force: true });
  execFileSync('npm', ['run', 'build'], { cwd: PKG, stdio: 'pipe' });
}, 120_000);

describe('package build', () => {
  it('emits dist/worker.js, dist/index.js and its declarations', () => {
    for (const f of ['worker.js', 'index.js', 'index.d.ts', 'collect.js', 'store.js', 'plugins/typescript.js']) expect(fs.existsSync(path.join(PKG, 'dist', f)), f).toBe(true);
    expect(fs.readFileSync(path.join(PKG, 'dist', 'index.js'), 'utf8')).not.toMatch(/from '\.\/[^']+\.ts'/);
  });
});

for (const [name, entry] of Object.entries(ENTRIES)) {
  describe(`worker — ${name}`, () => {
    it('maps a repo path, then answers up-to-date, with the row summary on one stdout line', () => {
      const atlasPath = path.join(dir('atlas'), 'ts.db');
      const first = run(entry, JSON.stringify({ repoPath: path.join(fixtures, 'ts'), atlasPath }));
      expect(first.code, first.stderr).toBe(0);
      expect(first.lines).toHaveLength(1);
      const o = first.out;
      expect(o.ok).toBe(true);
      expect(o.status).toBe('ready');
      expect(o.parsed.length).toBeGreaterThan(10);
      const atlas = readAtlas(atlasPath);
      expect(o.summary).toEqual(atlas.summary);
      expect(o.builtFrom).toEqual(atlas.builtFrom);
      expect(o.fingerprint).toBe(atlas.fingerprint);
      expect(o.cycles).toEqual(atlas.cycles);
      expect(o.hotspots).toEqual(atlas.hotspots.slice(0, 20));
      expect(o.hiddenCoupling).toEqual(atlas.hiddenCoupling);
      expect(o.singleAuthor).toEqual(atlas.singleAuthor);

      const again = run(entry, JSON.stringify({ repoPath: path.join(fixtures, 'ts'), atlasPath }));
      expect(again.out).toMatchObject({ ok: true, status: 'up-to-date', parsed: [], summary: atlas.summary });
    }, 120_000);

    it('writes records sent by a runner, without reading any repo', () => {
      const atlasPath = path.join(dir('atlas'), 'remote.db');
      const records: AtlasRecords = {
        schemaVersion: SCHEMA_VERSION,
        meta: { source: { kind: 'machine' }, builtFromCommit: 'c'.repeat(40), fingerprint: 'fp-remote', warnings: [], isGit: true, shallow: false },
        files: [{ path: 'a.py', language: 'py', hash: 'h', loc: 2, complexity: 3, fanIn: 0, fanOut: 0, externalCalls: 0, commits: 4, authors: 1, mainAuthorShare: 1, firstSeen: 1, lastChanged: 2 }],
        symbols: [{ id: 'a.py#f', file: 'a.py', name: 'f', kind: 'function', line: 1, endLine: 2, loc: 2, complexity: 3, fanIn: 0, fanOut: 0, hash: 's-f' }],
        edges: [{ from: 'a.py#f', to: null, kind: 'call', certainty: 'unresolved' }],
        commits: [], changes: [], coupling: [],
      };
      const r = run(entry, JSON.stringify({ records, atlasPath }));
      expect(r.code, r.stderr).toBe(0);
      expect(r.out).toMatchObject({ ok: true, status: 'ready', parsed: [], summary: { files: 1, symbols: 1, connections: 1 }, builtFrom: { commit: 'c'.repeat(40) }, fingerprint: 'fp-remote', singleAuthor: ['a.py'] });
      expect(readAtlas(atlasPath).symbols.map((s) => s.id)).toEqual(['a.py#f']);
    }, 60_000);

    it('a fingerprint job answers the current fingerprint key of the repo, maps nothing', () => {
      const repo = path.join(fixtures, 'py');
      const d = dir('fp');
      const r = run(entry, JSON.stringify({ fingerprint: repo }));
      expect(r.code, r.stderr).toBe(0);
      expect(r.lines).toHaveLength(1);
      expect(r.out.ok).toBe(true);
      expect(r.out.fingerprint).toMatch(/^[0-9a-f]{64}$/);
      // the same key the atlas stores after mapping the same, unchanged repo
      const atlasPath = path.join(d, 'py.db');
      expect(run(entry, JSON.stringify({ repoPath: repo, atlasPath })).out.fingerprint).toBe(r.out.fingerprint);
      expect(run(entry, JSON.stringify({ fingerprint: path.join(d, 'nope') })).out).toMatchObject({ ok: false, error: expect.stringMatching(/does not exist/) });
    }, 120_000);

    it('every bad job is { ok: false, error } with a non-zero exit, and writes no atlas', () => {
      const d = dir('atlas');
      const atlasPath = path.join(d, 'bad.db');
      const bad: [string, RegExp][] = [
        ['not json', /JSON/],
        [JSON.stringify({ repoPath: fixtures }), /atlasPath/],
        [JSON.stringify({ atlasPath }), /repoPath or records/],
        [JSON.stringify({ repoPath: path.join(fixtures, 'ts'), records: {}, atlasPath }), /not both/],
        [JSON.stringify({ repoPath: path.join(d, 'nope'), atlasPath }), /does not exist/],
        [JSON.stringify({ records: { schemaVersion: SCHEMA_VERSION + 1 }, atlasPath }), /schema version/],
      ];
      for (const [input, msg] of bad) {
        const r = run(entry, input);
        expect(r.code, input).not.toBe(0);
        expect(r.lines, input).toHaveLength(1);
        expect(r.out.ok, input).toBe(false);
        expect(r.out.error, input).toMatch(msg);
      }
      expect(fs.readdirSync(d)).toEqual([]);
    }, 120_000);
  });
}
