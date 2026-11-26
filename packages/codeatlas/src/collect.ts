/**
 * COLLECT — a repo into AtlasRecords, pure: it reads the repo (read-only git, file reads) and writes
 * nothing; the store writes. With `prev` (the facts of the last build) it is incremental:
 *   parsed       only files whose content hash changed (or are new) go through tree-sitter again
 *   re-resolved  those files, plus every file with an edge into one of them and every file that reaches
 *                one through import edges (a name a changed file now declares can only reach a caller
 *                through an import, a re-export included). When files were added or removed, every
 *                file is re-resolved: an import or a binding anywhere may now point somewhere else.
 *   kept         the stored edges and external-call counts of every other file
 *   history      always mined again (one git log pass), so a new commit always reaches it
 */
import { hashSpan } from './files.ts';
import { computeGraph } from './graph.ts';
import { mineHistory } from './history.ts';
import { fingerprint as fingerprintOf, fingerprintKey, type Fingerprint } from './fingerprint.ts';
import { languageFor, type LanguageId } from './languages.ts';
import type { EdgeRecord, FileFacts } from './plugin.ts';
import { PLUGINS } from './plugins/index.ts';
import { loadProject } from './project.ts';
import { SCHEMA_VERSION, type AtlasRecords, type FileRecord, type SymbolRecord } from './records.ts';
import type { StoredFacts } from './store.ts';

export interface Collected { records: AtlasRecords; parsed: string[] }

const fileOf = (id: string) => id.split('#')[0];

/** `source` is what the caller maps (the server's map source); it is recorded in the atlas meta. */
export async function collect(repoPath: string, prev?: StoredFacts, fp?: Fingerprint, source?: unknown): Promise<Collected> {
  const print = fp ?? await fingerprintOf(repoPath); // taken before reading: an edit during the read shows next time
  const project = await loadProject(repoPath, prev && ((file, hash) => {
    const kept = prev.files[file];
    if (!kept || kept.hash !== hash) return undefined;
    return { file, language: kept.language, loc: kept.loc, complexity: kept.complexity, symbols: kept.symbols } satisfies FileFacts;
  }));
  const files = project.files.filter((f) => project.facts(f));

  // Which files get their edges resolved again.
  const sameFiles = !!prev && files.length === Object.keys(prev.files).length && files.every((f) => prev.files[f]);
  let resolveSet: Set<string>;
  if (!prev || !sameFiles) resolveSet = new Set(files);
  else {
    const changed = new Set(project.parsed);
    resolveSet = new Set(changed);
    // Any edge into a changed file; then up the import chains (a re-export carries a name through a file).
    const importers = new Map<string, Set<string>>();
    for (const e of prev.edges) {
      if (!e.to) continue;
      const from = fileOf(e.from); const to = fileOf(e.to);
      if (changed.has(to)) resolveSet.add(from);
      if (e.kind === 'import') { let s = importers.get(to); if (!s) importers.set(to, (s = new Set())); s.add(from); }
    }
    const queue = [...changed];
    const reached = new Set(changed);
    while (queue.length) for (const f of importers.get(queue.pop()!) ?? []) if (!reached.has(f)) { reached.add(f); resolveSet.add(f); queue.push(f); }
  }

  const edges: EdgeRecord[] = [];
  const externalCalls: Record<string, number> = {};
  for (const [lang, plugin] of Object.entries(PLUGINS) as [LanguageId, NonNullable<(typeof PLUGINS)[LanguageId]>][]) {
    const mine = new Set(files.filter((f) => languageFor(f)?.id === lang));
    const todo = new Set([...resolveSet].filter((f) => mine.has(f)));
    if (todo.size) {
      const result = await plugin.resolve(project, todo);
      edges.push(...result.edges);
      for (const f of todo) externalCalls[f] = result.externalCalls[f] ?? 0;
    }
    if (prev) for (const f of mine) if (!todo.has(f)) externalCalls[f] = prev.files[f]?.externalCalls ?? 0;
  }
  if (prev) for (const e of prev.edges) if (!resolveSet.has(fileOf(e.from)) && project.facts(fileOf(e.from))) edges.push(e);
  const order = new Map(files.map((f, i) => [f, i]));
  edges.sort((a, b) => (order.get(fileOf(a.from)) ?? 0) - (order.get(fileOf(b.from)) ?? 0)); // stable: plugin order within a file

  const symbolFacts = files.flatMap((f) => project.facts(f)!.symbols);
  const graph = computeGraph(files, symbolFacts.map((s) => s.id), edges);
  const linked = new Set(edges.filter((e) => e.to).map((e) => [fileOf(e.from), fileOf(e.to!)].sort().join('\0')));
  const history = await mineHistory(project.root, {
    files, complexity: Object.fromEntries(files.map((f) => [f, project.facts(f)!.complexity])),
    linked: (a, b) => linked.has([a, b].sort().join('\0')),
  });

  const fileRecords: FileRecord[] = files.map((f) => {
    const facts = project.facts(f)!;
    const h = history.files[f];
    return {
      path: f, language: facts.language, hash: project.hashes[f], loc: facts.loc, complexity: facts.complexity,
      fanIn: graph.files[f].fanIn, fanOut: graph.files[f].fanOut, externalCalls: externalCalls[f] ?? 0,
      commits: h.commits, authors: h.authors, mainAuthorShare: h.mainAuthorShare, firstSeen: h.firstSeen, lastChanged: h.lastChanged,
    };
  });
  const symbols: SymbolRecord[] = symbolFacts.map((s) => ({
    ...s, fanIn: graph.symbols[s.id].fanIn, fanOut: graph.symbols[s.id].fanOut, hash: hashSpan(project.text(s.file), s.line, s.endLine),
  }));

  return {
    parsed: project.parsed,
    records: {
      schemaVersion: SCHEMA_VERSION,
      meta: { ...(source !== undefined ? { source } : {}), builtFromCommit: print.head, fingerprint: fingerprintKey(print), warnings: [...project.warnings, ...history.warnings], isGit: project.isGit, shallow: history.shallow },
      files: fileRecords, symbols, edges,
      commits: history.commits, changes: history.changes, coupling: history.coupling,
    },
  };
}
