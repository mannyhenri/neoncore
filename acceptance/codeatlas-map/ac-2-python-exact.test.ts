/**
 * AC-2 — the Python practice repo has exactly the symbols and edges fixtures/README.md lists;
 * imports are resolved statically and a call that cannot be resolved is marked 'unresolved' with no
 * target, never linked to a guess. A small repo written here pins the semantics.
 */
import './setup-env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { engine, exitWhenDone, generateFixtures, git, importGraph, readExpected, resolvedKeys, sorted, tmp, trackedSources, unresolvedKeys, writeRepo } from './helpers.ts';

exitWhenDone();

test('AC-2: the Python practice repo is mapped exactly as fixtures/README.md lists it', async () => {
  const { indexRepo, readAtlas } = await engine();
  const { py } = generateFixtures(tmp('fixtures'));
  const want = readExpected().py;

  const sources = trackedSources(py, 'py');
  assert.ok(sources.length >= 12 && sources.length <= 20, `Python practice repo has ${sources.length} source files (want about 15)`);
  assert.ok(Number(git(py, ['rev-list', '--count', 'HEAD'])) >= 30, 'Python practice repo has fewer than 30 commits');
  assert.equal(want.files, sources.length, 'README files ≠ tracked .py files');
  assert.equal(want.symbols, want.symbolIds.length, 'README symbols ≠ its symbol list');
  assert.equal(want.connections, want.resolvedEdges.length + want.unresolvedEdges.length, 'README connections ≠ its edge lists');
  assert.ok(want.unresolvedEdges.some((k) => k.startsWith('call ')), 'README lists no unresolvable call for the Python repo');

  const atlasPath = path.join(tmp('atlas'), 'py.db');
  assert.equal((await indexRepo(py, atlasPath)).status, 'ready');
  const atlas = await readAtlas(atlasPath);

  assert.deepEqual(sorted(atlas.symbols.map((s) => s.id)), sorted(want.symbolIds), 'symbol set');
  assert.deepEqual(sorted(resolvedKeys(atlas.edges)), sorted(new Set(want.resolvedEdges)), 'resolved edge set');
  assert.deepEqual(unresolvedKeys(atlas.edges), sorted(want.unresolvedEdges), 'unresolved edges');
  for (const e of atlas.edges.filter((x) => x.certainty === 'unresolved')) assert.equal(e.to, null, `unresolved edge from ${e.from} has a target`);
  assert.deepEqual(atlas.summary, { files: want.files, symbols: want.symbols, connections: want.connections }, 'summary counts');

  const imports = [...resolvedKeys(atlas.edges)].filter((k) => k.startsWith('import '));
  assert.deepEqual(sorted(imports), sorted(importGraph(py, 'py')), 'import edges vs the source');
});

test('AC-2: a Python repo with known answers — static imports, exact edges, two calls left unresolved', async () => {
  const { indexRepo, readAtlas } = await engine();
  const repo = writeRepo(tmp('mini-py'), {
    'pkg/__init__.py': '',
    'pkg/util.py': [
      'def helper(x):',
      '    return x + 1',
      '',
      '',
      'class Base:',
      '    def greet(self):',
      '        return "hi"',
      '',
    ].join('\n'),
    'pkg/main.py': [
      'from pkg.util import helper, Base',
      '',
      '',
      'class Child(Base):',
      '    def run(self):',
      '        return helper(2)',
      '',
      '',
      'def start(obj, fn):',
      '    helper(1)',
      '    obj.anything()',
      '    fn()',
      '',
    ].join('\n'),
  });
  const atlasPath = path.join(tmp('atlas'), 'mini-py.db');
  assert.equal((await indexRepo(repo, atlasPath)).status, 'ready');
  const atlas = await readAtlas(atlasPath);

  const kinds = Object.fromEntries(atlas.symbols.map((s) => [s.id, s.kind]));
  assert.deepEqual(kinds, {
    'pkg/util.py#helper': 'function',
    'pkg/util.py#Base': 'class',
    'pkg/util.py#Base.greet': 'method',
    'pkg/main.py#Child': 'class',
    'pkg/main.py#Child.run': 'method',
    'pkg/main.py#start': 'function',
  });

  const structural = [...resolvedKeys(atlas.edges)].filter((k) => /^(import|call|inheritance) /.test(k));
  assert.deepEqual(sorted(structural), sorted([
    'import pkg/main.py -> pkg/util.py',
    'inheritance pkg/main.py#Child -> pkg/util.py#Base',
    'call pkg/main.py#Child.run -> pkg/util.py#helper',
    'call pkg/main.py#start -> pkg/util.py#helper',
  ]));
  const unresolvedCalls = atlas.edges.filter((e) => e.kind === 'call' && e.certainty === 'unresolved');
  assert.deepEqual(unresolvedCalls.map((e) => [e.from, e.to]), [['pkg/main.py#start', null], ['pkg/main.py#start', null]], 'obj.anything() and fn() are unresolved');
  assert.equal(atlas.summary.files, 3);
  assert.equal(atlas.summary.symbols, 6);
});
