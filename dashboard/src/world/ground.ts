/**
 * THE GROUND OF EACH MAP — where a person can stand, and how they get from one place to another.
 *
 * `floors` are the yards, roofs, courts and roads, as outlines read off the 1344 × 752 art. Everyone
 * stands on one: every work spot, every place beside a taken spot, and wherever you drop an agent.
 * `nodes` and `edges` are the ways between them: the haul road, the stairs, the walkways over the
 * canyon, the bridge over the crevasse. Nobody walks in a straight line through the air.
 * All of it is checked spot by spot and leg by leg in __tests__/ground.test.ts.
 */
export type Px = readonly [number, number];
export interface Ground { floors: Record<string, readonly Px[]>; nodes: Record<string, Px>; edges: readonly (readonly [string, string])[] }
interface At { x: number; y: number }

const W = 1344;
const H = 752;
/** 'a b c' → a–b, b–c. */
const way = (...lines: string[]): [string, string][] => lines.flatMap((l) => { const n = l.split(' '); return n.slice(1).map((b, i) => [n[i], b] as [string, string]); });

export const GROUND: Record<string, Ground> = {
  base: {
    floors: {
      drill: [[140, 322], [395, 316], [412, 352], [398, 374], [200, 386], [150, 345]],
      ledge: [[330, 425], [500, 416], [520, 455], [360, 458], [300, 445]],
      containers: [[190, 535], [335, 535], [408, 615], [395, 634], [205, 641], [202, 600], [190, 590]],
      quay: [[385, 662], [575, 638], [592, 655], [570, 674], [345, 699], [350, 680]],
      refinery: [[735, 385], [780, 352], [1235, 352], [1240, 400], [1180, 430], [1080, 445], [860, 432], [705, 425]],
      antenna: [[835, 162], [905, 125], [1160, 122], [1168, 168], [1085, 187], [1000, 190], [930, 182], [855, 174]],
      junction: [[500, 425], [690, 420], [670, 470], [700, 492], [545, 492], [505, 450]],
      bend: [[495, 320], [560, 310], [560, 400], [510, 400], [490, 360]],
      bank: [[770, 635], [850, 600], [880, 640], [830, 682], [780, 668]],
      apron: [[910, 650], [960, 590], [1270, 585], [1300, 610], [1255, 685], [1040, 695]],
    },
    nodes: {
      apron: [1010, 655], r1: [900, 650], r2: [940, 590], r3: [890, 540], r4: [790, 505], junction: [600, 455], r5: [520, 390], bend: [530, 350], r6: [600, 300], r7: [740, 275], r8: [785, 235], up: [795, 200], upTop: [830, 166], antenna: [862, 165],
      ledge: [470, 435], steps: [440, 385], drill: [395, 350], ramp: [700, 425], refinery: [760, 400], bank: [830, 645], bridge: [745, 636], quay: [565, 655], quay2: [440, 668], gate: [400, 640], containers: [330, 600],
    },
    edges: way('apron r1 r2 r3 r4 junction r5 bend r6 r7 r8 up upTop antenna', 'junction ledge steps drill', 'junction ramp refinery', 'r1 bank bridge quay quay2 gate containers'),
  },
  city: {
    floors: {
      servers: [[105, 215], [345, 125], [440, 92], [525, 105], [170, 284], [110, 264]],
      fabrication: [[85, 552], [95, 530], [330, 480], [395, 483], [545, 520], [552, 542], [355, 590], [397, 612], [240, 664]],
      signal: [[822, 188], [900, 150], [1030, 158], [1118, 186], [1000, 245]],
      cooling: [[745, 456], [870, 395], [1075, 422], [1187, 466], [1130, 492], [990, 532]],
      platform: [[553, 350], [580, 334], [640, 334], [667, 350], [661, 368], [632, 381], [580, 381], [558, 368]],
      walkway: [[337, 230], [353, 223], [557, 337], [547, 353]],
      rimEast: [[533, 720], [587, 704], [707, 668], [713, 677], [707, 684], [600, 716], [567, 725], [533, 734]],
      deck: [[985, 600], [1040, 555], [1150, 545], [1260, 560], [1312, 600], [1270, 652], [1150, 678], [1030, 650]],
    },
    nodes: {
      deck: [1050, 590], stair: [1040, 545], cooling: [1010, 505], coolingWest: [762, 454], se: [715, 420], platform: [607, 365], nw1: [550, 336], walkway: [440, 281], nw2: [352, 230], servers: [342, 186],
      ne1: [660, 335], ne2: [750, 268], ne3: [822, 238], ne4: [785, 190], ne5: [815, 165], signal: [850, 188], sw1: [555, 372], sw2: [420, 425], sw3: [400, 420], sw4: [455, 490], fabrication: [470, 515],
      ladder: [535, 540], rim: [573, 600], rimCorner: [704, 673], rimFront: [620, 704],
    },
    edges: way('deck stair cooling coolingWest se platform nw1 walkway nw2 servers', 'platform ne1 ne2 ne3 ne4 ne5 signal', 'platform sw1 sw2 sw3 sw4 fabrication ladder rim rimCorner rimFront'),
  },
  ruin: {
    floors: {
      observatory: [[245, 145], [385, 128], [470, 190], [425, 217], [318, 240], [225, 197]],
      observatorySteps: [[370, 235], [425, 220], [447, 262], [385, 277]],
      theatre: [[150, 405], [175, 370], [250, 358], [325, 366], [367, 400], [345, 430], [285, 454], [200, 450], [165, 430]],
      road: [[40, 707], [150, 620], [280, 540], [393, 477], [480, 440], [573, 417], [680, 383], [740, 350], [840, 287], [887, 257], [953, 220], [987, 247], [907, 293], [833, 347], [770, 393], [700, 429], [573, 461], [487, 488], [333, 565], [243, 635], [67, 740]],
      beacon: [[1000, 207], [1040, 172], [1070, 163], [1237, 178], [1247, 202], [1130, 245]],
      extractor: [[955, 420], [1055, 385], [1215, 402], [1232, 430], [1165, 464], [1080, 500], [962, 474]],
      colonnade: [[610, 187], [625, 160], [880, 105], [930, 135], [900, 157], [780, 187], [715, 207], [640, 192]],
      cistern: [[545, 612], [590, 600], [655, 625], [735, 600], [775, 608], [768, 650], [690, 687], [600, 687], [550, 662]],
      cisternSteps: [[505, 515], [580, 480], [620, 560], [575, 582], [530, 577]],
      eastSteps: [[755, 545], [800, 535], [815, 590], [760, 602], [740, 580]],
      terrace: [[625, 480], [760, 480], [772, 514], [615, 514]],
      field: [[940, 650], [1060, 580], [1200, 575], [1310, 605], [1200, 706], [1040, 692]],
    },
    nodes: {
      field: [1005, 635], sand1: [965, 565], sand2: [1000, 505], extractor: [1005, 468], sand3: [930, 520], sand4: [800, 440], road1: [730, 385], road2: [880, 285], road0: [645, 425], road3: [470, 470],
      observatorySteps: [405, 255], observatory: [400, 212], sand5: [450, 320], sand6: [455, 410], theatre: [320, 425], theatreSteps: [345, 460], colonnade: [820, 165], colonnadeSteps: [835, 195], sand7: [880, 240], beacon: [1055, 212], beaconSteps: [1035, 245], sand8: [960, 255],
      brink: [540, 462], cisternSteps: [550, 520], landing: [545, 577], cistern: [560, 625], cisternEast: [745, 625], eastSteps: [775, 575], brink2: [612, 446], terrace: [640, 500],
    },
    edges: way('field sand1 sand2 extractor', 'sand1 sand3 sand4 road1 road2', 'road1 road0 road3', 'road3 sand6 sand5 observatorySteps observatory', 'road3 theatreSteps theatre', 'road2 sand7 colonnadeSteps colonnade', 'road2 sand8 beaconSteps beacon', 'road0 brink cisternSteps landing cistern cisternEast eastSteps', 'road3 brink', 'road0 brink2 terrace'),
  },
  ice: {
    floors: {
      wreck: [[268, 235], [330, 200], [480, 190], [562, 232], [482, 280], [405, 302], [345, 302], [290, 272]],
      vehicles: [[118, 500], [180, 468], [270, 443], [320, 430], [442, 480], [400, 512], [265, 564], [165, 547]],
      radar: [[733, 180], [770, 145], [960, 145], [1002, 185], [960, 224], [780, 224]],
      drill: [[1000, 545], [1060, 498], [1190, 498], [1257, 520], [1250, 570], [1190, 612], [1060, 607]],
      ring: [[573, 350], [600, 325], [690, 325], [727, 350], [715, 382], [650, 397], [590, 387]],
      runway: [[130, 700], [1160, 193], [1222, 225], [240, 747]],
      poolWest: [[500, 640], [555, 612], [562, 622], [545, 655], [524, 660], [524, 700], [560, 706], [600, 716], [560, 720], [503, 707]],
      pool: [[555, 610], [600, 588], [700, 588], [758, 640], [757, 700], [715, 704], [715, 660], [690, 625], [650, 618], [585, 616]],
      square: [[1163, 200], [1240, 153], [1322, 180], [1245, 227]],
    },
    nodes: {
      square: [1205, 206], runway1: [1150, 225], runway2: [900, 360], runway3: [720, 455], runway4: [640, 495], runway5: [440, 595], radar: [862, 218], gate: [862, 250], track: [865, 300], ring: [650, 385], ringSteps: [655, 405], track2: [690, 440],
      wreck: [480, 270], track3: [500, 300], track4: [530, 370], track5: [560, 440], vehicles: [310, 540], barrier: [330, 575], drill: [1015, 540], bridgeEast: [950, 525], bridgeWest: [790, 480], shoulder: [740, 470], pool: [580, 611], poolWest: [540, 628], snow: [560, 580], snow2: [600, 530],
    },
    edges: way('square runway1 runway2 runway3 runway4 runway5', 'runway2 track gate radar', 'runway3 track2 ringSteps ring', 'runway4 track5 track4 track3 wreck', 'runway5 barrier vehicles', 'runway3 shoulder bridgeWest bridgeEast drill', 'runway4 snow2 snow pool poolWest'),
  },
};

