/**
 * WHERE THE CREW STANDS — the scene's background plates and the work sites on them.
 *
 * A plate is one painted background. A site is a spot on it where an agent can stand, given
 * as a fraction of the plate (0–1, measured at the avatar's FEET), so the crew stays glued
 * to the artwork at any window size.
 */
import type { WorkPosture } from './anim';
import type { KitName } from './kit';
import { floorAt, onGround } from './ground';

export interface WorldSite {
  id: string;
  /** Which district of the map this spot is in. */
  district?: string;
  /** The building (a structure id) this spot is beside: where agents of that building's repo work. */
  at?: string;
  label: string;
  x: number;
  y: number;
  /** How work is done here: standing at something, or down on the floor beside it. */
  work: WorkPosture;
  /** Which way the thing being worked on is: 1 = to the right of the spot, -1 = to the left. */
  faces: 1 | -1;
}

/**
 * A piece of scenery placed on the plate: a building, a machine, the shuttle. `x`/`y` are
 * where its BASE sits (centre-bottom, fractions of the plate) and `w` its width as a fraction
 * of the plate's width — so everything scales with the terrain.
 */
export interface WorldStructure {
  id: string;
  district?: string;
  /** A building can stand for one of a project's repos. */
  building?: boolean;
  /** A landing pad: where its machine's agents walk in from, and go back to when they leave. */
  door?: { x: number; y: number };
  /** A shuttle: the pad (a structure id) it stands on. */
  on?: string;
  sprite: KitName;
  x: number;
  y: number;
  w: number;
  /** Already painted in the terrain (a refinery, a landing circle): it has its place, its name plate and its work spots, and nothing is drawn. */
  painted?: true;
  /** Lies on the ground (a landing pad): always drawn under figures and other structures. */
  flat?: boolean;
  /** Only present while this is true. 'in-service' = at least one machine in the fleet is up. */
  when?: 'in-service';
}

export interface WorldPlate {
  id: string;
  /** Served from dashboard/public. */
  src: string;
  width: number;
  height: number;
  /** Where an agent that has just arrived walks in from (fractions of the plate, at the feet). */
  entry: { x: number; y: number };
  /**
   * How big a figure is on this plate, relative to the first outpost plate (1 = that size).
   * The shared map shows about four times the land, so everything on it is about half size.
   */
  figureScale: number;
  /** The room one figure and its panel need, as fractions of the plate — the spacing rule for sites. */
  spacing: { x: number; y: number };
  /** The parts of the map: a district per project, the commons, the landing field. */
  /** `x`,`y`: where the district's name plate goes (below its clearing). */
  districts: { id: string; label: string; x?: number; y?: number }[];
  /** Around the commons table: where the participants of a confer gather. */
  meet: WorldSite[];
  structures: WorldStructure[];
  sites: WorldSite[];
  /** The seats of the bench by the pond: where an agent idle for 30 minutes goes and sits (props.ts). */
  rest: WorldSite[];
  /**
   * Three fixed spots in each project district: where its SIGNPOST stands (the foot of the post —
   * the project's name is on its board), and the two things its records earn (props.ts): the
   * statue and the freight. Low in the district, clear of its work spots, panels and buildings.
   */
  props: Record<string, { sign: { x: number; y: number }; statue: { x: number; y: number }; freight: { x: number; y: number } }>;
}

/** Positions below are read off the 1344 × 752 map image, in its pixels. */
const MAP_W = 1344;
const MAP_H = 752;
const px = (x: number, y: number) => ({ x: x / MAP_W, y: y / MAP_H });

/**
 * WHAT EVERY MAP HAS, by id: four pods with their buildings, work spots and prop spots, a place to
 * meet, a bench by the water, a landing field. The positions here are placeholders of the first
 * outpost: every map charts all of them onto its own art (`charted`, below).
 */
