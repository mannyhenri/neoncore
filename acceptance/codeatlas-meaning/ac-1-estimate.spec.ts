/**
 * AC-1 (the Atlas) — "Explain…" shows the server's estimate in a dialog before anything runs:
 * the counts per level, the tokens and the time. Cancel sends the cancel and never a run; Confirm
 * sends exactly one run, for that estimate.
 */
import { test, expect } from '@playwright/test';
import { buildWorld, openMeaningAtlas } from './ui.ts';

test('AC-1: the estimate is shown before any run; Cancel runs nothing; Confirm runs it once', async ({ page }) => {
  const w = buildWorld('fresh');
  const e = w.estimate!;
  expect(e.items).toEqual({ functions: 4, files: 3, folders: 3, repository: 1 });
  const log = await openMeaningAtlas(page, w);
  const runs = () => log.filter((l) => l.method === 'POST' && l.path === `/api/atlas/${w.map.id}/meaning/run`);
  const cancels = () => log.filter((l) => l.method === 'POST' && /\/meaning\/estimate\/[^/]+\/cancel$/.test(l.path));

  await page.getByRole('button', { name: /explain/i }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(/\b4 functions\b/);
  await expect(dialog).toContainText(/\b3 files\b/);
  await expect(dialog).toContainText(/\b3 folders\b/);
  await expect(dialog).toContainText(/\b1 repository\b/);
  const tokens = new RegExp(`(${e.estimatedTokens}|${e.estimatedTokens.toLocaleString('en-US')})\\s*tokens`, 'i');
  await expect(dialog).toContainText(tokens);
  await expect(dialog).toContainText(/\d+\s*(min|minute|minutes|s|sec|seconds)\b/i);
  expect(runs(), 'a run was sent before Confirm').toHaveLength(0);

  await dialog.getByRole('button', { name: /^cancel$/i }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => cancels().length).toBe(1);
  expect(cancels()[0].path).toBe(`/api/atlas/${w.map.id}/meaning/estimate/${e.id}/cancel`);
  expect(runs(), 'Cancel sent a run').toHaveLength(0);

  await page.getByRole('button', { name: /explain/i }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: /^confirm$/i }).click();
  await expect.poll(() => runs().length).toBe(1);
  expect(runs()[0].body).toEqual({ estimateId: e.id });
});
