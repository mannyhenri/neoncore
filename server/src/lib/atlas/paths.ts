/**
 * Where CodeAtlas keeps what it writes — the only places it writes: one atlas file per map and, for
 * a git URL, its scratch clone. NEONCORE_ATLAS_DIR, else ~/.neoncore/atlas.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

export function atlasDir(): string {
  return process.env.NEONCORE_ATLAS_DIR?.trim() || path.join(os.homedir(), '.neoncore', 'atlas');
}

/** A map id becomes a file name: only ids NeonCore made (letters, digits, - and _) are accepted. */
function safeId(id: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`"${id}" is not a map id`);
  return id;
}

export function atlasFileFor(id: string): string {
  return path.join(atlasDir(), `${safeId(id)}.db`);
}

export function clonesDir(): string {
  return path.join(atlasDir(), 'clones');
}

export function cloneDirFor(id: string): string {
  return path.join(clonesDir(), safeId(id));
}

/**
 * A map's meaning sidecar: `<id>.db` → `<id>.meaning.db` — the same rule as packages/codeatlas
 * meaningFileOf (meaning-store.ts), which the server reaches only through a dynamic import.
 */
export function meaningFileFor(atlasFile: string): string {
  return atlasFile.replace(/\.db$/, '') + '.meaning.db';
}

/**
 * Every file a map may occupy: the atlas, its journal, temp atlases a killed worker left, and its
 * meaning sidecar with the sidecar's WAL, shared-memory and journal files.
 */
export function atlasFilesOf(atlasFile: string): string[] {
  const dir = path.dirname(atlasFile);
  const base = path.basename(atlasFile);
  const meaning = path.basename(meaningFileFor(atlasFile));
  const mine = new Set([base, `${base}-journal`, meaning, `${meaning}-wal`, `${meaning}-shm`, `${meaning}-journal`]);
  let names: string[] = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter((f) => mine.has(f) || f.startsWith(`${base}.tmp-`)).map((f) => path.join(dir, f));
}
