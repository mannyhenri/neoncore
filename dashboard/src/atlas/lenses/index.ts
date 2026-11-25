/** Every lens, in the order the Lens selector lists them. Add a lens: one file here, one line below. */
import type { Lens } from './lens';
import { structure } from './structure';
import { complexity } from './complexity';
import { churn } from './churn';
import { hotspots } from './hotspots';
import { ownership } from './ownership';
import { age } from './age';
import { coupling } from './coupling';

export type { Lens } from './lens';
export const LENSES: Lens[] = [structure, complexity, churn, hotspots, ownership, age, coupling];

export function lensById(id: string): Lens {
  return LENSES.find((l) => l.id === id) ?? structure;
}
