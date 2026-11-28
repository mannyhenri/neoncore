/**
 * THE ATLAS STORE — one SQLite file per mapped repo.
 *   write  the whole atlas is built in `<atlas>.tmp-<pid>` in ONE transaction and renamed over the
 *          atlas: a reader never sees half of it, and the file's modification time changes exactly
 *          when the map does. (A rollback journal, not WAL: WAL would park writes in a side file and
 *          leave the atlas's own mtime meaningless.)
 *   read   opened read-only, so reading never touches the file. Derived answers — summary counts,
 *          cycles, hotspots, hidden coupling, single-author files — are computed from the stored rows.
 * Only the NeonCore server process tree writes atlases; a runner on another machine sends records.
 */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { computeGraph } from './graph.ts';
import { rankHotspots, singleAuthorFiles } from './rank.ts';
import type { EdgeRecord, SymbolFact } from './plugin.ts';
import { SCHEMA_VERSION, type AtlasRecords, type FileRecord, type SymbolRecord } from './records.ts';

export { SCHEMA_VERSION, type AtlasRecords } from './records.ts';

const SCHEMA = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE files (path TEXT PRIMARY KEY, language TEXT NOT NULL, hash TEXT NOT NULL, loc INTEGER NOT NULL, complexity INTEGER NOT NULL,
  fan_in INTEGER NOT NULL, fan_out INTEGER NOT NULL, external_calls INTEGER NOT NULL,
  commits INTEGER NOT NULL, authors INTEGER NOT NULL, main_author_share REAL NOT NULL, first_seen INTEGER, last_changed INTEGER);
CREATE TABLE symbols (id TEXT PRIMARY KEY, file TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, line INTEGER NOT NULL, end_line INTEGER NOT NULL,
  loc INTEGER NOT NULL, complexity INTEGER NOT NULL, fan_in INTEGER NOT NULL, fan_out INTEGER NOT NULL, hash TEXT NOT NULL);
