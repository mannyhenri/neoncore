/**
 * THE TRIAGE SECTION — set-based over its registries (docs/plans/bug-triage.md):
 *   every tab (TRIAGE_TABS) renders a loading state, an empty state and a populated state;
 *   the board's six columns render, and every issue lands in exactly one of them for every stage
 *   and state it can be in;
 *   every art slot (TRIAGE_ART) falls back to its Night Glass stand-in when the image is missing;
 *   the source form takes the Jira login as ENV NAMES only — never a token or value field;
 *   the pause switch PUTs /api/triage/settings; Retry / Hand over / Reopen / Close / Approve & merge POST their endpoints.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react';

vi.mock('../../../hooks/useSocket', () => ({ useSocket: () => ({ connected: true }) }));

import { TriagePage, TRIAGE_TABS, type TriageTabKey } from '../TriagePage';
import { TRIAGE_ART, TRIAGE_ART_NAMES, TriageArt } from '../art';
import { TRIAGE_STAGES, TRIAGE_BOARD_COLUMNS, TRIAGE_COLUMN_KEYS, columnFor } from '../stages';
import { SourceSettings, blankSource } from '../SourceSettings';
import { triageApi, type TriageApi } from '../../../lib/triageApi';
import { TRIAGE_ISSUE_STATES, type TriageIssue, type TriageIssueDetail, type TriageMetrics, type TriageSource, type TriageStage } from '../types';

afterEach(() => { cleanup(); vi.restoreAllMocks(); try { localStorage.clear(); } catch { /* none */ } });

const SOURCE: TriageSource = {
  id: 's1', name: 'Demo Jira', jiraBaseUrl: 'http://localhost:4071', authEnv: { email: 'JIRA_EMAIL', token: 'JIRA_API_TOKEN' },
  projects: ['DEMO'], issueTypes: ['Bug'], repoFor: { DEMO: '/tmp/demo' }, reporters: 'internal', transitions: false,
  protectedPaths: ['**/auth/**'], limits: { maxFiles: 5, maxLines: 200, minutesPerIssue: 30, dispatchesPerIssue: 8, reviewRounds: 2 },
  pollSeconds: 60, webhookSecretEnv: '', triageAgentId: 'a1', codeAgentType: 'claude',
};
const ISSUE: TriageIssue = {
  id: 'i1', sourceId: 's1', jiraKey: 'DEMO-1', jiraUrl: 'http://localhost:4071/browse/DEMO-1', summary: 'Total is wrong on the invoice',
  reporter: 'Ana', stage: 'reproduce', state: 'working', outcome: 'plausible', labels: ['ai-triaged'], project: 'Demo Shop', repo: '/tmp/demo', prUrl: '',
  reportedAt: '2026-11-21T10:00:00Z', updatedAt: '2026-11-21T10:05:00Z', firstResponseAt: '2026-11-21T10:01:00Z', agentMinutes: 0.42, dispatches: 3,
};
const DETAIL: TriageIssueDetail = {
  ...ISSUE,
  events: [
    { id: 'e1', issueId: 'i1', at: '2026-11-21T10:00:30Z', stage: 'intake', kind: 'stage', title: 'Queued for triage', reason: '', detail: '', template: '', agentMinutes: 0 },
    { id: 'e2', issueId: 'i1', at: '2026-11-21T10:01:00Z', stage: 'intake', kind: 'message', title: 'Report received', reason: '', detail: 'Thanks Ana — we are looking at it.', template: 'received', agentMinutes: 0 },
    { id: 'e3', issueId: 'i1', at: '2026-11-21T10:03:00Z', stage: 'reproduce', kind: 'verify', title: 'Reproduction test run', reason: '', detail: '1 failed', ok: false, template: '', agentMinutes: 0 },
    { id: 'e4', issueId: 'i1', at: '2026-11-21T10:04:00Z', stage: 'fix', kind: 'guardrail', title: 'Refused: the fix touches a protected path', reason: 'src/auth/session.ts', detail: '', template: '', agentMinutes: 0 },
  ],
  requests: [],
};
const METRICS: TriageMetrics = {
  issues: 10, triagedNoHuman: 0.8, prsOpened: 4, mergedWithoutRework: 0.75, falseNotABug: 0, firstResponseMinutes: 2, fixReleasedHours: 30, agentMinutesPerIssue: 0.9,
};
const NO_METRICS: TriageMetrics = { issues: 0, triagedNoHuman: null, prsOpened: 0, mergedWithoutRework: null, falseNotABug: null, firstResponseMinutes: null, fixReleasedHours: null, agentMinutesPerIssue: null };

