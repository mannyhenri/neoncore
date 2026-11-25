/**
 * AC-5 — every lens is selectable and changes the map: chosen from the Lens selector, it recolours
 * the stars by its metric (highest value → the scale's top colour, lowest → its bottom colour),
 * shows its legend and its ranked list (highest first), and leaves every star where it was.
 * Hidden coupling draws arcs between exactly the hidden-coupled pairs; ownership gives each main
 * author a colour. Scales are readable by colour-blind people (contract.ts).
 */
import { test, expect } from '@playwright/test';
import { buildPayload, expectedTs, nextFrames, openAtlas, positions, probe, sorted } from './ui.ts';
import type { StarmapFile, StarmapPayload } from './contract.ts';

const LENSES = ['complexity', 'churn', 'hotspots', 'ownership', 'age', 'coupling'] as const;
const CATEGORICAL = new Set([
  '#000000', '#e69f00', '#56b4e9', '#009e73', '#f0e442', '#0072b2', '#d55e00', '#cc79a7', '#999999', // Okabe–Ito
  '#4477aa', '#ee6677', '#228833', '#ccbb44', '#66ccee', '#aa3377', '#bbbbbb', // Tol bright
  '#cc6677', '#332288', '#ddcc77', '#117733', '#88ccee', '#882255', '#44aa99', '#999933', '#aa4499', '#dddddd', // Tol muted
]);
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const luminance = (hex: string) => {
  const [r, g, b] = rgb(hex).map((c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

function valueOf(lens: string, p: StarmapPayload): (f: StarmapFile) => number | null {
  const hot = new Map(p.hotspots.map((h) => [h.file, h.score]));
  const pairs = p.coupling.filter((c) => c.hidden);
  switch (lens) {
    case 'complexity': return (f) => f.complexity;
    case 'churn': return (f) => f.commits;
    case 'hotspots': return (f) => hot.get(f.path) ?? 0;
    case 'age': return (f) => (f.lastChanged == null ? null : -f.lastChanged);
    case 'coupling': return (f) => pairs.filter((c) => c.a === f.path || c.b === f.path).length;
    case 'ownership': return (f) => f.mainAuthorShare;
    default: throw new Error(lens);
  }
}

test('AC-5: every lens recolours the map, with legend and ranked list, and moves nothing', async ({ page }) => {
  const built = buildPayload('fixture');
  const { payload } = built;
  const planted = expectedTs();
  await openAtlas(page, built);

  const registry = await probe(page, (a) => a.lenses());
  for (const id of ['structure', ...LENSES]) expect(registry.map((l) => l.id), `lens ${id} is not in the registry`).toContain(id);
  const select = page.getByLabel('Lens', { exact: true });
  const options = await select.locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  for (const id of ['structure', ...LENSES]) expect(options, `lens ${id} cannot be chosen`).toContain(id);

  await select.selectOption('structure');
  await nextFrames(page);
  const home = await positions(page);
  const plain = await probe(page, (a) => a.scene().stars.map((s) => [s.id, s.color, s.brightness]));

  for (const id of LENSES) {
    await select.selectOption(id);
    await page.waitForFunction((l) => window.__neoncoreAtlas!.lens === l, id);
    await nextFrames(page);
    const lens = registry.find((l) => l.id === id)!;
    const stars = await probe(page, (a) => a.scene().stars);
    const byId = new Map(stars.map((s) => [s.id, s]));

    expect(await positions(page), `${id}: a star moved`).toEqual(home);
    expect(stars.some((s) => { const p = plain.find((x) => x[0] === s.id)!; return p[1] !== s.color || p[2] !== s.brightness; }), `${id}: the map did not change`).toBe(true);

    // Legend and ranked list.
    await expect(page.getByTestId('atlas-legend'), `${id}: legend`).toContainText(lens.label);
    const ranked = await page.getByTestId('atlas-ranked').locator('li').evaluateAll((li) => li.map((e) => e.getAttribute('data-id')));
    expect(ranked.length, `${id}: ranked list`).toBeGreaterThan(0);
    expect(ranked.length).toBeLessThanOrEqual(10);
    const value = valueOf(id, payload);
    const scored = payload.files.map((f) => [f.path, value(f)] as const).filter((x) => x[1] != null) as [string, number][];
    const max = Math.max(...scored.map((x) => x[1])); const min = Math.min(...scored.map((x) => x[1]));
    expect(scored.filter((x) => x[1] === max).map((x) => x[0]), `${id}: ranked first is ${ranked[0]}`).toContain(ranked[0]);

    if (id === 'ownership') {
      expect(lens.kind).toBe('categorical');
      for (const c of lens.scale) expect(CATEGORICAL.has(c), `ownership colour ${c} is not from a colour-blind-safe set`).toBe(true);
      for (const s of stars) expect(lens.scale, `${s.id} is drawn in ${s.color}, not an author colour`).toContain(s.color);
      const colourOf = new Map<string, string>();
      for (const f of payload.files.filter((x) => x.mainAuthor)) {
        const c = byId.get(f.path)!.color;
        if (colourOf.has(f.mainAuthor!)) expect(c, `${f.path}: same author, another colour`).toBe(colourOf.get(f.mainAuthor!));
        else colourOf.set(f.mainAuthor!, c);
      }
      expect(colourOf.size).toBeGreaterThanOrEqual(2);
      expect(new Set(colourOf.values()).size, 'different authors share a colour').toBe(colourOf.size);
      for (const a of payload.files) for (const b of payload.files) if (a.mainAuthorShare > b.mainAuthorShare) expect(byId.get(a.path)!.brightness, `${a.path} not brighter than ${b.path}`).toBeGreaterThanOrEqual(byId.get(b.path)!.brightness);
      continue;
    }

    expect(lens.kind).toBe('ordered');
    expect(lens.scale.length).toBeGreaterThanOrEqual(3);
    const lum = lens.scale.map(luminance);
    const up = lum.every((l, i) => i === 0 || l > lum[i - 1]); const down = lum.every((l, i) => i === 0 || l < lum[i - 1]);
    expect(up || down, `${id}: scale ${lens.scale.join(' ')} is not ordered by lightness`).toBe(true);
    expect(max).toBeGreaterThan(min);
    for (const [f, v] of scored) {
      if (v === max) expect(byId.get(f)!.color, `${id}: ${f} has the highest value but not the top colour`).toBe(lens.scale.at(-1));
      if (v === min) expect(byId.get(f)!.color, `${id}: ${f} has the lowest value but not the bottom colour`).toBe(lens.scale[0]);
    }

    if (id === 'hotspots') {
      expect(ranked[0], 'the planted hotspot is not ranked first').toBe(planted.hotspot);
      const [r, g, b] = rgb(byId.get(planted.hotspot)!.color);
      expect(r >= 150 && r > 1.8 * g && r > 1.8 * b, `the hottest file is drawn in ${byId.get(planted.hotspot)!.color}, not red`).toBe(true);
    }
    const arcs = await probe(page, (a) => a.scene().arcs);
    const key = (x: { a: string; b: string }) => sorted([x.a, x.b]).join(' ');
    if (id === 'coupling') {
      expect(sorted(new Set(arcs.map(key))), 'arcs = exactly the hidden pairs').toEqual(sorted(payload.coupling.filter((c) => c.hidden).map(key)));
      expect(arcs.map(key)).toContain(sorted(planted.coupledPair).join(' '));
    } else {
      expect(arcs, `${id}: coupling arcs drawn by another lens`).toEqual([]);
    }
  }
});
