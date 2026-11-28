/**
 * THE RISK SCORE — fixed, documented, not calibrated (docs/codeatlas-impact/plan.md D6). Each factor
 * takes the MOST over the changed items; its points grow with its input and stop at its cap:
 *   fanIn        symbols at distance 1                        min(20, 5·n)
 *   blastRadius  affected symbols                             min(20, 2·n)
 *   complexity   the most complex changed symbol (a file: its symbols', else the file's)   min(20, 2·cx)
 *   churn        commits of the changed items' files (bulk commits already left out)       min(15, 3·c)
 *   authors      authors of the changed items' files          min(10, 5·(a − 1))
 *   coverage     share u of the changed lines that never ran — only when a coverage file was read
 *                                                             round(15·u)
 * The caps add up to 100. score = clamp(round(Σ), 0, 100); Low < 30 ≤ Medium < 60 ≤ High.
 * Without coverage the five base factors are listed (even at 0) and the summary says "coverage
 * unknown"; nothing is rescaled. Details are numbers and ids only, never text from the repo.
 */
import type { ImpactGraph } from './store.ts';
import type { ImpactRisk, RiskBand } from './impact-types.ts';
import type { Traversal } from './impact.ts';
import type { Coverage } from './coverage.ts';

export const FACTOR_CAPS = { fanIn: 20, blastRadius: 20, complexity: 20, churn: 15, authors: 10, coverage: 15 } as const;

export const bandOf = (score: number): RiskBand => (score < 30 ? 'Low' : score < 60 ? 'Medium' : 'High');

const fileOf = (id: string) => { const i = id.indexOf('#'); return i < 0 ? id : id.slice(0, i); };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function riskOf(graph: ImpactGraph, t: Traversal, coverage: Pick<Coverage, 'uncoveredShare'> | null): ImpactRisk {
  const symbols = new Map(graph.symbols.map((s) => [s.id, s]));
  const files = new Map(graph.files.map((f) => [f.path, f]));
  const changedFiles = [...new Set(t.changed.map(fileOf))].filter((f) => files.has(f));

  const direct = t.affected.filter((a) => a.distance === 1).length;
  const affected = t.affected.length;
  let cx = 0;
  for (const id of t.changed) {
    const s = symbols.get(id);
    if (s) { cx = Math.max(cx, s.complexity); continue; }
    const own = graph.symbols.filter((x) => x.file === id);
    cx = Math.max(cx, own.length ? Math.max(...own.map((x) => x.complexity)) : files.get(id)?.complexity ?? 0);
  }
  const commits = Math.max(0, ...changedFiles.map((f) => files.get(f)!.commits));
  const authors = Math.max(0, ...changedFiles.map((f) => files.get(f)!.authors));

  const breakdown: ImpactRisk['breakdown'] = [
    { factor: 'fanIn', points: Math.min(FACTOR_CAPS.fanIn, 5 * direct), detail: `${plural(direct, 'direct dependent')}` },
    { factor: 'blastRadius', points: Math.min(FACTOR_CAPS.blastRadius, 2 * affected), detail: `${plural(affected, 'affected symbol')}` },
    { factor: 'complexity', points: Math.min(FACTOR_CAPS.complexity, 2 * cx), detail: `complexity ${cx}` },
    { factor: 'churn', points: Math.min(FACTOR_CAPS.churn, 3 * commits), detail: `${plural(commits, 'commit')}` },
    { factor: 'authors', points: Math.min(FACTOR_CAPS.authors, 5 * Math.max(0, authors - 1)), detail: `${plural(authors, 'author')}` },
  ];

  // Coverage of the changed lines: a symbol's line range, a whole file for a changed file.
  let known = false;
  if (coverage) {
    let weight = 0, missed = 0;
    for (const id of t.changed) {
      const s = symbols.get(id);
      const share = s ? coverage.uncoveredShare(s.file, [s.line, s.endLine]) : coverage.uncoveredShare(id);
      if (share === null) continue;
      known = true;
      const lines = s ? s.endLine - s.line + 1 : 1;
      weight += lines; missed += share * lines;
    }
    if (known) {
      const u = weight ? missed / weight : 0;
      breakdown.push({ factor: 'coverage', points: Math.round(FACTOR_CAPS.coverage * u), detail: `${Math.round(u * 100)}% of the changed lines never ran` });
    }
  }

  const score = Math.max(0, Math.min(100, Math.round(breakdown.reduce((n, b) => n + b.points, 0))));
  const band = bandOf(score);
  const top = [...breakdown].filter((b) => b.points > 0).sort((a, b) => b.points - a.points).slice(0, 2).map((b) => b.detail);
  const summary = `${band} risk (${score}/100)${top.length ? `: ${top.join(', ')}` : ''}; ${known ? 'coverage read' : 'coverage unknown'}.`;
  return { score, band, coverage: known ? 'known' : 'unknown', summary, breakdown };
}
