/**
 * MISSION BRIEFING — idea → feature list (NeonCore 2.0 plan, §4), on the Roadmap tab.
 *
 *   1. Idea      — a sentence or a page; works for a brand-new product with no repo.
 *   2. Interview — the captain (a cartridge) asks a few rounds of questions about the problem, users,
 *                  scope, non-goals and success metrics, each with its suggested answer; answer, or
 *                  "Let Claude decide".
 *   3. Vision    — the captain writes the vision doc; edit it.
 *   4. Plan      — epics, then features with criteria (the "Plan from a document" machinery).
 *   5. Priority  — order the features and set the MVP cut line, then review and launch to the roadmap.
 */
import { agentLabel } from '../lib/terminalAgents';
import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api } from '../lib/api';
import type { Agent, Briefing, BriefingQuestion, Project, ProjectImport } from '../types';
import { plannerCandidates } from '../lib/goalPilot';
import { AiWorkingBar } from './SectionTitle';

/** The plan import a briefing makes carries this document name — "Plan from a document" leaves it to the briefing. */
export const BRIEFING_DOCUMENT_PREFIX = 'Mission briefing';
export const isBriefingImport = (imp: ProjectImport) => (imp.document?.name ?? '').startsWith(BRIEFING_DOCUMENT_PREFIX);

const primaryBtn = 'inline-flex items-center justify-center whitespace-nowrap h-10 px-4 btn-primary rounded-[10px] text-[13px] font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
const quietBtn = 'inline-flex items-center justify-center whitespace-nowrap h-10 px-4 btn-ghost rounded-[10px] text-[13px] font-semibold transition-colors disabled:opacity-40';
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const TOPIC_LABEL: Record<string, string> = {
  problem: 'Problem', users: 'Users', 'why-now': 'Why now', scope: 'Scope', 'non-goals': 'Non-goals',
  metrics: 'Success metrics', constraints: 'Constraints', stack: 'Platform & stack',
};
const STEPS = ['Idea', 'Interview', 'Vision', 'Plan', 'Launch'] as const;
function stepOf(b: Briefing | null, imp: ProjectImport | null): number {
  if (!b || b.status === 'cancelled') return 0;
  if (b.status === 'asking' || b.status === 'answering') return 1;
  if (b.status === 'vision') return 2;
  if (b.status === 'planned') return imp?.status === 'ready' ? 4 : 3;
  if (b.status === 'launched') return 5;
  return b.visionDoc ? 2 : 1;
}

type Draft = Record<string, { value: string; delegated: boolean }>;

