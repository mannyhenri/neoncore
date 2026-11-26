/**
 * The map's business concepts (docs/codeatlas-meaning/plan.md T11): each with its one-line meaning
 * and the files or symbols that implement it (only ones in the map — the server dropped the rest).
 * Picking one lights its stars and flies the camera through them in link order.
 */
import type { MeaningConcept } from '@neoncore/client';

export function ConceptsTab({ concepts, onPick }: { concepts: MeaningConcept[]; onPick: (c: MeaningConcept) => void }) {
  if (!concepts.length) return <p className="text-[13px] text-gray-400">No concepts yet. Explain the map to find them.</p>;
  return (
    <ul className="space-y-2">
      {concepts.map((c) => (
        <li key={c.name}>
          <button
            type="button"
            data-concept={c.name}
            data-testid={`concept-${c.name}`}
            onClick={() => onPick(c)}
            className="w-full text-left rounded-[12px] border border-white/[0.08] hover:border-neon-400/40 px-3 py-2 space-y-1"
          >
            <span className="block text-[13px] font-semibold text-gray-100">{c.name}</span>
            <span className="block text-[12px] text-gray-400">{c.meaning}</span>
            {c.links.length > 0 && (
              <span className="block space-y-0.5">
                {c.links.map((l) => <span key={l} className="block text-[11px] font-mono text-neon-300 break-all">{l}</span>)}
              </span>
            )}
          </button>
        </li>
      ))}
    </ul>
  );
}
