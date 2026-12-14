/**
 * TEST BUILDS — what goes to a tester who never opens NeonCore: the checks are run, the targets are
 * built, and a test sheet (one page they open in a browser) lists what is new and what to try. They
 * send back a block of text; pasting it here records what passed and turns what failed into fixes.
 *
 *   Cut test build   checks → build → sheet          QA only   the checks, nothing built
 *
 * A build is `Not ready` until its checks are green and it is built; from `Ready to send` on, where it
 * stands (sent, passed, failed) is said by the owner or read from the tester's results.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { duration } from '../../lib/projectChecksApi';
import {
  testBuildsApi, BUILD_STATUS_LABEL, WORK_LABEL,
  type TestBuild, type TesterFailure, type RunningBuild, type BuildStatus, type OwnerVerdict, type FailureStatus, type ChannelState,
} from '../../lib/testBuildsApi';
import { card, heading, hint, label, field, mono, primaryBtn, quietBtn, linkBtn, errorText, okText, chip, errText } from './ui';

const STATUS_TONE: Record<BuildStatus, string> = {
  draft: 'bg-white/[0.04] border-white/[0.14] text-gray-300',
  ready: 'bg-neon-500/[0.16] border-neon-500/55 text-neon-200',
  sent: 'bg-ember-500/[0.14] border-ember-500/50 text-ember-300',
  passed: 'bg-emerald-400/[0.12] border-emerald-400/45 text-emerald-300',
  failed: 'bg-red-500/[0.12] border-red-400/45 text-red-200',
};
const FAILURE_LABEL: Record<FailureStatus, string> = { open: 'To fix', fixing: 'Being fixed', dismissed: 'Set aside' };
const FAILURE_TONE: Record<FailureStatus, string> = {
  open: 'bg-red-500/[0.12] border-red-400/45 text-red-200', fixing: 'bg-neon-500/[0.16] border-neon-500/55 text-neon-200', dismissed: 'bg-white/[0.04] border-white/[0.14] text-gray-400',
};
const VERDICTS: { status: OwnerVerdict; label: string }[] = [
  { status: 'sent', label: 'Mark as sent' }, { status: 'passed', label: 'Tester passed it' }, { status: 'failed', label: 'Tester failed it' },
];
const TARGET_LABEL = { built: 'Built', reused: 'Already built — unchanged', failed: 'Did not build' } as const;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const buildName = (b: TestBuild) => `Build ${b.number}${b.release ? ` · ${b.release}` : ''}`;

type Draft = { id: string; text: string; expect: string };

/** `payload`: the project's testers have the app installed — a build goes out by publishing it. `liveBuildId`: the one they get now. */
interface Publishing { payload: boolean; liveBuildId: string }

