import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';

/**
 * THE PROJECT'S CHECKS, TIME AND TEST BUILDS — every route the server has for them is reachable
 * from a control, with the method and body the server reads.
 *
 * SET-BASED: ROUTES is the complete set (19). Each test drives the screen against a fake server that
 * records what was called; the last test fails if any route of the set was never called by a control.
 * Every build status (5), every kind of work in progress (2), every owner verdict (3) and every
 * channel a build can go out on (4) is rendered or pressed by name.
 */
const mocks = vi.hoisted(() => ({ getGoalPilots: vi.fn() }));
vi.mock('../../../lib/api', () => ({ api: { getGoalPilots: mocks.getGoalPilots } }));

import { CheckSettings } from '../CheckSettings';
import { ProjectTimeStats } from '../ProjectTimeStats';
import { DeliveryProfile } from '../DeliveryProfile';
import { TestBuilds } from '../TestBuilds';
import { BUILD_STATUS_LABEL, WORK_LABEL } from '../../../lib/testBuildsApi';

const ROUTES = [
  // A — check settings
  'GET /api/projects/p1/checks',
  'PUT /api/projects/p1/checks',
  // B — where the time went
  'GET /api/ledger/stats/projects/p1',
  'GET /api/ledger/stats/epics/e1',
  // C — delivery profile and test builds
  'GET /api/test-builds/projects/p1/profile',
  'PUT /api/test-builds/projects/p1/profile',
  'GET /api/test-builds/projects/p1',
  'POST /api/test-builds/projects/p1/cut',
  'POST /api/test-builds/projects/p1/qa',
  'GET /api/test-builds/b1',
  'PUT /api/test-builds/b1',
  'PUT /api/test-builds/b1/items',
  'GET /api/test-builds/b1/sheet',
  'POST /api/test-builds/b1/verdict',
  'POST /api/test-builds/b1/results',
  'POST /api/test-builds/b1/fix-stage',
  'POST /api/test-builds/b1/failures/f1/dismiss',
  // C — the payload channel: testers have the app, a published build reaches it
  'GET /api/test-builds/projects/p1/channel',
  'POST /api/test-builds/b1/publish',
] as const;
const CHANNELS = ['none', 'url', 'artifact', 'payload'] as const;
const PAYLOAD = { kind: 'payload', folder: '/srv/updates', baseUrl: 'https://updates.example.com/app', publishCommand: '' };
const BUILD_STATUSES = ['draft', 'ready', 'sent', 'passed', 'failed'] as const;
const WORK = ['checking', 'building'] as const;
const OWNER_VERDICTS: [string, RegExp][] = [['sent', /Mark as sent/], ['passed', /Tester passed it/], ['failed', /Tester failed it/]];

type Answer = { status?: number; json: unknown };
interface Call { method: string; path: string; body: any }
const seen = new Set<string>();
let calls: Call[] = [];
let routes: Record<string, (body: any) => Answer> = {};

