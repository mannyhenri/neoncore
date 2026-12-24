/**
 * Release → "release it the way this project ships" (2.2.3).
 *
 * REQUESTED: "on release can we automatically create in this section for the project a way to release
 * it based on the project type, neoncore should explore the project and understand where and how it
 * should be released to production and offer options the user can click on for release."
 *
 * SCOPE — 5 things × their states:
 *   D1 the plan — 4 states: none / pending / failed / ready
 *   D2 exploring — the cartridge is never picked for the person: 2 states (unpicked: cannot ask / picked: asks that one)
 *   D3 an option card — 9 facts: title, where, how, steps, commands, needs (NAMES), proof, undo, risk; 1 of 2 recommended
 *   D4 the click — 4 combinations of version × cartridge; only both can go
 *   D5 the releases run — 3 statuses: running / done / failed; while one runs nothing else can start
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import type { Agent, Project, ProjectRelease, ReleaseOption, ReleasePlan, ReleasePlanView } from '../../types';

const getReleasePlan = vi.fn();
const exploreRelease = vi.fn();
const startRelease = vi.fn();
vi.mock('../../lib/api', () => ({ api: {
  getReleasePlan: (...a: unknown[]) => getReleasePlan(...a), exploreRelease: (...a: unknown[]) => exploreRelease(...a), startRelease: (...a: unknown[]) => startRelease(...a),
} }));
import { ReleasePanel } from '../ReleasePanel';

const project = { id: 'p1', name: 'Shop', primaryRepo: '/code/shop', cartridges: ['/code/shop'] } as unknown as Project;
const agents = [
  { id: 'a1', name: 'box/shop', repoName: 'shop', repoPath: '/code/shop', agentType: 'claude', status: 'idle', mode: 'auto' },
  { id: 'a2', name: 'box/api', repoName: 'api', repoPath: '/code/api', agentType: 'codex', status: 'working', mode: 'auto' },
  { id: 'a3', name: 'box/gone', repoName: 'gone', repoPath: '/code/gone', agentType: 'claude', status: 'offline', mode: 'auto' },
] as unknown as Agent[];
const detected = { version: '3.4.0', desktop: true, android: false, ios: false, files: ['vercel.json', 'package.json'] };
const option = (o: Partial<ReleaseOption>): ReleaseOption => ({
  id: 'o1', title: 'Deploy the site to Vercel', where: 'Vercel (production)', how: 'vercel.json at the root', kind: 'web',
  steps: ['Build the site', 'Promote the build'], commands: ['npx vercel deploy --prod --token $VERCEL_TOKEN'], needs: ['VERCEL_TOKEN'],
  verify: 'The home page answers 200', undo: 'Promote the previous deployment', risk: 'low', recommended: true, ...o,
});
const plan = (o: Partial<ReleasePlan>): ReleasePlan => ({
  id: 'pl1', projectId: 'p1', agentId: 'a1', agentName: 'box/shop', status: 'ready', projectType: 'Web app with a desktop build',
  summary: 'It runs on Vercel; the desktop app is built by hand.', evidence: ['vercel.json', '.github/workflows/release.yml'],
  options: [option({}), option({ id: 'o2', title: 'Publish the desktop app', where: 'GitHub Releases', kind: 'desktop', risk: 'high', recommended: false, needs: ['Apple Developer account'], commands: ['npm run tauri build'] })],
  notes: [], error: '', createdAt: '2026-12-21T10:00:00.000Z', completedAt: '2026-12-21T10:02:00.000Z', ...o,
});
const rel = (o: Partial<ProjectRelease>): ProjectRelease => ({
  id: 'r1', projectId: 'p1', planId: 'pl1', optionId: 'o1', title: 'Deploy the site to Vercel', where: 'Vercel (production)', agentId: 'a1', agentName: 'box/shop',
  version: '3.5.0', status: 'done', detail: 'Deployed and checked.', url: 'https://shop.example', error: '', shipped: 2, startedAt: '2026-12-21T11:00:00.000Z', finishedAt: '2026-12-21T11:05:00.000Z', ...o,
});
const show = async (v: Partial<ReleasePlanView>) => {
  getReleasePlan.mockResolvedValue({ plan: null, releases: [], detected, ...v });
  const out = render(<ReleasePanel project={project} agents={agents} version={0} onChanged={vi.fn()} />);
  await screen.findByTestId('release-panel');
  return out;
};
const state = () => screen.getByTestId('release-panel').getAttribute('data-plan');
const card = (title: string) => screen.getByText(title).closest('[data-testid="release-option"]') as HTMLElement;

beforeEach(() => { getReleasePlan.mockReset(); exploreRelease.mockReset(); startRelease.mockReset(); });

describe('D1 · the plan, in each of its 4 states', () => {
  it('none: says what the repo itself shows, and offers to explore', async () => {
    await show({});
    expect(state()).toBe('none');
    expect(screen.getByTestId('release-signs').textContent).toMatch(/version 3\.4\.0/);
    expect(screen.getByTestId('release-signs').textContent).toMatch(/desktop app/);
    expect(screen.getByTestId('release-signs').textContent).toMatch(/vercel\.json/);
    expect(screen.getByRole('button', { name: /Explore how to release/ })).toBeTruthy();
    expect(screen.queryAllByTestId('release-option')).toHaveLength(0);
  });
  it('pending: says who is reading, and that nothing is changed or deployed', async () => {
    await show({ plan: plan({ status: 'pending', options: [], projectType: '', summary: '' }) });
    expect(state()).toBe('pending');
    expect(screen.getByTestId('release-waiting').textContent).toMatch(/box\/shop is reading the project.*changes nothing and deploys nothing/);
    expect(screen.getByRole('progressbar')).toBeTruthy();
  });
  it('failed: shows why, and offers to explore again', async () => {
    await show({ plan: plan({ status: 'failed', options: [], error: 'the cartridge went silent' }) });
    expect(state()).toBe('failed');
    expect(screen.getByRole('alert').textContent).toMatch(/the cartridge went silent/);
    expect(screen.getByRole('button', { name: /Explore again/ })).toBeTruthy();
  });
  it('ready: the project type, where it runs, what was read, and one card per option', async () => {
    await show({ plan: plan({ notes: ['1 option was dropped: it had no steps'] }) });
    expect(state()).toBe('ready');
    expect(screen.getByText('Web app with a desktop build')).toBeTruthy();
    expect(screen.getByText('It runs on Vercel; the desktop app is built by hand.')).toBeTruthy();
    expect(screen.getByTestId('release-evidence').textContent).toMatch(/vercel\.json.*release\.yml/);
    expect(screen.getByTestId('release-notes').textContent).toMatch(/1 option was dropped/);
    expect(screen.getAllByTestId('release-option')).toHaveLength(2);
  });
});

describe('D2 · exploring: the cartridge is never picked for you', () => {
  it('starts unpicked and cannot ask; picked, it asks that cartridge and no other', async () => {
    exploreRelease.mockResolvedValue({ plan: plan({ status: 'pending' }), queued: false });
    await show({});
    const pick = screen.getByLabelText('Cartridge that explores the project') as HTMLSelectElement;
    const go = screen.getByRole('button', { name: /Explore how to release/ }) as HTMLButtonElement;
    expect(pick.value).toBe('');
    expect(go.disabled).toBe(true);
    // Offline cartridges are not offered: 2 of the 3, plus the unpicked line.
    expect([...pick.options].map((o) => o.value)).toEqual(['', 'a1', 'a2']);
    fireEvent.change(pick, { target: { value: 'a2' } });
    expect(go.disabled).toBe(false);
    fireEvent.click(go);
    await waitFor(() => expect(exploreRelease).toHaveBeenCalledTimes(1));
    expect(exploreRelease).toHaveBeenCalledWith('p1', 'a2');
  });
  it('shows what the server refused', async () => {
    exploreRelease.mockRejectedValue(new Error('that cartridge is busy'));
    await show({});
    fireEvent.change(screen.getByLabelText('Cartridge that explores the project'), { target: { value: 'a1' } });
    fireEvent.click(screen.getByRole('button', { name: /Explore how to release/ }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/that cartridge is busy/);
  });
});

describe('D3 · an option card', () => {
  it('shows the 9 facts of each option, and marks the 1 of 2 that is recommended', async () => {
    await show({ plan: plan({}) });
    const a = card('Deploy the site to Vercel');
    for (const fact of ['Deploy the site to Vercel', 'Vercel (production)', 'vercel.json at the root', 'Build the site', 'Promote the build',
      'npx vercel deploy --prod --token $VERCEL_TOKEN', 'VERCEL_TOKEN', 'The home page answers 200', 'Promote the previous deployment']) {
      expect(within(a).getAllByText(fact, { exact: false }).length, fact).toBeGreaterThan(0);
    }
    expect(a.getAttribute('data-risk')).toBe('low');
    expect(card('Publish the desktop app').getAttribute('data-risk')).toBe('high');
    expect(within(card('Publish the desktop app')).getByText(/Apple Developer account/)).toBeTruthy();
    expect(screen.getAllByTestId('release-recommended')).toHaveLength(1);
    expect(within(a).getByTestId('release-recommended')).toBeTruthy();
    expect(within(a).getByTestId('release-needs').textContent).toMatch(/names only/i);
  });
});

describe('D4 · the click', () => {
  it('needs a version and a cartridge you picked — 4 combinations, only both can go', async () => {
    startRelease.mockResolvedValue({ release: rel({ status: 'running' }), queued: false });
    await show({ plan: plan({}) });
    const a = card('Deploy the site to Vercel');
    expect(within(a).queryByLabelText('Version to release')).toBeNull();
    fireEvent.click(within(a).getByRole('button', { name: 'Release this way' }));
    const version = within(a).getByLabelText('Version to release') as HTMLInputElement;
    const pick = within(a).getByLabelText('Cartridge that runs the release') as HTMLSelectElement;
    const go = () => within(a).getByTestId('release-go') as HTMLButtonElement;
    expect(version.value).toBe('');
    expect(version.placeholder).toMatch(/3\.4\.0/);
    expect(pick.value).toBe('');
    const combos: [string, string, boolean][] = [['', '', true], ['3.5.0', '', true], ['', 'a1', true], ['3.5.0', 'a1', false]];
    for (const [v, c, disabled] of combos) {
      fireEvent.change(version, { target: { value: v } });
      fireEvent.change(pick, { target: { value: c } });
      expect(go().disabled, `${v}|${c}`).toBe(disabled);
    }
    expect(go().textContent).toMatch(/Release 3\.5\.0/);
    fireEvent.click(go());
    await waitFor(() => expect(startRelease).toHaveBeenCalledTimes(1));
    expect(startRelease).toHaveBeenCalledWith('p1', { planId: 'pl1', optionId: 'o1', agentId: 'a1', version: '3.5.0' });
  });
  it('opening one card leaves the other closed, and Cancel closes it', async () => {
    await show({ plan: plan({}) });
    fireEvent.click(within(card('Publish the desktop app')).getByRole('button', { name: 'Release this way' }));
    expect(screen.getAllByLabelText('Version to release')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Version to release')).toBeNull();
  });
});

describe('D5 · the releases run', () => {
  it('shows each of the 3 statuses for what it is', async () => {
    await show({ plan: plan({}), releases: [
      rel({ id: 'r3', status: 'running', version: '3.6.0', finishedAt: null, detail: '', url: '', shipped: 0 }),
      rel({ id: 'r2', status: 'failed', version: '3.5.1', error: 'the build step exited 1', detail: '', url: '', shipped: 0 }),
      rel({}),
    ] });
    const rows = screen.getAllByTestId('release-run');
    expect(rows.map((r) => r.getAttribute('data-status'))).toEqual(['running', 'failed', 'done']);
    expect(rows[0].textContent).toMatch(/3\.6\.0.*box\/shop is releasing it/);
    expect(rows[1].textContent).toMatch(/3\.5\.1.*Did not go out.*the build step exited 1/);
    expect(rows[2].textContent).toMatch(/3\.5\.0.*Released.*2 changelog entries shipped in it.*Deployed and checked\./);
    expect(within(rows[2]).getByRole('link').getAttribute('href')).toBe('https://shop.example');
  });
  it('while one runs, no other release can be started (2 of 2 options held)', async () => {
    await show({ plan: plan({}), releases: [rel({ status: 'running', finishedAt: null })] });
    const buttons = screen.getAllByRole('button', { name: 'Release this way' }) as HTMLButtonElement[];
    expect(buttons.map((b) => b.disabled)).toEqual([true, true]);
  });
  it('with none run, there is no history', async () => {
    await show({ plan: plan({}) });
    expect(screen.queryAllByTestId('release-run')).toHaveLength(0);
  });
});
