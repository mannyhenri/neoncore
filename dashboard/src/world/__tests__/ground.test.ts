/**
 * EVERYONE STANDS ON A FLOOR AND WALKS ON A WAY. The owner, 24 Dec 2026: "we need to make sure the
 * characters land properly in the appropriate places I just refreshed and they're not". Set-based:
 * every map × every spot, every spill-over place, every drop, and every leg of every walk.
 */
import { describe, it, expect } from 'vitest';
import { PLATES, spotsFor } from '../sites';
import { GROUND, floorAt, onGround, routeBetween } from '../ground';
import { spotsKey } from '../customSpots';

const W = 1344;
const H = 752;
const EACH = PLATES.map((plate) => ({ name: plate.id, plate }));

describe('the ground', () => {
  it.each(EACH)('$name: every spot anyone is placed on is on a floor', ({ plate }) => {
    const off = [...plate.sites, ...plate.meet, ...plate.rest, { id: 'entry', ...plate.entry }].filter((s) => floorAt(plate.id, s) === null).map((s) => s.id);
    expect(off).toEqual([]);
  });

  it.each(EACH)('$name: agents beside a taken spot stand on a floor too, apart from each other — up to four at every single spot', ({ plate }) => {
    const bad: string[] = [];
    for (const site of plate.sites) {
      const spots = [...spotsFor(new Map(Array.from({ length: 4 }, (_, i) => [`a${i}`, i])), { ...plate, sites: [site], crowdOf: plate.sites }).values()];
      spots.forEach((s, i) => {
        if (floorAt(plate.id, s) === null) bad.push(`${site.id} #${i} is off the floor`);
        spots.slice(0, i).forEach((o, j) => { if (Math.hypot((s.x - o.x) * W, (s.y - o.y) * H) < 20) bad.push(`${site.id} #${i} is on top of #${j}`); });
      });
    }
    expect(bad).toEqual([]);
  });

  it.each(EACH)('$name: two agents at every building of a pod: nobody stands behind a project sign or in front of its name', ({ plate }) => {
    const bad: string[] = [];
    for (const d of plate.districts.filter((x) => x.x !== undefined)) {
      const sites = plate.sites.filter((s) => s.district === d.id);
      const spots = [...spotsFor(new Map(Array.from({ length: sites.length * 2 }, (_, i) => [`a${i}`, i])), { ...plate, sites, crowdOf: plate.sites }).entries()].slice(sites.length);
      const sign = plate.props[d.id].sign;
      for (const [key, s] of spots) {
        const dx = (s.x - sign.x) * W;
        const dy = (s.y - sign.y) * H;
        if (dx > -52 && dx < 64 && dy > -76 && dy < 12) bad.push(`${d.id} ${key} (${s.siteId})`);
      }
    }
    expect(bad).toEqual([]);
  });

  it.each(EACH)('$name: an agent dropped anywhere on the map lands on a floor; one dropped on a floor stays exactly there', ({ plate }) => {
    const off: string[] = [];
    for (let x = 0.02; x <= 0.98; x += 0.04) for (let y = 0.12; y <= 0.98; y += 0.04) {
      const at = onGround(plate.id, { x, y });
      if (floorAt(plate.id, at) === null) off.push(`${x.toFixed(2)},${y.toFixed(2)}`);
      if (floorAt(plate.id, { x, y }) !== null) expect(at).toEqual({ x, y });
    }
    expect(off).toEqual([]);
  });

  it.each(EACH)('$name: every walk follows the ways: each leg is a road, stair or bridge of the map, or stays on one floor', ({ plate }) => {
    const g = GROUND[plate.id];
    const node = new Map(Object.entries(g.nodes).map(([id, [x, y]]) => [`${(x / W).toFixed(5)},${(y / H).toFixed(5)}`, id]));
    const at = (p: { x: number; y: number }) => node.get(`${p.x.toFixed(5)},${p.y.toFixed(5)}`);
    const linked = (a?: string, b?: string) => a !== undefined && b !== undefined && g.edges.some(([p, q]) => (p === a && q === b) || (p === b && q === a));
    const all = [{ id: 'entry', ...plate.entry }, ...plate.sites, ...plate.rest, ...plate.meet];
    const bad = new Set<string>();
    for (const a of all) for (const b of all) {
      if (a === b) continue;
      let from = { x: a.x, y: a.y };
      const legs = routeBetween(plate.id, from, b);
      expect(legs[legs.length - 1]).toMatchObject({ x: b.x, y: b.y });
      for (const to of legs) {
        if (!linked(at(from), at(to))) {
          const f = floorAt(plate.id, from);
          if (f === null || f !== floorAt(plate.id, to)) bad.add(`${a.id} → ${b.id}: a leg leaves the ways`);
        }
        from = { x: to.x, y: to.y };
      }
    }
    expect([...bad]).toEqual([]);
  });

  it('a spot dragged on one drawing of a map is not used on another: the saved positions belong to the layout', () => {
    const keys = PLATES.map((p) => spotsKey(p));
    expect(new Set(keys).size).toBe(PLATES.length);
    for (const plate of PLATES) {
      // The key the first outpost was saved under, before the maps were redrawn.
      expect(spotsKey(plate)).not.toBe(`neoncore.world.spots.${plate.id}`);
      const redrawn = { ...plate, districts: plate.districts.map((d) => (d.x === undefined ? d : { ...d, x: d.x + 0.1 })) };
      expect(spotsKey(redrawn)).not.toBe(spotsKey(plate));
    }
  });
});