/** The security checks as the server offers them (GET /checks `securityChecks`; the set is lib/project-checks.ts SECURITY_CHECKS). */
const SECURITY = [
  { id: 'secrets', label: 'Secrets scan', example: 'gitleaks detect --no-banner' },
  { id: 'audit', label: 'Dependency audit', example: 'npm audit --audit-level=high' },
];
const settings = (over: Record<string, unknown> = {}) => ({
  settings: { projectId: 'p1', repos: { '/r/web': { testCommand: 'npm test', deltaTestCommand: '' } }, security: { '/r/web': { secrets: 'gitleaks detect', audit: '' } }, ignore: ['docs/**'], suiteTimeoutMs: 300_000, sameEngineAutoLock: false, ...over },
  suggestedIgnore: ['.neoncore/**'], knownRepos: ['/r/web', '/r/api'], securityChecks: SECURITY, suiteTimeoutDefaultMs: 300_000, suiteTimeoutMaxMs: 1_800_000,
});
const totals = (wallMs = 0, agentActiveMs = 0, waitingMs = 0) => ({ wallMs, agentActiveMs, waitingMs, steps: wallMs ? 4 : 0, unknownSteps: 0 });
const stats = (kind: string, id: string) => ({
  scope: { kind, id },
  checkStats: { ran: 7, ranMs: 420_000, reused: 5, savedMs: 300_000, notReusable: { noFingerprint: 1, changedTheTree: 2 } },
  recentChecks: [],
  time: {
    features: [{ goalId: 'g1', name: 'Export to PDF', pilotId: 'pl1', phase: 'build', totals: totals(5_400_000, 1_800_000, 3_600_000) }],
    byStage: [{ key: 'build', title: 'Build', stages: 1, totals: totals(5_400_000, 1_800_000, 3_600_000) }],
    otherRuns: totals(), totals: totals(5_400_000, 1_800_000, 3_600_000),
  },
});
const profile = () => ({
  profile: { projectId: 'p1', run: null, build: [{ name: 'Mac app', repoPath: '/r/web', command: 'npm run pack', artifact: 'dist/*.zip', timeoutMs: 900_000 }], channel: { kind: 'none' }, smoke: [{ id: 's1', text: 'The app opens' }], updatedAt: null },
  repos: ['/r/web', '/r/api'],
});
const build = (over: Record<string, unknown> = {}) => ({
  id: 'b1', projectId: 'p1', number: 3, release: '1.4.0', commit: 'abc1234def', commits: [], fingerprint: 'fp', status: 'ready', work: '', error: '',
  features: [{ goalId: 'g1', title: 'Export to PDF', kind: 'feature', changelog: 'You can now export a report as a PDF.' }],
  verdict: { status: 'green', passed: 12, failed: 0, reused: 5, checks: [], at: '2026-12-09T10:00:00Z' },
  targets: [{ name: 'Mac app', repoPath: '/r/web', command: 'npm run pack', pattern: 'dist/*.zip', status: 'built', durationMs: 61_000, artifacts: ['dist/app.zip'], delivered: ['/out/app.zip'], output: '', at: '' }],
  url: '', dir: '/out', sheetPath: '/out/sheet.html', results: null, ownerNote: '',
  items: [
    { id: 'i1', kind: 'criterion', goalId: 'g1', criterionId: 'AC-1', text: 'Export a report', expect: 'A PDF downloads' },
    { id: 'smoke:s1', kind: 'smoke', goalId: '', criterionId: '', text: 'The app opens', expect: '' },
  ],
  createdAt: '2026-12-09T10:00:00Z', updatedAt: '2026-12-09T10:00:00Z', readyAt: null, sentAt: null, decidedAt: null, publishedAt: null,
  ...over,
});
const failure = (id: string, over: Record<string, unknown> = {}) => ({
  id, buildId: 'b1', projectId: 'p1', goalId: 'g1', pilotId: 'pl1', itemId: 'i1', criterionId: 'AC-1', text: 'Export a report', note: 'Nothing downloads',
  tester: 'Sam', status: 'open', fixStageId: '', createdAt: '', updatedAt: '', ...over,
});
const FAILURES = [failure('f1'), failure('f2', { goalId: '', pilotId: '', itemId: 'smoke:s1', criterionId: '', text: 'The app opens', note: 'It crashes' })];

function defaults(): typeof routes {
  return {
    'GET /api/projects/p1/checks': () => ({ json: settings() }),
    'PUT /api/projects/p1/checks': (b) => ({ json: settings(b.addIgnore ? { ignore: ['docs/**', ...b.addIgnore] } : b) }),
    'GET /api/ledger/stats/projects/p1': () => ({ json: stats('project', 'p1') }),
    'GET /api/ledger/stats/epics/e1': () => ({ json: stats('epic', 'e1') }),
    'GET /api/test-builds/projects/p1/profile': () => ({ json: profile() }),
    'PUT /api/test-builds/projects/p1/profile': (b) => ({ json: { profile: { ...profile().profile, ...b } } }),
    'GET /api/test-builds/projects/p1': () => ({ json: { builds: [build()], running: null } }),
    'POST /api/test-builds/projects/p1/cut': () => ({ status: 202, json: { build: build({ status: 'draft', work: 'checking' }), existing: false } }),
    'POST /api/test-builds/projects/p1/qa': () => ({ status: 202, json: { build: build({ status: 'draft', work: 'checking' }), existing: false } }),
    'GET /api/test-builds/b1': () => ({ json: { build: build(), failures: FAILURES } }),
    'PUT /api/test-builds/b1': (b) => ({ json: { build: build({ url: b.url ?? '', ownerNote: b.note ?? '' }) } }),
    'PUT /api/test-builds/b1/items': (b) => ({ json: { build: build({ items: b.items }) } }),
    'POST /api/test-builds/b1/verdict': (b) => ({ json: { build: build({ status: b.status }) } }),
    'POST /api/test-builds/b1/results': () => ({ json: { build: build({ status: 'failed' }), accepted: 2, ignored: ['ghost-1'], dropped: 1, failures: FAILURES } }),
    'POST /api/test-builds/b1/fix-stage': () => ({ json: { stage: { id: 'st1' }, pilotId: 'pl1', failures: [FAILURES[0], { ...FAILURES[1], status: 'fixing' }] } }),
    'POST /api/test-builds/b1/failures/f1/dismiss': () => ({ json: { failure: { ...FAILURES[0], status: 'dismissed' } } }),
    'GET /api/test-builds/projects/p1/channel': () => ({ json: { channel: { kind: 'none' }, current: null, history: [] } }),
    'POST /api/test-builds/b1/publish': () => ({ json: { build: build({ publishedAt: '2026-12-09T11:00:00Z' }), manifest: { files: [{ name: 'app.zip' }, { name: 'data.json' }] }, steps: ['copy', 'manifest', 'retain'], output: '' } }),
  };
}

