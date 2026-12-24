/**
 * THE PROJECT'S STAGES — the rail that replaces the eight tabs (lib/projectStages.ts), the goal the
 * project serves, shown in its header, and the two stages the goal brings: Goal (why the project
 * exists, which epics serve it) and Measure (did the number move).
 */
import { EmptyScene } from './EmptyScene';
import { useEffect, useState } from 'react';
import type { ObjectiveServing, Project, RoadmapEpic } from '../types';
import { api } from '../lib/api';
import { testerApi, type EpicTestView } from '../lib/testerApi';
import { goalsHash } from '../lib/goalsSelection';
import { PROJECT_STAGES, SIDE_PAGES, STAGE_HINT, STAGE_LABEL, type ProjectPage, type SidePage, type StageReading } from '../lib/projectStages';
import { openView } from '../lib/views';
import { formatDay, formatValue } from './goals/goalsModel';

const eyebrow = 'font-mono text-[11px] uppercase tracking-[0.12em] text-gray-400';
const quiet = 'h-9 px-3 rounded-[8px] text-[13px] font-semibold border border-white/15 text-gray-200 hover:bg-white/[0.06] transition-colors';
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Which goal the project serves, epic by epic. Null while unknown (or when the server has no goals yet). */
export function useServing(projectId: string, version: number): { serving: ObjectiveServing | null; setServing: (s: ObjectiveServing) => void } {
  const [serving, setServing] = useState<ObjectiveServing | null>(null);
  useEffect(() => {
    let alive = true;
    setServing(null);
    try {
      Promise.resolve(api.getObjectiveServing?.(projectId))
        .then((s) => { if (alive) setServing(s && typeof s === 'object' && 'objective' in s ? s : null); })
        .catch(() => { if (alive) setServing(null); });
    } catch { /* none shown */ }
    return () => { alive = false; };
  }, [projectId, version]);
  return { serving, setServing };
}

/** The epics the project's testers have (null = it sends nothing to testers, or not read yet). Loaded once per version. */
export function useEpicTests(projectId: string, version: number): EpicTestView[] | null {
  const [tests, setTests] = useState<EpicTestView[] | null>(null);
  useEffect(() => {
    let alive = true;
    setTests(null);
    try {
      Promise.resolve(testerApi.view(projectId))
        .then((v) => { if (alive) setTests(v && v.enabled ? v.epicTests ?? [] : null); })
        .catch(() => { if (alive) setTests(null); });
    } catch { /* none shown */ }
    return () => { alive = false; };
  }, [projectId, version]);
  return tests;
}

/** The stage rail: eight stages in order, each with what it counts and what waits on a person there. */
export function StageRail({ page, onPage, readings, setup }: {
  page: ProjectPage; onPage: (p: ProjectPage) => void; readings: StageReading[]; setup: { ready: number; total: number } | null;
}) {
  const side = (p: SidePage) => (
    <button key={p} type="button" data-side-page={p} title={STAGE_HINT[p]} aria-current={page === p ? 'page' : undefined} onClick={() => onPage(p)}
      className={`h-9 px-3 rounded-[8px] text-[13px] font-semibold border transition-colors ${page === p ? 'border-neon-500/60 bg-neon-500/15 text-neon-50' : setup && p === 'setup' && setup.ready < setup.total ? 'border-ember-500/50 text-ember-300 hover:bg-ember-500/10' : 'border-white/15 text-gray-300 hover:bg-white/[0.06]'}`}>
      {p === 'setup' && setup ? `Setup · ${setup.ready} of ${setup.total} ready` : STAGE_LABEL[p]}
    </button>
  );
  return (
    <div className="space-y-3" data-stage-rail>
      <div role="tablist" aria-label="Stages of the project" className="flex gap-1.5 overflow-x-auto pb-1">
        {readings.map((r, i) => {
          const on = page === r.stage;
          return (
            <button key={r.stage} type="button" role="tab" aria-selected={on} data-stage={r.stage} data-you={r.you > 0 ? r.you : undefined}
              title={STAGE_HINT[r.stage]} onClick={() => onPage(r.stage)}
              className={`flex-1 min-w-[112px] text-left rounded-[8px] border px-3 py-2 transition-colors ${
                on ? 'border-neon-500/70 bg-neon-500/15 shadow-[inset_0_-2px_0_#3FB4FF]' : r.you > 0 ? 'border-[#F5A524]/55 bg-[#F5A524]/[0.07] hover:bg-[#F5A524]/[0.12]' : 'border-white/10 bg-white/[0.03] hover:bg-white/[0.06]'}`}>
              <span className="block font-mono text-[11px] text-gray-500">{String(i + 1).padStart(2, '0')}</span>
              <span className={`block text-[14px] font-bold ${on ? 'text-white' : 'text-gray-200'}`}>{STAGE_LABEL[r.stage]}</span>
              <span className="block text-[12px] font-mono text-gray-400 min-h-[18px] truncate">
                {r.count}{r.count && r.you > 0 ? ' · ' : ''}{r.you > 0 && <em className="not-italic text-[#FFC14D]">{r.you} for you</em>}
              </span>
            </button>
          );
        })}
      </div>
      <div className="flex items-center gap-2 flex-wrap" data-beside-stages>
        <span className={eyebrow}>Beside the stages</span>
        {SIDE_PAGES.map(side)}
      </div>
    </div>
  );
}
export const stageCount = PROJECT_STAGES.length;

