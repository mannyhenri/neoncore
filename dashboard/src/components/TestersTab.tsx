/**
 * TESTERS — a project's tester loop (server lib/tester/*).
 *
 * FOUR TABS (2026-12-19: one page of seven sections "gets quickly too busy"):
 *   Features in testing   what is running (the standing app first), each feature's round, builds made
 *   Feedback              what came in, and your decisions
 *   Testers               who, their links, where they are
 *   Setup                 everything set once: the start recipe and "Use the app", build settings,
 *                         the tunnel, the script tag
 * Previews and Builds take `part` ('list' | 'settings') to draw one half; without it, both.
 *
 * The sections:
 *
 *   Previews   each finished feature, running on THIS Mac (the project's hub) behind a gate, with its
 *              own data: the step its build is on, and once live who is testing it. Its recipe, the
 *              hub code (other Macs send their features here) and "preview a branch" are folded
 *   Rounds     how each feature is tested, and how the testers answered per version
 *   Feedback   what came in, grouped; each bug or change group is a feature plan — approve it with
 *              one tap, or say won't fix; questions get an answer; any item can be asked for more
 *   Testers    a personal link per person, their items, and where they are now
 *   Builds     each finished feature built ON THIS MAC (no CI) for desktop, Android, TestFlight and
 *              phones testers use in their browser (lib/tester/builds.ts, sims.ts); settings folded
 *   Reach      (folded) the tunnel that lets testers outside this network in (only /api/t/* goes
 *              through), and the fleet token it insists is not a placeholder
 *   Setup      (folded) the one <script> tag the app needs; the app's address and allowed origins;
 *              the cartridge that sorts feedback and plans fixes
 */
import { useCallback, useEffect, useState } from 'react';
import type { Agent, Project } from '../types';
import { api } from '../lib/api';
import { testerApi, type TesterRoundView, type QuestionKind, type TesterView, type TesterGroupView, type TesterItem, type PreviewView, type PreviewStage, type ReleaseView, type BuildSettings, type TargetRunView, type PhoneSessionView, type BuildTools } from '../lib/testerApi';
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

/** Something set once: folded away under its name and a word on how it stands. */
function Fold({ title, hint, warn, open = false, testid, children }: { title: string; hint?: string; warn?: boolean; open?: boolean; testid?: string; children: React.ReactNode }) {
  const [isOpen, setIsOpen] = useState(open);
  useEffect(() => { if (open) setIsOpen(true); }, [open]);
  return (
    <details className={card} open={isOpen} onToggle={(e) => setIsOpen((e.currentTarget as HTMLDetailsElement).open)} data-testid={testid}>
      <summary className="cursor-pointer text-[12px] text-gray-400 uppercase tracking-wider">
        {title}{hint && <span className={`normal-case tracking-normal ml-2 ${warn ? 'text-amber-300' : 'text-gray-500'}`}>{hint}</span>}
      </summary>
      <div className="space-y-3 mt-3">{children}</div>
    </details>
  );
}

/** "just now", "5 min ago", "2 h ago", then the date. */
function ago(iso: string, now = Date.now()): string {
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  if (ms < 60_000) return 'just now';
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} min ago`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)} h ago`;
  return new Date(iso).toLocaleDateString();
}
/** How long something has been going: "42s", "3m 05s". */
function elapsed(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  if (!Number.isFinite(s)) return '';
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

function Copy({ text, what = 'Copy' }: { text: string; what?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className={quietBtn} onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }); }}>
      {done ? 'Copied' : what}
    </button>
  );
}

type TabKey = 'features' | 'feedback' | 'testers' | 'setup';
const TABS: { key: TabKey; label: string; hint: string }[] = [
  { key: 'features', label: 'Features in testing', hint: 'What is running for testers, how each feature is tested, and how they answered' },
  { key: 'feedback', label: 'Feedback', hint: 'What testers sent, grouped — and what waits for your decision' },
  { key: 'testers', label: 'Testers', hint: 'Each person, their link, and where they are now' },
  { key: 'setup', label: 'Setup', hint: 'Set once: how the app is started, "Use the app", builds, the tunnel, the script tag' },
];

