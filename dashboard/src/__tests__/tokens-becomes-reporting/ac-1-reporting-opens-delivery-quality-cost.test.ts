/**
 * AC-1 · Tokens becomes Reporting.
 * When Reporting is opened, the system shall show Delivery, Quality and Cost in that order.
 * Expected: click 'Reporting' in the left bar → the page title reads 'Reporting' and three section
 * headings appear top to bottom: 'Delivery', 'Quality', 'Cost'; Delivery is the first one on the page.
 */
import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { before, mountApp, navButton, region } from './harness';

afterEach(() => cleanup());

it('AC-1: the left bar opens Reporting, titled Reporting, with Delivery, Quality and Cost in that order', async () => {
  await mountApp();
  await waitFor(() => expect(navButton('Reporting'), "the left bar has a 'Reporting' entry").toBeDefined(), { timeout: 8000 });
  expect(navButton('Tokens'), "the left bar no longer has a 'Tokens' entry").toBeUndefined();
  fireEvent.click(navButton('Reporting')!);

  await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent?.trim()).toBe('Reporting'), { timeout: 8000 });

  const delivery = await region('Delivery');
  const quality = await region('Quality');
  const cost = await region('Cost');
  expect(within(delivery).getByRole('heading', { name: 'Delivery' })).toBeTruthy();
  expect(within(quality).getByRole('heading', { name: 'Quality' })).toBeTruthy();
  expect(within(cost).getByRole('heading', { name: 'Cost' })).toBeTruthy();

  expect(before(delivery, quality), 'Delivery comes before Quality').toBe(true);
  expect(before(quality, cost), 'Quality comes before Cost').toBe(true);

  // Delivery is the first section of the page: no heading of the page's content comes before it.
  const main = document.querySelector('main')!;
  const firstHeading = [...main.querySelectorAll('h2, h3, h4, h5, h6')][0];
  expect(firstHeading?.textContent?.trim(), 'the first heading on the page').toBe('Delivery');
}, 30_000);
