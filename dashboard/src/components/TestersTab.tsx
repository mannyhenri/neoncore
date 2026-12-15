/**
 * TESTERS — a project's tester loop (server lib/tester/*).
 *
 *   Setup      turn it on; the one <script> tag the app needs; the app's address and allowed origins;
 *              the cartridge that sorts feedback and plans fixes
 *   Reach      the tunnel that lets testers outside this network in (only /api/t/* goes through),
 *              and the fleet token it insists is not a placeholder
 *   Previews   each finished feature, running on THIS Mac (the project's hub) behind a gate, with its
 *              own data; other Macs are linked with the hub code and send their features here
 *   Builds     each finished feature built ON THIS MAC (no CI) for desktop, Android, TestFlight and
 *              phones testers use in their browser (lib/tester/builds.ts, sims.ts)
 *   Testers    a personal link per person: their items and what became of each
 *   Feedback   what came in, grouped; each bug or change group is a feature plan — approve it with
 *              one tap, or say won't fix; questions get an answer; any item can be asked for more
 */
import { useCallback, useEffect, useState } from 'react';
import type { Agent, Project } from '../types';
import { api } from '../lib/api';
import { testerApi, type TesterRoundView, type QuestionKind, type TesterView, type TesterGroupView, type TesterItem, type PreviewView, type ReleaseView, type BuildSettings, type TargetRunView, type PhoneSessionView, type BuildTools } from '../lib/testerApi';
import { projectHash } from '../lib/projectSelection';
import { plannerCandidates } from '../lib/goalPilot';
import { input, primaryBtn, quietBtn, dangerBtn, errorText } from './pilotStyles';

const card = 'rounded-[16px] border border-white/[0.08] bg-white/[0.02] p-4';
const label = 'block text-[12px] text-gray-400 mb-1';
const STATUS_TONE: Record<string, string> = {
  received: 'text-gray-300 border-white/15', planned: 'text-[#C9C2FF] border-[rgba(124,108,255,0.5)]', building: 'text-sky-200 border-sky-400/40',
  fixed: 'text-emerald-200 border-emerald-400/40', answered: 'text-emerald-200 border-emerald-400/40', wont_fix: 'text-gray-400 border-white/15',
  needs_info: 'text-amber-200 border-amber-400/45', shipping: 'text-emerald-200 border-emerald-400/25',
  to_check: 'text-amber-200 border-amber-400/45', with_team: 'text-rose-200 border-rose-400/45',
};
const SETTLED = ['fixed', 'shipping', 'to_check'];

function Pill({ status, words }: { status: string; words: string }) {
  return <span className={`text-[11px] px-2 py-0.5 rounded-full border whitespace-nowrap ${STATUS_TONE[status] ?? STATUS_TONE.received}`}>{words}</span>;
}

function Copy({ text, what = 'Copy' }: { text: string; what?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className={quietBtn} onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }); }}>
      {done ? 'Copied' : what}
    </button>
  );
}

export function TestersTab({ project, agents }: { project: Project; agents: Agent[] }) {
  const [view, setView] = useState<TesterView | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setView(await testerApi.view(project.id)); setError(''); } catch (e) { setError(errorText(e)); }
  }, [project.id]);
  useEffect(() => { void load(); const t = setInterval(() => { void load(); }, 15_000); return () => clearInterval(t); }, [load]);

  const act = async (fn: () => Promise<TesterView | unknown>) => {
    setBusy(true); setError('');
    try { const out = await fn(); if (out && typeof out === 'object' && 'enabled' in (out as object)) setView(out as TesterView); else await load(); }
    catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };

  if (!view) return <div className={card}><p className="text-[13px] text-gray-400">{error || 'Loading…'}</p></div>;

  return (
    <div className="space-y-5" data-testid="testers-tab">
      <div>
        <h3 className="text-[13px] text-gray-200 font-semibold">Testers <span className="text-gray-500 font-normal">— people try the app and send feedback from inside it; you decide what each piece becomes</span></h3>
      </div>
      {error && <p className="text-[13px] text-amber-300" role="alert">{error}</p>}

      {!view.enabled || !view.project ? (
        <div className={card}>
          <p className="text-[14px] text-gray-200">Testing is off for {project.name}.</p>
          <p className="text-[13px] text-gray-400 mt-1">Turning it on gives the app a Feedback button (one script tag) and each tester a personal link. Feedback is sorted and grouped by a cartridge, and each bug or change becomes a feature plan that waits for your approval — nothing is built without it.</p>
          <button className={`${primaryBtn} mt-3`} disabled={busy} onClick={() => act(() => testerApi.enable(project.id))}>{view.project?.revokedAt ? 'Turn testing on again (new key)' : 'Turn testing on'}</button>
          <p className="text-[12px] text-gray-500 mt-2">Turn it on on ONE Mac — the project's hub (the one that stays on). On your other Macs, link them to it below instead.</p>
          <HubLink view={view} projectId={project.id} busy={busy} act={act} />
        </div>
      ) : (
        <>
          <Setup view={view} agents={agents} project={project} busy={busy} act={act} />
          <Reach view={view} busy={busy} act={act} />
          <Previews view={view} busy={busy} act={act} projectId={project.id} />
          <Builds view={view} busy={busy} act={act} projectId={project.id} />
          <Testers view={view} busy={busy} act={act} projectId={project.id} />
          <TestRounds view={view} busy={busy} act={act} />
          <Feedback view={view} busy={busy} act={act} project={project} />
        </>
      )}
    </div>
  );
}

type Act = (fn: () => Promise<TesterView | unknown>) => Promise<void>;

const RELEASE_TONE: Record<ReleaseView['status'], string> = { queued: 'received', building: 'building', ready: 'fixed', failed: 'needs_info' };
const TARGET_LABEL: Record<TargetRunView['target'], string> = { mac: 'Mac', windows: 'Windows', android: 'Android', ios: 'iPhone → TestFlight', 'ios-sim': 'iPhone simulator' };
const OFF: BuildSettings = {
  baseVersion: '0.1.0',
  desktop: { enabled: false, appDir: '', mac: 'universal', windows: false, signingKeyPath: '', updaterPubkey: '', appleIdentity: '' },
  android: { enabled: false, command: '', dir: '', packageId: '' },
  ios: { enabled: false, command: '', dir: '', apiKeyId: '', apiIssuer: '', testflightLink: '' },
  sims: { ios: false, iosCommand: '', iosDir: '', iosDevice: 'iPhone 16 Pro', android: false, androidAvd: '', maxSessions: 2 },
};

