/**
 * Testers → Builds & phones (Stage 3, built on this Mac). Every platform starts off; turning one on
 * shows its settings; Save sends exactly what was set; builds show each platform's state, a failed
 * one says why and opens its log; phones in use can be ended; the tools check says what is missing.
 * Nothing mentions GitHub.
 *
 * SIMPLE FOR THE OWNER (2026-12-16: "Remove what is done automatically. Make it simple for me too."):
 *   - the 10 settings the hub works out (AUTOMATIC below) are never asked for, whatever is turned on;
 *   - a platform is offered only when the project's repo holds that kind of app — a web app is
 *     offered the two phones-in-the-browser and nothing to build; a platform already turned on, or
 *     a repo this Mac cannot look at, is always shown;
 *   - the Android device is asked for only when the hub has more than one.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const calls = vi.hoisted(() => ({ update: vi.fn(), releases: vi.fn(), buildNow: vi.fn(), phones: vi.fn(), endPhone: vi.fn(), buildTools: vi.fn() }));
vi.mock('../../lib/testerApi', () => ({ testerApi: calls }));
import { Builds } from '../TestersTab';
import type { TesterView, BuildSettings } from '../../lib/testerApi';

const OFF: BuildSettings = {
  baseVersion: '',
  desktop: { enabled: false, appDir: '', mac: 'universal', windows: false, signingKeyPath: '', updaterPubkey: '', appleIdentity: '' },
  android: { enabled: false, command: '', dir: '', packageId: '' },
  ios: { enabled: false, command: '', dir: '', apiKeyId: '', apiIssuer: '', testflightLink: '' },
  sims: { ios: false, iosCommand: '', iosDir: '', iosDevice: 'iPhone 16 Pro', android: false, androidAvd: '', maxSessions: 2 },
};
type Detected = NonNullable<TesterView['detected']>;
const NATIVE: Detected = { tauriDir: 'apps/desk', androidDir: 'android', iosDir: 'ios', version: '1.4.0' };
const WEB_APP: Detected = { tauriDir: null, androidDir: null, iosDir: null, version: '0.4.2' };
const view = (builds: BuildSettings, running = true, detected: Detected | null = NATIVE) => ({
  enabled: true, detected, base: 'https://t.example.com', tunnel: { running } as TesterView['tunnel'],
  testers: [{ id: 't1', name: 'Dana', link: '', revokedAt: null, items: 0, createdAt: '' }],
  project: { projectId: 'p1', key: 'K', origins: [], appUrl: '', plannerAgentId: '', revokedAt: null, recipe: { command: '', setup: '', dir: '', path: '/', waitSec: 90, backendUrl: '' }, builds },
}) as TesterView;
const act = vi.fn(async (fn: () => Promise<unknown>) => { await fn(); });

beforeEach(() => {
  for (const f of Object.values(calls)) f.mockReset();
  act.mockClear();
  calls.releases.mockResolvedValue([]);
  calls.phones.mockResolvedValue([]);
  calls.update.mockResolvedValue({});
  calls.buildTools.mockResolvedValue({ ios: { ok: true, input: '', why: 'view-only: install AXe (brew install cameroncooke/axe/axe) or idb on the hub so testers can tap and type' }, android: { ok: true, avds: ['Pixel_9_Pro_XL'], why: '' } });
});

describe('Builds & phones', () => {
  it('starts all off, with no build button and no mention of GitHub', async () => {
    const { container } = render(<Builds view={view(OFF)} busy={false} act={act} projectId="p1" />);
    await waitFor(() => expect(calls.releases).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Build' })).toBeNull();
    expect(screen.queryByLabelText(/Updater signing key/)).toBeNull();
    expect(container.textContent).not.toMatch(/GitHub|Actions|workflow/i);
    expect(container.textContent).toMatch(/no CI, nothing billed/);
    expect(container.textContent).toMatch(/nothing to install/);
    expect(container.textContent).toMatch(/1\.4\.0-tester\.N/);
  });

  it('turning platforms on shows their settings, and Save sends exactly them', async () => {
    render(<Builds view={view(OFF)} busy={false} act={act} projectId="p1" />);
    fireEvent.click(screen.getByLabelText('Desktop app (Tauri)'));
    fireEvent.change(screen.getByLabelText(/Updater signing key/), { target: { value: '~/.tauri/t.key' } });
    fireEvent.click(screen.getByLabelText('Android emulator in the browser'));
    expect(screen.queryByLabelText('Android Virtual Device')).toBeNull();   // one device on the hub: nothing to choose
    fireEvent.click(screen.getByLabelText('iPhone simulator in the browser'));
    expect(await screen.findByText(/iPhone: view-only: install AXe/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(calls.update).toHaveBeenCalledTimes(1);
    const sent = calls.update.mock.calls[0][1].builds as BuildSettings;
    expect(sent.desktop).toMatchObject({ enabled: true, appDir: '', signingKeyPath: '~/.tauri/t.key', mac: 'universal' });
    expect(sent.sims).toMatchObject({ android: true, androidAvd: '', ios: true });
    expect(sent.baseVersion).toBe('');
    expect(sent.android.enabled).toBe(false);
  });

  it("builds: each platform's state; a failure says why and opens its log; a branch builds by hand", async () => {
    calls.releases.mockResolvedValue([{
      id: 'r1', seq: 1, version: '1.4.0-tester.1', featureName: 'Export', featureGoalId: 'g', branch: 'feature/export', commitSha: '', notes: '', status: 'ready',
      error: 'android: the Android build failed (exit 1) — see its log', createdAt: '', updatedAt: '', files: [],
      targets: [{ target: 'mac', status: 'done', error: '', log: '', startedAt: '', finishedAt: '' }, { target: 'android', status: 'failed', error: 'x', log: 'FAILURE: Build failed with an exception.', startedAt: '', finishedAt: '' }],
    }]);
    calls.buildNow.mockResolvedValue({ id: 'r2', seq: 2, version: '1.4.0-tester.2', featureName: 'x', featureGoalId: '', branch: 'feature/x', commitSha: '', notes: '', status: 'queued', error: '', createdAt: '', updatedAt: '', files: [], targets: [] });
    render(<Builds view={view({ ...OFF, desktop: { ...OFF.desktop, enabled: true }, android: { ...OFF.android, enabled: true, command: 'make' } }, false)} busy={false} act={act} projectId="p1" />);
    expect(await screen.findByText('1.4.0-tester.1')).toBeTruthy();
    expect(screen.getByText(/The tunnel is off/)).toBeTruthy();
    expect(screen.getByText('android: the Android build failed (exit 1) — see its log')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Android: failed' }));
    expect(screen.getByText('FAILURE: Build failed with an exception.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Build a pushed branch now'), { target: { value: 'feature/x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Build' }));
    expect(await screen.findByText('1.4.0-tester.2')).toBeTruthy();
    expect(calls.buildNow).toHaveBeenCalledWith('p1', 'feature/x');
  });

  it('phones in use show who has them and can be ended', async () => {
    calls.phones.mockResolvedValueOnce([{ id: 's1', testerId: 't1', releaseId: 'r1', platform: 'ios', deviceName: 'iPhone 16 Pro · iOS 18.0', status: 'live', error: '', lastSeen: '', createdAt: '', endedAt: null }]).mockResolvedValue([]);
    calls.endPhone.mockResolvedValue({});
    render(<Builds view={view({ ...OFF, sims: { ...OFF.sims, ios: true, iosCommand: 'x' } })} busy={false} act={act} projectId="p1" />);
    expect(await screen.findByText(/iPhone 16 Pro · iOS 18\.0 · Dana · live/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'End' }));
    await waitFor(() => expect(calls.endPhone).toHaveBeenCalledWith('s1'));
    await waitFor(() => expect(screen.queryByText(/Dana · live/)).toBeNull());
  });

  const ALL_ON: BuildSettings = {
    baseVersion: '',
    desktop: { ...OFF.desktop, enabled: true, windows: true },
    android: { ...OFF.android, enabled: true, command: 'make android' },
    ios: { ...OFF.ios, enabled: true, command: 'make ipa' },
    sims: { ...OFF.sims, ios: true, iosCommand: 'make sim', android: true },
  };
  /** What the hub works out itself (server: lib/tester/build-detect.ts) — never a field. */
  const AUTOMATIC = [
    /Base version/, /App folder/, /Mac build/, /Apple signing identity/, /Package id/,
    /Folder in the repo/, /^Simulator$/, /Phones at once/, /Android Virtual Device/, /src-tauri/,
  ];
  const BUILT = ['Desktop app (Tauri)', 'Android (.apk testers download)', 'iPhone → TestFlight'];
  const PHONES = ['iPhone simulator in the browser', 'Android emulator in the browser'];

  it('never asks for what the hub works out — all 10, with everything turned on', async () => {
    render(<Builds view={view(ALL_ON)} busy={false} act={act} projectId="p1" />);
    await waitFor(() => expect(calls.buildTools).toHaveBeenCalled());
    await screen.findByText(/Android: ready/);
    const labels = [...document.querySelectorAll('label')].map((l) => l.textContent ?? '');
    const asked = AUTOMATIC.filter((re) => labels.some((l) => re.test(l)));
    expect(asked).toEqual([]);
    // What only the owner knows is still asked: 4 commands, the updater key pair, the TestFlight account.
    for (const l of [/^Build command/, /^Simulator build command/, /Updater signing key/, /Updater public key/, /TestFlight public link/, /App Store Connect key id/, /Issuer id/]) {
      expect(labels.filter((x) => l.test(x)).length, String(l)).toBeGreaterThan(0);
    }
    expect(document.querySelectorAll('[data-testid="builds"] input:not([type=checkbox]), [data-testid="builds"] select').length).toBe(9);   // 8 of those + the branch to build
  });

  it('offers only what the project is: a web app gets the phones and nothing to build', async () => {
    const offered = (detected: Detected | null, builds = OFF) => {
      const { unmount } = render(<Builds view={view(builds, true, detected)} busy={false} act={act} projectId="p1" />);
      const got = [...BUILT, ...PHONES].filter((l) => screen.queryByLabelText(l));
      const text = document.querySelector('[data-testid="builds"]')!.textContent ?? '';
      unmount();
      return { got, text };
    };
    expect(offered(WEB_APP).got).toEqual(PHONES);
    expect(offered(WEB_APP).text).toMatch(/web app.*nothing to build.*nothing to install/);
    expect(offered(WEB_APP).text).not.toMatch(/TestFlight|Tauri|\.apk|tester\.N/);
    expect(offered(NATIVE).got).toEqual([...BUILT, ...PHONES]);
    expect(offered({ ...WEB_APP, androidDir: 'android' }).got).toEqual([BUILT[1], ...PHONES]);
    expect(offered(null).got, 'a repo this Mac cannot look at: everything').toEqual([...BUILT, ...PHONES]);
    expect(offered(WEB_APP, { ...OFF, ios: { ...OFF.ios, enabled: true } }).got, 'already turned on: never hidden').toEqual([BUILT[2], ...PHONES]);
  });

  it('asks which Android device only when the hub has more than one', async () => {
    calls.buildTools.mockResolvedValue({ ios: { ok: true, input: 'axe', why: '' }, android: { ok: true, avds: ['Pixel_9', 'Tablet_11'], why: '' } });
    render(<Builds view={view({ ...OFF, sims: { ...OFF.sims, android: true } }, true, WEB_APP)} busy={false} act={act} projectId="p1" />);
    await screen.findByRole('option', { name: 'Tablet_11' });
    fireEvent.change(screen.getByLabelText('Android device'), { target: { value: 'Tablet_11' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((calls.update.mock.calls[0][1].builds as BuildSettings).sims.androidAvd).toBe('Tablet_11');
  });
});
