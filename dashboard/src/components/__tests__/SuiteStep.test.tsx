import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

/**
 * THE SUITE STEP, EVERYWHERE THE DASHBOARD SHOWS A STEP.
 *
 * A `suite` step is run by the server (lib/suite-step.ts): no prompt, no cartridge. The dashboard
 * has to treat it as a step type of its own in every place that switches on the type, say what the
 * server did per repo for every outcome the server can report, and — when a red suite waits for a
 * person — offer every action the server accepts. Each of those is a set, so each is iterated.
 */
const mocks = vi.hoisted(() => ({ resolveBlockedStep: vi.fn(), getWorkflowV2: vi.fn(), suiteAction: vi.fn() }));
vi.mock('../../lib/api', () => ({ api: { resolveBlockedStep: mocks.resolveBlockedStep, getWorkflowV2: mocks.getWorkflowV2 } }));
vi.mock('../../lib/suiteApi', () => ({ suiteAction: mocks.suiteAction, SUITE_ACTIONS: ['run-anyway', 'back-to-work', 'run-on-base'] }));

import {
  suiteWords, suiteRepos, outcomeLine, securityLine, SUITE_OUTCOMES, SuiteOutcome, SuiteRunning, SuiteChoice, SuiteConfig, SuiteHold,
  type SuiteRepo, type SuiteSecurity,
} from '../SuiteStep';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (file: string) => readFileSync(resolve(SRC, file), 'utf8');

const repo = (over: Partial<SuiteRepo>): SuiteRepo => ({
  home: 'neoncore', command: 'npm test', mode: 'delta', outcome: 'ran', passed: true, timedOut: false, exitCode: 0, durationMs: 12_300, security: [], ...over,
});