const ROLES: WorldPlate = {
  id: 'base',
  src: '/world/terrain.jpg',
  width: MAP_W,
  height: MAP_H,
  // Beside the shuttle on the first landing pad: new agents arrive by ship.
  entry: px(1180, 300),
  figureScale: 0.55,
  spacing: { x: 0.09, y: 0.1 },
  // In the order projects claim them (zones.ts): the two-building districts first.
  districts: [
    { id: 'nw', label: 'Greenhouse district', ...px(300, 296) },
    { id: 'sw', label: 'Works district', ...px(250, 552) },
    { id: 'se', label: 'Survey district', ...px(905, 552) },
    { id: 'ne', label: 'Gated district', ...px(900, 306) },
    { id: 'commons', label: 'Commons' },
    { id: 'field', label: 'Landing field' },
  ],
  structures: [
    { id: 'greenhouse', district: 'nw', sprite: 'greenhouse', building: true, ...px(250, 238), w: 0.12 },
    { id: 'planter', district: 'nw', sprite: 'planter', building: true, ...px(385, 252), w: 0.065 },
    { id: 'habitat', district: 'ne', sprite: 'habitat', building: true, ...px(862, 218), w: 0.1 },
    { id: 'dish', district: 'ne', sprite: 'dish', ...px(955, 200), w: 0.03 },
    { id: 'generator', district: 'sw', sprite: 'generator', building: true, ...px(205, 492), w: 0.072 },
    { id: 'workshop', district: 'sw', sprite: 'workshop', building: true, ...px(318, 468), w: 0.095 },
    { id: 'module', district: 'se', sprite: 'module', building: true, ...px(855, 482), w: 0.085 },
    { id: 'tripod', district: 'se', sprite: 'tripod', building: true, ...px(968, 470), w: 0.05 },
    { id: 'water-station', sprite: 'water-station', ...px(505, 590), w: 0.042 },
    { id: 'holo-table', district: 'commons', sprite: 'holo-table', ...px(602, 366), w: 0.075 },
    { id: 'heater', district: 'commons', sprite: 'heater', ...px(690, 350), w: 0.024 },
    { id: 'banner', district: 'commons', sprite: 'banner', ...px(528, 330), w: 0.024 },
    { id: 'pad-north', district: 'field', sprite: 'pad', ...px(1235, 300), w: 0.115, flat: true, door: px(1180, 300) },
    // One shuttle per pad: it lands to bring a new agent or collect a leaving one, then goes.
    { id: 'shuttle-north', district: 'field', sprite: 'shuttle-0', ...px(1235, 285), w: 0.1, when: 'in-service', on: 'pad-north' },
    // The fountain fills the bottom end of the landing field.
    { id: 'fountain', district: 'field', sprite: 'fountain', ...px(1232, 528), w: 0.062 },
    // ONE bench, on the pond's north bank, facing the water (and you).
    { id: 'bench', sprite: 'bench', ...px(618, 492), w: 0.058 },
  ],
  // Fourteen work spots beside the structures, far enough apart that figures and their panels
  // do not overlap (sites.test.ts checks every pair). Listed in the order they fill, so the
  // first agents spread across the districts rather than filling one.
  sites: [
    { id: 'sw-generator', at: 'generator', district: 'sw', label: 'Generator', ...px(262, 508), work: 'repair', faces: -1 },
    { id: 'se-survey', at: 'tripod', district: 'se', label: 'Survey site', ...px(920, 498), work: 'stand', faces: 1 },
    { id: 'nw-planter', at: 'planter', district: 'nw', label: 'Planter', ...px(445, 258), work: 'tend', faces: -1 },
    { id: 'ne-habitat', at: 'habitat', district: 'ne', label: 'Habitat', ...px(935, 240), work: 'stand', faces: -1 },
    { id: 'pond', label: 'Water station', ...px(462, 592), work: 'kneel', faces: 1 },
    { id: 'nw-greenhouse', at: 'greenhouse', district: 'nw', label: 'Greenhouse', ...px(318, 268), work: 'stand', faces: -1 },
    { id: 'sw-workshop', at: 'workshop', district: 'sw', label: 'Workshop', ...px(388, 498), work: 'stand', faces: -1 },
    { id: 'se-module', at: 'module', district: 'se', label: 'Module', ...px(790, 505), work: 'stand', faces: 1 },
    // (No work spot on the landing field: an agent standing there reads as leaving.)
    { id: 'pond-east', label: 'East bank', ...px(748, 598), work: 'kneel', faces: -1 },
    { id: 'ne-yard', at: 'habitat', district: 'ne', label: 'Habitat yard', ...px(775, 238), work: 'kneel', faces: 1 },
    { id: 'sw-yard', at: 'generator', district: 'sw', label: 'Works yard', ...px(140, 512), work: 'kneel', faces: 1 },
    { id: 'se-samples', at: 'tripod', district: 'se', label: 'Sample site', ...px(1030, 505), work: 'kneel', faces: -1 },
    { id: 'nw-yard', at: 'greenhouse', district: 'nw', label: 'Greenhouse yard', ...px(165, 262), work: 'stand', faces: 1 },
    { id: 'road', label: 'East road', ...px(1010, 356), work: 'stand', faces: 1 },
  ],
  // The bench's two seats. Three would put the figures and their panels on top of each other.
  rest: [
    { id: 'bench-west', label: 'Pond bench', ...px(600, 494), work: 'stand', faces: 1 },
    { id: 'bench-east', label: 'Pond bench', ...px(636, 494), work: 'stand', faces: 1 },
  ],
  props: {
    nw: { sign: px(300, 358), statue: px(214, 322), freight: px(388, 330) },
    sw: { sign: px(250, 614), statue: px(160, 566), freight: px(340, 562) },
    se: { sign: px(905, 614), statue: px(812, 566), freight: px(996, 562) },
    ne: { sign: px(888, 342), statue: px(956, 328), freight: px(818, 340) },
  },
  // Confer participants stand around the holo table, facing it.
  meet: [
    { id: 'meet-west', district: 'commons', label: 'Commons table', ...px(550, 358), work: 'stand', faces: 1 },
    { id: 'meet-east', district: 'commons', label: 'Commons table', ...px(654, 358), work: 'stand', faces: -1 },
    { id: 'meet-south-west', district: 'commons', label: 'Commons table', ...px(566, 396), work: 'stand', faces: 1 },
    { id: 'meet-south-east', district: 'commons', label: 'Commons table', ...px(640, 396), work: 'stand', faces: -1 },
  ],
};