/** In the project's header: the goal it serves, and where the number stands. Links back to the goal. */
export function ServesGoalStrip({ serving }: { serving: ObjectiveServing | null }) {
  if (!serving) return null;
  const g = serving.objective;
  if (!g) {
    return (
      <div data-serves-goal="none" className="flex items-center gap-3 flex-wrap rounded-[8px] border border-[#F5A524]/45 bg-[#F5A524]/[0.06] px-3 py-2.5">
        <div className="min-w-0 flex-1"><div className={`${eyebrow} !text-[#FFC14D]`}>No goal</div><div className="text-[13px] text-gray-300">This project is not attached to a goal, so its work is not counted for one.</div></div>
        <a href={goalsHash()} className={`${quiet} inline-flex items-center`}>Attach it on a goal ›</a>
      </div>
    );
  }
  return (
    <a href={goalsHash({ screen: 'goal', goalId: g.id })} data-serves-goal={g.id} title="Open the goal"
      className="flex items-center gap-3 flex-wrap rounded-[8px] border border-[#2EE6D6]/40 bg-[#2EE6D6]/[0.06] px-3 py-2.5 hover:bg-[#2EE6D6]/[0.1] transition-colors">
      <svg aria-hidden="true" viewBox="0 0 24 24" className="w-6 h-6 shrink-0 text-[#8FE9E0]" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="4.5" /><circle cx="12" cy="12" r="1" fill="currentColor" /></svg>
      <div className="min-w-0 flex-1">
        <div className={`${eyebrow} !text-[#8FE9E0]`}>Serves the goal{g.status === 'reached' ? ' · reached' : ''}</div>
        <div className="text-[15px] font-bold text-white truncate">{g.name}</div>
      </div>
      <div className="flex gap-4 text-[12px] font-mono text-gray-300">
        <span>Now <b className="text-white">{g.currentValue === null ? 'not measured' : formatValue(g.currentValue, g.unit)}</b></span>
        <span>Target <b className="text-white">{formatValue(g.targetValue, g.unit)}</b>{g.targetDate ? ` by ${formatDay(g.targetDate)}` : ''}</span>
      </div>
    </a>
  );
}

function GoalFacts({ serving }: { serving: ObjectiveServing }) {
  const g = serving.objective!;
  const cells = ([['Started at', formatValue(g.startValue, g.unit)], ['Now', g.currentValue === null ? 'Not measured' : formatValue(g.currentValue, g.unit)], [`Target${g.targetDate ? ` · by ${formatDay(g.targetDate)}` : ''}`, formatValue(g.targetValue, g.unit)]] as const);
  return (
    <div className="grid gap-3 sm:grid-cols-3" data-goal-facts>
      {cells.map(([k, v]) => <div key={k} className="rounded-[8px] border border-white/10 bg-white/[0.03] px-3 py-2.5"><div className={eyebrow}>{k}</div><div className="font-mono text-[20px] font-bold text-white">{v}</div></div>)}
    </div>
  );
}

const NoGoal = ({ what }: { what: string }) => (
  <div data-stage-no-goal className="rounded-[8px] border border-[#F5A524]/45 bg-[#F5A524]/[0.06] px-4 py-4 space-y-2">
    <p className="text-[14px] text-gray-200">This project serves no goal yet, so {what}.</p>
    <a href={goalsHash()} className={`${quiet} inline-flex items-center`}>Open Goals to attach it ›</a>
  </div>
);

