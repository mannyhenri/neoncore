/**
 * AC-7 — search and the cycles toggle. Typing "hot" lists every file whose path, and every symbol
 * whose name, contains "hot" (any case), and nothing else; choosing a result centres the map on it
 * and selects it. The Cycles toggle highlights exactly the files of the planted cycle and the
 * hyperlanes between them; turning it off clears the highlight.
 */
import { test, expect } from '@playwright/test';
import { buildPayload, canvasBox, expectedTs, field, fileLinks, inspector, nextFrames, openAtlas, probe, sorted } from './ui.ts';

test('AC-7: search by name finds and selects; the Cycles toggle highlights the planted cycle', async ({ page }) => {
  const built = buildPayload('search');
  const { payload } = built;
  await openAtlas(page, built);

  const want = sorted([
    ...payload.files.filter((f) => f.path.toLowerCase().includes('hot')).map((f) => f.path),
    ...payload.symbols.filter((s) => s.name.toLowerCase().includes('hot')).map((s) => s.id),
  ]);
  expect(want).toEqual(sorted(['src/hotel.ts', 'src/util/shotgun.ts', 'src/hotel.ts#HotelRoom', 'src/hotel.ts#HotelRoom.rate', 'src/thermal.ts#hotSpotCount']));

  const box = page.getByRole('searchbox', { name: /search/i });
  await box.fill('hot');
  const results = page.getByTestId('atlas-search-results');
  await expect.poll(async () => sorted(await results.locator('[data-id]').evaluateAll((es) => es.map((e) => e.getAttribute('data-id')!)))).toEqual(want);

  // Choosing a result flies to it and selects it.
  const pick = 'src/thermal.ts#hotSpotCount';
  await results.locator(`[data-id="${pick}"]`).click();
  await nextFrames(page, 30);
  expect(await probe(page, (a) => a.selected)).toBe(pick);
  await expect(field(inspector(page), 'Name')).toHaveText('hotSpotCount');
  const c = await canvasBox(page);
  const offCentre = async () => {
    const at = await page.evaluate((id) => { const a = window.__neoncoreAtlas!; return a.screenOf(id) ?? a.screenOf(id.split('#')[0]); }, pick);
    if (!at) return Infinity;
    return Math.max(Math.abs(at.x - (c.x + c.width / 2)) / c.width, Math.abs(at.y - (c.y + c.height / 2)) / c.height);
  };
  await expect.poll(offCentre, { message: 'the map did not centre on the chosen result', timeout: 5000 }).toBeLessThanOrEqual(0.1);

  const pickFile = 'src/util/shotgun.ts';
  await box.fill('hot');
  await results.locator(`[data-id="${pickFile}"]`).click();
  await nextFrames(page, 30);
  expect(await probe(page, (a) => a.selected)).toBe(pickFile);
  await expect(field(inspector(page), 'Path')).toHaveText(pickFile);

  // Cycles.
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__neoncoreAtlas!.fit());
  await nextFrames(page);
  const cycle = expectedTs().cycle;
  expect(payload.cycles.map((x) => sorted(x))).toEqual([sorted(cycle)]);
  const toggle = page.getByLabel(/cycles/i);
  await toggle.check();
  await nextFrames(page);
  expect(sorted(await probe(page, (a) => a.scene().highlighted))).toEqual(sorted(cycle));
  const inCycle = new Set(cycle);
  const wantLanes = sorted(new Set(cycle.flatMap((f) => [...fileLinks(payload, f).dependsOn].filter((t) => inCycle.has(t)).map((t) => `${f} -> ${t}`))));
  expect(wantLanes.length).toBeGreaterThanOrEqual(2);
  const lanes = await probe(page, (a) => a.scene().lanes);
  expect(sorted(new Set(lanes.map((l) => `${l.from} -> ${l.to}`)))).toEqual(wantLanes);

  await toggle.uncheck();
  await nextFrames(page);
  expect(await probe(page, (a) => a.scene().highlighted)).toEqual([]);
  expect(await probe(page, (a) => a.scene().lanes)).toEqual([]);
});