function fakeApi(populated: boolean, overrides: Partial<TriageApi> = {}): TriageApi {
  return {
    ...triageApi,
    sources: vi.fn().mockResolvedValue([SOURCE]),
    settings: vi.fn().mockResolvedValue({ paused: false, dailyDispatchCap: 100, dispatchesToday: 7 }),
    issues: vi.fn().mockResolvedValue(populated ? [ISSUE] : []),
    issue: vi.fn().mockResolvedValue(DETAIL),
    metrics: vi.fn().mockResolvedValue(populated ? METRICS : NO_METRICS),
    ...overrides,
  } as TriageApi;
}

/** What each tab shows when it has records — one marker per tab, keyed by the registry. */
const POPULATED: Record<TriageTabKey, string> = {
  board: '[data-triage-issue="i1"]',
  issue: '[data-triage-detail="i1"]',
  messages: '[data-triage-messages="i1"]',
  metrics: '[data-triage-metric="triagedNoHuman"]',
};

async function openTab(api: TriageApi, key: TriageTabKey) {
  const utils = render(<TriagePage api={api} origin="http://localhost:4040" />);
  const label = TRIAGE_TABS.find((t) => t.key === key)!.label;
  const tab = await screen.findByRole('tab', { name: new RegExp(`^${label}`) });
  await act(async () => { fireEvent.click(tab); });
  return utils;
}

describe('every Triage tab', () => {
  it('the registry is the four views', () => {
    expect(TRIAGE_TABS.map((t) => t.key)).toEqual(['board', 'issue', 'messages', 'metrics']);
    expect(Object.keys(POPULATED).sort()).toEqual(TRIAGE_TABS.map((t) => t.key).sort());
  });

  for (const t of TRIAGE_TABS) {
    it(`${t.key}: empty state`, async () => {
      const { container } = await openTab(fakeApi(false), t.key);
      await waitFor(() => expect(container.querySelector('[data-triage-empty]')).not.toBeNull());
      expect(container.querySelector(POPULATED[t.key])).toBeNull();
    });

    it(`${t.key}: populated state`, async () => {
      const { container } = await openTab(fakeApi(true), t.key);
      await waitFor(() => expect(container.querySelector(POPULATED[t.key])).not.toBeNull());
      expect(container.querySelector('[data-triage-empty]')).toBeNull();
    });

    it(`${t.key}: loading state`, async () => {
      const never = () => new Promise<never>(() => {});
      const { container } = await openTab(fakeApi(true, { issues: never, metrics: never, issue: never } as Partial<TriageApi>), t.key);
      expect(container.querySelector('[data-triage-loading]')).not.toBeNull();
    });
  }

  it('the issue timeline shows every kind it was given, and a failed verification as failed', async () => {
    const { container } = await openTab(fakeApi(true), 'issue');
    await waitFor(() => expect(container.querySelector('[data-triage-timeline]')).not.toBeNull());
    for (const k of ['stage', 'message', 'verify', 'guardrail']) expect(container.querySelector(`[data-triage-event="${k}"]`)).not.toBeNull();
    expect(container.querySelector('[data-triage-event="verify"]')!.getAttribute('data-ok')).toBe('false');
  });
});

