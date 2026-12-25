/**
 * RELEASE IT THE WAY THIS PROJECT SHIPS — the head of the Release stage (server lib/release-plan.ts).
 *
 * A cartridge the person picks reads the project's repos and proposes the ways it is released to
 * production: where it lands, the steps, what it needs (credential NAMES only), what proves it is
 * up and how it is undone. Exploring changes nothing and deploys nothing. Each proposal is a card
 * with one button; clicking it, naming the version and picking the cartridge that runs it is the
 * go-ahead. No cartridge is ever picked for the person.
 */
import { agentLabel } from '../lib/terminalAgents';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Agent, Project, ProjectRelease, ReleaseOption, ReleasePlanView } from '../types';
import { api } from '../lib/api';
import { plannerCandidates } from '../lib/goalPilot';
import { AiWorkingBar } from './SectionTitle';

const eyebrow = 'font-mono text-[11px] uppercase tracking-[0.12em] text-gray-400';
const primaryBtn = 'inline-flex items-center justify-center whitespace-nowrap h-10 px-4 btn-primary rounded-[10px] text-[13px] font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
const quietBtn = 'inline-flex items-center justify-center whitespace-nowrap h-10 px-4 btn-ghost rounded-[10px] text-[13px] font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
const goBtn = 'inline-flex items-center justify-center whitespace-nowrap h-10 px-4 rounded-[8px] text-[13px] font-bold bg-[#F5A524] text-[#1A1204] hover:bg-[#FFC14D] transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const RISK: Record<ReleaseOption['risk'], { label: string; tone: string }> = {
  low: { label: 'Low risk', tone: 'border-emerald-400/45 text-emerald-300 bg-emerald-400/[0.10]' },
  medium: { label: 'Some risk', tone: 'border-[#F5A524]/50 text-[#FFC14D] bg-[#F5A524]/[0.10]' },
  high: { label: 'High risk', tone: 'border-ember-500/55 text-ember-300 bg-ember-500/[0.12]' },
};
const KIND: Record<ReleaseOption['kind'], string> = {
  web: 'Web', server: 'Server', desktop: 'Desktop app', mobile: 'Mobile app', package: 'Package', container: 'Container', other: 'Other',
};

/** The cartridge choice. It starts on nobody: the person picks. */
function CartridgePick({ agents, value, onChange, label }: { agents: Agent[]; value: string; onChange: (id: string) => void; label: string }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}
      className="glass-input rounded-[10px] px-2 py-1.5 h-10 text-[13px] text-gray-300 max-w-[260px]">
      <option value="">{agents.length ? 'Pick a cartridge' : 'No cartridge online'}</option>
      {agents.map((a) => (
        <option key={a.id} value={a.id}>{agentLabel(a)} · {a.agentType}{a.mode === 'manual' ? ' (Manual: you approve each command)' : ''}{a.status === 'working' ? ' (busy, will queue)' : ''}</option>
      ))}
    </select>
  );
}

function Lines({ title, items, mono = false }: { title: string; items: string[]; mono?: boolean }) {
  if (!items.length) return null;
  return (
    <div>
      <div className={eyebrow}>{title}</div>
      {mono
        ? <div className="mt-1 space-y-1">{items.map((c, i) => <code key={i} className="block font-mono text-[12px] text-gray-200 bg-black/40 border border-white/10 rounded-[8px] px-2.5 py-1.5 overflow-x-auto whitespace-pre">{c}</code>)}</div>
        : <ol className="mt-1 list-decimal list-inside space-y-0.5 text-[13px] text-gray-300">{items.map((s, i) => <li key={i}>{s}</li>)}</ol>}
    </div>
  );
}

