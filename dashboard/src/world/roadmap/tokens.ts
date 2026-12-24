/**
 * Tokens written compact, as the roadmap shows a spend: under 1,000 as is, thousands as K, millions
 * as M, one decimal only when it is not whole (400,000 → 400K, 6,000,000 → 6M, 1,500,000 → 1.5M).
 */
export function compactTokens(n: number): string {
  const t = Math.max(0, Math.round(n));
  if (t < 1_000) return String(t);
  const one = (v: number): string => { const r = Math.round(v * 10) / 10; return Number.isInteger(r) ? String(r) : r.toFixed(1); };
  const k = Math.round(t / 100) / 10;
  if (t < 1_000_000 && k < 1_000) return `${one(t / 1_000)}K`;
  return `${one(t / 1_000_000)}M`;
}

/** A spend as the epic card shows it: "6M tokens · $21.24". */
export const spendText = (s: { tokens: number; costUsd: number }): string => `${compactTokens(s.tokens)} tokens · $${s.costUsd.toFixed(2)}`;