describe('the board', () => {
  // SIX COLUMNS (the owner, 2026-12-17: "way too many columns … everything in between is overkill").
  // SCOPE — every stage (8) × every state (11) = 88 cases; each lands in exactly one of the six.
  const STAGES: readonly TriageStage[] = ['intake', 'triage', 'code_check', 'reproduce', 'fix', 'pull_request', 'follow_up', 'done'];
  const SIX = ['triage', 'reproduce', 'in_progress', 'follow_up', 'ready_to_approve', 'resolved'];

  it('has exactly the six columns, in the owner\'s order, with his words', () => {
    expect(TRIAGE_COLUMN_KEYS).toEqual(SIX);
    expect(TRIAGE_BOARD_COLUMNS.map((c) => c.label)).toEqual(['Triage', 'Reproduce', 'In progress', 'Follow up', 'Ready to approve', 'Fixed / released']);
  });

  it('renders the six columns and no other, and the project each bug belongs to on its card', async () => {
    const { container } = await openTab(fakeApi(true), 'board');
    await waitFor(() => expect(container.querySelector('[data-triage-issue="i1"]')).not.toBeNull());
    expect([...container.querySelectorAll('[data-triage-column]')].map((c) => c.getAttribute('data-triage-column'))).toEqual(SIX);
    expect(container.querySelector('[data-triage-issue="i1"] [data-triage-project]')!.textContent).toBe('Demo Shop');
  });

  it('the scope is 88 cases', () => expect(STAGES.length * TRIAGE_ISSUE_STATES.length).toBe(88));

  /** The owner's rule, written out independently of columnFor. */
  const expected = (stage: TriageStage, state: string): string => {
    if (state === 'fixed' || state === 'released' || state === 'closed' || stage === 'done') return 'resolved';   // closed by the owner: finished too
    if (state === 'waiting_review') return 'ready_to_approve';                                  // ready for his approval
    if (['handed_over', 'error', 'labelled', 'waiting_reporter'].includes(state)) return 'follow_up';   // a person must act
    if (['intake', 'triage', 'code_check'].includes(stage)) return 'triage';
    if (stage === 'reproduce') return 'reproduce';
    return 'in_progress';                                                                        // fix, pull request, a review round
  };
  for (const stage of STAGES) {
    for (const state of TRIAGE_ISSUE_STATES) {
      it(`a ${state} issue at ${stage} lands in ${expected(stage, state)}`, () => {
        expect(columnFor({ stage, state })).toBe(expected(stage, state));
      });
    }
  }

  it('Follow up holds only what a person must act on; Ready to approve only what waits for approval', () => {
    for (const stage of STAGES) for (const state of TRIAGE_ISSUE_STATES) {
      const col = columnFor({ stage, state });
      if (col === 'ready_to_approve') expect(state).toBe('waiting_review');
      if (col === 'follow_up') expect(['handed_over', 'error', 'labelled', 'waiting_reporter']).toContain(state);
    }
  });
});

describe('every art slot', () => {
  it('TRIAGE_ART lists the slots the section uses, by file', () => {
    expect(TRIAGE_ART_NAMES.length).toBe(10);
    for (const n of TRIAGE_ART_NAMES) expect(TRIAGE_ART[n].file).toBe(`${n}.png`);
    for (const s of TRIAGE_STAGES) expect(TRIAGE_ART_NAMES).toContain(s.art);
  });

  for (const name of TRIAGE_ART_NAMES) {
    it(`${name}: shows the image, then the Night Glass stand-in when it is missing`, () => {
      const { container } = render(<TriageArt name={name} />);
      const img = container.querySelector('img')!;
      expect(img.getAttribute('src')).toBe(`/triage/${TRIAGE_ART[name].file}`);
      fireEvent.error(img);
      expect(container.querySelector('img')).toBeNull();
      expect(container.querySelector(`[data-triage-art="${name}"][data-triage-art-fallback]`)).not.toBeNull();
      expect(screen.getByRole('img', { name: TRIAGE_ART[name].alt })).toBeTruthy();
    });
  }
});

