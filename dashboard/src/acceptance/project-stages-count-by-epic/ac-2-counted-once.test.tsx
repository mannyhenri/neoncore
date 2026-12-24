/**
 * AC-2 — When a feature is in an epic that is out with testers, the system shall count it under
 * Testers and not under Prove, and keep a feature already marked done under Release.
 *
 *   cd dashboard && npx vitest run src/acceptance/project-stages-count-by-epic/ac-2-counted-once.test.tsx
 */
import { describe, it, expect } from 'vitest';
import { PROJECT_STAGES } from '../../lib/projectStages';
import { feature, epicOut, read, railText } from './helpers';

describe('AC-2 · a feature is counted at one step only', () => {
  it('A and B (finished) are with testers, C (done) stays delivered, D (finished, no epic) is the one to check', () => {
    const features = [feature('A', 'finished'), feature('B', 'finished'), feature('C', 'done'), feature('D', 'finished')];
    const r = read({ features, epicTests: [epicOut('Calendar', ['A', 'B', 'C'], false)] });

    expect(r.prove.count).toBe('1 to check');
    expect(r.prove.features).toBe(1);
    expect(r.testers.count).toBe('2 with testers');
    expect(r.testers.features).toBe(2);
    expect(r.release.count).toBe('1 delivered');
    expect(r.release.features).toBe(1);
    expect(PROJECT_STAGES.reduce((sum, s) => sum + r[s].features, 0)).toBe(4);

    expect(railText(r, 'prove')).toContain('1 to check');
    expect(railText(r, 'testers')).toContain('2 with testers');
    expect(railText(r, 'release')).toContain('1 delivered');
  });
});
