/**
 * THE MAP RECORDS — what collecting a repo produces and the store writes. It is also the format a
 * machine's runner sends back for a repo on another machine (plain JSON: names, paths, numbers,
 * identifiers — never source text). SCHEMA_VERSION changes whenever this shape does; a mismatch is
 * refused rather than half-read.
 */
import type { EdgeRecord, SymbolKind } from './plugin.ts';
import type { CommitRecord, CouplingRecord } from './history.ts';
import type { LanguageId } from './languages.ts';

export const SCHEMA_VERSION = 2; // 2: symbols carry their content hash

export interface FileRecord {
  path: string; language: LanguageId; hash: string; loc: number; complexity: number;
  fanIn: number; fanOut: number; externalCalls: number;
  commits: number; authors: number; mainAuthorShare: number; firstSeen: number | null; lastChanged: number | null;
}
export interface SymbolRecord { id: string; file: string; name: string; kind: SymbolKind; line: number; endLine: number; loc: number; complexity: number; fanIn: number; fanOut: number; hash: string }
export interface AtlasMeta { source?: unknown; builtFromCommit: string | null; fingerprint: string; warnings: string[]; isGit: boolean; shallow: boolean }

export interface AtlasRecords {
  schemaVersion: number;
  meta: AtlasMeta;
  files: FileRecord[];
  symbols: SymbolRecord[];
  edges: EdgeRecord[];
  commits: CommitRecord[];
  changes: { sha: string; path: string }[];
  coupling: CouplingRecord[];
}
