/**
 * Testers → Desktop installs (Stage 3). Off: one button turns it on. On: the workflow can be added,
 * the two NeonCore secrets copied (the publish key never shown), the owner's signing secrets listed,
 * and each build shows its version, state and — when it failed — why.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const calls = vi.hoisted(() => ({ update: vi.fn(), releases: vi.fn(), desktopWorkflow: vi.fn(), addWorkflow: vi.fn(), buildNow: vi.fn() }));
vi.mock('../../lib/testerApi', () => ({ testerApi: calls }));
import { Desktop } from '../TestersTab';
import type { TesterView } from '../../lib/testerApi';

const view = (kind: '' | 'tauri', running = true) => ({
  enabled: true, base: 'https://t.example.com', tunnel: { running } as TesterView['tunnel'],
  project: { projectId: 'p1', key: 'K', origins: [], appUrl: '', plannerAgentId: '', revokedAt: null,
    recipe: { command: '', setup: '', dir: '', path: '/', waitSec: 90, backendUrl: '' }, desktop: { kind, baseVersion: '1.4.0', appDir: '' } },
}) as TesterView;

const act = vi.fn(async (fn: () => Promise<unknown>) => { await fn(); });
beforeEach(() => {
  for (const f of Object.values(calls)) f.mockReset();
  act.mockClear();
  calls.releases.mockResolvedValue([
    { id: 'r2', seq: 2, version: '1.4.0-tester.2', featureName: 'Dark mode', branch: 'feature/dark', repo: 'acme/desk', runId: '9', notes: '', status: 'failed', error: 'the CI build failed — see …', createdAt: '', updatedAt: '', files: [] },
    { id: 'r1', seq: 1, version: '1.4.0-tester.1', featureName: 'Export', branch: 'feature/export', repo: 'acme/desk', runId: '8', notes: '', status: 'ready', error: '', createdAt: '', updatedAt: '',
      files: [{ platform: 'darwin-aarch64', role: 'installer', name: 'a.dmg', bytes: 1 }, { platform: 'darwin-aarch64', role: 'update', name: 'a.tar.gz', bytes: 1 }, { platform: 'windows-x86_64', role: 'installer', name: 'b.exe', bytes: 1 }] },
  ]);
  calls.desktopWorkflow.mockResolvedValue({ path: '.github/workflows/neoncore-tester-build.yml', yaml: 'name: x', secrets: { NEONCORE_HUB_URL: 'https://t.example.com/api/t/K', NEONCORE_PUBLISH_KEY: 'SECRETKEY' } });
  calls.addWorkflow.mockResolvedValue({ path: '/repo/.github/workflows/neoncore-tester-build.yml' });
  calls.update.mockResolvedValue({});
});

describe('Desktop installs', () => {
  it('off: explains it and turns it on as Tauri', () => {
    render(<Desktop view={view('')} busy={false} act={act} projectId="p1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Turn on desktop installs' }));
    expect(calls.update).toHaveBeenCalledWith('p1', { desktop: { kind: 'tauri' } });
    expect(calls.releases).not.toHaveBeenCalled();
  });

  it('on: the workflow, the secrets (publish key hidden), the signing list, and each build', async () => {
    render(<Desktop view={view('tauri', false)} busy={false} act={act} projectId="p1" />);
    expect(await screen.findByText('1.4.0-tester.2')).toBeTruthy();
    expect(screen.getByText('https://t.example.com/api/t/K')).toBeTruthy();
    expect(screen.queryByText('SECRETKEY'), 'the publish key is never shown').toBeNull();
    expect(screen.getByText(/TAURI_SIGNING_PRIVATE_KEY$/)).toBeTruthy();
    expect(screen.getByText(/The tunnel is off/)).toBeTruthy();
    expect(screen.getByText('the CI build failed — see …')).toBeTruthy();
    expect(screen.getByText('darwin-aarch64 · windows-x86_64')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add the build workflow' }));
    await waitFor(() => expect(calls.addWorkflow).toHaveBeenCalledWith('p1'));
    expect(await screen.findByText(/^Added .*neoncore-tester-build.yml — commit and push it/)).toBeTruthy();
  });

  it('builds a branch by hand and lists it', async () => {
    calls.buildNow.mockResolvedValue({ id: 'r3', seq: 3, version: '1.4.0-tester.3', featureName: '', branch: 'feature/x', repo: 'acme/desk', runId: '', notes: '', status: 'building', error: '', createdAt: '', updatedAt: '', files: [] });
    render(<Desktop view={view('tauri')} busy={false} act={act} projectId="p1" />);
    await screen.findByText('1.4.0-tester.1');
    fireEvent.change(screen.getByLabelText('Build a pushed branch now'), { target: { value: 'feature/x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Build' }));
    expect(await screen.findByText('1.4.0-tester.3')).toBeTruthy();
    expect(calls.buildNow).toHaveBeenCalledWith('p1', 'feature/x');
  });
});
