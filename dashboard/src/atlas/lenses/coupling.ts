/** Hidden coupling: files that change together without any link in the code, joined by arcs. */
import { orderedLens } from './lens';
import { CIVIDIS } from './palettes';

const hiddenPairs = (p: { coupling: { a: string; b: string; hidden: boolean }[] }) => p.coupling.filter((c) => c.hidden);

export const coupling = orderedLens({
  id: 'coupling', label: 'Hidden coupling', explain: 'Arcs join files that change together with no link in the code.',
  scale: CIVIDIS,
  value: (f, p) => hiddenPairs(p).filter((c) => c.a === f.path || c.b === f.path).length,
  format: (v) => `${v} pair${v === 1 ? '' : 's'}`,
  arcs: (p) => hiddenPairs(p).map((c) => ({ a: c.a, b: c.b })),
});
