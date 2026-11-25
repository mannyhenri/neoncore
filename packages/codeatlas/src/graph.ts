/**
 * GRAPH METRICS — from the resolved edges only (an unresolved edge has no target to count).
 *   files    fan-out / fan-in = distinct OTHER files reached by / reaching this one, any edge kind
 *   symbols  fan-out / fan-in = distinct OTHER symbols, symbol-to-symbol edges only
 *   cycles   strongly connected groups of ≥ 2 files over import edges (Tarjan, iterative so a deep
 *            repo cannot overflow the stack); each group sorted, the list sorted
 */
import type { EdgeRecord } from './plugin.ts';

export interface Fan { fanOut: number; fanIn: number }
export interface GraphMetrics { files: Record<string, Fan>; symbols: Record<string, Fan>; cycles: string[][] }

const fileOf = (id: string) => id.split('#')[0];

export function computeGraph(files: string[], symbols: string[], edges: EdgeRecord[]): GraphMetrics {
  const symbolSet = new Set(symbols);
  const fileOut = new Map<string, Set<string>>(); const fileIn = new Map<string, Set<string>>();
  const symOut = new Map<string, Set<string>>(); const symIn = new Map<string, Set<string>>();
  const imports = new Map<string, Set<string>>();
  const link = (m: Map<string, Set<string>>, k: string, v: string) => { let s = m.get(k); if (!s) m.set(k, (s = new Set())); s.add(v); };

  for (const e of edges) {
    if (e.certainty !== 'resolved' || !e.to) continue;
    const a = fileOf(e.from); const b = fileOf(e.to);
    if (a !== b) { link(fileOut, a, b); link(fileIn, b, a); }
    if (e.kind === 'import') { if (a !== b) link(imports, a, b); continue; }
    if (symbolSet.has(e.from) && symbolSet.has(e.to) && e.from !== e.to) { link(symOut, e.from, e.to); link(symIn, e.to, e.from); }
  }
  const fan = (out: Map<string, Set<string>>, inn: Map<string, Set<string>>, k: string): Fan => ({ fanOut: out.get(k)?.size ?? 0, fanIn: inn.get(k)?.size ?? 0 });
  return {
    files: Object.fromEntries(files.map((f) => [f, fan(fileOut, fileIn, f)])),
    symbols: Object.fromEntries(symbols.map((s) => [s, fan(symOut, symIn, s)])),
    cycles: importCycles(imports),
  };
}

/** Tarjan's strongly connected components, iteratively; groups of ≥ 2. */
function importCycles(adj: Map<string, Set<string>>): string[][] {
  const nodes = [...new Set([...adj.keys(), ...[...adj.values()].flatMap((s) => [...s])])].sort();
  const index = new Map<string, number>(); const low = new Map<string, number>();
  const onStack = new Set<string>(); const stack: string[] = []; const out: string[][] = [];
  let next = 0;
  for (const start of nodes) {
    if (index.has(start)) continue;
    const work: { v: string; it: Iterator<string> }[] = [];
    const enter = (v: string) => { index.set(v, next); low.set(v, next); next++; stack.push(v); onStack.add(v); work.push({ v, it: [...(adj.get(v) ?? [])].sort()[Symbol.iterator]() }); };
    enter(start);
    while (work.length) {
      const top = work[work.length - 1];
      const step = top.it.next();
      if (!step.done) {
        const w = step.value;
        if (!index.has(w)) enter(w);
        else if (onStack.has(w)) low.set(top.v, Math.min(low.get(top.v)!, index.get(w)!));
        continue;
      }
      work.pop();
      if (work.length) { const parent = work[work.length - 1].v; low.set(parent, Math.min(low.get(parent)!, low.get(top.v)!)); }
      if (low.get(top.v) === index.get(top.v)) {
        const group: string[] = [];
        let w: string;
        do { w = stack.pop()!; onStack.delete(w); group.push(w); } while (w !== top.v);
        if (group.length > 1) out.push(group.sort());
      }
    }
  }
  return out.sort((x, y) => x.join('\0').localeCompare(y.join('\0')));
}
