/**
 * THE NEXT MAP TO DISCOVER. The maps open one at a time, by what the whole outfit — every project
 * together — delivers (server lib/project-rewards.ts NEW_MAPS). On the map this is one chip: how far
 * the next one is; open, it lists each requirement with its count and a bar. Once it is met, the map
 * is in the map switch (MapSwitch.tsx) and the chip is about the one after it.
 */
import { useState } from 'react';
import type { MapProgress } from '../types';

export function NewMapPanel({ map }: { map: MapProgress }) {
  const [open, setOpen] = useState(false);
  const only = map.requirements.length === 1 ? map.requirements[0] : null;
  // One requirement says its own count; several say how many of them are met.
  const far = only ? `${Math.min(only.count, only.target)} of ${only.label}` : `${map.met} of ${map.total} done`;
  return (
    <div data-new-map={map.id} className="relative">
      <button onClick={() => setOpen((v) => !v)} aria-expanded={open} title={`${map.name} — ${far}`}
        className="h-full px-3 py-1.5 rounded-[10px] text-left whitespace-nowrap transition-colors hover:bg-white/[0.06]">
        <span className="block font-display text-[13px] font-bold tracking-[0.1em] uppercase text-gray-300">🔒 Next map</span>
        <span data-new-map-count className="block text-[12px] text-gray-400 tabular-nums">{far}</span>
      </button>
      {open && (
        <div data-new-map-panel role="dialog" aria-label={map.name}
          className="absolute top-full mt-2 left-1/2 -translate-x-1/2 z-40 w-[360px] max-w-[92vw] rounded-[14px] border border-white/[0.16] bg-[rgba(10,16,32,0.97)] p-4 shadow-[0_20px_60px_rgba(0,0,0,0.6)]">
          <p className="font-display text-[16px] font-semibold text-gray-100">{map.name}</p>
          <p data-new-map-state className="text-[13px] text-gray-400 mt-0.5 leading-snug">
            {only ? 'Opens when all your projects together have done this.' : 'Opens when all your projects together have done every one of these.'}
          </p>
          <ul className="mt-3 space-y-2.5">
            {map.requirements.map((r) => (
              <li key={r.family} data-map-requirement={r.family} data-met={r.met}>
                <div className="flex items-baseline justify-between gap-3 text-[13px]">
                  <span className={r.met ? 'text-emerald-300' : 'text-gray-200'}>{r.met ? '✓ ' : ''}{r.label}</span>
                  <span className="text-gray-400 tabular-nums">{Math.min(r.count, r.target)} / {r.target}</span>
                </div>
                <div role="progressbar" aria-label={r.label} aria-valuemin={0} aria-valuemax={r.target} aria-valuenow={Math.min(r.count, r.target)}
                  className="mt-1 h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                  <span className={`block h-full ${r.met ? 'bg-emerald-400' : 'bg-neon-400'}`} style={{ width: `${Math.min(100, Math.round((r.count / r.target) * 100))}%` }} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