/**
 * THE FOUR MAPS. Each is a place of its own — not one layout repainted — so what they share is only
 * the list above. A map gives every id a position, read off its art at 1344 x 752, and `charted` fails
 * loudly for anything left out. The camera is tilted but flat: a person is the same size anywhere.
 *
 * An agent's name card is wider than the room between two neighbouring spots, so the spots a pod fills
 * first (its generator, its workshop…) are the ones furthest apart, and its yard is between them.
 *
 * The big buildings are PAINTED in the terrain (a refinery, a dome): `painted` names them.
 */
type At = Record<string, readonly [number, number, number?]>;
interface Chart { id: string; src: string; entry: readonly [number, number]; figureScale: number; at: At; labels: Record<string, string>; painted: readonly string[] }

function charted(base: WorldPlate, c: Chart): WorldPlate {
  const spot = (key: string) => {
    const at = c.at[key];
    if (!at) throw new Error(`the ${c.id} map has no position for "${key}" — add it to its table (sites.ts)`);
    return at;
  };
  const move = <T extends { id: string; label?: string }>(thing: T, key = thing.id): T => {
    const [x, y, w] = spot(key);
    return { ...thing, ...px(x, y), ...(w !== undefined ? { w } : {}), ...(c.labels[thing.id] ? { label: c.labels[thing.id] } : {}) };
  };
  const door = px(c.entry[0], c.entry[1]);
  return {
    ...base,
    id: c.id,
    src: c.src,
    entry: door,
    figureScale: c.figureScale,
    districts: base.districts.map((d) => (d.x === undefined ? { ...d, label: c.labels[d.id] ?? d.label } : move(d, `district:${d.id}`))),
    structures: base.structures.map((st) => ({ ...move(st), ...(st.door ? { door } : {}), ...(c.painted.includes(st.id) ? { painted: true as const } : {}) })),
    sites: base.sites.map((s) => move(s)),
    meet: base.meet.map((s) => move(s)),
    rest: base.rest.map((s) => move(s)),
    props: Object.fromEntries(Object.keys(base.props).map((d) => {
      const at = (kind: string) => { const [x, y] = spot(`${kind}:${d}`); return px(x, y); };
      return [d, { sign: at('sign'), statue: at('statue'), freight: at('freight') }];
    })),
  };
}

/**
 * SIX PODS. The ruin has a court for six projects, not four: two more districts (p5, p6), each
 * with a building, two work spots and its three prop spots. Claimed after the first four
 * (zones.ts takes districts in this order), so a sector of the ruin holds six projects — or four
 * with room for two crowded ones to spread onto a neighbouring court.
 */
