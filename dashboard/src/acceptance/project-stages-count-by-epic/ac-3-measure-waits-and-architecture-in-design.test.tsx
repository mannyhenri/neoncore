/**
 * AC-3 (GUARD: works today, must keep working) — When the goal a project serves has a measure item
 * waiting on a person, the system shall show it on the project's Measure step and keep Architecture
 * inside the Design step.
 *
 *   cd dashboard && npx vitest run src/acceptance/project-stages-count-by-epic/ac-3-measure-waits-and-architecture-in-design.test.tsx
 */
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { SIDE_PAGES, DESIGN_PARTS, pageFromTab, designPartFromTab } from '../../lib/projectStages';
import { StageRail } from '../../components/ProjectStages';
import { feature, need, servingGoal, read, railText } from './helpers';

describe('AC-3 · Measure shows what waits, Architecture stays in Design', () => {
  it('one measure item for the goal the project serves (G1), one for another goal (G2) → "1 for you" on Measure', () => {
    const r = read({
      features: [feature('A', 'done')],
      serving: servingGoal('G1'),
      needs: [need('measure-checkin', { objectiveId: 'G1' }), need('measure-flat', { objectiveId: 'G2' })],
    });
    expect(r.measure.you).toBe(1);
    expect(railText(r, 'measure')).toContain('1 for you');
  });

  it('the link name "architecture" opens the Design step on its Architecture part', () => {
    expect(pageFromTab('architecture')).toBe('design');
    expect(designPartFromTab('architecture')).toBe('architecture');
    expect([...DESIGN_PARTS]).toContain('architecture');
  });

  it('the pages beside the steps are exactly Setup and Spec', () => {
    expect([...SIDE_PAGES]).toEqual(['setup', 'spec']);
    const r = read({ features: [] });
    const { container } = render(<StageRail page="build" onPage={() => {}} readings={Object.values(r)} setup={null} />);
    const side = [...container.querySelectorAll('[data-side-page]')];
    expect(side.map((b) => b.getAttribute('data-side-page'))).toEqual(['setup', 'spec']);
    expect(side.map((b) => b.textContent)).toEqual(['Setup', 'Spec']);
  });
});
