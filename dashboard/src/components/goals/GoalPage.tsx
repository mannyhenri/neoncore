/**
 * THE GOAL PAGE — everything done for one goal, in one place: the measure (started at, now,
 * target), the projects on its course and what each delivered for it, the cost so far, the date
 * against the target, the check-ins, and what waits on a person. Every figure is read from
 * records; a number nobody checked in is shown as "Not measured", never as progress.
 */
import { useEffect, useState } from 'react';
import type { Agent, ObjectiveCard, ObjectiveCheckIn, ObjectiveMeasureSource, ObjectivePage, ObjectivePageProject, RoadmapEpic } from '../../types';
import { api } from '../../lib/api';
import { plannerCandidates } from '../../lib/goalPilot';
import { goalsHash } from '../../lib/goalsSelection';
import { projectHash } from '../../lib/projectSelection';
import { CartridgePicker, Cells, GoalsStage, NeedsPill, card, errText, label, primaryBtn, quietBtn, smallBtn } from './GoalsShell';
import { SheetFields, fromDraft, sheetToDraft, type SheetDraft } from './GoalBriefing';
import { ScoutButtons, goalBriefUrl, reportsOfKind } from './ScoutReports';
import { MOVING_LABEL, cellsLit, formatDay, formatUsd, formatValue, gainedLine, goalsCaptainAnim, parseNumber } from './goalsModel';

const go = (hash: string) => { window.location.hash = hash; };
type Unattached = { id: string; name: string; color: string };

/** One project on the goal's course: a cell per feature that serves the goal, lit when delivered. */
function ProjectRow({ goalId, p, busy, onDetach }: { goalId: string; p: ObjectivePageProject; busy: boolean; onDetach: () => void }) {
  const serving = p.epics.filter((e) => e.serves);
  const f = p.features;
  return (
    <li data-course-project={p.id} className={`${card} space-y-2`}>
      <div className="flex items-center gap-3 flex-wrap">
        <span aria-hidden="true" className="w-3 h-3 rounded-full shrink-0" style={{ background: p.color || '#7CC4FF' }} />
        <h4 className="text-[15px] font-bold text-white min-w-0 flex-1 truncate">{p.name}</h4>
        <span className={label}>{p.scope === 'all' ? 'Every epic serves the goal' : `${serving.length} of ${p.epics.length} epics serve the goal`}</span>
        <button type="button" className={smallBtn} disabled={busy} onClick={onDetach} title="Take this project off the goal. The project and its work are kept.">Detach</button>
        <a href={projectHash(p.id)} data-open-project className={`${quietBtn} inline-flex items-center`}>Open project ›</a>
      </div>
      <Cells lit={f.delivered} cells={Math.max(1, Math.min(f.total, 40))} tone="green"
        label={`${p.name}: ${f.delivered} of ${f.total} features delivered for this goal`} />
      <div className="flex gap-4 flex-wrap text-[12px] font-mono text-gray-300" data-course-counts>
        <span>{f.delivered}/{f.total} delivered</span><span>{f.underWay} under way</span><span>{f.planned} planned</span>
        {f.late > 0 && <span className="text-[#FFC14D]">{f.late} late</span>}
        <span>{formatUsd(p.costUsd)} spent</span>
      </div>
      {serving.length > 0 && (
        <ul className="flex gap-1.5 flex-wrap">
          {serving.map((e) => <li key={e.id} data-serving-epic={e.id} className="rounded-[5px] border border-white/10 bg-white/[0.04] px-2 py-1 text-[12px] text-gray-200">{e.name} <span className="font-mono text-gray-400">{e.done}/{e.total}</span></li>)}
        </ul>
      )}
      {f.total === 0 && <p className="text-[12px] text-gray-500">No feature planned for this goal yet. <a className="underline decoration-dotted" href={projectHash(p.id)}>Plan it in the project</a>.</p>}
      <span hidden data-goal-id={goalId} />
    </li>
  );
}

