/**
 * A2 — the practice repos (fixtures/generate.mjs). They are the known answers every later check is
 * measured against, so what they promise is checked here from git and the source text alone:
 *   · identical on every run (same commit shas);
 *   · 12–20 source files, at least 30 commits, two authors, no merges;
 *   · exactly one import cycle; one file that is the most complex AND in strictly the most commits;
 *   · two files with no import between them that change together in ≥ 5 commits and ≥ 80 % of each
 *     one's commits; one file only the second author ever touched;
 *   · an unresolvable call and an external call, so 'unresolved' and 'external' are both exercised.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const GENERATE = path.resolve(import.meta.dirname, '..', 'fixtures', 'generate.mjs');
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const lines = (s: string) => s.split('\n').filter(Boolean);
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-fixtures-')));
const generate = (out: string) => execFileSync(process.execPath, [GENERATE, out], { stdio: 'pipe' });

const PLANTED = {
  ts: { cycle: ['src/customers.ts', 'src/orders.ts'], hotspot: 'src/engine.ts', pair: ['src/invoice-template.ts', 'src/pricing.ts'], lonely: 'src/legacy-export.ts', ext: /\.(ts|tsx|js|mjs)$/ },
  py: { cycle: ['pkg/customers.py', 'pkg/orders.py'], hotspot: 'pkg/engine.py', pair: ['pkg/invoice_template.py', 'pkg/pricing.py'], lonely: 'pkg/legacy_export.py', ext: /\.py$/ },
} as const;

/** Relative import targets read from the text (the same plain rules the acceptance helpers use). */
function imports(repo: string, lang: 'ts' | 'py', files: string[]): Set<string> {
  const have = new Set(files);
  const out = new Set<string>();
  for (const f of files) {
    const text = fs.readFileSync(path.join(repo, f), 'utf8');
    if (lang === 'ts') {
      for (const m of text.matchAll(/from\s+'(\.{1,2}\/[^']+)'/g)) {
        const base = path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1]));
        const hit = [base, `${base}.ts`, base.replace(/\.js$/, '.ts')].find((c) => have.has(c));
        if (hit) out.add(`${f} -> ${hit}`);
      }
    } else {
      for (const m of text.matchAll(/^from\s+([\w.]+)\s+import\s+(\w+)/gm)) {
        const sub = `${m[1].replace(/\./g, '/')}/${m[2]}.py`;
        const mod = `${m[1].replace(/\./g, '/')}.py`;
        const hit = have.has(sub) ? sub : have.has(mod) ? mod : null;
        if (hit) out.add(`${f} -> ${hit}`);
      }
    }
  }
  return out;
}

/** Strongly connected components of size ≥ 2 (Tarjan). */
function cycles(edges: Set<string>): string[][] {
  const adj = new Map<string, string[]>();
  for (const e of edges) { const [a, b] = e.split(' -> '); adj.set(a, [...(adj.get(a) ?? []), b]); if (!adj.has(b)) adj.set(b, []); }
  let i = 0; const idx = new Map<string, number>(); const low = new Map<string, number>(); const stack: string[] = []; const on = new Set<string>(); const out: string[][] = [];
  const visit = (v: string) => {
    idx.set(v, i); low.set(v, i); i++; stack.push(v); on.add(v);
    for (const w of adj.get(v)!) {
      if (!idx.has(w)) { visit(w); low.set(v, Math.min(low.get(v)!, low.get(w)!)); } else if (on.has(w)) low.set(v, Math.min(low.get(v)!, idx.get(w)!));
    }
    if (low.get(v) === idx.get(v)) { const c: string[] = []; let w: string; do { w = stack.pop()!; on.delete(w); c.push(w); } while (w !== v); if (c.length > 1) out.push(c.sort()); }
  };
  for (const v of adj.keys()) if (!idx.has(v)) visit(v);
  return out;
}

let first: string;
let second: string;
beforeAll(() => { first = tmp(); second = tmp(); generate(first); generate(second); });

