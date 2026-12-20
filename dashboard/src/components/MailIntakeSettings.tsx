/**
 * Settings → Email (docs/plans/email-intake.md). A mailbox whose mail becomes work:
 *
 *   <Project> Bug: title      → a bug in Bug Triage
 *   <Project> Feature: title  → a feature at the end of that project's list — added, not started
 *
 * A message whose subject does not say where it goes is not guessed: it waits here to be filed by hand.
 * The mailbox's password is never typed here — only the NAME of the variable that holds it on the server.
 */
import { useCallback, useEffect, useState } from 'react';
import { mailApi, type MailApi, type MailMessage, type MailOverview, type MailSettings, type MailVisit } from '../lib/mailApi';
import { BTN_GHOST, BTN_PRIMARY, CARD, INPUT, when } from './qa/ui';

export const OUTCOME_LABEL: Record<string, string> = {
  bug: 'Bug', feature: 'Feature', reply: 'Reply', unrouted: 'Waiting to be filed', ignored: 'Left alone', dismissed: 'Not work', error: 'Could not be filed',
};
const OUTCOME_CLS: Record<string, string> = {
  bug: 'bg-neon-500/15 text-neon-200', feature: 'bg-emerald-500/15 text-emerald-200', reply: 'bg-white/[0.06] text-gray-300',
  unrouted: 'bg-ember-500/15 text-ember-300', ignored: 'bg-white/[0.06] text-gray-400', dismissed: 'bg-white/[0.06] text-gray-400', error: 'bg-red-500/15 text-red-200',
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** "3 new: 1 bug, 1 feature, 1 to file by hand" */
export function visitSummary(v: MailVisit): string {
  if (v.error) return v.error;
  if (!v.seen) return 'Nothing new.';
  const parts = [
    v.bugs && plural(v.bugs, 'bug'), v.features && plural(v.features, 'feature'), v.replies && plural(v.replies, 'reply', 'replies'),
    v.unrouted && `${v.unrouted} to file by hand`, v.ignored && `${v.ignored} left alone`, v.errors && `${v.errors} that could not be filed`,
  ].filter(Boolean);
  return `${v.seen} new${parts.length ? `: ${parts.join(', ')}` : ''}`;
}

const label = 'block text-[12px] font-semibold text-gray-400 mb-1.5';
const sender = (m: MailMessage) => (m.fromName && m.fromName !== m.from ? `${m.fromName} <${m.from}>` : m.from);

export function MailIntakeSettings({ api = mailApi }: { api?: MailApi }) {
  const [data, setData] = useState<MailOverview | null>(null);
  const [draft, setDraft] = useState<MailSettings | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState('');
  const [saved, setSaved] = useState(false);
  const [target, setTarget] = useState<Record<number, string>>({});
  const [alias, setAlias] = useState({ name: '', projectId: '' });

  const take = useCallback((o: MailOverview, keepDraft = false) => { setData(o); if (!keepDraft) setDraft(o.settings); }, []);
  useEffect(() => { api.get().then((o) => take(o)).catch((e) => setError((e as Error).message)); }, [api, take]);

  const act = useCallback(async (fn: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }, []);

  if (!data || !draft) {
    return <div className="px-7 py-3"><p role="status" className="text-[13px] text-gray-400">{error || 'Loading the mailbox…'}</p></div>;
  }
  const { status, projects, waiting, recent } = data;
  const set = (patch: Partial<MailSettings>) => { setSaved(false); setDraft({ ...draft, ...patch }); };
  const projectName = (id: string) => projects.find((p) => p.id === id)?.name ?? 'a project that is gone';
  const sample = projects[0]?.name ?? 'Project';
  const filed = (m: MailMessage, kind: 'bug' | 'feature') => act(async () => {
    await api.route(m.id, target[m.id] ?? '', kind);
    take(await api.get(), true);
  });

  return (
    <div className="px-7 py-3 space-y-7">
      <section className="space-y-2">
        <h3 className="text-lg font-semibold text-gray-100">Email intake</h3>
        <p className="text-[13px] text-gray-400">
          Mail sent to this mailbox becomes work. The subject says where it goes:
        </p>
        <div className="rounded-xl bg-gl-code border border-white/[0.08] px-4 py-3 font-mono text-[12.5px] text-gray-200 space-y-1">
          <div>{sample} Bug: the page does not save <span className="text-gray-500">→ a bug in Bug Triage</span></div>
          <div>{sample} Feature: export to PDF <span className="text-gray-500">→ added to {sample}'s features, not started</span></div>
        </div>
        <p className="text-[13px] text-gray-400">
          A reply on the same thread is kept with the bug or the feature. Anything else waits below to be filed by hand.
        </p>
      </section>

      <section className="space-y-3">
        <h3 className="text-lg font-semibold text-gray-100">The mailbox</h3>
        <div data-testid="mail-status" className={`${CARD} text-[13px] space-y-1`}>
          {!draft.enabled && !data.settings.enabled ? (
            <p className="text-gray-400">Turned off — no mail is read.</p>
          ) : !status.passwordSet ? (
            <p className="text-amber-300">
              {data.settings.passwordEnv} is not set where the server runs. Add the mailbox's app password to <code className="font-mono">server/.env</code> as{' '}
              <code className="font-mono">{data.settings.passwordEnv}=…</code>, then restart the server.
            </p>
          ) : status.lastError ? (
            <p className="text-amber-300">The last visit failed: {status.lastError}</p>
          ) : !status.lastCheckedAt ? (
            <p className="text-gray-400">The mailbox has not been visited yet. The first visit files nothing: it only notes where the inbox ends, so mail already there is left alone.</p>
          ) : (
            <p className="text-emerald-400">Working — last visited {when(status.lastCheckedAt)}.</p>
          )}
          <div className="flex items-center gap-3 pt-2">
            <button className={BTN_GHOST} disabled={busy || !data.settings.enabled} onClick={() => act(async () => { setChecked(''); const v = await api.check(); setChecked(visitSummary(v)); take(await api.get(), true); })}>Check now</button>
            {checked && <span className="text-gray-300">{checked}</span>}
          </div>
        </div>

        <label className="flex items-center gap-3 cursor-pointer">
          <input type="checkbox" className="accent-[#5AAEFF] w-4 h-4" checked={draft.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          <span className="text-sm font-semibold text-gray-100">Read this mailbox</span>
        </label>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className={label} htmlFor="mail-address">Mailbox address</label>
            <input id="mail-address" className={INPUT} value={draft.address} onChange={(e) => set({ address: e.target.value })} placeholder="dev@example.com" autoComplete="off" />
          </div>
          <div>
            <label className={label} htmlFor="mail-env">Password — the name of its variable in server/.env</label>
            <input id="mail-env" className={`${INPUT} font-mono`} value={draft.passwordEnv} onChange={(e) => set({ passwordEnv: e.target.value })} placeholder="MAIL_INTAKE_PASSWORD" autoComplete="off" spellCheck={false} />
          </div>
          <div>
            <label className={label} htmlFor="mail-every">Look for new mail every (seconds)</label>
            <input id="mail-every" type="number" min={30} max={3600} className={INPUT} value={draft.pollSeconds} onChange={(e) => set({ pollSeconds: Number(e.target.value) })} />
          </div>
          <label className="flex items-start gap-3 cursor-pointer md:pt-6">
            <input type="checkbox" className="accent-[#5AAEFF] w-4 h-4 mt-0.5" checked={draft.replies} onChange={(e) => set({ replies: e.target.checked })} />
            <span>
              <span className="text-sm font-semibold text-gray-100">Answer the sender</span>
              <span className="block text-[12px] text-gray-400 mt-0.5">Received, questions, "added to the list", and how to write the subject. Never sent to a machine.</span>
            </span>
          </label>
        </div>
        <details className="text-[13px] text-gray-400">
          <summary className="cursor-pointer select-none">Mail server (Gmail / Google Workspace by default)</summary>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 pt-3">
            <div className="col-span-1 md:col-span-1"><label className={label} htmlFor="mail-imap">IMAP host</label><input id="mail-imap" className={INPUT} value={draft.imapHost} onChange={(e) => set({ imapHost: e.target.value })} /></div>
            <div><label className={label} htmlFor="mail-imap-port">IMAP port</label><input id="mail-imap-port" type="number" className={INPUT} value={draft.imapPort} onChange={(e) => set({ imapPort: Number(e.target.value) })} /></div>
            <div><label className={label} htmlFor="mail-smtp">SMTP host</label><input id="mail-smtp" className={INPUT} value={draft.smtpHost} onChange={(e) => set({ smtpHost: e.target.value })} /></div>
            <div><label className={label} htmlFor="mail-smtp-port">SMTP port</label><input id="mail-smtp-port" type="number" className={INPUT} value={draft.smtpPort} onChange={(e) => set({ smtpPort: Number(e.target.value) })} /></div>
          </div>
        </details>

        <div className="space-y-2">
          <span className={label}>Other names a subject may use for a project</span>
          {Object.entries(draft.aliases).map(([name, id]) => (
            <div key={name} className="flex items-center gap-3 text-[13px]">
              <code className="font-mono text-gray-100 rounded-md bg-gl-code border border-white/[0.08] px-2 py-1">{name}</code>
              <span className="text-gray-500">→</span>
              <span className="text-gray-200 flex-1">{projectName(id)}</span>
              <button className="text-gray-400 hover:text-gray-100 text-[12px] font-semibold" onClick={() => { const next = { ...draft.aliases }; delete next[name]; set({ aliases: next }); }}>Remove</button>
            </div>
          ))}
          <div className="flex items-center gap-2 flex-wrap">
            <input aria-label="Other name" className={`${INPUT} w-auto flex-1 min-w-[140px]`} value={alias.name} onChange={(e) => setAlias({ ...alias, name: e.target.value })} placeholder="a short name, like GL" />
            <select aria-label="Project for the name" className={`${INPUT} w-auto min-w-[180px]`} value={alias.projectId} onChange={(e) => setAlias({ ...alias, projectId: e.target.value })}>
              <option value="">Project…</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <button className={BTN_GHOST} disabled={!alias.name.trim() || !alias.projectId} onClick={() => { set({ aliases: { ...draft.aliases, [alias.name.trim()]: alias.projectId } }); setAlias({ name: '', projectId: '' }); }}>Add</button>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <button className={BTN_PRIMARY} disabled={busy} onClick={() => act(async () => { take(await api.save(draft)); setSaved(true); })}>Save</button>
          {saved && <span className="text-[13px] text-emerald-400">Saved.</span>}
          {error && <span role="alert" className="text-[13px] text-amber-300">{error}</span>}
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="text-lg font-semibold text-gray-100">Waiting to be filed{waiting.length ? ` (${waiting.length})` : ''}</h3>
        {waiting.length === 0 ? (
          <p className="text-[13px] text-gray-400">Nothing is waiting. A message whose subject does not name a project and "Bug:" or "Feature:" shows up here.</p>
        ) : waiting.map((m) => (
          <div key={m.id} data-testid={`mail-waiting-${m.id}`} className={`${CARD} space-y-2.5`}>
            <div className="flex items-baseline gap-3 flex-wrap">
              <span className="text-sm font-semibold text-gray-100">{m.subject || '(no subject)'}</span>
              <span className="text-[12px] text-gray-400">{sender(m)} · {when(m.receivedAt)}</span>
            </div>
            <p className="text-[12px] text-ember-300">{m.note}</p>
            {m.text && <p className="text-[13px] text-gray-300 whitespace-pre-wrap line-clamp-4">{m.text}</p>}
            {m.files.length > 0 && <p className="text-[12px] text-gray-400">With {plural(m.files.length, 'file')}: {m.files.map((f) => f.name).join(', ')}</p>}
            <div className="flex items-center gap-2 flex-wrap pt-1">
              <select aria-label="Project" className={`${INPUT} w-auto min-w-[180px]`} value={target[m.id] ?? ''} onChange={(e) => setTarget({ ...target, [m.id]: e.target.value })}>
                <option value="">Project…</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <button className={BTN_PRIMARY} disabled={busy || !target[m.id]} onClick={() => filed(m, 'bug')}>File as a bug</button>
              <button className={BTN_GHOST} disabled={busy || !target[m.id]} onClick={() => filed(m, 'feature')}>Add as a feature</button>
              <span className="flex-1" />
              <button className={BTN_GHOST} disabled={busy} onClick={() => act(async () => { await api.dismiss(m.id); take(await api.get(), true); })}>Not work</button>
            </div>
          </div>
        ))}
      </section>

      <section className="space-y-3 pb-4">
        <h3 className="text-lg font-semibold text-gray-100">Recent mail</h3>
        {recent.length === 0 ? (
          <p className="text-[13px] text-gray-400">No mail has been read yet.</p>
        ) : (
          <div data-testid="mail-recent" className="rounded-[18px] bg-gl-surface border border-white/[0.08] divide-y divide-white/[0.06]">
            {recent.map((m) => (
              <div key={m.id} className="flex items-center gap-3 px-4 py-2.5 text-[13px]">
                <span data-mail-outcome={m.outcome} className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ${OUTCOME_CLS[m.outcome] ?? 'bg-white/[0.06] text-gray-300'}`}>{OUTCOME_LABEL[m.outcome] ?? m.outcome}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-gray-100">{m.subject || '(no subject)'}</span>
                  <span className="block truncate text-[12px] text-gray-400">{sender(m)}{m.note ? ` · ${m.note}` : ''}</span>
                </span>
                <span className="shrink-0 text-[12px] text-gray-500">{when(m.receivedAt)}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