function withSixPods(base: WorldPlate): WorldPlate {
  const at = { x: 0, y: 0 };
  const first = base.districts.findIndex((d) => d.x === undefined);
  return {
    ...base,
    districts: [...base.districts.slice(0, first), { id: 'p5', label: 'Fifth pod', ...at }, { id: 'p6', label: 'Sixth pod', ...at }, ...base.districts.slice(first)],
    structures: [...base.structures,
      { id: 'hut', district: 'p5', sprite: 'hut', building: true, ...at, w: 0.05 },
      { id: 'tunnel', district: 'p6', sprite: 'tunnel', building: true, ...at, w: 0.05 },
    ],
    sites: [...base.sites,
      { id: 'p5-hut', at: 'hut', district: 'p5', label: 'Hut', ...at, work: 'stand', faces: -1 },
      { id: 'p6-tunnel', at: 'tunnel', district: 'p6', label: 'Tunnel', ...at, work: 'stand', faces: -1 },
      { id: 'p5-yard', at: 'hut', district: 'p5', label: 'Hut yard', ...at, work: 'kneel', faces: 1 },
      { id: 'p6-yard', at: 'tunnel', district: 'p6', label: 'Tunnel yard', ...at, work: 'kneel', faces: 1 },
    ],
    props: { ...base.props, p5: { sign: at, statue: at, freight: at }, p6: { sign: at, statue: at, freight: at } },
  };
}

