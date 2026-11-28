/**
 * Ask the impact of a change that is not one star (docs/codeatlas-impact/plan.md T11): a pasted
 * unified diff, the repo's uncommitted changes, or a branch / commit range. One star's impact is the
 * Inspector's "Impact" button. The answer shows in the impact panel and as a shockwave on the map.
 */
import { useState } from 'react';
import type { AtlasImpactChange } from '@neoncore/client';

const FIELD = 'w-full rounded-[10px] bg-ink border border-white/[0.1] px-2.5 py-1.5 text-[12px] font-mono text-gray-100 placeholder:text-gray-600';
const BUTTON = 'h-8 px-3 rounded-[8px] border border-neon-400/40 text-[12px] font-semibold text-neon-200 hover:bg-neon-400/[0.08] disabled:opacity-50';

export function ImpactTab({ busy, onAsk }: { busy: boolean; onAsk: (change: AtlasImpactChange) => void }) {
  const [diff, setDiff] = useState('');
  const [range, setRange] = useState('');
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <textarea aria-label="Diff" rows={5} value={diff} onChange={(e) => setDiff(e.target.value)} placeholder="Paste a unified diff (git diff)…" className={FIELD} />
        <button type="button" className={BUTTON} disabled={busy} onClick={() => { if (diff.trim()) onAsk({ diff }); }}>Show impact</button>
      </div>
      <button type="button" className={BUTTON} disabled={busy} onClick={() => onAsk({ workingTree: true })}>Uncommitted changes</button>
      <div className="space-y-1.5">
        <input aria-label="Branch or range" value={range} onChange={(e) => setRange(e.target.value)} placeholder="main...feature" className={FIELD} />
        <button type="button" className={BUTTON} disabled={busy} onClick={() => { if (range.trim()) onAsk({ range: range.trim() }); }}>Range impact</button>
      </div>
      {busy && <p role="status" className="text-[12px] text-gray-400">Working out the impact…</p>}
    </div>
  );
}