export function TestersTab({ project, agents }: { project: Project; agents: Agent[] }) {
  const [view, setView] = useState<TesterView | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<TabKey | null>(null);

  const load = useCallback(async () => {
    try { setView(await testerApi.view(project.id)); setError(''); } catch (e) { setError(errorText(e)); }
  }, [project.id]);
  // A build is watched closely; the rest of the time a look every 15 s is enough.
  const building = !!view?.previews?.some((p) => p.status === 'starting');
  useEffect(() => { void load(); const t = setInterval(() => { void load(); }, building ? 3_000 : 15_000); return () => clearInterval(t); }, [load, building]);

  const act = async (fn: () => Promise<TesterView | unknown>) => {
    setBusy(true); setError('');
    try { const out = await fn(); if (out && typeof out === 'object' && 'enabled' in (out as object)) setView(out as TesterView); else await load(); }
    catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };

  if (!view) return <div className={card}><p className="text-[13px] text-gray-400">{error || 'Loading…'}</p></div>;
  // Nothing can run without the start command: a project that has none opens on Setup.
  const shown: TabKey = tab ?? (view.project?.recipe.command ? 'features' : 'setup');
  const undecided = (view.groups ?? []).filter((g) => (g.kind === 'bug' || g.kind === 'change') && g.status === 'open' && !g.pilotId).length;
  const badge: Record<TabKey, number> = { features: (view.previews ?? []).filter((p) => p.status === 'live' && !p.standing).length, feedback: undecided, testers: (view.testers ?? []).filter((t) => !t.revokedAt).length, setup: 0 };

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
          <div role="tablist" aria-label="Testers views" className="flex items-center gap-1 p-1 rounded-xl bg-gl-surface/70 border border-white/[0.08] overflow-x-auto w-fit max-w-full">
            {TABS.map((t) => (
              <button key={t.key} role="tab" aria-selected={shown === t.key} title={t.hint} onClick={() => setTab(t.key)} data-testid={`testers-tab-${t.key}`}
                className={`h-9 px-4 rounded-lg text-[13px] font-semibold whitespace-nowrap transition-colors ${shown === t.key ? 'bg-neon-500/20 text-neon-50 shadow-[inset_0_0_0_1px_rgba(90,174,255,0.6)]' : 'text-gray-400 hover:text-gray-200'}`}>
                {t.label}
                {badge[t.key] ? <span className={`ml-1.5 rounded-full px-1.5 text-[11px] ${t.key === 'feedback' ? 'bg-ember-500 text-ink' : 'bg-neon-500 text-ink'}`}>{badge[t.key]}</span> : null}
              </button>
            ))}
          </div>
          {shown === 'features' && (
            <>
              {!view.project.recipe.command && <p className="text-[13px] text-amber-300">No start command yet: nothing can run for testers. Set it under <button type="button" className="underline" onClick={() => setTab('setup')}>Setup</button>.</p>}
              <Previews view={view} busy={busy} act={act} projectId={project.id} part="list" />
              <EpicHolds view={view} busy={busy} act={act} />
              <TestRounds view={view} busy={busy} act={act} />
              <Builds view={view} busy={busy} act={act} projectId={project.id} part="list" />
            </>
          )}
          {shown === 'feedback' && <Feedback view={view} busy={busy} act={act} project={project} />}
          {shown === 'testers' && <Testers view={view} busy={busy} act={act} projectId={project.id} />}
          {shown === 'setup' && (
            <>
              <Previews view={view} busy={busy} act={act} projectId={project.id} part="settings" />
              <Builds view={view} busy={busy} act={act} projectId={project.id} part="settings" />
              <Reach view={view} busy={busy} act={act} />
              <Setup view={view} agents={agents} project={project} busy={busy} act={act} />
            </>
          )}
        </>
      )}
    </div>
  );
}

type Act = (fn: () => Promise<TesterView | unknown>) => Promise<void>;
/** Previews and Builds: only what is happening ('list'), or only what is set once ('settings'). */
type Part = 'list' | 'settings';