describe('suite is a step type of its own at every site that switches on the type', () => {
  const canvas = read('components/WorkflowCanvasEditor.tsx');
  const SITES: [string, RegExp][] = [
    ['frame colour', /TYPE_FRAME[\s\S]{0,400}\bsuite: '/],
    ['node badge', /data\.executorType === 'suite' &&/],
    ['node body shows the words, not the marker', /suiteWords\(data\.prompt\)/],
    ['type select option', /<option value="suite">Full Suite \(server runs the project's test command\)<\/option>/],
    ['no prompt field', /step\.executorType !== 'quality-gate' && step\.executorType !== 'suite'/],
    ['config panel', /step\.executorType === 'suite' && \(\s*<SuiteConfig/],
    ['running: no agent', /<SuiteRunning\b/],
    ['finished: per-repo outcome', /<SuiteOutcome\b/],
    ['red hold: the suite choice', /<SuiteChoice\b/],
    ['message sent to agent shows the words', /suiteWords\(step\.dispatchedPrompt\)/],
  ];
  it.each(SITES)('canvas editor: %s', (_name, pattern) => { expect(canvas).toMatch(pattern); });

  it('the canvas colours the node kind', () => {
    expect(read('index.css')).toMatch(/\.flow-node\[data-kind="suite"\]/);
  });

  // A suite has no prompt to ask for at launch: neither launch dialog may list it as a missing one.
  it.each(['components/WorkflowCanvasEditor.tsx', 'components/WorkflowPanel.tsx'])('%s asks no prompt of a suite step', (file) => {
    expect(read(file)).toMatch(/A suite step has no prompt/);
  });

  // The generic blocked choice stays; a suite hold swaps in beside every one of them.
  it.each(['components/RunProgress.tsx'])('%s: every blocked choice is wrapped for a suite hold', (file) => {
    const src = read(file);
    expect((src.match(/<SuiteHold\b/g) ?? []).length).toBe((src.match(/<BlockedChoice\b/g) ?? []).length);
  });
});

describe('suiteWords', () => {
  const CASES: [string, string][] = [
    ['[[FULL_SUITE|Run the full suite]] then report.', 'Run the full suite then report.'],
    ['a [[FULL_SUITE|one]] b [[FULL_SUITE|two\nlines]] c', 'a one b two\nlines c'],
    ['no marker here', 'no marker here'],
    ['', ''],
  ];
  it.each(CASES)('%j', (raw, shown) => {
    expect(suiteWords(raw)).toBe(shown);
    expect(suiteWords(raw)).not.toMatch(/FULL_SUITE|\[\[|\]\]/);
  });
});

describe('every outcome the server reports has its own plain line', () => {
  it('covers the server set', () => {
    expect([...SUITE_OUTCOMES].sort()).toEqual(['ran', 'reused', 'skipped', 'unchanged', 'unreachable']);
  });

  const WORDS: Record<(typeof SUITE_OUTCOMES)[number], RegExp> = {
    ran: /passed in 12\.3s/i,
    reused: /reused — same code as/i,
    unchanged: /nothing changed since it last failed/i,
    skipped: /no test command/i,
    unreachable: /could not be reached/i,
  };
  it.each(SUITE_OUTCOMES)('%s', (outcome) => {
    const line = outcomeLine(repo({ outcome, passed: outcome === 'ran' || outcome === 'reused' }));
    expect(line).toMatch(WORDS[outcome]);
    const others = SUITE_OUTCOMES.filter((o) => o !== outcome).map((o) => outcomeLine(repo({ outcome: o, passed: o === 'ran' || o === 'reused' })));
    expect(others).not.toContain(line);
  });

  it('a run that failed or timed out says so', () => {
    expect(outcomeLine(repo({ passed: false, exitCode: 1 }))).toMatch(/failed in 12\.3s/i);
    expect(outcomeLine(repo({ passed: false, timedOut: true, exitCode: null }))).toMatch(/timed out/i);
  });

  it('a reused pass names the earlier run when the record has its time', () => {
    expect(outcomeLine(repo({ outcome: 'reused', reusedAt: '2026-12-09T10:05:00Z' }))).toMatch(/same code as the run at /);
  });

  it.each(SUITE_OUTCOMES)('renders %s from the step record, with the mode', (outcome) => {
    const passed = outcome === 'ran' || outcome === 'reused';
    render(<SuiteOutcome config={{ _suite: { passed, durationMs: 12_300, at: '2026-12-09T10:00:00Z', repos: [repo({ outcome, passed, mode: outcome === 'skipped' ? 'none' : 'full' })] } }} result="" />);
    const row = screen.getByTestId('suite-repo');
    expect(row.getAttribute('data-outcome')).toBe(outcome);
    expect(row.textContent).toMatch(/neoncore/);
    if (outcome === 'ran') expect(row.textContent).toMatch(/full/);
  });
});

describe('the outcome is read from the result text when the step has no record', () => {
  const TEXT = [
    'STATUS: FAIL',
    'Suite run by the NeonCore server (no agent ran it).',
    '',
    '── repo-ran  (in /w/a)',
    '$ npm test   (delta against abcdef012345)',
    'PASSED in 4.2s.',
    '── repo-red  (in /w/b)',
    '$ npm test',
    'FAILED (exit 1) in 61.0s.',
    'some output',
    '── repo-reused  (in /w/c)',
    '$ npm test',
    'PASSED — already passed on exactly this code; not run again.',
    '── repo-unchanged  (in /w/d)',
    '$ npm test',
    'FAILED — nothing has changed since it last failed here, so it was not run again. Change the code, or use "Run anyway".',
    '── repo-skipped  (in /w/e)',
    "No test command is set for this repo in the project's check settings — not run.",
    '── repo-gone  (in /w/f)',
    'FAILED — ssh: connect to host timed out',
  ].join('\n');
  const EXPECTED: [string, SuiteRepo['outcome'], boolean][] = [
    ['repo-ran', 'ran', true], ['repo-red', 'ran', false], ['repo-reused', 'reused', true],
    ['repo-unchanged', 'unchanged', false], ['repo-skipped', 'skipped', false], ['repo-gone', 'unreachable', false],
  ];
  const repos = suiteRepos({}, TEXT);
  it('finds every repo', () => { expect(repos.map((r) => r.home)).toEqual(EXPECTED.map((e) => e[0])); });
  it.each(EXPECTED)('%s → %s', (home, outcome, passed) => {
    const r = repos.find((x) => x.home === home)!;
    expect(r.outcome).toBe(outcome);
    expect(r.passed).toBe(passed);
  });
  it('reads mode and duration of a run', () => {
    expect(repos[0]).toMatchObject({ mode: 'delta', durationMs: 4200 });
    expect(repos[1]).toMatchObject({ mode: 'full', durationMs: 61000 });
  });
  it('prefers the record', () => {
    expect(suiteRepos({ _suite: { repos: [repo({ home: 'from-record' })] } }, TEXT).map((r) => r.home)).toEqual(['from-record']);
  });
});

/**
 * THE SECURITY CHECKS OF A SUITE — the server runs them with the tests (lib/suite-step.ts) and
 * writes one line each. Every verdict the server can write is a row here; each is read from the
 * step record and from the result text, and each is shown under its repo.
 */
describe('the security checks the server ran with the suite', () => {
  // [name, what the record carries, the line the server writes, the words shown]
  const VERDICTS: [string, Partial<SuiteSecurity>, string, RegExp][] = [
    ['passed', { passed: true, durationMs: 1200 }, 'PASSED in 1.2s', /^passed in 1\.2s$/],
    ['failed', { passed: false, durationMs: 3400 }, 'FAILED (exit 1) in 3.4s', /^failed in 3\.4s$/],
    ['timed out', { passed: false, timedOut: true, durationMs: 60_000 }, 'TIMED OUT in 1m 0s', /^timed out in 1m 0s$/],
    ['reused', { passed: true, outcome: 'reused' }, 'PASSED, already passed on exactly this code (not run again)', /passed earlier on the same code/],
    ['unchanged', { passed: false, outcome: 'unchanged' }, 'FAILED, nothing has changed since it last failed here (not run again)', /nothing changed since it last failed/],
  ];
  const check = (over: Partial<SuiteSecurity>): SuiteSecurity => ({ label: 'Secrets scan', command: 'gitleaks detect', outcome: 'ran', passed: true, timedOut: false, durationMs: 0, ...over });

  it.each(VERDICTS)('%s: read from the record, shown under its repo', (_name, over, _line, words) => {
    const c = check(over);
    const read = suiteRepos({ _suite: { repos: [{ ...repo({}), security: [{ check: 'secrets', ...c }] }] } }, '')[0].security;
    expect(read).toEqual([c]);
    expect(securityLine(c)).toMatch(words);
    render(<SuiteOutcome config={{ _suite: { repos: [repo({ security: [c] })] } }} result="" />);
    const row = screen.getByTestId('suite-security');
    expect(row.getAttribute('data-passed')).toBe(c.passed ? 'true' : 'false');
    expect(row.textContent).toContain('Secrets scan');
    expect(row.textContent).toContain('$ gitleaks detect');
    expect(row.textContent).toMatch(new RegExp(words.source.replace(/[\^$]/g, '')));
  });

  it.each(VERDICTS)('%s: read from the result text when the step has no record', (_name, over, line) => {
    const text = ['Suite run by the NeonCore server (no agent ran it).', '', '── web  (in /w/a)', '$ npm test', 'PASSED in 4.2s.', `Security · Secrets scan: ${line} — ran: gitleaks detect`].join('\n');
    const r = suiteRepos({}, text)[0];
    expect(r).toMatchObject({ outcome: 'ran', passed: true, command: 'npm test' });
    expect(r.security).toEqual([check(over)]);
  });

  it('a repo with security checks and no test command: the tests are skipped, the checks are shown', () => {
    const text = ['── api  (in /w/b)', "No test command is set for this repo in the project's check settings — not run.",
      'Security · Secrets scan: PASSED in 0.4s — ran: gitleaks detect', 'Security · Dependency audit: FAILED (exit 1) in 2.0s — ran: npm audit --audit-level=high'].join('\n');
    const r = suiteRepos({}, text)[0];
    expect(r.outcome).toBe('skipped');
    expect(r.security.map((c) => [c.label, c.passed, c.command])).toEqual([['Secrets scan', true, 'gitleaks detect'], ['Dependency audit', false, 'npm audit --audit-level=high']]);
  });

  it('a repo with no security check shows none', () => {
    render(<SuiteOutcome config={{ _suite: { repos: [repo({})] } }} result="" />);
    expect(screen.queryByTestId('suite-security')).toBeNull();
  });
});

describe('SuiteRunning', () => {
  it('says the server is running it — no agent', () => {
    render(<SuiteRunning config={{ _serverSuite: true }} />);
    expect(screen.getByText(/The server is running the suite — no agent/)).toBeTruthy();
  });
  it('says the audit runs on the cartridge once the suite is green', () => {
    render(<SuiteRunning config={{ _asAgentGate: true, _suiteGreen: 'STATUS: PASS' }} cartridge="Atlas" />);
    expect(screen.getByText(/Suite green — Work Standard Check running on Atlas/)).toBeTruthy();
  });
  it('shows nothing for a step the server is not running', () => {
    const { container } = render(<SuiteRunning config={{}} />);
    expect(container.textContent).toBe('');
  });
});

describe('SuiteChoice — every action the server accepts on a red suite', () => {
  beforeEach(() => {
    mocks.resolveBlockedStep.mockReset().mockResolvedValue({});
    mocks.suiteAction.mockReset().mockResolvedValue({ ok: true });
  });

  it('shows the ask', () => {
    render(<SuiteChoice workflowId="w1" stepId="s1" ask="The suite is still red after 2 trips back to the work." />);
    expect(screen.getByText(/The suite is still red after 2 trips back to the work\./)).toBeTruthy();
  });

  const SUITE_BUTTONS: [string, string][] = [
    ['Back to the work', 'back-to-work'],
    ['Run on base', 'run-on-base'],
    ['Run anyway', 'run-anyway'],
  ];
  it.each(SUITE_BUTTONS)('"%s" sends %s', async (label, action) => {
    const done = vi.fn();
    render(<SuiteChoice workflowId="w1" stepId="s1" ask="red" onDone={done} />);
    fireEvent.click(screen.getByRole('button', { name: label }));
    await waitFor(() => expect(mocks.suiteAction).toHaveBeenCalledWith('w1', 's1', action));
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(mocks.resolveBlockedStep).not.toHaveBeenCalled();
  });

  it('the buttons cover the whole server set', () => {
    expect(SUITE_BUTTONS.map((b) => b[1]).sort()).toEqual(['back-to-work', 'run-anyway', 'run-on-base']);
    // …and that is the set the route accepts (the API file is the dashboard's copy of it).
    const src = read('lib/suiteApi.ts');
    for (const [, action] of SUITE_BUTTONS) expect(src).toContain(`'${action}'`);
  });

  it('"Fixed — run again" is the blocked continue, and says it runs only if the code changed', async () => {
    render(<SuiteChoice workflowId="w1" stepId="s1" ask="red" />);
    expect(screen.getByText(/runs again only if the code changed/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Fixed — run again' }));
    await waitFor(() => expect(mocks.resolveBlockedStep).toHaveBeenCalledWith('w1', 's1', 'continue', undefined));
    expect(mocks.suiteAction).not.toHaveBeenCalled();
  });

  it('stops the run only on a second, confirming click', async () => {
    render(<SuiteChoice workflowId="w1" stepId="s1" ask="red" />);
    fireEvent.click(screen.getByRole('button', { name: 'Stop the run' }));
    expect(mocks.resolveBlockedStep).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, stop it' }));
    await waitFor(() => expect(mocks.resolveBlockedStep).toHaveBeenCalledWith('w1', 's1', 'stop', undefined));
  });

  it('says what went wrong', async () => {
    mocks.suiteAction.mockRejectedValue(new Error('The suite is already running on the base commit'));
    render(<SuiteChoice workflowId="w1" stepId="s1" ask="red" />);
    fireEvent.click(screen.getByRole('button', { name: 'Run on base' }));
    await waitFor(() => expect(screen.getByText('The suite is already running on the base commit')).toBeTruthy());
  });

  const BASE: [string, Record<string, unknown>, RegExp][] = [
    ['running', { running: true, at: '2026-12-09T10:00:00Z' }, /Running the suite on the base commit/],
    ['green', { running: false, verdict: 'green', summary: 'The suite PASSES on the base commit: this work turned it red.' }, /Green on base: this work broke it/],
    ['red', { running: false, verdict: 'red', summary: 'The suite FAILS on the base commit too.' }, /Red on base too: not caused by this work/],
    ['not-run', { running: false, verdict: 'not-run', summary: 'The suite could not be run on a base commit.' }, /could not be run on a base commit/],
  ];
  it.each(BASE)('base run: %s', (_name, baseRun, words) => {
    render(<SuiteChoice workflowId="w1" stepId="s1" ask="red" baseRun={baseRun} />);
    expect(screen.getByTestId('suite-base-run').textContent).toMatch(words);
    const button = screen.getByRole('button', { name: 'Run on base' }) as HTMLButtonElement;
    expect(button.disabled).toBe(baseRun.running === true);
  });
});

describe('SuiteHold — a blocked step that is a red suite gets the suite choice', () => {
  beforeEach(() => { mocks.getWorkflowV2.mockReset(); });
  const blocked = <p>generic blocked choice</p>;

  it('a suite hold', async () => {
    mocks.getWorkflowV2.mockResolvedValue({ steps: [{ id: 's1', executorConfig: { _serverSuite: true, _blockedHold: { ask: 'The suite is still red.' } } }] });
    render(<SuiteHold workflowId="w1" stepId="s1" ask="The suite is still red.">{blocked}</SuiteHold>);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Run on base' })).toBeTruthy());
    expect(screen.queryByText('generic blocked choice')).toBeNull();
  });

  it('any other blocked step keeps the generic choice', async () => {
    mocks.getWorkflowV2.mockResolvedValue({ steps: [{ id: 's1', executorConfig: { _blockedHold: { ask: 'Do X' } } }] });
    render(<SuiteHold workflowId="w1" stepId="s1" ask="Do X">{blocked}</SuiteHold>);
    await waitFor(() => expect(mocks.getWorkflowV2).toHaveBeenCalledWith('w1'));
    expect(screen.getByText('generic blocked choice')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Run on base' })).toBeNull();
  });

  it('and keeps it when the step cannot be read', async () => {
    mocks.getWorkflowV2.mockRejectedValue(new Error('offline'));
    render(<SuiteHold workflowId="w1" stepId="s1" ask="Do X">{blocked}</SuiteHold>);
    await waitFor(() => expect(mocks.getWorkflowV2).toHaveBeenCalled());
    expect(screen.getByText('generic blocked choice')).toBeTruthy();
  });
});

describe('SuiteConfig', () => {
  const step = { executorConfig: { fallbackGate: 'test', maxRetries: 2 } };

  it('explains the fallback and where the command is set', () => {
    render(<SuiteConfig step={step} onUpdate={() => {}} isExecuting={false} />);
    expect(screen.getByText(/Used only when the project has no test command/)).toBeTruthy();
    expect(screen.getByText(/The command itself is set per project/)).toBeTruthy();
  });

  it.each(['test', 'standard'])('the fallback can be %s', (gate) => {
    const onUpdate = vi.fn();
    render(<SuiteConfig step={step} onUpdate={onUpdate} isExecuting={false} />);
    fireEvent.change(screen.getByLabelText('If the project has no test command'), { target: { value: gate } });
    expect(onUpdate).toHaveBeenCalledWith({ executorConfig: { fallbackGate: gate, maxRetries: 2 } });
  });

  it('sets the trips back to the work', () => {
    const onUpdate = vi.fn();
    render(<SuiteConfig step={step} onUpdate={onUpdate} isExecuting={false} />);
    fireEvent.change(screen.getByLabelText('Trips back to the work'), { target: { value: '3' } });
    expect(onUpdate).toHaveBeenCalledWith({ executorConfig: { fallbackGate: 'test', maxRetries: 3 } });
  });
});
