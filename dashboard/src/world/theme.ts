/**
 * THE THEME — the art and the words the screens are drawn with. One is built in; your own themes
 * replace its files (Settings → Themes, server lib/custom-themes.ts).
 *
 * A theme is a PACK: a map, a scenery kit, the crew's sprite atlases, the deck figures and
 * backdrops, the roadmap's art, and a word list. Application code refers only to core concepts
 * (a building, a gate, a character id, a deck figure's look), never to "ship" or "castle"; a pack
 * supplies what those look like and what they are called. Switching themes changes nothing in
 * the data.
 *
 *   scifi    the base: an outpost, a ship's decks, a star chart
 *
 * THE THEME IS READ ONCE, WHEN THE PAGE LOADS. Every registry below is then a plain constant, so
 * nothing in the scene has to re-render for a theme it was not built with; choosing another theme
 * stores the choice and reloads the page (chooseTheme). It is kept per browser, not in the data.
 * A sprite a pack does not draw falls back to the base, so a pack can never leave a hole.
 */
import { KIT as KIT_SCIFI } from './kit.generated';
import { CREW_ATLAS as CREW_SCIFI } from './crewAtlas.generated';
import { DECK_ART as DECKS_SCIFI } from './bridge/bridge.generated';
import type { DeckSheet } from './bridge/bridge.generated';
import { OUTPOST, CITY, RUIN, ICE, type WorldPlate } from './sites';

export const THEMES = ['scifi'] as const;
export type ThemeId = (typeof THEMES)[number];
export const THEME_KEY = 'neoncore.theme';
export const THEME_LABEL: Record<ThemeId, string> = { scifi: 'Sci-fi — outpost and ship' };

/** What a stored value means. Anything that is not a known theme is the base. */
export function themeFrom(stored: unknown): ThemeId {
  return THEMES.find((t) => t === stored) ?? 'scifi';
}

function readTheme(): ThemeId {
  // No storage (the phone, a test, a locked-down browser) is simply the base theme.
  try { return themeFrom(globalThis.localStorage?.getItem(THEME_KEY)); } catch { return 'scifi'; }
}

/** The theme this page was loaded with. */
export const THEME: ThemeId = readTheme();

/** Store the choice and reload, so every screen is built with it. */
export function chooseTheme(theme: ThemeId): void {
  try { globalThis.localStorage?.setItem(THEME_KEY, theme); } catch { /* nothing to store it in */ }
  if (theme !== THEME) globalThis.location?.reload();
}

/** Every sprite name the base has, with where its picture is and how big: the same names in every theme. */
type Kit = Record<keyof typeof KIT_SCIFI, { readonly src: string; readonly w: number; readonly h: number }>;
type Crew = { cell: number; frames: number; rows: readonly string[]; characters: Record<string, { src: string; tops: Record<string, number> }> };
type Decks = { sheets: Record<string, DeckSheet | null>; backdrops: Record<string, string | null> };
export interface ThemePack { kit: Kit; crew: Crew; decks: Decks }

/** A theme's art. The base's sprites stand in for anything a pack has not drawn. */
export function packFor(_theme: ThemeId): ThemePack {
  return { kit: KIT_SCIFI, crew: CREW_SCIFI, decks: DECKS_SCIFI };
}

/** The map each theme opens on: the same pods, buildings and work spots, in another place. */
export const PLATE_BY_THEME: Record<ThemeId, WorldPlate> = { scifi: OUTPOST };

/**
 * THE MAPS OF A THEME. The home map is open from the start; each of the others opens at its own
 * level — so many epics delivered by the whole outfit — in this order. `requires` names the unlock
 * (server lib/project-rewards.ts NEW_MAPS).
 */
export interface WorldMap {
  id: string;
  name: string;
  /** One line on what the place is. */
  blurb: string;
  plate: WorldPlate;
  /** The unlock that opens it. None: always open. */
  requires?: string;
}
export const MAPS_BY_THEME: Record<ThemeId, readonly WorldMap[]> = {
  scifi: [
    { id: 'base', name: 'The Pit', blurb: 'An open-pit mine on one winding haul road.', plate: OUTPOST },
    { id: 'city', name: 'Night City', blurb: 'Rooftops over a street canyon, in the rain.', plate: CITY, requires: 'city' },
    { id: 'ruin', name: 'The Buried Ruin', blurb: 'Six courts of one ruin in the desert.', plate: RUIN, requires: 'ruin' },
    { id: 'ice', name: 'Frozen Base', blurb: 'An airstrip, a wreck and a crevasse on a frozen moon.', plate: ICE, requires: 'ice' },
  ],
};
/** The map the world is on is remembered, per theme. */
export const MAP_KEY = 'neoncore.world.map';
/**
 * Which map is on screen: the remembered one while it is unlocked, else the home map. A map still
 * to earn is never shown (MapSwitch.tsx) — not even when it was remembered before a reset.
 */
export function resolveMap(maps: readonly WorldMap[], pick: string | null, unlocked: ReadonlySet<string>): WorldMap {
  const picked = maps.find((m) => m.id === pick);
  return picked && (picked.requires === undefined || unlocked.has(picked.requires)) ? picked : maps[0];
}

export const PACK: ThemePack = packFor(THEME);
export const PLATE: WorldPlate = PLATE_BY_THEME[THEME];
export const MAPS: readonly WorldMap[] = MAPS_BY_THEME[THEME];

/**
 * THE WORD LIST. Each game word, per theme. Core words (project, feature, epic, task) are the
 * product's and stay; these are the names the setting gives things.
 */
export const VOCAB_KEYS = ['bridge', 'engineDeck', 'cargoBay', 'powerCore', 'roadmap', 'destination', 'leg', 'waypoint', 'today', 'crewMember', 'dock', 'sector'] as const;
export type VocabKey = (typeof VOCAB_KEYS)[number];
export const VOCAB: Record<ThemeId, Record<VocabKey, string>> = {
  scifi: {
    bridge: 'Bridge', engineDeck: 'Engine deck', cargoBay: 'Cargo bay', powerCore: 'Power core',
    roadmap: 'Star chart', destination: 'Destination', leg: 'Leg', waypoint: 'Waypoint', today: 'The ship today',
    crewMember: 'Crew member', dock: 'Landing pad', sector: 'Sector',
  },
};
/** A game word in the theme this page was loaded with. */
export const word = (key: VocabKey): string => VOCAB[THEME][key];