const PIT_AT: At = {
  'district:nw': [288, 374], greenhouse: [130, 318, 0.06], planter: [240, 318, 0.06], 'nw-yard': [410, 434], 'nw-greenhouse': [170, 335], 'nw-planter': [390, 337], 'statue:nw': [212, 356], 'sign:nw': [288, 374], 'freight:nw': [348, 372],
  'district:sw': [286, 581], generator: [215, 548, 0.06], workshop: [325, 548, 0.06], 'sw-yard': [224, 548], 'sw-generator': [214, 625], 'sw-workshop': [366, 604], 'statue:sw': [270, 635], 'sign:sw': [286, 581], 'freight:sw': [322, 631],
  'district:se': [901, 410], module: [900, 354, 0.06], tripod: [1085, 354, 0.06], 'se-module': [760, 385], 'se-survey': [1190, 385], 'se-samples': [1060, 385], 'statue:se': [825, 424], 'sign:se': [901, 410], 'freight:se': [985, 428],
  'district:ne': [991, 177], habitat: [990, 132, 0.06], dish: [1155, 120, 0.03], 'ne-yard': [900, 154], 'ne-habitat': [1080, 154], 'statue:ne': [863, 166], 'sign:ne': [991, 177], 'freight:ne': [1143, 166],
  'water-station': [318, 700, 0.03], 'holo-table': [600, 455, 0.046], heater: [690, 440, 0.03], banner: [520, 440, 0.03], 'pad-north': [1120, 625, 0.13], 'shuttle-north': [1120, 640, 0.095],
  fountain: [1240, 665, 0.03], bench: [530, 650, 0.042], 'bench-west': [512, 652], 'bench-east': [548, 652], pond: [405, 676], 'pond-east': [800, 656],
  road: [530, 350], 'meet-west': [540, 445], 'meet-east': [660, 445], 'meet-south-west': [560, 478], 'meet-south-east': [640, 478],
};
const CITY_AT: At = {
  'district:nw': [305, 195], greenhouse: [200, 195, 0.06], planter: [320, 140, 0.06], 'nw-yard': [240, 222], 'nw-greenhouse': [125, 251], 'nw-planter': [372, 164], 'statue:nw': [201, 252], 'sign:nw': [305, 195], 'freight:nw': [421, 144],
  'district:sw': [277, 631], generator: [215, 490, 0.06], workshop: [345, 482, 0.06], 'sw-yard': [268, 545], 'sw-generator': [150, 560], 'sw-workshop': [385, 520], 'statue:sw': [201, 620], 'sign:sw': [277, 631], 'freight:sw': [333, 620],
  'district:se': [921, 489], module: [935, 400, 0.06], tripod: [1060, 424, 0.06], 'se-module': [860, 440], 'se-survey': [1110, 468], 'se-samples': [988, 449], 'statue:se': [1049, 503], 'sign:se': [921, 489], 'freight:se': [797, 463],
  'district:ne': [982, 217], habitat: [1000, 150, 0.06], dish: [1115, 150, 0.03], 'ne-yard': [905, 180], 'ne-habitat': [1049, 216], 'statue:ne': [1082, 190], 'sign:ne': [982, 217], 'freight:ne': [858, 190],
  'water-station': [530, 612, 0.03], 'holo-table': [607, 368, 0.036], heater: [650, 340, 0.03], banner: [565, 340, 0.03], 'pad-north': [1150, 612, 0.15], 'shuttle-north': [1150, 628, 0.1],
  fountain: [1270, 650, 0.03], bench: [515, 535, 0.045], 'bench-west': [497, 537], 'bench-east': [533, 537], pond: [574, 714], 'pond-east': [680, 684],
  road: [440, 283], 'meet-west': [566, 360], 'meet-east': [650, 360], 'meet-south-west': [582, 377], 'meet-south-east': [634, 377],
};
const RUIN_AT: At = {
  'district:nw': [349, 216], greenhouse: [270, 138, 0.06], planter: [350, 132, 0.06], 'nw-yard': [400, 262], 'nw-greenhouse': [276, 155], 'nw-planter': [423, 167], 'statue:nw': [273, 208], 'sign:nw': [349, 216], 'freight:nw': [421, 204],
  'district:sw': [258, 440], generator: [200, 362, 0.06], workshop: [300, 362, 0.06], 'sw-yard': [324, 385], 'sw-generator': [171, 380], 'sw-workshop': [400, 484], 'statue:sw': [182, 422], 'sign:sw': [258, 440], 'freight:sw': [318, 430],
  'district:se': [1087, 473], module: [1050, 388, 0.06], tripod: [1180, 388, 0.06], 'se-module': [976, 430], 'se-survey': [1224, 427], 'se-samples': [1108, 394], 'statue:se': [1011, 469], 'sign:se': [1087, 473], 'freight:se': [1143, 461],
  'district:ne': [1116, 221], habitat: [1190, 168, 0.06], dish: [1100, 150, 0.03], 'ne-yard': [1057, 188], 'ne-habitat': [1183, 193], 'statue:ne': [1032, 207], 'sign:ne': [1116, 221], 'freight:ne': [1220, 199],
  'district:p5': [766, 178], hut: [750, 140, 0.06], 'p5-yard': [690, 172], 'p5-hut': [832, 156], 'statue:p5': [638, 181], 'sign:p5': [766, 178], 'freight:p5': [886, 149],
  'district:p6': [645, 670], tunnel: [650, 622, 0.06], 'p6-yard': [582, 673], 'p6-tunnel': [713, 633], 'statue:p6': [569, 640], 'sign:p6': [645, 670], 'freight:p6': [749, 632],
  'water-station': [690, 575, 0.03], 'holo-table': [645, 420, 0.046], heater: [720, 380, 0.03], banner: [570, 440, 0.03], 'pad-north': [1120, 632, 0.13], 'shuttle-north': [1120, 646, 0.095],
  fountain: [1220, 668, 0.03], bench: [690, 505, 0.045], 'bench-west': [672, 507], 'bench-east': [708, 507], pond: [560, 540], 'pond-east': [778, 563],
  road: [850, 295], 'meet-west': [590, 425], 'meet-east': [700, 400], 'meet-south-west': [606, 446], 'meet-south-east': [674, 428],
};
const ICE_AT: At = {
  'district:nw': [424, 278], greenhouse: [350, 198, 0.06], planter: [470, 203, 0.06], 'nw-yard': [420, 200], 'nw-greenhouse': [310, 240], 'nw-planter': [530, 240], 'statue:nw': [348, 278], 'sign:nw': [424, 278], 'freight:nw': [480, 266],
  'district:sw': [278, 536], generator: [160, 472, 0.06], workshop: [270, 442, 0.06], 'sw-yard': [274, 457], 'sw-generator': [165, 492], 'sw-workshop': [390, 482], 'statue:sw': [202, 546], 'sign:sw': [278, 536], 'freight:sw': [334, 526],
  'district:se': [1140, 592], module: [1090, 494, 0.06], tripod: [1215, 498, 0.06], 'se-module': [1020, 545], 'se-survey': [1240, 542], 'se-samples': [1130, 512], 'statue:se': [1064, 590], 'sign:se': [1140, 592], 'freight:se': [1196, 582],
  'district:ne': [865, 218], habitat: [860, 134, 0.06], dish: [935, 110, 0.03], 'ne-yard': [800, 180], 'ne-habitat': [931, 181], 'statue:ne': [761, 185], 'sign:ne': [865, 218], 'freight:ne': [973, 189],
  'water-station': [545, 690, 0.03], 'holo-table': [648, 355, 0.03], heater: [720, 330, 0.03], banner: [580, 330, 0.03], 'pad-north': [1240, 190, 0.11], 'shuttle-north': [1240, 204, 0.09],
  fountain: [1305, 215, 0.03], bench: [628, 612, 0.045], 'bench-west': [610, 614], 'bench-east': [646, 614], pond: [520, 688], 'pond-east': [722, 684],
  road: [800, 410], 'meet-west': [600, 352], 'meet-east': [696, 352], 'meet-south-west': [614, 382], 'meet-south-east': [682, 382],
};
/** Painted in every map: the pods' own buildings, the landing circle, the fixtures. Drawn: the shuttle, the bench, the table. */
const PAINTED = ['greenhouse', 'planter', 'habitat', 'dish', 'generator', 'workshop', 'module', 'tripod', 'hut', 'tunnel', 'water-station', 'heater', 'banner', 'pad-north', 'fountain'] as const;
/** The home map: an open-pit mine, one haul road winding from the pit to the landing apron. */
export const OUTPOST: WorldPlate = charted(ROLES, {
  id: 'base', src: '/world/terrain.jpg', entry: [1010, 655], figureScale: 0.52, at: PIT_AT, painted: PAINTED,
  labels: { nw: 'Drill terrace', sw: 'Container yard', se: 'Refinery', ne: 'Antenna plateau', commons: 'Road junction', field: 'Cargo apron', pond: 'Canal quay', 'pond-east': 'Canal bank', road: 'Haul road' },
});
/** Rooftops round a street canyon at night, joined by walkways that meet on a hanging platform. */
export const CITY: WorldPlate = charted(ROLES, {
  id: 'city', src: '/world/terrain-city.jpg', entry: [1050, 590], figureScale: 0.52, at: CITY_AT, painted: PAINTED,
  labels: { nw: 'Server hall', sw: 'Fabrication bay', se: 'Cooling works', ne: 'Signal tower', commons: 'Hanging platform', field: 'Landing deck', pond: 'Rain pool', 'pond-east': 'Pool rim', road: 'West walkway' },
});
/** SIX pods: the courts of one excavated ruin, opening off an ancient road. */
export const RUIN: WorldPlate = charted(withSixPods(ROLES), {
  id: 'ruin', src: '/world/terrain-ruin.jpg', entry: [1005, 632], figureScale: 0.52, at: RUIN_AT, painted: PAINTED,
  labels: { nw: 'Observatory court', sw: 'Amphitheatre', se: 'Extractor court', ne: 'Beacon court', p5: 'Colonnade', p6: 'Cistern court', commons: 'Old road', field: 'Landing field', pond: 'Cistern steps', 'pond-east': 'East steps', road: 'Upper road' },
});
/** A forward base on a frozen moon: an airstrip, a wreck, and a crevasse with a bridge over it. */
export const ICE: WorldPlate = charted(ROLES, {
  id: 'ice', src: '/world/terrain-ice.jpg', entry: [1165, 218], figureScale: 0.52, at: ICE_AT, painted: [...PAINTED, 'holo-table'],
  labels: { nw: 'The wreck', sw: 'Vehicle yard', se: 'Drilling camp', ne: 'Radar compound', commons: 'Briefing ring', field: 'Landing square', pond: 'Ice hole', 'pond-east': 'Ice edge', road: 'Airstrip' },
});
/** Every plate the scene can show. Tests iterate this, so a new plate is checked automatically. */
export const PLATES: readonly WorldPlate[] = [OUTPOST, CITY, RUIN, ICE];