export function MissionBriefing({ project, agents, imports, loadImports, onChanged, renderReview }: {
  project: Project; agents: Agent[]; imports: ProjectImport[] | null; loadImports: () => void; onChanged: () => void;
  /** The plan review ("Plan from a document"'s), passed in so this file does not import ProjectHub. */
  renderReview: (imp: ProjectImport, done: () => void, cancel: () => void) => ReactNode;
}) {
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(false);
  const [agentId, setAgentId] = useState('');
  const [idea, setIdea] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // Under a goal the goal is the idea: Start needs nothing typed.
  const underGoal = !!project.objectiveId;
  const repos = useMemo(() => [...new Set([...(project.cartridges ?? []), project.primaryRepo].filter(Boolean))], [project]);
  const candidates = useMemo(() => plannerCandidates(agents, repos), [agents, repos]);
  useEffect(() => { if (!candidates.some((a) => a.id === agentId)) setAgentId(candidates[0]?.id ?? ''); }, [candidates, agentId]);

  const load = async () => {
    try { const r = await api.getBriefing(project.id); setBriefing(r.briefing); } catch (e) { setErr(errText(e)); } finally { setLoaded(true); }
  };
  useEffect(() => { void load(); }, [project.id]);  // eslint-disable-line react-hooks/exhaustive-deps
  const waiting = briefing?.status === 'asking' || (briefing?.status === 'planned' && !imports?.find((i) => i.id === briefing.importId && i.status !== 'pending'));
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => { void load(); loadImports(); }, 4000);
    return () => clearInterval(t);
  }, [waiting]);  // eslint-disable-line react-hooks/exhaustive-deps

  const imp = briefing?.importId ? imports?.find((i) => i.id === briefing.importId) ?? null : null;
  const active = !!briefing && !['cancelled', 'launched'].includes(briefing.status);
  const step = stepOf(briefing, imp);

  const act = async (fn: () => Promise<{ briefing: Briefing | null }>) => {
    setErr(''); setBusy(true);
    try { const r = await fn(); setBriefing(r.briefing); loadImports(); } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };

  if (!loaded) return null;
  return (
    <section data-mission-briefing className="rounded-[18px] border border-amber-300/40 bg-[linear-gradient(160deg,rgba(255,196,87,0.08),rgba(6,12,26,0.6))] shadow-[0_0_26px_rgba(255,196,87,0.10)] p-5 space-y-4">
      <header className="flex items-start justify-between gap-3 flex-wrap">
        <div className="max-w-2xl">
          <h4 className="text-[13px] text-amber-100 font-semibold tracking-wide">🎖 Mission Briefing</h4>
          <p className="text-[13px] text-gray-400 mt-0.5">
            Turn an idea into a roadmap. The captain asks about the problem, users, scope, non-goals and success metrics, writes the
            vision, then the epics and features with their criteria. You set the order and the MVP line, then launch.
            {repos.length === 0 && ' No repo needed — this works for a brand-new product.'}
          </p>
        </div>
        {active
          ? <button className={quietBtn} disabled={busy} onClick={() => act(() => api.cancelBriefing(briefing!.id))}>Abort briefing</button>
          : !open && <button className={primaryBtn} onClick={() => setOpen(true)}>🎖 Start a briefing</button>}
      </header>

      {(active || open) && (
        <ol aria-label="Briefing steps" className="flex flex-wrap gap-1.5">
          {STEPS.map((s, i) => (
            <li key={s} aria-current={i === Math.min(step, 4) ? 'step' : undefined}
              className={`px-2.5 py-1 rounded-full text-[12px] border ${i < step ? 'border-emerald-400/40 text-emerald-300' : i === Math.min(step, 4) ? 'border-amber-300/70 text-amber-100 bg-amber-300/10' : 'border-white/10 text-gray-500'}`}>
              {i < step ? '✓ ' : `${i + 1}. `}{s}
            </li>
          ))}
        </ol>
      )}

      {!active && open && (
        <div className="space-y-2">
          <label className="block text-[12px] text-gray-400" htmlFor={`brief-idea-${project.id}`}>The idea — a sentence or a page{underGoal ? ' (optional: left empty, the goal is the idea)' : ''}</label>
          <textarea id={`brief-idea-${project.id}`} value={idea} onChange={(e) => setIdea(e.target.value)} rows={4}
            placeholder="e.g. An app that chases late invoices for freelancers, so they get paid without the awkward emails"
            className="glass-input w-full rounded-[12px] px-3 py-2 text-[13px] text-gray-100" />
          <div className="flex items-center gap-2 flex-wrap justify-end">
            <AgentPicker agents={candidates} value={agentId} onChange={setAgentId} />
            <button className={quietBtn} onClick={() => setOpen(false)}>Cancel</button>
            <button className={primaryBtn} disabled={busy || (!underGoal && idea.trim().length < 10) || !agentId}
              onClick={() => act(async () => { const r = await api.startBriefing(project.id, agentId, idea); setIdea(''); setOpen(false); return r; })}>
              Brief the captain
            </button>
          </div>
        </div>
      )}

      {briefing?.status === 'launched' && !open && (
        <p className="text-[13px] text-emerald-300/90">
          ✓ Launched “{briefing.idea.slice(0, 80)}{briefing.idea.length > 80 ? '…' : ''}” to the roadmap
          {briefing.mvp.length > 0 && <> — MVP: {briefing.mvp.join(', ')}</>}.
        </p>
      )}

      {briefing?.status === 'asking' && <AiWorkingBar label={briefing.rounds.length ? 'The captain is reading your answers' : 'The captain is preparing questions'} />}
      {briefing?.status === 'answering' && <Interview key={briefing.rounds.length} briefing={briefing} busy={busy}
        onSend={(answers, writeNow) => act(() => api.answerBriefing(briefing.id, answers, writeNow))} />}
      {briefing?.status === 'vision' && <VisionEditor briefing={briefing} busy={busy} agents={candidates} agentId={agentId} setAgentId={setAgentId}
        onSave={(doc) => act(() => api.saveBriefingVision(briefing.id, doc))}
        onPlan={(doc) => act(async () => { if (doc !== briefing.visionDoc) await api.saveBriefingVision(briefing.id, doc); return api.planFromBriefing(briefing.id, agentId); })} />}
      {briefing?.status === 'planned' && (!imp || imp.status === 'pending') && <AiWorkingBar label="The captain is drafting the epics and features" />}
      {briefing?.status === 'planned' && imp?.status === 'failed' && <p className="text-[13px] text-ember-300">The plan did not finish: {imp.error}</p>}
      {briefing?.status === 'planned' && imp?.status === 'ready' && imp.proposal && (
        <Launch key={imp.id} briefing={briefing} imp={imp} busy={busy} renderReview={renderReview}
          onPrioritise={(order, cut) => act(() => api.prioritiseBriefing(briefing.id, order, cut))}
          onLaunched={() => { void load(); loadImports(); onChanged(); }} />
      )}
      {briefing?.status === 'failed' && (
        <div className="flex items-center gap-2 flex-wrap">
          <p className="text-[13px] text-ember-300">The captain did not answer: {briefing.error}</p>
          <AgentPicker agents={candidates} value={agentId} onChange={setAgentId} />
          <button className={primaryBtn} disabled={busy} onClick={() => act(() => api.retryBriefing(briefing.id, agentId))}>Ask again</button>
        </div>
      )}
      {err && <p className="text-[13px] text-ember-300">{err}</p>}
    </section>
  );
}

