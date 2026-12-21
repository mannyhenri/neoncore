/**
 * HOW A PROJECT'S CHECKS RUN — the settings NeonCore needs to run a suite itself and to know when a
 * result still stands. Per project, all optional; a project with none behaves exactly as before.
 *
 *   · per repo of the project: `testCommand` (the full suite) and `deltaTestCommand` (only what a
 *     change affects, with `{base}` where the commit to compare against goes — `vitest --changed {base}`,
 *     `jest --changedSince={base}`, `nx affected --base={base}`). NeonCore never guesses which tests a
 *     change affects: the project's own tool does, or the full command runs.
 *   · per repo of the project: one command per SECURITY_CHECKS entry (a secrets scan, a dependency
 *     audit). The server runs them with the suite (lib/suite-step.ts) as the `security` check site,
 *     so each is a passed/failed entry of the feature's ledger — not an agent's word. A repo may
 *     have these and no test command.
 *   · `ignore`: paths left out of the fingerprint (lib/check-results.ts). EMPTY by default — a path is
 *     only ever ignored because the person said so.
 *   · `suiteTimeoutMs`: how long a suite may run (5 minutes unless set, never more than 30).
 *   · `sameEngineAutoLock`: when only cartridges of the engine that wrote the tests are available,
 *     may a fresh session of that engine's review lock them (default yes; the ledger says "same engine").
 */
import db from '../db.js';
import { normalizeRepoPath } from './resolve-agent.js';
import { RUN_TIMEOUT_MAX_MS } from './repo-access.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS project_check_settings (
    project_id TEXT PRIMARY KEY,
    repos TEXT NOT NULL DEFAULT '{}',          -- { [repoPath]: { testCommand, deltaTestCommand } }
    ignore_paths TEXT NOT NULL DEFAULT '[]',
    suite_timeout_ms INTEGER NOT NULL DEFAULT 0,   -- 0 = the default
    same_engine_autolock INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  );
  -- The last commit at which a repo's full suite passed on a clean tree: the {base} of a delta run in the home repo.
  CREATE TABLE IF NOT EXISTS suite_green_commits (
    repo_path TEXT NOT NULL,
    machine TEXT NOT NULL,
    command TEXT NOT NULL,
    head TEXT NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (repo_path, machine, command)
  );