const RELEASE_TONE: Record<ReleaseView['status'], string> = { queued: 'received', building: 'building', ready: 'fixed', failed: 'needs_info' };
const TARGET_LABEL: Record<TargetRunView['target'], string> = { mac: 'Mac', windows: 'Windows', android: 'Android', ios: 'iPhone → TestFlight', 'ios-sim': 'iPhone simulator' };
const OFF: BuildSettings = {
  baseVersion: '',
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
 *
 * Only what the hub cannot work out is asked for (server: lib/tester/build-detect.ts finds the
 * version, the app folders, the signing identity and the Android device), and a platform is offered
 * only when the project's repo holds that kind of app — so a web app sees two checkboxes.
 */
export function Builds({ view, busy, act, projectId, part }: { view: TesterView; busy: boolean; act: Act; projectId: string; part?: Part }) {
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
  // What the project's repo holds. Unknown (no repo on this Mac) → offer everything; a platform already on is never hidden.
  const d = view.detected ?? null;
  const offer = { desktop: !d || d.tauriDir !== null || saved.desktop.enabled, android: !d || d.androidDir !== null || saved.android.enabled, ios: !d || d.iosDir !== null || saved.ios.enabled };
  const builds = offer.desktop || offer.android || offer.ios;
  const simCommand = !d || d.iosDir !== null || !!saved.sims.iosCommand;
  const avds = tools?.android.avds ?? [];
  const version = saved.baseVersion || d?.version || '0.1.0';
  const sec = <K extends keyof Omit<BuildSettings, 'baseVersion'>>(k: K, patch: Partial<BuildSettings[K]>) => setB((x) => ({ ...x, [k]: { ...x[k], ...patch } }));
  const save = () => act(() => testerApi.update(projectId, { builds: b }));
  const openPhones = phones.filter((p) => p.status === 'starting' || p.status === 'live');

  // Among what is happening, builds are listed only when there are some: the rest is settings.
  if (part === 'list' && !releases.length && !openPhones.length) return null;
  return (
    <div className={`${card} space-y-4`} data-testid="builds">
      <h4 className="text-[12px] text-gray-400 uppercase tracking-wider">Builds &amp; phones</h4>
      {part === 'list' ? null : builds
        ? <p className="text-[13px] text-gray-300">Optional — previews already run on this Mac with nothing to install. Turn a platform on and, when a feature finishes, <strong>this Mac</strong> also builds its pushed branch — no CI, nothing billed — as version <code>{version}-tester.N</code>. The version, the app folders and the signing identity are found for you.</p>
        : <p className="text-[13px] text-gray-300">This project is a web app: there is nothing to build and testers have nothing to install — they open its previews in their browser. Optionally, let them try a preview on a phone too:</p>}

      {!view.tunnel.running && anything && <p className="text-[12px] text-amber-300">The tunnel is off: testers outside this network cannot download, update or use phones. Turn it on under Setup → Reaching testers.</p>}

      {part !== 'settings' && releases.length > 0 && (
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

      {part !== 'settings' && openPhones.length > 0 && (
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
      {part !== 'list' && <details className={part ? '' : 'border-t border-white/[0.06] pt-3'} open={part === 'settings' && anything ? true : undefined} data-testid="build-settings">
        <summary className="text-[12px] text-gray-400 cursor-pointer">Build settings <span className="text-gray-500">— {anything ? 'platforms, phones, build a branch by hand' : 'nothing is on: previews need none of it'}</span></summary>
        <div className="space-y-4 mt-3">
        <fieldset className="space-y-2">
          {offer.desktop && <Check text="Desktop app (Tauri)" on={b.desktop.enabled} set={(v) => sec('desktop', { enabled: v })} />}
          {offer.desktop && b.desktop.enabled && (
            <div className="grid gap-3 md:grid-cols-2 pl-6">
              <div className="md:col-span-2"><Check text="Also a Windows installer, cross-compiled here (experimental — needs cargo-xwin, nsis, llvm)" on={b.desktop.windows} set={(v) => sec('desktop', { windows: v })} /></div>
              <Field id="bd-key" text="Updater signing key — its path on this Mac (optional: lets the app update itself)" value={b.desktop.signingKeyPath} set={(v) => sec('desktop', { signingKeyPath: v })} ph="~/.tauri/testers.key" />
              <Field id="bd-pub" text="Updater public key (the .pub text)" value={b.desktop.updaterPubkey} set={(v) => sec('desktop', { updaterPubkey: v })} ph="dW50cnVzdGVk…" />
            </div>
          )}
          {offer.android && <Check text="Android (.apk testers download)" on={b.android.enabled} set={(v) => sec('android', { enabled: v })} />}
          {offer.android && b.android.enabled && (
            <div className="grid gap-3 md:grid-cols-2 pl-6">
              <Field id="bd-and-cmd" text="Build command — leave the .apk in $NEONCORE_OUT" value={b.android.command} set={(v) => sec('android', { command: v })} ph="./gradlew assembleRelease -PversionCode=$NEONCORE_BUILD_NUMBER && cp app/build/outputs/apk/release/*.apk $NEONCORE_OUT/" wide />
            </div>
          )}
          {offer.ios && <Check text="iPhone → TestFlight" on={b.ios.enabled} set={(v) => sec('ios', { enabled: v })} />}
          {offer.ios && b.ios.enabled && (
            <div className="grid gap-3 md:grid-cols-2 pl-6">
              <Field id="bd-ios-cmd" text="Build command — leave a signed .ipa in $NEONCORE_OUT" value={b.ios.command} set={(v) => sec('ios', { command: v })} ph="xcodebuild archive … CURRENT_PROJECT_VERSION=$NEONCORE_BUILD_NUMBER && xcodebuild -exportArchive … -exportPath $NEONCORE_OUT" wide />
              <Field id="bd-ios-link" text="TestFlight public link" value={b.ios.testflightLink} set={(v) => sec('ios', { testflightLink: v })} ph="https://testflight.apple.com/join/…" wide />
              <Field id="bd-ios-key" text="App Store Connect key id (the .p8 stays in ~/.appstoreconnect/private_keys)" value={b.ios.apiKeyId} set={(v) => sec('ios', { apiKeyId: v })} ph="2X9R4HXF34" />
              <Field id="bd-ios-iss" text="Issuer id" value={b.ios.apiIssuer} set={(v) => sec('ios', { apiIssuer: v })} ph="69a6de70-…" />
            </div>
          )}
          <Check text="iPhone simulator in the browser" on={b.sims.ios} set={(v) => sec('sims', { ios: v })} />
          {b.sims.ios && simCommand && (
            <div className="grid gap-3 md:grid-cols-2 pl-6">
              <Field id="bd-sim-cmd" text="Simulator build command — leave the .app in $NEONCORE_OUT" value={b.sims.iosCommand} set={(v) => sec('sims', { iosCommand: v })} ph="xcodebuild -scheme App -sdk iphonesimulator -derivedDataPath build && cp -R build/Build/Products/Debug-iphonesimulator/App.app $NEONCORE_OUT/" wide />
            </div>
          )}
          <Check text="Android emulator in the browser" on={b.sims.android} set={(v) => sec('sims', { android: v })} />
          {b.sims.android && avds.length > 1 && (
            <div className="grid gap-3 md:grid-cols-2 pl-6">
              <div><label className={label} htmlFor="bd-avd">Android device</label>
                <select id="bd-avd" className={input} value={b.sims.androidAvd || avds[0]} onChange={(e) => sec('sims', { androidAvd: e.target.value })}>
                  {avds.map((a) => <option key={a} value={a}>{a}</option>)}
                </select></div>
            </div>
          )}
          {(b.sims.ios || b.sims.android) && (
            <p className="pl-6 text-[12px] text-gray-400">Testers get <em>Try on an iPhone / Android</em> on every preview — it opens in the phone's browser on this Mac; nothing to build or install.{builds ? ' A native app runs its newest simulator build or .apk instead.' : ''}</p>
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
        {anything && (
          <div className="flex flex-wrap gap-2 items-end border-t border-white/[0.06] pt-3">
            <div className="flex-1 min-w-[220px]"><label className={label} htmlFor="bd-branch">Build a pushed branch now</label><input id="bd-branch" className={input} value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="feature/export-pdf" /></div>
            <button className={quietBtn} disabled={busy || !branch.trim()} onClick={() => act(async () => { const r = await testerApi.buildNow(projectId, branch.trim()); setBranch(''); setReleases((rs) => [r, ...rs]); return null; })}>Build</button>
          </div>
        )}
        </div>
      </details>}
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
    <Fold title="Feedback button" testid="setup" hint="the Feedback button's script tag, the app's address, the cartridge that sorts feedback">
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
    </Fold>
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
    <Fold title="Reaching testers" testid="reach-settings" open={t.tokenIsPlaceholder} warn={!t.running}
      hint={t.running ? `tunnel on${t.publicUrl ? ` · ${t.publicUrl}` : ''}` : 'tunnel off — links open on this network only'}>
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
    </Fold>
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
const PREVIEW_STEPS: PreviewStage[] = ['code', 'install', 'seed', 'start', 'address', 'live'];
/** A step's short name, and what is going on while a build is on it. */
const STEP_WORDS: Record<PreviewStage, [string, string]> = {
  code: ['Code', 'Getting the code'], install: ['Install', 'Installing dependencies'], seed: ['Seed data', 'Seeding its data'],
  start: ['Start', 'Starting the app'], address: ['Address', 'Getting an address'], live: ['Live', 'Live'],
};
const STEP_TONE = {
  done: 'text-emerald-200 border-emerald-400/40', now: 'text-sky-200 border-sky-400/60 bg-sky-400/10 animate-pulse',
  failed: 'text-amber-200 border-amber-400/60 bg-amber-400/10', todo: 'text-gray-500 border-white/10',
} as const;

/** Where a preview's build is: its steps, the one it is on (or failed at), and the newest lines of its output. */
function PreviewProgress({ pv, seeded }: { pv: PreviewView; seeded: boolean }) {
  const steps = PREVIEW_STEPS.filter((s) => s !== 'seed' || seeded || pv.stage === 'seed');
  const at = pv.stage ? steps.indexOf(pv.stage) : -1;
  const failed = pv.status === 'failed';
  const output = pv.log.trim().split('\n').slice(-8).join('\n');
  return (
    <div className="mt-2 space-y-2" data-testid="preview-progress">
      <ol className="flex flex-wrap items-center gap-1.5 text-[11px]">
        {steps.map((s, i) => {
          const state = i < at ? 'done' : i > at ? 'todo' : failed ? 'failed' : 'now';
          return <li key={s} data-step={s} data-state={state} className={`px-2 py-0.5 rounded-full border ${STEP_TONE[state]}`}>{state === 'done' ? '✓ ' : ''}{STEP_WORDS[s][0]}</li>;
        })}
      </ol>
      {failed
        ? <p className="text-[13px] text-amber-200">{pv.stage ? `Failed at: ${STEP_WORDS[pv.stage][1].toLowerCase()}. ` : ''}{pv.error}</p>
        : pv.stage && <p className="text-[13px] text-sky-200">{STEP_WORDS[pv.stage][1]}… <span className="text-gray-400">{pv.stageAt ? `${elapsed(pv.stageAt)} on this step · ` : ''}started {ago(pv.createdAt)}</span></p>}
      {output && <pre className="max-h-40 overflow-auto text-[11px] text-gray-300 bg-black/30 rounded-[8px] p-2 whitespace-pre-wrap" data-testid="preview-output">{output}</pre>}
    </div>
  );
}

/** A live preview: who is in it now, who opened it earlier, who has not, and how many answered its questions. */
function PreviewTesting({ pv, view }: { pv: PreviewView; view: TesterView }) {
  const seen = pv.testing ?? [];
  const now = seen.filter((t) => t.active);
  const earlier = seen.filter((t) => !t.active);
  const everyone = (view.testers ?? []).filter((t) => !t.revokedAt);
  const notYet = everyone.filter((t) => !seen.some((s) => s.testerId === t.id));
  const round = (view.rounds ?? []).find((r) => r.goalId && r.goalId === pv.featureGoalId)?.rounds.find((rd) => rd.current);
  return (
    <div className="mt-2 text-[13px] space-y-0.5" data-testid="preview-testing">
      {seen.length === 0
        ? <p className="text-gray-400">Nobody has opened it yet.</p>
        : <p className={now.length ? 'text-emerald-200' : 'text-gray-300'}><strong>{now.length} testing now</strong>{now.length > 0 && `: ${now.map((t) => t.name).join(', ')}`}</p>}
      {earlier.length > 0 && <p className="text-[12px] text-gray-400">Opened it earlier: {earlier.map((t) => `${t.name} (${ago(t.lastSeen)})`).join(', ')}</p>}
      {everyone.length > 0 && notYet.length > 0 && <p className="text-[12px] text-gray-500">Not opened yet: {notYet.map((t) => t.name).join(', ')}</p>}
      {round && everyone.length > 0 && <p className="text-[12px] text-gray-400">{round.testers} of {everyone.length} answered its questions — see Test rounds below.</p>}
    </div>
  );
}

export function Previews({ view, busy, act, projectId, part }: { view: TesterView; busy: boolean; act: Act; projectId: string; part?: Part }) {
  const r = view.project!.recipe;
  const [cmd, setCmd] = useState(r.command);
  const [setup, setSetup] = useState(r.setup);
  const [dir, setDir] = useState(r.dir);
  const [landing, setLanding] = useState(r.path);
  const [backend, setBackend] = useState(r.backendUrl);
  const [branch, setBranch] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  // The standing app ("Use the app") leads: it is the one that is always there.
  const previews = [...(view.previews ?? [])].sort((a, b) => Number(!!b.standing) - Number(!!a.standing));
  const current = previews.filter((p) => p.status !== 'stopped');
  const stopped = previews.filter((p) => p.status === 'stopped');
  const count = (s: PreviewView['status']) => current.filter((p) => p.status === s).length;
  const testingNow = new Set(current.filter((p) => p.status === 'live').flatMap((p) => (p.testing ?? []).filter((t) => t.active).map((t) => t.testerId))).size;
  const save = () => act(() => testerApi.update(projectId, { recipe: { command: cmd.trim(), setup: setup.trim(), dir: dir.trim(), path: landing.trim(), backendUrl: backend.trim() } }));

  // A feature of an epic the testers do not have yet has no preview of its own (server lib/tester/previews.ts).
  const heldIds = new Set((view.epicHolds ?? []).flatMap((h) => h.features.map((f) => f.id)));
  const isHeld = (pv: PreviewView) => pv.status === 'stopped' && !pv.standing && !!pv.error && heldIds.has(pv.featureGoalId);
  const row = (pv: PreviewView) => (
    <li key={pv.id} className="rounded-[10px] border border-white/[0.06] p-3" data-testid="preview">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <div className="min-w-0">
          <strong className="text-[14px] text-gray-100">{pv.featureName}</strong>
          {pv.standing && <span className="ml-2 rounded-full border border-neon-500/50 px-2 py-0.5 text-[11px] text-neon-50">Use the app</span>}
          <span className="text-[12px] text-gray-500"> · {pv.branch || pv.commitSha.slice(0, 8)}{pv.commitSha ? ` @ ${pv.commitSha.slice(0, 8)}` : ''} · from {pv.sourceMachine}{pv.status === 'live' && pv.stageAt ? ` · live since ${new Date(pv.stageAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}</span>
        </div>
        <Pill status={PREVIEW_TONE[pv.status] ?? 'received'} words={pv.status === 'starting' ? 'building' : pv.status} />
      </div>
      {(pv.status === 'starting' || pv.status === 'failed') && <PreviewProgress pv={pv} seeded={!!r.setup} />}
      {pv.status === 'live' && <PreviewTesting pv={pv} view={view} />}
      {pv.status === 'live' && pv.error && <p className="text-[12px] text-amber-300 mt-1">{pv.error}</p>}
      {isHeld(pv) && <p className="text-[12px] text-gray-400 mt-1" data-testid="preview-held">{pv.error}</p>}
      <div className="flex flex-wrap gap-2 mt-2">
        {pv.status === 'live' && pv.link && <a className={`${quietBtn} inline-flex items-center`} href={pv.link} target="_blank" rel="noreferrer">Open</a>}
        {pv.status === 'live' && pv.link && <Copy text={pv.link} what="Copy link" />}
        {!isHeld(pv) && <button className={quietBtn} disabled={busy} onClick={() => act(() => testerApi.restartPreview(pv.id, false))}>{pv.status === 'failed' ? 'Try again' : pv.status === 'stopped' ? 'Start again' : 'Restart'}</button>}
        {pv.status === 'live' && <button className={quietBtn} disabled={busy} onClick={() => { if (confirm('Restart with fresh data? What testers did in this preview is wiped.')) void act(() => testerApi.restartPreview(pv.id, true)); }}>Reset data</button>}
        {pv.status !== 'stopped' && <button className={dangerBtn} disabled={busy} onClick={() => act(() => testerApi.stopPreview(pv.id))}>Stop</button>}
        {pv.status !== 'starting' && pv.status !== 'failed' && <button className={quietBtn} onClick={() => setOpen(open === pv.id ? null : pv.id)}>{open === pv.id ? 'Hide log' : 'Log'}</button>}
      </div>
      {open === pv.id && pv.status !== 'starting' && pv.status !== 'failed' && <pre className="mt-2 max-h-60 overflow-auto text-[11px] text-gray-300 bg-black/30 rounded-[8px] p-2 whitespace-pre-wrap">{pv.log || '(empty)'}</pre>}
    </li>
  );

  return (
    <div className={`${card} space-y-3`} data-testid={part === 'settings' ? 'previews-setup' : 'previews'}>
      {part === 'settings' ? <h4 className="text-[12px] text-gray-400 uppercase tracking-wider">How the app is started</h4> : <>
      <div className="flex flex-wrap items-baseline gap-2">
        <h4 className="text-[12px] text-gray-400 uppercase tracking-wider">{part ? 'Running for testers' : 'Previews'}</h4>
        {current.length > 0 && (
          <span className="text-[12px] text-gray-300" data-testid="previews-now">
            {[count('live') && `${count('live')} live`, count('starting') && `${count('starting')} building`, count('failed') && `${count('failed')} failed`, `${testingNow} testing now`].filter(Boolean).join(' · ')}
          </span>
        )}
      </div>
      {!view.tunnel.running && current.length > 0 && <p className="text-[12px] text-amber-300">The tunnel is off: these open on this network only. Turn it on under Setup → Reaching testers.</p>}

      {current.length === 0
        ? <p className="text-[13px] text-gray-500">No previews yet. When a feature passes QA, this Mac runs it here with its own fresh data and testers get “Try it” on their page; its build shows up here step by step.</p>
        : <ul className="space-y-2">{current.map(row)}</ul>}

      {stopped.length > 0 && (
        <details data-testid="previews-stopped">
          <summary className="text-[12px] text-gray-400 cursor-pointer">Stopped ({stopped.length})</summary>
          <ul className="space-y-2 mt-2">{stopped.map(row)}</ul>
        </details>
      )}
      </>}

      {part !== 'list' && <details className={part ? '' : 'border-t border-white/[0.06] pt-3'} open={part === 'settings' || !r.command} data-testid="preview-settings">
        <summary className="text-[12px] text-gray-400 cursor-pointer">Preview settings <span className={r.command ? 'text-gray-500' : 'text-amber-300'}>{r.command ? '— how the app is started, the hub code, preview a branch by hand' : '— set the start command: without it no preview can run'}</span></summary>
        <div className="space-y-3 mt-3">
          <p className="text-[12px] text-gray-500">A preview is a feature's code in its own folder on this Mac, with its own fresh data, behind a gate only tester links open. It lasts until the feature is built again, or 7 days.</p>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="md:col-span-2">
              <label className={label} htmlFor="pv-cmd">Start command — must listen on <code>$PORT</code>; <code>$NEONCORE_PREVIEW_DATA</code> is its own data folder</label>
              <input id="pv-cmd" className={input} value={cmd} onChange={(e) => setCmd(e.target.value)} placeholder="npm run preview -- --port $PORT" />
            </div>
            <div className="md:col-span-2">
              <label className={label} htmlFor="pv-setup">Seed command (optional, once per build) — fills <code>$NEONCORE_PREVIEW_DATA</code></label>
              <input id="pv-setup" className={input} value={setup} onChange={(e) => setSetup(e.target.value)} placeholder="npm run seed" />
            </div>
            <div><label className={label} htmlFor="pv-dir">Folder in the repo (optional)</label><input id="pv-dir" className={input} value={dir} onChange={(e) => setDir(e.target.value)} placeholder="web" /></div>
            <div><label className={label} htmlFor="pv-path">Where testers land</label><input id="pv-path" className={input} value={landing} onChange={(e) => setLanding(e.target.value)} placeholder="/" /></div>
            <div className="md:col-span-2"><label className={label} htmlFor="pv-backend">Hosted backend (optional, given as <code>$BACKEND_URL</code>)</label><input id="pv-backend" className={input} value={backend} onChange={(e) => setBackend(e.target.value)} placeholder="https://api-staging.example.com" /></div>
          </div>
          <button className={quietBtn} disabled={busy} onClick={save}>Save recipe</button>

          <div className="rounded-[10px] border border-white/[0.06] p-3 space-y-1" data-testid="standing-switch">
            <Check text="Use the app — keep the app as it is today running for testers" on={!!view.project!.standing} set={(on) => { void act(() => testerApi.update(projectId, { standing: on })); }} />
            <p className="text-[12px] text-gray-500">The main branch, started with the recipe above and rebuilt when a feature lands. It is on top of every tester's page as “Use the app”, at an address that does not change, and it does not expire. All testers share its data.</p>
          </div>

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
        </div>
      </details>}
    </div>
  );
}

/** Where a tester is: the preview they were last seen in, and whether they are in it now. */
function whereabouts(view: TesterView, testerId: string): string {
  const seen = (view.previews ?? []).flatMap((pv) => (pv.testing ?? []).filter((t) => t.testerId === testerId).map((t) => ({ ...t, feature: pv.featureName, live: pv.status === 'live' })))
    .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen))[0];
  if (!seen) return 'has not opened a preview';
  return seen.active && seen.live ? `testing ${seen.feature} now` : `last in ${seen.feature} ${ago(seen.lastSeen)}`;
}

export function Testers({ view, busy, act, projectId }: { view: TesterView; busy: boolean; act: Act; projectId: string }) {
  const [name, setName] = useState('');
  const live = (view.testers ?? []).filter((t) => !t.revokedAt);
  return (
    <div className={`${card} space-y-3`} data-testid="testers">
      <h4 className="text-[12px] text-gray-400 uppercase tracking-wider">Testers <span className="normal-case tracking-normal text-gray-500">{live.length > 0 && `${live.length}`}</span></h4>
      {live.length === 0 ? <p className="text-[13px] text-gray-500">No testers yet. Each one gets a personal link: it opens the app as them, and shows them what became of what they sent.</p> : (
        <ul className="space-y-2">
          {live.map((t) => {
            const where = whereabouts(view, t.id);
            return (
              <li key={t.id} className="flex flex-wrap items-center gap-2" data-testid="tester">
                <span className="text-[14px] text-gray-100 min-w-[120px]">{t.name}</span>
                <span className={`text-[12px] min-w-[200px] flex-1 ${where.endsWith(' now') ? 'text-emerald-200' : 'text-gray-400'}`}> {where} · {t.items} item{t.items === 1 ? '' : 's'}</span>
                <Copy text={t.link} what="Copy link" />
                <button className={dangerBtn} disabled={busy} onClick={() => { if (confirm(`Revoke ${t.name}'s link? Their page stops working; what they sent stays.`)) void act(() => testerApi.revokeTester(t.id)); }}>Revoke</button>
              </li>
            );
          })}
        </ul>
      )}
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void act(() => testerApi.addTester(projectId, name.trim())).then(() => setName('')); }}>
        <input className={input} value={name} onChange={(e) => setName(e.target.value)} placeholder="Add a tester — name, e.g. Rae at the client" aria-label="Tester name" />
        <button className={quietBtn} disabled={busy || !name.trim()} type="submit">Add tester</button>
      </form>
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
    <div className={`${card} space-y-3`} data-testid="feedback">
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

const SOURCE_WORD = { criteria: 'general steps — nobody has written them for this feature yet', cartridge: 'written by the cartridge', owner: 'written by you' } as const;
const KIND_LABEL: Record<QuestionKind, string> = { yes_no: 'yes/no', rating: 'rating', text: 'text' };

type RoundState = 'reports' | 'answered' | 'waiting' | 'writing' | 'undelivered' | 'signed';
/** Where a feature stands with the testers. The order is the order of the list: what needs somebody first. */
const ROUND_ORDER: RoundState[] = ['reports', 'answered', 'waiting', 'writing', 'undelivered', 'signed'];
const ROUND_TONE: Record<RoundState, string> = { reports: 'with_team', answered: 'needs_info', waiting: 'received', writing: 'building', undelivered: 'wont_fix', signed: 'fixed' };
export function roundState(r: TesterRoundView): { state: RoundState; words: string } {
  const so = r.signoff;
  if (r.writing) return { state: 'writing', words: 'Writing the steps' };
  if (!so) return { state: 'undelivered', words: 'Not with testers yet' };
  if (so.done) return { state: 'signed', words: 'Signed off' };
  if (so.openIssues > 0) return { state: 'reports', words: `${so.openIssues} report${so.openIssues === 1 ? '' : 's'} open` };
  if (so.waiting.length) return { state: 'answered', words: 'Answered, not signed' };
  return { state: 'waiting', words: 'Waiting for testers' };
}
const byNeed = (a: TesterRoundView, b: TesterRoundView) => ROUND_ORDER.indexOf(roundState(a).state) - ROUND_ORDER.indexOf(roundState(b).state);

/** The features of one epic (or of none): what still needs a tester first, what is signed off folded under it. */
function RoundList({ rounds, busy, act }: { rounds: TesterRoundView[]; busy: boolean; act: Act }) {
  const open = rounds.filter((r) => roundState(r).state !== 'signed').sort(byNeed);
  const signed = rounds.filter((r) => roundState(r).state === 'signed');
  return (
    <>
      {open.map((r) => <Round key={r.goalId} r={r} busy={busy} act={act} />)}
      {signed.length > 0 && (
        <details data-testid="rounds-signed">
          <summary className="text-[12px] text-emerald-300/80 cursor-pointer">Signed off ({signed.length})</summary>
          <div className="space-y-2 mt-2">{signed.map((r) => <Round key={r.goalId} r={r} busy={busy} act={act} />)}</div>
        </details>
      )}
    </>
  );
}

/** TEST ROUNDS: each feature that reached the testers, epic by epic — where it stands, and behind "Details" how it is tested and answered. */
export function TestRounds({ view, busy, act }: { view: TesterView; busy: boolean; act: Act }) {
  const rounds = view.rounds ?? [];
  if (!rounds.length) return null;
  const epics = [...new Set(rounds.map((r) => r.epicId ?? '').filter(Boolean))];
  const loose = rounds.filter((r) => !r.epicId);
  const n = (...states: RoundState[]) => rounds.filter((r) => states.includes(roundState(r).state)).length;
  const summary = [
    `${rounds.length} feature${rounds.length === 1 ? '' : 's'}`, `${n('signed')} signed off`,
    n('reports') && `${n('reports')} with reports open`, n('answered') && `${n('answered')} answered, not signed`,
    n('waiting', 'writing', 'undelivered') && `${n('waiting', 'writing', 'undelivered')} waiting`,
  ].filter(Boolean).join(' · ');
  return (
    <div className={`${card} space-y-3`} data-testid="test-rounds">
      <div className="flex flex-wrap items-baseline gap-2">
        <h4 className="text-[12px] text-gray-400 uppercase tracking-wider">Test rounds</h4>
        <span className="text-[12px] text-gray-300" data-testid="rounds-summary">{summary}</span>
      </div>
      <p className="text-[12px] text-gray-500">One line per feature: where it stands with the testers. A tester signs a feature off on their own page ("Sign off: it works for me"); it shows here. Open Details for the steps, the questions and the answers.</p>
      {epics.map((id) => {
        const of = rounds.filter((r) => r.epicId === id);
        const t = (view.epicTests ?? []).find((e) => e.id === id);
        const signed = of.filter((r) => roundState(r).state === 'signed').length;
        return (
          <details key={id} open={!t?.tested} className="rounded-[14px] border border-sky-400/20 bg-sky-400/[0.03] p-3" data-testid="epic-rounds" data-epic={id}>
            <summary className="cursor-pointer flex flex-wrap items-baseline gap-2">
              <span className="text-[11px] uppercase tracking-wider text-sky-300">Epic</span>
              <span className="text-[14px] text-gray-100 font-semibold">{of[0].epicName}</span>
              <span className="text-[12px] text-gray-500">{of.length} feature{of.length === 1 ? '' : 's'} with the testers</span>
              <span className={`text-[11px] px-2 py-0.5 rounded-full border whitespace-nowrap ${signed === of.length ? 'text-emerald-200 border-emerald-400/40' : 'text-gray-300 border-white/15'}`} data-testid="epic-signed">{signed} of {of.length} signed off</span>
            </summary>
            <div className="space-y-2 mt-2">
              {t && (
                <p className={`text-[12px] ${t.tested ? 'text-emerald-300' : 'text-gray-400'}`} data-testid="epic-tested" data-tested={String(t.tested)}>
                  {t.tested ? `${t.tester} signed off all ${t.features} feature${t.features === 1 ? '' : 's'}: the tester's part of a promotion is done.`
                    : `No one tester has signed off every feature yet: the most is ${t.signed} of ${t.features}. A promotion needs one tester to sign off all of them.`}
                </p>
              )}
              <RoundList rounds={of} busy={busy} act={act} />
            </div>
          </details>
        );
      })}
      {loose.length > 0 && (
        <div className="space-y-2" data-testid="loose-rounds">
          {epics.length > 0 && <p className="text-[11px] uppercase tracking-wider text-gray-500">In no epic</p>}
          <RoundList rounds={loose} busy={busy} act={act} />
        </div>
      )}
    </div>
  );
}

const HOLD_WORD = { building: 'being built', waiting: 'waiting', ready: 'ready to send', failed: 'could not be sent' } as const;
const HOLD_TONE = { building: 'text-gray-400', waiting: 'text-amber-300', ready: 'text-emerald-300', failed: 'text-rose-300' } as const;

/** EPICS ON THE WAY: testers get an epic whole. Until all of it is finished nothing of it is built for them or asked of them. */
export function EpicHolds({ view, busy, act }: { view: TesterView; busy: boolean; act: Act }) {
  const holds = view.epicHolds ?? [];
  if (!holds.length) return null;
  return (
    <div className={`${card} space-y-3`} data-testid="epic-holds">
      <h4 className="text-[12px] text-gray-400 uppercase tracking-wider">Epics on the way to the testers</h4>
      <p className="text-[12px] text-gray-500">Testers get an epic whole: one version with all its features, once every feature is done, QA has passed and it is in the project. Until then nothing of it is built for them and they are asked nothing.</p>
      {holds.map((h) => (
        <div key={h.id} className="rounded-[12px] border border-white/[0.08] p-3 space-y-2" data-testid="epic-hold" data-status={h.status}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[14px] text-gray-100 font-semibold flex-1 min-w-[160px]">{h.name}</span>
            <span className="text-[12px] text-gray-400" data-testid="epic-hold-count">{h.ready} of {h.total} features ready</span>
            <span className={`text-[12px] ${HOLD_TONE[h.status]}`}>{HOLD_WORD[h.status]}</span>
          </div>
          <div className="h-1.5 rounded-full bg-white/[0.06] overflow-hidden"><div className="h-full rounded-full bg-sky-400" style={{ width: `${h.total ? Math.round((100 * h.ready) / h.total) : 0}%` }} /></div>
          {h.reason && <p className={`text-[12px] ${h.status === 'failed' ? 'text-rose-300' : 'text-gray-400'}`}>{h.reason}</p>}
          <ul className="flex flex-wrap gap-1.5">
            {h.features.map((f) => (
              <li key={f.id} data-testid="hold-feature" data-ready={String(f.ready)}
                className={`text-[12px] rounded-full border px-2 py-0.5 ${f.ready ? 'border-emerald-400/30 text-emerald-200' : 'border-white/[0.1] text-gray-500'}`}>{f.name}</li>
            ))}
          </ul>
          {(h.status === 'ready' || h.status === 'failed') && (
            <button className={primaryBtn} disabled={busy} onClick={() => act(() => testerApi.sendEpic(h.id))}>{h.status === 'failed' ? 'Try again' : 'Send it to the testers'}</button>
          )}
        </div>
      ))}
    </div>
  );
}

function Round({ r, busy, act }: { r: TesterRoundView; busy: boolean; act: Act }) {
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState(false);
  const st = roundState(r);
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
    <div className="rounded-[12px] border border-white/[0.08] px-3 py-2 space-y-1.5" data-testid="round">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[14px] text-gray-100 font-semibold flex-1 min-w-[160px]">{r.feature}</span>
        <span data-testid="round-state" data-state={st.state}><Pill status={ROUND_TONE[st.state]} words={st.words} /></span>
        <button className={quietBtn} onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'Hide' : 'Details'}</button>
      </div>
      {r.brief.error && <p className="text-[12px] text-amber-300">{r.brief.error}</p>}
      {r.signoff && (
        <p className={`text-[12px] ${r.signoff.done ? 'text-emerald-300' : 'text-gray-400'}`} data-testid="round-signoff" data-done={String(r.signoff.done)}>
          {r.signoff.signed.length ? `Signed off by ${r.signoff.signed.join(', ')}` : 'Sign-off: nobody yet'}
          {r.signoff.waiting.length > 0 && ` · answered, not signed: ${r.signoff.waiting.join(', ')}`}
          {r.signoff.openIssues > 0 && ` · ${r.signoff.openIssues} report${r.signoff.openIssues === 1 ? '' : 's'} still open`}
          {!r.signoff.signed.length && !r.signoff.waiting.length && '. A tester signs a feature off on their own page, after sending their answers ("Sign off: it works for me").'}
        </p>
      )}
      {open && <p className="text-[12px] text-gray-500">Steps: {r.writing ? 'the cartridge is writing them, for someone using the app…' : SOURCE_WORD[r.brief.source]}</p>}
      {open && (!editing ? (
        <>
          {r.writing && <p className="text-[12px] text-sky-200" data-testid="round-writing">Testers are told the steps are on their way and are asked nothing until they are written. If the cartridge cannot write them, they get these general ones:</p>}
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
      ))}
      {open && r.rounds.map((rd) => (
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
