/**
 * THE TESTERS SCREEN IS FOUR TABS (2026-12-19: "the organization of test on neoncore … gets quickly
 * too busy, we need to organize this better so it's easier to browse through").
 *
 * Before: 7 sections under one another — previews, rounds, feedback, testers, builds, reach, setup.
 *
 *   T1 4 tabs, in this order: Features in testing · Feedback · Testers · Setup
 *   T2 each of the 7 sections is on exactly one tab — and only the open tab is drawn
 *   T3 what is set once (the start recipe, build settings, the tunnel, the script tag) is all on Setup
 *   T4 Setup has "Use the app": it turns the standing app on, and off
 *   T5 the standing app is named as such in the list of what is running
 *   T6 a project with no start command opens on Setup — nothing can run without it
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent, waitFor } from '@testing-library/react';

const { api } = vi.hoisted(() => ({ api: { view: vi.fn(), update: vi.fn(), releases: vi.fn(), phones: vi.fn(), buildTools: vi.fn() } }));
vi.mock('../../lib/testerApi', () => ({ testerApi: api }));
vi.mock('../../lib/api', () => ({ api: { getAgents: vi.fn().mockResolvedValue([]) } }));
import { TestersTab } from '../TestersTab';
import type { TesterView } from '../../lib/testerApi';
import type { Project } from '../../types';

const preview = (o: Record<string, unknown>) => ({
  id: 'pv1', slug: 'skills', featureName: 'Skill instructions', featureGoalId: 'g1', branch: 'main', commitSha: '16e73d76aaaa', sourceMachine: 'Mac-Pro', changes: '',
  status: 'live', stage: 'live', stageAt: '', error: '', publicUrl: 'https://x.example', link: 'https://x.example/?nc_key=K', log: '', port: 4100, gatewayPort: 4101,
  createdAt: '', updatedAt: '', expiresAt: '', testing: [], standing: false, ...o,
});
const view = (o: { command?: string; standing?: boolean } = {}) => ({
  enabled: true, base: '', tunnel: { running: true, mode: 'quick', tunnelName: '', hostname: '', previewDomain: '', url: '', error: '' }, hubCode: 'https://h/api/t/K#secret', snippet: '<script src="x"></script>', planner: '',
  testers: [{ id: 't1', name: 'Rae', link: 'L1', revokedAt: null, items: 0, createdAt: '' }],
  previews: [preview({}), preview({ id: 'pv0', slug: 'app', featureName: 'The app today', featureGoalId: '', standing: true })],
  rounds: [{ goalId: 'g1', feature: 'Skill instructions', writing: false, brief: { goalId: 'g1', source: 'owner', intro: '', steps: ['Open Skills'], questions: [], error: '', updatedAt: '' }, rounds: [] }],
  groups: [], items: [], detected: null,
  project: { projectId: 'p1', key: 'K', origins: [], appUrl: '', plannerAgentId: '', revokedAt: null, standing: o.standing ?? false, recipe: { command: o.command ?? 'npm run dev', setup: '', dir: '', path: '/', waitSec: 90, backendUrl: '' } },
}) as unknown as TesterView;
const PROJECT = { id: 'p1', name: 'Studio' } as unknown as Project;

const TABS = ['Features in testing', 'Feedback', 'Testers', 'Setup'];
// The 7 sections the screen had, by something only that section shows, and the tab each belongs to.
const SECTIONS: [string, string, () => HTMLElement | null][] = [
  ['previews', 'Features in testing', () => screen.queryByTestId('previews')],
  ['test rounds', 'Features in testing', () => screen.queryByTestId('test-rounds')],
  ['feedback', 'Feedback', () => screen.queryByTestId('feedback')],
  ['testers', 'Testers', () => screen.queryByTestId('testers')],
  ['build settings', 'Setup', () => screen.queryByTestId('build-settings')],
  ['reach', 'Setup', () => screen.queryByTestId('reach-settings')],
  ['setup', 'Setup', () => screen.queryByTestId('setup')],
];
const tab = (name: string) => within(screen.getByRole('tablist')).getByRole('tab', { name: new RegExp(`^${name}`) });
async function show(v: TesterView) {
  api.view.mockResolvedValue(v);
  render(<TestersTab project={PROJECT} agents={[]} />);
  await screen.findByRole('tablist');
}

describe('Testers: four tabs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.releases.mockResolvedValue([]); api.phones.mockResolvedValue([]); api.buildTools.mockResolvedValue({ ios: { ok: false, input: '', why: '' }, android: { ok: false, avds: [], why: '' } });
  });

  it('T1 · 4 tabs, in order; the first is open', async () => {
    await show(view());
    const tabs = within(screen.getByRole('tablist')).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent!.replace(/\s*\d+$/, ''))).toEqual(TABS);
    expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false', 'false']);
  });

  it('T2 · each of the 7 sections is on exactly one tab', async () => {
    await show(view());
    expect(SECTIONS.length).toBe(7);
    for (const name of TABS) {
      fireEvent.click(tab(name));
      for (const [what, home, find] of SECTIONS) {
        if (home === name) expect(find(), `${what} is on ${name}`).not.toBeNull();
        else expect(find(), `${what} is not on ${name}`).toBeNull();
      }
    }
  });

  it('T3 · what is set once is on Setup, and nowhere else', async () => {
    await show(view());
    const SET_ONCE = ['preview-settings', 'build-settings', 'reach-settings', 'setup'];
    for (const id of SET_ONCE) expect(screen.queryByTestId(id), `${id} is not on the first tab`).toBeNull();
    fireEvent.click(tab('Setup'));
    for (const id of SET_ONCE) expect(screen.getByTestId(id)).toBeTruthy();
    expect((document.getElementById('pv-cmd') as HTMLInputElement).value).toBe('npm run dev');
    expect(screen.queryByTestId('preview'), 'no list of running previews among the settings').toBeNull();
  });

  it('T4 · Setup has "Use the app": on, and off', async () => {
    api.update.mockResolvedValue(view({ standing: true }));
    await show(view());
    fireEvent.click(tab('Setup'));
    const box = within(screen.getByTestId('standing-switch')).getByRole('checkbox') as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    await waitFor(() => expect(api.update).toHaveBeenCalledWith('p1', { standing: true }));
    await waitFor(() => expect((within(screen.getByTestId('standing-switch')).getByRole('checkbox') as HTMLInputElement).checked).toBe(true));
    api.update.mockResolvedValue(view({ standing: false }));
    fireEvent.click(within(screen.getByTestId('standing-switch')).getByRole('checkbox'));
    await waitFor(() => expect(api.update).toHaveBeenLastCalledWith('p1', { standing: false }));
  });

  it('T5 · the standing app is named as such among what is running', async () => {
    await show(view({ standing: true }));
    const rows = screen.getAllByTestId('preview');
    expect(rows.map((r) => !!within(r).queryByText('Use the app'))).toEqual([true, false]);
    expect(rows[0].textContent).toMatch(/The app today/);
  });

  it('T6 · no start command: it opens on Setup', async () => {
    await show(view({ command: '' }));
    expect(tab('Setup').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('preview-settings')).toBeTruthy();
  });
});
