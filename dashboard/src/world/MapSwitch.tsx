/**
 * THE MAP SWITCH — which map the world is on. Every theme has its home map and the ones the outfit
 * unlocks (theme.ts MAPS_BY_THEME). A map still to earn is NOT shown here — the progress chip beside
 * it (NewMapPanel) is the only sign of it. Once unlocked it appears, and travelling there moves the
 * whole crew; the choice is remembered. With only the home map open there is nothing to choose, and
 * no switch.
 *
 * One chip that names the map you are on; pressed, it opens the list, each with its picture. It stays
 * one chip however many maps are open, so it never runs into the filters beside it.
 */
import { useEffect, useRef, useState } from 'react';
import type { WorldMap } from './theme';

export const isOpen = (m: WorldMap, unlocked: ReadonlySet<string>) => m.requires === undefined || unlocked.has(m.requires);

export function MapSwitch({ maps, current, unlocked, onGo }: {
  maps: readonly WorldMap[];
  /** The id of the map on screen. */
  current: string;
  /** The unlock ids the outfit has earned (server lib/project-rewards.ts NEW_MAPS). */
  unlocked: ReadonlySet<string>;
  onGo: (id: string) => void;
}) {
  const [listed, setListed] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  // A press anywhere else, or Escape, closes the list.
  useEffect(() => {
    if (!listed) return;
    const away = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setListed(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setListed(false); };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [listed]);
  const open = maps.filter((m) => isOpen(m, unlocked));
  if (open.length < 2) return null;
  const here = open.find((m) => m.id === current) ?? open[0];
  return (
    <div data-maps ref={root} className="relative">
      <button type="button" data-map-menu aria-haspopup="true" aria-expanded={listed} onClick={() => setListed((v) => !v)} title={`${here.name} — ${here.blurb}`}
        className="h-full px-3 py-1.5 rounded-[10px] text-left whitespace-nowrap transition-colors hover:bg-white/[0.06]">
        <span className="block font-display text-[13px] font-bold tracking-[0.1em] uppercase text-neon-100">{here.name} <span aria-hidden="true" className="text-gray-400">▾</span></span>
        <span className="block text-[12px] text-gray-400">{open.length} maps open</span>
      </button>
      {listed && (
        <div role="group" aria-label="Maps" className="absolute top-full mt-2 left-1/2 -translate-x-1/2 z-40 w-[340px] max-w-[92vw] rounded-[14px] border border-white/[0.16] bg-[rgba(10,16,32,0.97)] p-1.5 shadow-[0_20px_60px_rgba(0,0,0,0.6)]">
          {open.map((m) => {
            const on = m.id === current;
            return (
              <button key={m.id} type="button" data-map={m.id} data-current={on || undefined} aria-pressed={on}
                onClick={() => { setListed(false); if (!on) onGo(m.id); }} title={m.blurb}
                className={`w-full flex items-center gap-3 p-1.5 rounded-[10px] text-left transition-colors ${on ? 'bg-neon-500/20 shadow-[inset_0_0_0_1px_rgba(90,174,255,0.7)]' : 'hover:bg-white/[0.06]'}`}>
                <img src={m.plate.src} alt="" loading="lazy" className="w-[92px] h-[52px] rounded-[7px] object-cover shrink-0" />
                <span className="min-w-0">
                  <span className={`block font-display text-[13px] font-bold tracking-[0.1em] uppercase ${on ? 'text-neon-100' : 'text-gray-200'}`}>{m.name}</span>
                  <span data-map-says className="block text-[12px] text-gray-400">{on ? 'You are here' : 'Travel here'}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
