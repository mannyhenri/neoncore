/**
 * THE GOAL BRIEFING — sitting down with the captain to agree a goal.
 *
 *   1. Outcome     what should be true for the business: a sentence or a page, then the captain's
 *                  first round, which settles the outcome and nothing else.
 *   2. Research    a market scout and a competition scout go out on the outcome that was agreed.
 *                  The briefing waits for them; "Continue without the research" is the room's call.
 *   3. Interview   the captain (a cartridge) asks about why now, the measure, where it starts, the
 *                  target, the date and the owner. His suggested answers come from the findings.
 *   4. Goal sheet  he writes the sheet; every line can be edited.
 *   5. Commit      the goal exists. A reopened briefing changes the goal it was opened for.
 *   6. Projects    on the goal's page: attach an existing project, or create one for the goal.
 *
 * The sheet on the right takes shape from what was actually answered (goalsModel.sheetTakingShape).
 */
import { promiseProblem } from '../../lib/promise';
import { useCallback, useEffect, useState } from 'react';
import type { Agent, Objective, ObjectiveBriefing, ObjectiveQuestion, ObjectiveSheet, ScoutReport } from '../../types';
import { api } from '../../lib/api';
import { plannerCandidates } from '../../lib/goalPilot';
import { goalsHash } from '../../lib/goalsSelection';
import { AiWorkingBar } from '../SectionTitle';
import { CartridgePicker, GoalsStage, SendElsewhere, card, errText, label, primaryBtn, quietBtn, smallBtn } from './GoalsShell';
import { SCOUT_LABEL, ScoutButtons, reportPageUrl } from './ScoutReports';
import { BRIEFING_STEPS, TOPIC_LABEL, briefingStep, formatDay, goalsCaptainAnim, parseNumber, researchStatus, sheetTakingShape } from './goalsModel';

const POLL_MS = 4000;
type Draft = Record<string, { value: string; delegated: boolean }>;
const go = (hash: string) => { window.location.hash = hash; };

function Interview({ briefing, busy, unread, onSend }: { briefing: ObjectiveBriefing; busy: boolean; unread: readonly ('market' | 'competition')[]; onSend: (answers: Draft, writeNow: boolean) => void }) {
  const round = briefing.rounds[briefing.rounds.length - 1];
  const [draft, setDraft] = useState<Draft>(() => Object.fromEntries(round.questions.map((q) => [q.id, { value: '', delegated: false }])));
  const set = (q: ObjectiveQuestion, v: Partial<Draft[string]>) => setDraft((d) => ({ ...d, [q.id]: { ...d[q.id], ...v } }));
  return (
    <div className="space-y-3" data-briefing-interview>
      {briefing.message && <p className="text-[13px] text-amber-100/90 italic">“{briefing.message}”</p>}
      <p className="text-[12px] text-gray-400">Round {briefing.rounds.length}. Anything left blank is left to the captain's suggestion.</p>
      <p data-round-research data-state={unread.length === 0 ? 'read' : unread.length === 1 ? 'partial' : 'none'} className={`text-[12px] ${unread.length ? 'text-[#FFE39A]' : 'text-[#8FE9E0]'}`}>
        {unread.length === 0 ? 'The captain wrote these with the market and competition reports in hand: the answers he suggests come from what the scouts found.'
          : `These questions were written without ${unread.map((k) => `the ${k} report`).join(' or ')}: where it would have mattered, the suggested answer is the captain's own judgement.`}
      </p>
      {round.questions.map((q) => (
        <fieldset key={q.id} data-briefing-question={q.id} className="rounded-[8px] border border-white/[0.1] bg-black/25 p-3 space-y-2">
          <legend className="px-1 text-[11px] uppercase tracking-[0.12em] text-amber-200/80 font-mono">{TOPIC_LABEL[q.topic] ?? q.topic}</legend>
          <label htmlFor={`gq-${q.id}`} className="block text-[14px] text-gray-100">{q.text}</label>
          {q.why && <p className="text-[12px] text-gray-400">{q.why}</p>}
          <textarea id={`gq-${q.id}`} rows={2} value={draft[q.id]?.value ?? ''} disabled={draft[q.id]?.delegated}
            onChange={(e) => set(q, { value: e.target.value })} placeholder={q.suggested ? `Suggested: ${q.suggested}` : 'Your answer'}
            className="glass-input w-full rounded-[10px] px-3 py-2 text-[13px] text-gray-100 disabled:opacity-50" />
          <div className="flex items-center gap-3 flex-wrap">
            {q.suggested && <button type="button" className={smallBtn} disabled={draft[q.id]?.delegated} onClick={() => set(q, { value: q.suggested })}>Use the suggestion</button>}
            <label className="inline-flex items-center gap-2 text-[12px] text-gray-300 cursor-pointer">
              <input type="checkbox" checked={draft[q.id]?.delegated ?? false} onChange={(e) => set(q, { delegated: e.target.checked })} />
              Leave it to the captain
            </label>
          </div>
        </fieldset>
      ))}
      <div className="flex gap-2 flex-wrap justify-end">
        <button type="button" className={quietBtn} disabled={busy} onClick={() => onSend(draft, true)}>Enough questions, write the goal sheet</button>
        <button type="button" className={primaryBtn} disabled={busy} onClick={() => onSend(draft, false)}>Send answers</button>
      </div>
    </div>
  );
}

