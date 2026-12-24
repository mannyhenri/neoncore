/**
 * THE GOALS DECK — every goal the executives agreed on, each with its measure and whether the
 * number is moving. A goal's bar lights only for movement someone measured (goalsModel.ts).
 */
import { EmptyScene } from '../EmptyScene';
import type { ObjectiveCard } from '../../types';
import { THEME } from '../../world/theme';
import { ROADMAP_ART } from '../../world/roadmap/roadmapArt.generated';
import { goalsHash } from '../../lib/goalsSelection';
import { projectHash } from '../../lib/projectSelection';
import { Cells, GoalsStage, NeedsPill, card, label, primaryBtn, quietBtn } from './GoalsShell';
import { MOVING_LABEL, cellsLit, deckGauges, formatDay, formatUsd, formatValue, gainedLine, goalsCaptainAnim } from './goalsModel';

const ART = ROADMAP_ART[THEME] ?? ROADMAP_ART.scifi;
const go = (hash: string) => { window.location.hash = hash; };

/** The destination a goal is: the drawn planet of the star chart, still. */
function Planet({ size = 58, dim = false }: { size?: number; dim?: boolean }) {
  const art = ART?.destination;
  if (!art) return <span aria-hidden="true" className="rounded-full bg-neon-500/40 shrink-0" style={{ width: size, height: size }} />;
  return <span aria-hidden="true" className="shrink-0 rounded-full" style={{
    width: size, height: size, backgroundImage: `url(${art.src})`, backgroundRepeat: 'no-repeat',
    backgroundSize: `${size * art.frames}px ${size}px`, opacity: dim ? 0.45 : 1, filter: dim ? 'grayscale(0.7)' : undefined,
  }} />;
}

export function GoalCard({ goal }: { goal: ObjectiveCard }) {
  const lit = cellsLit(goal);
  const measured = goal.currentValue !== null;
  const wrong = goal.moving === 'flat' || goal.moving === 'down';
  return (
    <article data-goal-card={goal.id} data-goal-status={goal.status} data-goal-moving={goal.moving} className={`${card} flex flex-col gap-3`}>
      <header className="flex items-start gap-3">
        <Planet dim={goal.status === 'dropped'} />
        <div className="min-w-0 flex-1">
          <div className={label}>Destination{goal.targetDate ? ` · by ${formatDay(goal.targetDate)}` : ''}</div>
          <h3 className="text-[16px] font-bold text-white leading-snug break-words">{goal.name}</h3>
          {goal.why && <p className="text-[13px] text-gray-300 mt-1 line-clamp-2">{goal.why}</p>}
        </div>
      </header>

      <div className="rounded-[6px] border border-[rgba(124,196,255,0.2)] bg-black/30 p-3 space-y-2" data-goal-measure>
        <div className="flex items-baseline justify-between gap-3 flex-wrap">
          <span className="text-[13px] text-gray-200">{goal.measure || 'No measure agreed yet'}</span>
          <span className="font-mono text-[18px] font-bold text-white" data-goal-now>{measured ? formatValue(goal.currentValue, goal.unit) : 'Not measured'}</span>
        </div>
        <Cells lit={lit} tone={goal.status === 'reached' ? 'green' : wrong ? 'amber' : 'cyan'}
          label={measured ? `${goal.measure}: ${gainedLine(goal) || 'measured'}` : `${goal.measure || 'The measure'}: not measured yet`} />
        <div className="flex items-center justify-between gap-3 flex-wrap text-[12px] text-gray-400 font-mono">
          <span>Started at {formatValue(goal.startValue, goal.unit)} · Target {formatValue(goal.targetValue, goal.unit)}{measured && gainedLine(goal) ? ` · ${gainedLine(goal)}` : ''}</span>
          <span data-goal-moving-label className={wrong ? 'text-[#FFC14D]' : goal.moving === 'up' ? 'text-emerald-300' : 'text-gray-400'}>{goal.status === 'reached' ? 'Reached' : MOVING_LABEL[goal.moving]}</span>
        </div>
      </div>

      <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[12px]">
        <div><dt className={label}>Owner</dt><dd className="text-gray-200 truncate">{goal.owner || 'Nobody yet'}</dd></div>
        <div><dt className={label}>Projects</dt><dd className="text-gray-200">{goal.projects}</dd></div>
        <div><dt className={label}>Features</dt><dd className="text-gray-200">{goal.features ? `${goal.features.delivered}/${goal.features.total}` : '0/0'}</dd></div>
        <div><dt className={label}>Spent</dt><dd className="text-gray-200">{formatUsd(goal.costUsd ?? 0)}</dd></div>
      </dl>

      {(goal.projectList?.length ?? 0) > 0 && (
        <div className="flex gap-1.5 flex-wrap">
          {goal.projectList.map((p) => (
            <a key={p.id} href={projectHash(p.id)} data-goal-project={p.id}
              className="inline-flex items-center gap-1.5 rounded-[5px] border border-white/10 bg-white/[0.04] px-2 py-1 text-[12px] text-gray-200 hover:border-[rgba(46,230,214,0.7)]">
              <span aria-hidden="true" className="w-2 h-2 rounded-full" style={{ background: p.color || '#7CC4FF' }} />{p.name}
            </a>
          ))}
        </div>
      )}

      <footer className="flex items-center justify-between gap-2 flex-wrap mt-auto pt-1">
        <div className="flex gap-2 flex-wrap items-center">
          {goal.needs > 0 && <NeedsPill>{goal.moving === 'flat' || goal.moving === 'down' ? 'Shipped and the number has not moved' : 'A release shipped: check in the number'}</NeedsPill>}
          {goal.late && goal.status === 'active' && <NeedsPill>{goal.daysLeft !== null ? `${-goal.daysLeft}d past its date` : 'Past its date'}</NeedsPill>}
          {goal.status === 'reached' && <span data-goal-reached className="inline-flex items-center gap-1.5 text-[12px] font-mono uppercase tracking-[0.08em] text-[#FFE39A]"><span aria-hidden="true">★</span>Goal reached</span>}
          {goal.status === 'dropped' && <span className="text-[12px] font-mono uppercase tracking-[0.08em] text-gray-500">Archived</span>}
        </div>
        <button type="button" className={quietBtn} onClick={() => go(goalsHash({ screen: 'goal', goalId: goal.id }))}>Open goal</button>
      </footer>
    </article>
  );
}

