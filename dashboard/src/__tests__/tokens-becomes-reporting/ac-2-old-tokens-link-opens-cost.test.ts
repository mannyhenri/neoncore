/**
 * AC-2 · Tokens becomes Reporting.
 * When a link to the old Tokens view is opened, the system shall open Reporting at Cost.
 * Expected: open the dashboard at #tokens → the Reporting page is shown and the 'Cost' section is
 * scrolled into view; pressing the burn readout in the header does the same.
 */
import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { inView, mountApp, navButton, region } from './harness';

afterEach(() => cleanup());

const title = () => screen.getByRole('heading', { level: 1 }).textContent?.trim();

it('AC-2: a #tokens link opens Reporting with Cost scrolled into view', async () => {
  const h = await mountApp('#tokens');
  await waitFor(() => expect(title()).toBe('Reporting'), { timeout: 8000 });
  const cost = await region('Cost');
  const delivery = await region('Delivery');
  await waitFor(() => expect(inView(h, cost, delivery), 'the Cost section was scrolled into view').toBe(true), { timeout: 8000 });
}, 30_000);

it('AC-2: the burn readout in the header opens Reporting with Cost scrolled into view', async () => {
  const h = await mountApp();
  await waitFor(() => expect(navButton('Agents')).toBeDefined(), { timeout: 8000 });
  fireEvent.click(navButton('Agents')!);
  const burn = () => document.querySelector<HTMLElement>('header button[title^="Fleet burn rate"]');
  await waitFor(() => expect(burn(), 'the burn readout is in the header').toBeTruthy(), { timeout: 8000 });
  expect(title()).toBe('Agents');
  h.scrolled.length = 0;

  fireEvent.click(burn()!);
  await waitFor(() => expect(title()).toBe('Reporting'), { timeout: 8000 });
  const cost = await region('Cost');
  const delivery = await region('Delivery');
  await waitFor(() => expect(inView(h, cost, delivery), 'the Cost section was scrolled into view').toBe(true), { timeout: 8000 });
}, 30_000);