const inside = (x: number, y: number, poly: readonly Px[]): boolean => {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
};

/** The floor a spot (fractions of the plate) is on, or null when it is on none. */
export function floorAt(plateId: string, at: At): string | null {
  const g = GROUND[plateId];
  return g ? Object.keys(g.floors).find((id) => inside(at.x * W, at.y * H, g.floors[id])) ?? null : null;
}

/** The nearest place a person can stand: the spot itself when it is on a floor, else just inside the closest edge. */
export function onGround(plateId: string, at: At): At {
  const g = GROUND[plateId];
  if (!g || floorAt(plateId, at)) return at;
  const x = at.x * W;
  const y = at.y * H;
  let best: { d: number; x: number; y: number } | null = null;
  for (const poly of Object.values(g.floors)) {
    const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length;
    const cy = poly.reduce((s, p) => s + p[1], 0) / poly.length;
    poly.forEach(([ax, ay], i) => {
      const [bx, by] = poly[(i + 1) % poly.length];
      const t = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
      const px = ax + t * (bx - ax);
      const py = ay + t * (by - ay);
      const d = Math.hypot(px - x, py - y);
      if (best && d >= best.d) return;
      // A step in from the edge, towards the middle; on a bent floor, as far as it takes to be on it.
      for (const step of [0.08, 0.16, 0.03, 0.3, 0.5]) {
        const qx = px + (cx - px) * step;
        const qy = py + (cy - py) * step;
        if (inside(qx, qy, poly)) { best = { d, x: qx, y: qy }; break; }
      }
    });
  }
  const b = best as { x: number; y: number } | null;
  return b ? { x: b.x / W, y: b.y / H } : at;
}

