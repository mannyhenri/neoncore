import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { CommendationMedal, RankLadder } from '../Commendation';
import { RANKS } from '../../../world/bridge/rank';

afterEach(cleanup);
const NAMES = ["General's Star", "Commander's Cross", "Admiral's Anchor", 'Presidential Medal', 'Order of the Fleet'];

describe('the commendation', () => {
  it.each(NAMES.flatMap((name, tier) => [true, false].map((earned) => ({ name, tier, earned }))))('$name, earned $earned: a laurel wreath, a red ribbon, the explorer statue, its threshold and name', ({ name, tier, earned }) => {
    const threshold = [1, 2, 3, 4, 10][tier];
    const { container } = render(<CommendationMedal tier={tier} threshold={threshold} earned={earned} name={name} label={`Atlas — ${name}`} />);
    const m = container.querySelector('[data-commendation]')!;
    expect(m.getAttribute('data-earned')).toBe(String(earned));
    expect(m.querySelector('[data-laurel]')).not.toBeNull();
    expect(m.querySelectorAll('[data-laurel] path').length).toBeGreaterThanOrEqual(14);
    expect(m.querySelector('[data-ribbon]')).not.toBeNull();
    expect(m.querySelector('img')!.getAttribute('src')).toMatch(/\/kit\/statue\.png$/);
    expect(m.textContent).toContain(String(threshold));
    expect(m.getAttribute('title')).toContain(name);
    expect(m.getAttribute('aria-label')).toBe(`Atlas — ${name}${earned ? '' : ' — not earned yet'}`);
  });

  it.each(RANKS.map((r, index) => ({ title: r.title, index })))('the ladder at $title: every rank in order, this one lit, those below ticked', ({ index }) => {
    const { container } = render(<RankLadder rank={{ index, id: RANKS[index].id, title: RANKS[index].title, epics: index, commendations: 0, next: null, closest: null }} />);
    const steps = [...container.querySelectorAll('[data-rank-step]')];
    expect(steps.map((s) => s.getAttribute('data-rank-step'))).toEqual(RANKS.map((r) => r.id));
    expect(steps.map((s) => s.hasAttribute('data-current'))).toEqual(RANKS.map((_, i) => i === index));
    expect(steps.map((s) => s.hasAttribute('data-passed'))).toEqual(RANKS.map((_, i) => i < index));
    // Each step says what it takes, in epics — never goals.
    expect(steps.map((s) => s.querySelector('[data-rank-needs]')!.textContent)).toEqual(RANKS.map((_, i) => (i === 0 ? 'to start' : `${i} ${i === 1 ? 'epic' : 'epics'}`)));
    // The rule, in full, once.
    expect(container.querySelector('[data-rank-rule]')!.textContent).toBe('A promotion is earned by an epic delivered on or before its date, with its QA passed, and one tester signing off every feature in it.');
  });

  // The three things an epic needs, for every combination of them: 2 × 2 × 2.
  it.each([true, false].flatMap((onTime) => [true, false].flatMap((qaPassed) => [true, false].map((tested) => ({ onTime, qaPassed, tested })))))(
    'the nearest epic shows its three checks: on time $onTime, QA $qaPassed, tester $tested', ({ onTime, qaPassed, tested }) => {
      const closest = { id: 'e1', name: 'Checkout', delivered: onTime, onTime, qaPassed, tested, tester: tested ? 'Ana' : '', signed: tested ? 5 : 2, features: 5, earned: false, missing: ['x'] };
      const { container } = render(<RankLadder rank={{ index: 0, id: 'captain', title: 'Captain', epics: 0, commendations: 0, next: { title: 'General', at: 1 }, closest }} />);
      const box = container.querySelector('[data-rank-closest]')!;
      expect(box.textContent).toContain('Checkout');
      const checks = [...box.querySelectorAll('[data-rank-check]')];
      expect(checks.map((c) => c.getAttribute('data-rank-check'))).toEqual(['on-time', 'qa', 'tester']);
      expect(checks.map((c) => c.getAttribute('data-met'))).toEqual([String(onTime), String(qaPassed), String(tested)]);
      expect(checks[2].textContent).toContain(tested ? 'Ana signed off all 5 features' : '2 of 5 features signed off by one tester');
    });

  it('no epic in reach: the ladder and the rule, no checklist', () => {
    const { container } = render(<RankLadder rank={{ index: 0, id: 'captain', title: 'Captain', epics: 0, commendations: 0, next: { title: 'General', at: 1 }, closest: null }} />);
    expect(container.querySelector('[data-rank-closest]')).toBeNull();
    expect(container.querySelector('[data-rank-rule]')).not.toBeNull();
  });
});
