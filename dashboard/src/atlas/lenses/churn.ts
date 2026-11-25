/** Churn: how many commits changed the file. */
import { orderedLens } from './lens';
import { VIRIDIS } from './palettes';

export const churn = orderedLens({
  id: 'churn', label: 'Churn', explain: 'Brighter and yellower: changed in more commits.',
  scale: VIRIDIS, value: (f) => f.commits, format: (v) => `${v} commit${v === 1 ? '' : 's'}`,
});
