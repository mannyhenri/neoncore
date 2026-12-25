/**
 * THE PROJECT AS THE SINGLE PLACE — the tabs beside the feature list (ProjectsPage.tsx):
 *
 *   Spec          every feature's intent beside the evidence for each acceptance criterion — and the
 *                 features whose delivered work does not (yet) match what was intended
 *   Roadmap       the route (Chart) and the Board: To do → In Progress → QA → Done — drag features between columns
 *   Changelog     what shipped: an entry per feature marked done, edited and released by a person
 *   Architecture  how the product is built
 *
 * Each document is kept from NeonCore's own records as features are built — and, for a codebase new to
 * NeonCore, can be written by a cartridge from the repos ("✦ Refresh from code", RefreshFromCode below):
 * reviewed item by item, kept only when applied.
 *
 * Plus the DocsBar: all of it published into the main repo as docs/product/, on demand or kept in sync.
 * Everything is read from the server (lib/project-spec.ts and friends) — nothing is computed twice.
 */
import { agentLabel } from '../lib/terminalAgents';
import { celebrateFeature } from '../lib/celebrate';
import { CaptainsLogHeader } from './CaptainsLog';
import { RoadmapChart } from '../world/roadmap/RoadmapChart';
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api } from '../lib/api';
import type { Agent, Project, ProjectSpec, SpecFeature, SpecGroup, SpecAlignment, SpecStatus, ChangelogEntry, ChangeKind, ProjectImport, ImportPart, PlanProposal } from '../types';
import { plannerCandidates } from '../lib/goalPilot';
import { AiWorkingBar } from './SectionTitle';
import { EpicQaControls } from './EpicQaControls';
import { CheckSettings } from './checks/CheckSettings';
import { ProjectTimeStats } from './checks/ProjectTimeStats';
import { DeliveryProfile } from './checks/DeliveryProfile';
import { TestBuilds } from './checks/TestBuilds';
import { MissionBriefing, isBriefingImport } from './MissionBriefing';

const primaryBtn = 'inline-flex items-center justify-center whitespace-nowrap h-10 px-4 btn-primary rounded-[10px] text-[13px] font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
const quietBtn = 'inline-flex items-center justify-center whitespace-nowrap h-10 px-4 btn-ghost rounded-[10px] text-[13px] font-semibold transition-colors disabled:opacity-40';
const input = 'w-full glass-input rounded-[10px] px-3 py-2.5 text-[13px] text-gray-200 placeholder-gray-500 focus:outline-none';
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const day = (iso: string | null | undefined) => (iso ? String(iso).slice(0, 10) : '');
const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

function docUrl(projectId: string, doc: 'spec' | 'roadmap' | 'changelog' | 'architecture', opts: { html?: boolean; download?: boolean } = {}) {
  const q = [opts.html ? 'format=html' : '', opts.download ? 'download=1' : ''].filter(Boolean).join('&');
  return `/api/projects/${encodeURIComponent(projectId)}/docs/${doc}${q ? `?${q}` : ''}`;
}

export const STATUS_LABEL: Record<SpecStatus, string> = {
  existing: 'Existing', planned: 'Planned', 'in-progress': 'In progress', delivered: 'Delivered — sign off', done: 'Done', paused: 'Paused',
};
const STATUS_TONE: Record<SpecStatus, string> = {
  existing: 'bg-gl-teal/[0.1] border-gl-teal/45 text-[#9FF5EC]',
  planned: 'bg-white/[0.04] border-white/[0.14] text-gray-300',
  'in-progress': 'bg-neon-500/[0.16] border-neon-500/55 text-neon-200',
  delivered: 'bg-ember-500/[0.14] border-ember-500/50 text-ember-300',
  done: 'bg-emerald-400/[0.12] border-emerald-400/45 text-emerald-300',
  paused: 'bg-red-500/[0.12] border-red-400/45 text-red-200',
};
const ALIGN: Record<SpecAlignment, { label: string; tone: string }> = {
  verified: { label: 'Meets its criteria', tone: 'text-emerald-300' },
  partial: { label: 'Some criteria not met', tone: 'text-ember-300' },
  unverified: { label: 'Not verified', tone: 'text-ember-300' },
  'intent-only': { label: 'No criteria yet', tone: 'text-gray-500' },
  pending: { label: 'Criteria set', tone: 'text-gray-400' },
  documented: { label: 'Documented as it behaves today', tone: 'text-sky-300' },
};
const RESULT_ICON = { met: '✓', 'not-met': '✗', 'not-checked': '○' } as const;
const RESULT_TONE = { met: 'text-emerald-400', 'not-met': 'text-red-400', 'not-checked': 'text-gray-500' } as const;

function useSpec(projectId: string, version: number) {
  const [spec, setSpec] = useState<ProjectSpec | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    api.getProjectSpec(projectId).then((s) => { if (live) { setSpec(s); setError(''); } }).catch((e) => live && setError(errText(e)));
    return () => { live = false; };
  }, [projectId, version]);
  return { spec, error };
}

function Tile({ value, label, tone = 'text-gray-100' }: { value: React.ReactNode; label: string; tone?: string }) {
  return (
    <div className="rounded-[14px] border border-white/[0.1] bg-gl-surface/60 px-4 py-3 min-w-[120px]">
      <div className={`font-display text-[26px] font-semibold leading-tight ${tone}`}>{value}</div>
      <div className="text-[12px] text-gray-500">{label}</div>
    </div>
  );
}

// ── the docs bar ───────────────────────────────────────────────────────────────

