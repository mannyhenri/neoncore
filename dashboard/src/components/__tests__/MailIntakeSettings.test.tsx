/**
 * Settings → Email (docs/plans/email-intake.md).
 *
 * SCOPE — what the tab has to show and do, each iterated here:
 *   · the outcomes a message can have × 7 (bug, feature, reply, unrouted, ignored, dismissed, error): each is named in words
 *   · what is done to a waiting message × 3: filed as a bug · added as a feature · dismissed
 *   · the mailbox's states × 4: password not set (says the variable to set) · last visit failed · never visited · working
 *   · saving: the settings go as written, and the tab never has a field that takes the password itself
 */
import { describe, it, expect } from 'vitest';
import { render, fireEvent, waitFor, within } from '@testing-library/react';
import { MailIntakeSettings, OUTCOME_LABEL } from '../MailIntakeSettings';
import type { MailApi, MailMessage, MailOverview } from '../../lib/mailApi';

const OUTCOMES = ['bug', 'feature', 'reply', 'unrouted', 'ignored', 'dismissed', 'error'];
const message = (id: number, outcome: string, over: Partial<MailMessage> = {}): MailMessage => ({
  id, from: `p${id}@interlag.example`, fromName: `Person ${id}`, subject: `subject ${id}`, text: `text of ${id}`, outcome, note: `note ${id}`,
  projectId: '', issueId: '', issueKey: outcome === 'bug' ? `MAIL-${id}` : '', goalId: '', files: [], receivedAt: '2026-12-17T10:00:00.000Z', ...over,
});
const overview = (over: Partial<MailOverview['status']> = {}, settings: Partial<MailOverview['settings']> = {}): MailOverview => ({
  settings: { enabled: true, address: 'dev@algofields.com', passwordEnv: 'MAIL_INTAKE_PASSWORD', imapHost: 'imap.gmail.com', imapPort: 993, smtpHost: 'smtp.gmail.com', smtpPort: 465, pollSeconds: 60, aliases: { dev: 'p-nc' }, replies: true, ...settings },
  status: { passwordSet: true, connected: true, lastCheckedAt: '2026-12-17T10:05:00.000Z', lastError: '', sourceId: 's1', waiting: 1, ...over },
  projects: [{ id: 'p-il', name: 'Interlag' }, { id: 'p-nc', name: 'Neoncore' }],
  waiting: [message(50, 'unrouted', { subject: 'the save button is broken', note: 'the subject has neither "Bug:" nor "Feature:"' })],
  recent: OUTCOMES.map((o, i) => message(i + 1, o)),
});

function fake(first: MailOverview) {
  const calls: unknown[][] = [];
  const api: MailApi = {
    get: async () => first,
    save: async (s) => { calls.push(['save', s]); return { ...first, settings: { ...first.settings, ...s } }; },
    check: async () => { calls.push(['check']); return { seen: 3, bugs: 1, features: 1, replies: 0, unrouted: 1, ignored: 0, errors: 0, error: '' }; },
    route: async (id, projectId, kind) => { calls.push(['route', id, projectId, kind]); return message(id, kind); },
    dismiss: async (id) => { calls.push(['dismiss', id]); return message(id, 'dismissed'); },
  };
  return { api, calls };
}

describe('Settings → Email', () => {
  it(`names each of the ${OUTCOMES.length} things a message can become`, async () => {
    expect(Object.keys(OUTCOME_LABEL).sort()).toEqual([...OUTCOMES].sort());
    const { api } = fake(overview());
    const view = render(<MailIntakeSettings api={api} />);
    const recent = await view.findByTestId('mail-recent');
    const missing = OUTCOMES.filter((o) => !within(recent).queryByText(OUTCOME_LABEL[o]));
    expect(missing).toEqual([]);
    expect(recent.querySelectorAll('[data-mail-outcome]').length).toBe(OUTCOMES.length);
  });

  it('files a waiting message as a bug, adds it as a feature, or dismisses it (3)', async () => {
    const done: unknown[][] = [];
    for (const [button, want] of [['File as a bug', ['route', 50, 'p-nc', 'bug']], ['Add as a feature', ['route', 50, 'p-nc', 'feature']], ['Not work', ['dismiss', 50]]] as const) {
      const { api, calls } = fake(overview());
      const view = render(<MailIntakeSettings api={api} />);
      const row = await view.findByTestId('mail-waiting-50');
      expect(within(row).getByText(/neither "Bug:" nor "Feature:"/)).toBeTruthy();
      fireEvent.change(within(row).getByLabelText('Project'), { target: { value: 'p-nc' } });
      fireEvent.click(within(row).getByText(button));
      await waitFor(() => expect(calls.some((c) => c[0] === want[0])).toBe(true));
      done.push(calls.find((c) => c[0] === want[0])!);
      expect(done[done.length - 1]).toEqual(want);
      view.unmount();
    }
    expect(done.length).toBe(3);
  });

  it('says what state the mailbox is in (4)', async () => {
    const states: [Partial<MailOverview['status']>, RegExp][] = [
      [{ passwordSet: false }, /MAIL_INTAKE_PASSWORD is not set/],
      [{ lastError: 'the mailbox could not be read: Invalid credentials' }, /Invalid credentials/],
      [{ connected: false, lastCheckedAt: '' }, /not been visited yet/],
      [{}, /Working/],
    ];
    const wrong: string[] = [];
    for (const [status, says] of states) {
      const view = render(<MailIntakeSettings api={fake(overview(status)).api} />);
      const box = await view.findByTestId('mail-status');
      if (!says.test(box.textContent ?? '')) wrong.push(`${String(says)}: ${box.textContent}`);
      view.unmount();
    }
    expect(wrong).toEqual([]);
  });

  it('saves what was written, and has no field for the password itself', async () => {
    const { api, calls } = fake(overview({}, { enabled: false, address: '' }));
    const view = render(<MailIntakeSettings api={api} />);
    fireEvent.change(await view.findByLabelText('Mailbox address'), { target: { value: 'dev@algofields.com' } });
    fireEvent.click(view.getByLabelText(/Read this mailbox/));
    expect(view.container.querySelector('input[type="password"]')).toBeNull();
    fireEvent.click(view.getByText('Save'));
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0][1]).toMatchObject({ enabled: true, address: 'dev@algofields.com', passwordEnv: 'MAIL_INTAKE_PASSWORD', aliases: { dev: 'p-nc' } });
    fireEvent.click(view.getByText('Check now'));
    await view.findByText(/3 new: 1 bug, 1 feature, 1 to file by hand/);
  });
});