function BuildCard({ projectId, build: listed, startOpen, publishing, onChanged }: { projectId: string; build: TestBuild; startOpen: boolean; publishing: Publishing; onChanged: () => void }) {
  const [open, setOpen] = useState(startOpen);
  const [build, setBuild] = useState(listed);
  const [failures, setFailures] = useState<TesterFailure[]>([]);
  const [url, setUrl] = useState(listed.url);
  const [note, setNote] = useState(listed.ownerNote);
  const [items, setItems] = useState<Draft[] | null>(null);
  const [block, setBlock] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [pilots, setPilots] = useState<{ id: string; name: string }[] | null>(null);
  const [pilotId, setPilotId] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [said, setSaid] = useState('');

  // The list is polled while a build works: take what it says, keep what is being typed.
  useEffect(() => { setBuild(listed); }, [listed]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    testBuildsApi.get(listed.id).then((r) => { if (!live) return; setBuild(r.build); setFailures(r.failures); setUrl(r.build.url); setNote(r.build.ownerNote); })
      .catch((e) => { if (live) setErr(errText(e)); });
    return () => { live = false; };
  }, [open, listed.id, listed.status, listed.work]);

  const act = async (what: string, work: () => Promise<void>) => {
    setBusy(what); setErr(''); setSaid('');
    try { await work(); onChanged(); } catch (e) { setErr(errText(e)); } finally { setBusy(''); }
  };

  const editable = build.status === 'draft' || build.status === 'ready';   // release and link are on the sheet: fixed once sent
  const canDecide = build.status !== 'draft' && !build.work;
  const isLive = publishing.payload && publishing.liveBuildId === build.id;
  // A build a tester failed is not sent to more testers; to go back, publish the one before it.
  const canPublish = publishing.payload && canDecide && build.status !== 'failed';
  const openOnes = failures.filter((f) => f.status === 'open');
  const picked = openOnes.filter((f) => chosen.includes(f.id));
  // A smoke check belongs to no feature: the owner says which feature fixes it.
  const needsFeature = picked.length > 0 && picked.every((f) => !f.pilotId);

  useEffect(() => {
    if (!needsFeature || pilots) return;
    let live = true;
    api.getGoalPilots().then((all) => {
      if (!live) return;
      const onBuild = new Set(build.features.map((f) => f.goalId));
      setPilots(all.filter((p) => (p.projectId ? p.projectId === projectId : onBuild.has(p.goalId))).map((p) => ({ id: p.id, name: p.goalName })));
    }).catch(() => { if (live) setPilots([]); });
    return () => { live = false; };
  }, [needsFeature, pilots, projectId, build.features]);

  const v = build.verdict;
  return (
    <li className="rounded-[12px] border border-white/[0.1] bg-gl-surface/50" data-build={build.id}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="w-full text-left px-3 py-2.5 flex flex-wrap items-center gap-2">
        <span className="text-[13px] font-semibold text-gray-100">{buildName(build)}</span>
        <span data-status={build.status} className={`${chip} ${STATUS_TONE[build.status]}`}>{BUILD_STATUS_LABEL[build.status]}</span>
        {build.work && <span className={`${chip} border-neon-500/55 text-neon-200 animate-pulse`}>{WORK_LABEL[build.work]}…</span>}
        {build.error && !build.work && <span className={`${chip} border-red-400/45 text-red-200`}>Stopped</span>}
        {isLive && <span data-live className={`${chip} bg-emerald-400/[0.12] border-emerald-400/45 text-emerald-300`}>Live for testers</span>}
        <span className="ml-auto text-[11px] text-gray-500">{build.createdAt.slice(0, 10)}{build.commit ? ` · ${build.commit.slice(0, 7)}` : ''}</span>
      </button>

      {open && (
        <div className="px-3 pb-3 space-y-3 border-t border-white/[0.06] pt-3">
          {build.error && <p className={errorText}>This build stopped: {build.error}</p>}

          {v ? (
            <p className={`text-[13px] ${v.status === 'green' ? 'text-emerald-300' : 'text-red-300'}`}>
              Checks: {v.passed} passed{v.failed > 0 ? `, ${v.failed} failed` : ''}
              {v.reused > 0 && <span className="text-gray-400"> · {v.reused} answered from an earlier run on the same code</span>}
            </p>
          ) : !build.work && !build.error && <p className={hint}>The checks have not run for this build.</p>}

          {build.targets.length > 0 && (
            <div>
              <div className={label}>What was built</div>
              <ul className="space-y-1.5">
                {build.targets.map((t) => (
                  <li key={t.name} className="text-[12px]">
                    <span className="text-gray-200 font-medium">{t.name}</span>
                    <span className={t.status === 'failed' ? 'text-red-300' : 'text-gray-400'}> — {TARGET_LABEL[t.status]}{t.status === 'built' && t.durationMs ? ` in ${duration(t.durationMs)}` : ''}</span>
                    {t.artifacts.length > 0 && <ul className="mt-0.5 pl-3">{t.artifacts.map((a, i) => <li key={a} className="font-mono text-[11px] text-gray-300" title={t.delivered[i] || a}>{a}</li>)}</ul>}
                    {t.status === 'failed' && t.output && <pre className="mt-1 max-h-32 overflow-auto rounded-md bg-black/40 p-2 text-[11px] text-gray-300 whitespace-pre-wrap">{t.output.slice(-1500)}</pre>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <div className={label}>What's new in this build</div>
            {build.features.length === 0 ? <p className={hint}>No feature was finished since the build before it.</p> : (
              <ul className="space-y-1">
                {build.features.map((f) => (
                  <li key={f.goalId} className="text-[12px]"><span className="text-gray-200 font-medium">{f.title}</span>{f.changelog && <span className="text-gray-400 block">{f.changelog}</span>}</li>
                ))}
              </ul>
            )}
          </div>

          <div className="grid gap-2 md:grid-cols-2">
            <div>
              <label className={label} htmlFor={`url-${build.id}`}>Link for the tester</label>
              <input id={`url-${build.id}`} aria-label="Link for the tester" className={field} value={url} disabled={!editable} placeholder="https://… where they open or download it" onChange={(e) => setUrl(e.target.value)} />
              {!editable && <p className={`${hint} mt-1`}>The sheet was sent — its link no longer changes.</p>}
            </div>
            <div>
              <label className={label} htmlFor={`note-${build.id}`}>Note to yourself</label>
              <input id={`note-${build.id}`} aria-label="Note to yourself" className={field} value={note} placeholder="Who has it, when you sent it…" onChange={(e) => setNote(e.target.value)} />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={quietBtn} disabled={!!busy}
              onClick={() => void act('link', async () => { const b = await testBuildsApi.update(build.id, editable ? { url: url.trim(), note } : { note }); setBuild(b); setSaid('Saved'); })}>
              {editable ? 'Save link and note' : 'Save note'}
            </button>
            {build.hasSheet && <a className={quietBtn} href={testBuildsApi.sheetUrl(build.id)} target="_blank" rel="noreferrer">Open test sheet ↗</a>}
            {build.status === 'ready' && !items && build.hasSheet && (
              <button type="button" className={quietBtn} onClick={() => setItems(build.items.map((i) => ({ id: i.id, text: i.text, expect: i.expect })))}>Edit test sheet</button>
            )}
            {canPublish && (
              <button type="button" className={isLive ? quietBtn : primaryBtn} disabled={!!busy}
                title={isLive ? 'Testers already get this build — publish it again if the upload needs another go' : 'Make this the build the installed app fetches the next time a tester opens it'}
                onClick={() => void act('publish', async () => { const r = await testBuildsApi.publish(build.id); setBuild(r.build); setSaid(`${plural(r.files, 'file')} published — testers get this build the next time they open the app`); })}>
                {busy === 'publish' ? 'Publishing…' : isLive ? 'Publish again' : 'Publish to testers'}
              </button>
            )}
            {canDecide && VERDICTS.map((d) => (
              <button key={d.status} type="button" className={quietBtn} disabled={!!busy || build.status === d.status}
                onClick={() => void act(d.status, async () => { setBuild(await testBuildsApi.recordVerdict(build.id, d.status)); })}>{d.label}</button>
            ))}
          </div>

          {items && (
            <div className="rounded-[10px] border border-white/[0.08] p-3 space-y-2">
              <div className={label}>What the tester is asked to try <span className="text-gray-500 font-normal">— reword a step, remove one, add your own</span></div>
              {items.map((it, i) => (
                <div key={i} className="grid gap-2 md:grid-cols-[1fr_1fr_auto]">
                  <input aria-label={`Step ${i + 1}`} className={field} value={it.text} placeholder="What to do" onChange={(e) => setItems(items.map((x, n) => (n === i ? { ...x, text: e.target.value } : x)))} />
                  <input aria-label={`Step ${i + 1} expected result`} className={field} value={it.expect} placeholder="What should happen" onChange={(e) => setItems(items.map((x, n) => (n === i ? { ...x, expect: e.target.value } : x)))} />
                  <button type="button" className={linkBtn} aria-label={`Remove step ${i + 1}`} onClick={() => setItems(items.filter((_, n) => n !== i))}>Remove</button>
                </div>
              ))}
              <div className="flex gap-2">
                <button type="button" className={quietBtn} onClick={() => setItems([...items, { id: '', text: '', expect: '' }])}>Add a step</button>
                <button type="button" className={primaryBtn} disabled={!!busy}
                  onClick={() => void act('items', async () => { setBuild(await testBuildsApi.saveItems(build.id, items.filter((x) => x.text.trim()))); setItems(null); setSaid('The test sheet was rewritten'); })}>Save test sheet</button>
                <button type="button" className={linkBtn} onClick={() => setItems(null)}>Cancel</button>
              </div>
            </div>
          )}

          {canDecide && (
            <div>
              <label className={label} htmlFor={`results-${build.id}`}>Results the tester sent back</label>
              {build.results && (
                <p className="text-[12px] text-gray-300 mb-1.5">
                  {build.results.tester || 'The tester'}: {build.results.counts.pass} passed, {build.results.counts.fail} failed, {build.results.counts.skip} skipped
                  {build.results.notes && <span className="text-gray-400 block">"{build.results.notes}"</span>}
                </p>
              )}
              <textarea id={`results-${build.id}`} aria-label="Results the tester sent back" rows={3} className={mono} value={block}
                placeholder={'Paste everything the sheet\'s "Copy results" button produced'} onChange={(e) => setBlock(e.target.value)} />
              <button type="button" className={`${quietBtn} mt-1.5`} disabled={!!busy || !block.trim()}
                onClick={() => void act('results', async () => {
                  const r = await testBuildsApi.submitResults(build.id, block);
                  setBuild(r.build); setFailures(r.failures); setBlock('');
                  setSaid([
                    `${plural(r.accepted, 'answer')} recorded`,
                    r.ignored.length ? `${r.ignored.length} not on this sheet (${r.ignored.join(', ')})` : '',
                    r.dropped ? `${r.dropped} could not be read` : '',
                  ].filter(Boolean).join(' · '));
                })}>Read results</button>
            </div>
          )}

          {failures.length > 0 && (
            <div>
              <div className={label}>What the tester found</div>
              <ul className="space-y-1.5">
                {failures.map((f) => (
                  <li key={f.id} className="flex items-start gap-2 text-[12px]">
                    <input type="checkbox" aria-label={`Fix: ${f.text}`} className="mt-0.5 h-4 w-4 accent-neon-500" disabled={f.status !== 'open'} checked={chosen.includes(f.id)}
                      onChange={(e) => setChosen(e.target.checked ? [...chosen, f.id] : chosen.filter((x) => x !== f.id))} />
                    <div className="flex-1 min-w-0">
                      <span className="text-gray-200">{f.text}</span>
                      {!f.pilotId && <span className="text-gray-500"> · smoke check</span>}
                      {f.note && <span className="text-gray-400 block">{f.note}</span>}
                    </div>
                    <span className={`${chip} ${FAILURE_TONE[f.status]}`}>{FAILURE_LABEL[f.status]}</span>
                    {f.status === 'open' && (
                      <button type="button" className={linkBtn} aria-label={`Set aside: ${f.text}`} disabled={!!busy} title="Not a problem, or not one to fix now"
                        onClick={() => void act('dismiss', async () => { const d = await testBuildsApi.dismissFailure(build.id, f.id); setFailures((cur) => cur.map((x) => (x.id === d.id ? d : x))); setChosen((cur) => cur.filter((x) => x !== f.id)); })}>Set aside</button>
                    )}
                  </li>
                ))}
              </ul>
              {openOnes.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 mt-2">
                  {needsFeature && (
                    <select aria-label="Which feature fixes it" className={`${field} max-w-xs`} value={pilotId} onChange={(e) => setPilotId(e.target.value)}>
                      <option value="">{pilots === null ? 'Loading features…' : pilots.length ? 'Which feature fixes it?' : 'No feature with a pipeline in this project'}</option>
                      {(pilots ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  )}
                  <button type="button" className={primaryBtn} disabled={!!busy || picked.length === 0 || (needsFeature && !pilotId)}
                    onClick={() => void act('fix', async () => {
                      const r = await testBuildsApi.openFixStage(build.id, picked.map((f) => f.id), needsFeature ? pilotId : undefined);
                      setFailures(r.failures); setChosen([]); setPilotId('');
                      setSaid('A fix stage is open on the feature — its pipeline picks it up from there');
                    })}>Open fix stage{picked.length ? ` for ${plural(picked.length, 'problem')}` : ''}</button>
                  {picked.length === 0 && <span className={hint}>Tick the problems to fix. Problems of different features are opened one feature at a time.</span>}
                </div>
              )}
            </div>
          )}

          {said && <p className={okText}>{said}</p>}
          {err && <p className={errorText} role="alert">{err}</p>}
        </div>
      )}
    </li>
  );
}

export function TestBuilds({ projectId, version = 0 }: { projectId: string; version?: number }) {
  const [builds, setBuilds] = useState<TestBuild[] | null>(null);
  const [running, setRunning] = useState<RunningBuild | null>(null);
  const [channel, setChannel] = useState<ChannelState | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [force, setForce] = useState(false);
  const [release, setRelease] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [said, setSaid] = useState('');
  const live = useRef(true);

  const load = useCallback(async () => {
    try {
      const r = await testBuildsApi.list(projectId);
      if (!live.current) return;
      setBuilds(r.builds); setRunning(r.running); setLoadErr('');
    } catch (e) { if (live.current) setLoadErr(errText(e)); }
    // Where builds go is read with the list: a publish changes which one is live. An older server has no such route — then nothing is offered.
    try { const c = await testBuildsApi.channel(projectId); if (live.current) setChannel(c); } catch { if (live.current) setChannel(null); }
  }, [projectId]);

  useEffect(() => { live.current = true; setBuilds(null); void load(); return () => { live.current = false; }; }, [load, version]);

  const working = running ?? (builds?.find((b) => b.work) ? { buildId: builds.find((b) => b.work)!.id, work: builds.find((b) => b.work)!.work } : null);
  // While the checks run or a target builds, the list is read again every few seconds.
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [working?.buildId, working?.work, load]);   // eslint-disable-line react-hooks/exhaustive-deps

  const start = async (what: 'cut' | 'qa') => {
    setBusy(what); setErr(''); setSaid('');
    try {
      const r = what === 'cut'
        ? await testBuildsApi.cut(projectId, { force, ...(release.trim() ? { release: release.trim() } : {}) })
        : await testBuildsApi.qaOnly(projectId, { force });
      if (r.existing) setSaid(`Nothing has changed since build ${r.build.number} — it was not ${what === 'cut' ? 'cut' : 'checked'} again. Tick "Run every check again" to do it anyway.`);
      else setRelease('');
      await load();
    } catch (e) { setErr(errText(e)); } finally { setBusy(''); }
  };

  const blocked = !!busy || !!working;
  const publishing: Publishing = { payload: channel?.channel.kind === 'payload', liveBuildId: channel?.current?.buildId ?? '' };
  return (
    <section className={card}>
      <div>
        <h3 className={heading}>Test builds</h3>
        <p className={hint}>A build for a tester who never opens NeonCore: the checks run, it is built, and a test sheet is written. They send back their results; you paste them here.</p>
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <div>
          <label className={label} htmlFor="tb-release">Release name <span className="text-gray-500 font-normal">— optional</span></label>
          <input id="tb-release" aria-label="Release name" className={`${field} w-36`} value={release} placeholder="1.4.0" onChange={(e) => setRelease(e.target.value)} />
        </div>
        <button type="button" className={primaryBtn} disabled={blocked} title="Run the checks, build every target, write the test sheet" onClick={() => void start('cut')}>Cut test build</button>
        <button type="button" className={quietBtn} disabled={blocked} title="Run the checks only — nothing is built" onClick={() => void start('qa')}>QA only</button>
        <label className="flex items-center gap-2 h-9 text-[12px] text-gray-300">
          <input type="checkbox" className="h-4 w-4 accent-neon-500" checked={force} onChange={(e) => setForce(e.target.checked)} />
          Run every check again <span className="text-gray-500">(do not reuse earlier results)</span>
        </label>
      </div>
      {working && <p className="text-[13px] text-neon-200" aria-live="polite">{WORK_LABEL[working.work || 'checking']}… this can take a few minutes. You can leave this page.</p>}
      {said && <p className={okText}>{said}</p>}
      {err && <p className={errorText} role="alert">{err}</p>}

      {publishing.payload && (
        <p className="text-[12px] text-gray-300" data-channel="payload">
          {channel?.current
            ? <>Testers get build {channel.current.number} now <span className="text-gray-500">(published {channel.current.at.slice(0, 10)})</span>. Their app reads <span className="font-mono text-gray-400 break-all">{channel.current.manifestUrl}</span> when it starts.</>
            : 'Testers have the app installed: nothing is published to it yet. Cut a build, then "Publish to testers".'}
        </p>
      )}

      {loadErr ? <p className={errorText}>Could not load the test builds: {loadErr}</p>
        : builds === null ? <p className={hint}>Loading…</p>
        : builds.length === 0 ? <p className={hint}>No test build yet. Set what a tester gets above, then cut the first one.</p>
        : <ul className="space-y-2">{builds.map((b, i) => <BuildCard key={b.id} projectId={projectId} build={b} startOpen={i === 0} publishing={publishing} onChanged={() => void load()} />)}</ul>}
    </section>
  );
}
