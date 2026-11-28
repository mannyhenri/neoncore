/**
 * The open map's change impact in the Atlas (docs/codeatlas-impact/plan.md T10): ask the server what a
 * change would affect, keep the latest answer. A new map clears it. A reply that is not an impact
 * result (an older server, a proxy page) is an error to show — never a crash of the whole Atlas.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AtlasImpact, AtlasImpactChange } from '@neoncore/client';
import { api } from '../lib/api';

/** An impact reply only when it has the shape the Atlas reads. */
export const asImpact = (x: unknown): AtlasImpact | null => {
  const r = x as Partial<AtlasImpact> | null;
  return r && typeof r === 'object' && Array.isArray(r.affected) && Array.isArray(r.retest) && Array.isArray(r.alsoCheck)
    && Array.isArray(r.changed) && !!r.risk && typeof r.risk.score === 'number' && Array.isArray(r.risk.breakdown) ? (r as AtlasImpact) : null;
};

export function useImpact(mapId: string | null) {
  const [result, setResult] = useState<AtlasImpact | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mapRef = useRef(mapId);
  mapRef.current = mapId;

  useEffect(() => { setResult(null); setError(null); setBusy(false); }, [mapId]);

  const ask = useCallback(async (change: AtlasImpactChange): Promise<AtlasImpact | null> => {
    const id = mapRef.current;
    if (!id) return null;
    setBusy(true); setError(null);
    try {
      const reply = asImpact(await api.impactAtlas(id, change));
      if (mapRef.current !== id) return null;          // the person moved to another map meanwhile
      if (!reply) { setResult(null); setError('Could not read the impact the server sent.'); return null; }
      setResult(reply);
      return reply;
    } catch (err) {
      if (mapRef.current === id) { setResult(null); setError(err instanceof Error ? err.message : String(err)); }
      return null;
    } finally {
      if (mapRef.current === id) setBusy(false);
    }
  }, []);
  const clear = useCallback(() => { setResult(null); setError(null); }, []);

  return { result, busy, error, ask, clear };
}
