/**
 * Testers → Previews leads with WHAT IS HAPPENING, not with a form (2026-12-16: "There's no progress
 * of build on the previews, it's just an unnecessary form … When live know how many testers and who
 * are testing").
 *
 *   building   the steps of the build, the one it is on, and the newest lines of its output
 *   failed     the step it failed at, why, and its output — without a click
 *   live       how many testers are in it now and who; who opened it earlier; how many answered
 *   stopped    out of the way, under "Stopped"
 *
 * The recipe, the hub code and "preview a branch by hand" are settings: folded away once the start
 * command is set, open while it is not. The Testers list says where each person is.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';

vi.mock('../../lib/testerApi', () => ({ testerApi: {} }));
vi.mock('../../lib/api', () => ({ api: {} }));
import { Previews, Testers } from '../TestersTab';
import type { TesterView, PreviewView } from '../../lib/testerApi';

const NOW = Date.now();
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const preview = (o: Partial<PreviewView>): PreviewView => ({
  id: 'pv1', slug: 'skills', featureName: 'Skill instructions', featureGoalId: 'g1', branch: 'main', commitSha: '16e73d76aaaa', sourceMachine: 'Mac-Pro', changes: '',
  status: 'live', stage: 'live', stageAt: ago(60_000), error: '', publicUrl: 'https://x.example', link: 'https://x.example/?nc_key=K', log: '', port: 4100, gatewayPort: 4101,
  createdAt: ago(600_000), updatedAt: ago(60_000), expiresAt: '', testing: [], ...o,
});
const TESTERS = [
  { id: 't1', name: 'Rae', link: 'L1', revokedAt: null, items: 0, createdAt: '' },
  { id: 't2', name: 'Sam', link: 'L2', revokedAt: null, items: 2, createdAt: '' },
  { id: 't3', name: 'Ola', link: 'L3', revokedAt: null, items: 0, createdAt: '' },
];
const view = (previews: PreviewView[], command = 'npm run dev', setup = 'npm run seed') => ({
  enabled: true, base: '', tunnel: { running: true }, hubCode: 'https://h/api/t/K#secret', testers: TESTERS, previews,
  rounds: [{ goalId: 'g1', feature: 'Skill instructions', writing: false, brief: {}, rounds: [{ deliveryKey: 'preview:pv1', version: '16e73d7', current: true, testers: 1, questions: [] }] }],
  project: { projectId: 'p1', key: 'K', origins: [], appUrl: '', plannerAgentId: '', revokedAt: null, recipe: { command, setup, dir: '', path: '/', waitSec: 90, backendUrl: '' } },
}) as unknown as TesterView;
const show = (v: TesterView) => render(<Previews view={v} busy={false} act={vi.fn()} projectId="p1" />);
const stateOf = (step: string) => document.querySelector(`[data-step="${step}"]`)?.getAttribute('data-state');

describe('Previews', () => {
  // The 5 steps a build can be on, and what the screen calls each.
  const BUILDING: [PreviewView['stage'], RegExp][] = [
    ['code', /Getting the code/], ['install', /Installing dependencies/], ['seed', /Seeding its data/], ['start', /Starting the app/], ['address', /Getting an address/],
  ];
  it.each(BUILDING)('building, at "%s": names the step, ticks the ones before it, shows the newest output', (stage, words) => {
    const { unmount } = show(view([preview({ status: 'starting', stage, stageAt: ago(42_000), log: 'fetched origin/main\n$ npm ci\nadded 812 packages\n', testing: [] })]));
    const card = screen.getByTestId('preview');
    expect(card.textContent).toMatch(words);
    expect(card.textContent).toMatch(/4\ds/);                       // how long it has been on this step
    const order = ['code', 'install', 'seed', 'start', 'address', 'live'];
    expect(order.map(stateOf)).toEqual(order.map((s, i) => (i < order.indexOf(stage!) ? 'done' : s === stage ? 'now' : 'todo')));
    expect(within(card).getByTestId('preview-output').textContent).toMatch(/added 812 packages/);
    expect(within(card).queryByText('Open')).toBeNull();
    unmount();
  });

  it('a project with no seed command has no seed step', () => {
    show(view([preview({ status: 'starting', stage: 'install' })], 'npm run dev', ''));
    expect(stateOf('seed')).toBeUndefined();
    expect(stateOf('install')).toBe('now');
  });

  it('failed: says the step it failed at, why, and shows the output without a click', () => {
    show(view([preview({ status: 'failed', stage: 'install', error: 'installing the dependencies failed — see the preview\'s log', log: 'npm ERR! code ERESOLVE\n' })]));
    const card = screen.getByTestId('preview');
    expect(card.textContent).toMatch(/Failed at: installing dependencies/i);
    expect(card.textContent).toMatch(/installing the dependencies failed/);
    expect(stateOf('code')).toBe('done'); expect(stateOf('install')).toBe('failed'); expect(stateOf('start')).toBe('todo');
    expect(within(card).getByTestId('preview-output').textContent).toMatch(/ERESOLVE/);
  });

  it('live: how many are testing now and who; who opened it earlier; how many answered; who has not opened it', () => {
    show(view([preview({ testing: [
      { testerId: 't1', name: 'Rae', firstSeen: ago(500_000), lastSeen: ago(5_000), active: true },
      { testerId: 't2', name: 'Sam', firstSeen: ago(3_600_000), lastSeen: ago(1_800_000), active: false },
    ] })]));
    const who = screen.getByTestId('preview-testing');
    expect(who.textContent).toMatch(/1 testing now/);
    expect(who.textContent).toMatch(/Rae/);
    expect(who.textContent).toMatch(/Sam.*30 min ago/);
    expect(who.textContent).toMatch(/Not opened yet: Ola/);
    expect(who.textContent).toMatch(/1 of 3 answered/);
    expect(screen.getByText('Open')).toBeTruthy();
    expect(screen.queryByTestId('preview-output')).toBeNull();        // the output is behind "Log" once it is live
  });

  it('live with nobody in it says so', () => {
    show(view([preview({ testing: [] })]));
    expect(screen.getByTestId('preview-testing').textContent).toMatch(/Nobody has opened it yet/);
  });

  it('stopped previews are out of the way; the head line counts what is going on', () => {
    show(view([
      preview({ id: 'a', testing: [{ testerId: 't1', name: 'Rae', firstSeen: ago(9_000), lastSeen: ago(1_000), active: true }] }),
      preview({ id: 'b', featureName: 'Building one', status: 'starting', stage: 'start' }),
      preview({ id: 'c', featureName: 'Old one', status: 'stopped', stage: 'live' }),
    ]));
    expect(screen.getByTestId('previews-now').textContent).toMatch(/1 live · 1 building · 1 testing now/);
    const stopped = screen.getByTestId('previews-stopped');
    expect(stopped.tagName).toBe('DETAILS'); expect(stopped.hasAttribute('open')).toBe(false);
    expect(stopped.textContent).toMatch(/Old one/);
    expect(screen.getAllByTestId('preview').map((el) => el.closest('details')?.getAttribute('data-testid') ?? '')).toEqual(['', '', 'previews-stopped']);
  });

  // 2.2.4: a feature of an unfinished epic has no preview of its own. SCOPE: 2 stopped previews (held / not held).
  it('a preview stopped because its epic is not finished says so, and cannot be started by hand', () => {
    const why = 'Testers get the epic "1.3 Dungeon" whole, once every feature in it is done — this feature has no preview of its own until then.';
    const v = view([preview({ id: 'h', featureName: 'Held one', featureGoalId: 'gh', status: 'stopped', error: why }), preview({ id: 'c', featureName: 'Old one', featureGoalId: 'gc', status: 'stopped' })]);
    (v as unknown as { epicHolds: unknown[] }).epicHolds = [{ id: 'E', name: '1.3 Dungeon', features: [{ id: 'gh', name: 'Held one', ready: true }] }];
    show(v);
    const [held, old] = screen.getAllByTestId('preview');
    expect(within(held).getByTestId('preview-held').textContent).toBe(why);
    expect(within(held).queryByRole('button', { name: 'Start again' })).toBeNull();
    expect(within(old).queryByTestId('preview-held')).toBeNull();
    expect(within(old).getByRole('button', { name: 'Start again' })).toBeTruthy();
  });

  it('the recipe and the other forms are folded away once the start command is set — and open while it is not', () => {
    const { unmount } = show(view([]));
    const settings = screen.getByTestId('preview-settings');
    expect(settings.tagName).toBe('DETAILS'); expect(settings.hasAttribute('open')).toBe(false);
    for (const field of [/Start command/, /Seed command/, /Hosted backend/, /Preview a pushed branch now/]) expect(within(settings).getByLabelText(field)).toBeTruthy();
    expect(settings.textContent).toMatch(/Hub code/);
    expect(screen.getByText(/No previews yet/)).toBeTruthy();
    unmount();
    show(view([], ''));
    expect(screen.getByTestId('preview-settings').hasAttribute('open')).toBe(true);
  });
});

describe('Testers', () => {
  it('says where each person is: in a preview now, last seen in one, or never opened one', () => {
    render(<Testers view={view([preview({ testing: [
      { testerId: 't1', name: 'Rae', firstSeen: ago(500_000), lastSeen: ago(5_000), active: true },
      { testerId: 't2', name: 'Sam', firstSeen: ago(3_600_000), lastSeen: ago(1_800_000), active: false },
    ] })])} busy={false} act={vi.fn()} projectId="p1" />);
    const rows = screen.getAllByTestId('tester').map((el) => el.textContent ?? '');
    expect(rows[0]).toMatch(/Rae.*testing Skill instructions now/);
    expect(rows[1]).toMatch(/Sam.*last in Skill instructions 30 min ago/);
    expect(rows[2]).toMatch(/Ola.*has not opened a preview/);
  });
});
