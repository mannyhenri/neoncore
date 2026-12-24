/**
 * THE FOUR NUMBERS, AND A LOOK BACK PER RELEASE — the delivery side of Measure (server lib/delivery-numbers.ts).
 *
 * Lead time, release frequency, change failure rate and time to restore, counted from the project's
 * own records. NeonCore has no signal from production, so the last two are counted from what the
 * person records here: "It caused a problem" and "It is fixed". A number with nothing behind it
 * reads "Nothing yet", never zero.
 */
import { EmptyScene } from './EmptyScene';
import { useCallback, useEffect, useState } from 'react';
import type { DeliveryNumbers, Project, ReleaseLookBack } from '../types';
import { api } from '../lib/api';

const eyebrow = 'font-mono text-[11px] uppercase tracking-[0.12em] text-gray-400';
const quietBtn = 'inline-flex items-center justify-center whitespace-nowrap h-9 px-3 rounded-[8px] text-[13px] font-semibold border border-white/15 text-gray-200 hover:bg-white/[0.06] transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const trim = (n: number) => String(Math.round(n * 10) / 10);
const days = (n: number) => `${trim(n)} ${n === 1 ? 'day' : 'days'}`;
/** Hours up to two days, days beyond. */
const span = (hours: number) => (hours < 48 ? `${trim(hours)} ${hours === 1 ? 'hour' : 'hours'}` : days(Math.round(hours / 2.4) / 10));
const day = (iso: string) => { const t = new Date(iso); return Number.isNaN(t.getTime()) ? '' : t.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); };
/** "about 1 every 3 weeks" / "about 2 a week". */
const pace = (perWeek: number) => (perWeek >= 1 ? `about ${trim(perWeek)} a week` : `about 1 every ${plural(Math.max(1, Math.round(1 / perWeek)), 'week')}`);

function Tile({ k, title, value, sub }: { k: string; title: string; value: string | null; sub: string }) {
  return (
    <div data-testid={`number-${k}`} data-empty={value === null ? 'true' : 'false'} className="rounded-[14px] border border-white/10 bg-white/[0.03] p-4 min-w-0">
      <div className={eyebrow}>{title}</div>
      <div data-testid="number-value" className={`mt-1 font-mono font-bold ${value === null ? 'text-[18px] text-gray-500' : 'text-[26px] text-white'}`}>{value ?? 'Nothing yet'}</div>
      <p className="text-[12px] text-gray-400 mt-1">{sub}</p>
    </div>
  );
}

