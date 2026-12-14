/**
 * WHAT NEONCORE RAN, WHAT IT DID NOT HAVE TO, AND WHAT WAS ONLY CLAIMED — on the feature itself.
 *
 * REQUESTED: "we should always run deltas in code and not rerun full suites just for the sake of
 * it" and "can't trust the tests Claude writes". The server reuses an earlier pass on identical
 * code and keeps a ledger (lib/check-results.ts, lib/verification-ledger.ts); this is the SET of
 * places the feature's own panel has to show it — 7:
 *
 *   1. a reused result says so on its criterion (not "passes (0s)")
 *   2. Retest on a delivered feature offers "Run anyway" (force)
 *   3. the tests under review offer "Run anyway" once a result was reused (force)
 *   4. Epic QA offers "Run anyway" (force)
 *   5. the ledger: who decided each criterion — the server's run, or only a claim — the test
 *      review record, and an entry's output on demand
 *   6. checks ran vs reused with the time saved, and a passing check that modified files (so it
 *      can never be reused) with a one-click ignore
 *   7. time per stage: agent working vs waiting
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/react';

const calls = vi.hoisted(() => ({
  retest: [] as unknown[], run: [] as unknown[], epic: [] as unknown[], ignore: [] as unknown[], output: [] as unknown[],
  plainRetest: [] as string[], plainRun: [] as string[], plainEpic: [] as string[],
  ledger: null as unknown, stats: null as unknown,
}));
vi.mock('../../lib/api', () => ({ api: {
  retestAcceptance: (id: string) => { calls.plainRetest.push(id); return Promise.resolve({}); },
  runAcceptanceTests: (id: string) => { calls.plainRun.push(id); return Promise.resolve({}); },
  addAcceptanceFixStage: () => Promise.resolve({}),
  runEpicQa: (id: string) => { calls.plainEpic.push(id); return Promise.resolve({}); },
  getEpicQa: () => Promise.resolve({ run: null, current: null }),
} }));
vi.mock('../../lib/ledgerApi', async (orig) => ({
  ...(await orig<typeof import('../../lib/ledgerApi')>()),
  ledgerApi: {
    ledger: () => Promise.resolve(calls.ledger),
    stats: () => Promise.resolve(calls.stats),
    output: (pilotId: string, entryId: string) => { calls.output.push([pilotId, entryId]); return Promise.resolve({ entryId, kind: 'server-output', text: 'ok 12 tests', at: '2026-12-09T10:00:00Z' }); },
    retest: (id: string, o: unknown) => { calls.retest.push([id, o]); return Promise.resolve({}); },
    runTests: (id: string, o: unknown) => { calls.run.push([id, o]); return Promise.resolve({}); },
    runEpicQa: (id: string, o: unknown) => { calls.epic.push([id, o]); return Promise.resolve({}); },
    ignorePaths: (projectId: string, paths: string[]) => { calls.ignore.push([projectId, paths]); return Promise.resolve({}); },
  },
}));

import { ContractCard } from '../AcceptanceContractPanel';
import { EpicQaControls } from '../EpicQaControls';
import { VerificationLedger } from '../VerificationLedger';

const result = (criterionId: string, over: Record<string, unknown> = {}) => ({
  criterionId, command: 'npm test', exitCode: 0, passed: true, timedOut: false, output: 'ok', durationMs: 4200, at: '2026-12-09T10:00:00Z', ...over,
});
const state = (id: string, last: unknown = null) => ({
  id, text: `Criterion ${id}`, expect: '', verify: 'test', outcome: 'pass', test: { command: 'npm test', files: [] }, last, lastStage: '', baseline: null, verdict: null, confirmation: null, reviewer: '',
});
const pilot = (phase: string, states: unknown[], over: Record<string, unknown> = {}) => ({
  id: 'pilot-1', projectId: 'proj-1', phase, attention: '', stages: [],
  acceptance: {
    id: 'c1', pilotId: 'pilot-1', status: 'locked', version: 1, criteria: states, states, tests: [], draftTests: [], verifications: [], amendments: [], tamper: null, checklist: null,
    activity: null, retesting: false, baselineFresh: false, request: null, waitReason: '', testNotes: '', feedback: '', baseline: null, approval: null, amending: null,
    passing: states.length, total: states.length, ...over,
  },
} as never);

const entry = (over: Record<string, unknown>) => ({
  id: 'e', source: 'stage', who: 'server', status: 'passed', claim: '', by: '', context: '', at: '2026-12-09T10:00:00Z', criterionId: '', command: '', repoPath: '', machine: '',
  fingerprint: '', head: '', outcome: null, reusedFromAt: '', durationMs: null, savedMs: null, exitCode: null, timedOut: false, hasOutput: false, evidence: null, ...over,
});
const row = (criterionId: string, over: Record<string, unknown>) => ({
  criterionId, text: `Criterion ${criterionId}`, expect: '', method: 'test', how: { command: 'npm test', files: [] }, status: 'not-run', waived: false, who: null, claim: '', at: '',
  fingerprint: '', outcome: null, reusedFromAt: '', durationMs: null, entryId: null, entries: [], ...over,
});
const LEDGER = {
  pilotId: 'pilot-1', goalId: 'g1', contractStatus: 'locked', version: 1, lockedAt: '2026-12-09T09:00:00Z',
  testReview: { reviewerAgentId: 'a2', reviewerName: 'Reviewer-7', engine: 'claude', sameEngine: true, verdict: 'approve', note: 'each test checks its criterion', at: '2026-12-09T09:30:00Z' },
  criteria: [
    row('AC-1', { status: 'passed', who: 'server', outcome: 'ran', durationMs: 4200, at: '2026-12-09T10:00:00Z', entryId: 'e1',
      entries: [entry({ id: 'e1', criterionId: 'AC-1', outcome: 'ran', durationMs: 4200, hasOutput: true, context: 'stage 2 (Build)', command: 'npm test' })] }),
    row('AC-2', { status: 'passed', who: 'server', outcome: 'reused', reusedFromAt: '2026-12-09T08:15:00Z', at: '2026-12-09T10:00:00Z', entryId: 'e2',
      entries: [entry({ id: 'e2', criterionId: 'AC-2', outcome: 'reused', reusedFromAt: '2026-12-09T08:15:00Z', savedMs: 61000 })] }),
    row('AC-3', { status: 'failed', who: 'server', outcome: 'ran', at: '2026-12-09T10:00:00Z', entryId: 'e3',
      entries: [entry({ id: 'e3', criterionId: 'AC-3', status: 'failed', outcome: 'ran', exitCode: 1 }),
        entry({ id: 'c3', criterionId: 'AC-3', source: 'tester-report', who: 'human', status: 'claimed', claim: 'pass — looked fine to me', by: 'Dana' })] }),
    row('AC-4', { status: 'claimed', who: 'agent', claim: 'all tests pass', entryId: 'c4',
      entries: [entry({ id: 'c4', criterionId: 'AC-4', source: 'step-report', who: 'agent', status: 'claimed', claim: 'all tests pass', by: 'Builder-3', hasOutput: true })] }),
    row('AC-5', {}),
  ],
  featureChecks: [entry({ id: 'f1', source: 'suite', outcome: 'ran', durationMs: 90000, command: 'npm test', context: 'Full suite' })],
  featureClaims: [entry({ id: 'fc1', source: 'run-report', who: 'agent', status: 'claimed', claim: '214 tests passing', by: 'Builder-3' })],
  summary: { total: 5, passed: 2, failed: 1, claimed: 1, notRun: 1 },
};
const check = (id: string, over: Record<string, unknown>) => ({
  id, site: 'stage', pilotId: 'pilot-1', epicId: '', criterionId: 'AC-1', repoPath: '/repo', command: 'npm test', passed: true, timedOut: false, exitCode: 0,
  durationMs: 4200, outcome: 'ran', savedMs: 0, changedFiles: 0, changedPaths: [], hasFingerprint: true, at: '2026-12-09T10:00:00Z', ...over,
});
const totals = (wallMs: number, agentActiveMs: number, waitingMs: number, unknownSteps = 0) => ({ wallMs, agentActiveMs, waitingMs, steps: 2, unknownSteps });
const STATS = {
  scope: { kind: 'pilot', id: 'pilot-1' },
  checkStats: { ran: 6, ranMs: 252000, reused: 9, savedMs: 549000, notReusable: { noFingerprint: 1, changedTheTree: 2 } },
  recentChecks: [
    check('k1', { changedFiles: 2, changedPaths: ['coverage/lcov.info', 'test-results/junit.xml'] }),
    check('k2', { changedFiles: 1, changedPaths: ['coverage/lcov.info'] }),
    check('k3', { outcome: 'reused', savedMs: 61000 }),
    check('k4', { passed: false, exitCode: 1, changedFiles: 1, changedPaths: ['tmp/failed.log'] }),
  ],
  time: {
    pilotId: 'pilot-1', goalId: 'g1',
    stages: [
      { stageId: 's1', position: 0, kind: 'workflow', key: 'build', title: 'Build', status: 'completed', runId: 'w1', startedAt: '', completedAt: '', stageWallMs: 3600000, totals: totals(3600000, 900000, 2700000), steps: [] },
      { stageId: 's2', position: 1, kind: 'workflow', key: 'review', title: 'Review', status: 'running', runId: 'w2', startedAt: '', completedAt: null, stageWallMs: 600000, totals: totals(600000, 480000, 120000, 1), steps: [] },
      { stageId: 's3', position: 2, kind: 'workflow', key: 'ship', title: 'Ship', status: 'pending', runId: '', startedAt: null, completedAt: null, stageWallMs: 0, totals: { ...totals(0, 0, 0), steps: 0 }, steps: [] },
    ],
    totals: totals(4200000, 1380000, 2820000, 1),
  },
};

const q = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel);
const all = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)];

beforeEach(() => {
  for (const k of ['retest', 'run', 'epic', 'ignore', 'output', 'plainRetest', 'plainRun', 'plainEpic'] as const) calls[k].length = 0;
  calls.ledger = LEDGER; calls.stats = STATS;
});
afterEach(() => cleanup());

describe('1 · a reused result says so', () => {
  it('names the earlier run it stands on instead of pretending it just ran', () => {
    const reused = result('AC-1', { reused: true, reusedFrom: '2026-12-09T08:15:00Z', durationMs: 0 });
    render(<ContractCard pilot={pilot('running', [state('AC-1', reused), state('AC-2', result('AC-2'))])} onChanged={() => {}} />);
    const r1 = q('[data-testid="criterion-AC-1"]')!;
    expect(r1.querySelector('[data-reused]')).not.toBeNull();
    expect(r1.textContent).toMatch(/reused — passed on this exact code at \d\d:\d\d, not run again/);
    expect(q('[data-testid="criterion-AC-2"] [data-reused]')).toBeNull();
    expect(q('[data-testid="criterion-AC-2"]')!.textContent).toContain('passes (exit 0, 4.2s)');
  });
});

describe('2 · Retest → Run anyway', () => {
  it('Retest reuses what it can; Run anyway forces every test to execute', async () => {
    render(<ContractCard pilot={pilot('completed', [state('AC-1')])} onChanged={() => {}} />);
    expect(q('[data-retest]')!.textContent).toContain('A test whose code has not changed since it last passed is not run again');
    fireEvent.click(q('[data-retest-button]')!);
    await waitFor(() => expect(calls.plainRetest).toEqual(['pilot-1']));
    expect(calls.retest).toEqual([]);
    fireEvent.click(q('[data-retest-force]')!);
    await waitFor(() => expect(calls.retest).toEqual([['pilot-1', { force: true }]]));
  });

  it('is not offered while a retest is running', () => {
    render(<ContractCard pilot={pilot('completed', [state('AC-1')], { retesting: true })} onChanged={() => {}} />);
    expect(q<HTMLButtonElement>('[data-retest-force]')!.disabled).toBe(true);
  });
});

describe('3 · tests under review → Run anyway', () => {
  const draft = [{ criterionId: 'AC-1', command: 'npm test', files: [] }];
  it('offered only when a result was reused', async () => {
    const fresh = { at: '', results: [result('AC-1', { passed: false, exitCode: 1 })], error: '' };
    render(<ContractCard pilot={pilot('running', [state('AC-1')], { status: 'review', draftTests: draft, baselineFresh: true, baseline: fresh })} onChanged={() => {}} />);
    expect(q('[data-run-force]')).toBeNull();
    cleanup();
    const reused = { at: '', results: [result('AC-1', { reused: true, reusedFrom: '2026-12-09T08:15:00Z' })], error: '' };
    render(<ContractCard pilot={pilot('running', [state('AC-1')], { status: 'review', draftTests: draft, baselineFresh: true, baseline: reused })} onChanged={() => {}} />);
    expect(q('[data-reused]')).not.toBeNull();
    fireEvent.click(q('[data-run-force]')!);
    await waitFor(() => expect(calls.run).toEqual([['pilot-1', { force: true }]]));
    expect(calls.plainRun).toEqual([]);
  });
});

describe('4 · Epic QA → Run anyway', () => {
  const summary = (status: string) => ({ id: 'r1', status, passing: 19, total: 19, at: '2026-12-09T10:00:00Z', finishedAt: '', failing: [], blockedReason: null }) as never;
  it('after a run: Run QA again reuses, Run anyway forces', async () => {
    render(<EpicQaControls epicId="epic-1" epicName="Core" qa="waiting" run={summary('passed')} busy={false} onPassQa={() => {}} />);
    fireEvent.click(q('[data-epic-qa-force]')!);
    await waitFor(() => expect(calls.epic).toEqual([['epic-1', { force: true }]]));
    expect(calls.plainEpic).toEqual([]);
  });
  it.each([[null, 'never run'], ['running', 'running']])('not offered when QA is %s (%s)', (status, _why) => {
    render(<EpicQaControls epicId="epic-1" epicName="Core" qa="waiting" run={status ? summary(status) : null} busy={false} onPassQa={() => {}} />);
    expect(q('[data-epic-qa-force]')).toBeNull();
  });
});

describe('5 · the ledger', () => {
  const open = async () => {
    render(<VerificationLedger pilotId="pilot-1" projectId="proj-1" />);
    fireEvent.click(q('[data-ledger-toggle]')!);
    await waitFor(() => expect(q('[data-ledger-summary]')).not.toBeNull());
  };

  it('loads nothing until it is opened', async () => {
    calls.ledger = new Promise(() => {}); calls.stats = new Promise(() => {});
    render(<VerificationLedger pilotId="pilot-1" projectId="proj-1" />);
    expect(q('[data-ledger-summary]')).toBeNull();
    expect(q('[data-ledger-row]')).toBeNull();
  });

  it('every criterion: who decided it — the server ran it, reused it, or it is only a claim', async () => {
    await open();
    expect(q('[data-ledger-summary]')!.textContent).toBe('2 passed · 1 failed · 1 claimed only · 1 not run — of 5');
    const rows = all('[data-ledger-row]');
    expect(rows.map((r) => [r.getAttribute('data-ledger-row'), r.getAttribute('data-status')])).toEqual([
      ['AC-1', 'passed'], ['AC-2', 'passed'], ['AC-3', 'failed'], ['AC-4', 'claimed'], ['AC-5', 'not-run'],
    ]);
    const label = (id: string) => q(`[data-ledger-row="${id}"] [data-ledger-status]`)!.textContent;
    expect(label('AC-1')).toBe('Passed — NeonCore ran it');
    expect(label('AC-2')).toMatch(/^Passed — reused from \d\d:\d\d, same code$/);
    expect(label('AC-3')).toBe('Failed — NeonCore ran it');
    expect(label('AC-4')).toBe('Claimed only — nothing ran');
    expect(label('AC-5')).toBe('Not run');
  });

  it('a claim is never dressed as a pass: it is shown as what somebody said, under the result that decides', async () => {
    await open();
    const claims = all('[data-ledger-entry][data-who="human"], [data-ledger-entry][data-who="agent"]');
    expect(claims.length).toBe(3);
    for (const c of claims) {
      expect(c.getAttribute('data-status')).toBe('claimed');
      expect(c.textContent).toMatch(/says:/);
      expect(c.className).not.toMatch(/emerald/);
    }
    const ac3 = q('[data-ledger-row="AC-3"]')!;
    expect(ac3.getAttribute('data-status')).toBe('failed');
    expect(ac3.textContent).toContain('Dana says: pass — looked fine to me');
  });

  it('the test review record — and that the reviewer ran on the same engine as the writer', async () => {
    await open();
    const r = q('[data-test-review]')!;
    expect(r.textContent).toContain('Reviewer-7');
    expect(r.textContent).toContain('approve');
    expect(r.textContent).toContain('each test checks its criterion');
    expect(q('[data-same-engine]')!.textContent).toMatch(/same engine/i);
  });

  it('with no review record it says the tests were not independently reviewed', async () => {
    calls.ledger = { ...LEDGER, testReview: null };
    await open();
    expect(q('[data-test-review]')!.textContent).toMatch(/not reviewed by a second agent/);
    expect(q('[data-same-engine]')).toBeNull();
  });

  it('feature-level checks and claims are listed apart', async () => {
    await open();
    expect(q('[data-feature-checks]')!.textContent).toContain('Full suite');
    expect(q('[data-feature-claims]')!.textContent).toContain('Builder-3 says: 214 tests passing');
  });

  it('output is fetched on demand, only for an entry that has some', async () => {
    await open();
    expect(all('[data-entry-output]').map((b) => b.getAttribute('data-entry-output'))).toEqual(['e1', 'c4']);
    fireEvent.click(q('[data-entry-output="e1"]')!);
    await waitFor(() => expect(q('[data-entry-output-text="e1"]')!.textContent).toBe('ok 12 tests'));
    expect(calls.output).toEqual([['pilot-1', 'e1']]);
  });

  it('a ledger that cannot be read says so', async () => {
    calls.ledger = Promise.reject(new Error('no such pipeline'));
    render(<VerificationLedger pilotId="pilot-1" projectId="proj-1" />);
    fireEvent.click(q('[data-ledger-toggle]')!);
    await waitFor(() => expect(q('[data-ledger-error]')!.textContent).toContain('no such pipeline'));
  });
});

describe('6 · ran vs reused, and checks that can never be reused', () => {
  const open = async (projectId = 'proj-1') => {
    render(<VerificationLedger pilotId="pilot-1" projectId={projectId} />);
    fireEvent.click(q('[data-ledger-toggle]')!);
    await waitFor(() => expect(q('[data-check-stats]')).not.toBeNull());
  };

  it('counts and time: what ran, what was reused, what that saved', async () => {
    await open();
    expect(q('[data-check-stats]')!.textContent).toBe('6 checks ran (4m 12s) · 9 reused (9m 9s saved)');
  });

  it('PASSING checks that modified files: each path once, with how many checks wrote it, and one click to ignore it', async () => {
    await open();
    const paths = all('[data-modified-path]');
    // k4 failed — a failing run is never reused anyway, so its file is not a reuse problem.
    expect(paths.map((p) => [p.getAttribute('data-modified-path'), p.getAttribute('data-count')])).toEqual([
      ['coverage/lcov.info', '2'], ['test-results/junit.xml', '1'],
    ]);
    expect(q('[data-modified]')!.textContent).toContain('2 passing checks modified files');
    fireEvent.click(q('[data-ignore-path="coverage/lcov.info"]')!);
    await waitFor(() => expect(calls.ignore).toEqual([['proj-1', ['coverage/lcov.info']]]));
    await waitFor(() => expect(q('[data-modified-path="coverage/lcov.info"]')!.getAttribute('data-ignored')).toBe('true'));
    expect(q('[data-ignore-path="coverage/lcov.info"]')).toBeNull();
  });

  it('a feature filed under no project has nowhere to keep an ignore list — the paths are shown, the button is not', async () => {
    await open('');
    expect(all('[data-modified-path]').length).toBe(2);
    expect(all('[data-ignore-path]').length).toBe(0);
  });

  it('nothing modified anything: no warning', async () => {
    calls.stats = { ...STATS, recentChecks: [check('k3', { outcome: 'reused' })], checkStats: { ...STATS.checkStats, notReusable: { noFingerprint: 0, changedTheTree: 0 } } };
    await open();
    expect(q('[data-modified]')).toBeNull();
  });
});

describe('7 · time per stage: working vs waiting', () => {
  it('every stage that started, with its split; a stage that has not started is not listed', async () => {
    render(<VerificationLedger pilotId="pilot-1" projectId="proj-1" />);
    fireEvent.click(q('[data-ledger-toggle]')!);
    await waitFor(() => expect(q('[data-stage-time]')).not.toBeNull());
    const stages = all('[data-stage-time]');
    expect(stages.map((s) => s.getAttribute('data-stage-time'))).toEqual(['s1', 's2']);
    expect(stages[0].textContent).toBe('1 · Build1h 0m · agent working 15m 0s · waiting 45m 0s');
    expect(stages[1].textContent).toBe('2 · Review10m 0s · agent working 8m 0s · waiting 2m 0s · 1 step unmeasured');
    expect(q('[data-time-total]')!.textContent).toBe('Total 1h 10m · agent working 23m 0s · waiting 47m 0s · 1 step unmeasured');
  });
});
