/**
 * THE MEANING STORE — summaries and concepts for one map (docs/codeatlas-meaning/plan.md D1, D2).
 *
 *   where   a sidecar `<atlas>.meaning.db` beside `<atlas>.db`. Never inside the atlas: the atlas is
 *           rebuilt in a temp file and renamed over on every map (store.ts), which would drop them, and
 *           its mtime must change only when the map does. Deleting the map deletes the sidecar.
 *   items   function  a symbol of kind function or method, id "src/a.ts#foo"
 *           file      a file id "src/a.ts"
 *           folder    every folder holding mapped files, at any depth ("src", "src/deep")
 *           repository  id "."
 *   hashes  function → its symbol hash; file → its content hash (both from the atlas);
 *           folder / repository → a Merkle hash over their direct children (files and subfolders):
 *
 *              repository  = H(children of '.')
 *                ├─ folder src      = H("file src/a.ts <h>", "folder src/deep <h>")
 *                │    └─ folder src/deep = H("file src/deep/d.ts <h>")
 *                └─ folder lib      = H("file lib/b.ts <h>")
 *
 *           An edit changes its function's and file's hash and, through the Merkle hashes, exactly
 *           its ancestor folders and the repository — never a sibling.
 *   stale   computed, never stored: a summary whose stored hash differs from the item's current
 *           hash. pending = items with no summary or a stale one: what a run would send.
 */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { hashText } from './files.ts';
import { readHashes } from './store.ts';

export type Level = 'function' | 'file' | 'folder' | 'repository';
export interface Item { level: Level; id: string }
export interface SummaryText { purpose: string; inputsOutputs: string; sideEffects: string; surprises: string }
export interface SummaryWrite extends Item, SummaryText { hash: string; runId: string }
export interface StoredSummary extends Item, SummaryText { hash: string; runId: string; writtenAt: string }
export interface Concept { name: string; meaning: string; links: string[] }
export interface CurrentItem { item: Item; hash: string }
export interface MeaningState {
  summaries: (Item & SummaryText & { stale: boolean })[];
  concepts: Concept[];
  stale: number;
  staleItems: Item[];
  /** What a run would send: items with no summary or a stale one, each with its current hash. */
  pending: (Item & { hash: string })[];
  /** Every item of the map with its current hash (currentItems), so callers need not compute it again. */
  current: CurrentItem[];
}

export const REPOSITORY_ID = '.';

/** The sidecar of an atlas: `/x/<id>.db` → `/x/<id>.meaning.db`. */
export function meaningFileOf(atlasFile: string): string {
  return atlasFile.replace(/\.db$/, '') + '.meaning.db';
}

const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : REPOSITORY_ID);
export const itemKey = (i: Item) => `${i.level} ${i.id}`;

