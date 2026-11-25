/**
 * THE ATLAS — a CodeAtlas map drawn as a starmap (docs/codeatlas-starmap/plan.md). Folders are star
 * systems, files are stars sized by lines, functions and classes are planets once zoomed in, imports
 * and calls are hyperlanes. Positions come from the server and never move here.
 *
 * The map is drawn by atlas/renderer.ts (WebGL2) held in a ref and driven imperatively; React only
 * holds what the panels around it show. Text from the mapped repo is rendered as text.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AtlasMap, StarmapPayload } from '@neoncore/client';
import { api } from '../lib/api';
import { atlasIdFromHash } from '../lib/mapLink';
import { buildScene, type Scene } from '../atlas/scene';
import { AtlasRenderer } from '../atlas/renderer';
import { installProbe } from '../atlas/probe';
import { panBy, zoomAt } from '../atlas/camera';
import { styleForTheme } from '../atlas/style';
import { SectionTitle } from './SectionTitle';
import { ErrorNote } from './qa/ui';

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function AtlasPanel() {
  const [maps, setMaps] = useState<AtlasMap[] | null>(null);
  const [mapId, setMapId] = useState<string | null>(() => (typeof window === 'undefined' ? null : atlasIdFromHash(window.location.hash)));
  const [payload, setPayload] = useState<StarmapPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [noWebGl, setNoWebGl] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<AtlasRenderer | null>(null);

  const ready = useMemo(() => (maps ?? []).filter((m) => m.status === 'ready'), [maps]);

  useEffect(() => {
    let live = true;
    api.listMaps().then((list) => { if (live) setMaps(list); }, (e) => { if (live) { setMaps([]); setError(errorText(e)); } });
    return () => { live = false; };
  }, []);

  // Follow #atlas/<id> while the screen is open.
  useEffect(() => {
    const onHash = () => { const id = atlasIdFromHash(window.location.hash); if (id) setMapId(id); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // No map asked for: open the first ready one.
  useEffect(() => { if (!mapId && ready.length) setMapId(ready[0].id); }, [mapId, ready]);

  useEffect(() => {
    if (!mapId) return;
    let live = true;
    setPayload(null); setError(null);
    api.getStarmap(mapId).then((p) => { if (live) setPayload(p); }, (e) => { if (live) setError(errorText(e)); });
    return () => { live = false; };
  }, [mapId]);

  const scene: Scene | null = useMemo(() => (payload ? buildScene(payload) : null), [payload]);

  // The renderer lives as long as the canvas; a new scene is handed to it.
  useEffect(() => {
    if (!canvas.current || !box.current) return;
    let r: AtlasRenderer;
    try { r = new AtlasRenderer(canvas.current, overlay.current, styleForTheme()); } catch { setNoWebGl(true); return; }
    renderer.current = r;
    const size = () => { const b = box.current!.getBoundingClientRect(); r.setViewport({ width: Math.max(1, b.width), height: Math.max(1, b.height) }); };
    size();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(size);
    ro?.observe(box.current);

    const el = canvas.current;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const b = el.getBoundingClientRect();
      r.setCamera(zoomAt(r.camera, r.viewport, e.clientX - b.left, e.clientY - b.top, Math.exp(-e.deltaY * 0.0015)));
    };
    let drag: { x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => { if (e.button === 0) drag = { x: e.clientX, y: e.clientY }; };
    const onMove = (e: PointerEvent) => {
      if (!drag) return;
      r.setCamera(panBy(r.camera, e.clientX - drag.x, e.clientY - drag.y));
      drag = { x: e.clientX, y: e.clientY };
    };
    const onUp = () => { drag = null; };
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      ro?.disconnect();
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      r.destroy();
      renderer.current = null;
    };
  }, []);

  useEffect(() => {
    const r = renderer.current;
    if (!r || !scene || !payload) return;
    r.setScene(scene);
    return installProbe({ renderer: r, mapId: payload.mapId, lens: () => 'structure', lenses: () => [{ id: 'structure', label: 'Structure', kind: 'none', scale: [r.style.star] }], selected: () => r.selected });
  }, [scene, payload]);

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3 flex-wrap">
        <SectionTitle>Atlas</SectionTitle>
        <select
          aria-label="Map"
          className="glass-input rounded-[10px] bg-gl-code border border-white/[0.1] px-3 h-9 text-[13px] text-gray-100 font-mono max-w-[420px]"
          value={mapId ?? ''}
          onChange={(e) => { if (e.target.value) { setMapId(e.target.value); window.location.hash = `#atlas/${encodeURIComponent(e.target.value)}`; } }}
        >
          <option value="">Choose a map…</option>
          {ready.map((m) => (
            <option key={m.id} value={m.id}>{m.source.kind === 'git' ? m.source.gitUrl : m.source.path}</option>
          ))}
        </select>
      </div>
      <ErrorNote error={error} />
      <div
        ref={box}
        className="relative rounded-[18px] overflow-hidden border border-white/[0.08] bg-ink"
        style={{ height: 'calc(100vh - 190px)', minHeight: 420 }}
      >
        <canvas ref={canvas} data-testid="atlas-canvas" className="absolute inset-0 w-full h-full touch-none" />
        <canvas ref={overlay} aria-hidden="true" className="absolute inset-0 w-full h-full pointer-events-none" />
        {noWebGl && (
          <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-[14px] text-gray-300">
            This browser cannot draw the starmap (WebGL2 is unavailable). The map list and search still work.
          </div>
        )}
      </div>
    </div>
  );
}