`);

// { [repoPath]: { secrets, audit } } — the security commands the server runs with the suite.
try { db.exec("ALTER TABLE project_check_settings ADD COLUMN security_commands TEXT NOT NULL DEFAULT '{}'"); } catch { /* already there */ }

export const SUITE_TIMEOUT_DEFAULT_MS = 5 * 60_000;
/** What the settings screen offers as a first ignore entry — offered, never applied by itself. */
export const SUGGESTED_IGNORE = ['.neoncore/**'];

export interface RepoCommands { testCommand: string; deltaTestCommand: string }

/** The security checks the server runs per repo, with the suite. One command each; '' = not set. */
export const SECURITY_CHECKS = ['secrets', 'audit'] as const;
export type SecurityCheck = (typeof SECURITY_CHECKS)[number];
export type SecurityCommands = Record<SecurityCheck, string>;
export const SECURITY_CHECK_LABEL: Record<SecurityCheck, string> = { secrets: 'Secrets scan', audit: 'Dependency audit' };
/** What the settings screen shows in an empty field — an example, never applied by itself. */
export const SECURITY_CHECK_EXAMPLE: Record<SecurityCheck, string> = { secrets: 'gitleaks detect --no-banner', audit: 'npm audit --audit-level=high' };

export interface CheckSettings {
  projectId: string;
  repos: Record<string, RepoCommands>;
  /** Per repo, the security commands the server runs with the suite. A repo is listed when it has at least one. */
  security: Record<string, SecurityCommands>;
  ignore: string[];
  suiteTimeoutMs: number;
  sameEngineAutoLock: boolean;
}

const json = <T,>(raw: unknown, fallback: T): T => { try { return JSON.parse(String(raw ?? '')) as T; } catch { return fallback; } };
const clean = (v: unknown): string => String(v ?? '').trim().slice(0, 2000);

/** A path pattern inside the repo: relative, no `..`, no leading slash. */
export function validIgnorePath(p: unknown): string | null {
  const s = String(p ?? '').trim().replace(/\\/g, '/');
  if (!s || s.length > 300 || s.startsWith('/') || s.split('/').includes('..') || /[\0\n\r]/.test(s)) return null;
  return s;
}

function normalizeRepos(raw: unknown): Record<string, RepoCommands> {
  const out: Record<string, RepoCommands> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [repo, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = normalizeRepoPath(repo);
    const c = (v ?? {}) as Record<string, unknown>;
    const testCommand = clean(c.testCommand);
    const deltaTestCommand = clean(c.deltaTestCommand);
    // A delta command without a full command has nothing to fall back to.
    if (key && testCommand) out[key] = { testCommand, deltaTestCommand };
  }
  return out;
}

function normalizeSecurity(raw: unknown): Record<string, SecurityCommands> {
  const out: Record<string, SecurityCommands> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [repo, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = normalizeRepoPath(repo);
    const c = (v ?? {}) as Record<string, unknown>;
    const commands = Object.fromEntries(SECURITY_CHECKS.map((check) => [check, clean(c[check])])) as SecurityCommands;
    if (key && SECURITY_CHECKS.some((check) => commands[check])) out[key] = commands;
  }
  return out;
}

export function clampSuiteTimeout(ms: unknown): number {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return SUITE_TIMEOUT_DEFAULT_MS;
  return Math.min(Math.round(n), RUN_TIMEOUT_MAX_MS);
}

export function checkSettings(projectId: string): CheckSettings {
  const r = projectId ? db.prepare('SELECT * FROM project_check_settings WHERE project_id = ?').get(projectId) as Record<string, unknown> | undefined : undefined;
  return {
    projectId,
    repos: normalizeRepos(json(r?.repos, {})),
    security: normalizeSecurity(json(r?.security_commands, {})),
    ignore: (json<unknown[]>(r?.ignore_paths, [])).map(validIgnorePath).filter((p): p is string => !!p),
    suiteTimeoutMs: clampSuiteTimeout(r?.suite_timeout_ms),
    sameEngineAutoLock: r ? Number(r.same_engine_autolock) !== 0 : true,
  };
}

export interface CheckSettingsPatch {
  repos?: unknown; security?: unknown; ignore?: unknown; suiteTimeoutMs?: unknown; sameEngineAutoLock?: unknown;
  /** One-click "ignore these paths": added to the list, nothing removed. */
  addIgnore?: unknown;
}

export function saveCheckSettings(projectId: string, patch: CheckSettingsPatch): CheckSettings {
  const cur = checkSettings(projectId);
  const list = (v: unknown): string[] => (Array.isArray(v) ? v : []).map(validIgnorePath).filter((p): p is string => !!p);
  const ignore = [...new Set([...(patch.ignore !== undefined ? list(patch.ignore) : cur.ignore), ...list(patch.addIgnore)])].slice(0, 200);
  const next = {
    repos: patch.repos !== undefined ? normalizeRepos(patch.repos) : cur.repos,
    security: patch.security !== undefined ? normalizeSecurity(patch.security) : cur.security,
    ignore,
    suiteTimeoutMs: patch.suiteTimeoutMs !== undefined ? clampSuiteTimeout(patch.suiteTimeoutMs) : cur.suiteTimeoutMs,
    sameEngineAutoLock: patch.sameEngineAutoLock !== undefined ? !!patch.sameEngineAutoLock : cur.sameEngineAutoLock,
  };
  db.prepare(`INSERT INTO project_check_settings (project_id, repos, security_commands, ignore_paths, suite_timeout_ms, same_engine_autolock, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(project_id) DO UPDATE SET repos = excluded.repos, security_commands = excluded.security_commands, ignore_paths = excluded.ignore_paths,
                suite_timeout_ms = excluded.suite_timeout_ms, same_engine_autolock = excluded.same_engine_autolock, updated_at = excluded.updated_at`)
    .run(projectId, JSON.stringify(next.repos), JSON.stringify(next.security), JSON.stringify(next.ignore), next.suiteTimeoutMs, next.sameEngineAutoLock ? 1 : 0, new Date().toISOString());
  return checkSettings(projectId);
}

/** The paths this project leaves out of every fingerprint ([] unless the person said so). */
export function ignoreFor(projectId: string | null | undefined): string[] {
  return projectId ? checkSettings(projectId).ignore : [];
}

/** The project a feature (goal) belongs to, or ''. */
export function projectOfGoal(goalId: string): string {
  return (db.prepare('SELECT project_id FROM goals WHERE id = ?').get(goalId) as { project_id?: string } | undefined)?.project_id ?? '';
}

/** Does this project have a suite NeonCore runs itself — for this repo, or (no repo given) for any? */
export function hasTestCommand(projectId: string | null | undefined, repoPath?: string): boolean {
  if (!projectId) return false;
  const repos = checkSettings(projectId).repos;
  return repoPath ? !!repos[normalizeRepoPath(repoPath)] : Object.keys(repos).length > 0;
}

// ── the last green commit (the {base} of a delta run in a home repo) ───────────────────

export function recordSuiteGreen(repoPath: string, machine: string, command: string, head: string): void {
  if (!head) return;
  db.prepare(`INSERT INTO suite_green_commits (repo_path, machine, command, head, at) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(repo_path, machine, command) DO UPDATE SET head = excluded.head, at = excluded.at`)
    .run(normalizeRepoPath(repoPath), machine, command, head, new Date().toISOString());
}

export function lastSuiteGreen(repoPath: string, machine: string, command: string): string {
  return (db.prepare('SELECT head FROM suite_green_commits WHERE repo_path = ? AND machine = ? AND command = ?')
    .get(normalizeRepoPath(repoPath), machine, command) as { head?: string } | undefined)?.head ?? '';
}
