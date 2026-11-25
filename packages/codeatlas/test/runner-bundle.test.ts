/**
 * B18 — the collector bundle a runner on another machine uses (agent/runner/codeatlas/), built by
 * scripts/build-codeatlas-runner.mjs and committed. The rules:
 *   fresh     its header carries the hash of the engine sources it was built from, and that hash
 *             matches the sources now (a stale bundle fails here: rebuild it)
 *   grammars  every grammar the languages use ships beside it, byte-identical to the pinned
 *             tree-sitter-wasms — SET-BASED over GRAMMARS
 *   imports   it imports only node: builtins and the declared externals (typescript, web-tree-sitter):
 *             no better-sqlite3, nothing native — and the runner's package.json declares those externals
 *   works     loaded on its own, it collects BOTH practice repos to exactly the records the engine
 *             sources produce
 *   hash      the source hash moves when any engine source changes
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { GRAMMARS } from '../src/languages.ts';
import { collect as collectFromSource } from '../src/collect.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const OUT = path.join(ROOT, 'agent', 'runner', 'codeatlas');
const BUNDLE = path.join(OUT, 'collector.mjs');
const SCRIPT = path.join(ROOT, 'scripts', 'build-codeatlas-runner.mjs');
const sha = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

let build: { sourceHash: (srcDir?: string) => string; EXTERNALS: string[]; headerHash: (text: string) => string | null };
let fixtures: string;
beforeAll(async () => {
  build = await import(pathToFileURL(SCRIPT).href);
  fixtures = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-bundle-')));
  execFileSync(process.execPath, [path.join(ROOT, 'packages', 'codeatlas', 'fixtures', 'generate.mjs'), fixtures]);
}, 60_000);

describe('runner collector bundle', () => {
  it('is fresh: its header hash equals the hash of the engine sources now', () => {
    const text = fs.readFileSync(BUNDLE, 'utf8');
    expect(build.headerHash(text)).toBe(build.sourceHash());
  });

  it('ships every grammar, byte-identical to the pinned tree-sitter-wasms', () => {
    const pinned = path.join(ROOT, 'node_modules', 'tree-sitter-wasms', 'out');
    expect(GRAMMARS.length).toBeGreaterThan(0);
    for (const g of GRAMMARS) {
      const f = path.join(OUT, 'grammars', `tree-sitter-${g}.wasm`);
      expect(fs.existsSync(f), g).toBe(true);
      expect(sha(f), g).toBe(sha(path.join(pinned, `tree-sitter-${g}.wasm`)));
    }
  });

  it('imports only node: builtins and the declared externals, which the runner package declares', () => {
    const text = fs.readFileSync(BUNDLE, 'utf8');
    const specs = [...text.matchAll(/(?:^|[\s;])(?:import\s[^'"]*?from\s*|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g)].map((m) => m[1]);
    expect(specs.length).toBeGreaterThan(0);
    for (const s of specs) expect(s.startsWith('node:') || build.EXTERNALS.includes(s), s).toBe(true);
    expect(text).not.toMatch(/better-sqlite3/);
    const runnerPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'agent', 'runner', 'package.json'), 'utf8'));
    for (const ext of build.EXTERNALS) expect(runnerPkg.dependencies?.[ext], ext).toBeTruthy();
    expect(runnerPkg.dependencies.typescript).toBe('5.9.3');
    expect(runnerPkg.dependencies['web-tree-sitter']).toBe('0.25.10');
  });

  for (const lang of ['ts', 'py'] as const) {
    it(`${lang}: loaded on its own, it collects exactly what the engine sources collect`, async () => {
      const mod = await import(pathToFileURL(BUNDLE).href);
      mod.setGrammarDir(path.join(OUT, 'grammars'));
      const repo = path.join(fixtures, lang);
      const viaBundle = await mod.collect(repo);
      const viaSource = await collectFromSource(repo);
      expect(viaBundle.records.schemaVersion).toBe(viaSource.records.schemaVersion);
      for (const k of ['files', 'symbols', 'edges', 'commits', 'changes', 'coupling'] as const) expect(viaBundle.records[k], k).toEqual(viaSource.records[k]);
      expect(viaBundle.records.meta).toEqual(viaSource.records.meta);
      expect(mod.fingerprintKey(await mod.fingerprint(repo))).toBe(viaSource.records.meta.fingerprint);
    }, 120_000);
  }

  it('the source hash moves when any engine source changes', () => {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-src-'));
    fs.cpSync(path.join(ROOT, 'packages', 'codeatlas', 'src'), copy, { recursive: true });
    const before = build.sourceHash(copy);
    expect(before).toBe(build.sourceHash());
    fs.appendFileSync(path.join(copy, 'plugins', 'python.ts'), '\n// changed\n');
    expect(build.sourceHash(copy)).not.toBe(before);
    expect(build.headerHash('no header here')).toBeNull();
  });
});
