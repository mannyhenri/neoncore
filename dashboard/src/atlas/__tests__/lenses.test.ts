/**
 * CodeAtlas 2, T8 — the lens registry (docs/codeatlas-starmap/plan.md), SET-BASED over LENSES:
 *   registry   structure, complexity, churn, hotspots, ownership, age, coupling — each in its own file
 *   ordered    ≥ 3 stops, luminance strictly monotonic (readable without hue); the highest-value file
 *              gets the last stop EXACTLY, the lowest the first; values in between are in between
 *   hotspots   the scale ends in red
 *   ownership  one colour per main author from Okabe–Ito (+ grey for the rest), brightness follows the share
 *   ranked     at most 10, highest value first, only files that have a value
 *   coupling   arcs = exactly the hidden pairs; no other lens draws arcs
 *   structure  one plain colour, no ranking
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { StarmapPayload } from '@neoncore/client';
import { LENSES, lensById } from '../lenses';
import { OKABE_ITO, OTHER_AUTHOR } from '../lenses/palettes';
import { STARMAP } from '../style';

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const lum = (hex: string) => { const [r, g, b] = rgb(hex).map((c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };

const f = (path: string, o: Partial<StarmapPayload['files'][number]>) => ({ path, language: 'ts', loc: 10, complexity: 1, commits: 1, authors: 1, mainAuthor: 'a@t', mainAuthorShare: 1, firstSeen: 1, lastChanged: 2, fanIn: 0, fanOut: 0, x: 0, y: 0, r: 2, ...o });
const P: StarmapPayload = {
  mapId: 'm', builtFrom: { commit: 'c' },
  files: [
    f('a.ts', { complexity: 30, commits: 2, lastChanged: 100, mainAuthor: 'a@t', mainAuthorShare: 0.5 }),
    f('b.ts', { complexity: 1, commits: 9, lastChanged: 900, mainAuthor: 'b@t', mainAuthorShare: 1 }),
    f('c.ts', { complexity: 10, commits: 5, lastChanged: 500, mainAuthor: 'a@t', mainAuthorShare: 0.75 }),
    f('d.ts', { complexity: 4, commits: 1, lastChanged: null, mainAuthor: null, mainAuthorShare: 0 }),
  ],
  systems: [], symbols: [], edges: [], unresolvedEdges: 0, cycles: [],
  hotspots: [{ file: 'a.ts', score: 60 }, { file: 'b.ts', score: 9 }, { file: 'c.ts', score: 50 }],
  coupling: [{ a: 'a.ts', b: 'c.ts', together: 4, support: 1, hidden: true }],
};
const ORDERED_IDS = ['complexity', 'churn', 'hotspots', 'age', 'coupling'];

describe('the lens registry', () => {
  it('has the seven lenses, structure first, each defined in its own file', () => {
    expect(LENSES.map((l) => l.id)).toEqual(['structure', 'complexity', 'churn', 'hotspots', 'ownership', 'age', 'coupling']);
    const dir = path.resolve(__dirname, '..', 'lenses');
    for (const l of LENSES) expect(fs.existsSync(path.join(dir, `${l.id}.ts`)), `${l.id}.ts`).toBe(true);
    for (const l of LENSES) expect(l.label.trim()).not.toBe('');
  });

  it.each(ORDERED_IDS.map((id) => ({ id })))('$id: ordered, readable scale; ends map exactly; ranked highest first', ({ id }) => {
    const lens = lensById(id);
    expect(lens.kind).toBe('ordered');
    expect(lens.scale.length).toBeGreaterThanOrEqual(3);
    const L = lens.scale.map(lum);
    expect(L.every((v, i) => i === 0 || v > L[i - 1]) || L.every((v, i) => i === 0 || v < L[i - 1])).toBe(true);
    const vals = P.files.map((x) => [x.path, lens.value(x, P)] as const).filter((x) => x[1] != null) as [string, number][];
    const max = Math.max(...vals.map((v) => v[1])); const min = Math.min(...vals.map((v) => v[1]));
    const out = lens.colours(P, STARMAP);
    vals.forEach(([p, v]) => {
      const c = out.colours[P.files.findIndex((x) => x.path === p)];
      expect(c).toMatch(/^#[0-9a-f]{6}$/);
      if (v === max) expect(c, `${id}: ${p} top`).toBe(lens.scale.at(-1));
      if (v === min) expect(c, `${id}: ${p} bottom`).toBe(lens.scale[0]);
    });
    const ranked = lens.ranked(P);
    expect(ranked.length).toBeLessThanOrEqual(10);
    expect(ranked.map((r) => r.value)).toEqual([...ranked.map((r) => r.value)].sort((a, b) => b - a));
    expect(ranked[0].value).toBe(max);
    expect(ranked.every((r) => vals.some(([p]) => p === r.id))).toBe(true);
  });

  it('age: older is higher; a file with no history has no value', () => {
    const age = lensById('age');
    expect(age.ranked(P)[0].id).toBe('a.ts');
    expect(age.value(P.files[3], P)).toBeNull();
  });

  it('hotspots: the scale ends in red, and the hottest file is drawn in it', () => {
    const lens = lensById('hotspots');
    const [r, g, b] = rgb(lens.scale.at(-1)!);
    expect(r >= 150 && r > 1.8 * g && r > 1.8 * b).toBe(true);
    expect(lens.ranked(P)[0].id).toBe('a.ts');
    expect(lens.colours(P, STARMAP).colours[0]).toBe(lens.scale.at(-1));
  });

  it('ownership: a colour per author from Okabe–Ito, grey for no author, brightness follows the share', () => {
    const lens = lensById('ownership');
    expect(lens.kind).toBe('categorical');
    for (const c of lens.scale) expect([...OKABE_ITO, OTHER_AUTHOR]).toContain(c);
    const { colours, brightness } = lens.colours(P, STARMAP);
    expect(colours[0]).toBe(colours[2]);             // a@t twice
    expect(colours[1]).not.toBe(colours[0]);         // b@t
    expect(colours[3]).toBe(OTHER_AUTHOR);           // no author
    expect(brightness[1]).toBeGreaterThan(brightness[2]);
    expect(brightness[2]).toBeGreaterThan(brightness[0]);
    expect(lens.ranked(P)[0].id).toBe('b.ts');
  });

  it('coupling draws arcs between exactly the hidden pairs; no other lens draws arcs', () => {
    for (const l of LENSES) expect(l.arcs(P), l.id).toEqual(l.id === 'coupling' ? [{ a: 'a.ts', b: 'c.ts' }] : []);
  });

  it('structure: one plain colour and no ranking', () => {
    const s = lensById('structure');
    const { colours } = s.colours(P, STARMAP);
    expect(new Set(colours)).toEqual(new Set([STARMAP.star]));
    expect(s.ranked(P)).toEqual([]);
  });
});
