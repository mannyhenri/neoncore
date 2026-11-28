/**
 * T4 — the risk score and the coverage reader (docs/codeatlas-impact/plan.md D6, D7).
 *   factors   SET-BASED over every factor: its points grow with its input and stop at its cap;
 *             without coverage exactly the five base factors are listed, even at 0 points
 *   bands     Low < 30 ≤ Medium < 60 ≤ High, at the edges
 *   coverage  SET-BASED over every file form the reader takes — lcov with relative paths, lcov with
 *             absolute paths, Istanbul coverage-final.json, Istanbul coverage-summary.json — each
 *             known; a malformed file, a file whose paths match no mapped file, a symlinked coverage
 *             file, and no file at all → unknown. Less covered changed code scores higher.
 *   compute   computeImpact on a real indexed repo returns the whole ImpactCore and never runs or
 *             writes anything in the repo
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { riskOf, bandOf, FACTOR_CAPS } from '../src/impact-risk.ts';
import { readCoverage } from '../src/coverage.ts';
import { computeImpact } from '../src/impact.ts';
import { indexRepo } from '../src/index.ts';
import type { ImpactGraph } from '../src/store.ts';
import type { Traversal } from '../src/impact.ts';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-risk-')));

function graphWith(o: { complexity?: number; commits?: number; authors?: number } = {}): ImpactGraph {
  return {
    builtFrom: 'x', fingerprint: 'fp',
    files: [{ path: 'src/c.ts', complexity: o.complexity ?? 1, commits: o.commits ?? 1, authors: o.authors ?? 1, fanIn: 0 }],
    symbols: [{ id: 'src/c.ts#c', file: 'src/c.ts', name: 'c', kind: 'function', line: 1, endLine: 4, complexity: o.complexity ?? 1, fanIn: 0 }],
    edges: [],
  };
}
function traversal(direct: number, total: number): Traversal {
  const affected = Array.from({ length: total }, (_, i) => ({ id: `src/u${i}.ts#u${i}`, distance: i < direct ? 1 : 2, path: [] }));
  return { changed: ['src/c.ts#c'], affected, alsoCheck: [], retest: [], warnings: [] };
}
const points = (r: ReturnType<typeof riskOf>, f: string) => r.breakdown.find((b) => b.factor === f)!.points;

describe('risk — factors', () => {
  // [factor, input that is 0 / small / past the cap]
  const CASES: [string, (n: number) => ReturnType<typeof riskOf>, number[]][] = [
    ['fanIn', (n) => riskOf(graphWith(), traversal(n, n), null), [0, 1, 100]],
    ['blastRadius', (n) => riskOf(graphWith(), traversal(0, n), null), [0, 1, 100]],
    ['complexity', (n) => riskOf(graphWith({ complexity: n }), traversal(0, 0), null), [0, 1, 100]],
    ['churn', (n) => riskOf(graphWith({ commits: n }), traversal(0, 0), null), [0, 1, 100]],
    ['authors', (n) => riskOf(graphWith({ authors: n }), traversal(0, 0), null), [1, 2, 100]],
  ];
  for (const [factor, run, [zero, small, big]] of CASES) {
    it(`${factor}: grows with its input and stops at its cap (${FACTOR_CAPS[factor as keyof typeof FACTOR_CAPS]})`, () => {
      const a = points(run(zero), factor), b = points(run(small), factor), c = points(run(big), factor);
      expect(a).toBe(0);
      expect(b).toBeGreaterThan(0);
      expect(c).toBe(FACTOR_CAPS[factor as keyof typeof FACTOR_CAPS]);
    });
  }

  it('without coverage: exactly the five base factors, coverage unknown, said in the summary', () => {
    const r = riskOf(graphWith(), traversal(0, 0), null);
    expect(r.breakdown.map((b) => b.factor)).toEqual(['fanIn', 'blastRadius', 'complexity', 'churn', 'authors']);
    expect(r.coverage).toBe('unknown');
    expect(r.summary).toMatch(/coverage unknown/i);
    expect(Number.isInteger(r.score) && r.score >= 0 && r.score <= 100).toBe(true);
  });

  it('the caps add up to 100 and every score is clamped to 0..100', () => {
    expect(Object.values(FACTOR_CAPS).reduce((s, n) => s + n, 0)).toBe(100);
    const max = riskOf(graphWith({ complexity: 99, commits: 99, authors: 99 }), traversal(99, 99), { uncoveredShare: () => 1 });
    expect(max.score).toBe(100);
    expect(max.band).toBe('High');
  });
});

describe('risk — bands', () => {
  it('Low < 30 ≤ Medium < 60 ≤ High', () => {
    expect([0, 29, 30, 59, 60, 100].map(bandOf)).toEqual(['Low', 'Low', 'Medium', 'Medium', 'High', 'High']);
  });
});

describe('coverage reader', () => {
  const mapped = new Set(['src/c.ts']);
  const lcov = (sf: string, hits: number) => ['TN:', `SF:${sf}`, 'FN:1,c', `FNDA:${hits},c`, ...[1, 2, 3, 4].map((l) => `DA:${l},${hits}`), 'LF:4', `LH:${hits ? 4 : 0}`, 'end_of_record', ''].join('\n');
  const istanbulFinal = (abs: string, hits: number) => JSON.stringify({ [abs]: {
    path: abs,
    statementMap: { 0: { start: { line: 2, column: 2 }, end: { line: 2, column: 20 } }, 1: { start: { line: 3, column: 2 }, end: { line: 3, column: 17 } } },
    s: { 0: hits, 1: hits }, fnMap: {}, f: {}, branchMap: {}, b: {},
  } });
  const istanbulSummary = (abs: string, pct: number) => JSON.stringify({ total: { lines: { total: 4, covered: pct / 25, pct } }, [abs]: { lines: { total: 4, covered: pct / 25, pct } } });

  const FORMS: [string, (repo: string, covered: boolean) => void][] = [
    ['lcov, relative paths', (r, c) => { fs.mkdirSync(path.join(r, 'coverage')); fs.writeFileSync(path.join(r, 'coverage/lcov.info'), lcov('src/c.ts', c ? 5 : 0)); }],
    // Absolute, and through a symlinked folder (as /var → /private/var on macOS): it must still match.
    ['lcov, absolute paths', (r, c) => { const link = path.join(tmp(), 'repo-link'); fs.symlinkSync(r, link); fs.writeFileSync(path.join(r, 'lcov.info'), lcov(path.join(link, 'src/c.ts'), c ? 5 : 0)); }],
    ['Istanbul coverage-final.json', (r, c) => { fs.mkdirSync(path.join(r, 'coverage')); fs.writeFileSync(path.join(r, 'coverage/coverage-final.json'), istanbulFinal(path.join(r, 'src/c.ts'), c ? 3 : 0)); }],
    ['Istanbul coverage-summary.json', (r, c) => { fs.mkdirSync(path.join(r, 'coverage')); fs.writeFileSync(path.join(r, 'coverage/coverage-summary.json'), istanbulSummary(path.join(r, 'src/c.ts'), c ? 100 : 0)); }],
  ];
  for (const [name, write] of FORMS) {
    it(`${name}: read, and uncovered code scores higher than covered`, () => {
      const scores: number[] = [];
      for (const covered of [false, true]) {
        const repo = tmp();
        write(repo, covered);
        const cov = readCoverage(repo, mapped);
        expect(cov, `${name} was not read`).not.toBeNull();
        expect(cov!.uncoveredShare('src/c.ts', [1, 4])).toBe(covered ? 0 : 1);
        const r = riskOf(graphWith(), traversal(0, 0), cov);
        expect(r.coverage).toBe('known');
        expect(r.breakdown.map((b) => b.factor)).toContain('coverage');
        scores.push(r.score);
      }
      expect(scores[0]).toBeGreaterThan(scores[1]);
    });
  }

  const UNKNOWN: [string, (repo: string) => void][] = [
    ['no coverage file', () => {}],
    ['a malformed lcov file', (r) => fs.writeFileSync(path.join(r, 'lcov.info'), '\u0000\u0001 not lcov at all')],
    ['a malformed coverage-final.json', (r) => { fs.mkdirSync(path.join(r, 'coverage')); fs.writeFileSync(path.join(r, 'coverage/coverage-final.json'), '{ nope'); }],
    ['paths that match no mapped file', (r) => fs.writeFileSync(path.join(r, 'lcov.info'), lcov('/elsewhere/other.ts', 0))],
    ['a symlinked coverage file', (r) => { const outside = path.join(tmp(), 'lcov.info'); fs.writeFileSync(outside, lcov('src/c.ts', 0)); fs.symlinkSync(outside, path.join(r, 'lcov.info')); }],
  ];
  for (const [name, write] of UNKNOWN) {
    it(`${name} → coverage unknown, never an error`, () => {
      const repo = tmp();
      write(repo);
      const cov = readCoverage(repo, mapped);
      const r = riskOf(graphWith(), traversal(0, 0), cov);
      expect(r.coverage).toBe('unknown');
      expect(r.breakdown.map((b) => b.factor)).not.toContain('coverage');
    });
  }
});

describe('computeImpact', () => {
  it('returns the whole ImpactCore for a real indexed repo, and changes nothing in it', async () => {
    const repo = tmp();
    const files: Record<string, string> = {
      'src/c.ts': 'export function c(x: number): number {\n  return x * 2;\n}\n',
      'src/b.ts': "import { c } from './c';\n\nexport function b(x: number): number {\n  return c(x) + 1;\n}\n",
    };
    for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), t); }
    const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t' };
    for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'init']]) execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: repo, env });
    const atlas = path.join(tmp(), 'a.db');
    await indexRepo(repo, atlas);
    const before = execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }) + fs.readdirSync(repo).join(',');
    const r = await computeImpact(atlas, repo, ['src/c.ts#c']);
    expect(r.changed).toEqual(['src/c.ts#c']);
    expect(r.affected.map((a) => [a.id, a.distance])).toEqual([['src/b.ts#b', 1]]);
    expect(r.risk.breakdown.map((b) => b.factor)).toEqual(['fanIn', 'blastRadius', 'complexity', 'churn', 'authors']);
    expect(['Low', 'Medium', 'High']).toContain(r.risk.band);
    expect(Object.keys(r).sort()).toEqual(['affected', 'alsoCheck', 'changed', 'retest', 'risk', 'warnings']);
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }) + fs.readdirSync(repo).join(',')).toBe(before);
  }, 60_000);
});
