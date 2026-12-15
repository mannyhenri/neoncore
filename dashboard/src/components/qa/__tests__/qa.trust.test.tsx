/**
 * MAKE QA TRUSTWORTHY (NeonCore 2.0 plan) — the QA section's parts:
 *   1. "Add a project picker to the QA target setup."
 *   4a. "Let QA start the app itself" — the target's start command, its folder and how long to wait.
 *   4b. "add 'Send to triage' on findings."
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react';

vi.mock('../../../hooks/useSocket', () => ({ useSocket: () => ({ connected: true }) }));

import { QaPage } from '../QaPage';
import { TargetSettings, blankTarget } from '../TargetSettings';
import { FindingsTab } from '../FindingsTab';
import { qaApi, normTarget, normFinding, type QaApi } from '../../../lib/qaApi';
import type { QaFinding, QaTarget } from '../types';

afterEach(() => { cleanup(); vi.restoreAllMocks(); try { localStorage.clear(); } catch { /* none */ } });

const PROJECTS = [{ id: 'p1', name: 'Beam' }, { id: 'p2', name: 'FacetDB' }];
const TARGET: QaTarget = {
  ...blankTarget(), id: 't1', name: 'Demo app', baseUrl: 'http://localhost:4061', allowHosts: ['localhost:4061'], agentId: 'a1',
};
const FINDING: QaFinding = {
  id: 'f1', runId: 'r2', targetId: 't1', signature: 'sig', severity: 'high', kind: 'console-error', title: 'Reports list throws',
  detail: 'TypeError', page: '/reports', steps: ['Open Reports'], sentences: ['Open the reports list.'], status: 'open', seenCount: 1, triage: null,
};

describe('1. the project picker', () => {
  it('lists the projects; a new target picks one, and it is saved', () => {
    const onSave = vi.fn();
    render(<TargetSettings initial={{ ...blankTarget(), name: 'Demo', baseUrl: 'http://localhost:4061' }} agents={[]} projects={PROJECTS} onSave={onSave} />);
    const pick = screen.getByRole('combobox', { name: 'Project' }) as HTMLSelectElement;
    expect([...pick.options].map((o) => o.textContent)).toEqual(['No project', 'Beam', 'FacetDB']);
    fireEvent.change(pick, { target: { value: 'p2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save target' }));
    expect(onSave.mock.calls[0][0].projectId).toBe('p2');
  });
  it('shows the project a target is linked to', () => {
    render(<TargetSettings initial={{ ...TARGET, projectId: 'p1' }} agents={[]} projects={PROJECTS} onSave={vi.fn()} />);
    expect((screen.getByRole('combobox', { name: 'Project' }) as HTMLSelectElement).value).toBe('p1');
  });
});

describe('4a. QA starts the app', () => {
  it('the start command, its folder and the wait are saved; the wait stays 1–600 seconds', () => {
    const onSave = vi.fn();
    render(<TargetSettings initial={{ ...blankTarget(), name: 'Demo', baseUrl: 'http://localhost:4061' }} agents={[]} projects={PROJECTS} onSave={onSave} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Start command' }), { target: { value: 'npm run dev' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Start in folder' }), { target: { value: '/code/app' } });
    const wait = screen.getByRole('spinbutton', { name: 'Seconds to wait for it' });
    fireEvent.change(wait, { target: { value: '900' } });
    expect((wait as HTMLInputElement).value).toBe('600');
    fireEvent.click(screen.getByRole('button', { name: 'Save target' }));
    expect(onSave.mock.calls[0][0]).toMatchObject({ startCommand: 'npm run dev', startDir: '/code/app', startWaitSec: 600 });
  });
  it('a target from the server keeps its start settings', () => {
    expect(normTarget({ startCommand: 'npm start', startDir: '', startWaitSec: 30 })).toMatchObject({ startCommand: 'npm start', startDir: '', startWaitSec: 30 });
    expect(normTarget({})).toMatchObject({ startCommand: '', startDir: '', startWaitSec: 60 });
  });
  it('"every test on its own data" needs a start command, and is saved', () => {
    const onSave = vi.fn();
    render(<TargetSettings initial={{ ...blankTarget(), name: 'Demo', baseUrl: 'http://localhost:4061' }} agents={[]} projects={PROJECTS} onSave={onSave} />);
    const own = screen.getByRole('checkbox', { name: 'Every test on its own data' }) as HTMLInputElement;
    expect(own.disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: 'Start command' }), { target: { value: 'npm run dev' } });
    expect(own.disabled).toBe(false);
    fireEvent.click(own);
    fireEvent.click(screen.getByRole('button', { name: 'Save target' }));
    expect(onSave.mock.calls[0][0]).toMatchObject({ startCommand: 'npm run dev', isolate: true });
    expect(normTarget({ isolate: true })).toMatchObject({ isolate: true });
    expect(normTarget({})).toMatchObject({ isolate: false });
  });
});

