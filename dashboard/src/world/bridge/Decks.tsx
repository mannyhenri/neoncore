/**
 * THE DECKS — Flows as the engine deck, Reporting as the power core, beside the Projects bridge.
 *
 * Like the bridge (Bridge.tsx), nothing about what the pages DO changes: the workflow panel
 * and the Reporting page are the same components, placed in a console frame. This file adds the
 * figure that stands beside each one and the gauges under it; index.css (".bridge") gives the
 * controls their console look. The figures are drawn sheets built by
 * scripts/world/build_bridge.py — no art, no figure.
 */
import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import type { Task, Workflow } from '../../types';
import { api } from '../../lib/api';
import { DECK_ART } from './art';
import type { DeckSheet } from './art';
import { Figure, type FigureHeight } from './Figure';
import { formatSpent } from './captainState';
import { useSignal } from './signals';
import { compactTokens, coreHeat, coreLevel, engineerAnim, flowGauges, quartermasterAnim, quotaOf, taskGauges, HEAT_LINE, USAGE_CHANGED } from './deckState';

/** The screens that are decks, and the backdrop each one stands on. */
export const DECK_VIEWS = ['goals', 'projects', 'workflows', 'tasks', 'reporting', 'qa', 'triage', 'logs'] as const;
export type DeckView = (typeof DECK_VIEWS)[number];
export const isDeckView = (v: string): v is DeckView => (DECK_VIEWS as readonly string[]).includes(v);

/** The `.bridge` scope and the drawn backdrop for a deck. */
/**
 * WHERE THE FIGURE STANDS IN EACH ROOM'S PICTURE. x: the spot on the floor, as a share of the picture's
 * width; floor: how far up from the picture's bottom edge his boots (the reactor's foot) are. index.css
 * .bridge-room slides the picture so that spot is under the figure, whatever the window's size.
 */
/** The stages of a project with a room of their own. The others are on the captain's bridge. */
export const STAGE_ROOMS = ['design', 'prove', 'testers', 'release', 'measure'] as const;
export type Room = DeckView | (typeof STAGE_ROOMS)[number];
export const STAND: Partial<Record<Room, { x: number; floor: number }>> = {
  goals: { x: 0.25, floor: 0.09 },       // in the pool of evening light, in front of the map table
  projects: { x: 0.235, floor: 0.08 },   // on the open deck before the consoles, clear of the chair
  workflows: { x: 0.245, floor: 0.09 },  // on the lit plates before the turbine's steps, clear of the bench
  tasks: { x: 0.215, floor: 0.1 },       // on the wet concrete before the door, clear of the forklift
  reporting: { x: 0.21, floor: 0.29 },   // on top of the pedestal
  logs: { x: 0.235, floor: 0.1 },        // before the desk with the green screen
  qa: { x: 0.225, floor: 0.08 },         // between the test chamber and the bench
  triage: { x: 0.215, floor: 0.055 },    // before the bench, beside the beetle's tank
  design: { x: 0.3, floor: 0.08 },       // at the drafting table's side
  prove: { x: 0.24, floor: 0.07 },       // before the blast window
  testers: { x: 0.345, floor: 0.135 },   // beside the simulator, on the marked floor
  release: { x: 0.19, floor: 0.07 },     // on the gantry, the rocket beside him
  measure: { x: 0.28, floor: 0.08 },     // under the dome, by the telescope
};

/** The room a project's page is in: its stage's own, or the bridge. */
export const roomOf = (view: DeckView, stage: string | null): Room => (view === 'projects' && (STAGE_ROOMS as readonly string[]).includes(stage ?? '') ? stage as Room : view);

export function deckProps(room: Room): { className: string; style?: CSSProperties } {
  const plate = DECK_ART.backdrops[room] ?? null;
  const stand = STAND[room];
  if (!plate || !stand) return { className: 'bridge' };
  // The room is clear where the figure stands, on the left, and dark under the panels.
  return {
    className: 'bridge bridge-room',
    style: { backgroundImage: `linear-gradient(90deg, rgba(5,9,20,0) 0, rgba(5,9,20,0.05) 18%, rgba(5,9,20,0.6) 34%, rgba(5,9,20,0.7)), url(${plate})`, '--stand-x': stand.x, '--stand-floor': stand.floor } as CSSProperties,
  };
}

/** A figure of a deck (Figure.tsx). */
export function DeckSprite(props: { sheet: DeckSheet | null; cycle: string; fps: number; height: FigureHeight; 'data-reach'?: boolean }) {
  return <Figure data-deck-sprite {...props} />;
}

