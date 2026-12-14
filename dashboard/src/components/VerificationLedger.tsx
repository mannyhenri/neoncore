/**
 * THE VERIFICATION LEDGER on a feature (server: lib/verification-ledger.ts, lib/check-results.ts,
 * lib/step-time.ts; docs/WORK-STANDARD.md).
 *
 * One answer per criterion to "how do we know?": NeonCore ran it (passed / failed), NeonCore
 * reused an earlier pass on the identical code, somebody only SAID so (an agent's report, a
 * tester's note — never shown as a pass), or nothing at all. Under it: who reviewed the tests
 * before they were locked, what ran vs what did not have to, the checks that can never be reused
 * because they modify files (one click to ignore such a file), and where the time went.
 *
 * Read-only apart from that one click. Loaded when opened — it is the record, not the dashboard.
 */
import { useState } from 'react';
import {
  ledgerApi, fmtMs, clock, modifiedPaths,
  type Ledger, type LedgerEntry, type LedgerRow, type PilotStats, type TimeTotals,
} from '../lib/ledgerApi';
import { ENGINE_LABEL, errorText } from './pilotStyles';

const STATUS_TONE: Record<LedgerRow['status'], string> = {
  passed: 'bg-emerald-500/12 text-emerald-200 border-emerald-400/30',
  failed: 'bg-red-500/15 text-red-200 border-red-400/35',
  claimed: 'bg-amber-400/12 text-amber-200 border-amber-400/30',
  'not-run': 'bg-white/[0.06] text-gray-400 border-white/10',
};

function statusLabel(r: Pick<LedgerRow, 'status' | 'outcome' | 'reusedFromAt' | 'who'>): string {
  if (r.status === 'not-run') return 'Not run';
  if (r.status === 'claimed') return 'Claimed only — nothing ran';
  const verdict = r.status === 'passed' ? 'Passed' : 'Failed';
  if (r.who !== 'server') return `${verdict} — on record`;
  return r.outcome === 'reused' ? `${verdict} — reused from ${clock(r.reusedFromAt)}, same code` : `${verdict} — NeonCore ran it`;
}

const split = (t: TimeTotals) =>
  `agent working ${fmtMs(t.agentActiveMs)} · waiting ${fmtMs(t.waitingMs)}${t.unknownSteps ? ` · ${t.unknownSteps} step${t.unknownSteps === 1 ? '' : 's'} unmeasured` : ''}`;

function Entry({ pilotId, e }: { pilotId: string; e: LedgerEntry }) {
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const show = () => ledgerApi.output(pilotId, e.id).then((o) => setText(o.text || '(no output)')).catch((x) => setErr(errorText(x)));
  const server = e.who === 'server';
  return (
    <li data-ledger-entry={e.id} data-who={e.who} data-status={e.status} className={`text-[12px] ${server ? 'text-gray-300' : 'text-amber-200/80'}`}>
      {server ? (
        <>
          <span className={e.status === 'passed' ? 'text-emerald-300' : 'text-red-300'}>{e.status}</span>
          {e.outcome === 'reused'
            ? <> — reused from {clock(e.reusedFromAt)}{e.savedMs ? `, saved ${fmtMs(e.savedMs)}` : ''}</>
            : <>{e.durationMs != null ? ` — ran ${fmtMs(e.durationMs)}` : ''}{e.exitCode != null ? `, exit ${e.exitCode}` : ''}{e.timedOut ? ', timed out' : ''}</>}
          {e.context && <span className="text-gray-500"> · {e.context}</span>}
          {e.command && <> · <code className="text-sky-200/80">{e.command}</code></>}
        </>
      ) : (
        <>{e.by || (e.who === 'human' ? 'A person' : 'An agent')} says: {e.claim}{e.context && <span className="text-gray-500"> · {e.context}</span>}</>
      )}
      <span className="text-gray-500"> · {clock(e.at)}</span>
      {e.hasOutput && text === null && (
        <button type="button" data-entry-output={e.id} onClick={() => void show()} className="ml-2 text-violet-300 hover:text-violet-200">
          {server ? 'Show output' : 'Show what was said'}
        </button>
      )}
      {err && <span className="ml-2 text-amber-300">{err}</span>}
      {text !== null && <pre data-entry-output-text={e.id} className="mt-1 text-[12px] text-gray-400 bg-gl-code rounded-md p-2 max-h-48 overflow-auto whitespace-pre-wrap">{text}</pre>}
    </li>
  );
}

