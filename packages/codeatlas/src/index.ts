/**
 * CODEATLAS — the engine. Maps a repo into a SQLite atlas: files, symbols, connections and what git
 * history says about them. The locked surface (acceptance/codeatlas-map/helpers.ts) is indexRepo and
 * readAtlas; docs/codeatlas-map/plan.md has the design.
 */
export { readAtlas, writeRecords, readStoredFacts, SCHEMA_VERSION, type AtlasData, type AtlasRecords, type StoredFacts } from './store.ts';
export type { FileRecord, SymbolRecord, AtlasMeta } from './records.ts';
export type { EdgeRecord, SymbolKind, EdgeKind } from './plugin.ts';

export interface IndexReport { status: 'ready' | 'up-to-date'; parsed: string[] }

export async function indexRepo(_repoPath: string, _atlasPath: string): Promise<IndexReport> {
  throw new Error('codeatlas: indexRepo is not built yet (docs/progress/codeatlas-map-engine.md)');
}