function OptionCard({ option, agents, open, held, placeholder, onOpen, onClose, onGo }: {
  option: ReleaseOption; agents: Agent[]; open: boolean; held: boolean; placeholder: string;
  onOpen: () => void; onClose: () => void; onGo: (version: string, agentId: string) => Promise<void>;
}) {
  const [version, setVersion] = useState('');
  const [agentId, setAgentId] = useState('');
  const [going, setGoing] = useState(false);
  const v = version.trim();
  const risk = RISK[option.risk] ?? RISK.medium;
  return (
    <article data-testid="release-option" data-risk={option.risk}
      className={`rounded-[18px] border p-5 space-y-3 ${option.recommended ? 'border-neon-500/45 bg-neon-500/[0.05] shadow-[0_0_26px_rgba(124,108,255,0.12)]' : 'border-white/10 bg-white/[0.03]'}`}>
      <div className="flex items-start gap-3 flex-wrap">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h4 className="text-[15px] font-bold text-white">{option.title}</h4>
            {option.recommended && <span data-testid="release-recommended" className="font-mono text-[10px] uppercase tracking-[0.12em] px-2 py-0.5 rounded-full border border-neon-500/50 text-neon-300">Recommended</span>}
          </div>
          <p className="text-[13px] text-gray-400 mt-0.5">{KIND[option.kind] ?? 'Other'} · lands on <span className="text-gray-200">{option.where || 'not stated'}</span></p>
        </div>
        <span className={`font-mono text-[10px] uppercase tracking-[0.12em] px-2 py-1 rounded-full border ${risk.tone}`}>{risk.label}</span>
      </div>
      {option.how && <p className="text-[13px] text-gray-400"><span className="text-gray-500">How NeonCore knows: </span>{option.how}</p>}
      <Lines title="Steps" items={option.steps} />
      <Lines title="Commands" items={option.commands} mono />
      <div className="grid gap-3 sm:grid-cols-3">
        <div data-testid="release-needs">
          <div className={eyebrow}>Needs · names only</div>
          <p className="text-[13px] text-gray-300 mt-1">{option.needs.length ? option.needs.join(', ') : 'Nothing stated'}</p>
        </div>
        <div>
          <div className={eyebrow}>Proof it is up</div>
          <p className="text-[13px] text-gray-300 mt-1">{option.verify || 'Not stated'}</p>
        </div>
        <div>
          <div className={eyebrow}>How it is undone</div>
          <p className="text-[13px] text-gray-300 mt-1">{option.undo || 'Not stated'}</p>
        </div>
      </div>
      {!open ? (
        <button onClick={onOpen} disabled={held} className={option.recommended ? primaryBtn : quietBtn}
          title={held ? 'A release is running: wait for it to finish' : 'Name the version and pick the cartridge that runs it'}>Release this way</button>
      ) : (
        <div className="rounded-[12px] border border-[#F5A524]/40 bg-[#F5A524]/[0.06] p-3 space-y-2">
          <p className="text-[13px] text-gray-300">This runs the steps above for real. The cartridge stops and reports if a step fails or a credential is missing.</p>
          <div className="flex items-center gap-2 flex-wrap">
            <input value={version} onChange={(e) => setVersion(e.target.value)} aria-label="Version to release"
              placeholder={placeholder} className="glass-input rounded-[10px] px-2.5 h-10 text-[13px] text-gray-200 placeholder-gray-500 w-56" />
            <CartridgePick agents={agents} value={agentId} onChange={setAgentId} label="Cartridge that runs the release" />
            <button data-testid="release-go" disabled={!v || !agentId || going || held} className={goBtn}
              onClick={async () => { setGoing(true); try { await onGo(v, agentId); } finally { setGoing(false); } }}>
              {going ? 'Starting…' : v ? `Release ${v}` : 'Release'}
            </button>
            <button onClick={onClose} className={quietBtn}>Cancel</button>
          </div>
        </div>
      )}
    </article>
  );
}

function ReleaseRun({ release }: { release: ProjectRelease }) {
  const who = release.agentName || 'The cartridge';
  const tone = release.status === 'done' ? 'border-emerald-400/40' : release.status === 'failed' ? 'border-ember-500/50' : 'border-neon-500/45';
  return (
    <li data-testid="release-run" data-status={release.status} className={`rounded-[12px] border ${tone} bg-white/[0.03] px-4 py-3 space-y-1`}>
      <div className="flex items-baseline gap-2 flex-wrap text-[13px]">
        <span className="font-mono font-bold text-white">{release.version}</span>
        <span className="text-gray-400">{release.title}{release.where ? ` → ${release.where}` : ''}</span>
        <span className="ml-auto">
          {release.status === 'running' && <span className="text-neon-300">{who} is releasing it</span>}
          {release.status === 'done' && <span className="text-emerald-300">Released</span>}
          {release.status === 'failed' && <span className="text-ember-300">Did not go out</span>}
        </span>
      </div>
      {release.status === 'running' && <AiWorkingBar label="Release in progress" />}
      {release.status === 'done' && (
        <p className="text-[13px] text-gray-400">
          {release.shipped > 0 ? `${plural(release.shipped, 'changelog entry', 'changelog entries')} shipped in it. ` : ''}{release.detail}
          {release.url && <> <a href={release.url} target="_blank" rel="noreferrer" className="text-neon-300 hover:underline">Open it ›</a></>}
        </p>
      )}
      {release.status === 'failed' && <p className="text-[13px] text-ember-300">{release.error || release.detail || 'No reason was reported.'}</p>}
    </li>
  );
}