function Gauge({ name, label, value, fill, tone }: { name: string; label: string; value: string; fill: number; tone?: 'amber' }) {
  return (
    <div data-gauge={name} data-tone={tone} className="bridge-gauge">
      <div className="min-w-0">
        <div className="bridge-gauge-label">{label}</div>
        <div className="bridge-gauge-value" data-gauge-value>{value}</div>
      </div>
      <div className="bridge-bars" aria-hidden="true">
        {Array.from({ length: 8 }, (_, i) => <span key={i} data-on={i < Math.round(Math.min(1, Math.max(0, fill)) * 8) || undefined} style={{ height: `${30 + i * 10}%` }} />)}
      </div>
    </div>
  );
}

// ── Flows: the engine deck ─────────────────────────────────────────────────────────────

function useRuns(): Workflow[] {
  const [runs, setRuns] = useState<Workflow[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => { api.getWorkflows().then((w) => { if (alive && Array.isArray(w)) setRuns(w); }).catch(() => {}); };
    load();
    const t = setInterval(load, 15_000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  return runs;
}

const ENGINEER_LINE = { idle: 'Standing by', work: 'Run in progress', call: 'A run needs you' } as const;
const ENGINEER_FPS = { idle: 3, work: 6, call: 6 } as const;

/** The engineer and his helper, beside the workflows. His cycle is the state of the runs. */
export function EngineerPost({ height = 'stage' }: { height?: FigureHeight }) {
  const anim = engineerAnim(useRuns());
  return (
    <div className="bridge-captain" data-deck-state={anim}>
      <DeckSprite data-reach sheet={DECK_ART.sheets.engineer} cycle={anim} fps={ENGINEER_FPS[anim]} height={height} />
      <div className="bridge-readout" role="status" data-alert={anim === 'call' || undefined}>{ENGINEER_LINE[anim]}</div>
    </div>
  );
}

export function FlowGauges() {
  const g = flowGauges(useRuns(), Date.now());
  return (
    <div className="bridge-gauges" aria-label="Readings · runs">
      <Gauge name="running" label="Running" value={String(g.running)} fill={g.running / 4} />
      <Gauge name="waiting" label="Waiting on you" value={String(g.waiting)} fill={g.waiting / 4} tone="amber" />
      <Gauge name="done" label="Done today" value={String(g.doneToday)} fill={g.doneToday / 8} />
    </div>
  );
}

// ── Tasks: the cargo bay ───────────────────────────────────────────────────────────────

const QUARTERMASTER_LINE = { idle: 'Standing by', work: 'Task in hand', call: 'A task failed' } as const;
const QUARTERMASTER_FPS = { idle: 3, work: 6, call: 6 } as const;

/** The quartermaster and her cargo drone, beside the task queue. Her cycle is the state of the tasks. */
export function QuartermasterPost({ tasks, height = 'stage' }: { tasks: readonly Task[]; height?: FigureHeight }) {
  const anim = quartermasterAnim(tasks, Date.now());
  return (
    <div className="bridge-captain" data-deck-state={anim}>
      <DeckSprite sheet={DECK_ART.sheets.quartermaster} cycle={anim} fps={QUARTERMASTER_FPS[anim]} height={height} />
      <div className="bridge-readout" role="status" data-alert={anim === 'call' || undefined}>{QUARTERMASTER_LINE[anim]}</div>
    </div>
  );
}

export function TaskGauges({ tasks }: { tasks: readonly Task[] }) {
  const g = taskGauges(tasks, Date.now());
  return (
    <div className="bridge-gauges" aria-label="Readings · tasks">
      <Gauge name="queued" label="Queued" value={String(g.queued)} fill={g.queued / 8} tone="amber" />
      <Gauge name="active" label="In progress" value={String(g.active)} fill={g.active / 4} />
      <Gauge name="done" label="Done today" value={String(g.doneToday)} fill={g.doneToday / 8} />
    </div>
  );
}

// ── Reporting: the power core ─────────────────────────────────────────────────────────────

type Rate = Awaited<ReturnType<typeof api.getBurnRate>>;

/** This server's burn rate over the trailing week — the same reading the header badge starts from. */
function useRate(): Rate | null {
  const [rate, setRate] = useState<Rate | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      api.getBurnRate(7)
        .then((r) => { if (alive) setRate(r && typeof r.tokensPerHour === 'number' && Number.isFinite(r.tokensPerHour) ? r : null); })
        .catch(() => { if (alive) setRate(null); });
    };
    load();
    const t = setInterval(load, 5 * 60_000);
    // A reading logged or removed on the Tokens page changes the quota now, not in five minutes.
    window.addEventListener(USAGE_CHANGED, load);
    return () => { alive = false; clearInterval(t); window.removeEventListener(USAGE_CHANGED, load); };
  }, []);
  return rate;
}

const CORE_LINE = { low: 'Core idling', normal: 'Core steady', high: 'Core running hot', warn: 'Quota nearly gone' } as const;
const CORE_FPS = { low: 3, normal: 5, high: 8, warn: 8 } as const;
/** How many embers rise off the core at each heat stage. */
const EMBERS = { none: 0, amber: 4, orange: 8, red: 12 } as const;

