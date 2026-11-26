/**
 * The per-run token cap of a meaning run (docs/codeatlas-meaning/plan.md): NeonCore setting
 * `atlas_meaning_token_cap`, a whole number of input tokens ≥ 0; blank means the default. Kept apart
 * from meaning.ts so the settings route can validate it without loading the meaning engine.
 */
import db from '../../db.js';

export const TOKEN_CAP_KEY = 'atlas_meaning_token_cap';
export const DEFAULT_TOKEN_CAP = 1_000_000;

/** The number a stored value means, or null when it is blank (the default applies) or invalid. */
export function parseTokenCap(raw: string | undefined | null): number | null {
  const t = (raw ?? '').trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) ? n : null;
}

/** For PUT /api/settings: null when the value may be stored, else why not. */
export function validateTokenCap(key: string, value: string): string | null {
  if (key !== TOKEN_CAP_KEY) return null;
  if (!value.trim()) return null; // blank clears it back to the default
  return parseTokenCap(value) === null ? `${TOKEN_CAP_KEY} must be a whole number of tokens, 0 or more (got "${value}")` : null;
}

export function tokenCap(): number {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(TOKEN_CAP_KEY) as { value: string } | undefined;
  return parseTokenCap(row?.value) ?? DEFAULT_TOKEN_CAP;
}
