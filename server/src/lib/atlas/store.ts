/**
 * CODEATLAS MAP ROWS (atlas_maps, db.ts) — what the Maps screen lists and opens without opening an
 * atlas: the source, the status (queued → mapping → ready | failed with a reason), the repo state the
 * atlas was built from, and the summary the worker reported (counts, cycles, top hotspots, hidden
 * coupling, single-author files).
 *
 * The same source is the same map: creating it again returns the existing row.
 */
import { randomUUID } from 'crypto';
import path from 'path';
import db from '../../db.js';
import { getIO } from '../../ws.js';
import { atlasFileFor } from './paths.js';
import { checkGitUrl } from './clone.js';
import { deletePositions } from './layout.js';

export const ATLAS_STATUSES = ['queued', 'mapping', 'ready', 'failed'] as const;
export type AtlasStatus = (typeof ATLAS_STATUSES)[number];
export const SOURCE_KINDS = ['path', 'machine', 'git'] as const;
export type AtlasSource =
  | { kind: 'path'; path: string }
  | { kind: 'machine'; machineId: string; path: string }
  | { kind: 'git'; gitUrl: string };

export class AtlasError extends Error {}

/** What the worker reports and the row keeps (the server never opens an atlas to list or open a map). */
export interface AtlasSummary {
  summary: { files: number; symbols: number; connections: number };
  cycles: string[][];
  hotspots: { file: string; score: number }[];
  hiddenCoupling: { a: string; b: string; support: number }[];
  singleAuthor: string[];
  /** What the mapper could not do fully: a shallow clone, not a git repository, files it skipped. */
  warnings?: string[];
}

export interface AtlasMap {
  id: string;
  status: AtlasStatus;
  error?: string;
  source: AtlasSource;
  atlasFile: string;
  clonePath?: string;
  fingerprint?: string;
  builtFrom?: { commit: string };
  summary?: AtlasSummary['summary'];
  cycles?: AtlasSummary['cycles'];
  hotspots?: AtlasSummary['hotspots'];
  hiddenCoupling?: AtlasSummary['hiddenCoupling'];
  singleAuthor?: AtlasSummary['singleAuthor'];
  warnings?: string[];
  createdAt: string;
  updatedAt: string;
}

const nowIso = () => new Date().toISOString();
const json = <T>(s: unknown, fallback: T): T => { try { return s ? JSON.parse(String(s)) as T : fallback; } catch { return fallback; } };
const trimSlash = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p);

/** A checked, normalised copy of a source, or an AtlasError naming what is wrong. */
export function checkSource(src: AtlasSource): AtlasSource {
  const s = src as Partial<Record<string, unknown>> | null;
  const text = (k: string) => (typeof s?.[k] === 'string' ? (s[k] as string).trim() : '');
  switch (s?.kind) {
    case 'path': {
      const p = text('path');
      if (!p) throw new AtlasError('a folder path is required');
      if (!path.isAbsolute(p)) throw new AtlasError(`the folder path must be absolute: ${p}`);
      return { kind: 'path', path: trimSlash(path.normalize(p)) };
    }
    case 'machine': {
      const machineId = text('machineId'); const p = text('path');
      if (!machineId) throw new AtlasError('a machine is required');
      if (!p) throw new AtlasError('a repo path on that machine is required');
      return { kind: 'machine', machineId, path: trimSlash(p) };
    }
    case 'git': {
      // The clone's URL rules apply here, at the API, so a bad URL is a 400 and never becomes a map.
      try { return { kind: 'git', gitUrl: checkGitUrl(text('gitUrl')) }; } catch (err) { throw new AtlasError((err as Error).message); }
    }
    default:
      throw new AtlasError('the source must be a folder {path}, a machine {machineId, path} or a git URL {gitUrl}');
  }
}

export function sourceKey(src: AtlasSource): string {
  const s = checkSource(src);
  return s.kind === 'path' ? `path:${s.path}` : s.kind === 'machine' ? `machine:${s.machineId}:${s.path}` : `git:${s.gitUrl}`;
}

/** Push a map change to open dashboards, the way the QA and Triage sections do. */
function emitMap(payload: AtlasMap | { id: string; removed: true }): void {
  try { getIO().emit('atlas_map_updated', payload); } catch { /* no socket server (tests, tools) */ }
}

