/**
 * THE PROMISE — one line per level, and the chain a feature keeps.
 *
 * A promise says who gets what ("1,000 songs in your pocket"). A spec says what is built ("a 5GB drive").
 * The line warns when what is written reads like the second; it never refuses a person.
 */
import { useState } from 'react';
import { promiseProblem, PROMISE_ASK, PROMISE_EXAMPLE, type PromiseChainView } from '../lib/promise';

export type PromiseLevel = 'goal' | 'product' | 'epic' | 'feature';
const LEVEL_WORD: Record<PromiseLevel, string> = { goal: 'the goal', product: 'the product', epic: 'this epic', feature: 'this feature' };
const LEVEL_TAG: Record<PromiseLevel, string> = { goal: 'Goal', product: 'Product', epic: 'Epic', feature: 'This feature' };

export function PromiseLine({ level, value, name, onSave, busy = false }: { level: PromiseLevel; value: string; name?: string; onSave?: (promise: string) => void; busy?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? value;
  const problem = promiseProblem(shown);
  const state = !value.trim() ? 'empty' : promiseProblem(value) ? 'spec' : 'promise';
  return (
    <div data-testid="promise-line" data-level={level} data-state={state} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <span className="text-[11px] font-bold tracking-[0.14em] uppercase text-neon-300 shrink-0" title={name}>{LEVEL_TAG[level]}</span>
      {draft !== null ? (
        <span className="flex flex-1 min-w-[240px] items-start gap-2">
          <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={300} aria-label={`The promise of ${LEVEL_WORD[level]}`}
            placeholder={PROMISE_ASK} className="glass-input flex-1 h-9 rounded-[10px] px-3 text-[14px] text-gray-100" />
          <button type="button" disabled={busy} onClick={() => { onSave?.(draft.trim()); setDraft(null); }} className="btn-primary h-9 px-3 rounded-[10px] text-[13px] font-semibold">Save</button>
          <button type="button" onClick={() => setDraft(null)} className="btn-ghost h-9 px-3 rounded-[10px] text-[13px]">Cancel</button>
        </span>
      ) : (
        <>
          <span data-testid="promise-text" className={`text-[14px] leading-snug min-w-0 ${value.trim() ? 'text-gray-100' : 'text-gray-400 italic'}`}>{value.trim() || PROMISE_ASK}</span>
          {onSave && <button type="button" onClick={() => setDraft(value)} aria-label={`Edit the promise of ${LEVEL_WORD[level]}`} className="text-[12px] text-neon-300 hover:text-white">{value.trim() ? 'edit' : 'write it'}</button>}
        </>
      )}
      {problem && <span data-testid="promise-warning" className="basis-full text-[12px] text-amber-300">This reads like a spec: {problem}. A promise is {PROMISE_EXAMPLE}.</span>}
    </div>
  );
}

/** What a feature keeps, top down: the goal's promise, the product's, its epic's, then its own (the only one edited here). */
export function PromiseChain({ chain, onSave, busy = false }: { chain: PromiseChainView; onSave: (promise: string) => void; busy?: boolean }) {
  return (
    <div data-testid="promise-chain" className="rounded-[14px] border border-white/[0.08] bg-white/[0.02] px-4 py-3 space-y-1.5">
      <div className="text-[12px] text-gray-500 uppercase tracking-[0.12em]">The promise this keeps</div>
      {chain.goal && <PromiseLine level="goal" value={chain.goal} name={chain.goalName} />}
      {chain.product && <PromiseLine level="product" value={chain.product} />}
      {chain.epic && <PromiseLine level="epic" value={chain.epic} name={chain.epicName} />}
      <PromiseLine level="feature" value={chain.feature} onSave={onSave} busy={busy} />
    </div>
  );
}
