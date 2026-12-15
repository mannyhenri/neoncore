/**
 * TESTERS — a project's tester loop (server lib/tester/*).
 *
 *   Setup      turn it on; the one <script> tag the app needs; the app's address and allowed origins;
 *              the cartridge that sorts feedback and plans fixes
 *   Reach      the tunnel that lets testers outside this network in (only /api/t/* goes through),
 *              and the fleet token it insists is not a placeholder
 *   Previews   each finished feature, running on THIS Mac (the project's hub) behind a gate, with its
 *              own data; other Macs are linked with the hub code and send their features here
 *   Desktop    (desktop apps) each finished feature built by CI into an installer + signed update;
 *              testers install once and the app updates itself (lib/tester/releases.ts)
 *   Testers    a personal link per person: their items and what became of each
 *   Feedback   what came in, grouped; each bug or change group is a feature plan — approve it with
 *              one tap, or say won't fix; questions get an answer; any item can be asked for more
 */
import { useCallback, useEffect, useState } from 'react';
import type { Agent, Project } from '../types';
import { api } from '../lib/api';
import { testerApi, type TesterView, type TesterGroupView, type TesterItem, type PreviewView, type ReleaseView, type DesktopWorkflow } from '../lib/testerApi';
import { projectHash } from '../lib/projectSelection';
import { plannerCandidates } from '../lib/goalPilot';
import { input, primaryBtn, quietBtn, dangerBtn, errorText } from './pilotStyles';

const card = 'rounded-[16px] border border-white/[0.08] bg-white/[0.02] p-4';
const label = 'block text-[12px] text-gray-400 mb-1';
const STATUS_TONE: Record<string, string> = {
  received: 'text-gray-300 border-white/15', planned: 'text-[#C9C2FF] border-[rgba(124,108,255,0.5)]', building: 'text-sky-200 border-sky-400/40',
  fixed: 'text-emerald-200 border-emerald-400/40', answered: 'text-emerald-200 border-emerald-400/40', wont_fix: 'text-gray-400 border-white/15',
  needs_info: 'text-amber-200 border-amber-400/45',
};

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
        <h3 className="text-[13px] text-gray-200 font-semibold">Testers <span className="text-gray-500 font-normal">— people try the app and send feedback from inside it; each piece becomes a plan you approve</span></h3>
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
          <Desktop view={view} busy={busy} act={act} projectId={project.id} />
          <Testers view={view} busy={busy} act={act} projectId={project.id} />
          <Feedback view={view} busy={busy} act={act} project={project} />
        </>
      )}
    </div>
  );
}

type Act = (fn: () => Promise<TesterView | unknown>) => Promise<void>;

const RELEASE_TONE: Record<ReleaseView['status'], string> = { building: 'building', fetching: 'building', ready: 'fixed', failed: 'needs_info' };
const SIGNING_SECRETS: [string, string][] = [
  ['TAURI_SIGNING_PRIVATE_KEY', 'from `npx tauri signer generate` — signs each update'],
  ['TAURI_SIGNING_PRIVATE_KEY_PASSWORD', 'its password'],
  ['TAURI_UPDATER_PUBKEY', 'the public half — the app checks updates against it'],
  ['APPLE_CERTIFICATE / APPLE_CERTIFICATE_PASSWORD', 'Developer ID Application .p12, base64'],
  ['APPLE_SIGNING_IDENTITY', 'e.g. Developer ID Application: Your Name (TEAMID)'],
  ['APPLE_ID / APPLE_PASSWORD / APPLE_TEAM_ID', 'notarization (an app-specific password)'],
];

