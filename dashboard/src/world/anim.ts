/**
 * HOW AN AVATAR MOVES — the animation registry and the mapping from an agent's state to a cycle.
 *
 * The artwork itself is drawn sprite sheets (sheets.ts). There are no figures drawn from code:
 * an engine without a sheet shows its overhead panel and no figure.
 */
import type { CrewMember } from './crew';

/** In atlas row order (scripts/world/build_crew_sheets.py writes the rows in this order). */
export const ANIMATION_NAMES = ['idle', 'walk', 'work', 'kneel', 'repair', 'tend', 'alert', 'rest', 'call', 'jump', 'sit', 'wait', 'review', 'watch', 'cheer', 'talk'] as const;
/**
 * Cycles a character may not have been drawn in. They are on its second sheet (crewPoses.generated.ts); a
 * character without one plays the stand-in below, and nothing is drawn in code to fill the gap.
 */
export const OPTIONAL_ANIMATIONS: readonly AnimationName[] = ['wait', 'review', 'watch', 'cheer', 'talk'];
/** What is played in place of a cycle a character has not been drawn in: the one that says nearly the same. */
export const STAND_IN: Partial<Record<AnimationName, AnimationName>> = { wait: 'alert', review: 'alert', watch: 'tend', cheer: 'idle', talk: 'idle' };
export type AnimationName = (typeof ANIMATION_NAMES)[number];

/** Playback speed per cycle, in frames per second. Frame counts come from each sheet. */
export const ANIMATIONS: Record<AnimationName, { fps: number }> = {
  idle: { fps: 3 },
  walk: { fps: 8 },
  work: { fps: 5 },
  kneel: { fps: 4 },
  repair: { fps: 5 },
  tend: { fps: 4 },
  alert: { fps: 6 },
  rest: { fps: 2 },
  call: { fps: 6 },
  jump: { fps: 7 },
  sit: { fps: 2 },
  wait: { fps: 2 },
  review: { fps: 3 },
  watch: { fps: 2 },
  cheer: { fps: 6 },
  talk: { fps: 4 },
};

/**
 * HOW WORK IS DONE AT A SITE. In the concept art the crew kneel at the generator, the planter
 * and the water station, and stand at the survey tripod — so the posture belongs to the site
 * (sites.ts), and each posture has its own work cycle.
 */
export const WORK_POSTURES = ['stand', 'kneel', 'repair', 'tend'] as const;
export type WorkPosture = (typeof WORK_POSTURES)[number];
/**
 * stand  — on their feet, tool or tablet in hand (the survey tripod, doors, the pad)
 * kneel  — down on one knee, scanning the ground (water station, crates, rover track)
 * repair — kneeling at a machine with a tool (the generator)
 * tend   — crouched, hands in the soil (the planter)
 */
export const WORK_CYCLE: Record<WorkPosture, AnimationName> = { stand: 'kneel', kneel: 'kneel', repair: 'repair', tend: 'tend' };
// The site's cycle is where a working agent STARTS from when the scene gives it no cycle of
// its own. On the map each working agent plays one of the four work cycles and changes every
// 40–90 seconds (props.ts workCycleAt) — kneeling, repairing, tending, or standing with a tool.

/**
 * WHAT DRIVES EACH ANIMATION — one real event behind every cycle, most urgent first:
 *
 *   walk    the figure is moving: it arrived, its status changed, it takes a message to another agent, or it was sent back
 *   cheer   a feature of its project was just delivered
 *   rest    its task just finished (working → idle or waiting): it wipes its brow for a moment. (`jump` is drawn and unused.)
 *   call    it is stuck
 *   review  it stopped without a completion report: it holds out a clipboard for you to look at
 *   alert   it WAVES: it needs your approval or an answer. Between waves it folds its arms (`wait`), and the longer
 *           it has waited the more it waves (waving())
 *   wait    it is only waiting: arms folded, a glance at its watch
 *   talk    it is in a confer, at the table — or it has walked over to another agent with a message
 *   watch   its turn is over and what it started still runs in the background: it watches a monitor
 *   work    it is working — kneeling with a tablet, welding, at a device or standing with a tool, by what it is doing
 *           (WORK_LOOK)
 *   sit     it has been idle for 30 minutes and has reached the bench by the pond
 *   idle    it is idle — standing still at its building, or wherever you put it
 *
 * ONE LOOK PER STATE, wherever the figure stands. Nothing else may share those looks.
 *
 * Idle agents do not wander: any movement on the map means something happened.
 */
export interface Moment {
  finishing?: boolean; seated?: boolean; workCycle?: AnimationName;
  cheering?: boolean;
  /** At the table of a confer, or standing beside the agent it brought a message to. */
  talking?: boolean;
  /** Of an agent that needs you: this is one of the moments it waves (waving()). Left out, it waves. */
  waving?: boolean;
}
export function animationFor(
  member: Pick<CrewMember, 'status' | 'attention'> & { background?: boolean },
  walking: boolean,
  posture: WorkPosture = 'stand',
  moment: Moment = {},
): AnimationName {
  if (walking) return 'walk';
  if (moment.cheering && !member.attention) return 'cheer';
  if (moment.finishing) return 'rest';
  if (member.attention === 'stuck') return 'call';
  if (member.attention === 'review') return 'review';
  if (member.attention) return moment.waving === false ? 'wait' : 'alert';
  if (moment.talking) return 'talk';
  if (member.status === 'waiting') return 'wait';
  if (member.background) return 'watch';
  if (member.status === 'working') return moment.workCycle ?? WORK_CYCLE[posture];
  if (moment.seated) return 'sit';
  return 'idle';
}

/** One wave of the arm is four seconds (the filmed loop); a turn is four of them. */
const WAVE_MS = 4000;
/** How many waves in a turn of four, by how long it has waited: the first that applies. */
export const WAVES = [{ after: 30 * 60_000, of4: 4 }, { after: 10 * 60_000, of4: 3 }, { after: 2 * 60_000, of4: 2 }, { after: 0, of4: 1 }] as const;
/** Whether an agent that needs you is waving right now. It always waves for the first eight seconds. */
export function waving(waitedMs: number, now: number): boolean {
  if (waitedMs < 2 * WAVE_MS) return true;
  return Math.floor(now / WAVE_MS) % 4 < WAVES.find((w) => waitedMs >= w.after)!.of4;
}
/** Milliseconds until the answer of waving() can next change. */
export const untilNextWave = (now: number): number => WAVE_MS - (now % WAVE_MS);

/** What an agent is doing with its hands, from its last tool call. */
export const WORK_KINDS = ['reading', 'changing', 'running', 'other'] as const;
export type WorkKind = (typeof WORK_KINDS)[number];
/** Reading: on one knee with a tablet. Changing files: welding. Running and testing: at a device. Anything else: on its feet with a tool. */
export const WORK_LOOK: Record<WorkKind, AnimationName> = { reading: 'kneel', changing: 'repair', running: 'tend', other: 'work' };
