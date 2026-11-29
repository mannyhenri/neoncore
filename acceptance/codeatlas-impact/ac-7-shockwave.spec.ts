/**
 * AC-7 — select c() in the starmap and press Impact in the Inspector: b, a and main light up in
 * distance order (1, then 2, then 3 — each ring in a later frame than the one before, observed
 * frame by frame), d stays unlit; the impact panel shows the score with its band, one entry per
 * breakdown factor, the also-check files and the retest files with their reasons; clicking a listed
 * file selects its star. In the Impact tab, pasting the diff of c's edit gives the same lit stars
 * and the same lists.
 *
 *   npx playwright test -c acceptance/codeatlas-impact/playwright.config.ts ac-7
 */
import { test, expect, type Page } from '@playwright/test';
import { buildWorld, inspector, nextFrames, openImpactAtlas, probe, select, startWave, wave, type World } from './ui.ts';
import type { ImpactResult } from './helpers.ts';

const C = 'src/c.ts#c', B = 'src/b.ts#b', A = 'src/a.ts#a', MAIN = 'src/main.ts#main', D = 'src/d.ts#d';

async function expectWave(page: Page) {
  await expect.poll(async () => Object.keys(await wave(page)).sort(), { timeout: 15_000, message: 'the shockwave did not light b, a and main' })
    .toEqual([A, B, MAIN].sort());
  await nextFrames(page, 10);
  const w = await wave(page);
  expect(Object.keys(w).sort(), 'only the affected symbols are lit — d() is not').toEqual([A, B, MAIN].sort());
  expect(w[D]).toBeUndefined();
  expect(w[B], 'distance 1 lights before distance 2').toBeLessThan(w[A]);
  expect(w[A], 'distance 2 lights before distance 3').toBeLessThan(w[MAIN]);
  const lit = await probe(page, (a) => (a.scene() as unknown as { impact: { id: string; distance: number }[] }).impact);
  expect(Object.fromEntries(lit.map((x) => [x.id, x.distance]))).toEqual({ [B]: 1, [A]: 2, [MAIN]: 3 });
}

async function expectPanel(page: Page, r: ImpactResult) {
  const panel = page.getByTestId('atlas-impact');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText(String(r.risk.score));
  await expect(panel).toContainText(r.risk.band);
  for (const b of r.risk.breakdown) await expect(panel.locator(`[data-factor="${b.factor}"]`)).toHaveCount(1);
  expect(r.alsoCheck.map((x) => x.file)).toContain('src/notes.ts');
  for (const x of r.alsoCheck) await expect(panel.locator(`[data-also-check="${x.file}"]`)).toHaveCount(1);
  expect(r.retest.map((x) => `${x.file}:${x.why}`).sort()).toEqual(['test/a.test.ts:graph', 'test/hist.test.ts:history']);
  for (const x of r.retest) await expect(panel.locator(`[data-retest="${x.file}"][data-why="${x.why}"]`)).toHaveCount(1);
  await expect(panel.locator('[data-retest="test/d.test.ts"]')).toHaveCount(0);
}

test('AC-7: Impact lights the affected stars outward by distance and shows score, breakdown, also-check and retest', async ({ page }) => {
  const w: World = buildWorld();
  expect(w.bySymbol.affected.map((x) => x.id).sort(), 'the world (real server) gives the expected blast radius').toEqual([A, B, MAIN].sort());
  expect(w.byDiff.changed).toEqual([C]);
  const log = await openImpactAtlas(page, w);

  // From the Inspector.
  await select(page, C);
  await expect(inspector(page)).toBeVisible();
  await startWave(page);
  expect(await wave(page)).toEqual({});
  await inspector(page).getByRole('button', { name: /^impact$/i }).click();
  await expect.poll(() => log.some((l) => l.method === 'POST' && l.path.endsWith('/impact') && JSON.stringify(l.body) === JSON.stringify({ symbol: C })),
    { message: 'Impact did not ask the server for the impact of c()' }).toBe(true);
  await expectWave(page);
  await expectPanel(page, w.bySymbol);

  // A listed file selects its star.
  await page.getByTestId('atlas-impact').locator('[data-retest="test/a.test.ts"]').click();
  await expect.poll(() => probe(page, (a) => a.selected)).toBe('test/a.test.ts');
  await page.getByTestId('atlas-impact').locator('[data-also-check="src/notes.ts"]').click();
  await expect.poll(() => probe(page, (a) => a.selected)).toBe('src/notes.ts');

  // From the Impact tab, with a pasted diff: the same stars and lists.
  await page.keyboard.press('Escape');
  await page.reload();
  await expect.poll(() => page.evaluate(() => window.__neoncoreAtlas?.frames ?? 0), { timeout: 60_000 }).toBeGreaterThan(0);
  await page.getByRole('tab', { name: /impact/i }).click();
  await page.getByRole('textbox', { name: /diff/i }).fill(w.diff);
  await startWave(page);
  await page.getByRole('button', { name: /show impact/i }).click();
  await expect.poll(() => log.some((l) => l.method === 'POST' && l.path.endsWith('/impact') && (l.body as { diff?: string } | null)?.diff === w.diff),
    { message: 'Show impact did not send the pasted diff' }).toBe(true);
  await expectWave(page);
  await expectPanel(page, w.byDiff);
});