function AgentPicker({ agents, value, onChange }: { agents: Agent[]; value: string; onChange: (id: string) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Captain (cartridge)"
      className="glass-input rounded-[10px] px-2 py-1.5 text-[13px] text-gray-300 max-w-[260px]">
      {agents.length === 0 && <option value="">No cartridge online</option>}
      {agents.map((a) => <option key={a.id} value={a.id}>{agentLabel(a)} · {a.agentType}{a.status === 'working' ? ' (busy — will queue)' : ''}</option>)}
    </select>
  );
}

function Interview({ briefing, busy, onSend }: {
  briefing: Briefing; busy: boolean; onSend: (answers: Draft, writeNow: boolean) => void;
}) {
  const round = briefing.rounds[briefing.rounds.length - 1];
  const [draft, setDraft] = useState<Draft>(() => Object.fromEntries(round.questions.map((q) => [q.id, { value: '', delegated: false }])));
  const set = (q: BriefingQuestion, v: Partial<Draft[string]>) => setDraft((d) => ({ ...d, [q.id]: { ...d[q.id], ...v } }));
  return (
    <div className="space-y-3">
      {briefing.message && <p className="text-[13px] text-amber-100/90 italic">“{briefing.message}”</p>}
      <p className="text-[12px] text-gray-500">Round {briefing.rounds.length} — anything you leave blank is left to the captain's suggestion.</p>
      {round.questions.map((q) => (
        <fieldset key={q.id} data-briefing-question={q.id} className="rounded-[14px] border border-white/[0.1] bg-black/20 p-3 space-y-2">
          <legend className="px-1 text-[11px] uppercase tracking-[0.12em] text-amber-200/80">{TOPIC_LABEL[q.topic] ?? q.topic}</legend>
          <p className="text-[13px] text-gray-100">{q.text}</p>
          {q.why && <p className="text-[12px] text-gray-500">Why it matters: {q.why}</p>}
          <textarea aria-label={q.text} value={draft[q.id]?.value ?? ''} disabled={draft[q.id]?.delegated} rows={2}
            onChange={(e) => set(q, { value: e.target.value })}
            placeholder={q.suggested ? `Suggested: ${q.suggested}` : 'Your answer'}
            className="glass-input w-full rounded-[10px] px-3 py-2 text-[13px] text-gray-100 disabled:opacity-50" />
          <label className="inline-flex items-center gap-2 text-[12px] text-gray-400">
            <input type="checkbox" checked={draft[q.id]?.delegated ?? false} onChange={(e) => set(q, { delegated: e.target.checked })} />
            Let Claude decide{q.suggested ? ` (${q.suggested.slice(0, 80)})` : ''}
          </label>
        </fieldset>
      ))}
      <div className="flex gap-2 justify-end flex-wrap">
        <button className={quietBtn} disabled={busy} onClick={() => onSend(draft, true)} title="Skip further questions — the captain writes the vision from what it has">
          Send & write the vision now
        </button>
        <button className={primaryBtn} disabled={busy} onClick={() => onSend(draft, false)}>Send answers</button>
      </div>
    </div>
  );
}

function VisionEditor({ briefing, busy, agents, agentId, setAgentId, onSave, onPlan }: {
  briefing: Briefing; busy: boolean; agents: Agent[]; agentId: string; setAgentId: (id: string) => void;
  onSave: (doc: string) => void; onPlan: (doc: string) => void;
}) {
  const [doc, setDoc] = useState(briefing.visionDoc);
  const [editing, setEditing] = useState(false);
  return (
    <div className="space-y-3">
      {briefing.message && <p className="text-[13px] text-amber-100/90 italic">“{briefing.message}”</p>}
      {editing
        ? <textarea aria-label="Vision document" value={doc} onChange={(e) => setDoc(e.target.value)} rows={18}
            className="glass-input w-full rounded-[12px] px-3 py-2 text-[13px] text-gray-100 font-mono" />
        : <div data-vision-doc className="prose prose-invert prose-sm max-w-none rounded-[14px] border border-white/[0.1] bg-black/20 p-4"><Markdown remarkPlugins={[remarkGfm]}>{doc}</Markdown></div>}
      <div className="flex gap-2 justify-end flex-wrap items-center">
        {editing
          ? <button className={quietBtn} disabled={busy} onClick={() => { onSave(doc); setEditing(false); }}>Save the vision</button>
          : <button className={quietBtn} onClick={() => setEditing(true)}>Edit</button>}
        <AgentPicker agents={agents} value={agentId} onChange={setAgentId} />
        <button className={primaryBtn} disabled={busy || !agentId} onClick={() => onPlan(doc)}>✦ Draft epics & features</button>
      </div>
    </div>
  );
}

