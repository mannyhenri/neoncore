/**
 * WHAT AN AGENT IS TOLD ABOUT RUNNING TESTS — one instruction, decided at dispatch, for every prompt
 * that used to carry its own "now run the full suite".
 *
 * A template marks the place with `[[FULL_SUITE|<what it said before>]]`. When the prompt is sent:
 *
 *   · the repo has no test command  → the marker becomes exactly what it said before. A project
 *     that configured nothing gets the prompts it always got.
 *   · the repo has a `testCommand`  → "Run the tests you wrote or changed. The server runs the full
 *     suite once at the end."
 *   · …and a `deltaTestCommand`     → the same, plus that command with `{base}` filled in.
 *
 * The suite itself is then a `suite` step run by the server (lib/suite-step.ts): the test in
 * test/suite-step.test.ts holds every template that has a marker to having one.
 */
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import db from '../db.js';
import { normalizeRepoPath } from './resolve-agent.js';
import { checkSettings, lastSuiteGreen, projectOfGoal, type RepoCommands } from './project-checks.js';
import { mainRepoOf } from './worktree.js';

const MARKER = /\[\[FULL_SUITE\|([\s\S]*?)\]\]/g;
const SHA = /^[0-9a-f]{7,64}$/;

export const hasSuiteMarker = (text: string): boolean => text.includes('[[FULL_SUITE|');

/** A prompt as it reads for a project with no test command: every marker is what it replaced. */
export const legacySuiteWording = (text: string): string => text.replace(MARKER, (_m, legacy: string) => legacy);

/** The shared instruction for a repo that has a test command. */
export function suiteInstruction(commands: RepoCommands, base: string, baseHint = ''): string {
  let s = 'Run the tests you wrote or changed. The server runs the full suite once at the end.';
  if (commands.deltaTestCommand.includes('{base}')) {
    s += base
      ? ` To run only what your change affects: \`${commands.deltaTestCommand.split('{base}').join(base)}\`.`
      : ` To run only what your change affects: \`${commands.deltaTestCommand}\`, with {base} replaced by ${baseHint || 'the commit your branch left the default branch at (`git merge-base HEAD <default branch>`)'}.`;
  }
  return s;
}

export function resolveSuiteMarkers(text: string, commands: RepoCommands | null, base = '', baseHint = ''): string {
  if (!hasSuiteMarker(text)) return text;
  if (!commands) return legacySuiteWording(text);
  const instruction = suiteInstruction(commands, base, baseHint);
  return text.replace(MARKER, instruction);
}

/** The project whose check settings name this repo — the feature's own first, when the caller knows it. */
function commandsFor(home: string, goalId?: string | null): RepoCommands | null {
  const key = normalizeRepoPath(home);
  const own = goalId ? projectOfGoal(goalId) : '';
  if (own) {
    const c = checkSettings(own).repos[key];
    if (c) return c;
  }
  const rows = db.prepare('SELECT project_id FROM project_check_settings ORDER BY updated_at DESC').all() as { project_id: string }[];
  for (const r of rows) {
    const c = checkSettings(r.project_id).repos[key];
    if (c) return c;
  }
  return null;
}

/** {base} for a checkout on THIS machine, without waiting: '' when it cannot be told here. */
function baseHere(checkout: string, home: string, commands: RepoCommands): string {
  try {
    if (!fs.existsSync(checkout)) return '';
    if (normalizeRepoPath(checkout) === normalizeRepoPath(home)) {
      const green = lastSuiteGreen(home, os.hostname(), commands.testCommand);
      return SHA.test(green) ? green : '';
    }
    const g = (...args: string[]) => execFileSync('git', args, {
      cwd: checkout, encoding: 'utf8', stdio: 'pipe', timeout: 5000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    }).trim();
    let branch = '';
    try { branch = g('symbolic-ref', '--short', 'refs/remotes/origin/HEAD').replace(/^origin\//, ''); } catch { /* no origin HEAD */ }
    if (!branch) for (const b of ['main', 'master']) { try { g('rev-parse', '--verify', '--quiet', `refs/heads/${b}`); branch = b; break; } catch { /* not this one */ } }
    if (!branch) return '';
    const base = g('merge-base', 'HEAD', branch);
    return SHA.test(base) ? base : '';
  } catch { return ''; }
}

/**
 * Resolve every marker in a prompt about to go to a cartridge working in `repoPath` (a repo or a
 * worktree of one). Cheap when there is no marker — which is nearly every prompt.
 */
export function suiteWordingFor(text: string, repoPath: string, goalId?: string | null): string {
  if (!hasSuiteMarker(text)) return text;
  if (!repoPath) return legacySuiteWording(text);
  let home = repoPath;
  try { home = mainRepoOf(repoPath); } catch { /* the folder itself */ }
  const commands = commandsFor(home, goalId);
  if (!commands) return legacySuiteWording(text);
  const base = commands.deltaTestCommand ? baseHere(repoPath, home, commands) : '';
  const inHome = normalizeRepoPath(repoPath) === normalizeRepoPath(home);
  return resolveSuiteMarkers(text, commands, base, inHome ? 'the last commit the suite passed at (none is on record yet — use the full command\'s scope, or your own changed tests)' : '');
}

/** The same, for the cartridge a prompt is addressed to. */
export function suiteWordingForAgent(text: string, agentId: string, goalId?: string | null): string {
  if (!hasSuiteMarker(text)) return text;
  const repo = (db.prepare('SELECT repo_path FROM agents WHERE id = ?').get(agentId) as { repo_path?: string } | undefined)?.repo_path ?? '';
  return suiteWordingFor(text, repo, goalId);
}
