/**
 * What a change would affect (docs/codeatlas-impact/plan.md T10): the risk score and band with what
 * raised it, how many symbols are affected, the files that only change alongside it in history
 * ("also check") and the tests to rerun, each with why. Clicking a file selects its star. Everything
 * here came from the repo or the server's numbers and is rendered as text, never markup.
 */
import type { AtlasImpact } from '@neoncore/client';

const FACTOR_LABEL: Record<AtlasImpact['risk']['breakdown'][number]['factor'], string> = {
  fanIn: 'Fan-in', blastRadius: 'Blast radius', complexity: 'Complexity', churn: 'Churn', authors: 'Authors', coverage: 'Coverage',
};
const WHY_LABEL: Record<AtlasImpact['retest'][number]['why'], string> = { graph: 'reaches it', history: 'changes with it', both: 'both' };
const BAND_CLASS: Record<AtlasImpact['risk']['band'], string> = {
  Low: 'bg-emerald-400/15 text-emerald-200', Medium: 'bg-amber-400/15 text-amber-200', High: 'bg-rose-500/20 text-rose-200',
};

function FileButton({ file, attr, why, onSelect }: { file: string; attr: 'data-also-check' | 'data-retest'; why?: string; onSelect: (f: string) => void }) {
  const props = { [attr]: file, ...(why ? { 'data-why': why } : {}) };
  return (
    <button type="button" {...props} onClick={() => onSelect(file)} className="w-full text-left text-[12px] font-mono text-gray-200 hover:text-neon-200 break-all">
      {file}{why && <span className="ml-1.5 font-sans text-[11px] text-gray-500">{WHY_LABEL[why as keyof typeof WHY_LABEL]}</span>}
    </button>
  );
}

export function ImpactPanel({ result, onSelect, onClose }: { result: AtlasImpact; onSelect: (id: string) => void; onClose: () => void }) {
  const { risk } = result;
  const direct = result.affected.filter((a) => a.distance === 1).length;
  return (
    <section data-testid="atlas-impact" aria-label="Impact" className="rounded-[18px] bg-gl-surface border border-white/[0.08] p-3 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="text-[12px] uppercase tracking-wide text-neon-300">Impact</div>
        <button type="button" onClick={onClose} aria-label="Close impact" className="text-gray-400 hover:text-gray-100 text-[13px]">Close</button>
      </div>
      <div className="flex items-baseline gap-2">
        <span className="text-[28px] leading-none font-semibold text-gray-100">{risk.score}</span>
        <span className="text-[12px] text-gray-500">/ 100</span>
        <span className={`ml-auto text-[11px] px-2 py-0.5 rounded-full font-bold ${BAND_CLASS[risk.band]}`}>{risk.band}</span>
      </div>
      <p className="text-[12px] text-gray-300">
        {result.affected.length} affected symbol{result.affected.length === 1 ? '' : 's'} ({direct} direct) from {result.changed.length} changed
        {risk.coverage === 'unknown' && <span className="text-gray-500"> · coverage unknown</span>}
      </p>
      <ul className="space-y-0.5">
        {risk.breakdown.map((b) => (
          <li key={b.factor} data-factor={b.factor} className="flex items-baseline justify-between gap-2 text-[12px]">
            <span className="text-gray-300">{FACTOR_LABEL[b.factor]} <span className="text-gray-500">· {b.detail}</span></span>
            <span className="font-mono text-gray-200">+{b.points}</span>
          </li>
        ))}
      </ul>
      {result.retest.length > 0 && (
        <div>
          <div className="text-[11px] uppercase tracking-wide text-gray-500 mb-1">Retest · {result.retest.length}</div>
          {result.retest.map((r) => <FileButton key={r.file} file={r.file} attr="data-retest" why={r.why} onSelect={onSelect} />)}
        </div>
      )}
      {result.alsoCheck.length > 0 && (
        <div>
          <div className="text-[11px] uppercase tracking-wide text-gray-500 mb-1">Also check · changes with it</div>
          {result.alsoCheck.map((a) => <FileButton key={a.file} file={a.file} attr="data-also-check" onSelect={onSelect} />)}
        </div>
      )}
      {result.warnings.map((w) => <p key={w} className="text-[11px] text-amber-200/80">{w}</p>)}
    </section>
  );
}