export function DocsBar({ project, onChanged }: { project: Project; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const repo = project.primaryRepo || project.cartridges?.[0] || '';
  const publish = async () => {
    setBusy(true); setErr(''); setMsg('');
    try {
      const r = await api.publishProjectDocs(project.id);
      setMsg(r.written.length ? `Wrote ${r.written.length} file${r.written.length === 1 ? '' : 's'}${r.unchanged.length ? `, ${r.unchanged.length} unchanged` : ''}.` : 'Already up to date.');
      onChanged();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  const toggle = async () => {
    try { await api.updateProject(project.id, { docsAutoPublish: !project.docsAutoPublish }); onChanged(); } catch (e) { setErr(errText(e)); }
  };
  return (
    <div className="flex items-center justify-between gap-3 flex-wrap rounded-[14px] border border-white/[0.1] bg-gl-surface/60 px-4 py-3">
      <div className="min-w-0 text-[13px] text-gray-400">
        <span className="text-gray-300">docs/product/</span>
        {repo ? <span> in <span className="text-gray-300">{repo.split(/[\\/]/).pop()}</span></span> : <span className="text-ember-300"> — add a repo to the project first</span>}
        <span className="text-gray-500"> · spec, a page per feature, roadmap, changelog, architecture · </span>
        {project.docsPublishedAt ? <span>published {ago(project.docsPublishedAt)}</span> : <span className="text-gray-500">not published yet</span>}
        {msg && <span className="text-emerald-400"> · {msg}</span>}
        {(err || project.docsPublishError) && <div className="text-[12px] text-ember-300 mt-0.5">{err || `Last publish failed: ${project.docsPublishError}`}</div>}
      </div>
      <div className="flex items-center gap-3">
        <label className="flex items-center gap-1.5 text-[12px] text-gray-400 cursor-pointer" title="Rewrite docs/product/ whenever a feature changes: a plan accepted, a feature delivered or marked done, the list or the changelog edited">
          <input type="checkbox" className="accent-neon-500" checked={!!project.docsAutoPublish} onChange={toggle} disabled={!repo} />
          Keep in sync
        </label>
        <button onClick={publish} disabled={busy || !repo} className={quietBtn}>{busy ? 'Publishing…' : 'Publish now'}</button>
      </div>
    </div>
  );
}

// ── Spec ───────────────────────────────────────────────────────────────────────

function FeatureSpecCard({ f, onOpen }: { f: SpecFeature; onOpen: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const a = ALIGN[f.alignment];
  return (
    <div className="rounded-[14px] border border-white/[0.1] bg-gl-surface/60">
      <button type="button" onClick={() => setOpen((o) => !o)} className="w-full text-left px-3 py-2.5 flex items-center gap-3">
        <span className={`text-[11px] px-1.5 py-0.5 rounded-full border whitespace-nowrap ${STATUS_TONE[f.status]}`}>{STATUS_LABEL[f.status]}</span>
        <span className="flex-1 min-w-0 text-[13px] text-gray-100 truncate">{f.name}</span>
        {f.criteria.length > 0 && (
          <span className="flex items-center gap-0.5 text-[13px]" title={`${f.criteriaMet} of ${f.criteria.length} criteria met`}>
            {f.criteria.map((c) => <span key={c.id} className={RESULT_TONE[c.result]}>{RESULT_ICON[c.result]}</span>)}
          </span>
        )}
        <span className={`text-[12px] whitespace-nowrap ${a.tone}`}>{a.label}</span>
        <span className="text-gray-500 text-[12px]">{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div className="px-3 pb-3 space-y-3 border-t border-white/[0.05] pt-3">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <h5 className="text-[11px] text-gray-500 uppercase tracking-[0.12em] mb-1">Intent</h5>
              <p className="text-[13px] text-gray-300 leading-relaxed">{f.intent.summary || <span className="text-gray-500 italic">Written when the feature is scoped.</span>}</p>
              {f.intent.doneWhen && <p className="text-[13px] text-gray-400 mt-1"><span className="text-gray-500">Done when: </span>{f.intent.doneWhen}</p>}
              {f.intent.outOfScope && <p className="text-[12px] text-gray-500 mt-1 whitespace-pre-wrap"><span className="text-gray-500">Out of scope: </span>{f.intent.outOfScope}</p>}
            </div>
            <div>
              <h5 className="text-[11px] text-gray-500 uppercase tracking-[0.12em] mb-1">Delivered</h5>
              {f.delivery ? (
                <div className="text-[13px] text-gray-400 space-y-1">
                  <p>
                    {f.delivery.reportStatus && <span className="text-gray-200">{f.delivery.reportStatus} · </span>}
                    {f.delivery.workflows.join(' → ')}
                    {f.delivery.costUsd > 0 && <span className="text-emerald-400"> · ${f.delivery.costUsd.toFixed(2)}</span>}
                    {f.delivery.finishedAt && <span> · {day(f.delivery.finishedAt)}</span>}
                  </p>
                  {f.delivery.summary && <p className="text-gray-300 leading-relaxed">{f.delivery.summary}</p>}
                  {f.delivery.openItems.length > 0 && <p className="text-ember-300">{f.delivery.openItems.length} open item{f.delivery.openItems.length === 1 ? '' : 's'}</p>}
                </div>
              ) : <p className="text-[13px] text-gray-500 italic">{f.status === 'existing' ? 'Already in the product when the project was taken on.' : 'Not built yet.'}</p>}
            </div>
          </div>
          <div>
            <h5 className="text-[11px] text-gray-500 uppercase tracking-[0.12em] mb-1">Acceptance criteria — intent vs what NeonCore found</h5>
            {f.criteria.length === 0 ? (
              <p className="text-[13px] text-gray-500 italic">None yet — there is nothing to check the delivered work against. Scoping the feature writes them.</p>
            ) : (
              <ul className="space-y-1.5">
                {f.criteria.map((c) => (
                  <li key={c.id} className="text-[13px] flex gap-2">
                    <span className={`${RESULT_TONE[c.result]} w-3`}>{RESULT_ICON[c.result]}</span>
                    <div className="min-w-0">
                      <span className="text-gray-500 font-mono text-[12px] mr-1">{c.id}</span>
                      <span className="text-gray-200">{c.text}</span>
                      {c.expect && <div className="text-gray-500">Expected: {c.expect}</div>}
                      {c.evidence && <div className="text-gray-500 truncate" title={c.evidence}>{c.verify === 'test' ? 'Test' : 'Review'}: {c.evidence}</div>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {f.status !== 'existing' && <button onClick={() => onOpen(f.id)} className="text-[12px] text-neon-400 hover:text-neon-300">Open the feature →</button>}
        </div>
      )}
    </div>
  );
}

type SpecFilter = 'all' | 'gaps' | 'building' | 'done' | 'planned' | 'existing';

/** What a group holds, in the words an executive reads — "12 existing · 2 planned · 1 in progress". */
function groupMix(c: SpecGroup['counts']): string {
  return [
    c.existing ? `${c.existing} existing` : '', c.done ? `${c.done} done` : '', c.building ? `${c.building} in progress` : '',
    c.planned ? `${c.planned} planned` : '', c.gaps ? `${c.gaps} with gaps` : '',
  ].filter(Boolean).join(' · ');
}

/**
 * One capability group: its name, what it does, how much is in it — collapsed, that is the whole
 * executive read. Open, its features, split by sub-area.
 */
function SpecGroupSection({ g, shown, open, onToggle, onOpenFeature }: {
  g: SpecGroup; shown: Map<string, SpecFeature>; open: boolean; onToggle: () => void; onOpenFeature: (id: string) => void;
}) {
  const sections = g.sections.map((s) => ({ name: s.name, features: s.featureIds.map((id) => shown.get(id)).filter((f): f is SpecFeature => !!f) }))
    .filter((s) => s.features.length);
  const n = sections.reduce((a, s) => a + s.features.length, 0);
  if (!n) return null;
  const subs = g.sections.map((s) => s.name).filter(Boolean);
  return (
    <section className="rounded-[14px] border border-white/[0.1] bg-white/[0.02]">
      <button type="button" onClick={onToggle} className="w-full text-left px-4 py-3 flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-baseline gap-2 flex-wrap">
            <h4 className="font-display text-[15px] font-semibold text-gray-100">{g.name}</h4>
            <span className="text-[12px] text-gray-500">{n === g.counts.features ? n : `${n} of ${g.counts.features}`} feature{g.counts.features === 1 ? '' : 's'}</span>
          </div>
          {g.summary && <p className="text-[13px] text-gray-300 mt-0.5">{g.summary}</p>}
          <p className="text-[12px] text-gray-500 mt-0.5 truncate">
            {groupMix(g.counts)}{subs.length > 0 && <span> — {subs.join(' · ')}</span>}
          </p>
        </div>
        <span className="text-gray-500 text-[12px] pt-1">{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div className="px-3 pb-3 space-y-3">
          {sections.map((s) => (
            <div key={s.name || '-'}>
              {s.name && <div className="text-[11px] text-gray-500 uppercase tracking-[0.12em] mb-1 px-1">{s.name}</div>}
              <div className="space-y-1.5">{s.features.map((f) => <FeatureSpecCard key={f.id} f={f} onOpen={onOpenFeature} />)}</div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function SpecTab({ project, version, onOpenFeature }: {
  project: Project; version: number; onOpenFeature: (id: string) => void;
}) {
  const { spec, error } = useSpec(project.id, version);
  const [filter, setFilter] = useState<SpecFilter>('all');
  // Which capability groups are open; null = the default (all open for a short list, all closed for a long one).
  const [openGroups, setOpenGroups] = useState<Set<string> | null>(null);
  if (error) return <p className="text-[13px] text-ember-300">{error}</p>;
  if (!spec) return <p className="text-[13px] text-gray-500">Loading…</p>;
  const t = spec.totals;
  // A server older than the dashboard (it is served from server/public, so a rebuild lands before a
  // restart) sends no groups — the list then reads flat rather than not at all.
  const groups = spec.groups ?? [];
  // Built (delivered or done) and not matching its intent: criteria unmet or unchecked, or none to check.
  const isGap = (f: SpecFeature) => (f.status === 'done' || f.status === 'delivered')
    && (f.alignment === 'partial' || f.alignment === 'unverified' || f.alignment === 'intent-only');
  const shown = spec.features.filter((f) => filter === 'all' ? true
    : filter === 'gaps' ? isGap(f)
    : filter === 'building' ? ['in-progress', 'delivered', 'paused'].includes(f.status)
    : f.status === filter);
  const chips: [SpecFilter, string, number][] = [
    ['all', 'All', spec.features.length],
    ['gaps', 'Needs attention', spec.features.filter(isGap).length],
    ['building', 'In progress', t.inProgress + t.delivered + t.paused],
    ['done', 'Done', t.done],
    ['planned', 'Planned', t.planned],
    ['existing', 'Existing', t.existing],
  ];
  return (
    <div className="space-y-4">
      <TabHeading name="Spec" question="what the product does, and whether it's proven" />
      <div className="flex gap-2 flex-wrap">
        <Tile value={`${t.done}/${t.features - t.existing}`} label="planned features done" />
        <Tile value={t.verified} label="meet every criterion" tone="text-emerald-300" />
        <Tile value={t.gaps} label="delivered with gaps" tone={t.gaps ? 'text-ember-300' : 'text-gray-100'} />
        <Tile value={t.intentOnly} label="built without criteria" tone={t.intentOnly ? 'text-ember-300' : 'text-gray-100'} />
        {t.existing > 0 && <Tile value={t.existing} label="already in the product" tone="text-sky-200" />}
      </div>
      <p className="text-[13px] text-gray-500 max-w-2xl">
        The spec is every feature's <span className="text-gray-300">intent</span> (what was agreed when it was scoped) beside the
        <span className="text-gray-300"> evidence</span> for each acceptance criterion (NeonCore's own test runs and the independent
        reviewer's verdicts). It is generated from the records, so it is always current.
      </p>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex gap-1.5 flex-wrap">
          {chips.map(([k, label, n]) => (
            <button key={k} onClick={() => setFilter(k)}
              className={`text-[12px] px-2.5 h-9 rounded-[10px] border ${filter === k ? 'bg-neon-500/20 border-neon-500/60 text-neon-50' : 'bg-white/[0.03] border-white/10 text-gray-400 hover:text-gray-200'}`}>
              {label} <span className="text-gray-500">{n}</span>
            </button>
          ))}
        </div>
        <a href={docUrl(project.id, 'spec', { download: true })} className="text-[12px] text-gray-400 hover:text-gray-200">Download spec (.md)</a>
      </div>
      {groups.length > 0 && shown.length > 0 ? (() => {
        const opened = openGroups ?? new Set(spec.features.length <= 20 ? groups.map((g) => g.name) : []);
        const byId = new Map(shown.map((f) => [f.id, f]));
        const toggle = (name: string) => { const next = new Set(opened); if (next.has(name)) next.delete(name); else next.add(name); setOpenGroups(next); };
        const allOpen = groups.every((g) => opened.has(g.name));
        return (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[12px] text-gray-500">
              <span>{groups.length} capabilit{groups.length === 1 ? 'y' : 'ies'}</span>
              <button className="hover:text-gray-300" onClick={() => setOpenGroups(new Set(allOpen ? [] : groups.map((g) => g.name)))}>
                {allOpen ? 'Collapse all' : 'Expand all'}
              </button>
            </div>
            {groups.map((g) => (
              <SpecGroupSection key={g.name} g={g} shown={byId} open={opened.has(g.name)} onToggle={() => toggle(g.name)} onOpenFeature={onOpenFeature} />
            ))}
          </div>
        );
      })() : (
        <div className="space-y-1.5">
          {shown.length === 0 ? <p className="text-[13px] text-gray-500">Nothing here.</p> : shown.map((f) => <FeatureSpecCard key={f.id} f={f} onOpen={onOpenFeature} />)}
        </div>
      )}
    </div>
  );
}

// ── Roadmap ────────────────────────────────────────────────────────────────────

type Lane = 'todo' | 'progress' | 'qa' | 'done';
/** Done as a feature, waiting for its epic's QA: on the Board it sits in QA, under its epic. */
const waitsOnEpic = (f: SpecFeature) => f.status === 'done' && (f.epicQa === 'open' || f.epicQa === 'waiting');
/** The Board, left to right — where the work is. Placed by the server (lib/project-spec.ts placeColumns). */
export const BOARD_COLUMNS: { key: Lane; title: string; empty: string; hint: string }[] = [
  { key: 'todo', title: 'To do', empty: 'Nothing waiting.', hint: 'Not started' },
  { key: 'progress', title: 'In Progress', empty: 'Nothing in progress.', hint: 'Its pipeline is running, or waits on a decision' },
  { key: 'qa', title: 'QA', empty: 'Nothing waiting for sign-off.', hint: 'Delivered — check it, then mark it done' },
  { key: 'done', title: 'Done', empty: 'Nothing finished yet.', hint: 'Marked done' },
];
const LANES = BOARD_COLUMNS;
/** Chart or Board: the Roadmap tab opens on the last one used. */
export const ROADMAP_TAB_KEY = 'neoncore.roadmap.tab';
function readRoadmapTab(): 'chart' | 'board' { try { return window.localStorage.getItem(ROADMAP_TAB_KEY) === 'board' ? 'board' : 'chart'; } catch { return 'chart'; } }

/** The columns, as the server placed each feature (lib/project-spec.ts) — the page and the exports agree. */
function lanesOf(features: SpecFeature[]): Record<Lane, SpecFeature[]> {
  const r: Record<Lane, SpecFeature[]> = { todo: [], progress: [], qa: [], done: [] };
  // An older server still says Now / Next / Later: where that work is on this board.
  const OLD: Record<string, Lane> = { now: 'progress', next: 'todo', later: 'todo' };
  for (const f of features) if (f.column) (r[(OLD[f.column] ?? f.column) as Lane] ?? r.todo).push(f);
  r.done.sort((a, b) => String(b.completedAt).localeCompare(String(a.completedAt)));
  return r;
}

export function RoadmapTab({ project, agents = [], version, onOpenFeature, onChanged }: {
  project: Project; agents?: Agent[]; version: number; onOpenFeature: (id: string) => void; onChanged: () => void;
}) {
  const { spec, error } = useSpec(project.id, version);
  const { imports, load: loadImports } = useImports(project.id, version);
  const planReady = imports?.find((i) => i.status !== 'superseded' && i.parts.includes('plan'))?.status === 'ready';
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<Lane | null>(null);
  const [err, setErr] = useState('');
  // The plan (vision → epics → features, as a route) is the chart; the four columns are its board.
  const [view, setViewState] = useState<'chart' | 'board'>(readRoadmapTab);
  const setView = (v: 'chart' | 'board') => { setViewState(v); try { window.localStorage.setItem(ROADMAP_TAB_KEY, v); } catch { /* not remembered */ } };
  if (error) return <p className="text-[13px] text-ember-300">{error}</p>;
  if (!spec) return <p className="text-[13px] text-gray-500">Loading…</p>;
  const lanes = lanesOf(spec.features);
  const t = spec.totals;
  const total = t.features - t.existing;

  /**
   * Put a feature in a column. Done is a status — moving there marks it done (its changelog entry is
   * written), moving out of it reopens it. The other columns are a placement the person chooses;
   * "automatic" hands it back to the rule.
   */
  const passQa = async (epicId: string) => {
    setErr('');
    try { await api.setEpicQa(epicId, true); onChanged(); } catch (e) { setErr(errText(e)); }
  };
  const move = async (f: SpecFeature, to: Lane | 'auto') => {
    setErr('');
    try {
      if (to === 'done') {
        if (waitsOnEpic(f)) { setErr(`"${f.name}" is done; it moves to Done when its epic passes QA — press "Passed QA" on ${f.epicName} in the QA column.`); return; }
        if (f.status === 'done') return;
        if (!confirm(`Mark "${f.name}" done? Its changelog entry is written from its records.`)) return;
        await api.updateGoal(f.id, { status: 'achieved', roadmapLane: '' });
        celebrateFeature(f.name);
      } else if (f.status === 'done') {
        await api.updateGoal(f.id, { status: 'active', roadmapLane: to === 'auto' ? '' : to });
      } else {
        await api.updateGoal(f.id, { roadmapLane: to === 'auto' ? '' : to });
      }
      onChanged();
    } catch (e) { setErr(errText(e)); }
  };

  const card = (f: SpecFeature, laneKey: Lane) => {
    const lane = { key: laneKey };
    return (
                  <div
                    key={f.id}
                    data-board-card={f.id}
                    draggable
                    onDragStart={(e) => { e.dataTransfer.setData('text/plain', f.id); e.dataTransfer.effectAllowed = 'move'; setDragging(f.id); }}
                    onDragEnd={() => { setDragging(null); setOver(null); }}
                    className={`rounded-[14px] border border-white/[0.1] bg-gl-surface/60 hover:border-white/[0.2] px-3.5 py-3 cursor-grab active:cursor-grabbing ${dragging === f.id ? 'opacity-40' : ''}`}
                  >
                    <div className="flex items-start gap-2">
                      <button onClick={() => onOpenFeature(f.id)} className="flex-1 min-w-0 text-left text-[14px] font-semibold text-gray-100 hover:text-white">{f.name}</button>
                      <select
                        aria-label={`Move ${f.name}`}
                        value=""
                        onChange={(e) => { const v = e.target.value as Lane | 'auto'; if (v) move(f, v); }}
                        className="glass-input text-[11px] text-gray-300 rounded-[8px] px-1.5 py-1 cursor-pointer"
                      >
                        <option value="">Move…</option>
                        {LANES.filter((l) => l.key !== lane.key).map((l) => <option key={l.key} value={l.key}>to {l.title}</option>)}
                        {f.lane && f.status !== 'done' && <option value="auto">back to automatic</option>}
                      </select>
                    </div>
                    {f.intent.summary && <div className="text-[12px] text-gray-500 mt-0.5 line-clamp-2">{f.intent.summary}</div>}
                    <div className="flex gap-1.5 flex-wrap mt-1.5 text-[11px]">
                      {f.lane && f.status !== 'done' && <span className="px-1.5 py-0.5 rounded-full bg-white/[0.06] text-gray-400" title="You placed it here — the automatic rule no longer moves it">placed</span>}
                      {f.lane && f.lane !== 'progress' && ['in-progress', 'paused'].includes(f.status) && <span className="px-1.5 py-0.5 rounded-full bg-neon-500/[0.16] text-neon-200">pipeline running</span>}
                      {f.status === 'paused' && <span className="px-1.5 py-0.5 rounded-full bg-red-500/[0.14] text-red-200">needs a decision</span>}
                      {f.status === 'delivered' && <span className="px-1.5 py-0.5 rounded-full bg-ember-500/[0.14] text-ember-300">awaiting sign-off</span>}
                      {f.criteria.length > 0 && f.status !== 'planned' && (
                        <span className={`px-1.5 py-0.5 rounded-full ${f.criteriaMet === f.criteria.length ? 'bg-emerald-400/[0.12] text-emerald-300' : 'bg-white/[0.06] text-gray-400'}`}>
                          {f.criteriaMet}/{f.criteria.length} criteria
                        </span>
                      )}
                      {f.targetDate && <span className="px-1.5 py-0.5 rounded-full bg-white/[0.06] text-gray-400">target {f.targetDate}</span>}
                      {f.status === 'done' && f.completedAt && <span className="px-1.5 py-0.5 rounded-full bg-emerald-400/[0.12] text-emerald-300">done {day(f.completedAt)}</span>}
                      {waitsOnEpic(f) && <span data-qa-waiting className="px-1.5 py-0.5 rounded-full bg-violet-500/[0.16] text-violet-200" title="Done as a feature; it moves to Done when its epic passes QA">waiting for epic QA</span>}
                    </div>
                  </div>
    );
  };
  /** QA: features delivered and waiting for sign-off, then — per epic — its done features waiting for the epic's QA. */
  const qaColumn = (items: SpecFeature[], laneKey: Lane) => {
    const epics = [...new Map(items.filter(waitsOnEpic).map((f) => [f.epicId ?? '', f.epicName ?? ''])).entries()];
    return (
      <>
        {items.filter((f) => !waitsOnEpic(f)).map((f) => card(f, laneKey))}
        {epics.map(([epicId, epicName]) => {
          const mine = items.filter((f) => waitsOnEpic(f) && f.epicId === epicId);
          const left = spec.features.filter((x) => x.epicId === epicId && x.status !== 'done' && x.status !== 'existing').length;
          const ready = mine[0]?.epicQa === 'waiting';
          return (
            <div key={epicId} data-epic-qa={epicId} className="rounded-[14px] border border-dashed border-violet-400/40 bg-violet-500/[0.04] p-2 space-y-2">
              <div className="px-1 space-y-1.5">
                <span className="block text-[12px] font-semibold text-violet-200 truncate" title={`${epicName}: its done features wait for the epic's QA`}>🧪 {epicName}</span>
                {/* Its QA run, why Passed QA is refused, Run QA — the same controls as the route's epic card. */}
                {ready && <EpicQaControls compact epicId={epicId} epicName={epicName} qa="waiting" onPassQa={() => void passQa(epicId)} onChanged={onChanged} />}
              </div>
              {!ready && <p className="text-[11px] text-gray-500 px-1">{left} feature{left === 1 ? '' : 's'} still to finish</p>}
              <EpicTime epicId={epicId} />
              {mine.map((f) => card(f, laneKey))}
            </div>
          );
        })}
      </>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <p className="text-[13px] text-gray-400">
          {t.done} of {total} features done · {t.inProgress + t.paused + t.delivered} in progress · {t.planned} to go
          {t.verified > 0 && <> · <span className="text-emerald-300">{t.verified} verified against their criteria</span></>}
        </p>
        <div className="flex items-center gap-2">
          <div role="tablist" aria-label="Roadmap view" className="inline-flex rounded-[10px] border border-white/[0.12] overflow-hidden mr-1">
            {(['chart', 'board'] as const).map((v) => (
              <button key={v} role="tab" aria-selected={view === v} onClick={() => setView(v)}
                className={`h-10 px-3.5 text-[13px] font-semibold ${view === v ? 'bg-neon-500/15 text-neon-200' : 'text-gray-400 hover:text-gray-200'}`}>
                {v === 'chart' ? 'Chart' : 'Board'}
              </button>
            ))}
          </div>
          <a href={docUrl(project.id, 'roadmap', { html: true })} target="_blank" rel="noreferrer" className={primaryBtn}>Open shareable page</a>
          <a href={docUrl(project.id, 'roadmap', { html: true, download: true })} className={quietBtn}>Download .html</a>
          <a href={docUrl(project.id, 'roadmap', { download: true })} className={quietBtn}>.md</a>
        </div>
      </div>
      {total > 0 && (
        <div className="h-1.5 bg-neon-500/10 rounded-full overflow-hidden">
          <div className="h-full bg-emerald-500/80 rounded-full" style={{ width: `${Math.round((t.done / total) * 100)}%` }} />
        </div>
      )}
      {err && <p className="text-[13px] text-ember-300">{err}</p>}
      {view === 'chart' && (
        <RoadmapDeck>
          <RoadmapChart project={project} version={version} onOpenFeature={onOpenFeature} onChanged={onChanged}
            toolbar={(
              <>
                <button type="button" onClick={() => setView('board')} title={`Back to ${project.name}`}
                  className="h-9 px-3 rounded-[9px] border border-[rgba(96,160,255,0.35)] bg-[rgba(6,12,26,0.85)] text-[12px] font-semibold text-gray-200 hover:text-white hover:border-[rgba(96,160,255,0.7)] whitespace-nowrap">
                  ← Board
                </button>
                <button type="button" onClick={() => setView('board')}
                  title="Upload a spec, epics or roadmap document — a cartridge turns it into epics and features on this roadmap"
                  className="h-9 px-3 rounded-[9px] border border-[#7C6CFF]/60 bg-[#7C6CFF]/20 text-[12px] font-semibold text-violet-100 hover:bg-[#7C6CFF]/30 whitespace-nowrap">
                  {planReady ? '✦ Review the plan' : '✦ Plan from a document'}
                </button>
              </>
            )} />
        </RoadmapDeck>
      )}
      {view === 'board' && <>
      <MissionBriefing project={project} agents={agents} imports={imports} loadImports={loadImports} onChanged={onChanged}
        renderReview={(imp, done, cancel) => <ImportReview key={imp.id} imp={imp} onCancel={cancel} onApplied={done} />} />
      <PlanFromDocument project={project} agents={agents} imports={imports} load={loadImports} onChanged={onChanged} />
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        {LANES.map((lane) => {
          const items = lanes[lane.key];
          return (
            <div
              key={lane.key}
              data-board-column={lane.key}
              onDragOver={(e) => { if (dragging) { e.preventDefault(); setOver(lane.key); } }}
              onDragLeave={() => setOver((o) => (o === lane.key ? null : o))}
              onDrop={(e) => {
                e.preventDefault();
                const f = spec.features.find((x) => x.id === e.dataTransfer.getData('text/plain'));
                setDragging(null); setOver(null);
                if (f) move(f, lane.key);
              }}
              className={`rounded-[18px] p-4 border bg-gl-code/70 transition-colors ${over === lane.key ? 'border-neon-500/70 shadow-[0_0_20px_rgba(90,174,255,0.25)]' : 'border-white/[0.08]'}`}
            >
              <h4 className="text-[12px] text-gray-500 uppercase tracking-[0.12em] mb-3" title={lane.hint}>{lane.title} <span className="text-gray-500">{items.length}</span></h4>
              <div className="space-y-2 min-h-[48px]">
                {items.length === 0 ? <p className="text-[13px] text-gray-500 italic">{dragging ? 'Drop here' : lane.empty}</p> : (lane.key === 'qa' ? qaColumn(items, lane.key) : items.map((f) => card(f, lane.key)))}
              </div>
            </div>
          );
        })}
      </div>
      <p className="text-[12px] text-gray-500">
        Drag a feature to another column, or use Move… on its card. Without a placement a feature is where its work is: To do until it starts,
        In Progress while its pipeline runs, QA once it is delivered and waits for your sign-off. Moving to Done marks it done; moving out of Done reopens it.
      </p>
      </>}
    </div>
  );
}

// ── Changelog ──────────────────────────────────────────────────────────────────

const KIND_LABEL: Record<ChangeKind, string> = { added: 'Added', changed: 'Changed', fixed: 'Fixed', removed: 'Removed', security: 'Security' };
const KIND_TONE: Record<ChangeKind, string> = {
  added: 'bg-emerald-400/[0.12] text-emerald-300', changed: 'bg-sky-900/30 text-sky-200', fixed: 'bg-amber-900/30 text-ember-300',
  removed: 'bg-red-900/30 text-red-300', security: 'bg-fuchsia-900/30 text-fuchsia-200',
};

function EntryEditor({ initial, onSave, onCancel }: { initial?: Partial<ChangelogEntry>; onSave: (d: { kind: ChangeKind; title: string; body: string }) => Promise<void>; onCancel: () => void }) {
  const [kind, setKind] = useState<ChangeKind>(initial?.kind ?? 'added');
  const [title, setTitle] = useState(initial?.title ?? '');
  const [body, setBody] = useState(initial?.body ?? '');
  const [busy, setBusy] = useState(false);
  return (
    <div className="space-y-2 rounded-[14px] border border-white/[0.1] bg-gl-code p-3">
      <div className="flex gap-2">
        <select value={kind} onChange={(e) => setKind(e.target.value as ChangeKind)} className="glass-input rounded-[10px] px-2 py-1.5 text-[13px] text-gray-200">
          {(Object.keys(KIND_LABEL) as ChangeKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
        </select>
        <input className={input} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What changed, in a few words" autoFocus />
      </div>
      <textarea rows={3} className={input} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Details (optional) — a sentence, or lines starting with - " />
      <div className="flex gap-2">
        <button disabled={busy || !title.trim()} className={primaryBtn}
          onClick={async () => { setBusy(true); try { await onSave({ kind, title: title.trim(), body }); } finally { setBusy(false); } }}>Save</button>
        <button onClick={onCancel} className="px-3 py-1.5 text-[13px] text-gray-400 hover:text-gray-200">Cancel</button>
      </div>
    </div>
  );
}

export function ChangelogTab({ project, version, onChanged }: { project: Project; version: number; onChanged: () => void }) {
  const [entries, setEntries] = useState<ChangelogEntry[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [release, setRelease] = useState('');
  const [err, setErr] = useState('');
  const load = useCallback(() => api.getProjectChangelog(project.id).then((d) => setEntries(d.entries)).catch((e) => setErr(errText(e))), [project.id]);
  useEffect(() => { load(); }, [load, version]);
  const act = async (fn: () => Promise<unknown>) => { setErr(''); try { await fn(); await load(); onChanged(); } catch (e) { setErr(errText(e)); } };

  const groups = useMemo(() => {
    const m = new Map<string, ChangelogEntry[]>();
    for (const e of entries ?? []) { const k = e.release || ''; if (!m.has(k)) m.set(k, []); m.get(k)!.push(e); }
    return [...m.entries()];
  }, [entries]);
  const unreleased = (entries ?? []).filter((e) => !e.release).length;

  if (!entries) return <p className="text-[13px] text-gray-500">Loading…</p>;
  return (
    <div className="space-y-4">
      <CaptainsLogHeader projectId={project.id} projectName={project.name} entries={entries} inFlight={project.featuresActive ?? 0}
        downloadHref={docUrl(project.id, 'changelog', { download: true })} />
      <p className="text-[13px] text-gray-500 max-w-xl">An entry is written when a feature is marked done, from its report. Edit them, add your own, and cut a release when they ship.</p>
      <div className="flex items-center gap-2 flex-wrap">
        {!adding && <button onClick={() => setAdding(true)} className={quietBtn}>+ Add an entry</button>}
        <div className="flex items-center gap-2 ml-auto">
          <input value={release} onChange={(e) => setRelease(e.target.value)} placeholder="Version, e.g. 1.4.0"
            className="glass-input rounded-[10px] px-2.5 py-1.5 text-[13px] text-gray-200 placeholder-gray-500 w-40" />
          <button disabled={!release.trim() || unreleased === 0} className={primaryBtn}
            onClick={() => act(async () => { await api.releaseChangelog(project.id, release.trim()); setRelease(''); })}
            title={unreleased ? `Ship the ${unreleased} unreleased entr${unreleased === 1 ? 'y' : 'ies'} in this version` : 'Nothing unreleased'}>
            Cut release{unreleased ? ` · ${unreleased}` : ''}
          </button>
        </div>
      </div>
      {err && <p className="text-[13px] text-ember-300">{err}</p>}
      {adding && <EntryEditor onCancel={() => setAdding(false)} onSave={(d) => act(async () => { await api.addChangelogEntry(project.id, d); setAdding(false); })} />}
      {groups.length === 0 && !adding && <p className="text-[13px] text-gray-500 italic">Nothing yet — mark a feature done and its entry appears here, or generate the history so far with AI above.</p>}
      {groups.map(([rel, list]) => (
        <div key={rel || 'unreleased'}>
          <h4 className="text-[13px] text-gray-300 font-semibold mb-2">{rel ? `${rel}` : 'Unreleased'}{rel && list[0].releasedAt && <span className="text-gray-500 font-normal"> — {day(list[0].releasedAt)}</span>}</h4>
          <div className="space-y-1.5">
            {list.map((e) => editing === e.id ? (
              <EntryEditor key={e.id} initial={e} onCancel={() => setEditing(null)}
                onSave={(d) => act(async () => { await api.updateChangelogEntry(project.id, e.id, d); setEditing(null); })} />
            ) : (
              <div key={e.id} className="group rounded-[14px] border border-white/[0.1] bg-gl-surface/60 px-3 py-2 flex gap-3">
                <span className={`text-[11px] h-fit px-1.5 py-0.5 rounded ${KIND_TONE[e.kind]}`}>{KIND_LABEL[e.kind]}</span>
                <div className="flex-1 min-w-0">
                  <div className="text-[13px] text-gray-100">{e.title}{e.goalId && <span className="text-[11px] text-gray-500 ml-2">from the feature</span>}</div>
                  {e.body && <div className="prose prose-invert prose-sm max-w-none text-[13px] text-gray-400"><Markdown remarkPlugins={[remarkGfm]}>{e.body}</Markdown></div>}
                </div>
                <div className="flex gap-2 opacity-0 group-hover:opacity-100 transition-opacity text-[12px]">
                  <button onClick={() => setEditing(e.id)} className="text-gray-500 hover:text-gray-200">Edit</button>
                  <button onClick={() => { if (confirm('Delete this entry?')) act(() => api.deleteChangelogEntry(project.id, e.id)); }} className="text-gray-500 hover:text-red-400">Delete</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Refresh from code ──────────────────────────────────────────────────────────

/**
 * What a cartridge can be asked to write from the codebase (server lib/project-import.ts). Each tab asks
 * for its own part; the Architecture tab can ask for any mix — the "first time in NeonCore" case.
 */
const PARTS: { key: ImportPart; label: string; hint: string }[] = [
  { key: 'architecture', label: 'Architecture', hint: 'a page with diagrams: components, how data flows, the stack, where the tests are' },
  { key: 'features', label: 'Existing features + specs', hint: 'what the product already does, each with acceptance criteria for how it behaves today' },
  { key: 'changelog', label: 'Changelog', hint: 'the history of what shipped — from git commits and tags, and any CHANGELOG already there' },
  { key: 'backlog', label: 'Backlog', hint: 'work the code points at — TODOs, half-built paths — offered as planned features' },
  { key: 'plan', label: 'Plan', hint: 'the vision, epics and planned features read from an uploaded document' },
];
const partsText = (parts: ImportPart[]) => {
  const names = parts.map((k) => PARTS.find((x) => x.key === k)!.label.toLowerCase());
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] ?? '';
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** "Format cents as dollars." says nothing more than the name "Format cents as dollars". */
const sameText = (a: string, b: string) => a.trim().replace(/[.\s]+$/, '').toLowerCase() === b.trim().replace(/[.\s]+$/, '').toLowerCase();

function useImports(projectId: string, version: number) {
  const [imports, setImports] = useState<ProjectImport[] | null>(null);
  const load = useCallback(() => api.getProjectImports(projectId).then(setImports).catch(() => setImports([])), [projectId]);
  useEffect(() => { load(); }, [load, version]);
  const waiting = imports?.[0]?.status === 'pending';
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [waiting, load]);
  return { imports, load };
}

/** The proposal, item by item. Nothing reaches the project until Apply — and only what is ticked. */
function ImportReview({ imp, onApplied, onCancel }: { imp: ProjectImport; onApplied: () => void; onCancel: () => void }) {
  const p = imp.proposal!;
  const [arch, setArch] = useState(p.architecture);
  const [useArch, setUseArch] = useState(!!p.architecture);
  const page = p.architectureHtml ?? '';
  const [usePage, setUsePage] = useState(!!page);
  const [features, setFeatures] = useState<Set<string>>(() => new Set(p.features.map((f) => f.name)));
  const [backlog, setBacklog] = useState<Set<string>>(() => new Set());
  const [changes, setChanges] = useState<Set<string>>(() => new Set(p.changelog.map((c) => c.id)));
  // The plan read from a document: everything ticked to start — the person came here to build the roadmap.
  const plan = p.plan ?? { vision: '', epics: [], features: [] };
  const [vision, setVision] = useState(plan.vision);
  const [useVision, setUseVision] = useState(!!plan.vision);
  const [epics, setEpics] = useState<Set<string>>(() => new Set(plan.epics.filter((e) => !e.existing).map((e) => e.name)));
  const [planned, setPlanned] = useState<Set<string>>(() => new Set(plan.features.map((f) => f.name)));
  const [projectKeep, setProjectKeep] = useState<Set<string>>(() => new Set(Object.keys(plan.project ?? {})));
  const [fills, setFills] = useState<Set<string>>(() => new Set((plan.updates ?? []).map((f) => f.name)));
  // Each open question starts on the planner's suggestion, marked as left to the agents — change any.
  const [answers, setAnswers] = useState<Record<string, { value: string; delegated: boolean }>>(() =>
    Object.fromEntries((plan.questions ?? []).map((q) => [q.id, { value: q.suggested, delegated: true }])));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, key: string) => {
    const next = new Set(set); if (next.has(key)) next.delete(key); else next.add(key); setter(next);
  };
  // Two levels, as the spec shows them: the capability group ("Gateway"), then its sub-areas.
  const groupName = (area: string | undefined) => (area || '').split(' · ')[0].trim() || 'General';
  const subName = (area: string | undefined) => (area || '').split(' · ').slice(1).join(' · ').trim();
  const groups = [...new Set(p.features.map((f) => groupName(f.area)))];
  const summaryOf = new Map((p.areas ?? []).map((a) => [a.name, a.summary]));
  const releases = [...new Set(p.changelog.map((c) => c.release))];
  const asked = new Set(imp.parts);
  const kept = [
    usePage ? 'the architecture page' : '',
    useArch ? 'the planner notes' : '',
    features.size ? plural(features.size, 'existing feature') : '',
    changes.size ? plural(changes.size, 'changelog entry', 'changelog entries') : '',
    backlog.size ? plural(backlog.size, 'backlog item') : '',
    useVision && vision.trim() ? 'the vision' : '',
    projectKeep.size ? plural(projectKeep.size, 'project field') : '',
    epics.size ? plural(epics.size, 'new epic') : '',
    planned.size ? plural(planned.size, 'roadmap feature') : '',
    fills.size ? plural(fills.size, 'fill-in') : '',
    Object.values(answers).some((a) => a.delegated || a.value.trim()) ? plural(Object.values(answers).filter((a) => a.delegated || a.value.trim()).length, 'answer') : '',
  ].filter(Boolean);
  const apply = async () => {
    setBusy(true); setErr('');
    try {
      await api.applyProjectImport(imp.id, {
        architecture: useArch ? arch : '', architectureHtml: usePage, features: [...features], backlog: [...backlog], changelog: [...changes],
        vision: useVision ? vision : '', epics: [...epics], plan: [...planned],
        updates: [...fills], project: [...projectKeep], answers,
      });
      onApplied();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  const tickAll = (on: boolean, all: string[], setter: (s: Set<string>) => void) => setter(on ? new Set(all) : new Set());
  return (
    <div className="space-y-4 rounded-[18px] panel-live p-4">
      <div>
        <h4 className="text-[13px] text-violet-100 font-semibold">✦ Review what the cartridge wrote — {asked.has('plan') ? `the plan from ${imp.document?.name ?? 'your document'}` : partsText(imp.parts)}</h4>
        <p className="text-[13px] text-gray-400 mt-0.5">{p.message} Nothing is added until you apply — untick anything that is wrong, and edit the text.</p>
        {imp.notes.length > 0 && <p className="text-[12px] text-ember-300 mt-1">Adjusted on arrival: {imp.notes.join('; ')}</p>}
      </div>

      {asked.has('architecture') && (
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-[13px] text-gray-300">
            <input type="checkbox" className="accent-neon-500" checked={usePage} onChange={() => setUsePage((v) => !v)} disabled={!page} />
            Architecture page {page
              ? <span className="text-gray-500">— shown in the Architecture tab; replaces the one the project has</span>
              : <span className="text-gray-500">— none proposed</span>}
          </label>
          {page && usePage && <ArchitectureFrame srcDoc={page} title="Proposed architecture" />}
          <label className="flex items-center gap-2 text-[13px] text-gray-300">
            <input type="checkbox" className="accent-neon-500" checked={useArch} onChange={() => setUseArch((v) => !v)} disabled={!p.architecture} />
            Planner notes {p.architecture
              ? <span className="text-gray-500">— the short text the planner reads when it scopes a feature, editable{useArch ? ' below' : ''}</span>
              : <span className="text-gray-500">— none proposed</span>}
          </label>
          {p.architecture && useArch && <textarea rows={6} className={`${input} font-mono text-[12px]`} value={arch} onChange={(e) => setArch(e.target.value)} />}
        </div>
      )}

      {asked.has('features') && (
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <h5 className="text-[13px] text-gray-300">Already in the product — {features.size} of {p.features.length} kept <span className="text-gray-500">(join the list as existing features, their criteria as documented behaviour)</span></h5>
            {p.features.length > 0 && <button className="text-[12px] text-gray-500 hover:text-gray-300" onClick={() => tickAll(!features.size, p.features.map((f) => f.name), setFeatures)}>{features.size ? 'Untick all' : 'Tick all'}</button>}
          </div>
          {p.features.length === 0 ? <p className="text-[13px] text-gray-500">None proposed.</p> : groups.map((group) => {
            const inGroup = p.features.filter((f) => groupName(f.area) === group);
            const keptHere = inGroup.filter((f) => features.has(f.name)).length;
            const setGroup = (on: boolean) => { const next = new Set(features); for (const f of inGroup) { if (on) next.add(f.name); else next.delete(f.name); } setFeatures(next); };
            return (
            <div key={group} className="mb-3 rounded-[12px] border border-white/[0.08] px-3 py-2">
              <div className="flex items-baseline justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-[13px] font-semibold text-gray-100">{group}</span>
                  <span className="text-[12px] text-gray-500"> — {keptHere} of {inGroup.length} kept</span>
                  {summaryOf.get(group) && <p className="text-[12px] text-gray-400">{summaryOf.get(group)}</p>}
                </div>
                <button className="text-[12px] text-gray-500 hover:text-gray-300 whitespace-nowrap" onClick={() => setGroup(!keptHere)}>{keptHere ? 'Untick group' : 'Tick group'}</button>
              </div>
              {[...new Set(inGroup.map((f) => subName(f.area)))].map((sub) => (
              <div key={sub || '-'} className="mt-1.5">
              {sub && <div className="text-[11px] text-gray-500 uppercase tracking-[0.12em] mb-0.5">{sub}</div>}
              {inGroup.filter((f) => subName(f.area) === sub).map((f) => (
                <div key={f.name} className="flex items-start gap-2 py-1 text-[13px]">
                  <input type="checkbox" aria-label={`Keep ${f.name}`} className="accent-neon-500 mt-0.5 cursor-pointer" checked={features.has(f.name)} onChange={() => toggle(features, setFeatures, f.name)} />
                  <div className="min-w-0 flex-1">
                    <span className="text-gray-100">{f.name}</span>{f.description && !sameText(f.description, f.name) && <span className="text-gray-500"> — {f.description}</span>}
                    {f.evidence && <span className="block text-[11px] text-gray-500 font-mono truncate">{f.evidence}</span>}
                    {f.criteria.length > 0 && (
                      <details className="mt-0.5">
                        <summary className="text-[12px] text-violet-300/80 cursor-pointer select-none">{plural(f.criteria.length, 'acceptance criterion', 'acceptance criteria')}</summary>
                        <ul className="mt-1 space-y-0.5 pl-3 border-l border-white/10">
                          {f.criteria.map((c, i) => (
                            <li key={i} className="text-[12px] text-gray-400">
                              <span className="text-gray-500 font-mono mr-1">AC-{i + 1}</span>{c.text}
                              {c.expect && <span className="block text-gray-500">Expected: {c.expect}</span>}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </div>
                </div>
              ))}
              </div>
              ))}
            </div>
            );
          })}
        </div>
      )}

      {asked.has('changelog') && (
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <h5 className="text-[13px] text-gray-300">Changelog — {changes.size} of {p.changelog.length} kept</h5>
            {p.changelog.length > 0 && <button className="text-[12px] text-gray-500 hover:text-gray-300" onClick={() => tickAll(!changes.size, p.changelog.map((c) => c.id), setChanges)}>{changes.size ? 'Untick all' : 'Tick all'}</button>}
          </div>
          {p.changelog.length === 0 ? <p className="text-[13px] text-gray-500">None proposed.</p> : releases.map((rel) => {
            const list = p.changelog.filter((c) => c.release === rel);
            return (
              <div key={rel || 'unreleased'} className="mb-2">
                <div className="text-[11px] text-gray-500 uppercase tracking-[0.12em] mb-1">{rel || 'Unreleased'}{list[0]?.date && rel ? <span className="normal-case tracking-normal text-gray-500"> — {list[0].date}</span> : null}</div>
                {list.map((c) => (
                  <label key={c.id} className="flex items-start gap-2 py-0.5 text-[13px] cursor-pointer">
                    <input type="checkbox" className="accent-neon-500 mt-0.5" checked={changes.has(c.id)} onChange={() => toggle(changes, setChanges, c.id)} />
                    <span className={`text-[11px] px-1.5 py-0.5 rounded ${KIND_TONE[c.kind]}`}>{KIND_LABEL[c.kind]}</span>
                    <span className="min-w-0"><span className="text-gray-100">{c.title}</span>{c.body && <span className="text-gray-500"> — {c.body}</span>}
                      {c.date && !rel && <span className="text-gray-500"> · {c.date}</span>}</span>
                  </label>
                ))}
              </div>
            );
          })}
        </div>
      )}

      {asked.has('backlog') && (
        <div>
          <h5 className="text-[13px] text-gray-300 mb-1.5">Backlog the code points at — tick to add as planned features ({backlog.size})</h5>
          {p.backlog.length === 0 ? <p className="text-[13px] text-gray-500">None found.</p> : p.backlog.map((b) => (
            <label key={b.name} className="flex items-start gap-2 py-1 text-[13px] cursor-pointer">
              <input type="checkbox" className="accent-neon-500 mt-0.5" checked={backlog.has(b.name)} onChange={() => toggle(backlog, setBacklog, b.name)} />
              <span className="min-w-0"><span className="text-gray-100">{b.name}</span>{b.description && <span className="text-gray-500"> — {b.description}</span>}
                {b.source && <span className="block text-[11px] text-gray-500 font-mono truncate">{b.source}</span>}</span>
            </label>
          ))}
        </div>
      )}

      {asked.has('plan') && (
        <PlanReview plan={plan} vision={vision} setVision={setVision} useVision={useVision} setUseVision={setUseVision}
          epics={epics} setEpics={setEpics} planned={planned} setPlanned={setPlanned}
          projectKeep={projectKeep} setProjectKeep={setProjectKeep} fills={fills} setFills={setFills} answers={answers} setAnswers={setAnswers} />
      )}

      {err && <p className="text-[13px] text-ember-300">{err}</p>}
      <div className="flex justify-end gap-2">
        <button onClick={onCancel} className="px-3 py-1.5 text-[13px] text-gray-400 hover:text-gray-200">Not now</button>
        <button onClick={apply} disabled={busy || kept.length === 0} className={primaryBtn}>
          {busy ? 'Applying…' : kept.length ? `Keep ${kept.join(', ')}` : 'Tick something to keep'}
        </button>
      </div>
    </div>
  );
}

/**
 * The panel behind ✦ Refresh from code (RefreshFromCode below). It asks a cartridge
 * in the project's repos to write `parts` (or, with `choose`, the parts the person ticks), waits for the
 * proposal, shows it for review, and after it is applied offers to publish docs/product/ into the repo.
 * Requests are per project: asking again — from any tab — replaces one still outstanding.
 */
function AiGenerate({ project, agents, version, onChanged, parts, choose = false, initial, title, blurb, button = '✦ Refresh from code' }: {
  project: Project; agents: Agent[]; version: number; onChanged: () => void;
  /** What this tab can ask for; with `choose`, the person ticks among them (`initial` ticked to start). */
  parts: ImportPart[]; choose?: boolean; initial?: ImportPart[]; title: string; blurb?: React.ReactNode; button?: string;
}) {
  const { imports, load } = useImports(project.id, version);
  const [agentId, setAgentId] = useState('');
  const [picked, setPicked] = useState<Set<ImportPart>>(() => new Set(initial ?? parts));
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [published, setPublished] = useState('');
  const [err, setErr] = useState('');
  const repos = useMemo(() => [...new Set([...(project.cartridges ?? []), project.primaryRepo].filter(Boolean))], [project]);
  const candidates = useMemo(() => plannerCandidates(agents, repos), [agents, repos]);
  useEffect(() => { if (!candidates.some((a) => a.id === agentId)) setAgentId(candidates[0]?.id ?? ''); }, [candidates, agentId]);

  // The project's newest request (one can be outstanding at a time), and the newest one for this
  // tab's parts — a changelog asked for later does not hide a features proposal still waiting for review.
  const latest = imports?.[0] ?? null;
  const relevant = imports?.find((i) => i.status !== 'superseded' && i.parts.some((k) => parts.includes(k))) ?? null;
  const waiting = latest?.status === 'pending';
  const mine = !!relevant && relevant.id === latest?.id;
  const asking = choose ? parts.filter((k) => picked.has(k)) : parts;
  const repo = project.primaryRepo || project.cartridges?.[0] || '';

  const start = async () => {
    setErr(''); setStarting(true); setPublished('');
    try { await api.startProjectImport(project.id, agentId, asking); setDismissed(null); await load(); }
    catch (e) { setErr(errText(e)); } finally { setStarting(false); }
  };
  const publish = async () => {
    setErr('');
    try {
      const r = await api.publishProjectDocs(project.id);
      setPublished(r.written.length ? `Wrote ${plural(r.written.length, 'file')} to ${r.dir}/.` : 'docs/product/ was already up to date.');
      onChanged();
    } catch (e) { setErr(errText(e)); }
  };
  const appliedText = (a: NonNullable<ProjectImport['applied']>) => [
    a.architecture ? 'the architecture' : '',
    a.features.length ? plural(a.features.length, 'existing feature') : '',
    a.changelog ? plural(a.changelog, 'changelog entry', 'changelog entries') : '',
    a.backlog.length ? plural(a.backlog.length, 'backlog item') : '',
  ].filter(Boolean).join(', ');

  return (
    <div className="space-y-3">
      <div className="rounded-[18px] border border-[#7C6CFF]/45 bg-[#7C6CFF]/[0.07] shadow-[0_0_26px_rgba(124,108,255,0.14)] p-5 space-y-3">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="max-w-xl min-w-0">
            <h4 className="text-[13px] text-gray-100 font-medium">{title}</h4>
            {blurb && <p className="text-[13px] text-gray-500 mt-0.5">{blurb}</p>}
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <select value={agentId} onChange={(e) => setAgentId(e.target.value)} aria-label="Cartridge that writes it"
              className="glass-input rounded-[10px] px-2 py-1.5 text-[13px] text-gray-300 max-w-[220px]">
              {candidates.length === 0 && <option value="">No cartridge online</option>}
              {candidates.map((a) => <option key={a.id} value={a.id}>{agentLabel(a)} · {a.agentType}{a.mode === 'manual' ? ' (Manual — you approve each command)' : ''}{a.status === 'working' ? ' (busy — will queue)' : ''}</option>)}
            </select>
            <button onClick={start} disabled={!agentId || asking.length === 0 || starting} className={waiting && mine ? quietBtn : primaryBtn}
              title={waiting ? 'A request is still out — asking now replaces it' : `A cartridge reads ${repos.length > 1 ? 'the project\'s repos' : 'the repo'} and proposes the ${partsText(asking)}; you review before anything is kept`}>
              {starting ? 'Asking…' : waiting && mine ? 'Ask again' : button}
            </button>
          </div>
        </div>
        {choose && (
          <div className="flex gap-x-4 gap-y-1.5 flex-wrap">
            {PARTS.filter((x) => parts.includes(x.key)).map((x) => (
              <label key={x.key} title={x.hint} className="flex items-center gap-1.5 text-[13px] text-gray-300 cursor-pointer">
                <input type="checkbox" className="accent-neon-500" checked={picked.has(x.key)}
                  onChange={() => setPicked((s) => { const n = new Set(s); if (n.has(x.key)) n.delete(x.key); else n.add(x.key); return n; })} />
                {x.label}
              </label>
            ))}
          </div>
        )}
        {repos.length === 0 && <p className="text-[13px] text-ember-300">Add the project's repos first — the cartridge reads them.</p>}
        {(starting || waiting) && <AiWorkingBar label={`A cartridge is writing the ${partsText(waiting ? latest!.parts : asking)}`} />}
        {waiting && (
          <div className="flex items-center gap-2 text-[13px] text-violet-200">
            <span>A cartridge is writing the {partsText(latest!.parts)} (asked {ago(latest!.createdAt)}). You can leave this page — the proposal waits here for your review. If the cartridge went offline, ask again.</span>
          </div>
        )}
        {relevant?.status === 'failed' && <p className="text-[13px] text-ember-300">The last request did not finish: {relevant.error} — try again, or pick another cartridge.</p>}
        {relevant?.status === 'applied' && relevant.applied && (
          <div className="flex items-center gap-3 flex-wrap text-[13px]">
            <span className="text-emerald-300/90">✓ Kept {appliedText(relevant.applied) || 'nothing'} ({day(relevant.completedAt)}).</span>
            {published ? <span className="text-emerald-400">{published}</span>
              : project.docsAutoPublish ? <span className="text-gray-500">docs/product/ is kept in sync — the repo's copy updates on its own.</span>
              : repo ? <button onClick={publish} className="text-neon-400 hover:text-neon-300">Publish it to docs/product/ in the repo now →</button>
              : null}
          </div>
        )}
        {err && <p className="text-[13px] text-ember-300">{err}</p>}
      </div>
      {relevant?.status === 'ready' && relevant.proposal && dismissed !== relevant.id && (
        <ImportReview key={relevant.id} imp={relevant} onCancel={() => setDismissed(relevant.id)} onApplied={() => { load(); onChanged(); }} />
      )}
    </div>
  );
}

/** A tab's heading: its name and the question it answers. */
function TabHeading({ name, question }: { name: string; question: string }) {
  return (
    <h3 className="text-[13px] text-gray-200 font-semibold">
      {name} <span className="text-gray-500 font-normal normal-case tracking-normal">— {question}</span>
    </h3>
  );
}

/** What each tab ticks in Refresh from code — the part it shows. Nothing else is asked for unless ticked. */
export const REFRESH_INITIAL: Record<'spec' | 'changelog' | 'architecture', ImportPart[]> = {
  spec: ['features'],
  changelog: ['changelog'],
  architecture: ['architecture'],
};

/**
 * ✦ Refresh from code — the one way to have a cartridge read the project's repos and propose the
 * documents that come from the code: the architecture (drawn from the planner notes), the existing
 * features with their specs, the changelog from git, the backlog. Shown above the Spec, Changelog and
 * Architecture tabs; each ticks its own part to start. ("Plan from a document" on the Roadmap reads an
 * uploaded document instead, so it stays where it is.)
 */
export function RefreshFromCode({ project, agents, version, onChanged, initial }: {
  project: Project; agents: Agent[]; version: number; onChanged: () => void; initial: ImportPart[];
}) {
  return (
    <AiGenerate project={project} agents={agents} version={version} onChanged={onChanged}
      parts={PARTS.filter((x) => x.key !== 'plan').map((x) => x.key)} choose initial={initial}
      title="Refresh from code" button="✦ Refresh from code"
      blurb={<>A cartridge reads the project's repos, docs first and then the code, and proposes what you tick. You review every
        item before anything is kept.</>} />
  );
}

// ── Plan from a document ─────────────────────────────────────────────────────────

/** What can be uploaded (server lib/document-text.ts). */
const PLAN_DOCUMENT_TYPES = '.md,.markdown,.txt,.docx,.pdf,.html,.htm,.rtf,.odt,.doc,.csv,.json';
const MAX_PLAN_DOCUMENT_MB = 15;
const shortDate = (d: string) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '');

/** A File as base64, for the JSON upload. */
function fileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error ?? new Error('the file could not be read'));
    r.readAsDataURL(file);
  });
}

/**
 * The plan, epic by epic, each feature with its dates, what it waits on and its criteria. Everything
 * starts ticked; a feature whose new epic is unticked lands in no epic, and a link to a feature that is
 * not kept is not made — both said beside the feature, so nothing changes silently.
 */
function PlanReview({ plan, vision, setVision, useVision, setUseVision, epics, setEpics, planned, setPlanned, projectKeep, setProjectKeep, fills, setFills, answers, setAnswers }: {
  plan: PlanProposal; vision: string; setVision: (v: string) => void; useVision: boolean; setUseVision: (v: boolean) => void;
  epics: Set<string>; setEpics: (s: Set<string>) => void; planned: Set<string>; setPlanned: (s: Set<string>) => void;
  projectKeep: Set<string>; setProjectKeep: (s: Set<string>) => void; fills: Set<string>; setFills: (s: Set<string>) => void;
  answers: Record<string, { value: string; delegated: boolean }>; setAnswers: (a: Record<string, { value: string; delegated: boolean }>) => void;
}) {
  const projectFields = PROJECT_FIELD_LABELS.filter(([k]) => plan.project?.[k]);
  const updates = plan.updates ?? [];
  const questions = plan.questions ?? [];
  const flip = (set: Set<string>, setter: (s: Set<string>) => void, key: string) => {
    const next = new Set(set); if (next.has(key)) next.delete(key); else next.add(key); setter(next);
  };
  const proposed = new Set(plan.features.map((f) => f.name));
  const groups = [
    ...plan.epics.map((e) => ({ epic: e, features: plan.features.filter((f) => f.epic === e.name) })),
    { epic: null, features: plan.features.filter((f) => !f.epic || !plan.epics.some((e) => e.name === f.epic)) },
  ].filter((g) => g.epic || g.features.length);
  const allNames = plan.features.map((f) => f.name);
  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <label className="flex items-center gap-2 text-[13px] text-gray-300">
          <input type="checkbox" className="accent-neon-500" checked={useVision} onChange={() => setUseVision(!useVision)} disabled={!plan.vision} />
          Vision {plan.vision ? <span className="text-gray-500">— shown at the top of the roadmap; replaces the current one, editable{useVision ? ' below' : ''}</span>
            : <span className="text-gray-500">— the document gives none</span>}
        </label>
        {plan.vision && useVision && <textarea rows={2} aria-label="Vision" className={input} value={vision} onChange={(e) => setVision(e.target.value)} />}
      </div>
      {projectFields.length > 0 && (
        <div data-plan-project className="space-y-1">
          <h5 className="text-[13px] text-gray-300">The whole project <span className="text-gray-500">— every feature's planner reads these; a kept one replaces what the project has</span></h5>
          {projectFields.map(([k, label]) => (
            <div key={k} className="flex items-start gap-2 text-[13px]">
              <input type="checkbox" aria-label={`Keep ${label}`} className="accent-neon-500 mt-0.5 cursor-pointer" checked={projectKeep.has(k)} onChange={() => flip(projectKeep, setProjectKeep, k)} />
              <details className="min-w-0 flex-1">
                <summary className="cursor-pointer select-none text-gray-100">{label} <span className="text-gray-500">— {firstLine(plan.project![k])}</span></summary>
                <pre className="mt-1 whitespace-pre-wrap font-sans text-[12px] text-gray-400 pl-3 border-l border-white/10">{plan.project![k]}</pre>
              </details>
            </div>
          ))}
        </div>
      )}
      {questions.length > 0 && (
        <div data-plan-questions className="space-y-2">
          <h5 className="text-[13px] text-gray-300">Open across the roadmap — answered once, for every feature <span className="text-gray-500">({questions.length}; each starts on the suggestion — change any)</span></h5>
          {questions.map((q) => {
            const a = answers[q.id] ?? { value: '', delegated: false };
            const set = (next: { value: string; delegated: boolean }) => setAnswers({ ...answers, [q.id]: next });
            return (
              <div key={q.id} className="rounded-[12px] border border-white/[0.08] px-3 py-2 text-[13px]">
                <p className="text-gray-100">{q.text}</p>
                {q.why && <p className="text-[12px] text-gray-500">{q.why}</p>}
                {q.features.length > 0 && <p className="text-[11px] text-gray-500">Affects: {q.features.join(', ')}</p>}
                <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
                  {q.options.map((o) => (
                    <label key={o} className="flex items-center gap-1.5 cursor-pointer text-gray-300">
                      <input type="radio" name={`q-${q.id}`} className="accent-neon-500" checked={!a.delegated && a.value === o} onChange={() => set({ value: o, delegated: false })} />{o}
                    </label>
                  ))}
                  {q.suggested && (
                    <label className="flex items-center gap-1.5 cursor-pointer text-violet-200">
                      <input type="radio" name={`q-${q.id}`} aria-label={`Leave "${q.text}" to the agents`} className="accent-neon-500" checked={a.delegated} onChange={() => set({ value: q.suggested, delegated: true })} />
                      Let the agents decide <span className="text-gray-500">({q.suggested})</span>
                    </label>
                  )}
                </div>
                <input aria-label={`Answer "${q.text}"`} className={`${input} mt-1.5`} placeholder="Or write your own answer…"
                  value={!a.delegated && !q.options.includes(a.value) ? a.value : ''} onChange={(e) => set({ value: e.target.value, delegated: false })} />
              </div>
            );
          })}
        </div>
      )}
      <div className="flex items-center justify-between">
        <h5 className="text-[13px] text-gray-300">
          Roadmap — {planned.size} of {plan.features.length} features kept
          {plan.epics.length > 0 && <>, in {plural(plan.epics.length, 'epic')}</>}
          <span className="text-gray-500"> (they join the roadmap as planned features, with their criteria, dates and dependencies)</span>
        </h5>
        {plan.features.length > 0 && (
          <button className="text-[12px] text-gray-500 hover:text-gray-300 whitespace-nowrap" onClick={() => {
            const on = planned.size === 0;
            setPlanned(on ? new Set(allNames) : new Set());
            setEpics(on ? new Set(plan.epics.filter((e) => !e.existing).map((e) => e.name)) : new Set());
          }}>{planned.size ? 'Untick all' : 'Tick all'}</button>
        )}
      </div>
      {plan.features.length === 0 && plan.epics.length === 0 && <p className="text-[13px] text-gray-500">No epics or features were found in the document.</p>}
      {groups.map(({ epic, features: list }) => {
        const epicKept = !epic || epic.existing || epics.has(epic.name);
        const keptHere = list.filter((f) => planned.has(f.name)).length;
        return (
          <div key={epic?.name ?? '-'} className="rounded-[12px] border border-white/[0.08] px-3 py-2">
            <div className="flex items-start justify-between gap-2">
              {epic ? (
                <label className="flex items-start gap-2 min-w-0 cursor-pointer">
                  <input type="checkbox" aria-label={`Keep epic ${epic.name}`} className="accent-neon-500 mt-0.5" checked={epicKept} disabled={epic.existing}
                    onChange={() => flip(epics, setEpics, epic.name)} />
                  <span className="min-w-0">
                    <span className="text-[13px] font-semibold text-gray-100">{epic.icon ? `${epic.icon} ` : ''}{epic.name}</span>
                    {epic.existing && <span className="ml-1.5 text-[11px] text-sky-300/90">already on the roadmap — its features join it</span>}
                    <span className="text-[12px] text-gray-500"> — {keptHere} of {list.length} kept</span>
                    {epic.outcome && <span className="block text-[12px] text-gray-400">{epic.outcome}</span>}
                    {epic.doneWhen && <span className="block text-[12px] text-emerald-300/80">✓ Done when: {epic.doneWhen}</span>}
                  </span>
                </label>
              ) : <span className="text-[13px] font-semibold text-gray-300">In no epic <span className="text-[12px] font-normal text-gray-500">— {keptHere} of {list.length} kept</span></span>}
              {list.length > 0 && (
                <button className="text-[12px] text-gray-500 hover:text-gray-300 whitespace-nowrap" onClick={() => {
                  const next = new Set(planned); for (const f of list) { if (keptHere) next.delete(f.name); else next.add(f.name); } setPlanned(next);
                }}>{keptHere ? 'Untick epic' : 'Tick epic'}</button>
              )}
            </div>
            {list.map((f) => {
              const dropped = f.dependsOn.filter((d) => proposed.has(d) && !planned.has(d));
              return (
                <div key={f.name} className="flex items-start gap-2 py-1 pl-5 text-[13px]">
                  <input type="checkbox" aria-label={`Keep ${f.name}`} className="accent-neon-500 mt-0.5 cursor-pointer" checked={planned.has(f.name)} onChange={() => flip(planned, setPlanned, f.name)} />
                  <div className="min-w-0 flex-1">
                    <span className="text-gray-100">{f.name}</span>{f.description && !sameText(f.description, f.name) && <span className="text-gray-500"> — {f.description}</span>}
                    {(f.startDate || f.targetDate || f.dependsOn.length > 0) && (
                      <span className="block text-[12px] text-gray-400">
                        {(f.startDate || f.targetDate) && <span className="mr-3">📅 {f.startDate ? shortDate(f.startDate) : '…'} → {f.targetDate ? shortDate(f.targetDate) : '…'}</span>}
                        {f.dependsOn.length > 0 && <span>waits on {f.dependsOn.join(', ')}</span>}
                      </span>
                    )}
                    {planned.has(f.name) && epic && !epicKept && <span className="block text-[12px] text-ember-300">its epic is unticked — it lands in no epic</span>}
                    {planned.has(f.name) && dropped.length > 0 && <span className="block text-[12px] text-ember-300">{dropped.join(', ')} {dropped.length === 1 ? 'is' : 'are'} not kept — that wait is not recorded</span>}
                    <ScopeDetails f={f} />
                  </div>
                </div>
              );
            })}
            {epic && list.length === 0 && <p className="pl-5 py-1 text-[12px] text-gray-500">{updates.some((u) => u.epic === epic.name) ? 'Its features are already on the project — see the fill-ins below.' : 'No features filed under it yet.'}</p>}
          </div>
        );
      })}
      {updates.length > 0 && (
        <div data-plan-fills>
          <div className="flex items-center justify-between">
            <h5 className="text-[13px] text-gray-300">Already on the project — fill in what is missing ({fills.size} of {updates.length}) <span className="text-gray-500">(only blank fields are filled; nothing written is overwritten)</span></h5>
            <button className="text-[12px] text-gray-500 hover:text-gray-300 whitespace-nowrap" onClick={() => setFills(fills.size ? new Set() : new Set(updates.map((u) => u.name)))}>{fills.size ? 'Untick all' : 'Tick all'}</button>
          </div>
          {updates.map((f) => (
            <div key={f.name} className="flex items-start gap-2 py-1 text-[13px]">
              <input type="checkbox" aria-label={`Fill in ${f.name}`} className="accent-neon-500 mt-0.5 cursor-pointer" checked={fills.has(f.name)} onChange={() => flip(fills, setFills, f.name)} />
              <div className="min-w-0 flex-1">
                <span className="text-gray-100">{f.name}</span>{f.epic && <span className="text-gray-500"> · {f.epic}</span>}
                <ScopeDetails f={f} />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** The labels of the project fields a plan carries (server lib/plan-scope.ts PROJECT_CONTEXT_FIELDS). */
const PROJECT_FIELD_LABELS: [string, string][] = [
  ['description', 'What the project is'], ['architecture', 'Architecture'], ['constraints', 'Rules and constraints'],
  ['invariants', 'Project invariants'], ['outOfScope', 'Out of scope'], ['definitionOfDone', 'Definition of done'],
];
/** The labels of a feature's documented scope (server lib/plan-scope.ts FEATURE_SCOPE_FIELDS — the scope brief's own). */
const SCOPE_FIELD_LABELS: [string, string][] = [
  ['successMetric', 'Done when'], ['inScope', 'In scope'], ['invariants', 'Invariants'],
  ['outOfScope', 'Out of scope'], ['rabbitHoles', 'Rabbit holes'], ['assumptions', 'Assumptions'],
];
const firstLine = (s: string) => { const l = s.trim().split('\n')[0]; return l.length > 90 ? `${l.slice(0, 90)}…` : l; };

/** What the document settles for a feature — shown folded, so a long plan stays scannable. */
function ScopeDetails({ f }: { f: PlanProposal['features'][number] }) {
  const fields = SCOPE_FIELD_LABELS.filter(([k]) => f.scope?.[k]);
  if (!fields.length && !f.criteria.length && !f.source && !f.workType) return null;
  return (
    <details className="mt-0.5">
      <summary className="text-[12px] text-violet-300/80 cursor-pointer select-none">
        {[fields.length ? plural(fields.length, 'scope field') : '', f.criteria.length ? plural(f.criteria.length, 'acceptance criterion', 'acceptance criteria') : '',
          f.workType ? f.workType : ''].filter(Boolean).join(' · ') || 'from the document'}
      </summary>
      <div className="mt-1 space-y-1 pl-3 border-l border-white/10 text-[12px] text-gray-400">
        {fields.map(([k, label]) => (
          <div key={k}><span className="text-gray-300">{label}:</span> <span className="whitespace-pre-wrap">{f.scope![k]}</span></div>
        ))}
        {f.criteria.map((c, i) => (
          <div key={i}><span className="text-gray-500 font-mono mr-1">AC-{i + 1}</span>{c.text}{c.expect && <span className="block text-gray-500">Expected: {c.expect}</span>}</div>
        ))}
        {f.source && <div><span className="text-gray-300">The document says:</span> <span className="whitespace-pre-wrap text-gray-500">{f.source}</span></div>}
      </div>
    </details>
  );
}

/**
 * "✦ Plan from a document" on the Roadmap tab: upload a spec / epics / roadmap document, a cartridge
 * reads it and proposes the vision, the epics and the planned features (with their criteria, dates
 * and dependencies); the person ticks what to keep and it lands on the roadmap.
 */
export function PlanFromDocument({ project, agents, imports, load, onChanged }: {
  project: Project; agents: Agent[]; imports: ProjectImport[] | null; load: () => void; onChanged: () => void;
}) {
  const [agentId, setAgentId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [starting, setStarting] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const repos = useMemo(() => [...new Set([...(project.cartridges ?? []), project.primaryRepo].filter(Boolean))], [project]);
  const candidates = useMemo(() => plannerCandidates(agents, repos), [agents, repos]);
  useEffect(() => { if (!candidates.some((a) => a.id === agentId)) setAgentId(candidates[0]?.id ?? ''); }, [candidates, agentId]);

  const latest = imports?.[0] ?? null;
  // A Mission Briefing's plan is reviewed in the briefing.
  const mine = imports?.find((i) => i.status !== 'superseded' && i.parts.includes('plan') && !isBriefingImport(i)) ?? null;
  const waiting = mine?.status === 'pending' && mine.id === latest?.id;
  const pick = (f: File | null | undefined) => {
    setErr('');
    if (!f) return;
    if (f.size > MAX_PLAN_DOCUMENT_MB * 1024 * 1024) { setErr(`"${f.name}" is over ${MAX_PLAN_DOCUMENT_MB} MB`); return; }
    setFile(f);
  };
  const start = async () => {
    if (!file) return;
    setErr(''); setStarting(true);
    try {
      await api.startProjectImport(project.id, agentId, ['plan'], { name: file.name, data: await fileBase64(file) });
      setDismissed(null); setFile(null); load();
    } catch (e) { setErr(errText(e)); } finally { setStarting(false); }
  };
  const applied = mine?.status === 'applied' ? mine.applied : null;

  return (
    <div className="space-y-3">
      <div className="rounded-[18px] border border-[#7C6CFF]/45 bg-[#7C6CFF]/[0.07] shadow-[0_0_26px_rgba(124,108,255,0.14)] p-5 space-y-3">
        <div className="max-w-2xl">
          <h4 className="text-[13px] text-gray-100 font-medium">✦ Plan from a document</h4>
          <p className="text-[13px] text-gray-500 mt-0.5">
            Upload a spec, a list of epics or a roadmap — Word, PDF, Markdown or text. A cartridge reads it and proposes the vision, the
            epics and every feature under them, with acceptance criteria, the dates the document gives and what each waits on. You tick
            what to keep before anything is added.
          </p>
        </div>
        <label
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }} onDragLeave={() => setDragOver(false)}
          onDrop={(e) => { e.preventDefault(); setDragOver(false); pick(e.dataTransfer.files?.[0]); }}
          className={`flex items-center justify-center gap-2 rounded-[14px] border border-dashed px-4 py-5 text-[13px] cursor-pointer transition-colors ${dragOver ? 'border-neon-400 bg-neon-500/10 text-neon-100' : 'border-white/20 text-gray-400 hover:border-white/35 hover:text-gray-200'}`}>
          <input type="file" accept={PLAN_DOCUMENT_TYPES} className="sr-only" aria-label="Planning document" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
          {file ? <span><span className="text-gray-100">📄 {file.name}</span> <span className="text-gray-500">· {Math.max(1, Math.round(file.size / 1024))} KB — click to pick another</span></span>
            : <span>Drop the document here, or click to choose it <span className="text-gray-500">(.docx .pdf .md .txt and more, up to {MAX_PLAN_DOCUMENT_MB} MB)</span></span>}
        </label>
        <div className="flex items-center gap-2 flex-wrap justify-end">
          <select value={agentId} onChange={(e) => setAgentId(e.target.value)} aria-label="Cartridge that reads the document"
            className="glass-input rounded-[10px] px-2 py-1.5 text-[13px] text-gray-300 max-w-[260px]">
            {candidates.length === 0 && <option value="">No cartridge online</option>}
            {candidates.map((a) => <option key={a.id} value={a.id}>{agentLabel(a)} · {a.agentType}{a.mode === 'manual' ? ' (Manual — you approve each command)' : ''}{a.status === 'working' ? ' (busy — will queue)' : ''}</option>)}
          </select>
          <button onClick={start} disabled={!file || !agentId || starting} className={primaryBtn}
            title={waiting ? 'A request is still out — asking now replaces it' : 'A cartridge reads the document and proposes the roadmap; you review before anything is kept'}>
            {starting ? 'Uploading…' : '✦ Build the roadmap'}
          </button>
        </div>
        {repos.length === 0 && candidates.length === 0 && <p className="text-[13px] text-ember-300">Add the project's repos first — a cartridge in one of them reads the document.</p>}
        {(starting || waiting) && <AiWorkingBar label={`A cartridge is reading ${waiting ? mine!.document?.name ?? 'the document' : file?.name ?? 'the document'}`} />}
        {waiting && (
          <p className="text-[13px] text-violet-200">
            A cartridge is turning {mine!.document?.name ?? 'the document'} into epics and features (asked {ago(mine!.createdAt)}). You can leave this
            page — the proposal waits here for your review. If the cartridge went offline, upload it again.
          </p>
        )}
        {mine?.status === 'failed' && <p className="text-[13px] text-ember-300">The last request did not finish: {mine.error} — try again, or pick another cartridge.</p>}
        {applied && (
          <p className="text-[13px] text-emerald-300/90">
            ✓ Kept from {mine!.document?.name ?? 'the document'}: {[
              applied.vision ? 'the vision' : '',
              applied.epics?.length ? plural(applied.epics.length, 'new epic') : '',
              applied.plan?.length ? plural(applied.plan.length, 'feature') : '',
              applied.updates?.length ? `${plural(applied.updates.length, 'feature')} filled in` : '',
              applied.project?.length ? plural(applied.project.length, 'project field') : '',
              applied.decisions ? plural(applied.decisions, 'answer') : '',
            ].filter(Boolean).join(', ') || 'nothing'} ({day(mine!.completedAt)}). They are on the chart, and each feature's planner starts from them.
          </p>
        )}
        {err && <p className="text-[13px] text-ember-300">{err}</p>}
      </div>
      {mine?.status === 'ready' && mine.proposal && dismissed !== mine.id && (
        <ImportReview key={mine.id} imp={mine} onCancel={() => setDismissed(mine.id)} onApplied={() => { load(); onChanged(); }} />
      )}
    </div>
  );
}

// ── Architecture ───────────────────────────────────────────────────────────────

/**
 * The architecture page — written by a cartridge, so shown sandboxed: no scripts, no reaching into
 * the dashboard (the iframe has no permissions; the page route adds a CSP sandbox of its own).
 */
function ArchitectureFrame({ srcDoc, title }: { srcDoc: string; title: string }) {
  return (
    <iframe title={title} sandbox="" srcDoc={srcDoc}
      className="w-full h-[75vh] min-h-[420px] rounded-[18px] border border-white/[0.1] bg-gl-code" />
  );
}

export function ArchitectureTab({ project, version, onChanged }: { project: Project; version: number; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(project.architecture ?? '');
  const [err, setErr] = useState('');
  useEffect(() => { setText(project.architecture ?? ''); }, [project.architecture]);
  const save = async () => {
    setErr('');
    try { await api.updateProject(project.id, { architecture: text }); setEditing(false); onChanged(); } catch (e) { setErr(errText(e)); }
  };
  // Fetched through the API client (it carries the fleet token), rendered from srcDoc in the sandbox.
  const [page, setPage] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    if (!project.hasArchitecturePage) { setPage(''); return; }
    api.getArchitecturePage(project.id).then((r) => live && setPage(r.html)).catch((e) => live && (setErr(errText(e)), setPage('')));
    return () => { live = false; };
  }, [project.id, project.hasArchitecturePage, version]);
  // Saved as a file, not opened in a tab: a page opened from here would share the dashboard's origin, outside the sandbox.
  const download = () => {
    if (!page) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([page], { type: 'text/html' }));
    a.download = `${project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project'}-ARCHITECTURE.html`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };

  return (
    <div className="space-y-5">
      <TabHeading name="Architecture" question="how it's built" />

      <div>
        <div className="flex items-center justify-between gap-2 mb-2">
          <h4 className="text-[12px] text-gray-500 uppercase tracking-[0.12em]">Diagram page</h4>
          {project.hasArchitecturePage && (
            <div className="flex items-center gap-3">
              <button onClick={download} disabled={!page} className="text-[12px] text-gray-400 hover:text-gray-200 disabled:opacity-40">Download .html</button>
            </div>
          )}
        </div>
        {project.hasArchitecturePage && project.architecturePageStale && (
          <p className="text-[13px] text-amber-200 mb-2">
            Your planner notes changed since this page was drawn, so it may describe something else. ✦ Refresh from code above,
            with Architecture ticked, redraws it from the notes.
          </p>
        )}
        {!project.hasArchitecturePage
          ? <p className="text-[13px] text-gray-500 italic">Not drawn yet: ✦ Refresh from code above, with Architecture ticked, draws it.</p>
          : page === null ? <p className="text-[13px] text-gray-500">Loading…</p>
          : page ? <ArchitectureFrame srcDoc={page} title={`${project.name} architecture`} />
          : <p className="text-[13px] text-ember-300">The page could not be loaded{err ? `: ${err}` : ' — try again'}.</p>}
      </div>

      <details className="rounded-[14px] border border-white/[0.1] bg-gl-surface/60 px-4 py-3" open={editing || (!project.hasArchitecturePage && !!project.architecture)}>
        <summary className="cursor-pointer select-none text-[13px] text-gray-300">
          Planner notes <span className="text-gray-500">— the short text the planner reads when it scopes each feature{project.architecture ? '' : ' (none yet)'}</span>
        </summary>
        <div className="mt-3">
          <div className="flex items-center justify-end gap-3 mb-2">
            {project.architecture && <a href={docUrl(project.id, 'architecture', { download: true })} className="text-[12px] text-gray-400 hover:text-gray-200">Download .md</a>}
            {!editing && <button onClick={() => setEditing(true)} className="text-[12px] text-neon-400 hover:text-neon-300">{project.architecture ? 'Edit' : 'Write them yourself'}</button>}
          </div>
          {err && <p className="text-[13px] text-ember-300 mb-2">{err}</p>}
          {editing ? (
            <div className="space-y-2">
              <textarea rows={12} className={`${input} font-mono text-[13px]`} value={text} onChange={(e) => setText(e.target.value)}
                placeholder={'## Components\n- api/ — …\n\n## How data flows\n…\n\n## Tests\n…'} />
              <div className="flex gap-2">
                <button onClick={save} className={primaryBtn}>Save</button>
                <button onClick={() => { setEditing(false); setText(project.architecture ?? ''); }} className="px-3 py-1.5 text-[13px] text-gray-400 hover:text-gray-200">Cancel</button>
              </div>
            </div>
          ) : project.architecture ? (
            <div className="prose prose-invert prose-sm max-w-none">
              <Markdown remarkPlugins={[remarkGfm]}>{project.architecture}</Markdown>
            </div>
          ) : null}
        </div>
      </details>
    </div>
  );
}

/** Where an epic's time went — read only when opened, so a board of epics asks for nothing. */
function EpicTime({ epicId }: { epicId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="px-1" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary className="cursor-pointer select-none text-[11px] text-gray-400 hover:text-gray-200">Where the time went</summary>
      {open && <div className="mt-2"><ProjectTimeStats compact scope={{ kind: 'epic', id: epicId }} /></div>}
    </details>
  );
}

/**
 * CHECKS & TEST BUILDS — how the project is checked, what that cost and saved, and what goes to a
 * tester. Each part is its own component (components/checks/); cutting a build re-reads nothing else.
 */
export function ChecksTab({ project }: { project: Project }) {
  const [profileVersion, setProfileVersion] = useState(0);
  return (
    <div className="space-y-4">
      <ProjectTimeStats scope={{ kind: 'project', id: project.id }} />
      <TestBuilds projectId={project.id} version={profileVersion} />
      <DeliveryProfile projectId={project.id} onSaved={() => setProfileVersion((n) => n + 1)} />
      <CheckSettings projectId={project.id} />
    </div>
  );
}

/**
 * THE ROADMAP DECK IS ITS OWN SCREEN: it fills the work area — everything right of the nav rail
 * and under the top bar — over the project page, which is still there when you go back to the board.
 */
function RoadmapDeck({ children }: { children: ReactNode }) {
  const [box, setBox] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const area = document.getElementById('work-area');
      const r = area?.getBoundingClientRect();
      // The work area's top edge when the page is not scrolled: the bottom of the top bar.
      setBox({ left: r ? r.left : 0, top: r ? Math.max(0, r.top + window.scrollY) : 0 });
    };
    place();
    window.addEventListener('resize', place);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('resize', place); document.body.style.overflow = overflow; };
  }, []);
  if (typeof document === 'undefined' || !box) return null;
  return createPortal(<div data-roadmap-deck className="fixed right-0 bottom-0 z-hud" style={{ left: box.left, top: box.top }}>{children}</div>, document.body);
}