describe('fixtures/generate.mjs', () => {
  it('creates two git repos, ts and py, identical on every run', () => {
    for (const lang of ['ts', 'py']) {
      expect(fs.existsSync(path.join(first, lang, '.git')), lang).toBe(true);
      expect(git(path.join(first, lang), 'rev-parse', 'HEAD')).toBe(git(path.join(second, lang), 'rev-parse', 'HEAD'));
      expect(git(path.join(first, lang), 'status', '--porcelain'), `${lang} left uncommitted files`).toBe('');
    }
  });

  it('refuses to overwrite an existing practice repo', () => {
    expect(() => generate(first)).toThrow();
  });

  it('refuses to run without an output folder', () => {
    expect(() => execFileSync(process.execPath, [GENERATE], { stdio: 'pipe' })).toThrow();
  });

  for (const lang of ['ts', 'py'] as const) {
    describe(lang, () => {
      const p = PLANTED[lang];
      const repo = () => path.join(first, lang);
      const sources = () => lines(git(repo(), 'ls-files')).filter((f) => p.ext.test(f));
      const commitsOf = (f: string) => lines(git(repo(), 'log', '--format=%H', '--', f));

      it('has 12–20 source files, 30+ commits, two authors and no merges', () => {
        expect(sources().length).toBeGreaterThanOrEqual(12);
        expect(sources().length).toBeLessThanOrEqual(20);
        expect(Number(git(repo(), 'rev-list', '--count', 'HEAD'))).toBeGreaterThanOrEqual(30);
        expect(new Set(lines(git(repo(), 'log', '--format=%ae'))).size).toBe(2);
        expect(git(repo(), 'rev-list', '--merges', '--count', 'HEAD')).toBe('0');
      });

      it('has exactly one import cycle: the planted one', () => {
        expect(cycles(imports(repo(), lang, sources()))).toEqual([[...p.cycle]]);
      });

      it('has a hotspot in strictly the most commits, and it is the most branchy file', () => {
        const churn = Object.fromEntries(sources().map((f) => [f, commitsOf(f).length]));
        for (const f of sources()) if (f !== p.hotspot) expect(churn[p.hotspot], f).toBeGreaterThan(churn[f]);
        const branches = (f: string) => (fs.readFileSync(path.join(repo(), f), 'utf8').match(/\b(if|elif|else if|for|while|case|&&|\|\||and|or)\b/g) ?? []).length;
        for (const f of sources()) if (f !== p.hotspot) expect(branches(p.hotspot), f).toBeGreaterThan(branches(f));
      });

      it('has a pair that changes together without importing each other', () => {
        const [a, b] = p.pair;
        const ca = commitsOf(a); const cb = commitsOf(b);
        const together = ca.filter((c) => cb.includes(c)).length;
        expect(together).toBeGreaterThanOrEqual(5);
        expect(together).toBeGreaterThanOrEqual(0.8 * Math.max(ca.length, cb.length));
        const edges = imports(repo(), lang, sources());
        expect(edges.has(`${a} -> ${b}`) || edges.has(`${b} -> ${a}`)).toBe(false);
      });

      it('has exactly one single-author file: the planted one, by the second author', () => {
        const single = sources().filter((f) => new Set(lines(git(repo(), 'log', '--format=%ae', '--', f))).size === 1);
        expect(single).toEqual([p.lonely]);
        expect(lines(git(repo(), 'log', '--format=%ae', '--', p.lonely))).not.toContain(lines(git(repo(), 'log', '--reverse', '--format=%ae'))[0]);
      });

      it('has an unresolvable call and an external call', () => {
        const all = sources().map((f) => fs.readFileSync(path.join(repo(), f), 'utf8')).join('\n');
        expect(all).toMatch(/table\[name\]\(\)/);
        expect(all).toMatch(lang === 'ts' ? /console\.log\(/ : /\bprint\(/);
      });
    });
  }
});