export function GoalsDeck({ goals, unattached, error, loaded }: {
  goals: ObjectiveCard[]; unattached: { id: string; name: string; color: string }[]; error: string; loaded: boolean;
}) {
  const g = deckGauges(goals);
  const live = goals.filter((c) => c.status !== 'dropped');
  const archived = goals.filter((c) => c.status === 'dropped');
  const reached = live.filter((c) => c.status === 'reached').length;
  const anim = goalsCaptainAnim({ needYou: g.needYou, late: live.some((c) => c.late && c.status === 'active'), wrongWay: live.some((c) => c.moving === 'down'), goals: live.length });
  const line = {
    call: `${g.needYou} ${g.needYou === 1 ? 'goal needs' : 'goals need'} you`,
    worry: 'A goal is off its course',
    log: `${live.length} ${live.length === 1 ? 'goal' : 'goals'} on the chart`,
    idle: 'No goal set yet', brief: 'Briefing under way', celebrate: 'Goal reached',
  }[anim];
  return (
    <GoalsStage screen="deck" captain={{ anim, line, plate: reached > 0 ? `${reached} ${reached === 1 ? 'goal' : 'goals'} reached` : undefined }}
      bar={<>
        <div className="min-w-0 flex-1">
          <div className={label}>Goals</div>
          <h2 className="text-[20px] font-bold text-white">What the executives agreed on</h2>
        </div>
        {unattached.length > 0 && <span data-unattached-count className="text-[12px] font-mono uppercase tracking-[0.08em] text-gray-400" title={unattached.map((p) => p.name).join(', ')}>Projects with no goal · {unattached.length}</span>}
        <button type="button" className={primaryBtn} onClick={() => go(goalsHash({ screen: 'new' }))}>+ New goal</button>
      </>}
      gauges={[
        { name: 'on-course', label: 'Goals on course', value: `${g.onCourse}/${g.goals}`, fill: g.goals ? g.onCourse / g.goals : 0 },
        { name: 'delivered', label: 'Features delivered for a goal', value: `${g.delivered}/${g.features}`, fill: g.features ? g.delivered / g.features : 0 },
        { name: 'spent', label: 'Spent on goals', value: formatUsd(g.spentUsd), fill: g.spentUsd > 0 ? 1 : 0, tone: 'amber' },
      ]}>
      {error && <p role="alert" className="text-[13px] text-ember-300">{error}</p>}
      {loaded && !error && live.length === 0 && (
        <div data-goals-empty className={`${card} text-center pt-4 pb-8 space-y-3`}>
          <EmptyScene scene="journey"><h3 className="text-[16px] font-bold text-white">No goal on the chart yet</h3></EmptyScene>
          <p className="text-[13px] text-gray-300 max-w-[560px] mx-auto">A goal is an outcome the executives agreed on, with one number that says whether it is reached. Sit down with the captain: he asks for the outcome, why it matters, the measure, where it starts, the target, the owner and the date.</p>
          <button type="button" className={primaryBtn} onClick={() => go(goalsHash({ screen: 'new' }))}>+ New goal</button>
        </div>
      )}
      {live.length > 0 && <div className="grid gap-4 xl:grid-cols-2" data-goal-cards>{live.map((c) => <GoalCard key={c.id} goal={c} />)}</div>}
      {archived.length > 0 && (
        <details data-goals-archived>
          <summary className="cursor-pointer text-[12px] text-gray-400">Archived goals · {archived.length}</summary>
          <div className="grid gap-4 xl:grid-cols-2 mt-3">{archived.map((c) => <GoalCard key={c.id} goal={c} />)}</div>
        </details>
      )}
    </GoalsStage>
  );
}
