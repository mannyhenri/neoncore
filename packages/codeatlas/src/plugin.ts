/**
 * THE LANGUAGE PLUGIN INTERFACE — one plugin per language (languages.ts). A plugin works in two passes:
 *   extract(file, tree, text)  per file, from its tree-sitter tree alone: symbols, imports, raw calls,
 *                              lines of code and complexity. Cached by content hash.
 *   resolve(project, changed)  across files: turns imports and calls into edges, each 'resolved' (its
 *                              target is a recorded symbol / file) or 'unresolved' (to = null). A target
 *                              outside the repo (a library, a builtin) is external: counted, not an edge.
 * Ids: files are repo-relative '/' paths; symbols are '<file>#<Qualified.name>'. A use at module scope
 * comes from the file id.
 */
import type { Tree } from './parser.ts';
import type { LanguageId } from './languages.ts';

export type SymbolKind = 'function' | 'class' | 'method' | 'variable';
/** Every edge kind; test/edge-kinds.test.ts holds each plugin to each one. */
export const EDGE_KINDS = ['import', 'call', 'inheritance', 'reference'] as const;
export type EdgeKind = (typeof EDGE_KINDS)[number];

export interface SymbolFact { id: string; file: string; name: string; kind: SymbolKind; line: number; endLine: number; loc: number; complexity: number }
export interface FileFacts { file: string; language: LanguageId; loc: number; complexity: number; symbols: SymbolFact[] }
export interface EdgeRecord { from: string; to: string | null; kind: EdgeKind; certainty: 'resolved' | 'unresolved' }

/** What a plugin may see of the whole project when it resolves. */
export interface ProjectView {
  root: string;
  files: string[];                              // every source file of the repo (all languages)
  text(file: string): string;                   // a file's current text
  facts(file: string): FileFacts | undefined;   // its extracted facts
}

export interface ResolveResult { edges: EdgeRecord[]; externalCalls: Record<string, number> }

export interface LanguagePlugin {
  id: LanguageId;
  extract(file: string, tree: Tree, text: string): FileFacts;
  resolve(project: ProjectView, changed: Set<string>): Promise<ResolveResult> | ResolveResult;
}