/** The reactor core and the drone: how hard the fleet is burning, and how much quota is left. */
export function CorePost({ height = 'stage' }: { height?: FigureHeight }) {
  const rate = useRate();
  const quota = quotaOf(rate);
  const level = coreLevel({ tokensPerHour: rate?.tokensPerHour ?? 0, warn: quota?.warn ?? false });
  const heat = coreHeat(quota?.pct);
  const hot = heat.stage !== 'none';
  return (
    <div className="bridge-captain" data-deck-state={level}>
      {/* The heat is laid over the drawn core — a tint, a glow and embers — never a second drawing. */}
      <div className="core-heat" data-core-heat={heat.stage} style={{ '--heat': heat.glow } as CSSProperties}>
        <DeckSprite sheet={DECK_ART.sheets.core} cycle={level} fps={CORE_FPS[level]} height={height} />
        {hot && <div className="core-heat-glow" aria-hidden="true" />}
        {hot && Array.from({ length: EMBERS[heat.stage] }, (_, i) => (
          <span key={i} className="core-ember" aria-hidden="true" style={{ left: `${22 + ((i * 37) % 56)}%`, animationDelay: `${(i * 0.43) % 2.4}s`, animationDuration: `${2.2 + (i % 3) * 0.5}s` }} />
        ))}
      </div>
      <div className="bridge-readout" role="status" data-alert={level === 'warn' || hot || undefined} data-heat={hot ? heat.stage : undefined}>{heat.stage === 'red' ? HEAT_LINE.red : level === 'warn' ? CORE_LINE.warn : hot ? HEAT_LINE[heat.stage as keyof typeof HEAT_LINE] : CORE_LINE[level]}</div>
      <div className="bridge-rate" data-core-rate>{rate ? `${compactTokens(rate.tokensPerHour)} TOK / HR` : 'NO READING'}</div>
      {quota && (
        <div className="bridge-tank" data-quota-tank={quota.pct} data-alert={quota.warn || undefined} data-heat={hot ? heat.stage : undefined} title="What the tank holds is what is LEFT of the subscription quota">
          <div className="bridge-tank-glass" aria-hidden="true"><div data-quota-fill style={{ height: `${Math.max(0, 100 - quota.pct)}%` }} /></div>
          <div>
            <div className="bridge-gauge-label">Claude quota</div>
            <div className="bridge-gauge-value">{quota.pct}% used</div>
            {quota.resetsIn && <div className="bridge-gauge-label">Resets in {quota.resetsIn}</div>}
          </div>
        </div>
      )}
    </div>
  );
}

export function TokenGauges() {
  const rate = useRate();
  const none = '—';
  return (
    <div className="bridge-gauges" aria-label="Readings · burn">
      <Gauge name="day" label="Tokens / day" value={rate ? compactTokens(rate.tokensPerDay) : none} fill={rate ? rate.tokensPerDay / 1e9 : 0} />
      <Gauge name="cost" label="Cost / day" value={rate ? formatSpent(rate.costPerDay) : none} fill={rate ? rate.costPerDay / 1000 : 0} tone="amber" />
      <Gauge name="cartridges" label="Cartridges burning" value={rate ? String(rate.activeCartridges) : none} fill={rate ? rate.activeCartridges / 8 : 0} />
    </div>
  );
}

// ── Logs, QA and Triage: the figure's cue is what its page says (signals.ts) ────────────────

const POSTS = {
  logs: { sheet: 'operator', idle: 'Channel quiet', work: 'Traffic coming in', call: 'A problem in the logs' },
  qa: { sheet: 'inspector', idle: 'Standing by', work: 'Tests running', call: 'QA needs you' },
  triage: { sheet: 'hunter', idle: 'No bug on the loose', work: 'On a bug', call: 'A bug needs you' },
} as const;

/** The signals operator, the quality inspector or the bug hunter. `urgent`: something for that room is on the Needs-you list. */
export function RoomPost({ room, urgent = false, height = 'stage' }: { room: keyof typeof POSTS; urgent?: boolean; height?: FigureHeight }) {
  const said = useSignal(room);
  const anim = urgent || said === 'call' ? 'call' : said === 'work' ? 'work' : 'idle';
  const post = POSTS[room];
  return (
    <div className="bridge-captain" data-deck-state={anim} data-room-post={room}>
      <DeckSprite data-reach={room === 'triage' || undefined} sheet={DECK_ART.sheets[post.sheet]} cycle={anim} fps={ENGINEER_FPS[anim]} height={height} />
      <div className="bridge-readout" role="status" data-alert={anim === 'call' || undefined}>{post[anim]}</div>
    </div>
  );
}
