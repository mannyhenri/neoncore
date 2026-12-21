/**
 * HOW THIS PROJECT IS CHECKED — the command that runs each repo's tests, the quick version that runs
 * only what a change touches, the security checks run with them (a secrets scan, a dependency audit), what NeonCore leaves out when it decides whether anything changed, how
 * long a test run may take, and whether tests reviewed by the AI that wrote them may lock by themselves.
 *
 * Every repo of the project is listed, with or without a command: a repo with none is simply not run.
 */
import { useCallback, useEffect, useState } from 'react';
import { projectChecksApi, repoName, type CheckSettingsPayload, type RepoCommands } from '../../lib/projectChecksApi';
import { card, heading, hint, label, field, mono, primaryBtn, quietBtn, errorText, okText, chip, errText } from './ui';

export function CheckSettings({ projectId }: { projectId: string }) {
  const [data, setData] = useState<CheckSettingsPayload | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [repos, setRepos] = useState<Record<string, RepoCommands>>({});
  const [security, setSecurity] = useState<Record<string, Record<string, string>>>({});
  const [ignore, setIgnore] = useState<string[]>([]);
  const [entry, setEntry] = useState('');
  const [minutes, setMinutes] = useState('5');
  const [autoLock, setAutoLock] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState(false);

  const take = useCallback((d: CheckSettingsPayload) => {
    setData(d);
    const all: Record<string, RepoCommands> = {};
    const sec: Record<string, Record<string, string>> = {};
    for (const r of [...new Set([...d.knownRepos, ...Object.keys(d.settings.repos), ...Object.keys(d.settings.security)])]) {
      all[r] = d.settings.repos[r] ?? { testCommand: '', deltaTestCommand: '' };
      sec[r] = Object.fromEntries(d.securityChecks.map((c) => [c.id, d.settings.security[r]?.[c.id] ?? '']));
    }
    setRepos(all);
    setSecurity(sec);
    setIgnore(d.settings.ignore);
    setMinutes(String(Math.round(d.settings.suiteTimeoutMs / 6000) / 10));
    setAutoLock(d.settings.sameEngineAutoLock);
  }, []);

  useEffect(() => {
    let live = true;
    setData(null); setLoadErr('');
    projectChecksApi.getSettings(projectId).then((d) => { if (live) take(d); }).catch((e) => { if (live) setLoadErr(errText(e)); });
    return () => { live = false; };
  }, [projectId, take]);

  const edit = (repo: string, patch: Partial<RepoCommands>) => { setSaved(false); setRepos((cur) => ({ ...cur, [repo]: { ...cur[repo], ...patch } })); };
  const editSecurity = (repo: string, check: string, value: string) => { setSaved(false); setSecurity((cur) => ({ ...cur, [repo]: { ...cur[repo], [check]: value } })); };
  const addEntry = () => {
    const v = entry.trim();
    if (!v) return;
    setSaved(false);
    setIgnore((cur) => (cur.includes(v) ? cur : [...cur, v]));
    setEntry('');
  };

  const run = async (work: () => Promise<CheckSettingsPayload>) => {
    setBusy(true); setErr(''); setSaved(false);
    try { take(await work()); setSaved(true); } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  const save = () => run(() => {
    const out: Record<string, RepoCommands> = {};
    for (const [r, c] of Object.entries(repos)) if (c.testCommand.trim()) out[r] = { testCommand: c.testCommand.trim(), deltaTestCommand: c.deltaTestCommand.trim() };
    // Sent for every repo, with a test command or without: a security check does not need one.
    const sec: Record<string, Record<string, string>> = {};
    for (const [r, c] of Object.entries(security)) {
      const set = Object.entries(c).map(([k, v]) => [k, v.trim()] as const).filter(([, v]) => v);
      if (set.length) sec[r] = Object.fromEntries(set);
    }
    const ms = Math.round((Number(minutes) || 0) * 60_000);
    return projectChecksApi.saveSettings(projectId, { repos: out, security: sec, ignore, suiteTimeoutMs: ms > 0 ? ms : data!.suiteTimeoutDefaultMs, sameEngineAutoLock: autoLock });
  });

  if (loadErr) return <section className={card}><h3 className={heading}>How this project is checked</h3><p className={errorText} role="alert">Could not load the check settings: {loadErr}</p></section>;
  if (!data) return <section className={card}><h3 className={heading}>How this project is checked</h3><p className={hint}>Loading…</p></section>;

  const names = Object.keys(repos);
  const maxMin = Math.round(data.suiteTimeoutMaxMs / 60_000);
  return (
    <section className={card} aria-busy={busy}>
      <div>
        <h3 className={heading}>How this project is checked</h3>
        <p className={hint}>NeonCore runs these itself after an agent says it is done. A check that already passed on the same code is not run again.</p>
      </div>

      {names.length === 0 && <p className={hint}>This project has no repo yet — add one to the project, then say how its tests are run.</p>}
      {names.map((r) => (
        <div key={r} className="rounded-[10px] border border-white/[0.08] bg-gl-surface/50 p-3 space-y-2">
          <div className="text-[13px] font-semibold text-gray-200" title={r}>{repoName(r)}</div>
          <div className="grid gap-2 md:grid-cols-2">
            <div>
              <label className={label} htmlFor={`test-${r}`}>Test command</label>
              <input id={`test-${r}`} aria-label={`Test command for ${repoName(r)}`} className={mono} value={repos[r].testCommand} placeholder="npm test"
                onChange={(e) => edit(r, { testCommand: e.target.value })} />
              <p className={`${hint} mt-1`}>Runs every test. Leave empty and this repo is not checked.</p>
            </div>
            <div>
              <label className={label} htmlFor={`delta-${r}`}>Quick check command <span className="text-gray-500 font-normal">— optional</span></label>
              <input id={`delta-${r}`} aria-label={`Quick check command for ${repoName(r)}`} className={mono} value={repos[r].deltaTestCommand} placeholder="vitest --changed {base}"
                onChange={(e) => edit(r, { deltaTestCommand: e.target.value })} />
              <p className={`${hint} mt-1`}>Runs only the tests a change touches. Write <code className="text-gray-300">{'{base}'}</code> where the starting point goes.</p>
            </div>
            {data.securityChecks.map((c) => (
              <div key={c.id}>
                <label className={label} htmlFor={`sec-${c.id}-${r}`}>{c.label} command <span className="text-gray-500 font-normal">— optional</span></label>
                <input id={`sec-${c.id}-${r}`} aria-label={`${c.label} command for ${repoName(r)}`} className={mono} value={security[r]?.[c.id] ?? ''} placeholder={c.example}
                  onChange={(e) => editSecurity(r, c.id, e.target.value)} />
              </div>
            ))}
          </div>
          {data.securityChecks.length > 0 && (
            <p className={hint}>NeonCore runs the security commands itself with the tests, and counts each in the feature's proof. One that fails sends the work back, like a failed test.</p>
          )}
        </div>
      ))}

      <div>
        <div className={label}>Left out when deciding whether anything changed</div>
        <div className="flex flex-wrap items-center gap-1.5">
          {ignore.length === 0 && <span className={hint}>Nothing is left out.</span>}
          {ignore.map((p) => (
            <span key={p} className={`${chip} border-white/[0.14] bg-white/[0.04] text-gray-200 font-mono gap-1.5`}>
              <span>{p}</span>
              <button type="button" aria-label={`Stop ignoring ${p}`} className="text-gray-400 hover:text-red-300" onClick={() => { setSaved(false); setIgnore((cur) => cur.filter((x) => x !== p)); }}>×</button>
            </span>
          ))}
          {data.suggestedIgnore.filter((p) => !ignore.includes(p)).map((p) => (
            <button key={p} type="button" disabled={busy} title="NeonCore's own notes folder — changes there never need a new test run"
              className={`${chip} border-dashed border-neon-500/50 text-neon-300 hover:bg-neon-500/10 font-mono disabled:opacity-40`}
              onClick={() => void run(() => projectChecksApi.saveSettings(projectId, { addIgnore: [p] }))}>+ {p}</button>
          ))}
        </div>
        <div className="flex gap-2 mt-2 max-w-md">
          <input aria-label="Folder or file to ignore" className={mono} value={entry} placeholder="docs/**" onChange={(e) => setEntry(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addEntry(); } }} />
          <button type="button" className={quietBtn} onClick={addEntry} disabled={!entry.trim()}>Add</button>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <label className={label} htmlFor="suite-timeout">Stop a test run after (minutes)</label>
          <input id="suite-timeout" aria-label="Stop a test run after (minutes)" type="number" min={1} max={maxMin} step="any" className={`${field} max-w-[120px]`} value={minutes}
            onChange={(e) => { setSaved(false); setMinutes(e.target.value); }} />
          <p className={`${hint} mt-1`}>A run that takes longer counts as failed. At most {maxMin} minutes.</p>
        </div>
        <div className="flex items-start gap-2.5">
          <input id="auto-lock" type="checkbox" role="switch" aria-checked={autoLock} aria-label="Let tests reviewed by the same AI lock automatically" className="mt-1 h-4 w-4 accent-neon-500"
            checked={autoLock} onChange={(e) => { setSaved(false); setAutoLock(e.target.checked); }} />
          <label htmlFor="auto-lock" className="text-[13px] text-gray-200">
            Let tests reviewed by the same AI lock automatically
            <span className={`${hint} block`}>Off (safer): when the only AI available to review a feature's tests is the one that wrote them, you confirm them yourself.</span>
          </label>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <button type="button" className={primaryBtn} onClick={() => void save()} disabled={busy}>{busy ? 'Saving…' : 'Save check settings'}</button>
        {saved && <span className={okText}>Saved</span>}
        {err && <span className={errorText} role="alert">{err}</span>}
      </div>
    </section>
  );
}