/** Every item of the map with its current hash, bottom-up: functions, files, folders deepest first, the repository. */
export function currentItems(atlasFile: string): CurrentItem[] {
  const { files, symbols } = readHashes(atlasFile);
  const out: CurrentItem[] = [];
  for (const s of symbols) if (s.kind === 'function' || s.kind === 'method') out.push({ item: { level: 'function', id: s.id }, hash: s.hash });
  for (const f of files) out.push({ item: { level: 'file', id: f.path }, hash: f.hash });

  // Children of each folder (and of the repository), then Merkle hashes from the deepest folder up.
  const children = new Map<string, string[]>([[REPOSITORY_ID, []]]);
  const child = (parent: string, line: string) => { let c = children.get(parent); if (!c) children.set(parent, (c = [])); c.push(line); };
  const folders = new Set<string>();
  for (const f of files) {
    child(parentOf(f.path), `file ${f.path} ${f.hash}`);
    for (let d = parentOf(f.path); d !== REPOSITORY_ID; d = parentOf(d)) folders.add(d);
  }
  const deepestFirst = [...folders].sort((a, b) => b.split('/').length - a.split('/').length || a.localeCompare(b));
  for (const d of deepestFirst) {
    const hash = hashText((children.get(d) ?? []).sort().join('\n'));
    out.push({ item: { level: 'folder', id: d }, hash });
    child(parentOf(d), `folder ${d} ${hash}`);
  }
  out.push({ item: { level: 'repository', id: REPOSITORY_ID }, hash: hashText(children.get(REPOSITORY_ID)!.sort().join('\n')) });
  return out;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS summaries (level TEXT NOT NULL, id TEXT NOT NULL, purpose TEXT NOT NULL, inputs_outputs TEXT NOT NULL,
  side_effects TEXT NOT NULL, surprises TEXT NOT NULL, hash TEXT NOT NULL, run_id TEXT NOT NULL, written_at TEXT NOT NULL, PRIMARY KEY (level, id));
CREATE TABLE IF NOT EXISTS concepts (seq INTEGER PRIMARY KEY, name TEXT NOT NULL, meaning TEXT NOT NULL, links_json TEXT NOT NULL, run_id TEXT NOT NULL);
`;

export interface MeaningStore {
  summaries(): StoredSummary[];
  upsert(rows: SummaryWrite[]): void;
  concepts(): Concept[];
  setConcepts(concepts: Concept[], runId: string): void;
  close(): void;
}

/** Open (creating when missing) a map's sidecar. Only the NeonCore server writes it. */
export function openMeaning(meaningFile: string): MeaningStore {
  fs.mkdirSync(path.dirname(meaningFile), { recursive: true });
  const db = new Database(meaningFile);
  db.pragma('journal_mode = WAL'); // its mtime means nothing, unlike the atlas's
  db.pragma('busy_timeout = 5000');
  db.exec(SCHEMA);
  const upsert = db.prepare(`INSERT INTO summaries VALUES (@level, @id, @purpose, @inputsOutputs, @sideEffects, @surprises, @hash, @runId, @writtenAt)
    ON CONFLICT(level, id) DO UPDATE SET purpose = excluded.purpose, inputs_outputs = excluded.inputs_outputs, side_effects = excluded.side_effects,
      surprises = excluded.surprises, hash = excluded.hash, run_id = excluded.run_id, written_at = excluded.written_at`);
  return {
    summaries: () => (db.prepare('SELECT * FROM summaries ORDER BY level, id').all() as Record<string, string>[]).map((r) => ({
      level: r.level as Level, id: r.id, purpose: r.purpose, inputsOutputs: r.inputs_outputs, sideEffects: r.side_effects, surprises: r.surprises,
      hash: r.hash, runId: r.run_id, writtenAt: r.written_at,
    })),
    upsert: db.transaction((rows: SummaryWrite[]) => {
      const writtenAt = new Date().toISOString();
      for (const r of rows) upsert.run({ level: r.level, id: r.id, purpose: r.purpose, inputsOutputs: r.inputsOutputs, sideEffects: r.sideEffects, surprises: r.surprises, hash: r.hash, runId: r.runId, writtenAt });
    }),
    concepts: () => (db.prepare('SELECT name, meaning, links_json FROM concepts ORDER BY seq').all() as { name: string; meaning: string; links_json: string }[])
      .map((r) => ({ name: r.name, meaning: r.meaning, links: JSON.parse(r.links_json) as string[] })),
    setConcepts: db.transaction((concepts: Concept[], runId: string) => {
      db.prepare('DELETE FROM concepts').run();
      const ins = db.prepare('INSERT INTO concepts (name, meaning, links_json, run_id) VALUES (?, ?, ?, ?)');
      for (const c of concepts) ins.run(c.name, c.meaning, JSON.stringify(c.links), runId);
    }),
    close: () => db.close(),
  };
}

/**
 * What the Atlas shows and what a run would send: the summaries of items still in the map (stale or
 * not), the concepts, and the pending items. Reading never writes the atlas; a missing sidecar is
 * simply no meaning yet (it is not created by a read).
 */
export function meaningState(atlasFile: string, meaningFile: string): MeaningState {
  const current = currentItems(atlasFile);
  let stored: StoredSummary[] = [];
  let concepts: Concept[] = [];
  if (fs.existsSync(meaningFile)) {
    const store = openMeaning(meaningFile);
    try { stored = store.summaries(); concepts = store.concepts(); } finally { store.close(); }
  }
  const byKey = new Map(stored.map((s) => [itemKey(s), s]));
  const summaries: MeaningState['summaries'] = [];
  const staleItems: Item[] = [];
  const pending: MeaningState['pending'] = [];
  for (const c of current) {
    const s = byKey.get(itemKey(c.item));
    if (!s) { pending.push({ ...c.item, hash: c.hash }); continue; }
    const stale = s.hash !== c.hash;
    summaries.push({ level: s.level, id: s.id, purpose: s.purpose, inputsOutputs: s.inputsOutputs, sideEffects: s.sideEffects, surprises: s.surprises, stale });
    if (stale) { staleItems.push(c.item); pending.push({ ...c.item, hash: c.hash }); }
  }
  return { summaries, concepts, stale: staleItems.length, staleItems, pending, current };
}