function Field({ id, text, value, set, ph, wide }: { id: string; text: string; value: string; set: (v: string) => void; ph?: string; wide?: boolean }) {
  return <div className={wide ? 'md:col-span-2' : ''}><label className={label} htmlFor={id}>{text}</label><input id={id} className={input} value={value} onChange={(e) => set(e.target.value)} placeholder={ph} /></div>;
}
function Check({ text, on, set }: { text: string; on: boolean; set: (v: boolean) => void }) {
  return <label className="flex items-center gap-2 text-[13px] text-gray-200"><input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} />{text}</label>;
}

/**
 * Stage 3 — tester builds made ON THIS MAC (no CI): desktop (Tauri), Android, iPhone via TestFlight,
 * and phones testers use in their browser. Signing keys stay in files and the keychain here; the
 * settings only name them.
 */
export function Builds({ view, busy, act, projectId }: { view: TesterView; busy: boolean; act: Act; projectId: string }) {
  const saved = view.project!.builds ?? OFF;
  const [b, setB] = useState<BuildSettings>(saved);
  const [branch, setBranch] = useState('');
  const [releases, setReleases] = useState<ReleaseView[]>([]);
  const [phones, setPhones] = useState<PhoneSessionView[]>([]);
  const [tools, setTools] = useState<BuildTools | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const anything = saved.desktop.enabled || saved.android.enabled || saved.ios.enabled || saved.sims.ios || saved.sims.android;
  useEffect(() => {
    let live = true;
    const pull = () => {
      testerApi.releases(projectId).then((r) => { if (live) setReleases(r); }, () => {});
      testerApi.phones(projectId).then((r) => { if (live) setPhones(r); }, () => {});
    };
    pull(); testerApi.buildTools().then((t) => { if (live) setTools(t); }, () => {});
    const t = setInterval(pull, 10_000);
    return () => { live = false; clearInterval(t); };
  }, [projectId]);
  const sec = <K extends keyof Omit<BuildSettings, 'baseVersion'>>(k: K, patch: Partial<BuildSettings[K]>) => setB((x) => ({ ...x, [k]: { ...x[k], ...patch } }));
  const save = () => act(() => testerApi.update(projectId, { builds: b }));
  const openPhones = phones.filter((p) => p.status === 'starting' || p.status === 'live');

  return (
    <div className={`${card} space-y-4`} data-testid="builds">
      <h4 className="text-[12px] text-gray-400 uppercase tracking-wider">Builds &amp; phones</h4>
      <p className="text-[13px] text-gray-300">When a feature finishes, <strong>this Mac</strong> builds its pushed branch for every platform turned on below — no CI, nothing billed — as version <code>{saved.baseVersion}-tester.N</code>. Testers install from their page (desktop apps then update themselves), get iPhone builds through TestFlight, or try the app on a phone right in their browser.</p>
      <div className="grid gap-3 md:grid-cols-2">
        <Field id="bd-base" text="Base version — keep it below your next public release" value={b.baseVersion} set={(v) => setB({ ...b, baseVersion: v })} ph="1.4.0" />
      </div>

      <fieldset className="space-y-2 border-t border-white/[0.06] pt-3">
        <Check text="Desktop app (Tauri)" on={b.desktop.enabled} set={(v) => sec('desktop', { enabled: v })} />
        {b.desktop.enabled && (
          <div className="grid gap-3 md:grid-cols-2 pl-6">
            <Field id="bd-dir" text="App folder (holds src-tauri)" value={b.desktop.appDir} set={(v) => sec('desktop', { appDir: v })} ph="apps/desktop" />
            <div><label className={label} htmlFor="bd-mac">Mac build</label>
              <select id="bd-mac" className={input} value={b.desktop.mac} onChange={(e) => sec('desktop', { mac: e.target.value as BuildSettings['desktop']['mac'] })}>
                <option value="universal">Universal (Apple silicon + Intel)</option><option value="apple-silicon">Apple silicon only (faster)</option><option value="">No Mac build</option>
              </select></div>
            <div className="md:col-span-2"><Check text="Also a Windows installer, cross-compiled here (experimental — needs cargo-xwin, nsis, llvm)" on={b.desktop.windows} set={(v) => sec('desktop', { windows: v })} /></div>
            <Field id="bd-key" text="Updater signing key — its path on this Mac" value={b.desktop.signingKeyPath} set={(v) => sec('desktop', { signingKeyPath: v })} ph="~/.tauri/testers.key" />
            <Field id="bd-pub" text="Updater public key (the .pub text)" value={b.desktop.updaterPubkey} set={(v) => sec('desktop', { updaterPubkey: v })} ph="dW50cnVzdGVk…" />
            <Field id="bd-apple" text="Apple signing identity in this Mac's keychain (blank = ad-hoc)" value={b.desktop.appleIdentity} set={(v) => sec('desktop', { appleIdentity: v })} ph="Developer ID Application: Your Name (TEAMID)" wide />
          </div>
        )}
        <Check text="Android (.apk testers download)" on={b.android.enabled} set={(v) => sec('android', { enabled: v })} />
        {b.android.enabled && (
          <div className="grid gap-3 md:grid-cols-2 pl-6">
            <Field id="bd-and-cmd" text="Build command — leave the .apk in $NEONCORE_OUT" value={b.android.command} set={(v) => sec('android', { command: v })} ph="./gradlew assembleRelease -PversionCode=$NEONCORE_BUILD_NUMBER && cp app/build/outputs/apk/release/*.apk $NEONCORE_OUT/" wide />
            <Field id="bd-and-dir" text="Folder in the repo" value={b.android.dir} set={(v) => sec('android', { dir: v })} ph="android" />
            <Field id="bd-and-pkg" text="Package id (blank = read from the .apk)" value={b.android.packageId} set={(v) => sec('android', { packageId: v })} ph="com.acme.app" />
          </div>
        )}
        <Check text="iPhone → TestFlight" on={b.ios.enabled} set={(v) => sec('ios', { enabled: v })} />
        {b.ios.enabled && (
          <div className="grid gap-3 md:grid-cols-2 pl-6">
            <Field id="bd-ios-cmd" text="Build command — leave a signed .ipa in $NEONCORE_OUT" value={b.ios.command} set={(v) => sec('ios', { command: v })} ph="xcodebuild archive … CURRENT_PROJECT_VERSION=$NEONCORE_BUILD_NUMBER && xcodebuild -exportArchive … -exportPath $NEONCORE_OUT" wide />
            <Field id="bd-ios-dir" text="Folder in the repo" value={b.ios.dir} set={(v) => sec('ios', { dir: v })} ph="ios" />
            <Field id="bd-ios-link" text="TestFlight public link" value={b.ios.testflightLink} set={(v) => sec('ios', { testflightLink: v })} ph="https://testflight.apple.com/join/…" />
            <Field id="bd-ios-key" text="App Store Connect key id (the .p8 stays in ~/.appstoreconnect/private_keys)" value={b.ios.apiKeyId} set={(v) => sec('ios', { apiKeyId: v })} ph="2X9R4HXF34" />
            <Field id="bd-ios-iss" text="Issuer id" value={b.ios.apiIssuer} set={(v) => sec('ios', { apiIssuer: v })} ph="69a6de70-…" />
          </div>
        )}
        <Check text="iPhone simulator in the browser" on={b.sims.ios} set={(v) => sec('sims', { ios: v })} />
        {b.sims.ios && (
          <div className="grid gap-3 md:grid-cols-2 pl-6">
            <Field id="bd-sim-cmd" text="Simulator build command — native apps only; leave the .app in $NEONCORE_OUT" value={b.sims.iosCommand} set={(v) => sec('sims', { iosCommand: v })} ph="xcodebuild -scheme App -sdk iphonesimulator -derivedDataPath build && cp -R build/Build/Products/Debug-iphonesimulator/App.app $NEONCORE_OUT/" wide />
            <Field id="bd-sim-dir" text="Folder in the repo" value={b.sims.iosDir} set={(v) => sec('sims', { iosDir: v })} ph="ios" />
            <Field id="bd-sim-dev" text="Simulator" value={b.sims.iosDevice} set={(v) => sec('sims', { iosDevice: v })} ph="iPhone 16 Pro" />
          </div>
        )}
        <Check text="Android emulator in the browser" on={b.sims.android} set={(v) => sec('sims', { android: v })} />
        {b.sims.android && (
          <div className="grid gap-3 md:grid-cols-2 pl-6">
            <div><label className={label} htmlFor="bd-avd">Android Virtual Device</label>
              <select id="bd-avd" className={input} value={b.sims.androidAvd} onChange={(e) => sec('sims', { androidAvd: e.target.value })}>
                <option value="">Choose…</option>{(tools?.android.avds ?? (b.sims.androidAvd ? [b.sims.androidAvd] : [])).map((a) => <option key={a} value={a}>{a}</option>)}
              </select></div>
          </div>
        )}
        {(b.sims.ios || b.sims.android) && (
          <p className="pl-6 text-[12px] text-gray-400">Web app: testers get <em>Try on an iPhone / Android</em> on every preview — it opens in the phone's browser, no build needed. Native app: the phone runs the newest simulator build (iPhone) or .apk (Android).</p>
        )}
        {(b.sims.ios || b.sims.android) && (
          <div className="pl-6 w-48"><Field id="bd-max" text="Phones at once" value={String(b.sims.maxSessions)} set={(v) => sec('sims', { maxSessions: Number(v) || 1 })} /></div>
        )}
      </fieldset>
      <div className="flex flex-wrap gap-2 items-center">
        <button className={primaryBtn} disabled={busy} onClick={save}>Save</button>
        {tools && (b.sims.ios || b.sims.android) && (
          <span className="text-[12px] text-gray-400">
            {b.sims.ios && (tools.ios.ok ? (tools.ios.input ? `iPhone: ready (input via ${tools.ios.input})` : `iPhone: ${tools.ios.why}`) : `iPhone: ${tools.ios.why}`)}
            {b.sims.ios && b.sims.android && ' · '}
            {b.sims.android && (tools.android.ok ? 'Android: ready' : `Android: ${tools.android.why}`)}
          </span>
        )}
      </div>
      {!view.tunnel.running && anything && <p className="text-[12px] text-amber-300">The tunnel is off: testers outside this network cannot download, update or use phones. Turn it on under Reach.</p>}

      {anything && (
        <div className="flex flex-wrap gap-2 items-end border-t border-white/[0.06] pt-3">
          <div className="flex-1 min-w-[220px]"><label className={label} htmlFor="bd-branch">Build a pushed branch now</label><input id="bd-branch" className={input} value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="feature/export-pdf" /></div>
          <button className={quietBtn} disabled={busy || !branch.trim()} onClick={() => act(async () => { const r = await testerApi.buildNow(projectId, branch.trim()); setBranch(''); setReleases((rs) => [r, ...rs]); return null; })}>Build</button>
        </div>
      )}

      {releases.length > 0 && (
        <ul className="space-y-2">
          {releases.map((r) => (
            <li key={r.id} className="rounded-[10px] border border-white/[0.06] p-3">
              <div className="flex flex-wrap gap-2 items-center justify-between">
                <div className="min-w-0"><strong className="text-[13px] text-gray-100">{r.version}</strong><span className="text-[12px] text-gray-500"> · {r.featureName || r.branch}{r.branch ? ` (${r.branch})` : ''}</span></div>
                <Pill status={RELEASE_TONE[r.status]} words={r.status} />
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-1 mt-1 text-[12px]">
                {r.targets.map((t) => (
                  <button key={t.target} type="button" className={t.status === 'failed' ? 'text-amber-300' : t.status === 'done' ? 'text-emerald-300' : 'text-gray-400'} onClick={() => setOpen(open === `${r.id}:${t.target}` ? null : `${r.id}:${t.target}`)}>
                    {TARGET_LABEL[t.target]}: {t.status}
                  </button>
                ))}
              </div>
              {r.error && <p className="text-[12px] text-amber-300 mt-1">{r.error}</p>}
              {r.targets.filter((t) => open === `${r.id}:${t.target}`).map((t) => <pre key={t.target} className="mt-2 max-h-60 overflow-auto text-[11px] text-gray-300 bg-black/30 rounded-[8px] p-2 whitespace-pre-wrap">{t.log || '(no output yet)'}</pre>)}
            </li>
          ))}
        </ul>
      )}

      {openPhones.length > 0 && (
        <div>
          <span className={label}>Phones in use</span>
          <ul className="space-y-1">
            {openPhones.map((p) => (
              <li key={p.id} className="flex items-center gap-2 text-[13px] text-gray-300">
                <span className="flex-1">{p.deviceName || (p.platform === 'ios' ? 'iPhone' : 'Android')} · {(view.testers ?? []).find((t) => t.id === p.testerId)?.name ?? 'a tester'} · {p.status}</span>
                <button className={dangerBtn} disabled={busy} onClick={() => act(async () => { await testerApi.endPhone(p.id); setPhones(await testerApi.phones(projectId)); return null; })}>End</button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Setup({ view, agents, project, busy, act }: { view: TesterView; agents: Agent[]; project: Project; busy: boolean; act: Act }) {
  const p = view.project!;
  const [appUrl, setAppUrl] = useState(p.appUrl);
  const [origins, setOrigins] = useState(p.origins.join(', '));
  useEffect(() => { setAppUrl(p.appUrl); setOrigins(p.origins.join(', ')); }, [p.appUrl, p.origins.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  const repos = [project.primaryRepo, ...((project as unknown as { cartridges?: string[] }).cartridges ?? [])].filter(Boolean) as string[];
  const candidates = plannerCandidates(agents, repos);
  const save = () => act(() => testerApi.update(project.id, { appUrl: appUrl.trim(), origins: origins.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean) }));
  return (
    <div className={`${card} space-y-3`}>
      <h4 className="text-[12px] text-gray-400 uppercase tracking-wider">Setup</h4>
      <div>
        <span className={label}>Add this to the app's page (staging or the tester build) — it adds the Feedback button</span>
        <div className="flex gap-2 items-start">
          <code className="flex-1 block text-[12px] text-gray-200 bg-black/30 rounded-[10px] px-3 py-2 break-all">{view.snippet}</code>
          <Copy text={view.snippet ?? ''} />
        </div>
        <p className="text-[12px] text-gray-500 mt-1">Optional: set <code>window.NEONCORE_BUILD = {'{'} build, feature {'}'}</code> (or meta tags <code>neoncore-build</code> / <code>neoncore-feature</code>) so each report says which build and feature it is about.</p>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <label className={label} htmlFor="tester-app-url">The app's address (testers' "Open the app")</label>
          <input id="tester-app-url" className={input} value={appUrl} onChange={(e) => setAppUrl(e.target.value)} placeholder="https://staging.example.com" />
        </div>
        <div>
          <label className={label} htmlFor="tester-origins">Origins allowed to send feedback</label>
          <input id="tester-origins" className={input} value={origins} onChange={(e) => setOrigins(e.target.value)} placeholder="https://staging.example.com, http://localhost:5173" />
        </div>
      </div>
      <div className="flex flex-wrap gap-3 items-end">
        <div className="min-w-[240px] flex-1">
          <label className={label} htmlFor="tester-planner">Cartridge that sorts feedback and plans fixes</label>
          <select id="tester-planner" className={input} value={p.plannerAgentId}
            onChange={(e) => act(() => testerApi.update(project.id, { plannerAgentId: e.target.value }))}>
            <option value="">The project's own cartridge{view.planner ? '' : ' (none running)'}</option>
            {candidates.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </div>
        <button className={quietBtn} disabled={busy} onClick={save}>Save</button>
        <button className={dangerBtn} disabled={busy}
          onClick={() => { if (confirm('Revoke the project key? The Feedback button and every tester link stop taking feedback (what came in is kept). Turning testing on again makes a new key — the script tag and links change.')) void act(() => testerApi.revokeKey(project.id)); }}>
          Revoke key
        </button>
      </div>
    </div>
  );
}

function Reach({ view, busy, act }: { view: TesterView; busy: boolean; act: Act }) {
  const t = view.tunnel;
  const [mode, setMode] = useState<'quick' | 'named'>(t.mode);
  const [name, setName] = useState(t.tunnelName);
  const [host, setHost] = useState(t.hostname);
  const [domain, setDomain] = useState(t.previewDomain ?? '');
  const [token, setToken] = useState('');
  const rotate = async () => {
    if (!confirm('Replace the fleet token? Every other machine and cartridge using the old token is cut off until you give it the new one (NEONCORE_FLEET_TOKEN or ~/.neoncore/token). This Mac\'s token file is updated for you.')) return;
    await act(async () => { const out = await testerApi.rotateToken(); setToken(out.token); return null; });
  };
  return (
    <div className={`${card} space-y-3`}>
      <h4 className="text-[12px] text-gray-400 uppercase tracking-wider">Reaching testers</h4>
      <p className="text-[13px] text-gray-300">
        Links use <code className="text-gray-100">{view.base}</code>
        {t.running ? ' — through the tunnel, so testers anywhere can open them.' : ' — only reachable on this network. Turn the tunnel on for testers elsewhere.'}
      </p>
      <p className="text-[12px] text-gray-500">The tunnel carries only the tester pages and the feedback intake (/api/t/…). The dashboard and the rest of NeonCore stay on this machine.</p>
      {t.tokenIsPlaceholder && (
        <div className="rounded-[10px] border border-amber-400/40 bg-amber-500/10 p-3">
          <p className="text-[13px] text-amber-100">The fleet token is still a placeholder. The tunnel will not turn on until it is replaced.</p>
          <button className={`${quietBtn} mt-2`} disabled={busy} onClick={() => { void rotate(); }}>Rotate fleet token</button>
        </div>
      )}
      {token && (
        <div className="rounded-[10px] border border-emerald-400/40 bg-emerald-500/10 p-3">
          <p className="text-[13px] text-emerald-100">New fleet token — copy it to your other machines now; it is not shown again.</p>
          <div className="flex gap-2 mt-2"><code className="flex-1 text-[12px] break-all text-gray-100">{token}</code><Copy text={token} /></div>
        </div>
      )}
      {!t.cloudflaredInstalled && <p className="text-[13px] text-amber-200">cloudflared is not installed on this Mac: <code>brew install cloudflared</code></p>}
      <div className="flex flex-wrap gap-3 items-end">
        <div>
          <label className={label} htmlFor="tunnel-mode">Tunnel</label>
          <select id="tunnel-mode" className={input} value={mode} onChange={(e) => setMode(e.target.value as 'quick' | 'named')}>
            <option value="quick">Quick — no account, a new random address each start</option>
            <option value="named">Named — your own hostname (set up once with cloudflared)</option>
          </select>
        </div>
        {mode === 'named' && (
          <>
            <div><label className={label} htmlFor="tunnel-name">Tunnel name</label><input id="tunnel-name" className={input} value={name} onChange={(e) => setName(e.target.value)} placeholder="neoncore-testers" /></div>
            <div><label className={label} htmlFor="tunnel-host">Hostname</label><input id="tunnel-host" className={input} value={host} onChange={(e) => setHost(e.target.value)} placeholder="test.example.com" /></div>
            <div><label className={label} htmlFor="tunnel-previews">Preview domain (optional)</label><input id="tunnel-previews" className={input} value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="preview.example.com" title="Previews at <feature>.preview.example.com — route it once: cloudflared tunnel route dns <name> '*.preview.example.com'" /></div>
          </>
        )}
        {t.running
          ? <button className={dangerBtn} disabled={busy} onClick={() => act(() => testerApi.disableTunnel())}>Turn tunnel off</button>
          : <button className={primaryBtn} disabled={busy || t.tokenIsPlaceholder || !t.cloudflaredInstalled}
              onClick={() => act(() => testerApi.enableTunnel({ mode, tunnelName: name, hostname: host, previewDomain: domain }))}>{busy ? 'Starting…' : 'Turn tunnel on'}</button>}
      </div>
      {t.running && t.publicUrl && <p className="text-[13px] text-emerald-200">Live at <code>{t.publicUrl}</code>{t.mode === 'quick' ? ' — it changes when the tunnel restarts; send testers their links again then.' : ''}</p>}
      {t.error && <p className="text-[12px] text-amber-300">{t.error}</p>}
    </div>
  );
}

function HubLink({ view, projectId, busy, act }: { view: TesterView; projectId: string; busy: boolean; act: Act }) {
  const [code, setCode] = useState('');
  if (view.hubLink) {
    return (
      <div className="mt-3 rounded-[10px] border border-emerald-400/30 bg-emerald-500/5 p-3">
        <p className="text-[13px] text-emerald-100">Linked to the hub at <code>{view.hubLink.hubUrl.replace(/\/api\/t\/.*$/, '')}</code> — features finished on this Mac become previews there (their branch is pushed first).</p>
        <button className={`${quietBtn} mt-2`} disabled={busy} onClick={() => act(() => testerApi.unlinkHub(projectId))}>Unlink</button>
      </div>
    );
  }
  return (
    <div className="mt-3">
      <label className={label} htmlFor="hub-code">Link this Mac to the hub — paste the hub code (on the hub: Testers → Previews → Hub code)</label>
      <div className="flex gap-2">
        <input id="hub-code" className={input} value={code} onChange={(e) => setCode(e.target.value)} placeholder="https://…/api/t/…#…" />
        <button className={quietBtn} disabled={busy || !code.trim()} onClick={() => act(async () => { await testerApi.linkHub(projectId, code.trim()); setCode(''); return null; })}>Link</button>
      </div>
    </div>
  );
}

const PREVIEW_TONE: Record<string, string> = { live: 'fixed', starting: 'building', failed: 'needs_info', stopped: 'wont_fix' };

function Previews({ view, busy, act, projectId }: { view: TesterView; busy: boolean; act: Act; projectId: string }) {
  const r = view.project!.recipe;
  const [cmd, setCmd] = useState(r.command);
  const [setup, setSetup] = useState(r.setup);
  const [dir, setDir] = useState(r.dir);
  const [landing, setLanding] = useState(r.path);
  const [backend, setBackend] = useState(r.backendUrl);
  const [branch, setBranch] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const previews = view.previews ?? [];
  const save = () => act(() => testerApi.update(projectId, { recipe: { command: cmd.trim(), setup: setup.trim(), dir: dir.trim(), path: landing.trim(), backendUrl: backend.trim() } }));
  return (
    <div className={`${card} space-y-3`}>
      <h4 className="text-[12px] text-gray-400 uppercase tracking-wider">Previews</h4>
      <p className="text-[13px] text-gray-300">When a feature finishes, this Mac fetches its pushed branch and runs it with its own fresh data, behind a gate only tester links open. Testers see it on their page as “Try it”. It lasts until the feature is built again, or 7 days.</p>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="md:col-span-2">
          <label className={label} htmlFor="pv-cmd">Start command — must listen on <code>$PORT</code>; <code>$NEONCORE_PREVIEW_DATA</code> is its own data folder</label>
          <input id="pv-cmd" className={input} value={cmd} onChange={(e) => setCmd(e.target.value)} placeholder="npm run preview -- --port $PORT" />
        </div>
        <div className="md:col-span-2">
          <label className={label} htmlFor="pv-setup">Seed command (optional, once per build) — fills <code>$NEONCORE_PREVIEW_DATA</code></label>
          <input id="pv-setup" className={input} value={setup} onChange={(e) => setSetup(e.target.value)} placeholder="npm ci && npm run seed" />
        </div>
        <div><label className={label} htmlFor="pv-dir">Folder in the repo (optional)</label><input id="pv-dir" className={input} value={dir} onChange={(e) => setDir(e.target.value)} placeholder="web" /></div>
        <div><label className={label} htmlFor="pv-path">Where testers land</label><input id="pv-path" className={input} value={landing} onChange={(e) => setLanding(e.target.value)} placeholder="/" /></div>
        <div className="md:col-span-2"><label className={label} htmlFor="pv-backend">Hosted backend (optional, given as <code>$BACKEND_URL</code>)</label><input id="pv-backend" className={input} value={backend} onChange={(e) => setBackend(e.target.value)} placeholder="https://api-staging.example.com" /></div>
      </div>
      <button className={quietBtn} disabled={busy} onClick={save}>Save recipe</button>

      {view.hubCode && (
        <div>
          <span className={label}>Hub code — paste it into Testers on your other Macs so their finished features come here</span>
          <div className="flex gap-2 items-start">
            <code className="flex-1 block text-[12px] text-gray-200 bg-black/30 rounded-[10px] px-3 py-2 break-all">{view.hubCode.replace(/#.*/, '#••••••')}</code>
            <Copy text={view.hubCode} />
          </div>
          {!view.tunnel.running && <p className="text-[12px] text-gray-500 mt-1">Without the tunnel the code only works from this network.</p>}
        </div>
      )}

      <div className="flex flex-wrap gap-2 items-end">
        <div className="flex-1 min-w-[220px]"><label className={label} htmlFor="pv-branch">Preview a pushed branch now</label><input id="pv-branch" className={input} value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="feature/gallery-search" /></div>
        <button className={quietBtn} disabled={busy || !branch.trim() || !r.command} onClick={() => act(async () => { await testerApi.startPreview(projectId, branch.trim(), ''); setBranch(''); return null; })}>Start preview</button>
      </div>

      {previews.length === 0 ? <p className="text-[13px] text-gray-500">No previews yet.</p> : (
        <ul className="space-y-2">
          {previews.map((pv: PreviewView) => (
            <li key={pv.id} className="rounded-[10px] border border-white/[0.06] p-3">
              <div className="flex flex-wrap gap-2 items-center justify-between">
                <div className="min-w-0">
                  <strong className="text-[13px] text-gray-100">{pv.featureName}</strong>
                  <span className="text-[12px] text-gray-500"> · {pv.branch || pv.commitSha.slice(0, 8)}{pv.commitSha ? ` @ ${pv.commitSha.slice(0, 8)}` : ''} · from {pv.sourceMachine}</span>
                </div>
                <Pill status={PREVIEW_TONE[pv.status] ?? 'received'} words={pv.status} />
              </div>
              {pv.error && <p className="text-[12px] text-amber-300 mt-1">{pv.error}</p>}
              <div className="flex flex-wrap gap-2 mt-2">
                {pv.status === 'live' && pv.link && <a className={quietBtn} href={pv.link} target="_blank" rel="noreferrer">Open</a>}
                {pv.status === 'live' && pv.link && <Copy text={pv.link} what="Copy link" />}
                <button className={quietBtn} disabled={busy} onClick={() => act(() => testerApi.restartPreview(pv.id, false))}>Restart</button>
                <button className={quietBtn} disabled={busy} onClick={() => { if (confirm('Restart with fresh data? What testers did in this preview is wiped.')) void act(() => testerApi.restartPreview(pv.id, true)); }}>Reset data</button>
                <button className={dangerBtn} disabled={busy} onClick={() => act(() => testerApi.stopPreview(pv.id))}>Stop</button>
                <button className={quietBtn} onClick={() => setOpen(open === pv.id ? null : pv.id)}>{open === pv.id ? 'Hide log' : 'Log'}</button>
              </div>
              {open === pv.id && <pre className="mt-2 max-h-60 overflow-auto text-[11px] text-gray-300 bg-black/30 rounded-[8px] p-2 whitespace-pre-wrap">{pv.log || '(empty)'}</pre>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Testers({ view, busy, act, projectId }: { view: TesterView; busy: boolean; act: Act; projectId: string }) {
  const [name, setName] = useState('');
  const live = (view.testers ?? []).filter((t) => !t.revokedAt);
  return (
    <div className={`${card} space-y-3`}>
      <h4 className="text-[12px] text-gray-400 uppercase tracking-wider">Testers</h4>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void act(() => testerApi.addTester(projectId, name.trim())).then(() => setName('')); }}>
        <input className={input} value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, e.g. Rae at the client" aria-label="Tester name" />
        <button className={primaryBtn} disabled={busy || !name.trim()} type="submit">Add tester</button>
      </form>
      {live.length === 0 ? <p className="text-[13px] text-gray-500">No testers yet. Each one gets a personal link: it opens the app as them, and shows them what became of what they sent.</p> : (
        <ul className="space-y-2">
          {live.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center gap-2">
              <span className="text-[14px] text-gray-100 min-w-[120px]">{t.name}</span>
              <span className="text-[12px] text-gray-500">{t.items} item{t.items === 1 ? '' : 's'}</span>
              <code className="flex-1 min-w-[200px] text-[12px] text-gray-300 break-all">{t.link}</code>
              <Copy text={t.link} what="Copy link" />
              <button className={dangerBtn} disabled={busy} onClick={() => { if (confirm(`Revoke ${t.name}'s link? Their page stops working; what they sent stays.`)) void act(() => testerApi.revokeTester(t.id)); }}>Revoke</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Feedback({ view, busy, act, project }: { view: TesterView; busy: boolean; act: Act; project: Project }) {
  const items = view.items ?? [];
  const groups = view.groups ?? [];
  const names = new Map((view.testers ?? []).map((t) => [t.id, t.name]));
  const ungrouped = items.filter((f) => !f.groupId);
  // Waiting for your decision first — the most confirmed at the top — then the rest.
  const undecided = (g: TesterGroupView) => (g.kind === 'bug' || g.kind === 'change') && g.status === 'open' && !g.pilotId;
  const open = groups.filter((g) => !['fixed', 'wont_fix', 'answered'].includes(g.statusNow))
    .sort((a, b) => Number(undecided(b)) - Number(undecided(a)) || (b.reach?.testers ?? 0) - (a.reach?.testers ?? 0));
  const done = groups.filter((g) => ['fixed', 'wont_fix', 'answered'].includes(g.statusNow));
  return (
    <div className={`${card} space-y-3`}>
      <h4 className="text-[12px] text-gray-400 uppercase tracking-wider">Feedback</h4>
      {items.length === 0 && <p className="text-[13px] text-gray-500">Nothing yet. Feedback appears here as it arrives; a cartridge sorts it, and each bug or change waits for your decision in Needs-you.</p>}
      {ungrouped.length > 0 && (
        <div className="space-y-2">
          <p className="text-[12px] text-gray-400">Being sorted</p>
          {ungrouped.map((f) => <Item key={f.id} f={f} who={names.get(f.testerId) ?? 'Anonymous'} busy={busy} act={act} />)}
        </div>
      )}
      {open.map((g) => <Group key={g.id} g={g} items={items.filter((f) => f.groupId === g.id)} names={names} busy={busy} act={act} project={project} />)}
      {done.length > 0 && (
        <details>
          <summary className="text-[12px] text-gray-400 cursor-pointer">Finished ({done.length})</summary>
          <div className="space-y-2 mt-2">{done.map((g) => <Group key={g.id} g={g} items={items.filter((f) => f.groupId === g.id)} names={names} busy={busy} act={act} project={project} />)}</div>
        </details>
      )}
    </div>
  );
}

const KIND_WORD: Record<string, string> = { bug: 'Bug', change: 'Change', question: 'Question', noise: 'Not actionable' };

/** TREND: one tester or several — and, for one, why (the classifier's word and the other testers' answers). */
export function IssueReach({ g }: { g: TesterGroupView }) {
  const r = g.reach;
  if (!r || g.kind === 'noise') return null;
  const works = r.worksFor ? ` ${r.worksFor} said it works for them.` : '';
  const said = (g.confirmations ?? []).map((c) => `${c.tester}: ${c.verdict === 'same' ? 'sees it too' : 'works for them'}${c.note ? ` — ${c.note}` : ''}`);
  const list = said.length > 0 && <span className="block text-gray-500">{said.join(' · ')}</span>;
  if (r.spread === 'several') {
    return <p className="text-[12px] text-amber-300" data-testid="reach">Confirmed by {r.testers} testers.{works}{g.cause === 'defect' ? ' Looks like a defect.' : ''}{list}</p>;
  }
  const others = r.answered ? ` ${r.othersFine} of ${r.answered} other tester${r.answered === 1 ? '' : 's'} did the same thing without trouble.` : '';
  return (
    <p className="text-[12px] text-gray-400" data-testid="reach">
      One tester so far.{others}{works}
      {g.cause === 'usage' && <> <span className="text-sky-300">Likely how it was used — a learning curve or unclear design</span>{g.causeReason ? `: ${g.causeReason}` : '.'}</>}
      {g.cause === 'defect' && <> Looks like a defect{g.causeReason ? `: ${g.causeReason}` : '.'}</>}
      {g.cause === 'unclear' && g.causeReason && <> Unclear: {g.causeReason}</>}
      {list}
    </p>
  );
}

const SOURCE_WORD = { criteria: 'drafted from the acceptance criteria', cartridge: 'written by the cartridge', owner: 'written by you' } as const;
const KIND_LABEL: Record<QuestionKind, string> = { yes_no: 'yes/no', rating: 'rating', text: 'text' };

/** TEST ROUNDS: each feature that reached the testers — how they test it, what they answer, and how they answered. */
export function TestRounds({ view, busy, act }: { view: TesterView; busy: boolean; act: Act }) {
  const rounds = view.rounds ?? [];
  if (!rounds.length) return null;
  return (
    <div className={`${card} space-y-3`} data-testid="test-rounds">
      <h4 className="text-[12px] text-gray-400 uppercase tracking-wider">Test rounds</h4>
      <p className="text-[12px] text-gray-500">Each feature that reaches the testers comes with steps to try and questions to answer. A "No" becomes feedback; answers are kept per version, so you can see whether a fix worked for everyone.</p>
      {rounds.map((r) => <Round key={r.goalId} r={r} busy={busy} act={act} />)}
    </div>
  );
}

function Round({ r, busy, act }: { r: TesterRoundView; busy: boolean; act: Act }) {
  const [editing, setEditing] = useState(false);
  const [intro, setIntro] = useState(r.brief.intro);
  const [steps, setSteps] = useState(r.brief.steps.join('\n'));
  const [qs, setQs] = useState(r.brief.questions.map((q) => `${q.kind === 'yes_no' ? 'yes/no' : q.kind}: ${q.text}`).join('\n'));
  const save = () => act(() => testerApi.saveBrief(r.goalId, {
    intro, steps: steps.split('\n').map((s) => s.trim()).filter(Boolean),
    questions: qs.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const m = l.match(/^(yes\/no|yes_no|rating|text)\s*:\s*(.+)$/i);
      const kind = (m ? m[1].toLowerCase().replace('yes/no', 'yes_no') : 'yes_no') as QuestionKind;
      return { text: m ? m[2] : l, kind };
    }),
  })).then(() => setEditing(false));
  return (
    <div className="rounded-[12px] border border-white/[0.08] p-3 space-y-2" data-testid="round">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[14px] text-gray-100 font-semibold flex-1 min-w-[160px]">{r.feature}</span>
        <span className="text-[12px] text-gray-500">{r.writing ? 'the cartridge is writing it in plain words…' : SOURCE_WORD[r.brief.source]}</span>
      </div>
      {r.brief.error && <p className="text-[12px] text-amber-300">{r.brief.error}</p>}
      {!editing ? (
        <>
          {r.brief.intro && <p className="text-[13px] text-gray-300">{r.brief.intro}</p>}
          <ol className="list-decimal pl-5 text-[13px] text-gray-300 space-y-0.5">{r.brief.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
          <div className="flex flex-wrap gap-2">
            <button className={quietBtn} disabled={busy} onClick={() => setEditing(true)}>Edit</button>
            <button className={quietBtn} disabled={busy} onClick={() => act(() => testerApi.rewriteBrief(r.goalId))} title="Back to the draft from the criteria; the cartridge writes it again">Write it again</button>
          </div>
        </>
      ) : (
        <div className="space-y-2">
          <input className={`${input} text-[13px]`} value={intro} onChange={(e) => setIntro(e.target.value)} aria-label="Intro" placeholder="What changed, in a user's words" />
          <textarea className={`${input} text-[13px] min-h-[90px]`} value={steps} onChange={(e) => setSteps(e.target.value)} aria-label="Steps, one per line" />
          <textarea className={`${input} text-[13px] min-h-[90px]`} value={qs} onChange={(e) => setQs(e.target.value)} aria-label="Questions, one per line" />
          <p className="text-[11px] text-gray-500">Steps: one per line. Questions: one per line, starting with "yes/no:", "rating:" (1–5) or "text:". At least one yes/no about the outcome.</p>
          <div className="flex gap-2"><button className={primaryBtn} disabled={busy} onClick={save}>Save</button><button className={quietBtn} onClick={() => setEditing(false)}>Cancel</button></div>
        </div>
      )}
      {r.rounds.map((rd) => (
        <div key={rd.deliveryKey} className="border-t border-white/[0.06] pt-2 space-y-1" data-testid="round-answers">
          <p className="text-[12px] text-gray-400">Version {rd.version}{rd.current ? ' (testing now)' : ''} — {rd.testers} tester{rd.testers === 1 ? '' : 's'} answered</p>
          {rd.testers > 0 && rd.questions.map((q) => (
            <div key={q.id} className="text-[12px] text-gray-300">
              <span className="text-gray-500">[{KIND_LABEL[q.kind]}]</span> {q.text}{' '}
              {q.kind === 'yes_no' && <span><span className="text-emerald-300">{q.yes} yes</span> · <span className={q.no ? 'text-rose-300' : ''}>{q.no} no</span> · {q.unsure} not sure</span>}
              {q.kind === 'rating' && q.average !== null && <span>average {q.average} / 5</span>}
              {q.said.length > 0 && (
                <ul className="pl-4 text-gray-400">{q.said.map((s, i) => <li key={i}>{s.tester}: {q.kind === 'yes_no' ? (s.value === 'unsure' ? 'not sure' : s.value) : s.value}{s.note ? ` — ${s.note}` : ''}</li>)}</ul>
              )}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function Group({ g, items, names, busy, act, project }: { g: TesterGroupView; items: TesterItem[]; names: Map<string, string>; busy: boolean; act: Act; project: Project }) {
  const [note, setNote] = useState(g.note);
  const approve = () => act(() => api.approveGoalPilot(g.pilotId));
  return (
    <div className="rounded-[12px] border border-white/[0.08] p-3 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] text-gray-400 uppercase tracking-wider">{KIND_WORD[g.kind] ?? g.kind}</span>
        <span className="text-[14px] text-gray-100 font-semibold flex-1 min-w-[160px]">{g.title}</span>
        <span className="text-[12px] text-gray-500">{g.count} report{g.count === 1 ? '' : 's'}</span>
        <Pill status={g.statusNow} words={g.statusWords} />
      </div>
      <IssueReach g={g} />
      {g.statusNow === 'to_check' && g.checks && (
        <p className="text-[12px] text-gray-400" data-testid="checks">
          Testers checking the fix: <span className="text-emerald-300">{g.checks.confirmed} say it works</span> · <span className={g.checks.stillBroken ? 'text-rose-300' : ''}>{g.checks.stillBroken} still broken</span> · {g.checks.waiting} not checked yet
          {g.checks.stillBroken > 0 && ' — still broken after the fix limit: open the feature and decide.'}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {g.goalId && <a className={quietBtn + ' inline-flex items-center'} href={projectHash(project.id, g.goalId)}>Open the feature</a>}
        {g.pilotPhase === 'proposed' && <button className={primaryBtn} disabled={busy} onClick={approve} title="Accept the plan as proposed and start building it in the project's repos">Approve &amp; build</button>}
        {(g.kind === 'bug' || g.kind === 'change') && !g.pilotId && g.status === 'open' && (
          <>
            <span className="text-[12px] text-amber-300 self-center" data-testid="decide">Your decision:</span>
            <button className={quietBtn} disabled={busy} onClick={() => act(() => testerApi.plan(g.id, 'bug'))}>Plan a bug fix</button>
            <button className={quietBtn} disabled={busy} onClick={() => act(() => testerApi.plan(g.id, 'change'))}>Plan a change</button>
            <button className={quietBtn} disabled={busy || !note.trim()} title={note.trim() ? 'Not a bug: the tester is sent your how-to as the answer' : 'Write how to use it in the box below first'} onClick={() => act(() => testerApi.close(g.id, 'learning', note))}>It's a learning issue</button>
          </>
        )}
        {(g.kind === 'question' || g.kind === 'noise' || g.status === 'wont_fix') && !g.pilotId && (
          <>
            <button className={quietBtn} disabled={busy} onClick={() => act(() => testerApi.plan(g.id, 'bug'))}>Plan as a bug fix</button>
            <button className={quietBtn} disabled={busy} onClick={() => act(() => testerApi.plan(g.id, 'change'))}>Plan as a change</button>
          </>
        )}
        {g.status === 'open' && !SETTLED.includes(g.statusNow) && (
          <>
            {g.kind === 'question' && <button className={quietBtn} disabled={busy} onClick={() => act(() => testerApi.close(g.id, 'closed', note))}>Close as answered</button>}
            <button className={quietBtn} disabled={busy} onClick={() => act(() => testerApi.close(g.id, 'wont_fix', note))}>Won't fix</button>
          </>
        )}
        {g.status !== 'open' && <button className={quietBtn} disabled={busy} onClick={() => act(() => testerApi.close(g.id, 'open', ''))}>Reopen</button>}
      </div>
      {g.status === 'open' && !SETTLED.includes(g.statusNow) && (
        <input className={`${input} text-[13px]`} value={note} onChange={(e) => setNote(e.target.value)} placeholder="How to use it (for a learning issue), or what testers are told with Won't fix / Answered" aria-label="Note for testers" />
      )}
      {g.note && g.status !== 'open' && <p className="text-[12px] text-gray-400">Testers were told: {g.note}</p>}
      <div className="space-y-2">{items.map((f) => <Item key={f.id} f={f} who={names.get(f.testerId) ?? 'Anonymous'} busy={busy} act={act} />)}</div>
    </div>
  );
}

function Item({ f, who, busy, act }: { f: TesterItem; who: string; busy: boolean; act: Act }) {
  const [msg, setMsg] = useState('');
  return (
    <div className="rounded-[10px] bg-black/20 p-3 space-y-1.5">
      <div className="flex flex-wrap items-center gap-2 text-[12px] text-gray-400">
        <span className="text-gray-200">{who}</span>
        <span>{new Date(f.createdAt).toLocaleString()}</span>
        {f.build && <span>build {f.build}</span>}
        {f.state === 'classifying' && <span className="text-[#C9C2FF]">sorting…</span>}
        <span className="flex-1" />
        <Pill status={f.status} words={f.statusWords} />
      </div>
      <p className="text-[13px] text-gray-100 whitespace-pre-wrap break-words">{f.note}</p>
      {f.url && <p className="text-[12px] text-gray-500 break-all">{f.url}</p>}
      {f.hasScreenshot && (
        <a href={testerApi.screenshotUrl(f.id)} target="_blank" rel="noreferrer" className="inline-block">
          <img src={testerApi.screenshotUrl(f.id)} alt={`Screenshot from ${who}`} className="max-h-40 rounded-[8px] border border-white/10" loading="lazy" />
        </a>
      )}
      {f.console.length > 0 && (
        <details><summary className="text-[12px] text-gray-400 cursor-pointer">{f.console.length} console error{f.console.length === 1 ? '' : 's'} / failed request{f.console.length === 1 ? '' : 's'}</summary>
          <ul className="text-[11px] text-gray-400 font-mono mt-1 space-y-0.5">{f.console.map((c, i) => <li key={i} className="break-all">[{c.kind}] {c.text}</li>)}</ul>
        </details>
      )}
      {f.classification?.reason && <p className="text-[12px] text-gray-500">Sorted as {KIND_WORD[f.classification.kind] ?? f.classification.kind}: {f.classification.reason}</p>}
      {f.state === 'failed' && (
        <div className="flex items-center gap-2">
          <span className="text-[12px] text-amber-300">Could not be sorted: {f.error}</span>
          <button className={quietBtn} disabled={busy} onClick={() => act(() => testerApi.retry(f.id))}>Retry</button>
        </div>
      )}
      {f.messages.map((m) => (
        <p key={m.id} className={`text-[12px] border-l-2 pl-2 ${m.author === 'owner' ? 'border-amber-400/60 text-amber-100' : 'border-white/20 text-gray-200'}`}>
          {m.author === 'owner' ? 'You' : who}: {m.text}
        </p>
      ))}
      {f.testerId && !['fixed', 'wont_fix', 'answered'].includes(f.status) && (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (msg.trim()) void act(() => testerApi.message(f.id, msg.trim())).then(() => setMsg('')); }}>
          <input className={`${input} text-[13px]`} value={msg} onChange={(e) => setMsg(e.target.value)} placeholder={`Ask ${who} for more, or answer them`} aria-label={`Message to ${who}`} />
          <button className={quietBtn} disabled={busy || !msg.trim()} type="submit">Send</button>
        </form>
      )}
      {f.groupId && <button className="text-[11px] text-gray-500 hover:text-gray-300" disabled={busy} onClick={() => act(() => testerApi.regroup(f.id, null))}>Not the same problem — give it its own group</button>}
    </div>
  );
}
