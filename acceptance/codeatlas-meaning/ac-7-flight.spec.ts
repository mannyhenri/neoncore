/**
 * AC-7 — an answer citing src/a.ts then lib/b.ts highlights exactly those stars and the camera
 * goes to src/a.ts, then lib/b.ts (observed frame by frame, not reported); clicking a citation
 * selects its star. The concept "Invoice" (linked by the cartridge to src/a.ts, lib/b.ts and a file
 * that is not in the map) highlights its 2 stars and the camera visits them in link order; the
 * link that is not in the map is not listed.
 */
import { test, expect } from '@playwright/test';
import { ask, buildWorld, lookAway, nextFrames, openMeaningAtlas, probe, sorted, startVisits, visits } from './ui.ts';
import { INVOICE, QUESTIONS } from './helpers.ts';

test('AC-7: cited and concept stars light up and the camera flies between them in order', async ({ page }) => {
  const w = buildWorld('summarized');
  const path = w.answers!.path;
  expect(path.citations).toEqual(['src/a.ts', 'lib/b.ts']);
  const invoice = w.meaning!.concepts.find((c) => c.name === INVOICE.name)!;
  expect(invoice, 'the server kept no "Invoice" concept').toBeTruthy();
  expect(invoice.links).toEqual(['src/a.ts', 'lib/b.ts']);
  await openMeaningAtlas(page, w);

  // The answer.
  await lookAway(page, 'src/deep/d.ts');
  await nextFrames(page);
  await startVisits(page, ['src/a.ts', 'lib/b.ts']);
  expect(await visits(page)).toEqual([]);
  await ask(page, QUESTIONS.path);
  await expect.poll(async () => sorted(await probe(page, (a) => a.scene().highlighted)), { timeout: 10_000 }).toEqual(['lib/b.ts', 'src/a.ts']);
  await expect.poll(() => visits(page), { timeout: 15_000, message: 'the camera did not visit both cited stars' }).toHaveLength(2);
  expect(await visits(page)).toEqual(['src/a.ts', 'lib/b.ts']);

  // A citation selects its star.
  await page.getByTestId('atlas-ask-answer').locator('[data-citation="src/a.ts"]').click();
  await expect.poll(() => probe(page, (a) => a.selected)).toBe('src/a.ts');

  // The concept.
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: /concepts/i }).click();
  const item = page.locator(`[data-concept="${INVOICE.name}"]`);
  await expect(item).toBeVisible();
  await expect(page.getByText('src/ghost.ts')).toHaveCount(0);
  await lookAway(page, 'src/deep/d.ts');
  await nextFrames(page);
  await startVisits(page, ['src/a.ts', 'lib/b.ts']);
  await item.click();
  await expect.poll(async () => sorted(await probe(page, (a) => a.scene().highlighted)), { timeout: 10_000 }).toEqual(['lib/b.ts', 'src/a.ts']);
  await expect.poll(() => visits(page), { timeout: 15_000, message: 'the camera did not visit both linked stars' }).toHaveLength(2);
  expect(await visits(page)).toEqual(['src/a.ts', 'lib/b.ts']);
});
