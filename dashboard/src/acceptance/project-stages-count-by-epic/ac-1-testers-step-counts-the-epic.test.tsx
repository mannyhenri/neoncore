/**
 * AC-1 — When an epic of the project has been delivered to testers and is not yet tested, the
 * system shall show the number of that epic's features on the Testers step.
 *
 *   cd dashboard && npx vitest run src/acceptance/project-stages-count-by-epic/ac-1-testers-step-counts-the-epic.test.tsx
 */
import { describe, it, expect } from 'vitest';
import { feature, epicOut, read, railText } from './helpers';

const calendar = ['cal-1', 'cal-2', 'cal-3'];
const billing = ['bill-1', 'bill-2'];
const features = [...calendar, ...billing].map((id) => feature(id, 'finished'));

describe('AC-1 · the Testers step counts the features of the epics out with testers', () => {
  it('Calendar (3 features, not tested) and Billing (2 features, tested) → "3 with testers"', () => {
    const r = read({ features, epicTests: [epicOut('Calendar', calendar, false), epicOut('Billing', billing, true)] });
    expect(r.testers.count).toBe('3 with testers');
    expect(r.testers.features).toBe(3);
    expect(railText(r, 'testers')).toContain('3 with testers');
  });

  it('a tester setup and no epic out with testers → "0 with testers"', () => {
    for (const epicTests of [[], [epicOut('Billing', billing, true)]]) {
      const r = read({ features, epicTests });
      expect(r.testers.count).toBe('0 with testers');
      expect(r.testers.features).toBe(0);
      expect(railText(r, 'testers')).toContain('0 with testers');
    }
  });

  it('a project that sends nothing to testers → no count on the Testers step', () => {
    for (const r of [read({ features, epicTests: null }), read({ features })]) {
      expect(r.testers.count).toBe('');
      expect(r.testers.features).toBe(0);
      expect(railText(r, 'testers')).not.toContain('with testers');
    }
  });
});
