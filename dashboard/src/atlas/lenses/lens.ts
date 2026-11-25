/**
 * A lens: one question asked of the same map (docs/codeatlas-starmap/plan.md). It gives each file a
 * value, a colour and a brightness, ranks the files, and may draw arcs. Lenses never move a star.
 * Each lens is one small file in this folder; index.ts lists them. A later CodeAtlas feature adds a
 * lens by adding a file and a line in index.ts.
 */
import type { StarmapFile, StarmapPayload } from '@neoncore/client';
import type { AtlasStyle } from '../style';
import { along } from './palettes';

export type LensKind = 'ordered' | 'categorical' | 'none';
export interface Ranked { id: string; value: number }

export interface Lens {
  id: string;
  label: string;
  /** One line under the legend: what the colour means. */
  explain: string;
  kind: LensKind;
  scale: string[];
  value(file: StarmapFile, payload: StarmapPayload): number | null;
  colours(payload: StarmapPayload, style: AtlasStyle): { colours: string[]; brightness: number[] };
  ranked(payload: StarmapPayload): Ranked[];
  arcs(payload: StarmapPayload): { a: string; b: string }[];
  /** How a value reads in the ranked list and legend. */
  format(value: number): string;
  /** A categorical lens's legend entries (what each colour stands for); an ordered lens shows its scale. */
  legend?(payload: StarmapPayload): { label: string; colour: string }[];
}

export const RANKED_MAX = 10;

/** Highest value first (ties in path order), files without a value left out, at most RANKED_MAX. */
export function rankBy(payload: StarmapPayload, value: (f: StarmapFile) => number | null): Ranked[] {
  return payload.files
    .map((f) => ({ id: f.path, value: value(f) }))
    .filter((r): r is Ranked => r.value != null)
    .sort((a, b) => b.value - a.value || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, RANKED_MAX);
}

/** An ordered lens: min…max of its value mapped along its scale; a file without a value is dimmed. */
export function orderedLens(def: { id: string; label: string; explain: string; scale: string[]; value: (f: StarmapFile, p: StarmapPayload) => number | null; format?: (v: number) => string; arcs?: (p: StarmapPayload) => { a: string; b: string }[] }): Lens {
  return {
    id: def.id, label: def.label, explain: def.explain, kind: 'ordered', scale: def.scale, value: def.value,
    colours(payload, style) {
      const vals = payload.files.map((f) => def.value(f, payload));
      const known = vals.filter((v): v is number => v != null);
      const min = known.length ? Math.min(...known) : 0; const max = known.length ? Math.max(...known) : 0;
      const colours: string[] = []; const brightness: number[] = [];
      for (const v of vals) {
        if (v == null) { colours.push(style.star); brightness.push(0.25); continue; }
        const t = max > min ? (v - min) / (max - min) : 1;
        colours.push(along(def.scale, t));
        brightness.push(0.55 + 0.45 * t);
      }
      return { colours, brightness };
    },
    ranked: (payload) => rankBy(payload, (f) => def.value(f, payload)),
    arcs: def.arcs ?? (() => []),
    format: def.format ?? ((v) => String(Math.round(v * 100) / 100)),
  };
}