export interface Placement {
  x: number;
  y: number;
  siteId: string;
}

/** Beside a taken spot on a plate without a ground (tests build such plates), in px of a full-size figure. */
const BESIDE: readonly (readonly [number, number])[] = [[80, 14], [-80, 14], [46, 58], [-46, 58], [0, 70], [92, -40]];

/** Would a figure standing here hide a project's sign or the things under it, or be hidden by them? In map px. */
function atSign(x: number, y: number, props: WorldPlate['props'] | undefined, near = false): boolean {
  return Object.values(props ?? {}).some((p) => {
    const dx = x - p.sign.x * MAP_W;
    const dy = y - p.sign.y * MAP_H;
    if (near) return dx > -52 && dx < 64 && dy > -76 && dy < 12;           // a small yard: only not right at it
    if (dx > -75 && dx < 85 && dy > -80 && dy < 30) return true;          // behind the board, or in front of it
    if (Math.abs(dx - 10) < 125 && dy > -25 && dy < 0) return true;       // its name card would be behind the post
    return [p.statue, p.freight].some((o) => Math.abs(x - o.x * MAP_W) < 34 && Math.abs(y - o.y * MAP_H) < 12);
  });
}

const PLACES_ROUND_A_SITE = 8;
type Offset = readonly [number, number];
const placesCache = new Map<string, Map<string, Offset[]>>();