type SheetDraft = { name: string; promise: string; why: string; measure: string; unit: string; start: string; target: string; targetDate: string; owner: string; doc: string };
const toDraft = (s: ObjectiveSheet): SheetDraft => ({ name: s.name, promise: s.promise ?? '', why: s.why, measure: s.measure, unit: s.unit, start: s.startValue === null ? '' : String(s.startValue), target: s.targetValue === null ? '' : String(s.targetValue), targetDate: s.targetDate, owner: s.owner, doc: s.doc });
export const fromDraft = (d: SheetDraft): ObjectiveSheet => ({ name: d.name.trim(), promise: d.promise.replace(/\s+/g, ' ').trim(), why: d.why.trim(), measure: d.measure.trim(), unit: d.unit.trim(), startValue: parseNumber(d.start), targetValue: parseNumber(d.target), targetDate: d.targetDate, owner: d.owner.trim(), doc: d.doc });

/** The goal sheet as a form: the same fields whether the captain wrote it or a person edits the goal. */
export function SheetFields({ value, onChange, idPrefix }: { value: SheetDraft; onChange: (v: SheetDraft) => void; idPrefix: string }) {
  const f = (key: keyof SheetDraft, text: string, opts: { rows?: number; type?: string; placeholder?: string; className?: string } = {}) => (
    <div className={opts.className}>
      <label htmlFor={`${idPrefix}-${key}`} className={`${label} block mb-1`}>{text}</label>
      {opts.rows ? (
        <textarea id={`${idPrefix}-${key}`} rows={opts.rows} value={value[key]} onChange={(e) => onChange({ ...value, [key]: e.target.value })} placeholder={opts.placeholder} className="glass-input w-full rounded-[10px] px-3 py-2 text-[13px] text-gray-100" />
      ) : (
        <input id={`${idPrefix}-${key}`} type={opts.type ?? 'text'} value={value[key]} onChange={(e) => onChange({ ...value, [key]: e.target.value })} placeholder={opts.placeholder} className="glass-input w-full h-10 rounded-[10px] px-3 text-[13px] text-gray-100" />
      )}
    </div>
  );
  return (
    <div className="grid gap-3 sm:grid-cols-6" data-sheet-fields>
      {f('name', 'Outcome', { className: 'sm:col-span-6', placeholder: 'What is true for the business when this is reached' })}
      {f('promise', 'The promise', { className: 'sm:col-span-6', placeholder: 'Who gets what, said the way they would say it: "1,000 songs in your pocket", not "a 5GB drive"' })}
      {promiseProblem(value.promise) && <p data-testid="promise-warning" className="sm:col-span-6 -mt-2 text-[12px] text-amber-300">This reads like a spec: {promiseProblem(value.promise)}.</p>}
      {f('why', 'Why', { rows: 2, className: 'sm:col-span-6', placeholder: 'What it costs to wait' })}
      {f('measure', 'Measure', { className: 'sm:col-span-4', placeholder: 'The one number that says it worked' })}
      {f('unit', 'Unit', { className: 'sm:col-span-2', placeholder: '%, $, users' })}
      {f('start', 'Started at', { className: 'sm:col-span-2', placeholder: 'The number today' })}
      {f('target', 'Target', { className: 'sm:col-span-2', placeholder: 'The number that means reached' })}
      {f('targetDate', 'By', { type: 'date', className: 'sm:col-span-2' })}
      {f('owner', 'Owner', { className: 'sm:col-span-6', placeholder: 'Who answers for it' })}
      {f('doc', 'Notes on the sheet', { rows: 4, className: 'sm:col-span-6', placeholder: 'What is deliberately left out, and anything else agreed' })}
    </div>
  );
}
export { toDraft as sheetToDraft };
export type { SheetDraft };

