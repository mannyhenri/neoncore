/**
 * Search the map by name: every file whose path, and every symbol whose name, contains the text
 * (any case). Files first, then symbols, each in path order.
 */
import type { StarmapPayload } from '@neoncore/client';

export interface SearchResult { id: string; kind: 'file' | 'symbol'; label: string; file: string }

export const SEARCH_LIMIT = 200;

export function searchMap(payload: StarmapPayload, text: string): SearchResult[] {
  const q = text.trim().toLowerCase();
  if (!q) return [];
  const byPath = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const files: SearchResult[] = payload.files.filter((f) => f.path.toLowerCase().includes(q)).map((f) => ({ id: f.path, kind: 'file' as const, label: f.path, file: f.path }));
  const symbols: SearchResult[] = payload.symbols.filter((s) => s.name.toLowerCase().includes(q)).map((s) => ({ id: s.id, kind: 'symbol' as const, label: s.name, file: s.file }));
  return [...files.sort(byPath), ...symbols.sort(byPath)].slice(0, SEARCH_LIMIT);
}