/**
 * Where the 2nd, 3rd… agent at an already-taken site stands. A pod's sites share its whole yard: the free
 * places on its floors are found once and dealt out, each site taking its nearest in turn, so two sites
 * never send people to the same place. First the places on the pod's own floor where the name cards do not
 * touch and no sign is hidden; then closer together; then the next floor. A camp is a pod of one site that
 * stays within a few steps.
 */
function besides(site: WorldSite, plate: SpotPlate): Offset[] {
  if (!plate.id) return BESIDE.map(([x, y]) => [(x * (plate.figureScale ?? 1)) / MAP_W, (y * (plate.figureScale ?? 1)) / MAP_H] as const);
  const all = plate.crowdOf ?? plate.sites;
  const group = site.district ? all.filter((o) => o.district === site.district) : [site];
  const key = [plate.id, all.length, plate.props ? 1 : 0, ...group.flatMap((g) => [g.id, g.x, g.y])].join('|');
  let dealt = placesCache.get(key);
  if (!dealt) placesCache.set(key, dealt = dealPlaces(plate.id, group, all.filter((o) => !group.some((g) => g.id === o.id)), plate.props));
  return dealt.get(site.id) ?? [[0, 0]];
}

interface Px2 { x: number; y: number }
function dealPlaces(plateId: string, group: readonly WorldSite[], rest: readonly WorldSite[], props: WorldPlate['props'] | undefined): Map<string, Offset[]> {
  const px = (o: { x: number; y: number }): Px2 => ({ x: o.x * MAP_W, y: o.y * MAP_H });
  const gap = (p: Px2, o: Px2) => Math.hypot(p.x - o.x, p.y - o.y);
  const mine = group.map(px);
  const theirs = rest.map(px);
  const reach = group[0].district ? 260 : 82;
  const homes = new Set(group.map((g) => floorAt(plateId, g)));
  const floor: (Px2 & { d: number; same: boolean })[] = [];
  const x0 = Math.min(...mine.map((m) => m.x)) - reach;
  const x1 = Math.max(...mine.map((m) => m.x)) + reach;
  const y0 = Math.max(0.2 * MAP_H, Math.min(...mine.map((m) => m.y)) - reach);
  const y1 = Math.min(0.975 * MAP_H, Math.max(...mine.map((m) => m.y)) + reach);
  for (let x = x0; x <= x1; x += 5) for (let y = y0; y <= y1; y += 4) {
    const d = Math.min(...mine.map((m) => gap({ x, y }, m)));
    if (d < 22 || d > reach || theirs.some((o) => gap({ x, y }, o) < d + 11)) continue;
    const on = floorAt(plateId, { x: x / MAP_W, y: y / MAP_H });
    if (on !== null) floor.push({ x, y, d, same: homes.has(on) });
  }
  floor.sort((p, q) => p.d - q.d);
  const wanted = PLACES_ROUND_A_SITE * group.length;
  const picked: (Px2 & { tier: number })[] = [];
  const stands = [...mine, ...theirs];
  const cardClear = (p: Px2, o: Px2) => Math.abs(p.x - o.x) > 112 || Math.abs(p.y - o.y) > 40;
  const apart = (n: number) => (p: Px2, o: Px2) => gap(p, o) > n;
  ([[cardClear, 'clear', true], [apart(46), 'clear', true], [apart(30), 'near', true], [apart(22), 'near', true], [apart(22), 'near', false], [apart(22), 'any', false]] as const).forEach(([far, signs, same], tier) => {
    for (const p of floor) {
      if (picked.length === wanted) return;
      if (same ? !p.same : p.d > 110) continue;
      if (signs !== 'any' && atSign(p.x, p.y, props, signs === 'near')) continue;
      if (stands.every((o) => far(p, o)) && picked.every((o) => far(p, o))) picked.push({ x: p.x, y: p.y, tier });
    }
  });
  const out = new Map<string, Offset[]>(group.map((g) => [g.id, []]));
  const left = [...picked];
  for (let round = 0; left.length > 0 && round < PLACES_ROUND_A_SITE; round++) group.forEach((g, i) => {
    if (left.length === 0) return;
    const best = left.reduce((p, q) => (q.tier < p.tier || (q.tier === p.tier && gap(q, mine[i]) < gap(p, mine[i])) ? q : p));
    left.splice(left.indexOf(best), 1);
    out.get(g.id)!.push([(best.x - mine[i].x) / MAP_W, (best.y - mine[i].y) / MAP_H]);
  });
  for (const list of out.values()) if (list.length === 0) list.push([0, 0]);
  return out;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * STICKY SLOTS. A slot is a place in the plate's filling order (slot 0 = first site, slot n =
 * the first spot beside the first site, …). An agent keeps its slot for as long as it is on
 * site; a newcomer takes the lowest slot nobody is using. Without this, one agent arriving
 * would shift everyone after it alphabetically and the whole crew would walk to new sites.
 */
