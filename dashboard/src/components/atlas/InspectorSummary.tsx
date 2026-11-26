/**
 * The selected item's plain-language summary in the Inspector (docs/codeatlas-meaning/plan.md T10):
 * its four texts, "Stale" when the code changed since it was written, or "No summary yet". A class
 * or other non-function symbol has no summary of its own, so no section. All of it comes from a
 * cartridge reading the mapped repo: rendered as React text only.
 */
import type { MeaningLevel, MeaningState, MeaningSummary } from '@neoncore/client';

const DT = 'text-[11px] uppercase tracking-wide text-gray-500';

export function InspectorSummary({ level, id, meaning }: { level: MeaningLevel | null; id: string; meaning: MeaningState | null | undefined }) {
  if (!level) return null;
  const s: MeaningSummary | undefined = meaning?.summaries.find((x) => x.level === level && x.id === id);
  return (
    <div data-testid="inspector-summary" className="space-y-2 border-t border-white/[0.08] pt-3">
      <div className="flex items-center gap-2">
        <div className={DT}>Summary</div>
        {s?.stale && (
          <span className="rounded-full px-2 py-0.5 text-[11px] font-semibold text-amber-200 bg-amber-400/10 border border-amber-300/30" title="The code changed since this was written. Explain the map again to update it.">
            Stale
          </span>
        )}
      </div>
      {!s && <p className="text-[13px] text-gray-400">No summary yet. Use Explain to write one.</p>}
      {s && (
        <dl className="space-y-1.5 text-[13px] text-gray-200">
          {([['What it is for', s.purpose], ['Inputs and outputs', s.inputsOutputs], ['Side effects', s.sideEffects], ['Surprises', s.surprises]] as const).map(([k, v]) => (
            <div key={k}>
              <dt className={DT}>{k}</dt>
              <dd className="whitespace-pre-wrap break-words">{v}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
