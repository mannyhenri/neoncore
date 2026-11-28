/**
 * THE FINGERPRINT — whether a repo moved on since its atlas was built, without parsing anything.
 *   git repo      HEAD + every source file whose content differs from the index (or is untracked, or
 *                 missing) with the sha256 of its content. The index is read with `git ls-files -s`
 *                 and each file's git blob id is computed here: `git status` is NOT used, because its
 *                 content check runs the repo's configured clean filters (a mapped repo never gets to
 *                 run anything — see files.ts gitRead).
 *   plain folder  head null and the sha256 of every source file (files.ts decides which).
 *   `status` is kept empty for the stored key's shape.
 * fingerprintKey() is the one string stored in the atlas meta and compared.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gitRead, hashText, isGitRepo, listSourceFiles, MAX_FILE_BYTES } from './files.ts';
import { languageFor } from './languages.ts';

export interface Fingerprint { head: string | null; status: string; dirty: Record<string, string> }

function hashFile(abs: string): string | null {
  let st: fs.Stats;
  try { st = fs.lstatSync(abs); } catch { return null; } // deleted: the status line already says so
  if (!st.isFile() || st.size > MAX_FILE_BYTES) return null;
  return hashText(fs.readFileSync(abs, 'utf8'));
}

export async function fingerprint(repoIn: string): Promise<Fingerprint> {
  if (!fs.existsSync(repoIn)) throw new Error(`${repoIn} does not exist`);
  const root = fs.realpathSync(repoIn);
  const dirty: Record<string, string> = {};
  if (!(await isGitRepo(root))) {
    for (const file of (await listSourceFiles(root)).files) {
      const h = hashFile(path.join(root, file));
      if (h) dirty[file] = h;
    }
    return { head: null, status: '', dirty };
  }
  let head: string | null = null;
  try { head = (await gitRead(root, ['rev-parse', '--verify', '-q', 'HEAD'])).trim() || null; } catch { head = null; } // no commits yet
  // The index: path → blob id (stage 0). Reading it runs no filters and no hooks.
  const indexed = new Map<string, string>();
  for (const entry of (await gitRead(root, ['-c', 'core.quotePath=false', 'ls-files', '-s', '-z'])).split('\0')) {
    const m = /^\d+ ([0-9a-f]+) (\d)\t(.+)$/s.exec(entry);
    if (m && m[2] === '0' && languageFor(m[3])) indexed.set(m[3], m[1]);
  }
  const listed = new Set((await listSourceFiles(root)).files);
  for (const file of listed) {
    const abs = path.join(root, file);
    let bytes: Buffer;
    try { bytes = fs.readFileSync(abs); } catch { continue; }
    const oid = indexed.get(file);
    if (!oid || blobId(bytes, oid.length) !== oid) dirty[file] = hashText(bytes.toString('utf8'));
  }
  for (const file of indexed.keys()) if (!listed.has(file)) dirty[file] = 'missing'; // deleted, or no longer readable source
  return { head, status: '', dirty: Object.fromEntries(Object.entries(dirty).sort(([a], [b]) => a.localeCompare(b))) };
}

/** git's object id for a blob: sha1 (40 hex) or sha256 (64 hex) of "blob <size>\0<content>". */
export function blobId(bytes: Buffer, hexLength: number): string {
  return crypto.createHash(hexLength === 64 ? 'sha256' : 'sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

export function fingerprintKey(fp: Fingerprint): string {
  return crypto.createHash('sha256').update(JSON.stringify([fp.head, fp.status, Object.entries(fp.dirty).sort(([a], [b]) => a.localeCompare(b))])).digest('hex');
}
