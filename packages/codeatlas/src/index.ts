/**
 * CODEATLAS — the engine. Maps a repo into a SQLite atlas: files, symbols, connections and what git
 * history says about them. The locked surface (acceptance/codeatlas-map/helpers.ts) is indexRepo and
 * readAtlas; docs/codeatlas-map/plan.md has the design.
 */
import fs from 'node:fs';
import { collect } from './collect.ts';
import { fingerprint, fingerprintKey } from './fingerprint.ts';
import { readStoredFacts, writeRecords, type StoredFacts } from './store.ts';

export { readAtlas, readOwnership, writeRecords, readStoredFacts, readHashes, readCoupling, readImpactGraph, SCHEMA_VERSION, type AtlasData, type AtlasRecords, type AtlasHashes, type StoredFacts, type CouplingPair, type ImpactGraph } from './store.ts';
export { FACTORS, type Factor, type ChangeInput, type RiskBand, type ImpactRisk, type ImpactCore, type ImpactResult } from './impact-types.ts';
export { computeImpact, traverse, isTestFile, TEST_FILE_PATTERNS, type Traversal } from './impact.ts';
export { riskOf, bandOf, FACTOR_CAPS } from './impact-risk.ts';
export { readCoverage, type Coverage } from './coverage.ts';
export { resolveChange, parseUnifiedDiff, lineHunks, ImpactInputError, MAX_DIFF_BYTES, type FileDiff, type Hunk } from './impact-diff.ts';
export { currentItems, meaningFileOf, meaningState, openMeaning, itemKey, REPOSITORY_ID, type Item, type Level, type Concept, type CurrentItem, type MeaningState, type MeaningStore, type StoredSummary, type SummaryText, type SummaryWrite } from './meaning-store.ts';
export type { FileRecord, SymbolRecord, AtlasMeta } from './records.ts';
export type { EdgeRecord, SymbolKind, EdgeKind } from './plugin.ts';

export { collect, type Collected } from './collect.ts';
export { fingerprint, fingerprintKey, type Fingerprint } from './fingerprint.ts';

export interface IndexReport { status: 'ready' | 'up-to-date'; parsed: string[] }

/**
 * Build the atlas, or bring it up to date. Unchanged fingerprint (commit and working tree) → the atlas
 * is not touched. Otherwise only changed files are parsed (collect.ts) and the atlas is rewritten.
 * An atlas that cannot be read (missing, another schema version) is built from scratch.
 */
export async function indexRepo(repoPath: string, atlasPath: string, opts: { source?: unknown } = {}): Promise<IndexReport> {
  const fp = await fingerprint(repoPath);
  let prev: StoredFacts | undefined;
  if (fs.existsSync(atlasPath)) { try { prev = readStoredFacts(atlasPath); } catch { prev = undefined; } }
  if (prev && prev.fingerprint === fingerprintKey(fp)) return { status: 'up-to-date', parsed: [] };
  const { records, parsed } = await collect(repoPath, prev, fp, opts.source);
  writeRecords(atlasPath, records);
  return { status: 'ready', parsed };
}
