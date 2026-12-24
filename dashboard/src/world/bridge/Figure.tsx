/**
 * A DECK FIGURE: one cycle of a drawn sheet (scripts/world/build_cast.py), played in place — as its filmed
 * loop (../loops.ts) when it has one. The one
 * player for the captain, the engineer, the quartermaster and the power core.
 *
 * `height` is a number of pixels, or `stage`: as tall as the room he stands in allows (index.css
 * --figure-h), the size he has in the concept art. No sheet, no figure.
 */
import type { CSSProperties } from 'react';
import type { DeckSheet } from './art';
import { loopFor, useLoop } from '../loops';

export type FigureHeight = number | 'stage';

export function Figure({ sheet, cycle, fps, height, ...data }: { sheet: DeckSheet | null; cycle: string; fps: number; height: FigureHeight; [data: `data-${string}`]: string | boolean | undefined }) {
  const loop = sheet && sheet.rows[cycle] ? loopFor(sheet.src, cycle) : null;
  const { state, onLoad, onError } = useLoop(loop);
  if (!sheet || !sheet.rows[cycle]) return null;
  const { row, frames } = sheet.rows[cycle];
  const cols = Math.max(...Object.values(sheet.rows).map((r) => r.frames));
  const rows = Object.keys(sheet.rows).length;
  const ratio = sheet.frameW / sheet.frameH;
  const h = (n: number) => (height === 'stage' ? `calc(var(--figure-h) * ${Number(n.toFixed(5))})` : `${height * n}px`);
  return (
    <div {...data} aria-hidden="true" data-figure-height={height} className={`relative mx-auto shrink-0 ${state === 'on' ? '' : 'overflow-hidden'}`} style={{ width: h(ratio), height: h(1) }}>
      <div
        key={cycle}
        className="world-strip"
        style={{
          width: h(ratio * frames),
          height: h(1),
          backgroundImage: `url(${sheet.src})`,
          backgroundRepeat: 'no-repeat',
          backgroundSize: `${h(ratio * cols)} ${h(rows)}`,
          backgroundPosition: `0 ${h(-row)}`,
          animationDuration: `${frames / fps}s`,
          animationTimingFunction: `steps(${frames})`,
          // Its filmed loop plays over it; until that is here, he holds the first drawing.
          animationPlayState: state === 'none' ? undefined : 'paused',
          visibility: state === 'on' ? 'hidden' : undefined,
        } as CSSProperties}
      />
      {loop && state !== 'none' && (
        <img key={loop.src} data-loop={cycle} src={loop.src} alt="" draggable={false} onLoad={onLoad} onError={onError}
          className="absolute top-0 left-1/2 max-w-none pointer-events-none select-none"
          style={{ height: h(1), width: h(loop.w / sheet.frameH), transform: 'translateX(-50%)', opacity: state === 'on' ? 1 : 0 }} />
      )}
    </div>
  );
}
