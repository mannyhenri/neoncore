/**
 * HOW THIS PROJECT REACHES A TESTER — what is built for them (one target per thing they install or
 * open), how the app is started for the checks, where the built files are put, and the few things a
 * tester always tries first (the smoke list, on every test sheet).
 */
import { useEffect, useState } from 'react';
import { testBuildsApi, type BuildTarget, type Channel, type SmokeItem } from '../../lib/testBuildsApi';
import { repoName } from '../../lib/projectChecksApi';
import { card, heading, hint, label, field, mono, primaryBtn, quietBtn, linkBtn, errorText, okText, errText } from './ui';

interface RunDraft { repoPath: string; startCommand: string; readinessUrl: string; stopCommand: string }
const NO_RUN: RunDraft = { repoPath: '', startCommand: '', readinessUrl: '', stopCommand: '' };
/** `value` is the address (url) or the folder (artifact, payload); the other two belong to payload. */
interface ChannelDraft { kind: Channel['kind']; value: string; baseUrl: string; publishCommand: string }
const VALUE_LABEL: Record<Exclude<Channel['kind'], 'none'>, [string, string]> = {
  url: ['Web address', 'https://staging.example.com'],
  artifact: ['Folder (full path)', '/Users/you/Dropbox/builds'],
  payload: ['Folder that is published (full path)', '/Users/you/sites/updates'],
};

