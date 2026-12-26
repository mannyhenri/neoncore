/**
 * AC-3 · Tokens becomes Reporting.
 * When Cost is read, it shall show every reading the Token Report shows today.
 * Expected: open Reporting and look under Cost → totals, the weekly budget, the usage log, the
 * 'Burn over time' chart and the by-project breakdown are all present, with the same figures the
 * Tokens page showed.
 *
 * The figures are what today's Tokens page draws from the harness's fixed usage series and burn
 * rate (USAGE_SERIES, BURN_RATE): 2.4M tokens, $187 spend, 1,234 turns; a $700 weekly budget;
 * neoncore 75.0% 1.8M 900 turns, gridlight 25.0% 600.0k 334 turns.
 */
import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { mountApp, navButton, region, words } from './harness';

afterEach(() => cleanup());

it('AC-3: under Cost, every reading of the Token Report with its figures', async () => {
  await mountApp();
  await waitFor(() => expect(navButton('Reporting'), "the left bar has a 'Reporting' entry").toBeDefined(), { timeout: 8000 });
  fireEvent.click(navButton('Reporting')!);
  const cost = await region('Cost');

  // Totals.
  await waitFor(() => expect(words(cost)).toContain('2.4M tokens'), { timeout: 8000 });
  expect(words(cost)).toContain('$187 spend');
  expect(words(cost)).toContain('1,234 turns');

  // The weekly budget.
  await waitFor(() => expect(within(cost).getByRole('heading', { name: 'Weekly budget' })).toBeTruthy(), { timeout: 8000 });
  expect(words(cost)).toMatch(/budget ?\$700/);

  // The usage log, with its form to log a reading.
  expect(within(cost).getByRole('heading', { name: 'Usage log' })).toBeTruthy();
  expect(within(cost).getByLabelText('percent used')).toBeTruthy();

  // The burn over time chart, with its range and bucket switches and both days of the series.
  expect(within(cost).getByRole('heading', { name: 'Burn over time' })).toBeTruthy();
  for (const label of ['Last week', 'Last month', 'Last 6 months', 'Per day', 'Cumulative']) {
    expect(within(cost).getByText(label), `the chart's '${label}' switch`).toBeTruthy();
  }
  expect(words(cost)).toContain('20/12');
  expect(words(cost)).toContain('21/12');

  // By project.
  expect(within(cost).getByRole('heading', { name: /^By project/ })).toBeTruthy();
  expect(words(cost)).toMatch(/neoncore ?75\.0% ?1\.8M ?900 turns/);
  expect(words(cost)).toMatch(/gridlight ?25\.0% ?600\.0k ?334 turns/);
}, 30_000);
