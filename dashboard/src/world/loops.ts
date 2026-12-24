/**
 * THE FILMED LOOPS: every cycle of every figure as a smooth loop, beside its drawn sheet —
 * /world/bridge/captain.png has /world/bridge/captain.motion/<cycle>.webp (scripts/world/build_motion.py).
 * The sheet stays: its frame is shown until the loop has loaded, to people who asked for less motion, and
 * for a sheet that has no loop (a theme of your own: the server answers 404 for the loops of a replaced sheet).
 */
import { useState } from 'react';
import { LOOPS } from './loops.generated';

export interface FilmedLoop { src: string; /** Width of the loop's picture, in the sheet's cell pixels: it may be wider than the cell, for a raised arm. */ w: number }

const still = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export function loopFor(sheetSrc: string, cycle: string): FilmedLoop | null {
  const w = LOOPS[sheetSrc]?.[cycle];
  return w === undefined || still() ? null : { src: sheetSrc.replace(/\.png$/, `.motion/${cycle}.webp`), w };
}

/** Whether a figure's loop is on screen, still loading (hold the sheet's first frame), or not to be had (play the sheet). */
export function useLoop(loop: FilmedLoop | null) {
  const [seen, setSeen] = useState<Record<string, 'on' | 'none'>>({});
  const state = loop === null ? 'none' : seen[loop.src] ?? 'loading';
  const say = (is: 'on' | 'none') => () => { if (loop) setSeen((all) => ({ ...all, [loop.src]: is })); };
  return { state, onLoad: say('on'), onError: say('none') } as const;
}
