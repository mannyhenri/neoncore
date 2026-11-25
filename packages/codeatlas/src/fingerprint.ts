/**
 * THE FINGERPRINT — whether a repo moved on since its atlas was built, without parsing anything.
 *   git repo      HEAD + `git status --porcelain=v1 -z -uall` (GIT_OPTIONAL_LOCKS=0, so git does not
 *                 refresh .git/index while answering) + the sha256 of each dirty or untracked source
 *                 file — a second edit to an already-modified file leaves the status as it was, only
 *                 its hash tells.
 *   plain folder  head null, status '', and the sha256 of every source file (files.ts decides which).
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
  const status = await gitRead(root, ['-c', 'core.quotePath=false', 'status', '--porcelain=v1', '-z', '-uall']);
  const entries = status.split('\0');
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const file = entry.slice(3);
    if (/[RC]/.test(xy)) i++; // a rename/copy is followed by its old path
    if (!languageFor(file)) continue;
    const h = hashFile(path.join(root, file));
    if (h) dirty[file] = h;
  }
  return { head, status, dirty: Object.fromEntries(Object.entries(dirty).sort(([a], [b]) => a.localeCompare(b))) };
}

export function fingerprintKey(fp: Fingerprint): string {
  return crypto.createHash('sha256').update(JSON.stringify([fp.head, fp.status, Object.entries(fp.dirty).sort(([a], [b]) => a.localeCompare(b))])).digest('hex');
}
