/**
 * WHICH FILES A MAP READS — and the one rule that matters most here: reading a repo never writes to it.
 *
 * A git repo: `git ls-files -co --exclude-standard` (tracked + untracked-not-ignored), with
 * GIT_OPTIONAL_LOCKS=0 so git does not refresh .git/index while answering. A plain folder: the same
 * command against a throwaway git dir in the OS temp folder, so its .gitignore files still apply and
 * nothing is created inside it. Then: only extensions a language owns; never symlinks (they can point
 * outside the repo); never files over MAX_FILE_BYTES (generated/minified code).
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { languageFor } from './languages.ts';

const run = promisify(execFile);
export const MAX_FILE_BYTES = 1024 * 1024;

/**
 * A mapped repo's own config can name commands git runs during reads (hooks, core.fsmonitor on
 * ls-files/status, signature checks on log). Each is switched off on every call. Clean filters are
 * avoided by never asking git to compare contents (fingerprint.ts computes blob ids itself).
 */
export const NO_REPO_COMMANDS = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'log.showSignature=false'];

/** git, read-only: optional locks off, no prompts, the repo's commands, hooks and pagers out of the way. */
export async function gitRead(cwd: string, args: string[], extraEnv: Record<string, string> = {}): Promise<string> {
  const { stdout } = await run('git', [...NO_REPO_COMMANDS, '--no-pager', ...args], {
    cwd, maxBuffer: 512 * 1024 * 1024, encoding: 'utf8',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', ...extraEnv },
  });
  return stdout;
}

export async function isGitRepo(dir: string): Promise<boolean> {
  try { return (await gitRead(dir, ['rev-parse', '--show-toplevel'])).trim() === fs.realpathSync(dir); } catch { return false; }
}

export interface SourceListing { files: string[]; isGit: boolean; warnings: string[] }

export async function listSourceFiles(root: string): Promise<SourceListing> {
  let stat: fs.Stats;
  try { stat = fs.statSync(root); } catch { throw new Error(`${root} does not exist`); }
  if (!stat.isDirectory()) throw new Error(`${root} is not a folder`);

  const isGit = await isGitRepo(root);
  let listed: string;
  if (isGit) {
    listed = await gitRead(root, ['ls-files', '-co', '--exclude-standard', '-z']);
  } else {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'codeatlas-walk-'));
    try {
      await gitRead(os.tmpdir(), ['init', '-q', '--bare', scratch]);
      listed = await gitRead(root, [`--git-dir=${scratch}`, `--work-tree=${root}`, 'ls-files', '-o', '--exclude-standard', '-z']);
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }

  const files: string[] = [];
  const warnings: string[] = [];
  for (const rel of new Set(listed.split('\0').filter(Boolean))) {
    if (!languageFor(rel)) continue;
    const abs = path.join(root, rel);
    let st: fs.Stats;
    try { st = fs.lstatSync(abs); } catch { continue; } // tracked but deleted in the working tree
    if (st.isSymbolicLink()) { warnings.push(`${rel}: skipped, it is a symlink`); continue; }
    if (!st.isFile()) continue;
    if (st.size > MAX_FILE_BYTES) { warnings.push(`${rel}: skipped, too large (${st.size} bytes > ${MAX_FILE_BYTES})`); continue; }
    files.push(rel.split(path.sep).join('/'));
  }
  files.sort();
  return { files, isGit, warnings };
}

export function hashText(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

/**
 * A symbol's content hash: the sha256 of its own source lines line..endLine (1-based, inclusive).
 * Lines moving up or down leave it alone; an edit inside the span changes it — and the hash of every
 * symbol whose span holds that line (a method's class), and no other. The meaning layer keys a
 * function's summary on it (docs/codeatlas-meaning/plan.md D2).
 */
export function hashSpan(text: string, line: number, endLine: number): string {
  return hashText(text.split('\n').slice(line - 1, endLine).join('\n'));
}