/** Order the features, set the MVP cut line, then the usual review launches them to the roadmap. */
export function Launch({ briefing, imp, busy, renderReview, onPrioritise, onLaunched }: {
  briefing: Briefing; imp: ProjectImport; busy: boolean;
  renderReview: (imp: ProjectImport, done: () => void, cancel: () => void) => ReactNode;
  onPrioritise: (order: string[], cut: number) => Promise<void> | void;
  onLaunched: () => void;
}) {
  const names = imp.proposal!.plan?.features.map((f) => f.name) ?? [];
  const [order, setOrder] = useState(names);
  const [cut, setCut] = useState(briefing.mvp.length || Math.ceil(names.length / 2));
  const [prioritised, setPrioritised] = useState(briefing.mvp.length > 0);
  const epicOf = useMemo(() => new Map((imp.proposal!.plan?.features ?? []).map((f) => [f.name, f.epic])), [imp]);
  const move = (i: number, d: -1 | 1) => setOrder((o) => {
    const j = i + d; if (j < 0 || j >= o.length) return o;
    const n = [...o]; [n[i], n[j]] = [n[j], n[i]]; return n;
  });
  if (prioritised) {
    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <p className="text-[13px] text-gray-300">MVP: <span className="text-amber-100">{briefing.mvp.join(', ') || order.slice(0, cut).join(', ')}</span>. Tick what to keep and launch.</p>
          <button className={quietBtn} onClick={() => setPrioritised(false)}>Change the order</button>
        </div>
        {renderReview(imp, onLaunched, () => setPrioritised(false))}
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <p className="text-[13px] text-gray-300">Put the features in the order to build them, and move the MVP line: everything above it is the first release.</p>
      <ol data-priority-list className="space-y-1">
        {order.map((name, i) => (
          <li key={name}>
            {i === cut && <MvpLine cut={cut} max={order.length} setCut={setCut} />}
            <div data-priority-item={name} className={`flex items-center gap-2 rounded-[10px] border px-3 py-1.5 text-[13px] ${i < cut ? 'border-amber-300/40 bg-amber-300/[0.06] text-gray-100' : 'border-white/[0.08] text-gray-400'}`}>
              <span className="w-6 text-right text-gray-500">{i + 1}.</span>
              <span className="flex-1">{name}{epicOf.get(name) && <span className="text-gray-500"> · {epicOf.get(name)}</span>}</span>
              <button aria-label={`Move ${name} up`} className="px-1.5 text-gray-400 hover:text-white disabled:opacity-30" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
              <button aria-label={`Move ${name} down`} className="px-1.5 text-gray-400 hover:text-white disabled:opacity-30" disabled={i === order.length - 1} onClick={() => move(i, 1)}>↓</button>
            </div>
          </li>
        ))}
        {cut >= order.length && <li><MvpLine cut={cut} max={order.length} setCut={setCut} /></li>}
      </ol>
      <div className="flex justify-end">
        <button className={primaryBtn} disabled={busy || cut < 1} onClick={async () => { await onPrioritise(order, cut); setPrioritised(true); }}>
          Set the MVP — {cut} of {order.length}
        </button>
      </div>
    </div>
  );
}

function MvpLine({ cut, max, setCut }: { cut: number; max: number; setCut: (n: number) => void }) {
  return (
    <div data-mvp-line className="flex items-center gap-2 my-1">
      <div className="flex-1 border-t-2 border-dashed border-amber-300/70" />
      <span className="text-[11px] uppercase tracking-[0.14em] text-amber-200">MVP line</span>
      <button aria-label="Move the MVP line up" className="px-1.5 text-amber-200 disabled:opacity-30" disabled={cut <= 1} onClick={() => setCut(cut - 1)}>▲</button>
      <button aria-label="Move the MVP line down" className="px-1.5 text-amber-200 disabled:opacity-30" disabled={cut >= max} onClick={() => setCut(cut + 1)}>▼</button>
      <div className="flex-1 border-t-2 border-dashed border-amber-300/70" />
    </div>
  );
}
