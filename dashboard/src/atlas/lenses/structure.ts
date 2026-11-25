/** Structure: the map as it is — every star the same colour, nothing ranked. The default lens. */
import type { Lens } from './lens';

export const structure: Lens = {
  id: 'structure',
  label: 'Structure',
  explain: 'Folders are systems, files are stars sized by lines of code.',
  kind: 'none',
  scale: ['#cfe0ff'],
  value: () => null,
  colours: (payload, style) => ({ colours: payload.files.map(() => style.star), brightness: payload.files.map(() => style.starBrightness) }),
  ranked: () => [],
  arcs: () => [],
  format: (v) => String(v),
};