function SheetEditor({ briefing, busy, onSave, onCommit }: { briefing: ObjectiveBriefing; busy: boolean; onSave: (s: ObjectiveSheet) => void; onCommit: (s: ObjectiveSheet) => void }) {
  const [draft, setDraft] = useState<SheetDraft>(() => toDraft(briefing.sheet!));
  const sheet = fromDraft(draft);
  const ready = !!sheet.name && !!sheet.measure;
  return (
    <div className="space-y-3" data-briefing-sheet>
      {briefing.message && <p className="text-[13px] text-amber-100/90 italic">“{briefing.message}”</p>}
      <p className="text-[12px] text-gray-400">The captain wrote the goal sheet from your answers. Change any line, then commit.</p>
      <SheetFields value={draft} onChange={setDraft} idPrefix={`sheet-${briefing.id}`} />
      <div className="flex gap-2 flex-wrap justify-end items-center">
        {!ready && <span className="text-[12px] text-[#FFC14D]">A goal needs an outcome and a measure before it is committed.</span>}
        <button type="button" className={quietBtn} disabled={busy} onClick={() => onSave(sheet)}>Save the sheet</button>
        <button type="button" className={primaryBtn} disabled={busy || !ready} onClick={() => onCommit(sheet)}>{briefing.objectiveId ? 'Commit the changes' : 'Commit the goal'}</button>
      </div>
    </div>
  );
}

/** The sheet on the right: taking shape from the answers, then the captain's sheet. */
function SheetCard({ briefing }: { briefing: ObjectiveBriefing | null }) {
  const parts = sheetTakingShape(briefing?.rounds ?? [], briefing?.sheet);
  const agreed = parts.filter((p) => p.agreed).length;
  return (
    <aside data-sheet-card data-parts-agreed={agreed} className="rounded-[8px] border border-[rgba(245,197,66,0.45)] bg-[rgba(24,16,4,0.5)] p-4 space-y-3 self-start">
      <div>
        <h3 className="text-[13px] font-bold tracking-[0.12em] text-[#FFE39A]">Goal sheet</h3>
        <p className={label}>{briefing?.sheet ? 'written' : 'taking shape'} · {agreed} of {parts.length} parts agreed</p>
      </div>
      <ol className="space-y-2">
        {parts.map((p) => (
          <li key={p.part} data-sheet-part={p.part} data-agreed={p.agreed} className="flex gap-2 items-start">
            <span aria-hidden="true" className={`mt-1 w-2.5 h-2.5 shrink-0 rounded-[2px] ${p.agreed ? 'bg-[#F5C542] shadow-[0_0_6px_rgba(245,197,66,0.7)]' : 'bg-white/15'}`} />
            <div className="min-w-0">
              <div className={label}>{p.part}</div>
              <div className={`text-[13px] break-words ${p.said ? 'text-gray-100' : 'text-gray-500'}`}>{p.said || 'Not agreed yet'}</div>
            </div>
          </li>
        ))}
      </ol>
    </aside>
  );
}

