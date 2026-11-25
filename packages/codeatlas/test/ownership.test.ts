/**
 * CodeAtlas 2, T2 — the main author of each file, read from an atlas (readOwnership). The rules
 * follow history.ts, so the author agrees with the stored main_author_share:
 *   counted      only NON-bulk commits that touched the file, grouped by author email
 *   main author  the most such commits; a tie goes to the lexicographically first email
 *   share        that author's commits ÷ the file's non-bulk commits
 *   absent       a file touched only by bulk commits, or never, has no entry
 *   read-only    reading never changes the atlas (bytes or modification time); a missing atlas throws
 */
import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeRecords, readOwnership, SCHEMA_VERSION, type AtlasRecords } from '../src/store.ts';

const dir = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-owner-')));
const sha = (n: number) => String(n).padStart(40, '0');
const file = (p: string) => ({ path: p, language: 'ts' as const, hash: `h-${p}`, loc: 1, complexity: 1, fanIn: 0, fanOut: 0, externalCalls: 0, commits: 0, authors: 0, mainAuthorShare: 0, firstSeen: null, lastChanged: null });

function records(): AtlasRecords {
  const commits: AtlasRecords['commits'] = [];
  const changes: AtlasRecords['changes'] = [];
  let n = 0;
  const commit = (author: string, bulk: boolean, paths: string[]) => {
    const s = sha(++n);
    commits.push({ sha: s, author, at: 1000 + n, filesChanged: paths.length, bulk });
    for (const p of paths) changes.push({ sha: s, path: p });
  };
  // tie.ts: y@t 2, x@t 2 (tie → x@t); z@t has 3 BULK commits, which must not count.
  commit('y@t', false, ['tie.ts']); commit('x@t', false, ['tie.ts']); commit('y@t', false, ['tie.ts']); commit('x@t', false, ['tie.ts']);
  for (let i = 0; i < 3; i++) commit('z@t', true, ['tie.ts', 'bulk-only.ts']);
  // won.ts: x@t 1, y@t 2 → y@t, share 2/3.
  commit('x@t', false, ['won.ts']); commit('y@t', false, ['won.ts']); commit('y@t', false, ['won.ts']);
  return {
    schemaVersion: SCHEMA_VERSION,
    meta: { source: null, builtFromCommit: sha(n), fingerprint: 'fp', warnings: [], isGit: true, shallow: false },
    files: ['tie.ts', 'won.ts', 'bulk-only.ts', 'untouched.ts'].map(file),
    symbols: [], edges: [], commits, changes, coupling: [],
  };
}

describe('readOwnership', () => {
  it('main author and share per file, from non-bulk commits by email; ties to the first email', () => {
    const p = path.join(dir(), 'atlas.db');
    writeRecords(p, records());
    const own = readOwnership(p);
    expect([...own.keys()].sort()).toEqual(['tie.ts', 'won.ts']);
    expect(own.get('tie.ts')).toEqual({ mainAuthor: 'x@t', share: 0.5 });
    expect(own.get('won.ts')!.mainAuthor).toBe('y@t');
    expect(own.get('won.ts')!.share).toBeCloseTo(2 / 3, 12);
    expect(own.has('bulk-only.ts')).toBe(false);
    expect(own.has('untouched.ts')).toBe(false);
  });

  it('reads only: the atlas bytes and mtime are unchanged; a missing atlas throws', () => {
    const p = path.join(dir(), 'atlas.db');
    writeRecords(p, records());
    const before = { sha: crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'), mtime: fs.statSync(p).mtimeMs };
    readOwnership(p);
    expect({ sha: crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'), mtime: fs.statSync(p).mtimeMs }).toEqual(before);
    expect(fs.readdirSync(path.dirname(p))).toEqual(['atlas.db']);
    expect(() => readOwnership(path.join(dir(), 'nope.db'))).toThrow(/no atlas/);
  });
});
