/**
 * Per-symbol content hash (docs/codeatlas-meaning/plan.md D2) — what the meaning layer keys a
 * function's summary on. A symbol's hash is the sha256 of its own source lines line..endLine, so:
 *   every symbol   of both practice repos (TS and Python) carries exactly that hash, read back from
 *                  the atlas and recomputed here from the file text (the oracle)
 *   lines shift    blank lines added above every symbol change no symbol's hash
 *   one edit       a line added inside a function changes the hash of exactly the symbols whose span
 *                  holds it (the function and any class around it) — for EVERY multi-line function
 *                  and method of the TS practice repo — and no other
 *   incremental    an unchanged file's symbols keep their hash on an incremental map
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { indexRepo, readAtlas } from '../src/index.ts';

const dir = (label: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `ca-symhash-${label}-`)));
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const spanOf = (text: string, line: number, endLine: number) => text.split('\n').slice(line - 1, endLine).join('\n');
type Sym = { id: string; file: string; kind: string; line: number; endLine: number; hash?: string };
const symbols = (atlas: string) => readAtlas(atlas).symbols as unknown as Sym[];
const hashes = (atlas: string) => Object.fromEntries(symbols(atlas).map((s) => [s.id, s.hash]));

let ts = ''; let py = '';
beforeAll(() => {
  const out = dir('fixtures');
  execFileSync(process.execPath, [path.resolve(import.meta.dirname, '..', 'fixtures', 'generate.mjs'), out]);
  ts = path.join(out, 'ts'); py = path.join(out, 'py');
});

describe('per-symbol content hash', () => {
  it('every symbol of both practice repos carries the sha256 of its own lines', async () => {
    for (const repo of [ts, py]) {
      const atlas = path.join(dir('atlas'), 'a.db');
      await indexRepo(repo, atlas);
      const syms = symbols(atlas);
      expect(syms.length).toBeGreaterThan(5);
      for (const s of syms) {
        const text = fs.readFileSync(path.join(repo, s.file), 'utf8');
        expect(s.hash, s.id).toBe(sha(spanOf(text, s.line, s.endLine)));
      }
    }
  });

  it('shifting lines changes no hash; an unchanged file keeps its hashes on an incremental map', async () => {
    for (const repo of [ts, py]) {
      const copy = dir('shift');
      fs.cpSync(repo, copy, { recursive: true });
      const atlas = path.join(dir('atlas'), 'a.db');
      await indexRepo(copy, atlas);
      const before = hashes(atlas);
      const files = [...new Set(symbols(atlas).map((s) => s.file))].sort();
      const [first, ...rest] = files;
      fs.writeFileSync(path.join(copy, first), '\n\n\n' + fs.readFileSync(path.join(copy, first), 'utf8'));
      await indexRepo(copy, atlas);
      expect(hashes(atlas), 'a shifted file changed a hash').toEqual(before);
      const moved = symbols(atlas).filter((s) => s.file === first);
      expect(moved.length).toBeGreaterThan(0);
      expect(rest.length).toBeGreaterThan(0);
    }
  });

  it('a line added inside a function changes exactly the symbols around it — for every multi-line function and method', async () => {
    const copy = dir('edit');
    fs.cpSync(ts, copy, { recursive: true });
    const atlas = path.join(dir('atlas'), 'a.db');
    await indexRepo(copy, atlas);
    const base = symbols(atlas);
    const targets = base.filter((s) => (s.kind === 'function' || s.kind === 'method') && s.endLine > s.line);
    expect(targets.length).toBeGreaterThan(3);
    for (const t of targets) {
      const before = hashes(atlas);
      const file = path.join(copy, t.file);
      const original = fs.readFileSync(file, 'utf8');
      const lines = original.split('\n');
      lines.splice(t.line, 0, '  // edited');
      fs.writeFileSync(file, lines.join('\n'));
      await indexRepo(copy, atlas);
      const after = hashes(atlas);
      const changed = Object.keys(before).filter((id) => after[id] !== before[id]).sort();
      const want = base.filter((s) => s.file === t.file && s.line <= t.line && s.endLine > t.line).map((s) => s.id).sort();
      expect(changed, `editing inside ${t.id}`).toEqual(want);
      expect(want).toContain(t.id);
      fs.writeFileSync(file, original);
      await indexRepo(copy, atlas);
      expect(hashes(atlas), `restoring ${t.file}`).toEqual(before);
    }
  }, 120_000);
});