CREATE INDEX symbols_file ON symbols(file);
CREATE TABLE edges (seq INTEGER PRIMARY KEY, from_id TEXT NOT NULL, to_id TEXT, kind TEXT NOT NULL, certainty TEXT NOT NULL);
CREATE INDEX edges_from ON edges(from_id);
CREATE INDEX edges_to ON edges(to_id);
CREATE TABLE commits (sha TEXT PRIMARY KEY, author TEXT NOT NULL, at INTEGER NOT NULL, files_changed INTEGER NOT NULL, bulk INTEGER NOT NULL);
CREATE TABLE changes (sha TEXT NOT NULL, path TEXT NOT NULL);
CREATE INDEX changes_path ON changes(path);
CREATE TABLE coupling (a TEXT NOT NULL, b TEXT NOT NULL, together INTEGER NOT NULL, support REAL NOT NULL, hidden INTEGER NOT NULL, PRIMARY KEY (a, b));
`;

export function writeRecords(atlasPath: string, r: AtlasRecords): void {
  fs.mkdirSync(path.dirname(atlasPath), { recursive: true });
  // A writer killed mid-write (a job timeout) leaves its temp atlas; only one job writes a map at a
  // time, so every temp sibling of this atlas is a leftover.
  const prefix = `${path.basename(atlasPath)}.tmp-`;
  for (const f of fs.readdirSync(path.dirname(atlasPath))) if (f.startsWith(prefix)) fs.rmSync(path.join(path.dirname(atlasPath), f), { force: true });
  const tmp = `${atlasPath}.tmp-${process.pid}`;
  const db = new Database(tmp);
  try {
    db.pragma('journal_mode = DELETE');
    db.pragma('synchronous = OFF'); // the file only becomes the atlas after a complete write and rename
    db.exec(SCHEMA);
    db.transaction(() => {
      const meta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
      meta.run('schema_version', String(r.schemaVersion));
      for (const [k, v] of Object.entries(r.meta)) meta.run(k, JSON.stringify(v ?? null));
      const file = db.prepare('INSERT INTO files VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
      for (const f of r.files) file.run(f.path, f.language, f.hash, f.loc, f.complexity, f.fanIn, f.fanOut, f.externalCalls, f.commits, f.authors, f.mainAuthorShare, f.firstSeen, f.lastChanged);
      const sym = db.prepare('INSERT INTO symbols VALUES (?,?,?,?,?,?,?,?,?,?,?)');
      for (const s of r.symbols) sym.run(s.id, s.file, s.name, s.kind, s.line, s.endLine, s.loc, s.complexity, s.fanIn, s.fanOut, s.hash);
      const edge = db.prepare('INSERT INTO edges (from_id, to_id, kind, certainty) VALUES (?,?,?,?)');
      for (const e of r.edges) edge.run(e.from, e.to, e.kind, e.certainty);
      const commit = db.prepare('INSERT OR IGNORE INTO commits VALUES (?,?,?,?,?)');
      for (const c of r.commits) commit.run(c.sha, c.author, c.at, c.filesChanged, c.bulk ? 1 : 0);
      const change = db.prepare('INSERT INTO changes VALUES (?,?)');
      for (const c of r.changes) change.run(c.sha, c.path);
      const couple = db.prepare('INSERT OR REPLACE INTO coupling VALUES (?,?,?,?,?)');
      for (const c of r.coupling) couple.run(c.a, c.b, c.together, c.support, c.hidden ? 1 : 0);
    })();
  } finally {
    db.close();
  }
  fs.renameSync(tmp, atlasPath);
}

function open(atlasPath: string): Database.Database {
  if (!fs.existsSync(atlasPath)) throw new Error(`no atlas at ${atlasPath}`);
  const db = new Database(atlasPath, { readonly: true, fileMustExist: true });
  const v = (db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string } | undefined)?.value;
  if (Number(v) !== SCHEMA_VERSION) { db.close(); throw new Error(`atlas ${atlasPath} has schema version ${v}; this CodeAtlas reads version ${SCHEMA_VERSION}: map the repo again`); }
  return db;
}

function metaOf(db: Database.Database): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const row of db.prepare("SELECT key, value FROM meta WHERE key != 'schema_version'").all() as { key: string; value: string }[]) out[row.key] = JSON.parse(row.value);
  return out;
}

const fileRow = (r: Record<string, unknown>): FileRecord => ({
  path: r.path as string, language: r.language as FileRecord['language'], hash: r.hash as string, loc: r.loc as number, complexity: r.complexity as number,
  fanIn: r.fan_in as number, fanOut: r.fan_out as number, externalCalls: r.external_calls as number, commits: r.commits as number, authors: r.authors as number,
  mainAuthorShare: r.main_author_share as number, firstSeen: (r.first_seen as number | null) ?? null, lastChanged: (r.last_changed as number | null) ?? null,
});
const symbolRow = (r: Record<string, unknown>): SymbolRecord => ({
  id: r.id as string, file: r.file as string, name: r.name as string, kind: r.kind as SymbolRecord['kind'], line: r.line as number, endLine: r.end_line as number,
  loc: r.loc as number, complexity: r.complexity as number, fanIn: r.fan_in as number, fanOut: r.fan_out as number, hash: r.hash as string,
});

export interface AtlasData {
  summary: { files: number; symbols: number; connections: number };
  builtFrom: { commit: string | null };
  source: unknown;
  fingerprint: string;
  warnings: string[];
  isGit: boolean;
  shallow: boolean;
  files: FileRecord[];
  symbols: SymbolRecord[];
  edges: EdgeRecord[];
  cycles: string[][];
  hotspots: { file: string; score: number }[];
  hiddenCoupling: { a: string; b: string; support: number; together: number }[];
  singleAuthor: string[];
}

export function readAtlas(atlasPath: string): AtlasData {
  const db = open(atlasPath);
  try {
    const meta = metaOf(db);
    const files = (db.prepare('SELECT * FROM files ORDER BY path').all() as Record<string, unknown>[]).map(fileRow);
    const symbols = (db.prepare('SELECT * FROM symbols ORDER BY file, line, id').all() as Record<string, unknown>[]).map(symbolRow);
    const edges = (db.prepare('SELECT from_id, to_id, kind, certainty FROM edges ORDER BY seq').all() as { from_id: string; to_id: string | null; kind: EdgeRecord['kind']; certainty: EdgeRecord['certainty'] }[])
      .map((e) => ({ from: e.from_id, to: e.to_id, kind: e.kind, certainty: e.certainty }));
    const hidden = (db.prepare('SELECT a, b, support, together FROM coupling WHERE hidden = 1 ORDER BY support DESC, together DESC, a, b').all() as { a: string; b: string; support: number; together: number }[]);
    return {
      summary: { files: files.length, symbols: symbols.length, connections: edges.length },
      builtFrom: { commit: (meta.builtFromCommit as string | null) ?? null },
      source: meta.source ?? null,
      fingerprint: (meta.fingerprint as string) ?? '',
      warnings: (meta.warnings as string[]) ?? [],
      isGit: !!meta.isGit,
      shallow: !!meta.shallow,
      files, symbols, edges,
      cycles: computeGraph(files.map((f) => f.path), symbols.map((s) => s.id), edges).cycles,
      hotspots: rankHotspots(files.map((f) => ({ file: f.path, commits: f.commits, complexity: f.complexity }))),
      hiddenCoupling: hidden.map((h) => ({ a: h.a, b: h.b, support: h.support, together: h.together })),
      singleAuthor: singleAuthorFiles(files.map((f) => ({ file: f.path, authors: f.authors }))),
    };
  } finally {
    db.close();
  }
}

/**
 * The main author of each file: the email with the most NON-bulk commits touching it (a tie goes to the
 * lexicographically first email), and that author's share of those commits — the same rule history.ts
 * uses for main_author_share. A file touched only by bulk commits, or never, has no entry. Read-only.
 */
export function readOwnership(atlasPath: string): Map<string, { mainAuthor: string; share: number }> {
  const db = open(atlasPath);
  try {
    const rows = db.prepare(
      'SELECT ch.path AS path, c.author AS author, COUNT(*) AS n FROM changes ch JOIN commits c ON c.sha = ch.sha WHERE c.bulk = 0 GROUP BY ch.path, c.author',
    ).all() as { path: string; author: string; n: number }[];
    const per = new Map<string, { best: string; top: number; total: number }>();
    for (const r of rows) {
      const s = per.get(r.path);
      if (!s) { per.set(r.path, { best: r.author, top: r.n, total: r.n }); continue; }
      s.total += r.n;
      if (r.n > s.top || (r.n === s.top && r.author < s.best)) { s.best = r.author; s.top = r.n; }
    }
    const out = new Map<string, { mainAuthor: string; share: number }>();
    for (const [p, s] of per) out.set(p, { mainAuthor: s.best, share: s.top / s.total });
    return out;
  } finally {
    db.close();
  }
}

/** What an incremental index reuses from the last build: the fingerprint, each file's hash and facts, and the edges. */
export interface StoredFacts {
  fingerprint: string;
  files: Record<string, { hash: string; language: FileRecord['language']; loc: number; complexity: number; externalCalls: number; symbols: SymbolFact[] }>;
  edges: EdgeRecord[];
}

export function readStoredFacts(atlasPath: string): StoredFacts {
  const db = open(atlasPath);
  try {
    const meta = metaOf(db);
    const out: StoredFacts = { fingerprint: (meta.fingerprint as string) ?? '', files: {}, edges: [] };
    for (const f of (db.prepare('SELECT * FROM files').all() as Record<string, unknown>[]).map(fileRow)) out.files[f.path] = { hash: f.hash, language: f.language, loc: f.loc, complexity: f.complexity, externalCalls: f.externalCalls, symbols: [] };
    for (const s of (db.prepare('SELECT * FROM symbols ORDER BY file, line, id').all() as Record<string, unknown>[]).map(symbolRow)) {
      out.files[s.file]?.symbols.push({ id: s.id, file: s.file, name: s.name, kind: s.kind, line: s.line, endLine: s.endLine, loc: s.loc, complexity: s.complexity });
    }
    out.edges = (db.prepare('SELECT from_id, to_id, kind, certainty FROM edges ORDER BY seq').all() as { from_id: string; to_id: string | null; kind: EdgeRecord['kind']; certainty: EdgeRecord['certainty'] }[])
      .map((e) => ({ from: e.from_id, to: e.to_id, kind: e.kind, certainty: e.certainty }));
    return out;
  } finally {
    db.close();
  }
}

/** The content hashes the meaning layer keys on, read without the derived answers readAtlas computes. */
export interface AtlasHashes {
  files: { path: string; hash: string }[];
  symbols: { id: string; file: string; kind: SymbolRecord['kind']; hash: string }[];
}

export function readHashes(atlasPath: string): AtlasHashes {
  const db = open(atlasPath);
  try {
    return {
      files: db.prepare('SELECT path, hash FROM files ORDER BY path').all() as AtlasHashes['files'],
      symbols: db.prepare('SELECT id, file, kind, hash FROM symbols ORDER BY file, line, id').all() as AtlasHashes['symbols'],
    };
  } finally {
    db.close();
  }
}

/** Every co-change pair the history miner kept — hidden or not (readAtlas exposes only the hidden ones). */
export interface CouplingPair { a: string; b: string; together: number; support: number; hidden: boolean }

export function readCoupling(atlasPath: string): CouplingPair[] {
  const db = open(atlasPath);
  try {
    return (db.prepare('SELECT a, b, together, support, hidden FROM coupling ORDER BY a, b').all() as { a: string; b: string; together: number; support: number; hidden: number }[])
      .map((c) => ({ a: c.a, b: c.b, together: c.together, support: c.support, hidden: c.hidden === 1 }));
  } finally {
    db.close();
  }
}

/** What the impact engine reads: symbols with their line ranges, every edge, the files' risk stats, and where the map came from. */
export interface ImpactGraph {
  builtFrom: string | null;
  fingerprint: string;
  files: { path: string; complexity: number; commits: number; authors: number; fanIn: number }[];
  symbols: { id: string; file: string; name: string; kind: SymbolRecord['kind']; line: number; endLine: number; complexity: number; fanIn: number }[];
  edges: EdgeRecord[];
}

export function readImpactGraph(atlasPath: string): ImpactGraph {
  const db = open(atlasPath);
  try {
    const meta = metaOf(db);
    return {
      builtFrom: (meta.builtFromCommit as string | null | undefined) ?? null,
      fingerprint: (meta.fingerprint as string | undefined) ?? '',
      files: (db.prepare('SELECT path, complexity, commits, authors, fan_in AS fanIn FROM files ORDER BY path').all() as ImpactGraph['files']),
      symbols: (db.prepare('SELECT id, file, name, kind, line, end_line AS endLine, complexity, fan_in AS fanIn FROM symbols ORDER BY file, line, id').all() as ImpactGraph['symbols']),
      edges: (db.prepare('SELECT from_id, to_id, kind, certainty FROM edges ORDER BY seq').all() as { from_id: string; to_id: string | null; kind: EdgeRecord['kind']; certainty: EdgeRecord['certainty'] }[])
        .map((e) => ({ from: e.from_id, to: e.to_id, kind: e.kind, certainty: e.certainty })),
    };
  } finally {
    db.close();
  }
}