beforeEach(() => {
  calls = [];
  routes = defaults();
  mocks.getGoalPilots.mockReset().mockResolvedValue([
    { id: 'pl1', goalId: 'g1', goalName: 'Export to PDF', projectId: 'p1' },
    { id: 'pl9', goalId: 'g9', goalName: 'Another project\'s feature', projectId: 'p9' },
  ]);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const path = String(url).split('?')[0];
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    const answer = routes[`${method} ${path}`];
    if (!answer) return new Response(JSON.stringify({ error: `no such route: ${method} ${path}` }), { status: 404 });
    seen.add(`${method} ${path}`);
    const a = answer(body);
    return new Response(JSON.stringify(a.json), { status: a.status ?? 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const last = (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path).pop();
const press = (name: RegExp | string) => fireEvent.click(screen.getByRole('button', { name }));
const type = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('A — check settings', () => {
  // The set is the server's: every security check it offers, for every repo of the project.
  it.each(SECURITY.flatMap((c) => ['web', 'api'].map((r) => [c.label, r, c] as const)))('%s for %s: shown with the saved command, and what is typed is saved', async (label, repo, c) => {
    render(<CheckSettings projectId="p1" />);
    const input = await screen.findByLabelText(`${label} command for ${repo}`) as HTMLInputElement;
    expect(input.value).toBe(repo === 'web' && c.id === 'secrets' ? 'gitleaks detect' : '');
    expect(input.placeholder).toBe(c.example);
    type(`${label} command for ${repo}`, `run-${c.id}`);
    press('Save check settings');
    await waitFor(() => expect(last('PUT', '/api/projects/p1/checks')).toBeTruthy());
    const sent = last('PUT', '/api/projects/p1/checks')!.body as { repos: Record<string, unknown>; security: Record<string, Record<string, string>> };
    expect(sent.security[`/r/${repo}`][c.id]).toBe(`run-${c.id}`);
    // A security check needs no test command: api has none and its check is still sent.
    expect(Object.keys(sent.repos)).toEqual(['/r/web']);
  });

  it('a security command that is cleared is not sent', async () => {
    render(<CheckSettings projectId="p1" />);
    await screen.findByLabelText('Secrets scan command for web');
    type('Secrets scan command for web', '  ');
    press('Save check settings');
    await waitFor(() => expect(last('PUT', '/api/projects/p1/checks')).toBeTruthy());
    expect((last('PUT', '/api/projects/p1/checks')!.body as { security: unknown }).security).toEqual({});
  });

  it('shows every repo of the project and saves what was typed', async () => {
    render(<CheckSettings projectId="p1" />);
    expect(screen.getByText(/Loading/)).toBeTruthy();
    await screen.findByLabelText('Test command for web');
    // A repo with no command yet is offered too — the set is the project's repos, not the saved ones.
    expect((screen.getByLabelText('Test command for api') as HTMLInputElement).value).toBe('');
    type('Test command for api', 'npm run test:api');
    type('Quick check command for web', 'vitest --changed {base}');
    type('Stop a test run after (minutes)', '12');
    fireEvent.click(screen.getByRole('switch', { name: /same AI/ }));
    type('Folder or file to ignore', 'tmp/**');
    press('Add');
    press('Save check settings');
    await waitFor(() => expect(last('PUT', '/api/projects/p1/checks')).toBeTruthy());
    expect(last('PUT', '/api/projects/p1/checks')!.body).toEqual({
      repos: { '/r/web': { testCommand: 'npm test', deltaTestCommand: 'vitest --changed {base}' }, '/r/api': { testCommand: 'npm run test:api', deltaTestCommand: '' } },
      security: { '/r/web': { secrets: 'gitleaks detect' } },
      ignore: ['docs/**', 'tmp/**'], suiteTimeoutMs: 720_000, sameEngineAutoLock: true,
    });
    await screen.findByText(/Saved/);
  });

  it('adds the suggested ignore entry in one click, and stops offering it', async () => {
    routes['GET /api/projects/p1/checks'] = () => ({ json: settings() });
    routes['PUT /api/projects/p1/checks'] = (b) => ({ json: { ...settings({ ignore: ['docs/**', ...b.addIgnore] }), suggestedIgnore: [] } });
    render(<CheckSettings projectId="p1" />);
    press(await screen.findByText('+ .neoncore/**').then((el) => el.textContent!));
    await waitFor(() => expect(last('PUT', '/api/projects/p1/checks')!.body).toEqual({ addIgnore: ['.neoncore/**'] }));
    await waitFor(() => expect(screen.queryByText('+ .neoncore/**')).toBeNull());
    expect(screen.getByText('.neoncore/**')).toBeTruthy();
  });

  it('says why when it cannot load or the server refuses a value', async () => {
    routes['GET /api/projects/p1/checks'] = () => ({ status: 404, json: { error: 'Project not found' } });
    const { unmount } = render(<CheckSettings projectId="p1" />);
    await screen.findByText(/Project not found/);
    unmount();
    routes = defaults();
    routes['PUT /api/projects/p1/checks'] = () => ({ status: 400, json: { error: 'ignore entries are paths inside the repo' } });
    render(<CheckSettings projectId="p1" />);
    await screen.findByLabelText('Test command for web');
    press('Save check settings');
    await screen.findByText(/ignore entries are paths inside the repo/);
  });
});

describe('B — where the time went', () => {
  it.each([['project', 'p1', '/api/ledger/stats/projects/p1'], ['epic', 'e1', '/api/ledger/stats/epics/e1']] as const)('a %s: checks run and reused, time saved, working and waiting', async (kind, id, path) => {
    render(<ProjectTimeStats scope={{ kind, id }} />);
    await screen.findByText('Checks run');
    expect(last('GET', path)).toBeTruthy();
    const tile = (label: string) => within(screen.getByText(label).closest('[data-stat]') as HTMLElement);
    expect(tile('Checks run').getByText('7')).toBeTruthy();
    expect(tile('Answered without running').getByText('5')).toBeTruthy();
    expect(tile('Time saved').getByText('5 min')).toBeTruthy();
    expect(tile('Agents working').getByText('30 min')).toBeTruthy();
    expect(tile('Waiting').getByText('1 h')).toBeTruthy();
    expect(screen.getByText('Export to PDF')).toBeTruthy();
  });

  it('nothing measured yet, and a failed load', async () => {
    routes['GET /api/ledger/stats/projects/p1'] = () => ({ json: { scope: { kind: 'project', id: 'p1' }, checkStats: { ran: 0, ranMs: 0, reused: 0, savedMs: 0, notReusable: { noFingerprint: 0, changedTheTree: 0 } }, recentChecks: [], time: { features: [], byStage: [], otherRuns: totals(), totals: totals() } } });
    const { unmount } = render(<ProjectTimeStats scope={{ kind: 'project', id: 'p1' }} />);
    await screen.findByText(/Nothing has run yet/);
    unmount();
    routes['GET /api/ledger/stats/projects/p1'] = () => ({ status: 500, json: { error: 'the ledger is not readable' } });
    render(<ProjectTimeStats scope={{ kind: 'project', id: 'p1' }} />);
    await screen.findByText(/the ledger is not readable/);
  });
});

describe('C — delivery profile', () => {
  it('edits the build targets and the smoke list, and saves all four parts', async () => {
    render(<DeliveryProfile projectId="p1" />);
    await screen.findByLabelText('Target 1 name');
    press('Add build target');
    type('Target 2 name', 'Windows app');
    fireEvent.change(screen.getByLabelText('Target 2 repo'), { target: { value: '/r/api' } });
    type('Target 2 build command', 'npm run pack:win');
    type('Target 2 files to collect', 'dist/*.exe');
    press('Add smoke check');
    type('Smoke check 2', 'You can sign in');
    type('Command that starts the app', 'npm start');
    press('Save delivery profile');
    await waitFor(() => expect(last('PUT', '/api/test-builds/projects/p1/profile')).toBeTruthy());
    const body = last('PUT', '/api/test-builds/projects/p1/profile')!.body;
    expect(Object.keys(body).sort()).toEqual(['build', 'channel', 'run', 'smoke']);
    expect(body.build.map((t: any) => [t.name, t.repoPath, t.command, t.artifact])).toEqual([
      ['Mac app', '/r/web', 'npm run pack', 'dist/*.zip'], ['Windows app', '/r/api', 'npm run pack:win', 'dist/*.exe'],
    ]);
    expect(body.smoke.map((s: any) => s.text)).toEqual(['The app opens', 'You can sign in']);
    expect(body.run.startCommand).toBe('npm start');
    expect(body.channel).toEqual({ kind: 'none' });
    await screen.findByText(/Saved/);
  });

  it('shows the server\'s reason when a target is refused', async () => {
    routes['PUT /api/test-builds/projects/p1/profile'] = () => ({ status: 400, json: { error: 'build target "Mac app" needs its command' } });
    render(<DeliveryProfile projectId="p1" />);
    await screen.findByLabelText('Target 1 name');
    press('Save delivery profile');
    await screen.findByText(/build target "Mac app" needs its command/);
  });
});

describe('C — where a build goes', () => {
  const FIELDS: Record<(typeof CHANNELS)[number], [string, string, string][]> = {
    none: [],
    url: [['Web address', 'https://staging.example.com', 'url']],
    artifact: [['Folder (full path)', '/Users/me/builds', 'folder']],
    payload: [['Folder that is published (full path)', '/srv/updates', 'folder'], ['Public address of that folder', 'https://updates.example.com/app', 'baseUrl'], ['Command that uploads it', 'rsync -a /srv/updates/ host:/www/', 'publishCommand']],
  };
  it.each(CHANNELS)('channel "%s": its fields are asked for and saved as the server reads them', async (kind) => {
    render(<DeliveryProfile projectId="p1" />);
    await screen.findByLabelText('Target 1 name');
    fireEvent.change(screen.getByLabelText('Where a build goes'), { target: { value: kind } });
    for (const [label, value] of FIELDS[kind]) type(label, value);
    press('Save delivery profile');
    await waitFor(() => expect(last('PUT', '/api/test-builds/projects/p1/profile')).toBeTruthy());
    expect(last('PUT', '/api/test-builds/projects/p1/profile')!.body.channel).toEqual({ kind, ...Object.fromEntries(FIELDS[kind].map(([, value, key]) => [key, value])) });
  });

  it('a saved payload channel is shown as it is, command included', async () => {
    routes['GET /api/test-builds/projects/p1/profile'] = () => ({ json: { ...profile(), profile: { ...profile().profile, channel: { ...PAYLOAD, publishCommand: 'make upload' } } } });
    render(<DeliveryProfile projectId="p1" />);
    expect(((await screen.findByLabelText('Folder that is published (full path)')) as HTMLInputElement).value).toBe('/srv/updates');
    expect((screen.getByLabelText('Public address of that folder') as HTMLInputElement).value).toBe('https://updates.example.com/app');
    expect((screen.getByLabelText('Command that uploads it') as HTMLInputElement).value).toBe('make upload');
    // What the installed app has to do is said where the channel is chosen.
    expect(screen.getByText(/manifest\.json/)).toBeTruthy();
  });
});

describe('C — publishing to testers who have the app', () => {
  const channel = (current: unknown = null) => { routes['GET /api/test-builds/projects/p1/channel'] = () => ({ json: { channel: PAYLOAD, current, history: current ? [current] : [] } }); };
  const live = (buildId: string) => ({ id: 'pub1', buildId, number: 3, label: 'build 3', at: '2026-12-09T11:00:00Z', ok: true, error: '', manifestUrl: 'https://updates.example.com/app/manifest.json' });

  it.each(CHANNELS.filter((k) => k !== 'payload'))('channel "%s": there is nothing to publish to', async (kind) => {
    routes['GET /api/test-builds/projects/p1/channel'] = () => ({ json: { channel: { kind }, current: null, history: [] } });
    render(<TestBuilds projectId="p1" />);
    await screen.findByText(/12 passed/);
    await waitFor(() => expect(last('GET', '/api/test-builds/projects/p1/channel')).toBeTruthy());
    expect(screen.queryByRole('button', { name: /Publish to testers/ })).toBeNull();
  });

  it('channel "payload": publish sends the build, and says what went out', async () => {
    channel();
    render(<TestBuilds projectId="p1" />);
    const button = await screen.findByRole('button', { name: /Publish to testers/ });
    expect(screen.queryByText('Live for testers')).toBeNull();
    channel(live('b1'));
    fireEvent.click(button);
    await waitFor(() => expect(last('POST', '/api/test-builds/b1/publish')).toBeTruthy());
    await screen.findByText(/2 files published/);
    // The channel is read again: this build is now the one testers get.
    await screen.findByText('Live for testers');
    expect(screen.getByText(/updates\.example\.com\/app\/manifest\.json/)).toBeTruthy();
  });

  it('another build is live: this one can replace it; the live one says so', async () => {
    channel(live('b0'));
    render(<TestBuilds projectId="p1" />);
    await screen.findByRole('button', { name: /Publish to testers/ });
    expect(screen.queryByText('Live for testers')).toBeNull();
    expect(screen.getByText(/Testers get build 3 now/)).toBeTruthy();
    cleanup();
    channel(live('b1'));
    render(<TestBuilds projectId="p1" />);
    await screen.findByText('Live for testers');
    // Publishing the live build again is allowed (the upload may need a second go), and named for what it is.
    expect(screen.getByRole('button', { name: /Publish again/ })).toBeTruthy();
  });

  it.each(['draft', 'failed'] as const)('a %s build is not offered to testers', async (status) => {
    channel();
    routes['GET /api/test-builds/projects/p1'] = () => ({ json: { builds: [build({ status })], running: null } });
    routes['GET /api/test-builds/b1'] = () => ({ json: { build: build({ status }), failures: [] } });
    render(<TestBuilds projectId="p1" />);
    await screen.findByText(/12 passed/);
    await waitFor(() => expect(last('GET', '/api/test-builds/projects/p1/channel')).toBeTruthy());
    expect(screen.queryByRole('button', { name: /Publish/ })).toBeNull();
  });

  it('a publish that is refused or whose upload failed: the server\'s sentence, and nothing is called live', async () => {
    channel();
    routes['POST /api/test-builds/b1/publish'] = () => ({ status: 502, json: { error: 'The publish command failed (exit 3) — the manifest here is back to the build testers had.' } });
    render(<TestBuilds projectId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: /Publish to testers/ }));
    await screen.findByText(/The publish command failed \(exit 3\)/);
    expect(screen.queryByText('Live for testers')).toBeNull();
  });
});

describe('C — test builds', () => {
  const only = (b: Record<string, unknown>, running: unknown = null) => {
    routes['GET /api/test-builds/projects/p1'] = () => ({ json: { builds: [build(b)], running } });
    routes['GET /api/test-builds/b1'] = () => ({ json: { build: build(b), failures: [] } });
  };

  it('no builds yet', async () => {
    routes['GET /api/test-builds/projects/p1'] = () => ({ json: { builds: [], running: null } });
    render(<TestBuilds projectId="p1" />);
    await screen.findByText(/No test build yet/);
  });

  it.each(BUILD_STATUSES)('a %s build shows where it stands', async (status) => {
    only({ status });
    render(<TestBuilds projectId="p1" />);
    const chip = await screen.findByText(BUILD_STATUS_LABEL[status]);
    expect(chip.getAttribute('data-status')).toBe(status);
    expect(BUILD_STATUS_LABEL[status]).not.toBe(status);   // words for the owner, not the stored value
  });

  it.each(WORK)('work in progress: %s', async (work) => {
    only({ status: 'draft', work, verdict: null, targets: [] }, { buildId: 'b1', work });
    render(<TestBuilds projectId="p1" />);
    await screen.findAllByText(new RegExp(WORK_LABEL[work]));
    // One at a time: nothing else is started while it works.
    expect((screen.getByRole('button', { name: 'Cut test build' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'QA only' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a build that could not be made says why', async () => {
    only({ status: 'draft', error: 'the checks are red: 2 of 14 failed', verdict: { status: 'red', passed: 12, failed: 2, reused: 0, checks: [], at: '' } });
    render(<TestBuilds projectId="p1" />);
    await screen.findByText(/the checks are red: 2 of 14 failed/);
    expect(screen.getByText(/12 passed/).textContent).toMatch(/2 failed/);
  });

  it('the checks, what was built, what is new and the sheet', async () => {
    render(<TestBuilds projectId="p1" />);
    await screen.findByText(/12 passed/);
    expect(screen.getByText(/5 answered from an earlier run/)).toBeTruthy();
    expect(screen.getByText('Mac app')).toBeTruthy();
    expect(screen.getByText('dist/app.zip')).toBeTruthy();
    expect(screen.getByText('You can now export a report as a PDF.')).toBeTruthy();
    await waitFor(() => expect(last('GET', '/api/test-builds/b1')).toBeTruthy());
    const sheet = screen.getByRole('link', { name: /Open test sheet/ });
    expect(sheet.getAttribute('href')).toBe('/api/test-builds/b1/sheet');
    expect(sheet.getAttribute('target')).toBe('_blank');
    seen.add('GET /api/test-builds/b1/sheet');
  });

  it('Cut test build and QA only, with and without "run everything again"', async () => {
    render(<TestBuilds projectId="p1" />);
    await screen.findByText(/12 passed/);
    press('QA only');
    await waitFor(() => expect(last('POST', '/api/test-builds/projects/p1/qa')!.body).toEqual({ force: false }));
    cleanup();
    render(<TestBuilds projectId="p1" />);
    await screen.findByText(/12 passed/);
    fireEvent.click(screen.getByLabelText(/Run every check again/));
    type('Release name', '1.5.0');
    press('Cut test build');
    await waitFor(() => expect(last('POST', '/api/test-builds/projects/p1/cut')!.body).toEqual({ force: true, release: '1.5.0' }));
  });

  it('nothing changed since the last build: says so instead of cutting another', async () => {
    routes['POST /api/test-builds/projects/p1/cut'] = () => ({ json: { build: build(), existing: true } });
    render(<TestBuilds projectId="p1" />);
    await screen.findByText(/12 passed/);
    press('Cut test build');
    await screen.findByText(/Nothing has changed since build 3/);
  });

  it('a repo on another machine: the server\'s sentence, as it is', async () => {
    const sentence = 'web is on studio-mac — a test build is cut on the machine NeonCore runs on; repos on another machine are not supported yet';
    routes['POST /api/test-builds/projects/p1/cut'] = () => ({ status: 409, json: { error: sentence } });
    render(<TestBuilds projectId="p1" />);
    await screen.findByText(/12 passed/);
    press('Cut test build');
    expect((await screen.findByRole('alert')).textContent).toBe(sentence);
  });

  it('the link, the note and the sheet\'s steps are saved', async () => {
    render(<TestBuilds projectId="p1" />);
    await screen.findByLabelText('Link for the tester');
    type('Link for the tester', 'https://staging.example.com');
    type('Note to yourself', 'Sent to Sam on Tuesday');
    press('Save link and note');
    await waitFor(() => expect(last('PUT', '/api/test-builds/b1')!.body).toEqual({ url: 'https://staging.example.com', note: 'Sent to Sam on Tuesday' }));

    press('Edit test sheet');
    type('Step 1', 'Export a monthly report');
    press('Add a step');
    type('Step 3', 'Print the PDF');
    type('Step 3 expected result', 'It fits one page');
    press('Save test sheet');
    await waitFor(() => expect(last('PUT', '/api/test-builds/b1/items')).toBeTruthy());
    expect(last('PUT', '/api/test-builds/b1/items')!.body).toEqual({ items: [
      { id: 'i1', text: 'Export a monthly report', expect: 'A PDF downloads' },
      { id: 'smoke:s1', text: 'The app opens', expect: '' },
      { id: '', text: 'Print the PDF', expect: 'It fits one page' },
    ] });
  });

  it('a sent build: its sheet is fixed — only the note is saved', async () => {
    only({ status: 'sent', url: 'https://staging.example.com' });
    routes['PUT /api/test-builds/b1'] = (b) => ({ json: { build: build({ status: 'sent', ownerNote: b.note }) } });
    render(<TestBuilds projectId="p1" />);
    await screen.findByLabelText('Note to yourself');
    expect((screen.getByLabelText('Link for the tester') as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Edit test sheet' })).toBeNull();
    type('Note to yourself', 'Chased on Friday');
    press('Save note');
    await waitFor(() => expect(last('PUT', '/api/test-builds/b1')!.body).toEqual({ note: 'Chased on Friday' }));
  });

  it.each(OWNER_VERDICTS)('records "%s"', async (status, button) => {
    render(<TestBuilds projectId="p1" />);
    await screen.findByLabelText('Link for the tester');
    press(button);
    await waitFor(() => expect(last('POST', '/api/test-builds/b1/verdict')!.body).toEqual({ status }));
    await screen.findByText(BUILD_STATUS_LABEL[status as keyof typeof BUILD_STATUS_LABEL]);
  });

  it('a draft build cannot be marked sent, passed or failed', async () => {
    only({ status: 'draft', verdict: null, targets: [] });
    render(<TestBuilds projectId="p1" />);
    await screen.findByText(BUILD_STATUS_LABEL.draft);
    for (const [, button] of OWNER_VERDICTS) expect(screen.queryByRole('button', { name: button })).toBeNull();
  });

  it('the tester\'s results: what was taken, what was not, and the failures', async () => {
    routes['GET /api/test-builds/b1'] = () => ({ json: { build: build({ status: 'sent' }), failures: [] } });
    render(<TestBuilds projectId="p1" />);
    await screen.findByLabelText('Results the tester sent back');
    expect((screen.getByRole('button', { name: 'Read results' }) as HTMLButtonElement).disabled).toBe(true);
    type('Results the tester sent back', '-----BEGIN NEONCORE TEST RESULTS-----\n{}\n-----END NEONCORE TEST RESULTS-----');
    press('Read results');
    await waitFor(() => expect(last('POST', '/api/test-builds/b1/results')!.body.block).toMatch(/BEGIN NEONCORE TEST RESULTS/));
    const said = await screen.findByText(/2 answers recorded/);
    expect(said.textContent).toMatch(/1 not on this sheet \(ghost-1\)/);
    expect(said.textContent).toMatch(/1 could not be read/);
    expect(screen.getByText('Nothing downloads')).toBeTruthy();
    expect(screen.getByText('It crashes')).toBeTruthy();
  });

  it('a results block that is not one: the server\'s reason', async () => {
    routes['POST /api/test-builds/b1/results'] = () => ({ status: 400, json: { error: 'this is not a results block from a test sheet' } });
    render(<TestBuilds projectId="p1" />);
    await screen.findByLabelText('Results the tester sent back');
    type('Results the tester sent back', 'hello');
    press('Read results');
    await screen.findByText(/this is not a results block from a test sheet/);
  });

  it('failures: open a fix for the chosen ones — a smoke failure needs its feature — or set one aside', async () => {
    render(<TestBuilds projectId="p1" />);
    await screen.findByText('It crashes');
    const open = () => screen.getByRole('button', { name: /Open fix stage/ }) as HTMLButtonElement;
    expect(open().disabled).toBe(true);                                   // nothing chosen
    fireEvent.click(screen.getByLabelText('Fix: The app opens'));
    // A smoke check belongs to no feature: the owner says which one fixes it — only this project's features are offered.
    const pick = await screen.findByLabelText('Which feature fixes it');
    await within(pick).findByText('Export to PDF');
    expect(within(pick).queryByText(/Another project/)).toBeNull();
    expect(open().disabled).toBe(true);
    fireEvent.change(pick, { target: { value: 'pl1' } });
    expect(open().disabled).toBe(false);
    fireEvent.click(open());
    await waitFor(() => expect(last('POST', '/api/test-builds/b1/fix-stage')!.body).toEqual({ failureIds: ['f2'], pilotId: 'pl1' }));
    await screen.findByText(/A fix stage is open/);
    await screen.findByText('Being fixed');

    press('Set aside: Export a report');
    await waitFor(() => expect(last('POST', '/api/test-builds/b1/failures/f1/dismiss')).toBeTruthy());
    await screen.findByText('Set aside');
  });

  it('a failure of a feature needs no pick: it is fixed in that feature', async () => {
    render(<TestBuilds projectId="p1" />);
    await screen.findByText('Nothing downloads');
    fireEvent.click(screen.getByLabelText('Fix: Export a report'));
    expect(screen.queryByLabelText('Which feature fixes it')).toBeNull();
    press(/Open fix stage/);
    await waitFor(() => expect(last('POST', '/api/test-builds/b1/fix-stage')!.body).toEqual({ failureIds: ['f1'] }));
  });
});

describe('the whole set', () => {
  it(`all ${ROUTES.length} routes were called by a control above`, () => {
    expect(ROUTES.length).toBe(19);
    expect(new Set(Object.keys(defaults())).size).toBe(ROUTES.length - 1);   // every route but the sheet (a link, not a fetch) is served by the fake
    expect(ROUTES.filter((r) => !seen.has(r))).toEqual([]);
  });
});
