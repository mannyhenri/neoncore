/**
 * AC-2 (the Atlas) — selecting a file, a function and a folder shows each one's summary, as the
 * server stored it, in the Inspector.
 */
import { test, expect, type Page } from '@playwright/test';
import { buildWorld, clickItem, inspector, nextFrames, openMeaningAtlas, select } from './ui.ts';
import type { Summary } from './helpers.ts';

async function shows(page: Page, s: Summary) {
  const box = inspector(page).getByTestId('inspector-summary');
  await expect(box, `no summary shown for ${s.id}`).toBeVisible();
  for (const t of [s.purpose, s.inputsOutputs, s.sideEffects, s.surprises]) await expect(box).toContainText(t);
  await expect(box).not.toContainText(/no summary yet/i);
}

test('AC-2: the Inspector shows the summary of a file, a function and a folder', async ({ page }) => {
  const w = buildWorld('summarized');
  const of = (level: string, id: string) => {
    const s = w.meaning!.summaries.find((x) => x.level === level && x.id === id);
    expect(s, `the server stored no summary for ${level} ${id}`).toBeTruthy();
    return s!;
  };
  await openMeaningAtlas(page, w);

  await page.evaluate(() => window.__neoncoreAtlas!.fit());
  await nextFrames(page);
  await clickItem(page, 'lib/b.ts');
  await shows(page, of('file', 'lib/b.ts'));

  await page.keyboard.press('Escape');
  await page.evaluate(() => { const a = window.__neoncoreAtlas!; a.focus('src/a.ts', a.planetZoom * 2); });
  await nextFrames(page);
  await clickItem(page, 'src/a.ts#foo');
  await shows(page, of('function', 'src/a.ts#foo'));

  await page.keyboard.press('Escape');
  await select(page, 'src/deep');
  await nextFrames(page);
  await shows(page, of('folder', 'src/deep'));
});