function toMap(r: Record<string, unknown>): AtlasMap {
  const sum = json<Partial<AtlasSummary>>(r.summary_json, {});
  const m: AtlasMap = {
    id: String(r.id), status: String(r.status) as AtlasStatus, source: json(r.source_json, {} as AtlasSource),
    atlasFile: String(r.atlas_file), createdAt: String(r.created_at), updatedAt: String(r.updated_at),
  };
  if (r.error) m.error = String(r.error);
  if (r.clone_path) m.clonePath = String(r.clone_path);
  if (r.fingerprint) m.fingerprint = String(r.fingerprint);
  if (r.built_from) m.builtFrom = { commit: String(r.built_from) };
  if (sum.summary) m.summary = sum.summary;
  if (sum.cycles) m.cycles = sum.cycles;
  if (sum.hotspots) m.hotspots = sum.hotspots;
  if (sum.hiddenCoupling) m.hiddenCoupling = sum.hiddenCoupling;
  if (sum.singleAuthor) m.singleAuthor = sum.singleAuthor;
  if (sum.warnings) m.warnings = sum.warnings;
  return m;
}

export function getMap(id: string): AtlasMap | null {
  const r = db.prepare(`SELECT * FROM atlas_maps WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
  return r ? toMap(r) : null;
}

export function listMaps(): AtlasMap[] {
  return (db.prepare(`SELECT * FROM atlas_maps ORDER BY created_at DESC, id`).all() as Record<string, unknown>[]).map(toMap);
}

/** Create the map for a source, or return the one that already exists for it. */
export function createMap(src: AtlasSource): AtlasMap {
  const source = checkSource(src);
  const key = sourceKey(source);
  const existing = db.prepare(`SELECT * FROM atlas_maps WHERE source_key = ?`).get(key) as Record<string, unknown> | undefined;
  if (existing) return toMap(existing);
  const id = randomUUID();
  const now = nowIso();
  db.prepare(`INSERT INTO atlas_maps (id, source_json, source_key, status, atlas_file, created_at, updated_at) VALUES (?, ?, ?, 'queued', ?, ?, ?)`)
    .run(id, JSON.stringify(source), key, atlasFileFor(id), now, now);
  const made = getMap(id)!;
  emitMap(made);
  return made;
}

export interface MapPatch { status?: AtlasStatus; error?: string; clonePath?: string; fingerprint?: string; builtFrom?: string; summary?: AtlasSummary }

export function updateMap(id: string, patch: MapPatch): AtlasMap | null {
  if (patch.status !== undefined && !ATLAS_STATUSES.includes(patch.status)) throw new AtlasError(`unknown map status "${patch.status}"`);
  const cols: Record<string, unknown> = {};
  if (patch.status !== undefined) cols.status = patch.status;
  if (patch.error !== undefined) cols.error = patch.error;
  if (patch.clonePath !== undefined) cols.clone_path = patch.clonePath;
  if (patch.fingerprint !== undefined) cols.fingerprint = patch.fingerprint;
  if (patch.builtFrom !== undefined) cols.built_from = patch.builtFrom;
  if (patch.summary !== undefined) cols.summary_json = JSON.stringify(patch.summary);
  cols.updated_at = nowIso();
  const keys = Object.keys(cols);
  const changed = db.prepare(`UPDATE atlas_maps SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => cols[k]), id).changes;
  if (!changed) return null;
  const row = getMap(id)!;
  emitMap(row);
  return row;
}

export function deleteMapRow(id: string): boolean {
  const removed = db.prepare(`DELETE FROM atlas_maps WHERE id = ?`).run(id).changes > 0;
  deletePositions(id); // a removed map's starmap positions go with it
  if (removed) emitMap({ id, removed: true });
  return removed;
}

/**
 * Boot: a map the previous server process left queued or mapping has no job any more (jobs live in
 * memory, nothing runs in the background). It is failed with a reason the person can act on.
 */
export function sweepInterruptedMaps(): string[] {
  const ids = (db.prepare(`SELECT id FROM atlas_maps WHERE status IN ('queued', 'mapping')`).all() as { id: string }[]).map((r) => r.id);
  for (const id of ids) updateMap(id, { status: 'failed', error: 'interrupted: NeonCore stopped while this map was being built — Refresh to map it again' });
  return ids;
}