/** "Attach an existing project": which project, and which of its epics serve the goal. */
function AttachProject({ goalId, unattached, onDone }: { goalId: string; unattached: Unattached[]; onDone: () => void }) {
  const [projectId, setProjectId] = useState('');
  const [epics, setEpics] = useState<RoadmapEpic[] | null>(null);
  const [scope, setScope] = useState<'all' | 'chosen'>('all');
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    setEpics(null); setChosen(new Set()); setScope('all');
    if (!projectId) return;
    let live = true;
    api.getRoadmap(projectId).then((r) => { if (live) setEpics(r.epics); }).catch((e) => { if (live) setErr(errText(e)); });
    return () => { live = false; };
  }, [projectId]);
  const attach = () => {
    setBusy(true); setErr('');
    api.attachObjectiveProject(goalId, projectId, scope === 'all' ? 'all' : [...chosen])
      .then(() => { setProjectId(''); onDone(); }).catch((e) => setErr(errText(e))).finally(() => setBusy(false));
  };
  return (
    <section data-attach-project className={`${card} space-y-3`}>
      <div>
        <h4 className="text-[14px] font-bold text-white">Attach an existing project</h4>
        <p className="text-[12px] text-gray-400">A project that has no goal yet. Say which of its epics serve this goal; the rest stay marked "no goal".</p>
      </div>
      {unattached.length === 0 ? <p className="text-[13px] text-gray-500">Every project already serves a goal.</p> : (<>
        <select aria-label="Project to attach" value={projectId} onChange={(e) => setProjectId(e.target.value)} className="glass-input rounded-[10px] h-10 px-2 text-[13px] text-gray-200 w-full">
          <option value="">Choose a project</option>
          {unattached.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        {projectId && (
          <fieldset className="space-y-2">
            <legend className={label}>Which epics serve this goal?</legend>
            <label className="flex items-center gap-2 text-[13px] text-gray-200"><input type="radio" name={`scope-${goalId}`} checked={scope === 'all'} onChange={() => setScope('all')} />All of them, and the ones added later</label>
            <label className="flex items-center gap-2 text-[13px] text-gray-200"><input type="radio" name={`scope-${goalId}`} checked={scope === 'chosen'} onChange={() => setScope('chosen')} />Only the ones I choose</label>
            {scope === 'chosen' && (epics === null ? <p className="text-[12px] text-gray-400">Reading the project's epics</p>
              : epics.length === 0 ? <p className="text-[12px] text-gray-500">This project has no epic yet. Attach it with all, or plan it first.</p> : (
                <ul className="space-y-1 pl-5" data-attach-epics>
                  {epics.map((e) => (
                    <li key={e.id}><label className="flex items-center gap-2 text-[13px] text-gray-200">
                      <input type="checkbox" checked={chosen.has(e.id)} onChange={(ev) => setChosen((s) => { const n = new Set(s); if (ev.target.checked) n.add(e.id); else n.delete(e.id); return n; })} />{e.name}
                    </label></li>
                  ))}
                </ul>
              ))}
          </fieldset>
        )}
        <div className="flex justify-end"><button type="button" className={primaryBtn} disabled={busy || !projectId || (scope === 'chosen' && chosen.size === 0)} onClick={attach}>Attach to this goal</button></div>
      </>)}
      {err && <p role="alert" className="text-[12px] text-ember-300">{err}</p>}
    </section>
  );
}

/** "Create a project for this goal": its Mission Briefing starts with the goal and the measure already in it. */
function CreateProject({ goalId, agents, onDone }: { goalId: string; agents: Agent[]; onDone: () => void }) {
  const candidates = plannerCandidates(agents);
  const [name, setName] = useState('');
  const [idea, setIdea] = useState('');
  const [agentId, setAgentId] = useState('');
  const captain = agentId && candidates.some((a) => a.id === agentId) ? agentId : '';
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // Words for the captain and no captain picked: nothing is created until the room says who.
  const toBrief = idea.trim().length >= 10;
  const briefed = toBrief && !!captain;
  const create = () => {
    setBusy(true); setErr('');
    api.createObjectiveProject(goalId, { name: name.trim(), ...(briefed ? { agentId: captain, idea: idea.trim() } : {}) })
      .then((r) => { onDone(); go(projectHash(r.project.id)); }).catch((e) => setErr(errText(e))).finally(() => setBusy(false));
  };
  return (
    <section data-create-project className={`${card} space-y-3`}>
      <div>
        <h4 className="text-[14px] font-bold text-white">Create a project for this goal</h4>
        <p className="text-[12px] text-gray-400">The captain's Mission Briefing opens with the goal and its measure already in the interview.</p>
      </div>
      <input aria-label="Project name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Project name" className="glass-input w-full h-10 rounded-[10px] px-3 text-[13px] text-gray-100" />
      <textarea aria-label="What the project should do for the goal" rows={3} value={idea} onChange={(e) => setIdea(e.target.value)} placeholder="What should this project do for the goal? Leave blank to create it empty and brief the captain later." className="glass-input w-full rounded-[10px] px-3 py-2 text-[13px] text-gray-100" />
      <div className="flex items-center gap-2 flex-wrap justify-end">
        {idea.trim().length >= 10 && <CartridgePicker agents={candidates} value={captain} onChange={setAgentId} />}
        <button type="button" className={primaryBtn} disabled={busy || name.trim().length < 2 || (toBrief && !captain)} onClick={create}>{toBrief ? 'Create and brief the captain' : 'Create the project'}</button>
      </div>
      {err && <p role="alert" className="text-[12px] text-ember-300">{err}</p>}
    </section>
  );
}

