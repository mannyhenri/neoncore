import { describe, it, expect } from 'vitest';
import { KIT } from '../kit';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { PLATES, placeCrew, assignSlots } from '../sites';
import type { WorldPlate } from '../sites';
import { floorAt } from '../ground';
import { CART_W, STATUE_W } from '../WorldScene';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Set-based over every plate and every crew size: nobody is ever drawn off the plate or on top of someone else. */
describe('world plates and placement', () => {
  it.each(PLATES.map((p) => ({ name: p.id, plate: p })))('$name: image exists, sites are on the plate and distinct', ({ plate }) => {
    expect(existsSync(resolve(HERE, '../../../public', plate.src.replace(/^\//, ''))), `${plate.src} is missing from public/`).toBe(true);
    expect(plate.width / plate.height).toBeGreaterThan(1);
    expect(plate.sites.length).toBeGreaterThanOrEqual(8);
    expect(new Set(plate.sites.map((s) => s.id)).size).toBe(plate.sites.length);
    for (const s of plate.sites) {
      expect(s.x, s.id).toBeGreaterThan(0.03); expect(s.x, s.id).toBeLessThan(0.97);
      expect(s.y, s.id).toBeGreaterThan(0.2); expect(s.y, s.id).toBeLessThan(0.95);
    }
  });

  it.each(PLATES.flatMap((plate) => [0, 1, plate.sites.length, plate.sites.length + 1, plate.sites.length * 3, 60].map((n) => ({ name: `${plate.id} × ${n}`, plate, n }))))(
    '$name crew: everyone placed, on the plate, no two in the same spot',
    ({ plate, n }) => {
      const keys = Array.from({ length: n }, (_, i) => `m:repo-${String(i).padStart(2, '0')}`);
      const placed = placeCrew(keys, plate);
      expect(placed.size).toBe(n);
      const spots = new Set<string>();
      for (const k of keys) {
        const p = placed.get(k)!;
        expect(p, k).toBeDefined();
        expect(p.x).toBeGreaterThanOrEqual(0.02); expect(p.x).toBeLessThanOrEqual(0.98);
        expect(p.y).toBeGreaterThanOrEqual(0.15); expect(p.y).toBeLessThanOrEqual(0.98);
        expect(plate.sites.some((s) => s.id === p.siteId)).toBe(true);
        spots.add(`${p.x.toFixed(4)},${p.y.toFixed(4)}`);
      }
      expect(spots.size, 'two crew members share a spot').toBe(n);
    },
  );

  it('placement is stable: the same keys always land on the same spots', () => {
    const keys = ['m:a', 'm:b', 'm:c'];
    expect([...placeCrew(keys, PLATES[0])]).toEqual([...placeCrew(keys, PLATES[0])]);
  });

  it.each(PLATES.map((p) => ({ name: p.id, plate: p })))('$name: has an entry point on the plate for agents walking in', ({ plate }) => {
    expect(plate.entry.x).toBeGreaterThan(0); expect(plate.entry.x).toBeLessThan(1);
    expect(plate.entry.y).toBeGreaterThan(0); expect(plate.entry.y).toBeLessThan(1);
  });

  /**
   * SITES ARE STICKY. An agent keeps its site for as long as it is on site, whoever else
   * arrives or leaves — otherwise one agent joining makes the whole crew walk to new spots.
   * Checked over a long random sequence of arrivals and departures, not one example.
   */
  it('an agent keeps its slot while others come and go; newcomers take the lowest free slot', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const pool = Array.from({ length: 30 }, (_, i) => `m:r${i}`);
    let present: string[] = [];
    let slots = new Map<string, number>();
    for (let step = 0; step < 300; step++) {
      present = pool.filter((k) => (present.includes(k) ? rnd() > 0.15 : rnd() > 0.8));
      const next = assignSlots(slots, present);
      expect(next.size).toBe(present.length);
      expect(new Set(next.values()).size, 'two agents share a slot').toBe(present.length);
      const used = new Set<number>();
      for (const k of present) {
        if (slots.has(k)) { expect(next.get(k), `${k} was moved`).toBe(slots.get(k)); used.add(slots.get(k)!); }
      }
      // Newcomers fill the lowest slots nobody who stayed is using.
      const fresh = present.filter((k) => !slots.has(k)).map((k) => next.get(k)!).sort((a, b) => a - b);
      const free: number[] = [];
      for (let i = 0; free.length < fresh.length; i++) if (!used.has(i)) free.push(i);
      expect(fresh).toEqual(free);
      slots = next;
    }
  });

  /**
   * "What happens if I have a dozen agents running?" — every site has to be far enough from
   * every other that two figures with their panels do not sit on top of each other, and the
   * plate has to seat a dozen without anyone doubling up. Set-based over every PAIR of sites.
   */
  it.each(PLATES.map((p) => ({ name: p.id, plate: p })))('$name: seats at least a dozen, and no two sites crowd each other', ({ plate }) => {
    expect(plate.sites.length).toBeGreaterThanOrEqual(12);
    const tooClose: string[] = [];
    for (let i = 0; i < plate.sites.length; i++) {
      for (let j = i + 1; j < plate.sites.length; j++) {
        const a = plate.sites[i];
        const b = plate.sites[j];
        // plate.spacing is the room one figure and its panel need on this plate.
        const gap = Math.hypot((a.x - b.x) / plate.spacing.x, (a.y - b.y) / plate.spacing.y);
        if (gap < 0.9) tooClose.push(`${a.id}/${b.id} (${gap.toFixed(2)})`);
      }
    }
    expect(tooClose).toEqual([]);
  });

  it.each(PLATES.map((p) => ({ name: p.id, plate: p })))('$name: ONE bench, by the pond, with two seats on it — and a fountain on the landing field', ({ plate }) => {
    const benches = plate.structures.filter((st) => /bench/.test(st.sprite));
    expect(benches.map((st) => st.id)).toEqual(['bench']);
    expect(plate.rest.map((r) => r.id)).toEqual(['bench-west', 'bench-east']);
    const bench = benches[0];
    for (const seat of plate.rest) {
      // On the bench: within its width, at its foot.
      expect(Math.abs(seat.x - bench.x), seat.id).toBeLessThan(bench.w / 2);
      expect(Math.abs(seat.y - bench.y), seat.id).toBeLessThan(0.02);
      // Clear of every work spot, so a seated agent's panel covers nobody at work.
      for (const site of plate.sites) {
        expect(Math.hypot((seat.x - site.x) / plate.spacing.x, (seat.y - site.y) / plate.spacing.y), `${seat.id}/${site.id}`).toBeGreaterThan(0.9);
      }
    }
    // North bank: above both of the pond's work spots.
    const banks = plate.sites.filter((x) => x.id === 'pond' || x.id === 'pond-east');
    expect(banks).toHaveLength(2);
    for (const bank of banks) expect(bench.y).toBeLessThan(bank.y);
    expect(plate.structures.filter((st) => st.sprite === 'fountain').map((st) => st.district)).toEqual(['field']);
    const pad = plate.structures.find((st) => st.sprite === 'pad')!;
    expect(plate.structures.find((st) => st.sprite === 'fountain')!.y, 'the fountain is at the bottom end of the field').toBeGreaterThan(pad.y);
  });

  it.each(PLATES.map((p) => ({ name: p.id, plate: p })))('$name: every pod has a spot for its signpost, its statue and its freight, clear of everything a person reads or clicks', ({ plate }) => {
    const pods = plate.districts.filter((d) => d.x !== undefined).map((d) => d.id);
    expect(Object.keys(plate.props).sort()).toEqual([...pods].sort());
    const crowded: string[] = [];
    const all = Object.entries(plate.props).flatMap(([d, p]) => [{ id: `sign:${d}`, ...p.sign }, { id: `statue:${d}`, ...p.statue }, { id: `freight:${d}`, ...p.freight }]);
    for (const prop of all) {
      expect(prop.x).toBeGreaterThan(0.02); expect(prop.x).toBeLessThan(0.98); expect(prop.y).toBeGreaterThan(0.15); expect(prop.y).toBeLessThan(0.98);
      for (const other of all) {
        if (other.id < prop.id && Math.hypot((prop.x - other.x) * plate.width, (prop.y - other.y) * plate.height) < 40) crowded.push(`${prop.id} on ${other.id}`);
      }
      for (const st of plate.structures.filter((q) => !q.painted)) {
        const h = st.w * plate.width * (KIT[st.sprite].h / KIT[st.sprite].w);
        const hit = Math.abs(prop.x - st.x) * plate.width < st.w * plate.width / 2 + 14 && (prop.y - st.y) * plate.height < 30 && (st.y - prop.y) * plate.height < h;
        if (hit && !st.flat) crowded.push(`${prop.id} on ${st.id}`);
      }
    }
    expect(crowded).toEqual([]);
  });

  // Everything below is in the art's own pixels, 1344 x 752. The three things of a pod: what it covers, from its foot up.
  const W = 1344; const H = 752;
  const box = (at: { x: number; y: number }, left: number, right: number, tall: number) => ({ x0: at.x * W - left, x1: at.x * W + right, y0: at.y * H - tall, y1: at.y * H });
  const across = (a: ReturnType<typeof box>, b: ReturnType<typeof box>) => Math.min(Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)), Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)));
  const podOf = (p: WorldPlate['props'][string]) => {
    const statue = (STATUE_W * W) / 2; const cart = (CART_W * W) / 2;
    return { row: box(p.sign, 56, 34, 34), mast: box(p.sign, 56, -23, 100), statue: box(p.statue, statue, statue, (statue * 2 * KIT.statue.h) / KIT.statue.w), freight: box(p.freight, cart, cart, (cart * 2 * KIT['cart-3'].h) / KIT['cart-3'].w) };
  };

  it.each(PLATES.map((p) => ({ name: p.id, plate: p })))('$name: the sign and its row, the statue and the freight stand WHOLLY on the floor of one yard — not on its wall, its stairs or the rock', ({ plate }) => {
    const off: string[] = [];
    for (const [d, p] of Object.entries(plate.props)) for (const [what, b] of Object.entries(podOf(p))) {
      const floors = [b.x0 + 2, (b.x0 + b.x1) / 2, b.x1 - 2].flatMap((x) => [b.y1, b.y1 - 6].map((y) => floorAt(plate.id, { x: x / W, y: y / H })));
      if (floors.includes(null) || new Set(floors).size !== 1) off.push(`${what}:${d}`);
    }
    expect(off).toEqual([]);
  });

  it.each(PLATES.map((p) => ({ name: p.id, plate: p })))('$name: nothing of a pod covers another thing of it, and an agent at work is not lost behind one', ({ plate }) => {
    const bad: string[] = [];
    for (const [d, p] of Object.entries(plate.props)) {
      const pod = podOf(p);
      for (const [a, b] of [['row', 'statue'], ['row', 'freight'], ['mast', 'statue'], ['mast', 'freight'], ['statue', 'freight']] as const) if (across(pod[a], pod[b]) > 2) bad.push(`${a} on ${b} in ${d}`);
      for (const s of [...plate.sites, ...plate.rest, ...plate.meet]) for (const what of ['row', 'statue', 'freight'] as const) {
        // Behind it by more than an elbow, or its feet: a person may stand beside and a little behind a thing.
        if (s.y * H < pod[what].y1 && across(box(s, 13, 13, 54), pod[what]) > 12) bad.push(`${s.id} behind ${what}:${d}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it.each(PLATES.map((p) => ({ name: p.id, plate: p })))('$name: every district has somewhere to work, and every placed thing names a real district', ({ plate }) => {
    const ids = plate.districts.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const thing of [...plate.sites, ...plate.rest, ...plate.structures]) {
      if (thing.district !== undefined) expect(ids, `${thing.id} is in an unknown district`).toContain(thing.district);
    }
    // The four project districts each seat at least two agents and hold at least one building.
    for (const d of ['nw', 'ne', 'sw', 'se']) {
      expect(ids).toContain(d);
      expect(plate.sites.filter((s) => s.district === d).length, `${d} sites`).toBeGreaterThanOrEqual(2);
      expect(plate.structures.filter((s) => s.district === d).length, `${d} buildings`).toBeGreaterThanOrEqual(1);
    }
    expect(plate.structures.filter((s) => s.sprite === 'pad').length, 'one landing pad — this machine (servers are not linked)').toBe(1);
    expect(plate.figureScale).toBeGreaterThan(0.3);
  });
});

