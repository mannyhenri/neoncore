/**
 * THE PROJECT'S SETUP PAGE — one list of every set-once setting: the count line, the meter, and a
 * row per item; a missing one says what to do and the stage it blocks.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/react';
import type { Project, ProjectReadiness, ReadinessItem } from '../../types';

const STAGES = ['goal', 'plan', 'design', 'build', 'prove', 'testers', 'release', 'measure'] as const;
// One item per stage, alternately ready and missing, so every stage name and both row kinds are on screen.
const items: ReadinessItem[] = STAGES.map((stage, i) => ({
  key: `item-${stage}`, label: `Setting ${i + 1}`, ready: i % 2 === 0, detail: `detail of ${stage}`, blocks: stage, hint: `do the ${stage} thing`,
}));
const data = vi.hoisted(() => ({ readiness: null as unknown, fail: '', calls: [] as string[] }));
vi.mock('../../lib/api', () => ({ api: new Proxy({}, { get: (_t, name: string) => {
  if (name === 'getProjectReadiness') return (id: string) => { data.calls.push(id); return data.fail ? Promise.reject(new Error(data.fail)) : Promise.resolve(data.readiness); };
  return () => Promise.resolve([]);
} }) }));

import { ProjectSetup } from '../ProjectSetup';

const project = { id: 'p1', name: 'Beam', description: '', primaryRepo: '', color: '#5AAEFF', goalId: null, createdAt: '2026-01-01', updatedAt: '2026-01-01' } as Project;
const readiness = (): ProjectReadiness => ({ projectId: 'p1', items, ready: items.filter((i) => i.ready).length, total: items.length });
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-readiness-item]')];

beforeEach(() => { data.readiness = readiness(); data.fail = ''; data.calls = []; });
afterEach(() => cleanup());

describe('the project setup page', () => {
  it('shows the count line, a meter with one cell per item, and every item: ready ones with their detail, missing ones with the hint and the stage they block', async () => {
    render(<ProjectSetup project={project} />);
    await waitFor(() => expect(rows()).toHaveLength(items.length));
    expect(data.calls).toEqual(['p1']);

    const ready = items.filter((i) => i.ready).length;
    expect(document.querySelector('[data-readiness-count]')!.textContent).toBe(`${ready} of ${items.length} ready`);
    const meter = document.querySelector(`[role="img"][aria-label="${ready} of ${items.length} ready"]`)!;
    expect(meter.querySelectorAll('.seg-on')).toHaveLength(ready);
    expect(meter.querySelectorAll('.seg-off')).toHaveLength(items.length - ready);

    expect(rows().map((r) => r.dataset.readinessItem)).toEqual(items.map((i) => i.key));
    for (const item of items) {
      const row = rows().find((r) => r.dataset.readinessItem === item.key)!;
      expect(row.textContent).toContain(item.label);
      expect(row.textContent).toContain(item.detail);
      expect(row.dataset.ready).toBe(String(item.ready));
      const stage = item.blocks.charAt(0).toUpperCase() + item.blocks.slice(1);
      if (item.ready) {
        expect(row.querySelector('[aria-label="Ready"]')).not.toBeNull();
        expect(row.textContent).not.toContain('blocks');
      } else {
        expect(row.querySelector('[aria-label="Ready"]')).toBeNull();
        expect(row.textContent).toContain(item.hint);
        expect(row.textContent).toContain(`blocks ${stage}`);
      }
    }
  });

  it('a missing item leads to the stage it blocks, and a new version reads the list again', async () => {
    const went: string[] = [];
    const view = render(<ProjectSetup project={project} version={1} onGoStage={(s) => went.push(s)} />);
    await waitFor(() => expect(rows()).toHaveLength(items.length));
    const missing = items.filter((i) => !i.ready);
    for (const item of missing) fireEvent.click(document.querySelector(`[data-readiness-item="${item.key}"] button[data-blocks]`)!);
    expect(went).toEqual(missing.map((i) => i.blocks));

    data.readiness = { ...readiness(), items: items.map((i) => ({ ...i, ready: true })), ready: items.length };
    view.rerender(<ProjectSetup project={project} version={2} onGoStage={(s) => went.push(s)} />);
    await waitFor(() => expect(document.querySelector('[data-readiness-count]')!.textContent).toBe(`${items.length} of ${items.length} ready`));
    expect(data.calls).toEqual(['p1', 'p1']);
    expect(document.body.textContent).not.toContain('blocks');
  });

  it('says so when the list cannot be read', async () => {
    data.fail = 'Project not found';
    render(<ProjectSetup project={project} />);
    await waitFor(() => expect(document.querySelector('[data-project-setup]')!.textContent).toContain('Project not found'));
    expect(rows()).toHaveLength(0);
  });
});
