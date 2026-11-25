/**
 * The languages CodeAtlas reads, by file extension. A language owns its extensions (each extension
 * belongs to exactly one language) and names the tree-sitter grammar for each.
 */
import path from 'node:path';

export type LanguageId = 'ts' | 'py';
/** Every tree-sitter grammar the languages use (the runner bundle ships each one). */
export const GRAMMARS = ['typescript', 'tsx', 'javascript', 'python'] as const;
export type Grammar = (typeof GRAMMARS)[number];

export interface Language {
  id: LanguageId;
  extensions: string[];
  grammarFor(file: string): Grammar;
}

const JS_LIKE: Record<string, Grammar> = { '.ts': 'typescript', '.mts': 'typescript', '.cts': 'typescript', '.tsx': 'tsx', '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript' };

export const LANGUAGES: Language[] = [
  { id: 'ts', extensions: Object.keys(JS_LIKE), grammarFor: (file) => JS_LIKE[path.extname(file)] },
  { id: 'py', extensions: ['.py'], grammarFor: () => 'python' },
];

const BY_EXT = new Map(LANGUAGES.flatMap((l) => l.extensions.map((e) => [e, l] as const)));

/** The language of a file, or null for anything CodeAtlas does not read. Declaration files (.d.ts) are not source. */
export function languageFor(file: string): Language | null {
  if (/\.d\.[mc]?ts$/.test(file)) return null;
  return BY_EXT.get(path.extname(file)) ?? null;
}
