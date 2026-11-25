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

/** Every file a map's atlas may occupy: the atlas, its journal, and temp atlases a killed worker left. */
export function atlasFilesOf(atlasFile: string): string[] {
  const dir = path.dirname(atlasFile);
  const base = path.basename(atlasFile);
  let names: string[] = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter((f) => f === base || f === `${base}-journal` || f.startsWith(`${base}.tmp-`)).map((f) => path.join(dir, f));
}
