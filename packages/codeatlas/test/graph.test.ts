/**
 * A6 — graph metrics and cycles.
 *   fan-out / fan-in   distinct OTHER files (or symbols) reached by / reaching through RESOLVED edges;
 *                      unresolved edges and self-edges never count
 *   cycles             strongly connected groups of ≥ 2 files over resolved IMPORT edges only, each
 *                      sorted, the list sorted — the same answer every time
 * and on both practice repos: exactly the planted orders ↔ customers cycle.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { computeGraph } from '../src/graph.ts';
import type { EdgeRecord } from '../src/plugin.ts';
import { loadProject } from '../src/project.ts';
import { PLUGINS } from '../src/plugins/index.ts';

const r = (kind: EdgeRecord['kind'], from: string, to: string): EdgeRecord => ({ kind, from, to, certainty: 'resolved' });
const u = (from: string): EdgeRecord => ({ kind: 'call', from, to: null, certainty: 'unresolved' });

describe('computeGraph', () => {
  const files = ['a.ts', 'b.ts', 'c.ts', 'd.ts'];
  const symbols = ['a.ts#f', 'a.ts#g', 'b.ts#h', 'c.ts#k'];
  const edges = [
    r('import', 'a.ts', 'b.ts'), r('import', 'a.ts', 'c.ts'),
    r('call', 'a.ts#f', 'b.ts#h'), r('call', 'a.ts#f', 'c.ts#k'), r('call', 'a.ts#g', 'b.ts#h'),
    r('reference', 'a.ts#f', 'a.ts#g'), r('call', 'a.ts', 'b.ts#h'), u('a.ts#f'), u('c.ts#k'),
  ];
  const g = computeGraph(files, symbols, edges);

  it('file fan-out and fan-in: distinct other files over resolved edges', () => {
    expect(g.files['a.ts']).toEqual({ fanOut: 2, fanIn: 0 });
    expect(g.files['b.ts']).toEqual({ fanOut: 0, fanIn: 1 });
    expect(g.files['c.ts']).toEqual({ fanOut: 0, fanIn: 1 });
    expect(g.files['d.ts']).toEqual({ fanOut: 0, fanIn: 0 });
  });

  it('symbol fan-out and fan-in: distinct symbols, imports and unresolved edges excluded', () => {
    expect(g.symbols['a.ts#f']).toEqual({ fanOut: 3, fanIn: 0 });
    expect(g.symbols['a.ts#g']).toEqual({ fanOut: 1, fanIn: 1 });
    expect(g.symbols['b.ts#h']).toEqual({ fanOut: 0, fanIn: 2 });
    expect(g.symbols['c.ts#k']).toEqual({ fanOut: 0, fanIn: 1 });
  });

  it('cycles: groups of 2+ files over import edges, sorted; self-imports and call loops are not cycles', () => {
    const c = computeGraph(['a', 'b', 'c', 'd', 'e', 'f', 'g'], [], [
      r('import', 'b', 'a'), r('import', 'a', 'b'),                          // 2-cycle
      r('import', 'e', 'f'), r('import', 'f', 'd'), r('import', 'd', 'e'),  // 3-cycle
      r('import', 'g', 'g'),                                                  // self-import
      r('call', 'c#x', 'a#y'), r('call', 'a#y', 'c#x'),                      // call loop, not an import cycle
      r('import', 'c', 'a'),
    ]);
    expect(c.cycles).toEqual([['a', 'b'], ['d', 'e', 'f']]);
  });

  it('no edges: no cycles, every count zero', () => {
    const c = computeGraph(['x'], ['x#f'], []);
    expect(c.cycles).toEqual([]);
    expect(c.files.x).toEqual({ fanOut: 0, fanIn: 0 });
    expect(c.symbols['x#f']).toEqual({ fanOut: 0, fanIn: 0 });
  });
});

describe('on the practice repos', () => {
  const out = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-graph-')));
  execFileSync(process.execPath, [path.resolve(import.meta.dirname, '..', 'fixtures', 'generate.mjs'), out]);
  for (const [lang, cycle] of [['ts', ['src/customers.ts', 'src/orders.ts']], ['py', ['pkg/customers.py', 'pkg/orders.py']]] as const) {
    it(`${lang}: exactly the planted cycle`, async () => {
      const project = await loadProject(path.join(out, lang));
      const edges = (await PLUGINS[lang]!.resolve(project, new Set(project.files))).edges;
      const symbols = project.files.flatMap((f) => project.facts(f)?.symbols.map((s) => s.id) ?? []);
      expect(computeGraph(project.files, symbols, edges).cycles).toEqual([cycle]);
    });
  }
});