export function GoalBriefing({ briefingId, goal, agents, onChanged }: {
  /** A briefing in progress; null for a new one. */
  briefingId: string | null;
  /** The goal a briefing is being reopened for. */
  goal?: Objective | null;
  agents: Agent[];
  onChanged: () => void;
}) {
  const candidates = plannerCandidates(agents);
  const [agentId, setAgentId] = useState('');
  const [idea, setIdea] = useState('');
  const [briefing, setBriefing] = useState<ObjectiveBriefing | null>(null);
  // The room picks the cartridge. Asking again starts from the one that held the briefing, if it is still here.
  const online = (id: string | undefined) => (id && candidates.some((a) => a.id === id) ? id : '');
  const captain = online(agentId) || online(briefing?.agentId);
  const [reports, setReports] = useState<ScoutReport[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    if (!briefingId) return;
    try { const r = await api.getObjectiveBriefing(briefingId); setBriefing(r.briefing); setReports(r.reports ?? []); setErr(''); }
    catch (e) { setErr(errText(e)); }
  }, [briefingId]);
  useEffect(() => {
    if (!briefingId) { setBriefing(null); setReports([]); return; }
    void load();
    const t = setInterval(() => { void load(); }, POLL_MS);
    return () => clearInterval(t);
  }, [briefingId, load]);

  const act = (fn: () => Promise<{ briefing: ObjectiveBriefing } | void>) => {
    setBusy(true); setErr('');
    fn().then((r) => { if (r && r.briefing) setBriefing(r.briefing); }).catch((e) => setErr(errText(e))).finally(() => setBusy(false));
  };
  const start = () => act(async () => {
    const r = await api.startObjectiveBriefing(captain, idea.trim(), goal?.id ?? '');
    go(goalsHash({ screen: 'briefing', briefingId: r.briefing.id }));
  });
  const commit = (sheet: ObjectiveSheet) => act(async () => {
    await api.saveObjectiveSheet(briefing!.id, sheet);
    const r = await api.commitObjectiveBriefing(briefing!.id);
    onChanged();
    go(goalsHash({ screen: 'goal', goalId: r.objective.id }));
  });
  const abort = () => {
    if (!briefing || ['committed', 'cancelled'].includes(briefing.status)) { go(goal ? goalsHash({ screen: 'goal', goalId: goal.id }) : goalsHash()); return; }
    act(async () => { await api.cancelObjectiveBriefing(briefing.id); go(briefing.objectiveId ? goalsHash({ screen: 'goal', goalId: briefing.objectiveId }) : goalsHash()); });
  };

  const status = briefing?.status ?? null;
  const research = researchStatus(reports);
  const unread = research.filter((k) => !k.ready);
  const step = briefingStep(status);
  const anim = goalsCaptainAnim({ needYou: 0, briefing: status === 'answering' || status === 'sheet' || status === 'failed' ? 'questions' : 'open', goals: 1 });
  const line = !briefing ? 'Tell me the outcome'
    : status === 'asking' ? 'Reading, questions coming'
    : status === 'researching' ? 'The scouts are out on the outcome'
    : status === 'answering' ? 'I have questions for you'
    : status === 'sheet' ? 'The goal sheet is written'
    : status === 'failed' ? 'I did not get through'
    : status === 'committed' ? 'Goal committed' : 'Briefing closed';
  const reopening = !!(goal || briefing?.objectiveId);

  return (
    <GoalsStage screen="briefing" captain={{ anim, line }}
      bar={<>
        <button type="button" className={quietBtn} onClick={() => go(goal ? goalsHash({ screen: 'goal', goalId: goal.id }) : briefing?.objectiveId ? goalsHash({ screen: 'goal', goalId: briefing.objectiveId }) : goalsHash())}>‹ {reopening ? 'Goal' : 'Goals'}</button>
        <div className="min-w-0 flex-1">
          <div className={label}>{reopening ? 'Briefing reopened' : 'New goal'} · briefing</div>
          <h2 className="text-[18px] font-bold text-white truncate">{goal?.name || briefing?.sheet?.name || (briefing ? briefing.idea.slice(0, 90) : 'What should be true when this is done?')}</h2>
        </div>
        {briefing && !['committed', 'cancelled'].includes(briefing.status) && <button type="button" className={quietBtn} disabled={busy} onClick={abort}>Abort briefing</button>}
      </>}>
      <ol aria-label="Briefing steps" className="flex gap-1.5 flex-wrap">
        {BRIEFING_STEPS.map((s, i) => (
          <li key={s} aria-current={i === step ? 'step' : undefined} data-step={s}
            className={`px-2.5 py-1 rounded-[5px] text-[12px] font-mono uppercase tracking-[0.06em] border ${i < step ? 'border-emerald-400/40 text-emerald-300' : i === step ? 'border-amber-300/70 text-amber-100 bg-amber-300/10' : 'border-white/10 text-gray-500'}`}>
            {i < step ? '✓ ' : `${i + 1}. `}{s}
          </li>
        ))}
      </ol>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-4 min-w-0">
          {!briefingId && (
            <div className="space-y-2" data-briefing-start>
              <label htmlFor="goal-idea" className="block text-[13px] text-gray-200">{reopening ? 'What should change about this goal?' : 'The outcome, in a sentence or a page'}</label>
              <textarea id="goal-idea" rows={5} value={idea} onChange={(e) => setIdea(e.target.value)}
                placeholder={reopening ? 'e.g. The target moved after the board meeting: it is now 30% by June' : 'e.g. Half of the customers who try the product are still paying after three months'}
                className="glass-input w-full rounded-[10px] px-3 py-2 text-[13px] text-gray-100" />
              {!reopening && <p data-research-first className="text-[12px] text-[#8FE9E0]">This line is the outcome. A market scout and a competition scout research it first; the captain asks his questions once they are back, with answers suggested from what they found.</p>}
              <div className="flex items-center gap-2 flex-wrap justify-end">
                <CartridgePicker agents={candidates} value={captain} onChange={setAgentId} />
                <button type="button" className={primaryBtn} disabled={busy || idea.trim().length < 10 || !captain} onClick={start}>{reopening ? 'Brief the captain' : 'Send the scouts'}</button>
              </div>
              {candidates.length === 0 && <p className="text-[12px] text-[#FFC14D]">No cartridge is online to act as the captain. Start one, then brief him.</p>}
            </div>
          )}
          {briefingId && !briefing && !err && <AiWorkingBar label="Opening the briefing" />}
          {status === 'asking' && <AiWorkingBar label={briefing!.rounds.length ? 'The captain is reading your answers' : 'The captain is preparing questions'} />}
          {status === 'asking' && briefing && <SendElsewhere agents={candidates} current={briefing.agentId} busy={busy}
            onSend={(id) => act(() => api.retryObjectiveBriefing(briefing.id, id))} />}
          {status === 'researching' && briefing && (
            <div data-briefing-researching className="space-y-2">
              <AiWorkingBar label={briefing.rounds.length ? 'The scouts are researching what you agreed' : 'The scouts are researching your outcome'} />
              <p className="text-[13px] text-gray-300">Nothing is asked until both are back: the captain's questions, and the answers he suggests, come from what they find.</p>
              <ul className="space-y-1">
                {research.map((k) => (
                  <li key={k.kind} data-research={k.kind} data-state={k.ready ? 'ready' : k.out ? 'out' : k.failed ? 'failed' : 'none'} className="text-[12px] text-gray-300">
                    <span className="font-mono uppercase tracking-[0.08em] text-gray-400">{SCOUT_LABEL[k.kind].tab}</span>
                    <span> · {k.ready ? `filed ${formatDay(k.ready.updatedAt)}` : k.out ? 'scout is out' : k.failed ? `did not return: ${k.failed.error}` : 'not sent'}</span>
                  </li>
                ))}
              </ul>
              <div className="flex justify-end">
                <button type="button" data-continue-without className={quietBtn} disabled={busy} onClick={() => act(() => api.continueObjectiveBriefing(briefing.id))}>Continue without the research</button>
              </div>
            </div>
          )}
          {status === 'answering' && briefing && <Interview key={briefing.rounds.length} briefing={briefing} busy={busy} unread={unread.map((k) => k.kind)}
            onSend={(answers, writeNow) => act(() => api.answerObjectiveBriefing(briefing.id, answers, writeNow))} />}
          {status === 'sheet' && briefing && unread.length > 0 && (
            <p data-sheet-unresearched role="note" className="rounded-[8px] border border-[#FFC14D]/50 bg-[#FFC14D]/10 px-3 py-2 text-[12px] text-[#FFE39A]">
              This sheet was written without {unread.map((k) => `the ${k.kind} report`).join(' or ')}. {unread.some((k) => k.out) ? 'A scout is still out.' : 'Send a scout below'} and reopen the briefing after committing if what it finds changes the number.
            </p>
          )}
          {status === 'sheet' && briefing?.sheet && <SheetEditor key={briefing.updatedAt} briefing={briefing} busy={busy}
            onSave={(s) => act(() => api.saveObjectiveSheet(briefing.id, s))} onCommit={commit} />}
          {status === 'failed' && briefing && (
            <div className="flex items-center gap-2 flex-wrap" data-briefing-failed>
              <p className="text-[13px] text-ember-300">The captain did not answer: {briefing.error}</p>
              <CartridgePicker agents={candidates} value={captain} onChange={setAgentId} />
              <button type="button" className={primaryBtn} disabled={busy || !captain} onClick={() => act(() => api.retryObjectiveBriefing(briefing.id, captain))}>Ask again</button>
            </div>
          )}
          {status === 'committed' && briefing && (
            <div className="flex items-center gap-3 flex-wrap">
              <p className="text-[13px] text-emerald-300">✓ Committed. The goal is on the chart.</p>
              <button type="button" className={primaryBtn} onClick={() => go(goalsHash({ screen: 'goal', goalId: briefing.objectiveId }))}>Open the goal</button>
            </div>
          )}
          {status === 'cancelled' && <p className="text-[13px] text-gray-400">This briefing was aborted. Nothing was committed.</p>}
          {err && <p role="alert" className="text-[13px] text-ember-300">{err}</p>}

          {briefing && !['committed', 'cancelled'].includes(briefing.status) && (
            <section data-briefing-scouts className={`${card} space-y-3`}>
              <div>
                <h3 className="text-[12px] font-bold tracking-[0.12em] text-[#8FE9E0]">Research for this goal</h3>
                <p className="text-[12px] text-gray-400">Both scouts go out by themselves on the outcome you typed, before anything is asked. Every finding goes into the captain's questions, the answers he suggests, and the sheet. Send one by hand to look again.</p>
              </div>
              <ScoutButtons target={{ briefingId: briefing.id }} agents={candidates} compact onStarted={() => { void load(); }} />
              {reports.length > 0 && (
                <ul className="space-y-1.5">
                  {reports.map((r) => (
                    <li key={r.id} data-briefing-report={r.id} data-status={r.status} className="flex items-center gap-2 flex-wrap text-[12px] text-gray-300">
                      <span className="font-mono uppercase tracking-[0.08em] text-gray-400">{SCOUT_LABEL[r.kind].tab}</span>
                      <span>· {r.status === 'researching' ? 'scout is out' : r.status === 'failed' ? `did not return: ${r.error}` : `filed ${formatDay(r.updatedAt)}`}</span>
                      {r.status !== 'ready' && <SendElsewhere agents={candidates} current={r.agentId} role="Scout" busy={busy} again={r.status === 'failed'}
                        onSend={(id) => act(() => api.retryScoutReport(r.id, id).then(() => load()))} />}
                      {r.status === 'researching' && <button type="button" data-recall-scout={r.id} className={smallBtn} disabled={busy} title="Stop waiting for this scout. The briefing goes on without its report."
                        onClick={() => act(() => api.cancelScoutReport(r.id).then(() => load()))}>Recall</button>}
                      {r.status === 'ready' && <a className="underline decoration-dotted text-[#8FE9E0] hover:text-white" href={reportPageUrl(r.id)} target="_blank" rel="noreferrer noopener">Open the report</a>}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </div>
        <SheetCard briefing={briefing} />
      </div>
    </GoalsStage>
  );
}