describe('the source form', () => {
  it('takes the Jira login as ENV NAMES only: no password field, no token or value field, names upper-cased', () => {
    const { container } = render(<SourceSettings initial={SOURCE} agents={[]} origin="http://localhost:4040" onSave={() => {}} />);
    expect(container.querySelector('input[type="password"]')).toBeNull();
    for (const input of container.querySelectorAll('input')) {
      const label = (input.getAttribute('aria-label') ?? '').toLowerCase();
      if (/token|secret|email|password/.test(label)) {
        expect(input.hasAttribute('data-env-name'), `${label} must be a variable name`).toBe(true);
        expect(label).toMatch(/variable name$/);
      }
    }
    const token = screen.getByLabelText('Token variable name') as HTMLInputElement;
    fireEvent.change(token, { target: { value: 'jira_api_token' } });
    expect(token.value).toBe('JIRA_API_TOKEN');
  });

  it('saves defaults that only comment and label, with the scope\'s protected areas; the webhook URL is shown to copy', () => {
    const onSave = vi.fn();
    const { container } = render(<SourceSettings initial={{ ...blankSource(), name: 'Demo', jiraBaseUrl: 'https://demo.atlassian.net' }} agents={[]} origin="http://localhost:4040" onSave={onSave} />);
    expect((container.querySelector('[data-triage-transitions]') as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText('Save source').hasAttribute('disabled')).toBe(true); // no project yet
    fireEvent.change(screen.getByPlaceholderText('DEMO, APP'), { target: { value: 'demo' } });
    fireEvent.click(screen.getByText('Save source'));
    const saved = onSave.mock.calls[0][0] as TriageSource;
    expect(saved.projects).toEqual(['DEMO']);
    expect(saved.transitions).toBe(false);
    expect(saved.reporters).toBe('internal');
    expect(saved.protectedPaths.join(' ')).toMatch(/auth.*payment.*migrations/);
    expect(saved.authEnv).toEqual({ email: 'JIRA_EMAIL', token: 'JIRA_API_TOKEN' });

    cleanup();
    render(<SourceSettings initial={SOURCE} agents={[]} origin="http://localhost:4040" onSave={() => {}} />);
    expect(screen.getByText('http://localhost:4040/api/triage/webhook/s1')).toBeTruthy();
  });
});

/** What the server answers for a pasted board link (server/src/lib/triage/board.ts). */
const BOARD = { jiraBaseUrl: 'https://acme.atlassian.net', boardId: 12, boardName: 'Web board', projects: ['WEB', 'APP'], fromJira: true, note: '' };
const BOARD_LINK = 'https://acme.atlassian.net/jira/software/c/projects/WEB/boards/12';

describe('a pasted Jira board link', () => {
  const form = (initial: Parameters<typeof SourceSettings>[0]['initial'], onBoardLookup?: Parameters<typeof SourceSettings>[0]['onBoardLookup'], onSave = vi.fn()) => {
    const r = render(<SourceSettings initial={initial} agents={[]} origin="http://localhost:4040" onSave={onSave} onBoardLookup={onBoardLookup} />);
    return { ...r, onSave };
  };
  const paste = async (link = BOARD_LINK) => {
    fireEvent.change(screen.getByLabelText('Jira board link'), { target: { value: link } });
    await act(async () => { fireEvent.click(screen.getByText('Fill from board')); });
  };

  it('fills an empty form: the site, every project, the name, and a repository row per project', async () => {
    const lookup = vi.fn(async () => BOARD);
    const { container, onSave } = form(blankSource(), lookup);
    await paste();
    expect(lookup).toHaveBeenCalledWith(BOARD_LINK, { email: 'JIRA_EMAIL', token: 'JIRA_API_TOKEN' });
    expect((screen.getByPlaceholderText('https://your-team.atlassian.net') as HTMLInputElement).value).toBe('https://acme.atlassian.net');
    expect((screen.getByPlaceholderText('DEMO, APP') as HTMLInputElement).value).toBe('WEB, APP');
    expect((screen.getByPlaceholderText('Demo Jira') as HTMLInputElement).value).toBe('Web board');
    const keys = [...container.querySelectorAll('[data-triage-repo-map] input[aria-label="Project key"]')].map((i) => (i as HTMLInputElement).value);
    expect(keys).toEqual(['WEB', 'APP']);
    expect(container.querySelector('[data-triage-board-result]')?.textContent).toMatch(/Web board.*2 projects/);
    fireEvent.click(screen.getByText('Save source'));
    const saved = onSave.mock.calls[0][0] as TriageSource;
    expect(saved.jiraBaseUrl).toBe('https://acme.atlassian.net');
    expect(saved.projects).toEqual(['WEB', 'APP']);
    expect(JSON.stringify(saved)).not.toContain('boards/12'); // the link fills the form; it is not stored
  });

  it('adds to a form that has values: keeps the name, the projects and the repositories already there', async () => {
    const { container } = form({ ...SOURCE, name: 'Mine', projects: ['APP'], repoFor: { APP: '/code/app' } }, async () => BOARD);
    await paste();
    expect((screen.getByPlaceholderText('Demo Jira') as HTMLInputElement).value).toBe('Mine');
    expect((screen.getByPlaceholderText('DEMO, APP') as HTMLInputElement).value).toBe('APP, WEB');
    const rows = [...container.querySelectorAll('[data-triage-repo-map]')].map((r) => [...r.querySelectorAll('input')].map((i) => i.value));
    expect(rows).toEqual([['APP', '/code/app'], ['WEB', '']]);
  });

  it('uses the login names typed in the form, and says when Jira was not read', async () => {
    const lookup = vi.fn(async () => ({ ...BOARD, boardName: '', projects: ['WEB'], fromJira: false, note: 'The board was not read from Jira: ACME_EMAIL and ACME_TOKEN are not set where NeonCore runs.' }));
    const { container } = form(blankSource(), lookup);
    fireEvent.change(screen.getByLabelText('Email variable name'), { target: { value: 'ACME_EMAIL' } });
    fireEvent.change(screen.getByLabelText('Token variable name'), { target: { value: 'ACME_TOKEN' } });
    await paste();
    expect(lookup).toHaveBeenCalledWith(BOARD_LINK, { email: 'ACME_EMAIL', token: 'ACME_TOKEN' });
    expect((screen.getByPlaceholderText('DEMO, APP') as HTMLInputElement).value).toBe('WEB');
    expect((screen.getByPlaceholderText('Demo Jira') as HTMLInputElement).value).toBe(''); // no board name to borrow
    expect(container.querySelector('[data-triage-board-result]')?.textContent).toMatch(/ACME_EMAIL and ACME_TOKEN are not set/);
  });

  it('a link the server refuses changes nothing and shows why', async () => {
    const { container } = form(SOURCE, async () => { throw new Error('That is not a link to a Jira board.'); });
    const before = (screen.getByPlaceholderText('DEMO, APP') as HTMLInputElement).value;
    await paste('https://example.com');
    expect(container.querySelector('[data-triage-board-result]')?.textContent).toMatch(/not a link to a Jira board/);
    expect((screen.getByPlaceholderText('DEMO, APP') as HTMLInputElement).value).toBe(before);
    expect((screen.getByPlaceholderText('https://your-team.atlassian.net') as HTMLInputElement).value).toBe(SOURCE.jiraBaseUrl);
  });

  it('the button waits for a link, and the field is absent where there is nothing to look it up', () => {
    const { container } = form(blankSource(), async () => BOARD);
    expect(screen.getByText('Fill from board').hasAttribute('disabled')).toBe(true);
    expect(container.querySelector('[data-triage-board-link] input[type="password"]')).toBeNull();
    cleanup();
    const bare = form(blankSource());
    expect(bare.container.querySelector('[data-triage-board-link]')).toBeNull();
  });

  it('triageApi.boardLookup posts the link and the login NAMES to /api/triage/board-lookup', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(BOARD), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    expect(await triageApi.boardLookup(BOARD_LINK, { email: 'JIRA_EMAIL', token: 'JIRA_API_TOKEN' })).toEqual(BOARD);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/api\/triage\/board-lookup$/);
    expect((init as RequestInit).method).toBe('POST');
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ url: BOARD_LINK, authEnv: { email: 'JIRA_EMAIL', token: 'JIRA_API_TOKEN' } });
  });

  it('the Triage page gives the form the lookup', async () => {
    fakeFetch();
    const api = { ...triageApi, sources: async () => [], boardLookup: vi.fn(async () => BOARD) } as TriageApi;
    await act(async () => { render(<TriagePage api={api} origin="http://localhost:4040" />); });
    // The page's own link box connects; the form (under "Set it up by hand") still fills from a link.
    const byHand = await waitFor(() => { const d = document.querySelector('[data-triage-by-hand]'); expect(d).not.toBeNull(); return d as HTMLElement; });
    fireEvent.change(byHand.querySelector('[data-triage-board-link] input')!, { target: { value: BOARD_LINK } });
    await act(async () => { fireEvent.click(screen.getByText('Fill from board')); });
    expect(api.boardLookup).toHaveBeenCalledTimes(1);
    expect((screen.getByPlaceholderText('DEMO, APP') as HTMLInputElement).value).toBe('WEB, APP');
  });
});

