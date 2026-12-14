/**
 * WHERE THE TIME WENT — for a project or one epic: how many checks really ran and how many were
 * answered from an earlier pass on the same code, the time that saved, and how much of the clock
 * agents spent working against waiting (for a person, a check, or their turn).
 */
import { useEffect, useState } from 'react';
import { projectChecksApi, duration, type ScopeStats, type StatsScope, type TimeTotals } from '../../lib/projectChecksApi';
import { card, heading, hint, errorText, errText } from './ui';

function Stat({ name, value, note, tone = 'text-gray-100' }: { name: string; value: string; note?: string; tone?: string }) {
  return (
    <div data-stat className="rounded-[10px] border border-white/[0.08] bg-gl-surface/50 px-3 py-2.5 min-w-0">
      <div className="text-[11px] uppercase tracking-wide text-gray-400">{name}</div>
      <div className={`text-[20px] font-semibold tabular-nums ${tone}`}>{value}</div>
      {note && <div className="text-[11px] text-gray-500">{note}</div>}
    </div>
  );
}

/** Working against waiting, as one bar. */
function Split({ t }: { t: TimeTotals }) {
  const known = t.agentActiveMs + t.waitingMs;
  const pct = known > 0 ? Math.round((t.agentActiveMs / known) * 100) : 0;
  return (
    <div className="h-1.5 rounded-full bg-white/[0.08] overflow-hidden" role="img" aria-label={`${pct}% working, ${100 - pct}% waiting`}>
      <div className="h-full bg-neon-500/80" style={{ width: `${pct}%` }} />
    </div>
  );
}

function Rows({ title, rows }: { title: string; rows: { key: string; name: string; totals: TimeTotals }[] }) {
  if (rows.length === 0) return null;
  return (
    <div>
      <div className="text-[12px] font-medium text-gray-300 mb-1.5">{title}</div>
      <ul className="space-y-1.5">
        {rows.map((r) => (
          <li key={r.key} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 items-baseline text-[12px]">
            <span className="text-gray-200 truncate">{r.name}</span>
            <span className="text-gray-400 tabular-nums">{duration(r.totals.agentActiveMs)} working · {duration(r.totals.waitingMs)} waiting</span>
            <div className="col-span-2"><Split t={r.totals} /></div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ProjectTimeStats({ scope, compact = false }: { scope: StatsScope; compact?: boolean }) {
  const [stats, setStats] = useState<ScopeStats | null>(null);
  const [err, setErr] = useState('');
  const { kind, id } = scope;

  useEffect(() => {
    let live = true;
    setStats(null); setErr('');
    projectChecksApi.getStats({ kind, id }).then((s) => { if (live) setStats(s); }).catch((e) => { if (live) setErr(errText(e)); });
    return () => { live = false; };
  }, [kind, id]);

  const what = kind === 'epic' ? 'this epic' : 'this project';
  const shell = compact ? 'space-y-2' : card;
  const title = !compact && <h3 className={heading}>Where the time went</h3>;
  if (err) return <section className={shell}>{title}<p className={errorText} role="alert">Could not load the numbers: {err}</p></section>;
  if (!stats) return <section className={shell}>{title}<p className={hint}>Loading…</p></section>;

  const c = stats.checks;
  const t = stats.totals;
  if (c.ran + c.reused === 0 && t.steps === 0) {
    return <section className={shell}>{title}<p className={hint}>Nothing has run yet for {what} — the numbers appear once agents start working on it.</p></section>;
  }
  const notReusable = c.noFingerprint + c.changedTheTree;
  return (
    <section className={shell}>
      {title}
      <div className={`grid gap-2 ${compact ? 'grid-cols-2' : 'grid-cols-2 lg:grid-cols-5'}`}>
        <Stat name="Checks run" value={String(c.ran)} note={`${duration(c.ranMs)} spent`} />
        <Stat name="Answered without running" value={String(c.reused)} note="same code, already passed" tone="text-emerald-300" />
        <Stat name="Time saved" value={duration(c.savedMs)} tone="text-emerald-300" />
        <Stat name="Agents working" value={duration(t.agentActiveMs)} tone="text-neon-200" />
        <Stat name="Waiting" value={duration(t.waitingMs)} note="for a person, a check or a turn" tone="text-ember-300" />
      </div>
      {t.agentActiveMs + t.waitingMs > 0 && <Split t={t} />}
      {notReusable > 0 && (
        <p className={hint}>
          {notReusable} passed check{notReusable === 1 ? '' : 's'} could not be kept for next time
          {c.changedTheTree > 0 && ` — ${c.changedTheTree} changed files while running`}
          {c.noFingerprint > 0 && ` — ${c.noFingerprint} ran where the code could not be identified`}.
          {c.changedTheTree > 0 && ' Adding the files they write to the ignore list above lets them be reused.'}
        </p>
      )}
      {t.unknownSteps > 0 && <p className={hint}>{t.unknownSteps} older step{t.unknownSteps === 1 ? '' : 's'} could no longer be split into working and waiting.</p>}
      {!compact && (
        <div className="grid gap-4 md:grid-cols-2">
          <Rows title="By stage" rows={stats.byStage.map((s) => ({ key: s.key, name: s.stages > 1 ? `${s.title} (${s.stages})` : s.title, totals: s.totals }))} />
          <Rows title="By feature" rows={[...stats.features].sort((a, b) => b.totals.wallMs - a.totals.wallMs).slice(0, 12).map((f) => ({ key: f.goalId, name: f.name, totals: f.totals }))} />
        </div>
      )}
    </section>
  );
}
