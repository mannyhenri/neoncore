/**
 * "Explain this map" (docs/codeatlas-meaning/plan.md T10): the server's estimate, shown BEFORE
 * anything runs — what would be summarized per level, the estimated input tokens and cartridge time,
 * and the per-run cap. Cancel tells the server (the estimate can then never run); Confirm starts the
 * run for exactly this estimate. Nothing pending → it says so and cannot be confirmed.
 */
import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import type { MeaningEstimate } from '@neoncore/client';
import { BTN_GHOST, BTN_PRIMARY } from '../qa/ui';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** "4 functions, 1 file and 1 repository": only the levels that have something to do. */
export function levelsText(items: MeaningEstimate['items']): string {
  const parts = [
    items.functions ? plural(items.functions, 'function', 'functions') : '',
    items.files ? plural(items.files, 'file', 'files') : '',
    items.folders ? plural(items.folders, 'folder', 'folders') : '',
    items.repository ? '1 repository' : '',
  ].filter(Boolean);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : (parts[0] ?? 'nothing');
}
const minutes = (m: number) => (m < 1 ? '< 1 min' : `${Number.isInteger(m) ? m : m.toFixed(1)} min`);

export function ExplainDialog({ estimate, busy, onCancel, onConfirm }: {
  estimate: MeaningEstimate; busy: boolean; onCancel: () => void; onConfirm: () => void;
}) {
  const { items } = estimate;
  const total = items.functions + items.files + items.folders + items.repository;
  const overCap = estimate.estimatedTokens > estimate.tokenCap;
  // Escape, like every other dialog, is Cancel.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onCancel]);
  // Portaled to <body> like every fixed overlay, so no transformed ancestor traps it under the page.
  return createPortal(
    <div
      className="fixed inset-0 z-overlay bg-black/40 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Explain this map"
      onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}
    >
      <div className="rounded-[22px] border border-[rgba(120,150,255,0.22)] shadow-[0_30px_80px_rgba(0,0,0,0.6)] w-full max-w-md p-5 space-y-4" style={{ background: 'rgba(10, 16, 32, 0.9)' }}>
        <div className="text-[15px] font-semibold text-gray-100">Explain this map</div>
        {total === 0 ? (
          <p className="text-[14px] text-gray-300">Every summary is up to date. Nothing would be sent.</p>
        ) : (
          <>
            <p className="text-[14px] text-gray-300">
              A read-only cartridge would write plain-language summaries for {levelsText(items)}. Unchanged code that already has a summary is never sent.
            </p>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[13px]">
              <dt className="text-gray-500">Input</dt><dd className="font-mono text-gray-100">about {estimate.estimatedTokens.toLocaleString('en-US')} tokens</dd>
              <dt className="text-gray-500">Time</dt><dd className="font-mono text-gray-100">about {minutes(estimate.estimatedMinutes)} of cartridge time</dd>
              <dt className="text-gray-500">Cap per run</dt><dd className="font-mono text-gray-100">{estimate.tokenCap.toLocaleString('en-US')} tokens</dd>
            </dl>
            {overCap && <p className="text-[13px] text-amber-200">This is more than the cap: the run stops when it reaches it and says how many items are left. Explain again to continue.</p>}
            <p className="text-[12px] text-gray-500">Estimates, not promises.</p>
          </>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className={BTN_GHOST} onClick={onCancel}>Cancel</button>
          <button type="button" className={BTN_PRIMARY} onClick={onConfirm} disabled={busy || total === 0}>Confirm</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
