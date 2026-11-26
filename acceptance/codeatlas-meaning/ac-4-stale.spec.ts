/**
 * AC-4 (the Atlas) — after src/a.ts#foo changed and the map was refreshed by the real server, the
 * Atlas shows "4 stale", the Inspector marks foo's summary stale and not its sibling bar's.
 */
import { test, expect } from '@playwright/test';
import { buildWorld, clickItem, inspector, nextFrames, openMeaningAtlas } from './ui.ts';

test('AC-4: the Atlas shows how many summaries are stale, and which', async ({ page }) => {
  const w = buildWorld('stale');
  expect(w.meaning!.stale).toBe(4);
  await openMeaningAtlas(page, w);
  await expect(page.getByTestId('atlas-stale')).toHaveText(/^\s*4 stale\s*$/);

  const box = inspector(page).getByTestId('inspector-summary');
  await page.evaluate(() => { const a = window.__neoncoreAtlas!; a.focus('src/a.ts', a.planetZoom * 2); });
  await nextFrames(page);
  await clickItem(page, 'src/a.ts#foo');
  await expect(box).toBeVisible();
  await expect(box).toContainText(/stale/i);

  await page.keyboard.press('Escape');
  await page.evaluate(() => { const a = window.__neoncoreAtlas!; a.focus('src/a.ts', a.planetZoom * 2); });
  await nextFrames(page);
  await clickItem(page, 'src/a.ts#bar');
  await expect(box).toBeVisible();
  await expect(box).toContainText(w.meaning!.summaries.find((s) => s.id === 'src/a.ts#bar')!.purpose);
  await expect(box).not.toContainText(/stale/i);
});
