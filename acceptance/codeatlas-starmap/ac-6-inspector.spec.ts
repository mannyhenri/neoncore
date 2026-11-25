/**
 * AC-6 — clicking a star opens the Inspector with the file's details, what it depends on and what
 * uses it (each entry selects that file); clicking a planet shows the symbol; Escape closes it and
 * clears the hyperlanes. A name from the repo that looks like markup is shown as literal text.
 */
import { test, expect } from '@playwright/test';
import { buildPayload, clickItem, field, fileLinks, inspector, nextFrames, openAtlas, probe, sorted } from './ui.ts';
import type { StarmapPayload } from './contract.ts';

const EVIL = '<img src=x onerror=alert(1)>';

test('AC-6: the Inspector shows a file, its connections, a symbol; Escape closes it', async ({ page }) => {
  const built = buildPayload('fixture');
  const payload: StarmapPayload = { ...built.payload, symbols: [...built.payload.symbols, { id: 'src/orders.ts#evil', file: 'src/orders.ts', name: EVIL, kind: 'function', line: 1, loc: 1, complexity: 1 }] };
  const dialogs: string[] = [];
  page.on('dialog', (d) => { dialogs.push(d.message()); void d.dismiss(); });
  await openAtlas(page, built, { payload });

  const file = 'src/orders.ts';
  const f = payload.files.find((x) => x.path === file)!;
  await page.evaluate(() => window.__neoncoreAtlas!.fit());
  await nextFrames(page);
  await clickItem(page, file);
  const panel = inspector(page);
  await expect(panel).toBeVisible();
  await expect(field(panel, 'Path')).toHaveText(file);
  await expect(field(panel, 'Language')).toHaveText(f.language);
  await expect(field(panel, 'Lines')).toHaveText(String(f.loc));
  await expect(field(panel, 'Complexity')).toHaveText(String(f.complexity));
  await expect(field(panel, 'Commits')).toHaveText(String(f.commits));
  await expect(field(panel, 'Authors')).toHaveText(String(f.authors));
  await expect(field(panel, 'Main author')).toHaveText(f.mainAuthor!);
  await expect(field(panel, 'Last changed')).toContainText(new Date(f.lastChanged! * 1000).toISOString().slice(0, 10));

  const { dependsOn, usedBy } = fileLinks(payload, file);
  const ids = (testId: string) => panel.getByTestId(testId).locator('[data-id]').evaluateAll((es) => es.map((e) => e.getAttribute('data-id')!));
  expect(sorted(await ids('inspector-depends-on'))).toEqual(sorted(dependsOn));
  expect(sorted(await ids('inspector-used-by'))).toEqual(sorted(usedBy));
  expect(await probe(page, (a) => a.scene().lanes.length)).toBeGreaterThan(0);

  // An entry selects that file.
  const target = [...dependsOn].sort()[0];
  await panel.getByTestId('inspector-depends-on').locator(`[data-id="${target}"]`).click();
  await expect(field(panel, 'Path')).toHaveText(target);
  expect(await probe(page, (a) => a.selected)).toBe(target);
  const back = [...fileLinks(payload, target).usedBy].includes(file) ? 'inspector-used-by' : 'inspector-depends-on';
  await panel.getByTestId(back).locator(`[data-id="${file}"]`).click();
  await expect(field(panel, 'Path')).toHaveText(file);

  // Escape closes the inspector and clears the hyperlanes.
  await page.keyboard.press('Escape');
  await nextFrames(page);
  await expect(panel).toBeHidden();
  expect(await probe(page, (a) => a.scene().lanes)).toEqual([]);
  expect(await probe(page, (a) => a.selected)).toBeNull();

  // A planet shows its symbol.
  const sym = payload.symbols.find((s) => s.id === 'src/report.ts#Report')!;
  await page.evaluate((id) => { const a = window.__neoncoreAtlas!; a.focus(id, a.planetZoom * 2); }, sym.file);
  await nextFrames(page);
  await clickItem(page, sym.id);
  await expect(panel).toBeVisible();
  await expect(field(panel, 'Name')).toHaveText(sym.name);
  await expect(field(panel, 'Kind')).toHaveText(sym.kind);
  await expect(field(panel, 'Line')).toHaveText(String(sym.line));
  await expect(field(panel, 'Complexity')).toHaveText(String(sym.complexity));

  // Markup in a name is text.
  await page.keyboard.press('Escape');
  await page.evaluate((id) => { const a = window.__neoncoreAtlas!; a.focus(id, a.planetZoom * 2); }, file);
  await nextFrames(page);
  await clickItem(page, 'src/orders.ts#evil');
  await expect(field(panel, 'Name')).toHaveText(EVIL);
  expect(await panel.locator('img').count(), 'a name was rendered as markup').toBe(0);
  expect(await page.locator('img[src="x"]').count()).toBe(0);
  expect(dialogs, 'markup from the repo ran').toEqual([]);
});
