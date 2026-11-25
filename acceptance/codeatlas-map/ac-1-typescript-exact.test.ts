/**
 * AC-1 — the TypeScript practice repo, mapped from a local path, has exactly the symbols and edges
 * fixtures/README.md lists: none missing, none invented, and what cannot be resolved is marked
 * 'unresolved'. The README's list is checked against what the code and git say on their own, and a
 * small repo written here pins the semantics with answers known in advance.
 */
import './setup-env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { engine, exitWhenDone, generateFixtures, git, importGraph, readExpected, resolvedKeys, sorted, tmp, trackedSources, unresolvedKeys, writeRepo } from './helpers.ts';

exitWhenDone();

test('AC-1: the TypeScript practice repo is mapped exactly as fixtures/README.md lists it', async () => {
  const { indexRepo, readAtlas } = await engine();
  const { ts } = generateFixtures(tmp('fixtures'));
  const want = readExpected().ts;

  // The practice repo is what the plan promised: about 15 source files, at least 30 commits.
  const sources = trackedSources(ts, 'ts');
  assert.ok(sources.length >= 12 && sources.length <= 20, `TS practice repo has ${sources.length} source files (want about 15)`);
  assert.ok(Number(git(ts, ['rev-list', '--count', 'HEAD'])) >= 30, 'TS practice repo has fewer than 30 commits');
  // The README's numbers agree with its own lists, and it exercises 'unresolved'.
  assert.equal(want.files, sources.length, 'README files ≠ tracked source files');
  assert.equal(want.symbols, want.symbolIds.length, 'README symbols ≠ its symbol list');
  assert.equal(want.connections, want.resolvedEdges.length + want.unresolvedEdges.length, 'README connections ≠ its edge lists');
  assert.ok(want.unresolvedEdges.length >= 1, 'README lists no unresolved edge for the TS repo');

  const atlasPath = path.join(tmp('atlas'), 'ts.db');
  const report = await indexRepo(ts, atlasPath);
  assert.equal(report.status, 'ready');
  const atlas = await readAtlas(atlasPath);

  assert.deepEqual(sorted(atlas.symbols.map((s) => s.id)), sorted(want.symbolIds), 'symbol set');
  assert.deepEqual(sorted(resolvedKeys(atlas.edges)), sorted(new Set(want.resolvedEdges)), 'resolved edge set');
  assert.deepEqual(unresolvedKeys(atlas.edges), sorted(want.unresolvedEdges), 'unresolved edges');
  for (const e of atlas.edges.filter((x) => x.certainty === 'unresolved')) assert.equal(e.to, null, `unresolved edge from ${e.from} has a target`);
  assert.deepEqual(atlas.summary, { files: want.files, symbols: want.symbols, connections: want.connections }, 'summary counts');

  // Imports, read from the source by plain text rules, are exactly the atlas's import edges.
  const imports = [...resolvedKeys(atlas.edges)].filter((k) => k.startsWith('import '));
  assert.deepEqual(sorted(imports), sorted(importGraph(ts, 'ts')), 'import edges vs the source');
});

test('AC-1: a TS/JS repo with known answers — exact symbols, exact edges, the dynamic call left unresolved', async () => {
  const { indexRepo, readAtlas } = await engine();
  const repo = writeRepo(tmp('mini-ts'), {
    'tsconfig.json': JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', allowJs: true, strict: true } }),
    'src/util.ts': [
      'export const LIMIT = 3;',
      'export function helper(x: number): number { return x + LIMIT; }',
      'export class Base {',
      "  greet(): string { return 'hi'; }",
      '}',
      '',
    ].join('\n'),
    'src/legacy.js': 'export function old() { return 1; }\n',
    'src/main.ts': [
      "import { helper, Base } from './util';",
      "import { old } from './legacy.js';",
      'export class Child extends Base {',
      '  run(): number { this.greet(); return helper(2); }',
      '}',
      'export function start(name: string): void {',
      '  helper(1);',
      '  old();',
      '  const table: Record<string, () => void> = {};',
      '  table[name]();',
      '}',
      '',
    ].join('\n'),
  });
  const atlasPath = path.join(tmp('atlas'), 'mini-ts.db');
  assert.equal((await indexRepo(repo, atlasPath)).status, 'ready');
  const atlas = await readAtlas(atlasPath);

  const kinds = Object.fromEntries(atlas.symbols.map((s) => [s.id, s.kind]));
  assert.deepEqual(kinds, {
    'src/util.ts#LIMIT': 'variable',
    'src/util.ts#helper': 'function',
    'src/util.ts#Base': 'class',
    'src/util.ts#Base.greet': 'method',
    'src/legacy.js#old': 'function',
    'src/main.ts#Child': 'class',
    'src/main.ts#Child.run': 'method',
    'src/main.ts#start': 'function',
  });

  const structural = [...resolvedKeys(atlas.edges)].filter((k) => /^(import|call|inheritance) /.test(k));
  assert.deepEqual(sorted(structural), sorted([
    'import src/main.ts -> src/util.ts',
    'import src/main.ts -> src/legacy.js',
    'inheritance src/main.ts#Child -> src/util.ts#Base',
    'call src/main.ts#Child.run -> src/util.ts#Base.greet',
    'call src/main.ts#Child.run -> src/util.ts#helper',
    'call src/main.ts#start -> src/util.ts#helper',
    'call src/main.ts#start -> src/legacy.js#old',
  ]));
  const unresolvedCalls = atlas.edges.filter((e) => e.kind === 'call' && e.certainty === 'unresolved');
  assert.deepEqual(unresolvedCalls.map((e) => [e.from, e.to]), [['src/main.ts#start', null]], 'only table[name]() is unresolved');
  assert.equal(atlas.summary.files, 3);
  assert.equal(atlas.summary.symbols, 8);
  assert.equal(atlas.summary.connections, atlas.edges.length);
});