/**
 * REQUESTED: "for adding a jira board it should be JUST adding a url link....and neoncore does the rest."
 * The set is every place a source is added from (CONNECT_FROM): each shows one link box and a
 * Connect button, and the full form only behind "Set it up by hand".
 */
describe('connecting a Jira board is pasting its link', () => {
  const NEW_SOURCE: TriageSource = { ...SOURCE, id: 's2', name: 'Web board', jiraBaseUrl: 'https://acme.atlassian.net', projects: ['WEB', 'APP'], repoFor: { WEB: '/code/web' } };
  const connected = (notes: string[] = []) => ({ source: NEW_SOURCE, created: true, added: ['WEB', 'APP'], notes });
  /** An api whose list of sources grows when a board is connected, like the server's. */
  function growingApi(start: TriageSource[], connectBoard: TriageApi['connectBoard']) {
    let all = start;
    const wrapped = vi.fn(async (url: string) => { const r = await connectBoard(url); all = [...all, r.source]; return r; });
    return fakeApi(true, { sources: vi.fn(async () => all), connectBoard: wrapped as TriageApi['connectBoard'] });
  }
  const CONNECT_FROM: [string, TriageSource[], () => Promise<void>][] = [
    ['the first source (none yet)', [], async () => undefined],
    ['"+ New source" beside existing ones', [SOURCE], async () => { await act(async () => { fireEvent.click(await screen.findByText('+ New source')); }); }],
  ];
  const box = async () => waitFor(() => { const b = document.querySelector('[data-triage-connect]'); expect(b).not.toBeNull(); return b as HTMLElement; });
  const pasteAndConnect = async (how: 'click' | 'enter' = 'click') => {
    const b = await box();
    const input = b.querySelector('input')!;
    fireEvent.change(input, { target: { value: `  ${BOARD_LINK} ` } });
    await act(async () => { if (how === 'click') fireEvent.click(screen.getByText('Connect')); else fireEvent.keyDown(input, { key: 'Enter' }); });
  };

  for (const [where, start, open] of CONNECT_FROM) {
    it(`${where}: a link box and Connect; the form is behind "Set it up by hand", closed`, async () => {
      render(<TriagePage api={growingApi(start, async () => connected())} origin="http://localhost:4040" />);
      await open();
      const b = await box();
      expect(b.querySelectorAll('input').length).toBe(1);
      expect(b.querySelector('input[type="password"]')).toBeNull();
      expect((screen.getByText('Connect') as HTMLButtonElement).disabled).toBe(true); // nothing pasted yet
      const byHand = document.querySelector('details[data-triage-by-hand]') as HTMLDetailsElement;
      expect(byHand).not.toBeNull();
      expect(byHand.open).toBe(false);
      expect(byHand.querySelector('[data-triage-source-form]')).not.toBeNull();
      expect(document.querySelector('[data-triage-source-form]')?.closest('details[data-triage-by-hand]')).toBe(byHand);
    });

    it(`${where}: the link alone makes the source, which is then the one on screen`, async () => {
      const api = growingApi(start, async () => connected());
      render(<TriagePage api={api} origin="http://localhost:4040" />);
      await open();
      await pasteAndConnect();
      expect(api.connectBoard).toHaveBeenCalledTimes(1);
      expect(api.connectBoard).toHaveBeenCalledWith(BOARD_LINK);
      expect(api.createSource).not.toBe(undefined);
      await waitFor(() => expect((screen.getByLabelText('Source') as HTMLSelectElement).value).toBe('s2'));
      expect(document.querySelector('[data-triage-connect]')).toBeNull();
      expect(document.querySelector('[data-triage-source-form]')).toBeNull();
      expect(document.querySelector('[data-triage-connected]')?.textContent).toMatch(/Web board.*WEB, APP/);
      expect(await screen.findByRole('tab', { name: /^Board/ })).toBeTruthy();
    });
  }

  it('Enter connects too', async () => {
    const api = growingApi([], async () => connected());
    render(<TriagePage api={api} origin="http://localhost:4040" />);
    await pasteAndConnect('enter');
    expect(api.connectBoard).toHaveBeenCalledWith(BOARD_LINK);
  });

  it('what NeonCore could not work out is shown after connecting, and can be dismissed', async () => {
    const notes = ['No repository was matched to Jira project APP — set it in Source settings.', 'JIRA_EMAIL and JIRA_API_TOKEN are not set where NeonCore runs.'];
    render(<TriagePage api={growingApi([], async () => connected(notes))} origin="http://localhost:4040" />);
    await pasteAndConnect();
    const done = await waitFor(() => { const d = document.querySelector('[data-triage-connected]'); expect(d).not.toBeNull(); return d as HTMLElement; });
    for (const n of notes) expect(done.textContent).toContain(n);
    await act(async () => { fireEvent.click(done.querySelector('button[aria-label="Dismiss"]')!); });
    expect(document.querySelector('[data-triage-connected]')).toBeNull();
  });

  it('a link that cannot be used: the reason is shown in the box, which stays with the link in it', async () => {
    const api = growingApi([], async () => { throw new Error('That is not a link to a Jira board.'); });
    render(<TriagePage api={api} origin="http://localhost:4040" />);
    await pasteAndConnect();
    const b = await box();
    await waitFor(() => expect(b.querySelector('[data-triage-connect-error]')?.textContent).toMatch(/not a link to a Jira board/));
    expect((b.querySelector('input') as HTMLInputElement).value.trim()).toBe(BOARD_LINK);
    expect(document.querySelector('[data-triage-connected]')).toBeNull();
  });

  it('triageApi.connectBoard posts ONLY the link to /api/triage/sources/from-board', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ source: NEW_SOURCE, created: false, added: ['APP'], notes: ['a note'] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const r = await triageApi.connectBoard(BOARD_LINK);
    expect([r.source.id, r.created, r.added, r.notes]).toEqual(['s2', false, ['APP'], ['a note']]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/api\/triage\/sources\/from-board$/);
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ url: BOARD_LINK });
  });
});

