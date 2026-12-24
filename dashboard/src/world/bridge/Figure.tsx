/**
 * A DECK FIGURE: one cycle of a drawn sheet (scripts/world/build_cast.py), played in place. The one
 * player for the captain, the engineer, the quartermaster and the power core.
 *
 * `height` is a number of pixels, or `stage`: as tall as the room he stands in allows (index.css
 * --figure-h), the size he has in the concept art. No sheet, no figure.
 */
import type { CSSProperties } from 'react';
import type { DeckSheet } from './art';

export type FigureHeight = number | 'stage';

export function Figure({ sheet, cycle, fps, height, ...data }: { sheet: DeckSheet | null; cycle: string; fps: number; height: FigureHeight; [data: `data-${string}`]: string | boolean | undefined }) {
  if (!sheet || !sheet.rows[cycle]) return null;
  const { row, frames } = sheet.rows[cycle];
  const cols = Math.max(...Object.values(sheet.rows).map((r) => r.frames));
  const rows = Object.keys(sheet.rows).length;
  const ratio = sheet.frameW / sheet.frameH;
  const h = (n: number) => (height === 'stage' ? `calc(var(--figure-h) * ${Number(n.toFixed(5))})` : `${height * n}px`);
  return (
    <div {...data} aria-hidden="true" data-figure-height={height} className="overflow-hidden mx-auto shrink-0" style={{ width: h(ratio), height: h(1) }}>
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
        } as CSSProperties}
      />
    </div>
  );
}