const SOURCE_LABEL: Record<ObjectiveCheckIn['source'], string> = { typed: 'typed', command: 'read by the command', 'delivery-score': 'read from the delivery score' };

/** "Did the number move": type what it reads now, or run the command that reads it. */
function CheckIn({ page, onDone }: { page: ObjectivePage; onDone: () => void }) {
  const goal = page.objective;
  const [value, setValue] = useState('');
  const [note, setNote] = useState('');
  const [command, setCommand] = useState(goal.measureCommand);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const n = parseNumber(value);
  const act = (fn: () => Promise<unknown>) => { setBusy(true); setErr(''); fn().then(() => { setValue(''); setNote(''); onDone(); }).catch((e) => setErr(errText(e))).finally(() => setBusy(false)); };
  return (
    <section data-checkin className={`${card} space-y-3`}>
      <div>
        <h4 className="text-[14px] font-bold text-white">Check in the number</h4>
        <p className="text-[12px] text-gray-400">{goal.measure || 'The measure'}: what does it read now? Only a check-in moves the bar.</p>
      </div>
      <div className="flex gap-2 flex-wrap items-end">
        <div>
          <label htmlFor={`ci-v-${goal.id}`} className={`${label} block mb-1`}>Reads now{goal.unit ? ` (${goal.unit})` : ''}</label>
          <input id={`ci-v-${goal.id}`} inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} className="glass-input h-10 w-[140px] rounded-[10px] px-3 text-[14px] font-mono text-gray-100" />
        </div>
        <div className="flex-1 min-w-[180px]">
          <label htmlFor={`ci-n-${goal.id}`} className={`${label} block mb-1`}>Where it was read</label>
          <input id={`ci-n-${goal.id}`} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. the billing dashboard, 20 Dec" className="glass-input h-10 w-full rounded-[10px] px-3 text-[13px] text-gray-100" />
        </div>
        <button type="button" className={primaryBtn} disabled={busy || n === null} onClick={() => act(() => api.checkInObjective(goal.id, n!, note.trim()))}>Check in</button>
      </div>
      <div className="flex gap-2 flex-wrap items-center">
        <label htmlFor={`ci-s-${goal.id}`} className={label}>The number comes from</label>
        <select id={`ci-s-${goal.id}`} data-measure-source value={goal.measureSource ?? 'typed'} disabled={busy}
          onChange={(e) => act(() => api.updateObjective(goal.id, { measureSource: e.target.value as ObjectiveMeasureSource }))}
          className="glass-input h-9 rounded-[10px] px-2 text-[13px] text-gray-100">
          <option value="typed">a person, typed here</option>
          <option value="command">the command below</option>
          <option value="delivery-score">the delivery score of its projects</option>
        </select>
      </div>
      <details data-measure-command>
        <summary className="cursor-pointer text-[12px] text-gray-400">Or let a command read it{goal.measureCommand ? ' · set' : ''}</summary>
        <div className="flex gap-2 flex-wrap items-end mt-2">
          <div className="flex-1 min-w-[220px]">
            <label htmlFor={`ci-c-${goal.id}`} className={`${label} block mb-1`}>Command that prints the number</label>
            <input id={`ci-c-${goal.id}`} value={command} onChange={(e) => setCommand(e.target.value)} placeholder="e.g. ./scripts/retention.sh" className="glass-input h-10 w-full rounded-[10px] px-3 text-[13px] font-mono text-gray-100" />
          </div>
          <button type="button" className={quietBtn} disabled={busy || command.trim() === goal.measureCommand} onClick={() => act(() => api.updateObjective(goal.id, { measureCommand: command.trim() }))}>Save the command</button>
          <button type="button" className={quietBtn} disabled={busy || !goal.measureCommand} onClick={() => act(() => api.runObjectiveMeasure(goal.id))}>Run it now</button>
        </div>
      </details>
      {err && <p role="alert" className="text-[12px] text-ember-300">{err}</p>}
    </section>
  );
}