/** Stage 3 — tester installs of a desktop app: CI builds each feature; testers install once, then it updates itself. */
export function Desktop({ view, busy, act, projectId }: { view: TesterView; busy: boolean; act: Act; projectId: string }) {
  const d = view.project!.desktop ?? { kind: '' as const, baseVersion: '0.1.0', appDir: '' };
  const [base, setBase] = useState(d.baseVersion);
  const [dir, setDir] = useState(d.appDir);
  const [branch, setBranch] = useState('');
  const [releases, setReleases] = useState<ReleaseView[]>([]);
  const [wf, setWf] = useState<DesktopWorkflow | null>(null);
  const [note, setNote] = useState('');
  const on = d.kind === 'tauri';
  useEffect(() => {
    if (!on) return;
    let live = true;
    const pull = () => { testerApi.releases(projectId).then((r) => { if (live) setReleases(r); }, () => {}); };
    pull(); testerApi.desktopWorkflow(projectId).then((w) => { if (live) setWf(w); }, () => {});
    const t = setInterval(pull, 15_000);
    return () => { live = false; clearInterval(t); };
  }, [on, projectId, d.appDir]);

  if (!on) {
    return (
      <div className={`${card} space-y-2`}>
        <h4 className="text-[12px] text-gray-400 uppercase tracking-wider">Desktop installs</h4>
        <p className="text-[13px] text-gray-300">For a desktop app (Tauri): each finished feature is built and signed by GitHub Actions; testers install the app once and every new build arrives as an update, with the same Feedback button inside.</p>
        <button className={quietBtn} disabled={busy} onClick={() => act(() => testerApi.update(projectId, { desktop: { kind: 'tauri' } }))}>Turn on desktop installs</button>
      </div>
    );
  }
  return (
    <div className={`${card} space-y-3`} data-testid="desktop-installs">
      <h4 className="text-[12px] text-gray-400 uppercase tracking-wider">Desktop installs</h4>
      <p className="text-[13px] text-gray-300">When a feature finishes, NeonCore asks GitHub Actions to build its pushed branch as version <code>{d.baseVersion}-tester.N</code>. This Mac downloads the installers and serves them on the testers' page; installed apps update themselves from here.</p>
      <div className="grid gap-3 md:grid-cols-2">
        <div><label className={label} htmlFor="dk-base">Base version</label><input id="dk-base" className={input} value={base} onChange={(e) => setBase(e.target.value)} placeholder="1.4.0" /></div>
        <div><label className={label} htmlFor="dk-dir">App folder in the repo (optional)</label><input id="dk-dir" className={input} value={dir} onChange={(e) => setDir(e.target.value)} placeholder="apps/desktop" /></div>
      </div>
      <div className="flex flex-wrap gap-2">
        <button className={quietBtn} disabled={busy} onClick={() => act(() => testerApi.update(projectId, { desktop: { baseVersion: base.trim(), appDir: dir.trim() } }))}>Save</button>
        <button className={dangerBtn} disabled={busy} onClick={() => act(() => testerApi.update(projectId, { desktop: { kind: '' } }))}>Turn off</button>
      </div>

      <div className="space-y-2">
        <span className={label}>1 · Add the build workflow to the repo, then commit and push it</span>
        <div className="flex flex-wrap gap-2 items-center">
          <button className={quietBtn} disabled={busy} onClick={() => act(async () => {
            try { const r = await testerApi.addWorkflow(projectId); setNote(`Added ${r.path} — commit and push it.`); }
            catch (e) { if (/already in the repo/.test(errorText(e)) && confirm('The workflow is already in the repo. Replace it? Any change you made to it is lost.')) { const r = await testerApi.addWorkflow(projectId, true); setNote(`Replaced ${r.path} — commit and push it.`); } else throw e; }
            return null;
          })}>Add the build workflow</button>
          {wf && <Copy text={wf.yaml} what="Copy the YAML" />}
          {wf && <code className="text-[12px] text-gray-400">{wf.path}</code>}
        </div>
        {note && <p className="text-[12px] text-emerald-300">{note}</p>}
      </div>
      <div className="space-y-1">
        <span className={label}>2 · In the repo on GitHub → Settings → Secrets and variables → Actions, add:</span>
        {wf && (['NEONCORE_HUB_URL', 'NEONCORE_PUBLISH_KEY'] as const).map((k) => (
          <div key={k} className="flex gap-2 items-center">
            <code className="text-[12px] text-gray-200 w-[220px] shrink-0">{k}</code>
            <code className="flex-1 text-[12px] text-gray-400 truncate">{k === 'NEONCORE_PUBLISH_KEY' ? '••••••' : wf.secrets[k]}</code>
            <Copy text={wf.secrets[k]} />
          </div>
        ))}
        {!view.tunnel.running && <p className="text-[12px] text-amber-300">The tunnel is off: GitHub and testers cannot reach this Mac. Turn it on under Reach.</p>}
        <p className="text-[12px] text-gray-500 pt-1">and your own signing secrets (never given to NeonCore):</p>
        <ul className="text-[12px] text-gray-400 space-y-0.5">{SIGNING_SECRETS.map(([k, v]) => <li key={k}><code className="text-gray-300">{k}</code> — {v}</li>)}</ul>
        <p className="text-[12px] text-gray-500">The app needs <code>tauri-plugin-updater</code> and to check for updates on start; the workflow fills in its address and key.</p>
      </div>

      <div className="flex flex-wrap gap-2 items-end">
        <div className="flex-1 min-w-[220px]"><label className={label} htmlFor="dk-branch">Build a pushed branch now</label><input id="dk-branch" className={input} value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="feature/export-pdf" /></div>
        <button className={quietBtn} disabled={busy || !branch.trim()} onClick={() => act(async () => { const r = await testerApi.buildNow(projectId, branch.trim()); setBranch(''); setReleases((rs) => [r, ...rs]); return null; })}>Build</button>
      </div>

      {releases.length === 0 ? <p className="text-[13px] text-gray-500">No builds yet.</p> : (
        <ul className="space-y-2">
          {releases.map((r) => (
            <li key={r.id} className="rounded-[10px] border border-white/[0.06] p-3">
              <div className="flex flex-wrap gap-2 items-center justify-between">
                <div className="min-w-0">
                  <strong className="text-[13px] text-gray-100">{r.version}</strong>
                  <span className="text-[12px] text-gray-500"> · {r.featureName || r.branch}{r.branch && r.featureName ? ` (${r.branch})` : ''}</span>
                </div>
                <Pill status={RELEASE_TONE[r.status]} words={r.status === 'fetching' ? 'downloading' : r.status} />
              </div>
              {r.error && <p className="text-[12px] text-amber-300 mt-1">{r.error}</p>}
              {r.status === 'ready' && <p className="text-[12px] text-gray-400 mt-1">{[...new Set(r.files.map((f) => f.platform))].join(' · ')}</p>}
              {r.runId && r.repo && <a className="text-[12px] text-neon-300" href={`https://github.com/${r.repo}/actions/runs/${r.runId}`} target="_blank" rel="noreferrer">CI run</a>}
            </li>
          ))}
        </ul>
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

function Feedback({ view, busy, act, project }: { view: TesterView; busy: boolean; act: Act; project: Project }) {
  const items = view.items ?? [];
  const groups = view.groups ?? [];
  const names = new Map((view.testers ?? []).map((t) => [t.id, t.name]));
  const ungrouped = items.filter((f) => !f.groupId);
  const open = groups.filter((g) => !['fixed', 'wont_fix', 'answered'].includes(g.statusNow));
  const done = groups.filter((g) => ['fixed', 'wont_fix', 'answered'].includes(g.statusNow));
  return (
    <div className={`${card} space-y-3`}>
      <h4 className="text-[12px] text-gray-400 uppercase tracking-wider">Feedback</h4>
      {items.length === 0 && <p className="text-[13px] text-gray-500">Nothing yet. Feedback appears here as it arrives; a cartridge sorts it and bugs or changes become plans in Needs-you.</p>}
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
      <div className="flex flex-wrap gap-2">
        {g.goalId && <a className={quietBtn + ' inline-flex items-center'} href={projectHash(project.id, g.goalId)}>Open the feature</a>}
        {g.pilotPhase === 'proposed' && <button className={primaryBtn} disabled={busy} onClick={approve} title="Accept the plan as proposed and start building it in the project's repos">Approve &amp; build</button>}
        {(g.kind === 'question' || g.kind === 'noise' || g.status === 'wont_fix') && !g.pilotId && (
          <>
            <button className={quietBtn} disabled={busy} onClick={() => act(() => testerApi.plan(g.id, 'bug'))}>Plan as a bug fix</button>
            <button className={quietBtn} disabled={busy} onClick={() => act(() => testerApi.plan(g.id, 'change'))}>Plan as a change</button>
          </>
        )}
        {g.status === 'open' && g.statusNow !== 'fixed' && (
          <>
            {g.kind === 'question' && <button className={quietBtn} disabled={busy} onClick={() => act(() => testerApi.close(g.id, 'closed', note))}>Close as answered</button>}
            <button className={quietBtn} disabled={busy} onClick={() => act(() => testerApi.close(g.id, 'wont_fix', note))}>Won't fix</button>
          </>
        )}
        {g.status !== 'open' && <button className={quietBtn} disabled={busy} onClick={() => act(() => testerApi.close(g.id, 'open', ''))}>Reopen</button>}
      </div>
      {g.status === 'open' && g.statusNow !== 'fixed' && (
        <input className={`${input} text-[13px]`} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What testers are told with Won't fix or Answered (optional)" aria-label="Note for testers" />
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
