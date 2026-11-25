/** Age: how long since the file last changed — older is higher. */
import { orderedLens } from './lens';
import { CIVIDIS } from './palettes';

export const age = orderedLens({
  id: 'age', label: 'Age', explain: 'Yellower: untouched for longer. Grey: no history.',
  scale: CIVIDIS,
  value: (f) => (f.lastChanged == null ? null : -f.lastChanged),
  format: (v) => new Date(-v * 1000).toISOString().slice(0, 10),
});
