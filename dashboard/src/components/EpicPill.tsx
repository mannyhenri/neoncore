/**
 * THE EPIC PILL — on a feature row: which epic it is part of, and how close that epic is to finished.
 * The roadmap was the only place that said it; the build list is where the work is picked.
 */
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import type { RoadmapChart } from '../types';
import { ROADMAP_ART } from '../world/roadmap/roadmapArt.generated';
import { THEME } from '../world/theme';

export interface FeatureEpic { id: string; name: string; icon: string; done: number; total: number }

/** Every feature of the chart → its epic. A feature in no epic is not in the map. */
export function epicsByFeature(chart: RoadmapChart | null | undefined): Map<string, FeatureEpic> {
  const out = new Map<string, FeatureEpic>();
  for (const e of chart?.epics ?? []) {
    const epic = { id: e.id, name: e.name, icon: e.icon || '', done: e.progress?.done ?? 0, total: e.progress?.total ?? e.features.length };
    for (const f of e.features) out.set(f.id, epic);
  }
  return out;
}

const TONE = {
  far: 'border-sky-400/30 text-sky-200',
  close: 'border-amber-400/50 text-amber-200',
  finished: 'border-emerald-400/40 text-emerald-200',
} as const;

export function EpicPill({ epic, className = '' }: { epic?: FeatureEpic; className?: string }) {
  if (!epic || !epic.total) return null;
  const left = Math.max(0, epic.total - epic.done);
  const state = left === 0 ? 'finished' : left <= 2 ? 'close' : 'far';
  const words = left === 0 ? 'finished' : left === 1 ? 'last one' : left === 2 ? '2 to go' : `${epic.done} of ${epic.total}`;
  // The icon is the name of a drawn emblem (the roadmap's), or an emoji on an older epic.
  const glyph = (ROADMAP_ART[THEME] ?? ROADMAP_ART.scifi).icons.find((i) => i.id === epic.icon)?.src;
  const title = left === 0 ? `Epic "${epic.name}": all ${epic.total} features done` : `Epic "${epic.name}": ${epic.done} of ${epic.total} features done, ${left} to go`;
  return (
    <span data-epic-pill data-state={state} title={title}
      className={`inline-flex items-center max-w-[220px] truncate text-[11px] px-2 py-0.5 rounded-full border whitespace-nowrap ${TONE[state]} ${className}`}>
      {glyph ? <img src={glyph} alt="" className="inline-block w-3.5 h-3.5 mr-1 align-[-2px]" /> : epic.icon && !/^[a-z-]+$/.test(epic.icon) ? `${epic.icon} ` : ''}{epic.name} · {words}
    </span>
  );
}

/** A project's roadmap, for what a feature list needs from it (its epics, the promises). null until read, or when there is none. */
export function useRoadmapChart(projectId: string | null | undefined, dep: unknown): RoadmapChart | null {
  const [chart, setChart] = useState<RoadmapChart | null>(null);
  useEffect(() => {
    let alive = true;
    setChart(null);
    if (!projectId) return;
    try {
      Promise.resolve(api.getRoadmap?.(projectId))
        .then((c) => { if (alive) setChart(c && typeof c === 'object' && Array.isArray(c.epics) ? c : null); })
        .catch(() => { if (alive) setChart(null); });
    } catch { /* nothing shown */ }
    return () => { alive = false; };
  }, [projectId, dep]);
  return chart;
}
