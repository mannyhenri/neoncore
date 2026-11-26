/**
 * AC-6 (the Atlas) — an Ask answer checked by the real server shows its text and only its kept
 * citations, in order; an answer with no valid citation shows "Not enough evidence" and no answer.
 */
import { test, expect } from '@playwright/test';
import { ask, buildWorld, citations, openMeaningAtlas } from './ui.ts';
import { QUESTIONS } from './helpers.ts';

test('AC-6: the Ask box shows cited answers with their citations, and "not enough evidence"', async ({ page }) => {
  const w = buildWorld('summarized');
  const { cited, insufficient } = w.answers!;
  expect(cited.citations).toEqual(['src/a.ts', 'src/a.ts#foo']);
  expect(cited.dropped).toEqual(['src/nope.ts']);
  expect(insufficient.evidence).toBe('insufficient');
  await openMeaningAtlas(page, w);
  const box = page.getByTestId('atlas-ask-answer');

  await ask(page, QUESTIONS.cited);
  await expect(box).toContainText(cited.text!);
  await expect.poll(() => citations(page)).toEqual(['src/a.ts', 'src/a.ts#foo']);
  await expect(box).not.toContainText('src/nope.ts');
  await expect(box).not.toContainText(/not enough evidence/i);

  await ask(page, QUESTIONS.insufficient);
  await expect(box).toContainText(/not enough evidence/i);
  await expect.poll(() => citations(page)).toEqual([]);
  await expect(box).not.toContainText(cited.text!);
  await expect(box).not.toContainText('src/moon.ts');
});
