/**
 * The epic pill on a feature row (2.2.4).
 *
 * REQUESTED: "when I finish an epic except if I go to the roadmap I don't see visibility if I'm close to finish an
 * epic on the feature build page... could we have a pill on each feature on the list that shows the epic?"
 *
 * SCOPE: 1 map (every feature of the chart → its epic) and 5 states of the pill:
 *   far (more than 2 to go) / close (2 to go) / last one (1 to go) / finished / in no epic (no pill)
 */
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { EpicPill, epicsByFeature } from '../EpicPill';
import type { RoadmapChart } from '../../types';

const feats = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}` }));
const epic = (id: string, name: string, done: number, total: number) => ({ id, name, icon: '🗝', progress: { done, total }, features: feats(id, total) });
const chart = { epics: [epic('far', '1.3 Dungeon', 10, 20), epic('close', 'Billing', 3, 5), epic('last', 'Login', 4, 5), epic('fin', 'Onboarding', 2, 2)], unassigned: [{ id: 'loose' }] } as unknown as RoadmapChart;

describe('epicsByFeature', () => {
  it('maps every feature of every epic, and none that is in no epic', () => {
    const m = epicsByFeature(chart);
    expect(m.size).toBe(20 + 5 + 5 + 2);
    expect(m.get('far7')).toEqual({ id: 'far', name: '1.3 Dungeon', icon: '🗝', done: 10, total: 20 });
    expect(m.get('loose')).toBeUndefined();
    expect(epicsByFeature(null).size).toBe(0);
  });
});

describe('EpicPill', () => {
  const pill = (featureId: string) => {
    const { container } = render(<EpicPill epic={epicsByFeature(chart).get(featureId)} />);
    const el = container.querySelector('[data-epic-pill]');
    return el ? { text: el.textContent, state: el.getAttribute('data-state'), title: el.getAttribute('title') } : null;
  };
  it('names the epic and says how close it is, in each of the 5 states', () => {
    expect(pill('far0')).toEqual({ text: '🗝 1.3 Dungeon · 10 of 20', state: 'far', title: 'Epic "1.3 Dungeon": 10 of 20 features done, 10 to go' });
    expect(pill('close0')).toEqual({ text: '🗝 Billing · 2 to go', state: 'close', title: 'Epic "Billing": 3 of 5 features done, 2 to go' });
    expect(pill('last0')).toEqual({ text: '🗝 Login · last one', state: 'close', title: 'Epic "Login": 4 of 5 features done, 1 to go' });
    expect(pill('fin0')).toEqual({ text: '🗝 Onboarding · finished', state: 'finished', title: 'Epic "Onboarding": all 2 features done' });
    expect(pill('loose')).toBeNull();
  });
});
