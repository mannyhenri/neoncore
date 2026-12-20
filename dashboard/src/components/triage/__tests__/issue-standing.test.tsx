/**
 * THE ISSUE PAGE SAYS WHERE THE BUG STANDS — not how it got there.
 *
 * Asked for by the owner (2026-12-17): "it's full of json garbage that isn't necessary. All I want
 * to see there is status on the bug/task, what's the next step and if it requires my authorization
 * or follow up."
 *
 * SCOPE — set-based over the registries:
 *   1 every stage × every state (8 × 10 = 80): a status, a next step, and whether it needs the owner;
 *   2 the states that need the owner are exactly NEEDS_YOU (plus a queued bug whose folder a person must free);
 *   3 the reason a bug stopped is the trail's last decision / error / refusal, in words;
 *   4 the page: the three answers on top, the history closed, and no JSON anywhere in it.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, waitFor } from '@testing-library/react';

vi.mock('../../../hooks/useSocket', () => ({ useSocket: () => ({ connected: true }) }));

import { IssueTab } from '../IssueTab';
import { standingOf, NEEDS_YOU } from '../standing';
import { TRIAGE_ISSUE_STATES, type TriageEvent, type TriageIssueDetail, type TriageStage } from '../types';

afterEach(() => { cleanup(); });

const STAGES: TriageStage[] = ['intake', 'triage', 'code_check', 'reproduce', 'fix', 'pull_request', 'follow_up', 'done'];
const ev = (kind: TriageEvent['kind'], title: string, detail = ''): TriageEvent =>
  ({ id: `${kind}-${title}`, issueId: 'i1', at: '2026-12-17T10:00:00Z', stage: 'fix', kind, title, reason: '', detail, template: '', agentMinutes: 0 });
const issue = (over: Partial<TriageIssueDetail> = {}): TriageIssueDetail => ({
  id: 'i1', sourceId: 's1', jiraKey: 'DEMO-1', jiraUrl: '', summary: 'Total is wrong', reporter: 'Ana', stage: 'fix', state: 'working', outcome: '',
  labels: [], project: 'Demo', repo: '/tmp/demo', prUrl: '', reportedAt: '', updatedAt: '', firstResponseAt: '', agentMinutes: 0, dispatches: 0,
  events: [], requests: [], ...over,
});

describe('1 · every stage × every state has the three answers', () => {
  it('the scope is 88 cases', () => expect(STAGES.length * TRIAGE_ISSUE_STATES.length).toBe(88));
  for (const stage of STAGES) for (const state of TRIAGE_ISSUE_STATES) {
    it(`${stage} / ${state}`, () => {
      const s = standingOf(issue({ stage, state, prUrl: 'https://github.com/a/b/pull/1' }));
      expect(s.status.trim().length, 'status').toBeGreaterThan(3);
      expect(s.next.trim().length, 'next step').toBeGreaterThan(3);
      expect(typeof s.needsYou).toBe('boolean');
      expect(s.ask.trim().length > 0, 'what is asked of the owner').toBe(s.needsYou);
      for (const text of [s.status, s.next, s.ask]) expect(text).not.toMatch(/[{}_]|undefined/);
    });
  }
});

describe('2 · which states need the owner', () => {
  it('NEEDS_YOU is the five resting states a person acts on', () => {
    expect([...NEEDS_YOU].sort()).toEqual(['error', 'handed_over', 'labelled', 'paused', 'waiting_review']);
  });
  for (const state of TRIAGE_ISSUE_STATES) {
    it(`${state}: needs you = ${NEEDS_YOU.includes(state)}`, () => {
      expect(standingOf(issue({ state, prUrl: 'https://github.com/a/b/pull/1' })).needsYou).toBe(NEEDS_YOU.includes(state));
    });
  }
  it('a closed bug says it is closed, asks nothing, and says Retry brings it back', () => {
    const s = standingOf(issue({ stage: 'reproduce', state: 'closed' }));
    expect(s.status).toMatch(/^Closed/);
    expect(s.needsYou).toBe(false);
    expect(s.next).toMatch(/Retry/);
  });
  it('a closed bug says what happened to its Jira ticket: moved, or not closed there', () => {
    const closed = (title: string) => standingOf(issue({ stage: 'fix', state: 'closed', events: [ev('decision', title)] })).status;
    expect(closed('closed by a person at fix · Jira: moved to Done')).toMatch(/Jira: moved to Done/);
    expect(closed('closed by a person at fix · Jira: NOT closed — no closing status is offered from where the ticket is; close it there')).toMatch(/Jira: NOT closed/);
    expect(closed('closed by a person at fix')).not.toMatch(/Jira/);
  });
  it('a fix waiting for review asks for Approve & merge', () => {
    const s = standingOf(issue({ stage: 'follow_up', state: 'waiting_review', prUrl: 'https://github.com/a/b/pull/1' }));
    expect(s.ask).toMatch(/Approve & merge/);
  });
  it('queued behind another bug: waits by itself', () => {
    const s = standingOf(issue({ state: 'queued', events: [ev('stage', 'waiting for /code/shop: DEMO-2 is being worked on there')] }));
    expect(s.needsYou).toBe(false);
    expect(s.status).toMatch(/DEMO-2/);
  });
  it('queued because the folder is not free: a person must free it', () => {
    const s = standingOf(issue({ state: 'queued', events: [ev('stage', 'waiting for /code/shop: it is on feature-x, not main')] }));
    expect(s.needsYou).toBe(true);
    expect(s.ask).toMatch(/feature-x/);
  });
});

describe('3 · why it stopped', () => {
  const STOPS: [TriageEvent['kind'], string][] = [
    ['decision', 'fix: too_complex — the full suite (npm test) fails after the fix'],
    ['error', 'the reproduce request failed: the cartridge finished without submitting'],
    ['guardrail', 'Refused: the fix touches a protected path'],
  ];
  for (const [kind, title] of STOPS) {
    it(`a handed-over bug gives its last ${kind}`, () => {
      const s = standingOf(issue({ state: 'handed_over', events: [ev('stage', '→ fix'), ev(kind, title), ev('note', 'labelled ai-handed-over'), ev('stage', '/code/shop is back on main')] }));
      expect(s.status).toContain(title.replace(/_/g, ' ').replace(/^fix: /, ''));
    });
  }
  it('a long reason is cut to its opening — the whole of it is in the history', () => {
    const long = `fix: too_complex — Not attempted, for three reasons. ${'(1) It is a product decision, as the report itself says. '.repeat(30)}`;
    const s = standingOf(issue({ state: 'handed_over', events: [ev('decision', long)] }));
    expect(s.status.length).toBeLessThan(260);
    expect(s.status).toContain('too complex — Not attempted, for three reasons');
    expect(s.status).toMatch(/…\.?$/);
  });
});

describe('4 · the page', () => {
  const JSON_DETAIL = JSON.stringify({ requestId: 'r-123', output: 'exit 1' }, null, 2);
  const detail = issue({
    stage: 'fix', state: 'handed_over',
    events: [ev('dispatch', 'asked the repository\'s cartridge to fix it', JSON_DETAIL), ev('verify', 'full suite after the fix: exit 254', JSON_DETAIL),
      ev('message', 'Report received', 'Thanks Ana — we are looking at it.'), ev('decision', 'fix: too_complex — the full suite fails')],
  });
  const open = async () => {
    const utils = render(<IssueTab issues={[detail]} selectedId="i1" loadDetail={() => Promise.resolve(detail)} busy={false}
      onRetry={() => {}} onHandover={() => {}} onReopen={() => {}} onClose={() => {}} onApprove={() => {}} />);
    await waitFor(() => expect(utils.container.querySelector('[data-triage-standing]')).not.toBeNull());
    return utils.container;
  };
  it('answers status, next step and whether it needs you — in that order, on top', async () => {
    const c = await open();
    const rows = [...c.querySelectorAll('[data-triage-standing] [data-standing]')].map((r) => r.getAttribute('data-standing'));
    expect(rows).toEqual(['status', 'next', 'you']);
    expect(c.querySelector('[data-standing="you"]')!.getAttribute('data-needs-you')).toBe('true');
    const all = [...c.querySelectorAll('[data-triage-standing], [data-triage-history]')];
    expect(all[0].hasAttribute('data-triage-standing')).toBe(true);
  });
  it('shows no JSON: not a brace, not a request id', async () => {
    const c = await open();
    expect(c.textContent).not.toMatch(/[{}]|requestId|r-123/);
    expect(c.querySelector('pre')).toBeNull();
  });
  it('keeps the history, closed, with every step and what was told to the reporter', async () => {
    const c = await open();
    const history = c.querySelector('details[data-triage-history]') as HTMLDetailsElement;
    expect(history).not.toBeNull();
    expect(history.open).toBe(false);
    expect(history.querySelectorAll('[data-triage-event]').length).toBe(detail.events.length);
    expect(history.textContent).toContain('Thanks Ana — we are looking at it.');
  });
});