export function ReleasePanel({ project, agents, version, onChanged }: { project: Project; agents: Agent[]; version: number; onChanged: () => void }) {
  const [view, setView] = useState<ReleasePlanView | null>(null);
  const [agentId, setAgentId] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [err, setErr] = useState('');
  const load = useCallback(() => api.getReleasePlan(project.id).then(setView).catch((e) => setErr(errText(e))), [project.id]);
  useEffect(() => { load(); }, [load, version]);

  const repos = useMemo(() => [...new Set([...(project.cartridges ?? []), project.primaryRepo].filter(Boolean))] as string[], [project]);
  const candidates = useMemo(() => plannerCandidates(agents, repos), [agents, repos]);
  const plan = view?.plan ?? null;
  const running = (view?.releases ?? []).some((r) => r.status === 'running');
  const pending = plan?.status === 'pending';
  const wasRunning = running;

  // While a cartridge is reading or releasing, ask again every few seconds; a release that just ended changed the changelog.
  useEffect(() => {
    if (!pending && !running) return;
    const t = setInterval(load, 3000);
    return () => { clearInterval(t); if (wasRunning) onChanged(); };
  }, [pending, running, load]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!view) return err ? <p role="alert" className="text-[13px] text-ember-300">{err}</p> : <p className="text-[13px] text-gray-500">Reading how this project ships</p>;

  const explore = async () => {
    setErr(''); setAsking(true);
    try { await api.exploreRelease(project.id, agentId); setOpen(null); await load(); }
    catch (e) { setErr(errText(e)); } finally { setAsking(false); }
  };
  const go = async (option: ReleaseOption, v: string, runner: string) => {
    setErr('');
    try { await api.startRelease(project.id, { planId: plan!.id, optionId: option.id, agentId: runner, version: v }); setOpen(null); await load(); }
    catch (e) { setErr(errText(e)); }
  };

  const d = view.detected;
  const builds = [d.desktop ? 'a desktop app' : '', d.android ? 'an Android app' : '', d.ios ? 'an iOS app' : ''].filter(Boolean);
  const state = !plan || plan.status === 'superseded' ? 'none' : plan.status;
  const explorer = (label: string) => (
    <div className="flex items-center gap-2 flex-wrap">
      <CartridgePick agents={candidates} value={agentId} onChange={setAgentId} label="Cartridge that explores the project" />
      <button onClick={explore} disabled={!agentId || asking} className={state === 'ready' || state === 'pending' ? quietBtn : primaryBtn}
        title="The cartridge reads the repos and proposes the ways this project is released. It changes nothing and deploys nothing.">
        {asking ? 'Asking…' : label}
      </button>
    </div>
  );

  return (
    <section data-testid="release-panel" data-plan={state} className="rounded-[18px] border border-white/10 bg-white/[0.02] p-5 space-y-4">
      <div className="flex items-start gap-3 flex-wrap">
        <div className="min-w-0 flex-1">
          <div className={eyebrow}>Release to production</div>
          <h3 className="text-[18px] font-bold text-white">{state === 'ready' && plan!.projectType ? plan!.projectType : 'How does this project ship?'}</h3>
          {state === 'ready' && plan!.summary && <p className="text-[13px] text-gray-300 mt-0.5 max-w-3xl">{plan!.summary}</p>}
          <p data-testid="release-signs" className="text-[13px] text-gray-500 mt-1">
            In the repo: {d.version ? `version ${d.version}` : 'no version found'}{builds.length ? ` · ${builds.join(', ')}` : ''}{d.files.length ? ` · ${d.files.join(', ')}` : ' · no deploy files at the root'}
          </p>
        </div>
        {explorer(state === 'none' ? 'Explore how to release' : state === 'pending' ? 'Ask again' : 'Explore again')}
      </div>

      {err && <p role="alert" className="text-[13px] text-ember-300">{err}</p>}

      {state === 'none' && (
        <p className="text-[13px] text-gray-400 max-w-3xl">
          Pick a cartridge and NeonCore has it read the project: its deploy files, its CI, its release scripts and its docs. It comes back with the ways this project can be released, each one a button. Exploring changes nothing and deploys nothing.
        </p>
      )}
      {state === 'pending' && (
        <div data-testid="release-waiting" className="space-y-2">
          <AiWorkingBar label="Reading how the project is released" />
          <p className="text-[13px] text-gray-400">{plan!.agentName || 'The cartridge'} is reading the project to find how it is released. It changes nothing and deploys nothing.</p>
        </div>
      )}
      {state === 'failed' && <p role="alert" className="text-[13px] text-ember-300">The exploration did not finish: {plan!.error || 'no reason was given'}. Pick a cartridge and explore again.</p>}
      {state === 'ready' && (<>
        {plan!.evidence.length > 0 && <p data-testid="release-evidence" className="text-[13px] text-gray-500">Read by {plan!.agentName || 'the cartridge'}: {plan!.evidence.join(', ')}</p>}
        {plan!.notes.length > 0 && <p data-testid="release-notes" className="text-[13px] text-[#FFC14D]">{plan!.notes.join(' · ')}</p>}
        <div className="space-y-3">
          {plan!.options.map((o) => (
            <OptionCard key={o.id} option={o} agents={candidates} open={open === o.id} held={running} placeholder={d.version ? `Version, after ${d.version}` : 'Version, e.g. 1.4.0'}
              onOpen={() => setOpen(o.id)} onClose={() => setOpen(null)} onGo={(v, runner) => go(o, v, runner)} />
          ))}
        </div>
      </>)}

      {view.releases.length > 0 && (
        <div className="space-y-2">
          <div className={eyebrow}>Releases run from here</div>
          <ul className="space-y-2">{view.releases.map((r) => <ReleaseRun key={r.id} release={r} />)}</ul>
        </div>
      )}
    </section>
  );
}
