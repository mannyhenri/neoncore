/**
 * T3 — the blast radius, "also check" and what to retest (docs/codeatlas-impact/plan.md D5; the
 * rules are the contract in acceptance/codeatlas-impact/helpers.ts).
 *   edges      SET-BASED over every edge kind × certainty: a dependent is reached iff the edge is
 *              resolved — call / inheritance / reference by symbol, import by file
 *   distance   fewest hops; path = the changed item … the symbol itself (one shortest route)
 *   cycles     a ↔ b terminates, each listed once
 *   files      a changed file reaches its importers and the users of its symbols; a file reached
 *              contributes its symbols; changed items are never affected
 *   alsoCheck  co-change partners of the changed items' files — never affected, never the changed files
 *   retest     SET-BASED over every test-file pattern: 'graph' (an edge to a changed/affected symbol or
 *              a file holding one), 'history' (co-changes with such a file), 'both'; others not listed
 */
import { describe, it, expect } from 'vitest';
import { EDGE_KINDS, type EdgeKind } from '../src/plugin.ts';
import { traverse, isTestFile, TEST_FILE_PATTERNS } from '../src/impact.ts';
import type { ImpactGraph, CouplingPair } from '../src/store.ts';

type Sym = [id: string, line?: number, endLine?: number];
function graph(files: string[], symbols: Sym[], edges: [from: string, to: string | null, kind: EdgeKind][]): ImpactGraph {
  return {
    builtFrom: 'x', fingerprint: 'fp',
    files: files.map((path) => ({ path, complexity: 1, commits: 1, authors: 1, fanIn: 0 })),
    symbols: symbols.map(([id, line = 1, endLine = 3]) => ({ id, file: id.split('#')[0], name: id.split('#')[1], kind: 'function' as const, line, endLine, complexity: 1, fanIn: 0 })),
    edges: edges.map(([from, to, kind]) => ({ from, to, kind, certainty: to === null ? 'unresolved' as const : 'resolved' as const })),
  };
}
const dist = (r: { affected: { id: string; distance: number }[] }) => Object.fromEntries(r.affected.map((a) => [a.id, a.distance]));

describe('traverse — edges', () => {
  for (const kind of EDGE_KINDS) {
    for (const resolved of [true, false]) {
      it(`${kind} edge, ${resolved ? 'resolved → followed' : 'unresolved → never followed'}`, () => {
        // import is file → file; the other kinds are symbol → symbol.
        const changed = kind === 'import' ? 'src/t.ts' : 'src/t.ts#t';
        const from = kind === 'import' ? 'src/u.ts' : 'src/u.ts#u';
        const g = graph(['src/t.ts', 'src/u.ts'], [['src/t.ts#t'], ['src/u.ts#u']], [[from, resolved ? changed : null, kind]]);
        const r = traverse(g, [], [changed]);
        expect(dist(r)).toEqual(resolved ? { 'src/u.ts#u': 1 } : {});
      });
    }
  }
});

describe('traverse — distance, paths, cycles, files', () => {
  const chain = graph(['src/c.ts', 'src/b.ts', 'src/a.ts', 'src/m.ts', 'src/x.ts'],
    [['src/c.ts#c'], ['src/b.ts#b'], ['src/a.ts#a'], ['src/m.ts#m'], ['src/x.ts#x']],
    [['src/b.ts', 'src/c.ts', 'import'], ['src/b.ts#b', 'src/c.ts#c', 'call'], ['src/a.ts#a', 'src/b.ts#b', 'call'],
     ['src/m.ts#m', 'src/a.ts#a', 'call'], ['src/m.ts#m', 'src/b.ts#b', 'reference'], ['src/x.ts#x', null, 'call']]);

  it('fewest hops wins, and the path is one shortest route ending with the symbol', () => {
    const r = traverse(chain, [], ['src/c.ts#c']);
    expect(dist(r)).toEqual({ 'src/b.ts#b': 1, 'src/a.ts#a': 2, 'src/m.ts#m': 2 });
    expect(r.affected.find((a) => a.id === 'src/m.ts#m')!.path).toEqual(['src/c.ts#c', 'src/b.ts#b', 'src/m.ts#m']);
    expect(r.affected.map((a) => a.id)).toEqual(['src/b.ts#b', 'src/a.ts#a', 'src/m.ts#m']); // by distance, then id
    expect(r.changed).toEqual(['src/c.ts#c']);
  });

  it('a cycle terminates and lists each symbol once', () => {
    const g = graph(['src/p.ts', 'src/q.ts'], [['src/p.ts#p'], ['src/q.ts#q']], [['src/p.ts#p', 'src/q.ts#q', 'call'], ['src/q.ts#q', 'src/p.ts#p', 'call']]);
    expect(dist(traverse(g, [], ['src/p.ts#p']))).toEqual({ 'src/q.ts#q': 1 });
  });

  it('a changed file reaches its importers and the users of its symbols; its own symbols are not affected', () => {
    const r = traverse(chain, [], ['src/c.ts']);
    expect(dist(r)).toEqual({ 'src/b.ts#b': 1, 'src/a.ts#a': 2, 'src/m.ts#m': 2 });
    expect(r.affected.some((a) => a.id === 'src/c.ts#c')).toBe(false);
  });

  it('a file reached through a file-level edge contributes its symbols', () => {
    const g = graph(['src/c.ts', 'src/top.ts'], [['src/c.ts#c'], ['src/top.ts#t1'], ['src/top.ts#t2']], [['src/top.ts', 'src/c.ts#c', 'call']]);
    expect(dist(traverse(g, [], ['src/c.ts#c']))).toEqual({ 'src/top.ts#t1': 1, 'src/top.ts#t2': 1 });
  });
});

