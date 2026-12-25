/**
 * BLUEPRINT BAY — the feature's mockup (NeonCore 2.0 plan, §5), above its pipeline.
 *
 *   Draw a mockup → a cartridge draws the feature's screens on the project's design system
 *   Review        → the page, sandboxed (no scripts); ask for changes with notes, or
 *   Approve       → it goes to the build agents with the feature's files; QA puts the built page beside it
 *   Build without → the feature does not wait (a small feature never does)
 */
import { agentLabel } from '../lib/terminalAgents';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import type { Agent, MockupComparison, MockupSummary } from '../types';
import { plannerCandidates } from '../lib/goalPilot';
import { AiWorkingBar } from './SectionTitle';

const primaryBtn = 'inline-flex items-center justify-center whitespace-nowrap h-10 px-4 btn-primary rounded-[10px] text-[13px] font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
const quietBtn = 'inline-flex items-center justify-center whitespace-nowrap h-10 px-4 btn-ghost rounded-[10px] text-[13px] font-semibold transition-colors disabled:opacity-40';
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const STATUS: Record<MockupSummary['status'], string> = {
  pending: 'Being drawn', ready: 'Waiting for your review', approved: 'Approved — the build follows it',
  skipped: 'Building without a blueprint', failed: 'Did not finish', superseded: 'Replaced',
};

const VERDICT: Record<'matches' | 'partly' | 'different', string> = {
  matches: 'Matches the blueprint', partly: 'Partly matches', different: 'Looks different from the blueprint',
};