/** GOAL — why the project exists: the goal and its measure, which epics serve it, and the MVP against it. */
export function GoalStage({ project, serving, version, onServing, onPlan }: {
  project: Project; serving: ObjectiveServing | null; version: number; onServing: (s: ObjectiveServing) => void; onPlan: () => void;
}) {
  const [epics, setEpics] = useState<RoadmapEpic[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  useEffect(() => {
    let alive = true;
    api.getRoadmap(project.id).then((r) => { if (alive) setEpics(r.epics); }).catch((e) => { if (alive) setErr(errText(e)); });
    return () => { alive = false; };
  }, [project.id, version]);
  if (!serving) return <p className="text-[13px] text-gray-500">Reading the goal</p>;
  if (!serving.objective) return <NoGoal what="its epics cannot say which goal they serve" />;
  const g = serving.objective;
  const toggle = (epicId: string, serves: boolean) => {
    setBusy(epicId); setErr('');
    api.setEpicServes(epicId, serves).then(onServing).catch((e) => setErr(errText(e))).finally(() => setBusy(''));
  };
  return (
    <section data-stage-panel="goal" className="space-y-4">
      <div className="flex items-start gap-3 flex-wrap">
        <div className="min-w-0 flex-1">
          <div className={eyebrow}>Why this project exists</div>
          <h3 className="text-[18px] font-bold text-white">{g.name}</h3>
          <p className="text-[13px] text-gray-400">{g.measure ? `Measured by: ${g.measure}. ` : ''}The goal and its measure go out with the vision and with every task a cartridge receives.</p>
        </div>
        <a href={goalsHash({ screen: 'goal', goalId: g.id })} className={`${quiet} inline-flex items-center`}>Open the goal ›</a>
      </div>
      <GoalFacts serving={serving} />
      <div className="space-y-2" data-epics-serve>
        <div className="flex items-baseline gap-3 flex-wrap">
          <h4 className={eyebrow}>Which epics serve the goal</h4>
          {serving.mvp.total > 0 && <span data-mvp-against-goal className={`text-[12px] font-mono ${serving.mvp.serving < serving.mvp.total ? 'text-[#FFC14D]' : 'text-emerald-300'}`}>MVP: {serving.mvp.serving} of {serving.mvp.total} features serve the goal</span>}
        </div>
        {epics === null ? <p className="text-[13px] text-gray-500">Reading the plan</p> : epics.length === 0 ? (
          <EmptyScene scene="journey"><p className="text-[13px] text-gray-400">No epic planned yet. <button type="button" className="text-neon-400 hover:text-neon-300" onClick={onPlan}>Plan the route</button>, and each epic says here whether it serves the goal.</p></EmptyScene>
        ) : (
          <ul className="space-y-1.5">
            {epics.map((e) => {
              const serves = serving.epics[e.id] !== false;
              return (
                <li key={e.id} data-epic-serves={serves ? 'true' : 'false'} className={`flex items-center gap-3 rounded-[8px] border px-3 py-2 ${serves ? 'border-white/10 bg-white/[0.03]' : 'border-[#F5A524]/40 bg-[#F5A524]/[0.05]'}`}>
                  <span className="text-[14px] text-gray-100 min-w-0 flex-1 truncate">{e.name}</span>
                  <span className={`font-mono text-[11px] uppercase tracking-[0.1em] ${serves ? 'text-[#8FE9E0]' : 'text-[#FFC14D]'}`}>{serves ? 'Serves the goal' : 'No goal'}</span>
                  <button type="button" className="text-[12px] font-semibold text-neon-400 hover:text-neon-200 disabled:opacity-50" disabled={busy === e.id} onClick={() => toggle(e.id, !serves)}>{serves ? 'Mark no goal' : 'Mark as serving'}</button>
                </li>
              );
            })}
          </ul>
        )}
        <p className="text-[12px] text-gray-500">A feature serves the goal when its epic does.</p>
      </div>
      {err && <p role="alert" className="text-[13px] text-ember-300">{err}</p>}
    </section>
  );
}

/** MEASURE — did the number move. The check-in itself is on the goal's page, where every project for it is counted. */
export function MeasureStage({ serving, delivered, you }: { serving: ObjectiveServing | null; delivered: number; you: number }) {
  if (!serving) return <p className="text-[13px] text-gray-500">Reading the goal</p>;
  if (!serving.objective) return <NoGoal what="there is no number to check after a release" />;
  const g = serving.objective;
  return (
    <section data-stage-panel="measure" className="space-y-4">
      <div className="flex items-start gap-3 flex-wrap">
        <div className="min-w-0 flex-1">
          <div className={eyebrow}>Did the number move</div>
          <h3 className="text-[18px] font-bold text-white">{g.measure || g.name}</h3>
          <p className="text-[13px] text-gray-400">{delivered} feature{delivered === 1 ? '' : 's'} delivered in this project. Delivered work does not move the number here; a check-in does.</p>
        </div>
        <a href={goalsHash({ screen: 'goal', goalId: g.id })} data-check-in-link className="h-10 px-4 rounded-[8px] text-[13px] font-bold inline-flex items-center bg-[#F5A524] text-[#1A1204] hover:bg-[#FFC14D] transition-colors">Check in the number ›</a>
      </div>
      <GoalFacts serving={serving} />
      {you > 0 && <p data-measure-waits className="text-[13px] text-[#FFC14D]">{you === 1 ? 'The measure waits on you' : `${you} things about the measure wait on you`}: work shipped and the number was not checked in, or it did not move.</p>}
      {g.status === 'reached' && <p className="text-[13px] text-[#FFE39A]">★ Goal reached: the number met its target.</p>}
    </section>
  );
}

/** From Prove and Release: the two sections that test the app and work its bugs. */
export function StageDoors() {
  return (
    <div data-stage-doors className="flex items-center gap-2 flex-wrap">
      <span className={eyebrow}>Also at this stage</span>
      <button type="button" data-door="qa" className={quiet} onClick={() => openView('qa')}>Open QA ›</button>
      <button type="button" data-door="triage" className={quiet} onClick={() => openView('triage')}>Open Bug Triage ›</button>
    </div>
  );
}
