/**
 * CHANGE IMPACT — what a change affects, from a map (docs/codeatlas-impact/plan.md D5; the rules are
 * the locked contract in acceptance/codeatlas-impact/helpers.ts).
 *   affected   every SYMBOL that depends on a changed item, at any depth, by following RESOLVED edges
 *              backwards: a symbol is used by the call / inheritance / reference edges that point at it;
 *              a file by the imports of it and by the users of its symbols. A file reached this way
 *              contributes its symbols. Unresolved edges (to = null) are never followed. One BFS with a
 *              visited set: distance = fewest hops, path = one shortest route, cycles terminate.
 *   alsoCheck  files that co-change in history with a changed item's file — listed, never affected
 *   retest     test files: 'graph' when the file or one of its symbols has a resolved edge to a changed
 *              or affected symbol or to a file holding one; 'history' when it co-changes with such a
 *              file; 'both'. The risk score is added by computeImpact (impact-risk.ts).
 */
import { readCoupling, readImpactGraph, type CouplingPair, type ImpactGraph } from './store.ts';
import type { ImpactCore } from './impact-types.ts';
import { riskOf } from './impact-risk.ts';
import { readCoverage } from './coverage.ts';

/** A test file: under a test/ or __tests__/ folder, or named *.test.*, *.spec.*, test_*.py, *_test.*. */
export const TEST_FILE_PATTERNS: RegExp[] = [
  /(^|\/)test\//,
  /(^|\/)__tests__\//,
  /\.test\.[^/]+$/,
  /\.spec\.[^/]+$/,
  /(^|\/)test_[^/]*\.py$/,
  /_test\.[^/]+$/,
];
export const isTestFile = (path: string): boolean => TEST_FILE_PATTERNS.some((re) => re.test(path));

export type Traversal = Omit<ImpactCore, 'risk'>;

const fileOf = (id: string) => { const i = id.indexOf('#'); return i < 0 ? id : id.slice(0, i); };
const byDistanceThenId = (a: { id: string; distance: number }, b: { id: string; distance: number }) => a.distance - b.distance || a.id.localeCompare(b.id);

export function traverse(graph: ImpactGraph, coupling: CouplingPair[], changedIds: string[]): Traversal {
  const files = new Set(graph.files.map((f) => f.path));
  const symbolsOfFile = new Map<string, string[]>();
  for (const s of graph.symbols) {
    const list = symbolsOfFile.get(s.file);
    if (list) list.push(s.id); else symbolsOfFile.set(s.file, [s.id]);
  }
  const isFile = (id: string) => !id.includes('#') && files.has(id);

  // Who depends on each node: resolved edges, reversed.
  const usedBy = new Map<string, string[]>();
  const addUse = (to: string, from: string) => { const l = usedBy.get(to); if (l) { if (!l.includes(from)) l.push(from); } else usedBy.set(to, [from]); };
  for (const e of graph.edges) if (e.certainty === 'resolved' && e.to !== null) addUse(e.to, e.from);

  const changed = [...new Set(changedIds)].sort();
  const changedFiles = new Set(changed.filter(isFile));
  const parent = new Map<string, string | null>();
  const distance = new Map<string, number>();
  const queue: string[] = [];
  for (const id of changed) { parent.set(id, null); distance.set(id, 0); queue.push(id); }

  // The dependents of a node: what uses it; for a file, also what uses any of its symbols.
  const dependents = (id: string): string[] => {
    const out = [...(usedBy.get(id) ?? [])];
    if (isFile(id)) for (const s of symbolsOfFile.get(id) ?? []) out.push(...(usedBy.get(s) ?? []));
    return out;
  };
  const visit = (id: string, from: string, d: number) => {
    if (distance.has(id)) return;
    parent.set(id, from); distance.set(id, d); queue.push(id);
  };
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i];
    const d = distance.get(node)!;
    // A file reached as a dependent contributes its symbols, at the same distance.
    if (d > 0 && isFile(node)) for (const s of symbolsOfFile.get(node) ?? []) visit(s, node, d);
    for (const dep of dependents(node).sort()) visit(dep, node, d + 1);
  }

  const pathTo = (id: string) => { const out: string[] = []; for (let n: string | null = id; n !== null; n = parent.get(n) ?? null) out.unshift(n); return out; };
  const changedSet = new Set(changed);
  const affected = [...distance.entries()]
    .filter(([id, d]) => d > 0 && id.includes('#') && !changedSet.has(id) && !changedFiles.has(fileOf(id)))
    .map(([id, d]) => ({ id, distance: d, path: pathTo(id) }))
    .sort(byDistanceThenId);

  // Also check: co-change partners of the changed items' files.
  const changedItemFiles = new Set(changed.map(fileOf));
  // Co-change partners of a set of files (a partner may itself be in the set).
  const partners = (of: Set<string>) => {
    const out = new Map<string, number>();
    for (const c of coupling) {
      for (const [mine, other] of [[c.a, c.b], [c.b, c.a]]) {
        if (of.has(mine)) out.set(other, Math.max(out.get(other) ?? 0, c.together));
      }
    }
    return out;
  };
  const alsoCheck = [...partners(changedItemFiles).entries()]
    .filter(([file]) => !changedItemFiles.has(file))
    .map(([file, together]) => ({ file, together }))
    .sort((a, b) => b.together - a.together || a.file.localeCompare(b.file));

  // Retest.
  const targetSymbols = new Set([...changed.filter((id) => id.includes('#')), ...affected.map((a) => a.id)]);
  const targetFiles = new Set([...changedFiles, ...[...targetSymbols].map(fileOf)]);
  const graphTests = new Set<string>();
  for (const e of graph.edges) {
    if (e.certainty !== 'resolved' || e.to === null) continue;
    const test = fileOf(e.from);
    if (isTestFile(test) && (targetSymbols.has(e.to) || targetFiles.has(e.to))) graphTests.add(test);
  }
  const historyTests = new Set([...partners(targetFiles).keys()].filter(isTestFile));
  const retest = [...new Set([...graphTests, ...historyTests])].sort()
    .filter((file) => !changedFiles.has(file))
    .map((file) => ({ file, why: graphTests.has(file) && historyTests.has(file) ? 'both' as const : graphTests.has(file) ? 'graph' as const : 'history' as const }));

  return { changed, affected, alsoCheck, retest, warnings: [] };
}

/**
 * The whole result for changed items of a map: the traversal plus the risk score, with the repo's
 * coverage file when it has one. Reads the atlas and (for coverage) the repo; writes and runs nothing.
 */
export async function computeImpact(atlasPath: string, repoPath: string, changed: string[]): Promise<ImpactCore> {
  const graph = readImpactGraph(atlasPath);
  const t = traverse(graph, readCoupling(atlasPath), changed);
  const coverage = readCoverage(repoPath, new Set(graph.files.map((f) => f.path)));
  return { ...t, risk: riskOf(graph, t, coverage) };
}