describe('traverse — also check and retest', () => {
  it('also check: co-change partners of the changed items\' files, never the changed files, never affected', () => {
    const g = graph(['src/c.ts', 'src/b.ts', 'src/n.ts'], [['src/c.ts#c'], ['src/b.ts#b']], [['src/b.ts#b', 'src/c.ts#c', 'call']]);
    const coupling: CouplingPair[] = [
      { a: 'src/c.ts', b: 'src/n.ts', together: 4, support: 1, hidden: true },
      { a: 'src/b.ts', b: 'src/c.ts', together: 3, support: 0.7, hidden: false },
    ];
    const r = traverse(g, coupling, ['src/c.ts#c']);
    expect(r.alsoCheck).toEqual([{ file: 'src/n.ts', together: 4 }, { file: 'src/b.ts', together: 3 }]);
    expect(dist(r)).toEqual({ 'src/b.ts#b': 1 });
  });

  it('every test-file pattern counts, and only those', () => {
    const tests = ['test/a.ts', 'src/__tests__/a.ts', 'src/a.test.ts', 'src/a.spec.tsx', 'pkg/test_a.py', 'pkg/a_test.go'];
    for (const t of tests) expect(isTestFile(t), t).toBe(true);
    for (const t of ['src/a.ts', 'src/testing.ts', 'src/contest.ts', 'src/latest/a.ts', 'pkg/attest_a.py']) expect(isTestFile(t), t).toBe(false);
    expect(TEST_FILE_PATTERNS.length).toBeGreaterThanOrEqual(5);
  });

  it('retest: graph, history, both — each test file once, untouched tests not listed', () => {
    const files = ['src/c.ts', 'src/b.ts', 'src/d.ts', 'test/g.test.ts', 'test/h.test.ts', 'test/both.test.ts', 'test/d.test.ts'];
    const g = graph(files, [['src/c.ts#c'], ['src/b.ts#b'], ['src/d.ts#d'], ['test/both.test.ts#check']], [
      ['src/b.ts#b', 'src/c.ts#c', 'call'],
      ['test/g.test.ts', 'src/b.ts', 'import'],          // reaches the file holding affected b
      ['test/both.test.ts#check', 'src/c.ts#c', 'call'], // reaches changed c from a symbol…
      ['test/d.test.ts', 'src/d.ts', 'import'],          // d is untouched
    ]);
    const coupling: CouplingPair[] = [
      { a: 'src/c.ts', b: 'test/h.test.ts', together: 3, support: 1, hidden: true },
      { a: 'src/c.ts', b: 'test/both.test.ts', together: 3, support: 1, hidden: true }, // …and co-changes
      { a: 'src/d.ts', b: 'test/d.test.ts', together: 3, support: 1, hidden: true },
    ];
    const r = traverse(g, coupling, ['src/c.ts#c']);
    expect(r.retest.map((x) => `${x.file}:${x.why}`).sort()).toEqual(['test/both.test.ts:both', 'test/g.test.ts:graph', 'test/h.test.ts:history']);
    expect(r.affected.some((a) => a.id.startsWith('test/'))).toBe(true); // test symbols are traversed like any other
  });
});