function LookBack({ r, windowDays, busy, onProblem, onFixed }: {
  r: ReleaseLookBack; windowDays: number; busy: boolean; onProblem: (note: string) => Promise<boolean>; onFixed: (problemId: string) => void;
}) {
  const [writing, setWriting] = useState(false);
  const [note, setNote] = useState('');
  const state = !r.problem ? 'none' : r.problem.restoredAt ? 'fixed' : 'open';
  const kinds = (Object.entries(r.kinds) as [string, number][]).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k}`).join(', ');
  const finds = r.testerFinds.bugs + r.testerFinds.changes;
  return (
    <li data-testid="look-back" data-release={r.release} data-problem={state}
      className={`rounded-[12px] border px-4 py-3 space-y-1.5 ${state === 'open' ? 'border-ember-500/50 bg-ember-500/[0.05]' : 'border-white/10 bg-white/[0.03]'}`}>
      <div className="flex items-baseline gap-2 flex-wrap">
        <span className="font-mono font-bold text-white text-[14px]">{r.release}</span>
        <span className="text-[13px] text-gray-400">{day(r.releasedAt)}</span>
        {!r.inWindow && <span className="text-[12px] text-gray-500">older than {windowDays} days, not counted in the numbers</span>}
        <span className="ml-auto text-[13px] text-gray-400">{plural(r.entries, 'entry', 'entries')}{kinds ? `: ${kinds}` : ''}</span>
      </div>
      {r.features.length > 0 && (
        <p className="text-[13px] text-gray-300">
          {r.features.map((f, i) => <span key={f.id}>{i > 0 && ' · '}{f.name || 'A feature'}{f.leadDays !== null && <span className="text-gray-500"> ({days(f.leadDays)})</span>}</span>)}
        </p>
      )}
      <p className="text-[13px] text-gray-400">
        {r.sentBack > 0 ? `Work was sent back ${plural(r.sentBack, 'time')} before it passed. ` : 'Nothing was sent back. '}
        {finds > 0 ? `Testers found ${plural(r.testerFinds.bugs, 'bug')} and asked for ${plural(r.testerFinds.changes, 'change')}. ` : 'Testers reported nothing. '}
        {r.deploy && <>Went out by: {r.deploy.title}{r.deploy.where ? ` (${r.deploy.where})` : ''}.{r.deploy.url && <> <a href={r.deploy.url} target="_blank" rel="noreferrer" className="text-neon-300 hover:underline">Open it ›</a></>}</>}
      </p>
      {state === 'open' && (
        <div className="flex items-center gap-2 flex-wrap">
          <p className="text-[13px] text-ember-300 flex-1 min-w-0">Problem: {r.problem!.note} · open since {day(r.problem!.startedAt)}</p>
          <button disabled={busy} onClick={() => onFixed(r.problem!.id)} className={quietBtn}>It is fixed</button>
        </div>
      )}
      {state === 'fixed' && <p className="text-[13px] text-gray-400">Problem: {r.problem!.note} · fixed after {span(r.problem!.hours ?? 0)}</p>}
      {state !== 'open' && !writing && <button onClick={() => setWriting(true)} className={quietBtn}>It caused a problem</button>}
      {state !== 'open' && writing && (
        <div className="flex items-center gap-2 flex-wrap">
          <input value={note} onChange={(e) => setNote(e.target.value)} aria-label="What went wrong" placeholder="What went wrong, in a line"
            className="glass-input rounded-[10px] px-2.5 h-9 text-[13px] text-gray-200 placeholder-gray-500 flex-1 min-w-[220px]" />
          <button disabled={!note.trim() || busy} className={quietBtn}
            onClick={async () => { if (await onProblem(note.trim())) { setNote(''); setWriting(false); } }}>Record it</button>
          <button onClick={() => { setWriting(false); setNote(''); }} className={quietBtn}>Cancel</button>
        </div>
      )}
    </li>
  );
}

export function DeliveryNumbersPanel({ project, version }: { project: Project; version: number }) {
  const [n, setN] = useState<DeliveryNumbers | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const load = useCallback(() => api.getDeliveryNumbers(project.id).then(setN).catch((e) => setErr(errText(e))), [project.id]);
  useEffect(() => { load(); }, [load, version]);
  const act = async (fn: () => Promise<DeliveryNumbers>) => {
    setErr(''); setBusy(true);
    try { setN(await fn()); return true; } catch (e) { setErr(errText(e)); return false; } finally { setBusy(false); }
  };

  if (!n) return err ? <p role="alert" className="text-[13px] text-ember-300">{err}</p> : <p className="text-[13px] text-gray-500">Counting the releases</p>;
  const w = n.windowDays;
  const cf = n.changeFailure;
  return (
    <section data-testid="delivery-numbers" className="space-y-4">
      <div>
        <div className={eyebrow}>How delivery is going</div>
        <h3 className="text-[18px] font-bold text-white">The four numbers</h3>
        <p data-testid="delivery-source" className="text-[13px] text-gray-400 max-w-3xl">
          Counted over the last {w} days from this project's releases. NeonCore cannot see production, so the last two come from what you record below: when a release caused a problem, and when it was fixed.
        </p>
      </div>
      <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 xl:grid-cols-4">
        <Tile k="lead-time" title="Lead time" value={n.leadTime.days === null ? null : days(n.leadTime.days)}
          sub={n.leadTime.days === null ? 'From a feature\'s start to the release it went out in.' : `median of ${plural(n.leadTime.features, 'feature')}, from start to the release they went out in`} />
        <Tile k="frequency" title="Release frequency" value={n.frequency.perWeek === null ? null : plural(n.frequency.last90, 'release')}
          sub={n.frequency.perWeek === null ? 'How often a release is cut.' : `in the last ${w} days · ${n.frequency.last30} in the last 30 · ${pace(n.frequency.perWeek)}`} />
        <Tile k="change-failure" title="Change failure rate" value={cf.rate === null ? null : `${Math.round(cf.rate * 100)}%`}
          sub={cf.rate === null ? 'The share of releases that caused a problem.' : `${cf.failed} of ${plural(cf.total, 'release')} caused a problem${cf.failedDeploys ? ` · ${plural(cf.failedDeploys, 'release attempt')} did not go out` : ''}`} />
        <Tile k="restore" title="Time to restore" value={n.restore.hours === null ? null : span(n.restore.hours)}
          sub={n.restore.hours === null ? `How long a problem lasted.${n.restore.open ? ` ${n.restore.open} still open.` : ''}` : `median of ${plural(n.restore.restored, 'problem')} fixed${n.restore.open ? ` · ${n.restore.open} still open` : ''}`} />
      </div>
      {err && <p role="alert" className="text-[13px] text-ember-300">{err}</p>}
      <div className="space-y-2">
        <div className={eyebrow}>A look back, release by release</div>
        {n.releases.length === 0
          ? <EmptyScene scene="launch"><p data-testid="no-releases" className="text-[13px] text-gray-400">Nothing has been released from this project yet. Cut a release in the Release stage and it is looked back on here.</p></EmptyScene>
          : <ul className="space-y-2">{n.releases.map((r) => (
              <LookBack key={r.release} r={r} windowDays={w} busy={busy}
                onProblem={(note) => act(() => api.reportReleaseProblem(project.id, r.release, note))}
                onFixed={(id) => { void act(() => api.restoreReleaseProblem(project.id, id)); }} />
            ))}</ul>}
      </div>
    </section>
  );
}