function Row({ pilotId, r }: { pilotId: string; r: LedgerRow }) {
  return (
    <div data-ledger-row={r.criterionId} data-status={r.status} className="rounded-md border border-white/[0.07] bg-white/[0.015] px-2.5 py-2">
      <div className="flex items-start gap-2">
        <span className="text-[12px] font-mono text-violet-300 w-10 flex-shrink-0 mt-0.5">{r.criterionId}</span>
        <p className="text-[13px] text-gray-100 min-w-0 flex-1">{r.text}{r.waived && <span className="text-gray-500"> · waived</span>}</p>
        <span data-ledger-status className={`text-[11px] px-1.5 py-0.5 rounded-full border whitespace-nowrap ${STATUS_TONE[r.status]}`}>{statusLabel(r)}</span>
      </div>
      {r.entries.length > 0 && (
        <ul className="mt-1.5 pl-12 space-y-0.5">{r.entries.map((e) => <Entry key={e.id} pilotId={pilotId} e={e} />)}</ul>
      )}
    </div>
  );
}

function Checks({ projectId, stats }: { projectId: string; stats: PilotStats }) {
  const [ignored, setIgnored] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const s = stats.checkStats;
  const modified = modifiedPaths(stats.recentChecks);
  const ignore = async (path: string) => {
    setBusy(path); setErr('');
    try { await ledgerApi.ignorePaths(projectId, [path]); setIgnored((p) => [...p, path]); } catch (e) { setErr(errorText(e)); } finally { setBusy(''); }
  };
  return (
    <div className="space-y-1.5">
      <p data-check-stats className="text-[13px] text-gray-200">
        {s.ran} check{s.ran === 1 ? '' : 's'} ran ({fmtMs(s.ranMs)}) · {s.reused} reused ({fmtMs(s.savedMs)} saved)
      </p>
      {modified.paths.length > 0 && (
        <div data-modified className="rounded-md border border-amber-400/30 bg-amber-400/[0.05] px-2.5 py-2 space-y-1">
          <p className="text-[12px] text-amber-200">
            {modified.checks} passing check{modified.checks === 1 ? '' : 's'} modified files while running, so {modified.checks === 1 ? 'its result' : 'their results'} can never be reused.
            If a file is not code (coverage, a report), ignore it and the next identical run is skipped.
          </p>
          <ul className="space-y-0.5">
            {modified.paths.map((p) => {
              const done = ignored.includes(p.path);
              return (
                <li key={p.path} data-modified-path={p.path} data-count={p.count} data-ignored={done} className="flex items-center gap-2 text-[12px]">
                  <code className={`font-mono ${done ? 'text-gray-500 line-through' : 'text-gray-200'}`}>{p.path}</code>
                  <span className="text-gray-500">{p.count} check{p.count === 1 ? '' : 's'}</span>
                  {done ? <span className="text-emerald-300/90">ignored from now on</span> : projectId && (
                    <button type="button" data-ignore-path={p.path} disabled={busy === p.path} onClick={() => void ignore(p.path)}
                      className="text-violet-300 hover:text-violet-200 disabled:opacity-40">Ignore this file</button>
                  )}
                </li>
              );
            })}
          </ul>
          {err && <p className="text-[12px] text-amber-300">{err}</p>}
        </div>
      )}
      {s.notReusable.noFingerprint > 0 && (
        <p className="text-[12px] text-gray-500">
          {s.notReusable.noFingerprint} passing check{s.notReusable.noFingerprint === 1 ? '' : 's'} ran where the code could not be identified (not a git repo, or unreachable) — always run again.
        </p>
      )}
    </div>
  );
}

