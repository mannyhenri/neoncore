/**
 * THE PROMISE in the dashboard (2.2.4): who gets what, at every level, and the chain down to a feature.
 *
 * REQUESTED: "1,000 songs in your pocket" is a promise, "a 5GB drive" is the spec behind it. Ask it at every level,
 * and carry it down.
 *
 * SCOPE — 4 things:
 *   P1 the check: 4 specs caught, 4 promises let through, and it is the SAME check the server runs
 *   P2 an editable promise line, 3 states: empty (asks) / a promise / a spec (warns, still saves: a person may write what they like)
 *   P3 the chain on a feature, 4 levels (goal / product / epic / this feature): only the ones that exist, top down
 *   P4 the goal sheet has the promise as a field and carries it when saved
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { promiseProblem, BUILD_VERB, SPEC_UNIT, chainFor } from '../../lib/promise';
import { PromiseLine, PromiseChain } from '../PromiseChain';
import { SheetFields, sheetToDraft, fromDraft } from '../goals/GoalBriefing';
import type { RoadmapChart, ObjectiveSheet } from '../../types';

const SPECS = ['A 5GB drive', 'Add an export endpoint', 'Implement reminder cron', 'Loads in 200 ms'];
const PROMISES = ['1,000 songs in your pocket', 'The accountant gets the month\'s numbers in one click', 'A freelancer gets paid on time without chasing anyone', 'Players keep their loot when the dungeon resets'];

describe('P1 · the check', () => {
  it('catches the 4 specs and lets the 4 promises through', () => {
    expect(SPECS.map((s) => !!promiseProblem(s))).toEqual([true, true, true, true]);
    expect(PROMISES.map((s) => promiseProblem(s))).toEqual(['', '', '', '']);
    expect(promiseProblem('')).toBe('');
  });
  it('is the server\'s check, pattern for pattern', () => {
    const server = readFileSync(resolve(__dirname, '../../../../server/src/lib/promise.ts'), 'utf8');
    const of = (name: string) => server.match(new RegExp(`const ${name} = (/.+/i);`))![1];
    expect([String(BUILD_VERB), String(SPEC_UNIT)]).toEqual([of('BUILD_VERB'), of('SPEC_UNIT')]);
  });
});

describe('P2 · a promise line', () => {
  it('asks when empty, shows it when set, warns on a spec and still saves it', () => {
    const onSave = vi.fn();
    const { rerender } = render(<PromiseLine level="feature" value="" onSave={onSave} />);
    const line = () => screen.getByTestId('promise-line');
    expect(line().getAttribute('data-state')).toBe('empty');
    expect(line().textContent).toMatch(/Who gets what, said the way they would say it\?/);
    rerender(<PromiseLine level="feature" value={PROMISES[3]} onSave={onSave} />);
    expect(line().getAttribute('data-state')).toBe('promise');
    expect(line().textContent).toContain(PROMISES[3]);
    expect(screen.queryByTestId('promise-warning')).toBeNull();
    rerender(<PromiseLine level="feature" value={SPECS[0]} onSave={onSave} />);
    expect(line().getAttribute('data-state')).toBe('spec');
    expect(screen.getByTestId('promise-warning').textContent).toMatch(/reads like a spec.*"1,000 songs in your pocket", not "a 5GB drive"/);
    fireEvent.click(screen.getByRole('button', { name: /Edit the promise/ }));
    fireEvent.change(screen.getByLabelText('The promise of this feature'), { target: { value: 'Add a loot table' } });
    expect(screen.getByTestId('promise-warning').textContent).toMatch(/starts with what gets built/);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledWith('Add a loot table');
  });
  it('without onSave it is read, not edited', () => {
    render(<PromiseLine level="goal" value={PROMISES[0]} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('P3 · the chain on a feature', () => {
  const chart = (o: Partial<RoadmapChart>) => ({ promise: 'Get paid on time', goalPromise: 'A freelancer never chases an invoice', goal: { id: 'o', name: 'Paid in 7 days', measure: '' },
    epics: [{ id: 'e', name: 'Nudges', outcome: 'A late payer hears from us before the freelancer has to', features: [{ id: 'f1' }] }], unassigned: [{ id: 'f2' }], ...o }) as unknown as RoadmapChart;
  const levels = () => screen.getAllByTestId('promise-line').map((l) => [l.getAttribute('data-level'), within(l).getByTestId('promise-text').textContent]);
  it('reads top down: goal, product, epic, this feature', () => {
    render(<PromiseChain chain={chainFor(chart({}), 'f1', 'The client gets one polite reminder')} onSave={vi.fn()} />);
    expect(levels()).toEqual([
      ['goal', 'A freelancer never chases an invoice'], ['product', 'Get paid on time'],
      ['epic', 'A late payer hears from us before the freelancer has to'], ['feature', 'The client gets one polite reminder'],
    ]);
    expect(screen.getAllByRole('button', { name: /Edit the promise/ }).length).toBe(1);
  });
  it('leaves out a level that has none; the feature\'s own line is always there to be written', () => {
    render(<PromiseChain chain={chainFor(chart({ goalPromise: '' }), 'f2', '')} onSave={vi.fn()} />);
    expect(screen.getAllByTestId('promise-line').map((l) => [l.getAttribute('data-level'), l.getAttribute('data-state')])).toEqual([['product', 'promise'], ['feature', 'empty']]);
  });
  it('with no chart yet it still shows the feature\'s own', () => {
    expect(chainFor(null, 'f1', 'x')).toEqual({ goal: '', goalName: '', product: '', epic: '', epicName: '', feature: 'x' });
  });
});

describe('P4 · the goal sheet', () => {
  it('has the promise as a field, next to the outcome, and carries it', () => {
    const sheet = { name: 'Paid in 7 days', promise: '', why: '', measure: 'Paid within 7 days', unit: '%', startValue: 40, targetValue: 80, targetDate: '', owner: '', doc: '' } as ObjectiveSheet;
    let draft = sheetToDraft(sheet);
    const { container } = render(<SheetFields value={draft} onChange={(v) => { draft = v; }} idPrefix="t" />);
    const labels = [...container.querySelectorAll('label')].map((l) => l.textContent);
    expect(labels.slice(0, 2)).toEqual(['Outcome', 'The promise']);
    fireEvent.change(screen.getByLabelText('The promise'), { target: { value: '  A freelancer never chases an invoice ' } });
    expect(fromDraft(draft).promise).toBe('A freelancer never chases an invoice');
  });
});
