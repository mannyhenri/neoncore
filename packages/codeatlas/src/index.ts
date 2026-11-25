/**
 * CODEATLAS — the engine. Maps a repo into a SQLite atlas: files, symbols, connections and what git
 * history says about them. The locked surface (acceptance/codeatlas-map/helpers.ts) is indexRepo and
 * readAtlas; docs/codeatlas-map/plan.md has the design.
 */
export interface IndexReport { status: 'ready' | 'up-to-date'; parsed: string[] }

export async function indexRepo(_repoPath: string, _atlasPath: string): Promise<IndexReport> {
  throw new Error('codeatlas: indexRepo is not built yet (docs/progress/codeatlas-map-engine.md)');
}

export function readAtlas(_atlasPath: string): never {
  throw new Error('codeatlas: readAtlas is not built yet (docs/progress/codeatlas-map-engine.md)');
}