export function assignSlots(prev: ReadonlyMap<string, number>, keys: readonly string[]): Map<string, number> {
  const next = new Map<string, number>();
  const used = new Set<number>();
  for (const key of keys) {
    const slot = prev.get(key);
    if (slot !== undefined && !used.has(slot)) { next.set(key, slot); used.add(slot); }
  }
  let free = 0;
  for (const key of keys) {
    if (next.has(key)) continue;
    while (used.has(free)) free++;
    next.set(key, free);
    used.add(free);
  }
  return next;
}

/**
 * Turn slots into spots on the plate. Once every site is taken the next round stands beside
 * the first, so a crew larger than the plate still shows everyone and nobody is drawn exactly
 * on top of anybody else.
 */
/** What placing needs of a plate. `id`: its ground is respected (ground.ts). `crowdOf`: every spot of the map, when `sites` is only some of them. */
export type SpotPlate = Pick<WorldPlate, 'sites'> & { id?: string; figureScale?: number; crowdOf?: readonly WorldSite[]; props?: WorldPlate['props'] };

export function spotsFor(slots: ReadonlyMap<string, number>, plate: SpotPlate): Map<string, Placement> {
  const out = new Map<string, Placement>();
  const n = plate.sites.length;
  const taken = new Set<string>();
  const beside = new Map<string, (readonly [number, number])[]>();
  for (const [key, slot] of [...slots].sort((a, b) => a[1] - b[1])) {
    const site = plate.sites[slot % n];
    const round = Math.floor(slot / n);
    let x = site.x;
    let y = site.y;
    if (round > 0) {
      if (!beside.has(site.id)) beside.set(site.id, besides(site, plate));
      const list = beside.get(site.id)!;
      const [dx, dy] = list[(round - 1) % list.length];
      x = clamp(site.x + dx, 0.02, 0.98);
      y = clamp(site.y + dy, 0.15, 0.98);
    }
    // More agents than places round a spot: nudge until the place is free, still on the floor.
    let spot = `${x.toFixed(4)},${y.toFixed(4)}`;
    for (let step = 1; taken.has(spot); step++) {
      const turn = step * 2.4;
      const near = { x: clamp(site.x + (Math.cos(turn) * (8 + step * 2.2)) / MAP_W, 0.02, 0.98), y: clamp(site.y + (Math.sin(turn) * (5 + step * 1.4)) / MAP_H, 0.15, 0.98) };
      ({ x, y } = plate.id && step < 60 ? onGround(plate.id, near) : near);
      y = Math.max(0.15, y);
      spot = `${x.toFixed(4)},${y.toFixed(4)}`;
    }
    taken.add(spot);
    out.set(key, { x, y, siteId: site.id });
  }
  return out;
}

/** Place a crew from scratch: keys fill the slots in the order given. */
export function placeCrew(keys: readonly string[], plate: WorldPlate): Map<string, Placement> {
  return spotsFor(assignSlots(new Map(), keys), plate);
}
