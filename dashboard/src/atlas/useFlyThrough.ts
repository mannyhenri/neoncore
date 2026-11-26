/**
 * Lit stars and the camera's fly-through (docs/codeatlas-meaning/plan.md T11; review P2: out of
 * AtlasPanel). lightAndFly(ids) lights the stars of those files / symbols and flies the camera to each
 * in turn, in their order (flightPlan), resting DWELL_MS on each. A new fly-through, a new scene or
 * unmounting cancels the one under way.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { AtlasRenderer } from './renderer';
import type { Scene } from './scene';
import { DWELL_MS, FLIGHT_MS, flightPlan, flyThroughIds } from './flight';

export function useFlyThrough(renderer: RefObject<AtlasRenderer | null>, scene: Scene | null) {
  const [lit, setLit] = useState<string[]>([]);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const stop = useCallback(() => { for (const t of timers.current) clearTimeout(t); timers.current = []; }, []);
  useEffect(() => stop, [stop]);
  useEffect(() => { stop(); setLit([]); }, [scene, stop]);

  const clear = useCallback(() => { stop(); setLit([]); }, [stop]);
  const lightAndFly = useCallback((ids: string[]) => {
    stop();
    if (!scene) { setLit([]); return; }
    setLit(flyThroughIds(scene, ids));
    const r = renderer.current;
    if (!r) return;
    flightPlan(scene, r.viewport, r.camera, ids).forEach((s, i) => {
      timers.current.push(setTimeout(() => r.flyTo(s.camera), i * (FLIGHT_MS + DWELL_MS)));
    });
  }, [renderer, scene, stop]);

  return { lit, lightAndFly, clear, stop };
}