/** A fetch that answers the section's reads, and records every call. */
function fakeFetch(detail: Record<string, unknown> = { state: 'labelled' }) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = (init as RequestInit | undefined)?.method ?? 'GET';
    const body = url.endsWith('/sources') ? [SOURCE]
      : url.includes('/settings') ? (method === 'PUT' ? { paused: true, dailyDispatchCap: 100 } : { paused: false, dailyDispatchCap: 100 })
      : url.includes('/issues?') ? [ISSUE]
      : /\/issues\/i1$/.test(url) ? { ...DETAIL, ...detail }
      : url.includes('/metrics') ? METRICS
      : { ok: true };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
}

describe('the pause switch', () => {
  it('is always visible and PUTs /api/triage/settings', async () => {
    const fetchMock = fakeFetch();
    render(<TriagePage api={triageApi} origin="http://localhost:4040" />);
    const sw = await screen.findByRole('switch', { name: /Pause all bug triage/ });
    await waitFor(() => expect(sw.hasAttribute('disabled')).toBe(false));
    await act(async () => { fireEvent.click(sw); });
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([u, i]) => String(u) === '/api/triage/settings' && (i as RequestInit)?.method === 'PUT');
      expect(call, 'no PUT /api/triage/settings').toBeTruthy();
      expect(JSON.parse(String((call![1] as RequestInit).body))).toEqual({ paused: true });
    });
    expect(await screen.findByText('Triage is PAUSED')).toBeTruthy();
  });
});