export function GoalPage({ page, goals, unattached, agents, reload }: {
  page: ObjectivePage; goals: ObjectiveCard[]; unattached: Unattached[]; agents: Agent[]; reload: () => void;
}) {
  const goal = page.objective;
  const m = page.measure;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<SheetDraft>(() => sheetToDraft(goal));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const act = (fn: () => Promise<unknown>, after?: () => void) => { setBusy(true); setErr(''); fn().then(() => { reload(); after?.(); }).catch((e) => setErr(errText(e))).finally(() => setBusy(false)); };

  const reached = goal.status === 'reached';
  const wrong = m.moving === 'flat' || m.moving === 'down';
  const openBriefing = page.briefing && !['committed', 'cancelled'].includes(page.briefing.status) ? page.briefing : null;
  const anim = goalsCaptainAnim({ needYou: page.needs.length, reached, late: page.date.late && goal.status === 'active', wrongWay: m.moving === 'down', goals: 1 });
  const line = { call: page.needs.length === 1 ? 'This goal needs you' : `${page.needs.length} things need you`, celebrate: 'Goal reached', worry: page.date.late ? 'Past its date' : 'The number is going the wrong way', log: MOVING_LABEL[m.moving], idle: '', brief: '' }[anim];
  const lastCheck = m.checkins[0];
  const market = reportsOfKind(page.reports, 'market').length, competition = reportsOfKind(page.reports, 'competition').length;
  const dateLine = !page.date.targetDate ? 'No date agreed'
    : reached ? `Target date ${formatDay(page.date.targetDate)}`
    : page.date.late ? `${page.date.daysLeft !== null ? -page.date.daysLeft : ''}d past ${formatDay(page.date.targetDate)}`
    : `${page.date.daysLeft}d to ${formatDay(page.date.targetDate)}`;

  return (
    <GoalsStage screen="goal" captain={{ anim, line, plate: reached ? 'Goal reached' : undefined }}
      bar={<>
        <button type="button" className={quietBtn} onClick={() => go(goalsHash())}>‹ Goals</button>
        <select aria-label="Goal" value={goal.id} onChange={(e) => go(goalsHash({ screen: 'goal', goalId: e.target.value }))} className="glass-input rounded-[10px] h-10 px-2 text-[14px] font-semibold text-white min-w-0 flex-1 max-w-[520px]">
          {!goals.some((g) => g.id === goal.id) && <option value={goal.id}>{goal.name}</option>}
          {goals.map((g) => <option key={g.id} value={g.id}>{g.name}{g.status === 'dropped' ? ' (archived)' : ''}</option>)}
        </select>
        <span className="flex-1" />
        <button type="button" className={primaryBtn} onClick={() => go(goalsHash({ screen: 'new' }))}>+ New goal</button>
      </>}
      gauges={[
        { name: 'start', label: 'Started at', value: formatValue(m.start, m.unit), fill: 0 },
        { name: 'now', label: lastCheck ? `Now · checked ${formatDay(lastCheck.at)}` : 'Now · not measured', value: m.now === null ? 'Not measured' : formatValue(m.now, m.unit), fill: m.progressPct === null ? 0 : m.progressPct / 100, tone: wrong ? 'amber' : undefined },
        { name: 'target', label: `Target${page.date.targetDate ? ` · by ${formatDay(page.date.targetDate)}` : ''}`, value: formatValue(m.target, m.unit), fill: reached ? 1 : 0 },
      ]}>
      <header data-goal-head className="space-y-3">
        <div className="flex items-start gap-3 flex-wrap">
          <div className="min-w-0 flex-1">
            <div className={label}>Destination · {goal.owner ? `owner ${goal.owner}` : 'no owner yet'} · {dateLine}</div>
            <h2 className="text-[22px] font-bold text-white leading-tight break-words">{goal.name}</h2>
            {goal.promise && <p data-goal-promise className="text-[15px] text-[#FFE39A] mt-1 max-w-[900px]" title="The promise: who gets what when this goal is reached. Every project, epic and feature under it is written against it.">“{goal.promise}”</p>}
            {goal.why && <p className="text-[14px] text-gray-300 mt-1 max-w-[900px]">{goal.why}</p>}
          </div>
          <div className="flex gap-2 flex-wrap">
            <a data-goal-brief className={`${primaryBtn} inline-flex items-center`} href={goalBriefUrl(goal.id)} target="_blank" rel="noreferrer noopener" title="One page for people who were not in the room: the goal sheet, the number, how it was agreed, and the market and competition reports in full.">Open the goal brief</a>
            <a data-goal-brief-download className={`${quietBtn} inline-flex items-center`} href={goalBriefUrl(goal.id, true)} title="The same page as one .html file to attach or send.">Download .html</a>
            <button type="button" className={quietBtn} onClick={() => { setDraft(sheetToDraft(goal)); setEditing((v) => !v); }}>{editing ? 'Close' : 'Edit the goal'}</button>
            <button type="button" className={quietBtn} onClick={() => go(openBriefing ? goalsHash({ screen: 'briefing', briefingId: openBriefing.id }) : goalsHash({ screen: 'reopen', goalId: goal.id }))}>{openBriefing ? 'Back to the briefing' : 'Reopen the briefing'}</button>
            {goal.status === 'dropped'
              ? <button type="button" className={quietBtn} disabled={busy} onClick={() => act(() => api.updateObjective(goal.id, { status: 'active' }))}>Restore</button>
              : <button type="button" className={quietBtn} disabled={busy} onClick={() => act(() => api.updateObjective(goal.id, { status: 'dropped' }))} title="Take it off the deck. Nothing is deleted; it can be restored.">Archive</button>}
          </div>
        </div>
        <div className="flex gap-2 flex-wrap items-center">
          {page.needs.map((n, i) => <NeedsPill key={`${n.kind}-${i}`}>{n.title}</NeedsPill>)}
          {page.date.late && goal.status === 'active' && <NeedsPill>Past its date</NeedsPill>}
          {reached && <span data-goal-reached className="inline-flex items-center gap-1.5 text-[12px] font-mono uppercase tracking-[0.08em] text-[#FFE39A]"><span aria-hidden="true">★</span>Reached: the number met its target{lastCheck ? ` on ${formatDay(lastCheck.at)}` : ''}</span>}
          {goal.status === 'dropped' && <span className="text-[12px] font-mono uppercase tracking-[0.08em] text-gray-500">Archived</span>}
        </div>
        {err && <p role="alert" className="text-[13px] text-ember-300">{err}</p>}
      </header>

      {editing && (
        <section data-goal-edit className={`${card} space-y-3`}>
          <SheetFields value={draft} onChange={setDraft} idPrefix={`goal-${goal.id}`} />
          <div className="flex gap-2 justify-end">
            <button type="button" className={quietBtn} onClick={() => setEditing(false)}>Cancel</button>
            <button type="button" className={primaryBtn} disabled={busy || !draft.name.trim()} onClick={() => act(() => api.updateObjective(goal.id, fromDraft(draft)), () => setEditing(false))}>Save the goal</button>
          </div>
        </section>
      )}

      <section data-goal-measure className={`${card} space-y-2`}>
        <div className="flex items-baseline justify-between gap-3 flex-wrap">
          <h3 className="text-[14px] font-bold text-white">{m.name || 'No measure agreed yet'}</h3>
          <span data-moving={m.moving} className={`text-[12px] font-mono uppercase tracking-[0.08em] ${reached ? 'text-[#FFE39A]' : wrong ? 'text-[#FFC14D]' : m.moving === 'up' ? 'text-emerald-300' : 'text-gray-400'}`}>{reached ? 'Reached' : MOVING_LABEL[m.moving]}</span>
        </div>
        <Cells lit={cellsLit(goal, 24)} cells={24} tone={reached ? 'green' : wrong ? 'amber' : 'cyan'} label={m.now === null ? `${m.name || 'The measure'}: not measured yet` : `${m.name}: ${gainedLine(goal)}`} />
        <p className="text-[12px] font-mono text-gray-400">{m.now === null ? 'Nobody has checked the number in. Features shipping does not move this bar; a check-in does.' : gainedLine(goal)}</p>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <CheckIn key={goal.updatedAt} page={page} onDone={reload} />
        <section data-goal-research className={`${card} space-y-3`}>
          <div>
            <h4 className="text-[14px] font-bold text-white">Scout reports</h4>
            <p className="text-[12px] text-gray-400">Send a cartridge to read the market or the competition for this goal. Findings carry their source or are marked Unverified.</p>
          </div>
          <ScoutButtons target={{ objectiveId: goal.id }} agents={agents} onStarted={() => { reload(); go(goalsHash({ screen: 'reports', goalId: goal.id })); }} />
          <button type="button" data-open-reports className={smallBtn} onClick={() => go(goalsHash({ screen: 'reports', goalId: goal.id }))}>Open the reports · {market} market · {competition} competition</button>
        </section>
      </div>

      <section data-goal-totals className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {([['Delivered', `${page.totals.delivered}/${page.totals.features}`], ['Under way', String(page.totals.underWay)], ['Planned', String(page.totals.planned)], ['Late', String(page.totals.late)], ['Spent so far', formatUsd(page.totals.costUsd)]] as const).map(([k, v]) => (
          <div key={k} data-total={k} className={card}><div className={label}>{k}</div><div className={`font-mono text-[20px] font-bold ${k === 'Late' && page.totals.late > 0 ? 'text-[#FFC14D]' : 'text-white'}`}>{v}</div></div>
        ))}
      </section>

      <section data-goal-projects className="space-y-3">
        <h3 className="text-[13px] font-bold tracking-[0.12em] text-[#8FE9E0]">Projects on this course · {page.projects.length}</h3>
        {page.projects.length === 0 ? <p className="text-[13px] text-gray-400">No project works for this goal yet. Attach one that exists, or create one for it.</p> : (
          <ul className="space-y-3">{page.projects.map((p) => <ProjectRow key={p.id} goalId={goal.id} p={p} busy={busy} onDetach={() => act(() => api.detachObjectiveProject(goal.id, p.id))} />)}</ul>
        )}
        <div className="grid gap-4 lg:grid-cols-2">
          <AttachProject goalId={goal.id} unattached={unattached} onDone={reload} />
          <CreateProject goalId={goal.id} agents={agents} onDone={reload} />
        </div>
      </section>

      {goal.recommendations.length > 0 && (
        <section data-goal-recommendations className={`${card} space-y-2`}>
          <h3 className={label}>On the goal sheet from the scouts · {goal.recommendations.length}</h3>
          <ul className="space-y-2">
            {goal.recommendations.map((r) => (
              <li key={r.id} data-recommendation={r.id} className="flex gap-3 items-start">
                <p className="text-[13px] text-gray-100 flex-1"><span className="font-mono text-[11px] uppercase tracking-[0.1em] text-[#FFE39A] mr-2">{r.kind}</span>{r.text}<span className="text-gray-500"> · added {formatDay(r.addedAt)}</span></p>
                <button type="button" className={smallBtn} disabled={busy} onClick={() => act(() => api.removeObjectiveRecommendation(goal.id, r.id))}>Remove</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {goal.doc.trim() && <section data-goal-doc className={card}><h3 className={label}>Notes on the sheet</h3><p className="text-[13px] text-gray-200 whitespace-pre-wrap mt-2">{goal.doc}</p></section>}

      {m.reading && (
        <section data-goal-reading className={card} title="The number is read from the delivery score of the goal's projects: no one types it.">
          <h3 className={label}>Read from the delivery score</h3>
          {m.reading.baselineEpics.length > 0 && m.start !== null && (
            <p className="text-[13px] text-gray-200 mt-2">
              <span className="font-mono font-bold text-white">start {m.start}</span> · the baseline of {m.reading.baselineEpics.join(', ')}
            </p>
          )}
          {m.reading.why && <p className="text-[13px] text-gray-400 mt-2">{m.reading.why}</p>}
        </section>
      )}

      {m.verdict && (
        <section data-goal-verdict className={card} title="The reading on the target date, against the target.">
          <p className={`text-[14px] font-semibold ${m.verdict.startsWith('reached') ? 'text-emerald-300' : 'text-ember-300'}`}>{m.verdict}</p>
        </section>
      )}

      <section data-goal-checkins className={card}>
        <h3 className={label}>Check-ins · {m.checkins.length}</h3>
        {m.checkins.length === 0 ? <p className="text-[13px] text-gray-500 mt-2">None yet.</p> : (
          <ol className="mt-2 space-y-1.5">
            {m.checkins.map((c) => (
              <li key={c.id} data-checkin-row className="flex gap-3 flex-wrap items-baseline text-[13px]">
                <span className="font-mono font-bold text-white w-[110px]">{formatValue(c.value, m.unit)}</span>
                <span className="font-mono text-[12px] text-gray-400">{formatDay(c.at)} · {SOURCE_LABEL[c.source] ?? 'typed'}{c.release ? ` · after ${c.release}` : ''}</span>
                {c.epics && c.epics.length > 0 && <span data-checkin-epics className="text-gray-300">from {c.epics.join(', ')}</span>}
                {c.note && <span className="text-gray-300">{c.note}</span>}
              </li>
            ))}
          </ol>
        )}
      </section>
    </GoalsStage>
  );
}