export function BlueprintBay({ goalId, agents, projectRepos = [] }: { goalId: string; agents: Agent[]; projectRepos?: string[] }) {
  const [mockup, setMockup] = useState<MockupSummary | null>(null);
  const [comparison, setComparison] = useState<MockupComparison | null>(null);
  const [html, setHtml] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [agentId, setAgentId] = useState('');
  const [feedback, setFeedback] = useState('');
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const candidates = useMemo(() => plannerCandidates(agents, projectRepos), [agents, projectRepos]);
  useEffect(() => { if (!candidates.some((a) => a.id === agentId)) setAgentId(candidates[0]?.id ?? ''); }, [candidates, agentId]);

  const load = useCallback(async () => {
    try {
      const r = await api.getFeatureMockup(goalId);
      setMockup(r.mockup); setComparison(r.comparison);
      if (r.mockup?.hasHtml) setHtml((await api.getMockup(r.mockup.id)).mockup.html); else setHtml('');
    } catch (e) { setErr(errText(e)); } finally { setLoaded(true); }
  }, [goalId]);
  useEffect(() => { setLoaded(false); void load(); }, [load]);
  useEffect(() => {
    if (mockup?.status !== 'pending') return;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [mockup?.status, load]);

  const act = async (fn: () => Promise<unknown>) => {
    setErr(''); setBusy(true);
    try { await fn(); setFeedback(''); setChanging(false); await load(); } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  if (!loaded) return null;
  const m = mockup;

  return (
    <section data-blueprint-bay className="rounded-[22px] border border-sky-400/35 bg-[linear-gradient(160deg,rgba(56,160,255,0.08),rgba(6,12,26,0.7))] p-5 space-y-3"
      style={{ backgroundImage: 'linear-gradient(rgba(96,160,255,0.06) 1px, transparent 1px), linear-gradient(90deg, rgba(96,160,255,0.06) 1px, transparent 1px)', backgroundSize: '22px 22px' }}>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="max-w-2xl">
          <h3 className="font-display text-[18px] text-sky-100 font-semibold">📐 Blueprint Bay</h3>
          <p className="text-[13px] text-gray-400 mt-0.5">
            The feature's blueprint: a mockup of its screens, drawn on the project's design system. Approve it and the build agents build
            to it, and QA measures the built page against it. A medium or large feature that changes a screen gets one drawn by itself
            and waits for it to be approved (or built without); small ones never wait.
          </p>
        </div>
        {m && <span data-mockup-status={m.status} className="px-2.5 h-7 inline-flex items-center rounded-full text-[12px] border border-sky-300/40 text-sky-100">
          {STATUS[m.status]}{m.round > 1 ? ` · round ${m.round}` : ''}</span>}
      </div>

      {m?.status === 'pending' && <AiWorkingBar label="A cartridge is drawing the blueprint" />}
      {m?.status === 'failed' && <p className="text-[13px] text-ember-300">The blueprint did not finish: {m.error}</p>}

      {html && m && (m.status === 'ready' || m.status === 'approved') && (
        <div className="space-y-2">
          {m.notes && <p className="text-[13px] text-sky-100/90 italic">“{m.notes}”</p>}
          <iframe title="Feature blueprint" sandbox="" srcDoc={html}
            className="w-full h-[60vh] min-h-[360px] rounded-[14px] border border-white/[0.12] bg-white" />
          <div className="flex gap-3 flex-wrap text-[12px] text-gray-400">
            {m.pagePath && <span>Lives at <code className="text-gray-200">{m.pagePath}</code></span>}
            {m.canvasUrl && <a href={m.canvasUrl} target="_blank" rel="noreferrer" className="text-sky-300 hover:text-sky-100">Open the design canvas ↗</a>}
          </div>
        </div>
      )}

      {changing && (
        <div className="space-y-2">
          <textarea aria-label="What to change in the blueprint" value={feedback} onChange={(e) => setFeedback(e.target.value)} rows={3}
            placeholder="e.g. Make Export the primary button, and show the empty state with a hint"
            className="glass-input w-full rounded-[10px] px-3 py-2 text-[13px] text-gray-100" />
        </div>
      )}

      <div className="flex items-center gap-2 flex-wrap justify-end">
        {(!m || ['pending', 'ready', 'failed', 'skipped'].includes(m.status) || changing) && (
          <select value={agentId} onChange={(e) => setAgentId(e.target.value)} aria-label="Cartridge that draws the blueprint"
            className="glass-input rounded-[10px] px-2 py-1.5 text-[13px] text-gray-300 max-w-[240px]">
            {candidates.length === 0 && <option value="">No cartridge online</option>}
            {candidates.map((a) => <option key={a.id} value={a.id}>{agentLabel(a)} · {a.agentType}</option>)}
          </select>
        )}
        {(!m || m.status === 'failed' || m.status === 'skipped') && (
          <button className={primaryBtn} disabled={busy || !agentId} onClick={() => act(() => api.requestMockup(goalId, agentId))}>📐 Draw a blueprint</button>
        )}
        {m?.status === 'ready' && !changing && <>
          <button className={quietBtn} onClick={() => setChanging(true)}>Ask for changes</button>
          <button className={primaryBtn} disabled={busy} onClick={() => act(() => api.approveMockup(m.id))}>✓ Approve the blueprint</button>
        </>}
        {m?.status === 'approved' && !changing && <button className={quietBtn} onClick={() => setChanging(true)}>Change it</button>}
        {changing && <>
          <button className={quietBtn} onClick={() => setChanging(false)}>Cancel</button>
          <button className={primaryBtn} disabled={busy || !agentId || feedback.trim().length < 3} onClick={() => act(() => api.requestMockup(goalId, agentId, feedback))}>Redraw with my notes</button>
        </>}
        {(!m || m.status === 'pending' || m.status === 'ready' || m.status === 'failed') && !changing && (
          <button className={quietBtn} disabled={busy} onClick={() => act(() => api.skipMockup(goalId))}
            title="The feature does not wait for a blueprint">Build without a blueprint</button>
        )}
      </div>

      {m?.status === 'approved' && (
        <div data-mockup-comparison className="space-y-2 border-t border-white/[0.08] pt-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h4 className="text-[13px] text-gray-200 font-medium">Blueprint vs. what was built</h4>
            <button className={quietBtn} disabled={busy} onClick={() => act(() => api.compareMockup(goalId))}>Compare now</button>
          </div>
          {!comparison && <p className="text-[12px] text-gray-500">After this feature's browser QA runs, its page is measured against the blueprint here. Advice only — it never fails QA.</p>}
          {comparison && <>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {(['mockup', 'page'] as const).map((which) => {
                const has = which === 'mockup' ? comparison.hasMockupShot : comparison.hasPageShot;
                const src = `/api/mockups/comparisons/${comparison.id}/${which}.png`;
                return (
                  <figure key={which} className="space-y-1">
                    <figcaption className="text-[12px] text-gray-400">{which === 'mockup' ? 'The approved blueprint' : <>Built · <span className="text-gray-500">{comparison.pageUrl}</span></>}</figcaption>
                    {has
                      ? <a href={src} target="_blank" rel="noreferrer"><img src={src} alt={which === 'mockup' ? 'The approved blueprint' : 'The built page'} loading="lazy" className="w-full max-h-[340px] object-cover object-top rounded-[10px] border border-white/[0.12]" /></a>
                      : <div className="h-[120px] rounded-[10px] border border-dashed border-white/15 grid place-items-center text-[12px] text-gray-500">No picture</div>}
                  </figure>
                );
              })}
            </div>
            {comparison.verdict && (
              <p data-mockup-verdict={comparison.verdict} className={`text-[13px] font-medium ${comparison.verdict === 'matches' ? 'text-emerald-300' : comparison.verdict === 'partly' ? 'text-amber-200' : 'text-ember-300'}`}>
                {VERDICT[comparison.verdict]} · {Math.round(comparison.similarity * 100)}% alike
              </p>
            )}
            {comparison.hasDiffShot && (
              <figure className="space-y-1">
                <figcaption className="text-[12px] text-gray-400">Where they differ <span className="text-gray-500">(in red)</span></figcaption>
                <a href={`/api/mockups/comparisons/${comparison.id}/diff.png`} target="_blank" rel="noreferrer">
                  <img src={`/api/mockups/comparisons/${comparison.id}/diff.png`} alt="Where they differ" loading="lazy" className="w-full max-h-[340px] object-cover object-top rounded-[10px] border border-white/[0.12]" />
                </a>
              </figure>
            )}
            {comparison.error && <p className="text-[12px] text-amber-300">{comparison.error}</p>}
          </>}
        </div>
      )}
      {err && <p className="text-[13px] text-ember-300">{err}</p>}
    </section>
  );
}