describe('Retry / Hand over / Reopen / Close', () => {
  for (const [action, path] of [['Retry', '/api/triage/issues/i1/retry'], ['Hand over', '/api/triage/issues/i1/handover'], ['Reopen', '/api/triage/issues/i1/reopen'], ['Close', '/api/triage/issues/i1/close']] as const) {
    it(`${action} posts ${path}`, async () => {
      const fetchMock = fakeFetch();
      await openTab(triageApi, 'issue');
      const btn = await screen.findByRole('button', { name: action });
      await waitFor(() => expect(btn.hasAttribute('disabled')).toBe(false));
      await act(async () => { fireEvent.click(btn); });
      await waitFor(() => {
        const call = fetchMock.mock.calls.find(([u]) => String(u) === path);
        expect(call, `no ${path}`).toBeTruthy();
        expect((call![1] as RequestInit).method).toBe('POST');
      });
    });
  }
});

describe('Approve & merge — the owner approves a fix in NeonCore', () => {
  const PR = 'https://github.com/acme/demo/pull/7';
  it('a fix waiting for review with a pull request: the button posts /api/triage/issues/i1/approve', async () => {
    const fetchMock = fakeFetch({ stage: 'follow_up', state: 'waiting_review', prUrl: PR });
    await openTab(triageApi, 'issue');
    const btn = await screen.findByRole('button', { name: 'Approve & merge' });
    await waitFor(() => expect(btn.hasAttribute('disabled')).toBe(false));
    await act(async () => { fireEvent.click(btn); });
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([u]) => String(u) === '/api/triage/issues/i1/approve');
      expect(call, 'no /api/triage/issues/i1/approve').toBeTruthy();
      expect((call![1] as RequestInit).method).toBe('POST');
    });
  });
  // Every other case: nothing to approve, so no button.
  const NOT: [string, Record<string, unknown>][] = [
    ['waiting for review with no pull request', { stage: 'follow_up', state: 'waiting_review', prUrl: '' }],
    ['still being fixed', { stage: 'fix', state: 'working', prUrl: '' }],
    ['already merged', { stage: 'follow_up', state: 'fixed', prUrl: PR }],
    ['handed over', { stage: 'fix', state: 'handed_over', prUrl: PR }],
    ['labelled', { state: 'labelled' }],
  ];
  for (const [name, detail] of NOT) {
    it(`${name}: no Approve button`, async () => {
      fakeFetch(detail);
      await openTab(triageApi, 'issue');
      await screen.findByRole('button', { name: 'Retry' });
      expect(screen.queryByRole('button', { name: 'Approve & merge' })).toBeNull();
    });
  }
});

