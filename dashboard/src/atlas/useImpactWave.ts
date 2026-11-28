/**
 * The impact shockwave (docs/codeatlas-impact/plan.md T11): the affected symbols light outward by
 * distance — ring 1 at once, ring n RING_MS after ring n-1 — so the eye follows the change spreading.
 * A new result starts over; no result lights nothing. At most MAX_LIT stars are lit (the panel still
 * counts them all): a hub's blast radius must not cost the starmap its frame rate.
 */
import { useEffect, useState } from 'react';
import type { AtlasImpact } from '@neoncore/client';

export const RING_MS = 250;
export const MAX_LIT = 500;
export interface Lit { id: string; distance: number }

export function useImpactWave(result: AtlasImpact | null): Lit[] {
  const [lit, setLit] = useState<Lit[]>([]);
  useEffect(() => {
    if (!result) { setLit([]); return; }
    const all = [...result.affected].sort((a, b) => a.distance - b.distance || a.id.localeCompare(b.id)).slice(0, MAX_LIT);
    const rings = [...new Set(all.map((a) => a.distance))];
    const upTo = (d: number) => all.filter((a) => a.distance <= d).map((a) => ({ id: a.id, distance: a.distance }));
    setLit(rings.length ? upTo(rings[0]) : []);
    const timers = rings.slice(1).map((d, i) => setTimeout(() => setLit(upTo(d)), (i + 1) * RING_MS));
    return () => { for (const t of timers) clearTimeout(t); };
  }, [result]);
  return lit;
}
