/**
 * AC-2 — When usage of the project's cartridges cannot be tied to a feature, the system shall leave it
 * out of every epic and show how much was left out on the delivery score line for its period.
 * (The figure, and the period it follows: server/test/tokens-cost-per-epic-ac-2-untied.test.ts)
 *
 *   cd dashboard && npx vitest run src/acceptance/tokens-cost-per-epic/ac-2-line-untied.test.tsx
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { line } from './helpers';

afterEach(cleanup);

describe('AC-2 · the delivery score line shows what could not be tied to a feature', () => {
  it('400,000 tokens left out: "not tied to a feature: 400K"', () => {
    expect(line(400_000).untied()).toBe('not tied to a feature: 400K');
  });

  it('a period with none of it: "not tied to a feature: 0"', () => {
    expect(line(0, { from: '2026-11-05', to: '2026-11-10' }).untied()).toBe('not tied to a feature: 0');
  });

  it('2,500,000 tokens: "not tied to a feature: 2.5M"', () => {
    expect(line(2_500_000).untied()).toBe('not tied to a feature: 2.5M');
  });
});