export function DeliveryProfile({ projectId, onSaved }: { projectId: string; onSaved?: () => void }) {
  const [loaded, setLoaded] = useState(false);
  const [loadErr, setLoadErr] = useState('');
  const [repos, setRepos] = useState<string[]>([]);
  const [targets, setTargets] = useState<BuildTarget[]>([]);
  const [smoke, setSmoke] = useState<SmokeItem[]>([]);
  const [run, setRun] = useState<RunDraft>(NO_RUN);
  const [channel, setChannel] = useState<ChannelDraft>({ kind: 'none', value: '', baseUrl: '', publishCommand: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState(false);

  const take = (p: Awaited<ReturnType<typeof testBuildsApi.saveProfile>>) => {
    setTargets(p.build);
    setSmoke(p.smoke);
    setRun(p.run ? { repoPath: p.run.repoPath, startCommand: p.run.startCommand, readinessUrl: p.run.readinessUrl, stopCommand: p.run.stopCommand } : NO_RUN);
    const c = p.channel;
    setChannel({
      kind: c.kind, value: c.kind === 'url' ? c.url : c.kind === 'none' ? '' : c.folder,
      baseUrl: c.kind === 'payload' ? c.baseUrl : '', publishCommand: c.kind === 'payload' ? c.publishCommand : '',
    });
  };

  useEffect(() => {
    let live = true;
    setLoaded(false); setLoadErr('');
    testBuildsApi.getProfile(projectId).then((r) => { if (!live) return; setRepos(r.repos); take(r.profile); setLoaded(true); })
      .catch((e) => { if (live) setLoadErr(errText(e)); });
    return () => { live = false; };
  }, [projectId]);

  const touch = () => setSaved(false);
  const editTarget = (i: number, patch: Partial<BuildTarget>) => { touch(); setTargets((cur) => cur.map((t, n) => (n === i ? { ...t, ...patch } : t))); };
  const editSmoke = (i: number, text: string) => { touch(); setSmoke((cur) => cur.map((s, n) => (n === i ? { ...s, text } : s))); };

  const save = async () => {
    setBusy(true); setErr(''); setSaved(false);
    try {
      const ch: Channel = channel.kind === 'url' ? { kind: 'url', url: channel.value.trim() }
        : channel.kind === 'artifact' ? { kind: 'artifact', folder: channel.value.trim() }
        : channel.kind === 'payload' ? { kind: 'payload', folder: channel.value.trim(), baseUrl: channel.baseUrl.trim(), publishCommand: channel.publishCommand.trim() }
        : { kind: 'none' };
      take(await testBuildsApi.saveProfile(projectId, {
        // A run with no start command is "not set" — the checks then run without starting the app.
        run: run.startCommand.trim() ? { repoPath: run.repoPath, startCommand: run.startCommand.trim(), readinessUrl: run.readinessUrl.trim(), stopCommand: run.stopCommand.trim(), stop: run.stopCommand.trim() ? 'command' : 'leave' } : null,
        build: targets.filter((t) => t.name.trim() || t.command.trim()),
        channel: ch,
        smoke: smoke.filter((s) => s.text.trim()),
      }));
      setSaved(true);
      onSaved?.();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };

  if (loadErr) return <section className={card}><h3 className={heading}>What a tester gets</h3><p className={errorText} role="alert">Could not load the delivery profile: {loadErr}</p></section>;
  if (!loaded) return <section className={card}><h3 className={heading}>What a tester gets</h3><p className={hint}>Loading…</p></section>;

  const repoSelect = (value: string, onChange: (v: string) => void, aria: string) => (
    <select aria-label={aria} className={field} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Main repo</option>
      {repos.map((r) => <option key={r} value={r} title={r}>{repoName(r)}</option>)}
    </select>
  );

  return (
    <section className={card} aria-busy={busy}>
      <div>
        <h3 className={heading}>What a tester gets</h3>
        <p className={hint}>Set once. Every test build is cut from this: the checks run, each target is built, and a test sheet is written for the tester.</p>
      </div>

      <div className="space-y-2">
        <div className={label}>Build targets <span className="text-gray-500 font-normal">— one per thing the tester installs or opens</span></div>
        {targets.length === 0 && <p className={hint}>No build target — a test build is then only the checks and the test sheet (enough for a website you deploy yourself).</p>}
        {targets.map((t, i) => (
          <div key={i} className="rounded-[10px] border border-white/[0.08] bg-gl-surface/50 p-3 grid gap-2 md:grid-cols-[1fr_1fr_auto]">
            <input aria-label={`Target ${i + 1} name`} className={field} value={t.name} placeholder="Mac app" onChange={(e) => editTarget(i, { name: e.target.value })} />
            {repoSelect(t.repoPath, (v) => editTarget(i, { repoPath: v }), `Target ${i + 1} repo`)}
            <button type="button" className={linkBtn} aria-label={`Remove target ${i + 1}`} onClick={() => { touch(); setTargets((cur) => cur.filter((_, n) => n !== i)); }}>Remove</button>
            <input aria-label={`Target ${i + 1} build command`} className={mono} value={t.command} placeholder="npm run build" onChange={(e) => editTarget(i, { command: e.target.value })} />
            <input aria-label={`Target ${i + 1} files to collect`} className={mono} value={t.artifact} placeholder="dist/*.zip — the files it produces" onChange={(e) => editTarget(i, { artifact: e.target.value })} />
          </div>
        ))}
        <button type="button" className={quietBtn} onClick={() => { touch(); setTargets((cur) => [...cur, { name: '', repoPath: '', command: '', artifact: '' }]); }}>Add build target</button>
      </div>

      <div className="space-y-2">
        <div className={label}>Smoke checks <span className="text-gray-500 font-normal">— what a tester always tries first, on every sheet</span></div>
        {smoke.length === 0 && <p className={hint}>None yet. Example: "The app opens", "You can sign in".</p>}
        {smoke.map((s, i) => (
          <div key={i} className="flex gap-2">
            <input aria-label={`Smoke check ${i + 1}`} className={field} value={s.text} placeholder="The app opens" onChange={(e) => editSmoke(i, e.target.value)} />
            <button type="button" className={linkBtn} aria-label={`Remove smoke check ${i + 1}`} onClick={() => { touch(); setSmoke((cur) => cur.filter((_, n) => n !== i)); }}>Remove</button>
          </div>
        ))}
        <button type="button" className={quietBtn} onClick={() => { touch(); setSmoke((cur) => [...cur, { id: '', text: '' }]); }}>Add smoke check</button>
      </div>

      <details className="rounded-[10px] border border-white/[0.08] bg-gl-surface/50 px-3 py-2.5" open={!!run.startCommand || channel.kind !== 'none'}>
        <summary className="cursor-pointer select-none text-[13px] text-gray-300">Starting the app, and where the built files go <span className="text-gray-500">— optional</span></summary>
        <div className="mt-3 grid gap-2 md:grid-cols-2">
          <div>
            <label className={label} htmlFor="run-start">Command that starts the app</label>
            <input id="run-start" aria-label="Command that starts the app" className={mono} value={run.startCommand} placeholder="npm start" onChange={(e) => { touch(); setRun({ ...run, startCommand: e.target.value }); }} />
            <p className={`${hint} mt-1`}>Needed only by checks that use the running app.</p>
          </div>
          <div>
            <div className={label}>Started in</div>
            {repoSelect(run.repoPath, (v) => { touch(); setRun({ ...run, repoPath: v }); }, 'Repo the app is started in')}
          </div>
          <div>
            <label className={label} htmlFor="run-ready">Address that answers once it is up</label>
            <input id="run-ready" aria-label="Address that answers once it is up" className={mono} value={run.readinessUrl} placeholder="http://localhost:3000" onChange={(e) => { touch(); setRun({ ...run, readinessUrl: e.target.value }); }} />
          </div>
          <div>
            <label className={label} htmlFor="run-stop">Command that stops it</label>
            <input id="run-stop" aria-label="Command that stops it" className={mono} value={run.stopCommand} placeholder="leave empty to leave it running" onChange={(e) => { touch(); setRun({ ...run, stopCommand: e.target.value }); }} />
          </div>
          <div>
            <div className={label}>Where a build goes</div>
            <select aria-label="Where a build goes" className={field} value={channel.kind} onChange={(e) => { touch(); setChannel({ kind: e.target.value as Channel['kind'], value: '', baseUrl: '', publishCommand: '' }); }}>
              <option value="none">Nowhere — I send it myself</option>
              <option value="url">A web address the tester opens</option>
              <option value="artifact">A folder the built files are copied to</option>
              <option value="payload">The app they already have installed fetches it</option>
            </select>
          </div>
          {channel.kind !== 'none' && (
            <div>
              <label className={label} htmlFor="channel-value">{VALUE_LABEL[channel.kind][0]}</label>
              <input id="channel-value" aria-label={VALUE_LABEL[channel.kind][0]} className={mono} value={channel.value}
                placeholder={VALUE_LABEL[channel.kind][1]} onChange={(e) => { touch(); setChannel({ ...channel, value: e.target.value }); }} />
            </div>
          )}
          {channel.kind === 'payload' && (
            <>
              <div>
                <label className={label} htmlFor="channel-base">Public address of that folder</label>
                <input id="channel-base" aria-label="Public address of that folder" className={mono} value={channel.baseUrl}
                  placeholder="https://updates.example.com/my-app" onChange={(e) => { touch(); setChannel({ ...channel, baseUrl: e.target.value }); }} />
              </div>
              <div>
                <label className={label} htmlFor="channel-command">Command that uploads it <span className="text-gray-500 font-normal">— optional</span></label>
                <input id="channel-command" aria-label="Command that uploads it" className={mono} value={channel.publishCommand}
                  placeholder="leave empty when the folder is itself what is served" onChange={(e) => { touch(); setChannel({ ...channel, publishCommand: e.target.value }); }} />
              </div>
              <p className={`${hint} md:col-span-2`}>
                Testers install the app once. "Publish to testers" on a build copies its files into that folder and writes <span className="font-mono">manifest.json</span> there;
                your app reads that file when it starts and fetches the build it names. The app has to do that reading — how is in <span className="font-mono">docs/payload-channel.md</span>.
                NeonCore does not host the folder.
              </p>
            </>
          )}
        </div>
      </details>

      <div className="flex items-center gap-3">
        <button type="button" className={primaryBtn} onClick={() => void save()} disabled={busy}>{busy ? 'Saving…' : 'Save delivery profile'}</button>
        {saved && <span className={okText}>Saved</span>}
        {err && <span className={errorText} role="alert">{err}</span>}
      </div>
    </section>
  );
}
