/**
 * GIT-URL SCRATCH CLONES — the one place CodeAtlas runs a git command that writes, and it only ever
 * writes under <atlas dir>/clones/. The clone uses this Mac's own git credentials (SSH keys, the
 * credential helper) and is hardened against a hostile URL or repo:
 *   - the URL is checked first: a leading '-' would be read as an option, and a `<helper>::` URL
 *     (ext::, fd::) can run commands — both refused (and protocol.ext/fd are off besides)
 *   - no hooks, no submodules, no LFS smudge filters; git may never prompt (a hung prompt would
 *     hold the job), SSH runs in batch mode
 *   - full history (no --depth): the history miner needs it
 *   - a first clone goes to a temporary folder and is renamed into place: a failure leaves nothing
 * Refresh is `fetch` + a fast-forward of the clone. Errors carry git's reason with any
 * user:password@ stripped.
 */
import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { clonesDir } from './paths.js';

const run = promisify(execFile);
export const CLONE_TIMEOUT_MS = 15 * 60_000;
const HARDENING = ['-c', 'protocol.ext.allow=never', '-c', 'protocol.fd.allow=never', '-c', 'core.hooksPath=/dev/null', '-c', 'submodule.recurse=false'];

/** The URL, trimmed, or an error saying why it cannot be cloned. */
export function checkGitUrl(url: string): string {
  const u = String(url ?? '').trim();
  if (!u) throw new Error('a git URL is required');
  if (u.startsWith('-')) throw new Error('a git URL cannot start with "-"');
  if (/^[A-Za-z][A-Za-z0-9+.-]*::/.test(u)) throw new Error('git remote-helper URLs (such as ext:: or fd::) are not allowed');
  // Credentials in the URL would be stored, listed and logged with the map. NeonCore clones with this
  // Mac's own git credentials (SSH keys, the credential helper), so they are never needed there.
  const userinfo = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/@]*)@/.exec(u);
  if (userinfo && (/^(https?|ftps?)$/i.test(userinfo[1]) || userinfo[2].includes(':'))) {
    throw new Error('a git URL with a user name, password or token in it is refused: NeonCore clones with this Mac\'s own git credentials (SSH keys or the credential helper), so use the URL without them');
  }
  return u;
}

export function cloneArgs(url: string, dir: string): string[] {
  return [...HARDENING, 'clone', '--no-recurse-submodules', '--', url, dir];
}

export function cloneEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_LFS_SKIP_SMUDGE: '1',
    GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ? `${process.env.GIT_SSH_COMMAND} -o BatchMode=yes` : 'ssh -o BatchMode=yes',
  };
}

export function redactCredentials(text: string): string {
  return text.replace(/([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^/@\s]+@/g, '$1***@');
}

async function git(args: string[], cwd: string, what: string): Promise<void> {
  try {
    await run('git', args, { cwd, env: cloneEnv(), timeout: CLONE_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 });
  } catch (err) {
    const e = err as { killed?: boolean; stderr?: string; message?: string };
    if (e.killed) throw new Error(`git ${what} timed out after ${Math.round(CLONE_TIMEOUT_MS / 60_000)} min`);
    // git's reason is on its fatal:/error: lines; the advice after them ("Please make sure…") is not.
    const lines = (e.stderr || e.message || '').trim().split('\n').map((l) => l.trim()).filter(Boolean);
    const said = lines.filter((l) => /^(fatal|error):/i.test(l));
    const reason = (said.length ? said : lines.slice(-3)).join(' ');
    throw new Error(redactCredentials(`git ${what} failed: ${reason}`));
  }
}

function insideClones(dir: string): string {
  const root = path.resolve(clonesDir());
  const abs = path.resolve(dir);
  if (!abs.startsWith(root + path.sep)) throw new Error(`${dir} is outside the CodeAtlas clones folder`);
  return abs;
}

/** Make the clone, or bring an existing one up to date. */
export async function ensureClone(url: string, dir: string): Promise<void> {
  const target = insideClones(dir);
  const checked = checkGitUrl(url);
  if (fs.existsSync(path.join(target, '.git'))) return refreshClone(target);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  try {
    await git(cloneArgs(checked, tmp), path.dirname(target), 'clone');
    await fs.promises.rm(target, { recursive: true, force: true });
    await fs.promises.rename(tmp, target);
  } finally {
    await fs.promises.rm(tmp, { recursive: true, force: true });
  }
}

/** Fetch and fast-forward the clone's branch (the clone has no local changes of its own). */
export async function refreshClone(dir: string): Promise<void> {
  const target = insideClones(dir);
  await git([...HARDENING, 'fetch', '--prune', '--no-recurse-submodules', 'origin'], target, 'fetch');
  await git([...HARDENING, 'merge', '--ff-only', '@{upstream}'], target, 'fast-forward');
}

/** Delete a clone, off the event loop: a big clone takes a while, and the server keeps answering meanwhile. */
export async function removeClone(dir: string): Promise<void> {
  await fs.promises.rm(insideClones(dir), { recursive: true, force: true });
}
