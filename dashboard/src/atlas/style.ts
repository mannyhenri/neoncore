/**
 * How the Atlas looks in each theme. The sci-fi starmap is Night Glass (docs/DESIGN.md): the ink
 * ground, cool white stars, neon for what is selected. The fantasy realm atlas is added last, on the
 * person's realm-atlas sheet (plan T14); until then the fantasy theme shows the starmap.
 */
import { THEME } from '../world/theme';

export type AtlasStyleId = 'starmap' | 'realm';

export interface AtlasStyle {
  id: AtlasStyleId;
  background: string;      // the ground
  star: string;            // a star's colour under the Structure view
  starBrightness: number;
  planet: string;
  systemRing: string;
  systemRingAlpha: number;
  systemFillAlpha: number;
  lane: string;            // hyperlanes of the selection
  cycle: string;           // files and lanes of a dependency cycle
  arc: string;             // hidden-coupling arcs
  selected: string;
  textSystem: string;
  textStar: string;
  textPlanet: string;
  font: string;
  /** Images the style draws with (the realm atlas's sheet); none for the starmap. */
  art: string[];
}

export const STARMAP: AtlasStyle = {
  id: 'starmap',
  background: '#04060c',
  star: '#cfe0ff',
  starBrightness: 0.85,
  planet: '#8fb8ff',
  systemRing: '#5aaeff',
  systemRingAlpha: 0.32,
  systemFillAlpha: 0.035,
  lane: '#5aaeff',
  cycle: '#ff6b6b',
  arc: '#2ee6d6',
  selected: '#5aaeff',
  textSystem: '#a9b5d3',
  textStar: '#c9d3ec',
  textPlanet: '#8a97b8',
  font: 'Inter, system-ui, sans-serif',
  art: [],
};

/** The style for the theme this page was loaded with. */
export function styleForTheme(): AtlasStyle {
  return THEME === 'fantasy' ? STARMAP : STARMAP;
}

/** '#rrggbb' → [r, g, b] in 0..1. */
export function rgb01(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1, 7), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
