/**
 * AC-9 — both themes draw the same map in their own style: sci-fi as a starmap on a dark ground,
 * fantasy as a realm atlas on a light parchment ground drawn with the person's realm-atlas sheet,
 * folders labelled as kingdoms. In both: every file at the same (x, y), every lens changes the map,
 * and at fit-to-view and at file zoom the picture is not blank and no labels overlap.
 */
import { test, expect, type Page } from '@playwright/test';
import { buildPayload, canvasBox, nextFrames, openAtlas, overlaps, pixels, positions, probe, type Built } from './ui.ts';

const LENSES = ['complexity', 'churn', 'hotspots', 'ownership', 'age', 'coupling'];

async function checkTheme(page: Page, built: Built, theme: 'scifi' | 'fantasy') {
  await openAtlas(page, built, { theme });
  expect(await probe(page, (a) => a.style), `${theme}: style`).toBe(theme === 'scifi' ? 'starmap' : 'realm');
  expect(await probe(page, (a) => a.gl)).toMatch(/^webgl2?$/);
  await page.evaluate(() => window.__neoncoreAtlas!.fit());
  await nextFrames(page);
  const home = await positions(page);

  // Every lens changes the map in this theme too.
  const select = page.getByLabel('Lens', { exact: true });
  await select.selectOption('structure');
  await nextFrames(page);
  const plain = JSON.stringify(await probe(page, (a) => a.scene().stars.map((s) => [s.id, s.color, s.brightness])));
  for (const id of LENSES) {
    await select.selectOption(id);
    await page.waitForFunction((l) => window.__neoncoreAtlas!.lens === l, id);
    await nextFrames(page);
    expect(JSON.stringify(await probe(page, (a) => a.scene().stars.map((s) => [s.id, s.color, s.brightness]))), `${theme}: lens ${id} did not change the map`).not.toBe(plain);
    expect(await positions(page), `${theme}: lens ${id} moved a star`).toEqual(home);
  }
  await select.selectOption('structure');

  // The picture: ground, not blank, labels readable — at fit-to-view and zoomed on a file.
  const box = await canvasBox(page);
  const folders = [...new Set(built.payload.systems.map((s) => s.path.split('/').at(-1)!))];
  for (const view of ['fit', 'file'] as const) {
    await page.evaluate((v) => { const a = window.__neoncoreAtlas!; if (v === 'fit') a.fit(); else a.focus('src/report.ts', a.planetZoom * 2); }, view);
    await nextFrames(page, 5);
    const whole = await pixels(page, box);
    expect(whole.std, `${theme} ${view}: the map is blank`).toBeGreaterThan(0.02);
    const corner = await pixels(page, { x: box.x + 2, y: box.y + 2, width: 24, height: 24 });
    if (theme === 'scifi') expect(corner.mean, `${theme}: the ground is not dark space`).toBeLessThan(0.25);
    else expect(corner.mean, `${theme}: the ground is not parchment`).toBeGreaterThan(0.5);
    const labels = await probe(page, (a) => a.scene().labels);
    expect(labels.length, `${theme} ${view}: no labels`).toBeGreaterThan(0);
    expect(overlaps(labels), `${theme} ${view}: overlapping labels`).toEqual([]);
    for (const l of labels) {
      expect(l.text.trim(), `${theme} ${view}: an empty label`).not.toBe('');
      expect(l.x >= 0 && l.y >= 0 && l.x + l.w <= box.width + 0.5 && l.y + l.h <= box.height + 0.5, `${theme} ${view}: "${l.text}" is outside the map`).toBe(true);
    }
    if (view === 'fit') for (const f of folders) expect(labels.map((l) => l.text), `${theme}: folder ${f} is not labelled`).toContain(f);
  }

  if (theme === 'fantasy') {
    const art = await probe(page, (a) => a.art());
    expect(art.length, 'the realm atlas draws with no art').toBeGreaterThan(0);
    for (const url of art) {
      const res = await page.evaluate(async (u) => { const r = await fetch(u); return { ok: r.ok, type: r.headers.get('content-type') ?? '' }; }, url);
      expect(res.ok, `${url} does not load`).toBe(true);
      expect(res.type, `${url} is not an image`).toMatch(/^image\//);
    }
  }
  return home;
}

test('AC-9: the sci-fi starmap and the fantasy realm atlas draw the same map', async ({ browser }) => {
  const built = buildPayload('fixture');
  const positionsBy: Record<string, Record<string, number[]>> = {};
  for (const theme of ['scifi', 'fantasy'] as const) {
    const { baseURL, viewport } = test.info().project.use;
    const context = await browser.newContext({ baseURL, viewport });
    const page = await context.newPage();
    try { positionsBy[theme] = await checkTheme(page, built, theme); } finally { await context.close(); }
  }
  expect(positionsBy.fantasy, 'the two themes place the stars differently').toEqual(positionsBy.scifi);
  for (const f of built.payload.files) expect(positionsBy.scifi[f.path]).toEqual([f.x, f.y]);
});
