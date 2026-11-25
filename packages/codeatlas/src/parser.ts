/**
 * The tree-sitter bootstrap: the WASM runtime is initialised once, each grammar is loaded once, and a
 * parse never throws on broken code (the tree carries the errors). Callers own the tree: delete() it,
 * WASM memory is not garbage-collected.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { Parser, Language as TsLanguage, type Tree } from 'web-tree-sitter';
import { languageFor, type Grammar } from './languages.ts';

export type { Tree, Node } from 'web-tree-sitter';

/** Where the grammar .wasm files are: tree-sitter-wasms by default, resolved only when first needed —
 *  the runner bundle sets its own copy and has no tree-sitter-wasms installed. */
let grammarDir: string | null = null;
const grammarDirNow = () => (grammarDir ??= path.join(path.dirname(createRequire(import.meta.url).resolve('tree-sitter-wasms/package.json')), 'out'));
export function setGrammarDir(dir: string): void { grammarDir = dir; loaded.clear(); }

let ready: Promise<void> | null = null;
const loaded = new Map<Grammar, Promise<TsLanguage>>();
const parsers = new Map<Grammar, Parser>();

async function grammar(g: Grammar): Promise<TsLanguage> {
  ready ??= Parser.init();
  await ready;
  if (!loaded.has(g)) loaded.set(g, TsLanguage.load(path.join(grammarDirNow(), `tree-sitter-${g}.wasm`)));
  return loaded.get(g)!;
}

export async function parse(file: string, text: string): Promise<Tree> {
  const lang = languageFor(file);
  if (!lang) throw new Error(`no language reads ${file}`);
  const g = lang.grammarFor(file);
  const language = await grammar(g);
  let parser = parsers.get(g);
  if (!parser) { parser = new Parser(); parser.setLanguage(language); parsers.set(g, parser); }
  const tree = parser.parse(text);
  if (!tree) throw new Error(`tree-sitter returned no tree for ${file}`);
  return tree;
}
