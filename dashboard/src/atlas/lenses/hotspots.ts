/** Hotspots: files that are both complex and often changed (commits × complexity) burn red. */
import { orderedLens } from './lens';
import { HEAT } from './palettes';

export const hotspots = orderedLens({
  id: 'hotspots', label: 'Hotspots', explain: 'Complex files that change often burn red (commits × complexity).',
  scale: HEAT,
  value: (f, p) => p.hotspots.find((h) => h.file === f.path)?.score ?? 0,
});
