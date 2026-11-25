/** Complexity: how many paths through the file's code (cyclomatic complexity). */
import { orderedLens } from './lens';
import { VIRIDIS } from './palettes';

export const complexity = orderedLens({
  id: 'complexity', label: 'Complexity', explain: 'Brighter and yellower: more paths through the code.',
  scale: VIRIDIS, value: (f) => f.complexity,
});
