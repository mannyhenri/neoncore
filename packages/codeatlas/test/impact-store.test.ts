/**
 * T2 — what the impact engine reads from an atlas (docs/codeatlas-impact/plan.md D2, D5, D6).
 *   readCoupling     EVERY co-change pair — hidden or not — with together and support (readAtlas
 *                    only exposes the hidden ones, which would miss "also check" files the code links)
 *   readImpactGraph  every symbol with its line range, every edge (resolved and unresolved, in order),
 *                    every file's stats the risk score uses, the commit and fingerprint it was built from
 * SET-BASED: whatever is written comes back, row for row.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeRecords, readCoupling, readImpactGraph, SCHEMA_VERSION, type AtlasRecords } from '../src/store.ts';
import type { ChangeInput, Factor, ImpactCore, ImpactResult } from '../src/impact-types.ts';
import { FACTORS } from '../src/impact-types.ts';

const atlasWith = (r: AtlasRecords) => {
  const p = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-impact-store-'))), 'atlas.db');
  writeRecords(p, r);
  return p;
};

const RECORDS: AtlasRecords = {
  schemaVersion: SCHEMA_VERSION,
  meta: { source: { kind: 'path', path: '/r' }, builtFromCommit: 'c'.repeat(40), fingerprint: 'fp-9', warnings: [], isGit: true, shallow: false },
  files: [
    { path: 'src/c.ts', language: 'ts', hash: 'h1', loc: 5, complexity: 2, fanIn: 1, fanOut: 0, externalCalls: 0, commits: 4, authors: 1, mainAuthorShare: 1, firstSeen: 1, lastChanged: 4 },
    { path: 'src/b.ts', language: 'ts', hash: 'h2', loc: 5, complexity: 1, fanIn: 0, fanOut: 1, externalCalls: 0, commits: 1, authors: 2, mainAuthorShare: 0.5, firstSeen: 1, lastChanged: 1 },
    { path: 'test/x.test.ts', language: 'ts', hash: 'h3', loc: 2, complexity: 1, fanIn: 0, fanOut: 1, externalCalls: 0, commits: 1, authors: 1, mainAuthorShare: 1, firstSeen: 1, lastChanged: 1 },
  ],
  symbols: [
    { id: 'src/c.ts#c', file: 'src/c.ts', name: 'c', kind: 'function', line: 1, endLine: 4, loc: 4, complexity: 2, fanIn: 1, fanOut: 0, hash: 's1' },
    { id: 'src/b.ts#b', file: 'src/b.ts', name: 'b', kind: 'function', line: 3, endLine: 5, loc: 3, complexity: 1, fanIn: 0, fanOut: 1, hash: 's2' },
  ],
  edges: [
    { from: 'src/b.ts', to: 'src/c.ts', kind: 'import', certainty: 'resolved' },
    { from: 'src/b.ts#b', to: 'src/c.ts#c', kind: 'call', certainty: 'resolved' },
    { from: 'src/b.ts#b', to: null, kind: 'call', certainty: 'unresolved' },
    { from: 'test/x.test.ts', to: 'src/b.ts', kind: 'import', certainty: 'resolved' },
  ],
  commits: [], changes: [],
  coupling: [
    { a: 'src/c.ts', b: 'test/x.test.ts', together: 4, support: 1, hidden: true },
    { a: 'src/b.ts', b: 'src/c.ts', together: 3, support: 0.75, hidden: false },
  ],
};

describe('impact store readers', () => {
  it('readCoupling returns every pair, hidden or not', () => {
    const p = atlasWith(RECORDS);
    const got = readCoupling(p).map((c) => `${c.a}|${c.b}|${c.together}|${c.support}|${c.hidden}`).sort();
    expect(got).toEqual(RECORDS.coupling.map((c) => `${c.a}|${c.b}|${c.together}|${c.support}|${c.hidden}`).sort());
  });

  it('readImpactGraph returns every symbol, edge and file the engine needs, and where the map came from', () => {
    const p = atlasWith(RECORDS);
    const g = readImpactGraph(p);
    expect(g.builtFrom).toBe('c'.repeat(40));
    expect(g.fingerprint).toBe('fp-9');
    expect(g.symbols.map((s) => [s.id, s.file, s.name, s.kind, s.line, s.endLine, s.complexity]).sort())
      .toEqual(RECORDS.symbols.map((s) => [s.id, s.file, s.name, s.kind, s.line, s.endLine, s.complexity]).sort());
    expect(g.edges).toEqual(RECORDS.edges);
    expect(g.files.map((f) => [f.path, f.complexity, f.commits, f.authors]).sort())
      .toEqual(RECORDS.files.map((f) => [f.path, f.complexity, f.commits, f.authors]).sort());
  });

  it('the result types: every risk factor is named once, coverage last', () => {
    expect(FACTORS).toEqual(['fanIn', 'blastRadius', 'complexity', 'churn', 'authors', 'coverage'] satisfies Factor[]);
    const input: ChangeInput = { range: 'main...feature' };
    const core: ImpactCore = { changed: [], affected: [], alsoCheck: [], retest: [], warnings: [], risk: { score: 0, band: 'Low', coverage: 'unknown', summary: '', breakdown: [] } };
    const result: ImpactResult = { ...core, map: { id: 'm', madeAt: '2026-11-28T00:00:00.000Z', commit: null } };
    expect(Object.keys(result).sort()).toEqual(['affected', 'alsoCheck', 'changed', 'map', 'retest', 'risk', 'warnings']);
    expect(input).toBeTruthy();
  });
});
