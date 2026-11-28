/**
 * window.__neoncoreAtlas — what the Atlas actually drew, for the browser acceptance tests
 * (acceptance/codeatlas-starmap/contract.ts, AtlasProbe). It reads the renderer's own state; it never
 * draws or moves anything except through fit() and focus(), which only move the camera.
 */
import type { AtlasRenderer } from './renderer';
import { PLANET_ZOOM } from './camera';

export interface ProbeLens { id: string; label: string; kind: 'ordered' | 'categorical' | 'none'; scale: string[] }

export interface ProbeSource {
  renderer: AtlasRenderer;
  mapId: string;
  lens: () => string;
  lenses: () => ProbeLens[];
  selected: () => string | null;
  /** Select a file, symbol or folder exactly as a click on it would (acceptance/codeatlas-meaning). */
  select: (id: string | null) => void;
}

declare global { interface Window { __neoncoreAtlas?: unknown } }

export function installProbe(src: ProbeSource): () => void {
  const r = src.renderer;
  const probe = {
    get mapId() { return src.mapId; },
    get style() { return r.style.id; },
    get gl() { return r.glName; },
    get frames() { return r.frames; },
    get lens() { return src.lens(); },
    get zoom() { return r.camera.zoom; },
    get planetZoom() { return PLANET_ZOOM; },
    get selected() { return src.selected(); },
    scene() {
      const s = r.scene;
      if (!s) return { stars: [], systems: [], planets: [], lanes: [], arcs: [], highlighted: [], labels: [], impact: [] };
      return {
        stars: s.stars.map((st, i) => ({ id: st.id, x: st.x, y: st.y, r: st.r, color: r.colours[i].toLowerCase(), brightness: r.brightness[i] })),
        systems: s.systems.map((y) => ({ id: y.id, parent: y.parent, x: y.x, y: y.y, r: y.r, label: y.label })),
        planets: r.drawn.planets.map((p) => ({ id: p.id, file: p.file, name: p.name })),
        lanes: r.drawn.lanes.map((l) => ({ from: l.from, to: l.to })),
        arcs: r.drawn.arcs.map((a) => ({ a: a.a, b: a.b })),
        highlighted: [...r.drawn.highlighted],
        labels: r.drawn.labels.map((l) => ({ text: l.text, x: l.x, y: l.y, w: l.w, h: l.h })),
        /** The impact shockwave's symbols lit so far, with their distance (acceptance/codeatlas-impact). */
        impact: r.impact.map((x) => ({ id: x.id, distance: x.distance })),
      };
    },
    screenOf(id: string) { return r.screenOf(id); },
    lenses() { return src.lenses(); },
    art() { return [...r.style.art]; },
    fit() { r.fit(); },
    focus(id: string, zoom?: number) { r.centreOn(id, zoom); },
    select(id: string | null) { src.select(id); },
  };
  window.__neoncoreAtlas = probe;
  return () => { if (window.__neoncoreAtlas === probe) delete window.__neoncoreAtlas; };
}