function Time({ stats }: { stats: PilotStats }) {
  const started = stats.time.stages.filter((s) => s.totals.steps > 0 || s.stageWallMs > 0);
  if (started.length === 0) return null;
  return (
    <div className="space-y-0.5">
      <h5 className="text-[11px] text-gray-500 uppercase tracking-wider">Where the time went</h5>
      <ul className="space-y-0.5">
        {started.map((s) => (
          <li key={s.stageId} data-stage-time={s.stageId} className="text-[12px] text-gray-400 flex gap-2 flex-wrap">
            <span className="text-gray-200">{s.position + 1} · {s.title}</span>
            <span>{fmtMs(s.stageWallMs || s.totals.wallMs)} · {split(s.totals)}</span>
          </li>
        ))}
      </ul>
      <p data-time-total className="text-[12px] text-gray-300">Total {fmtMs(stats.time.totals.wallMs)} · {split(stats.time.totals)}</p>
    </div>
  );
}

export function VerificationLedger({ pilotId, projectId }: { pilotId: string; projectId: string }) {
  const [open, setOpen] = useState(false);
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [stats, setStats] = useState<PilotStats | null>(null);
  const [error, setError] = useState('');

  const load = () => {
    setError('');
    // Two records, two failures: a ledger that cannot be read does not hide the time, and the reverse.
    Promise.resolve(ledgerApi.ledger(pilotId)).then(setLedger).catch((e) => setError(errorText(e)));
    Promise.resolve(ledgerApi.stats(pilotId)).then(setStats).catch(() => {});
  };
  const toggle = () => { if (!open) load(); setOpen(!open); };
  const sum = ledger?.summary;
  const review = ledger?.testReview;

  return (
    <div data-verification-ledger={pilotId}>
      <div className="flex items-center gap-3">
        <button type="button" data-ledger-toggle aria-expanded={open} onClick={toggle} className="text-[12px] text-gray-500 hover:text-gray-300">
          {open ? '▾' : '▸'} Verification ledger — what NeonCore ran, what it reused, what was only claimed
        </button>
        {open && <button type="button" onClick={load} className="text-[12px] text-violet-300 hover:text-violet-200">Refresh</button>}
      </div>
      {open && (
        <div className="mt-2 space-y-3 pl-3 border-l border-white/10">
          {error && <p data-ledger-error className="text-[13px] text-amber-300">The ledger could not be read: {error}</p>}
          {ledger && sum && (
            <>
              <p data-ledger-summary className="text-[13px] text-gray-200">
                {sum.passed} passed · {sum.failed} failed · {sum.claimed} claimed only · {sum.notRun} not run — of {sum.total}
              </p>
              <p data-test-review className="text-[12px] text-gray-400">
                {review ? (
                  <>
                    Tests reviewed by <span className="text-gray-200">{review.reviewerName || 'a cartridge'}</span>
                    {review.engine ? ` (${ENGINE_LABEL[review.engine] ?? review.engine})` : ''} at {clock(review.at)}: <span className="text-gray-200">{review.verdict}</span>
                    {review.note ? ` — ${review.note}` : ''}
                    {review.sameEngine && <span data-same-engine className="ml-1.5 px-1.5 py-0.5 rounded-full border border-amber-400/30 text-amber-200 text-[11px]">same engine as the writer — you approve the lock</span>}
                  </>
                ) : 'The tests were not reviewed by a second agent before they were locked.'}
              </p>
              <div className="space-y-1.5">{ledger.criteria.map((r) => <Row key={r.criterionId} pilotId={pilotId} r={r} />)}</div>
              {ledger.featureChecks.length > 0 && (
                <div data-feature-checks>
                  <h5 className="text-[11px] text-gray-500 uppercase tracking-wider">Checks of the whole feature — run by NeonCore</h5>
                  <ul className="space-y-0.5">{ledger.featureChecks.map((e) => <Entry key={e.id} pilotId={pilotId} e={e} />)}</ul>
                </div>
              )}
              {ledger.featureClaims.length > 0 && (
                <div data-feature-claims>
                  <h5 className="text-[11px] text-gray-500 uppercase tracking-wider">Said about the feature — not run by NeonCore</h5>
                  <ul className="space-y-0.5">{ledger.featureClaims.map((e) => <Entry key={e.id} pilotId={pilotId} e={e} />)}</ul>
                </div>
              )}
            </>
          )}
          {stats && <Checks projectId={projectId} stats={stats} />}
          {stats && <Time stats={stats} />}
          {!ledger && !stats && !error && <p className="text-[12px] text-gray-500">Reading the record…</p>}
        </div>
      )}
    </div>
  );
}