describe('4b. Send to triage', () => {
  const tab = (findings: QaFinding[], sources: { id: string; name: string }[], onSendToTriage = vi.fn()) => {
    render(<FindingsTab findings={findings} target={TARGET} onExplore={vi.fn()} onAddTest={vi.fn()} onDismiss={vi.fn()}
      triageSources={sources} onSendToTriage={onSendToTriage} />);
    return onSendToTriage;
  };
  it('one triage source: the button sends the finding there', () => {
    const send = tab([FINDING], [{ id: 's1', name: 'In-house' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Send to triage' }));
    expect(send).toHaveBeenCalledWith(FINDING, 's1');
  });
  it('several sources: you pick which', () => {
    const send = tab([FINDING], [{ id: 's1', name: 'In-house' }, { id: 's2', name: 'Acme Jira' }]);
    fireEvent.change(screen.getByRole('combobox', { name: 'Triage source' }), { target: { value: 's2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send to triage' }));
    expect(send).toHaveBeenCalledWith(FINDING, 's2');
  });
  it('no source: the button says triage is not set up', () => {
    tab([FINDING], []);
    const b = screen.getByRole('button', { name: 'Send to triage' }) as HTMLButtonElement;
    expect(b.disabled).toBe(true);
    expect(b.title).toMatch(/Set up triage/);
  });
  it('a finding already sent says where it went, and cannot be sent again', () => {
    tab([{ ...FINDING, triage: { issueId: 'i1', key: 'QA-F1', sourceId: 's1' } }], [{ id: 's1', name: 'In-house' }]);
    expect(screen.getByText(/In triage · QA-F1/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send to triage' })).toBeNull();
  });
  it('a finding from the server keeps where it went', () => {
    expect(normFinding({ triage: { issueId: 'i1', key: 'QA-F1', sourceId: 's1' } }).triage).toEqual({ issueId: 'i1', key: 'QA-F1', sourceId: 's1' });
    expect(normFinding({}).triage).toBeNull();
  });
});

describe('the QA page wires them to the server', () => {
  it('the projects and the triage sources are loaded; sending a finding calls the server and reloads the findings', async () => {
    const api = {
      ...qaApi,
      targets: vi.fn().mockResolvedValue([TARGET]),
      tests: vi.fn().mockResolvedValue([]), runs: vi.fn().mockResolvedValue([]), repairs: vi.fn().mockResolvedValue([]),
      journeys: vi.fn().mockResolvedValue({ journeys: [], coverage: { covered: 0, total: 0 }, sessions: 0 }),
      findings: vi.fn().mockResolvedValue([FINDING]),
      features: vi.fn().mockResolvedValue([]),
      projects: vi.fn().mockResolvedValue(PROJECTS),
      triageSources: vi.fn().mockResolvedValue([{ id: 's1', name: 'In-house' }]),
      sendToTriage: vi.fn().mockResolvedValue({ id: 'i1', issueKey: 'QA-F1' }),
    } as unknown as QaApi;
    render(<QaPage api={api} origin="http://localhost:4040" />);
    const findingsTab = await screen.findByRole('tab', { name: /^Findings/ });
    await act(async () => { fireEvent.click(findingsTab); });
    const card = await screen.findByText('Reports list throws');
    await act(async () => { fireEvent.click(within(card.closest('[data-qa-finding]') as HTMLElement).getByRole('button', { name: 'Send to triage' })); });
    expect(api.sendToTriage).toHaveBeenCalledWith('f1', 's1');
    expect((api.findings as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(1);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Target settings' })); });
    expect([...(screen.getByRole('combobox', { name: 'Project' }) as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(['No project', 'Beam', 'FacetDB']);
  });
});
