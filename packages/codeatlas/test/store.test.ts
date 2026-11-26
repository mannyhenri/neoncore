/**
 * A9 — the atlas store. The rules:
 *   round trip   every record written is read back (files, symbols, edges incl. to = null, history)
 *   derived      summary counts, cycles (from the import edges), hotspots, hidden coupling only,
 *                single-author files — in the shape the locked acceptance helper describes
 *   replace      a second write replaces the whole atlas, nothing left over from the first
 *   atomic       the atlas is written beside itself and renamed into place: no temp file survives,
 *                a reader never sees half an atlas
 *   read-only    reading never changes the atlas file (bytes or modification time)
 *   errors       a missing atlas, or one from another schema version, is a clear error
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeRecords, readAtlas, readStoredFacts, SCHEMA_VERSION, type AtlasRecords } from '../src/store.ts';

const dir = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-store-')));
const sha = (n: number) => String(n).repeat(40).slice(0, 40);

function records(overrides: Partial<AtlasRecords> = {}): AtlasRecords {
  return {
    schemaVersion: SCHEMA_VERSION,
    meta: { source: { kind: 'path', path: '/r' }, builtFromCommit: sha(1), fingerprint: 'fp-1', warnings: ['w1'], isGit: true, shallow: false },
    files: [
      { path: 'a.ts', language: 'ts', hash: 'h-a', loc: 10, complexity: 4, fanIn: 1, fanOut: 1, externalCalls: 2, commits: 5, authors: 2, mainAuthorShare: 0.6, firstSeen: 100, lastChanged: 500 },
      { path: 'b.ts', language: 'ts', hash: 'h-b', loc: 3, complexity: 1, fanIn: 1, fanOut: 1, externalCalls: 0, commits: 2, authors: 1, mainAuthorShare: 1, firstSeen: 100, lastChanged: 200 },
      { path: 'ünï/c.py', language: 'py', hash: 'h-c', loc: 1, complexity: 1, fanIn: 0, fanOut: 0, externalCalls: 0, commits: 1, authors: 1, mainAuthorShare: 1, firstSeen: 300, lastChanged: 300 },
    ],
    symbols: [
      { id: 'a.ts#f', file: 'a.ts', name: 'f', kind: 'function', line: 1, endLine: 5, loc: 5, complexity: 3, fanIn: 0, fanOut: 1, hash: 's-f' },
      { id: 'b.ts#K', file: 'b.ts', name: 'K', kind: 'class', line: 1, endLine: 3, loc: 3, complexity: 1, fanIn: 1, fanOut: 0, hash: 's-K' },
    ],
    edges: [
      { from: 'a.ts', to: 'b.ts', kind: 'import', certainty: 'resolved' },
      { from: 'b.ts', to: 'a.ts', kind: 'import', certainty: 'resolved' },
      { from: 'a.ts#f', to: 'b.ts#K', kind: 'call', certainty: 'resolved' },
      { from: 'a.ts#f', to: null, kind: 'call', certainty: 'unresolved' },
    ],
    commits: [{ sha: sha(1), author: 'x@t', at: 500, filesChanged: 2, bulk: false }, { sha: sha(2), author: 'y@t', at: 100, filesChanged: 40, bulk: true }],
    changes: [{ sha: sha(1), path: 'a.ts' }],
    coupling: [{ a: 'a.ts', b: 'ünï/c.py', together: 3, support: 1, hidden: true }, { a: 'a.ts', b: 'b.ts', together: 4, support: 0.8, hidden: false }],
    ...overrides,
  };
}

describe('atlas store', () => {
  it('reads back everything written, in the locked AtlasData shape', () => {
    const p = path.join(dir(), 'atlas.db');
    writeRecords(p, records());
    const a = readAtlas(p);
    expect(a.summary).toEqual({ files: 3, symbols: 2, connections: 4 });
    expect(a.builtFrom).toEqual({ commit: sha(1) });
    expect(a.files.map((f) => [f.path, f.commits])).toEqual([['a.ts', 5], ['b.ts', 2], ['ünï/c.py', 1]]);
    expect(a.symbols.map((s) => [s.id, s.file, s.name, s.kind, s.hash])).toEqual([['a.ts#f', 'a.ts', 'f', 'function', 's-f'], ['b.ts#K', 'b.ts', 'K', 'class', 's-K']]);
    expect(a.edges).toEqual(records().edges);
    expect(a.cycles).toEqual([['a.ts', 'b.ts']]);
    expect(a.hotspots).toEqual([{ file: 'a.ts', score: 20 }, { file: 'b.ts', score: 2 }, { file: 'ünï/c.py', score: 1 }]);
    expect(a.hiddenCoupling).toEqual([{ a: 'a.ts', b: 'ünï/c.py', support: 1, together: 3 }]);
    expect(a.singleAuthor).toEqual(['b.ts', 'ünï/c.py']);
    expect(a.warnings).toEqual(['w1']);
    expect(a.source).toEqual({ kind: 'path', path: '/r' });
    expect(a.fingerprint).toBe('fp-1');
  });

  it('a second write replaces the whole atlas', () => {
    const p = path.join(dir(), 'atlas.db');
    writeRecords(p, records());
    writeRecords(p, records({ files: [records().files[0]], symbols: [], edges: [], coupling: [], meta: { ...records().meta, builtFromCommit: sha(3) } }));
    const a = readAtlas(p);
    expect(a.summary).toEqual({ files: 1, symbols: 0, connections: 0 });
    expect(a.builtFrom.commit).toBe(sha(3));
    expect(a.cycles).toEqual([]);
    expect(a.hiddenCoupling).toEqual([]);
  });

  it('writes atomically: only the atlas file is left in its folder', () => {
    const d = dir();
    writeRecords(path.join(d, 'atlas.db'), records());
    writeRecords(path.join(d, 'atlas.db'), records());
    expect(fs.readdirSync(d)).toEqual(['atlas.db']);
  });

  it('reading never changes the atlas file', () => {
    const d = dir(); const p = path.join(d, 'atlas.db');
    writeRecords(p, records());
    const old = new Date('2026-01-01T00:00:00Z');
    fs.utimesSync(p, old, old);
    const bytes = fs.readFileSync(p);
    readAtlas(p); readAtlas(p); readStoredFacts(p);
    expect(fs.statSync(p).mtimeMs).toBe(old.getTime());
    expect(fs.readFileSync(p).equals(bytes)).toBe(true);
    expect(fs.readdirSync(d)).toEqual(['atlas.db']);
  });

  it('gives back the stored per-file facts an incremental index reuses', () => {
    const p = path.join(dir(), 'atlas.db');
    writeRecords(p, records());
    const facts = readStoredFacts(p);
    expect(facts.fingerprint).toBe('fp-1');
    expect(facts.files['a.ts']).toMatchObject({ hash: 'h-a', language: 'ts', loc: 10, complexity: 4 });
    expect(facts.files['a.ts'].symbols.map((s) => s.id)).toEqual(['a.ts#f']);
    expect(facts.files['ünï/c.py'].symbols).toEqual([]);
  });

  it('a missing atlas, or one of another schema version, is a clear error', () => {
    const d = dir();
    expect(() => readAtlas(path.join(d, 'none.db'))).toThrow(/no atlas at/);
    const p = path.join(d, 'atlas.db');
    writeRecords(p, records({ schemaVersion: SCHEMA_VERSION + 1 } as Partial<AtlasRecords>));
    expect(() => readAtlas(p)).toThrow(/schema version/);
  });
});

describe('atlas store: leftovers (review P2)', () => {
  it('a temp atlas left by a killed writer is cleared by the next write; nothing else in the folder is touched', () => {
    const d = dir(); const p = path.join(d, 'atlas.db');
    fs.writeFileSync(`${p}.tmp-99999`, 'half-written by a worker that was killed');
    fs.writeFileSync(path.join(d, 'other.db'), 'another map');
    fs.writeFileSync(path.join(d, 'other.db.tmp-1'), 'another map\'s leftover');
    writeRecords(p, records());
    expect(fs.readdirSync(d).sort()).toEqual(['atlas.db', 'other.db', 'other.db.tmp-1']);
    expect(readAtlas(p).summary.files).toBe(3);
  });
});
