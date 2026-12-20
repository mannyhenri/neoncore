import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import type { GoalPilot, GoalPilotMeta } from '../types';
import { CriteriaEditor } from '../components/AcceptanceContractPanel';
import { criteriaProblems, draftCriteriaFrom, type DraftCriterion } from '../lib/goalPilot';

/**
 * ON SCREEN OR NOT — said per criterion when the feature is scoped (server lib/goal-pilot.ts), and
 * browser QA takes only the on-screen ones. The plan step must not lose what the planner said, and
 * the person can change it before accepting.
 */
const meta = {
  limits: { maxCriteria: 12 },
  verifyMethods: [
    { value: 'test', label: 'Automated test', hint: '' },
    { value: 'command', label: 'Command', hint: '' },
    { value: 'checklist', label: 'Checklist', hint: '' },
  ],
} as unknown as GoalPilotMeta;

function Harness({ start, onChange }: { start: DraftCriterion[]; onChange: (c: DraftCriterion[]) => void }) {
  const [c, setC] = useState(start);
  return <CriteriaEditor criteria={c} onChange={(n) => { setC(n); onChange(n); }} meta={meta} defaultVerify="test" />;
}
const pilot = (criteria: unknown[]) => ({ plan: { criteria }, criteria: [], brief: null, intake: null } as unknown as Pick<GoalPilot, 'plan' | 'criteria' | 'brief' | 'intake'>);

describe('the criteria editor — on screen or not', () => {
  it('what the planner said survives into the draft, for every value it can have; a command has none', () => {
    const draft = draftCriteriaFrom(pilot([
      { id: 'AC-1', text: 'a', expect: 'click → seen', verify: 'test', onScreen: true },
      { id: 'AC-2', text: 'b', expect: 'body carries x', verify: 'test', onScreen: false },
      { id: 'AC-3', text: 'c', expect: 'x', verify: 'checklist' },
      { id: 'AC-4', text: 'd', expect: '', verify: 'command', command: 'npm test', onScreen: true },
    ]));
    expect(draft.map((c) => c.onScreen)).toEqual([true, false, undefined, undefined]);
    expect('onScreen' in draft[2]).toBe(false);
    expect('onScreen' in draft[3]).toBe(false);
  });

  it('each non-command criterion shows what was said and lets the person change it — all three ways', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} start={[
      { text: 'a', expect: 'click → seen', verify: 'test', onScreen: true },
      { text: 'b', expect: 'body carries x', verify: 'test', onScreen: false },
      { text: 'c', expect: 'x', verify: 'checklist' },
      { text: 'd', expect: '', verify: 'command', command: 'npm test' },
    ]} />);
    const sel = (id: string) => screen.queryByLabelText(`${id} checkable on screen`) as HTMLSelectElement | null;
    expect([sel('AC-1')!.value, sel('AC-2')!.value, sel('AC-3')!.value]).toEqual(['yes', 'no', '']);
    expect(sel('AC-4')).toBeNull();

    fireEvent.change(sel('AC-3')!, { target: { value: 'yes' } });
    expect(onChange.mock.lastCall![0][2].onScreen).toBe(true);
    fireEvent.change(sel('AC-1')!, { target: { value: 'no' } });
    expect(onChange.mock.lastCall![0][0].onScreen).toBe(false);
    fireEvent.change(sel('AC-2')!, { target: { value: '' } });
    expect(onChange.mock.lastCall![0][1].onScreen).toBeUndefined();
    // Checked by a command: nothing for a browser, so the mark goes.
    fireEvent.click(screen.getAllByRole('button', { name: /Command/ })[2]);
    expect(onChange.mock.lastCall![0][2].onScreen).toBeUndefined();
  });

  it('on screen with no Expected is a problem said before accepting; not on screen, or unsaid, is not', () => {
    const c = (onScreen: boolean | undefined, expect_ = ''): DraftCriterion => ({ text: 'x', expect: expect_, verify: 'checklist', ...(onScreen === undefined ? {} : { onScreen }) });
    expect(criteriaProblems([c(true)])).toEqual(['AC-1 is marked on screen but does not say what a person does on the page and then sees.']);
    for (const ok of [c(true, 'click Save → "Saved" shows'), c(false), c(undefined)]) expect(criteriaProblems([ok])).toEqual([]);
  });
});