/** The way from one spot to another: every point to walk to in turn, the last one being `to`. */
export function routeBetween(plateId: string, from: At, to: At): At[] {
  const g = GROUND[plateId];
  if (!g) return [to];
  const a = floorAt(plateId, from);
  const b = floorAt(plateId, to);
  if (a !== null && a === b) return [to];
  const near = (at: At, floor: string | null): string => {
    const all = Object.keys(g.nodes);
    const own = floor === null ? [] : all.filter((n) => inside(g.nodes[n][0], g.nodes[n][1], g.floors[floor]));
    const d = (n: string) => Math.hypot(g.nodes[n][0] - at.x * W, g.nodes[n][1] - at.y * H);
    return (own.length > 0 ? own : all).reduce((x, n) => (d(n) < d(x) ? n : x));
  };
  const start = near(from, a);
  const end = near(to, b);
  // Dijkstra over a few dozen points.
  const dist = new Map<string, number>([[start, 0]]);
  const prev = new Map<string, string>();
  const open = new Set([start]);
  while (open.size > 0) {
    const n = [...open].reduce((x, y) => (dist.get(y)! < dist.get(x)! ? y : x));
    open.delete(n);
    if (n === end) break;
    for (const [p, q] of g.edges) {
      const m = p === n ? q : q === n ? p : null;
      if (m === null) continue;
      const d = dist.get(n)! + Math.hypot(g.nodes[m][0] - g.nodes[n][0], g.nodes[m][1] - g.nodes[n][1]);
      if (d < (dist.get(m) ?? Infinity)) { dist.set(m, d); prev.set(m, n); open.add(m); }
    }
  }
  if (!dist.has(end)) return [to];
  const names = [end];
  while (names[0] !== start) names.unshift(prev.get(names[0])!);
  return [...names.map((n) => ({ x: g.nodes[n][0] / W, y: g.nodes[n][1] / H })), to];
}