describe('the server\'s own shapes (server/src/lib/triage) are read correctly', () => {
  // Copied from server/src/lib/triage/store.ts EVENT_KINDS — the server's audit kinds.
  const SERVER_EVENT_KINDS = ['stage', 'decision', 'dispatch', 'submission', 'check', 'message', 'label', 'transition', 'pr', 'error', 'budget', 'human'];

  it('every server event kind lands on a timeline kind, with its summary as the title', async () => {
    const { normEvent } = await import('../../../lib/triageApi');
    const { TRIAGE_EVENT_KINDS } = await import('../types');
    for (const kind of SERVER_EVENT_KINDS) {
      const e = normEvent({ id: 'e', issueId: 'i', at: '2026-11-21T10:00:00Z', kind, stage: 'fix', summary: `did ${kind}`, detail: { moment: 'received', lines: ['a', 'b'] }, costMinutes: 3 } as never);
      expect(TRIAGE_EVENT_KINDS).toContain(e.kind);
      expect(e.title).toBe(`did ${kind}`);
      expect(e.agentMinutes).toBe(3);
      expect(e.detail).toBe('a\nb');
    }
  });

  it('an issue, settings and metrics as the server sends them', async () => {
    const { normIssue, normSettings, normMetrics } = await import('../../../lib/triageApi');
    const i = normIssue({ id: '1', sourceId: 's', issueKey: 'DEMO-1', reporterName: 'Ana', jiraCreatedAt: '2026-11-21T09:00:00Z', firstCommentAt: '2026-11-21T09:01:00Z', agentMinutes: 12, dispatches: 2, jiraUrl: 'http://jira/browse/DEMO-1', stage: 'fix', state: 'working' } as never);
    expect([i.jiraKey, i.reporter, i.reportedAt, i.firstResponseAt, i.agentMinutes, i.jiraUrl]).toEqual(['DEMO-1', 'Ana', '2026-11-21T09:00:00Z', '2026-11-21T09:01:00Z', 12, 'http://jira/browse/DEMO-1']);
    expect([i.project, i.repo]).toEqual(['', '']);
    expect(normIssue({ project: 'Gridlight AI', repo: '/code/gridlight' } as never)).toMatchObject({ project: 'Gridlight AI', repo: '/code/gridlight' });
    expect(normSettings({ paused: true, dailyDispatchCap: 100, dispatchesToday: 7 } as never)).toEqual({ paused: true, dailyDispatchCap: 100, dispatchesToday: 7 });
    const m = normMetrics({ issues: 4, triagedWithoutHumans: 0.75, minutesToFirstResponse: 2, minutesToRelease: 180, agentMinutesPerIssue: 9, mergedWithoutRework: null, falseNotABug: 0 } as never);
    expect([m.triagedNoHuman, m.firstResponseMinutes, m.fixReleasedHours, m.agentMinutesPerIssue]).toEqual([0.75, 2, 3, 9]);
  });
});
