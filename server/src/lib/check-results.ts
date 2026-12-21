/**
 * CHECK RESULTS — every check command NeonCore runs itself, on record with the code it ran against;
 * and the one rule that lets it NOT run one again.
 *
 * Before this, no result knew what code it was a result OF. So the same locked test ran after a
 * stage, again at the retest, again at the epic's QA — on bytes that had not moved. Now each run is
 * stored with the FINGERPRINT of the working tree (lib/repo-access.ts: committed, uncommitted and
 * untracked files as one git tree hash), taken before the command and again after it.
 *
 * ── THE RULE ───────────────────────────────────────────────────────────────────────────
 * A check is answered from the record, without executing anything, only when ALL of these hold:
 *   · an earlier run of the SAME command, over the SAME test files (paths + hashes),
 *   · in the SAME checkout on the SAME machine (a worktree is not its home repo),
 *   · at the SAME fingerprint — of this repo and of every other repo the feature works in,
 *   · that PASSED,
 *   · and whose own run left the tree as it found it (fingerprint after = fingerprint before).
 * A failure, a timeout, a command that could not start: always executed again — a red result is the
 * thing being worked on, and a flaky red must not be frozen in. No fingerprint (not a git repo, an
 * old runner): always executed. "Run anyway" (`force`): always executed.
 *
 * WHAT IT DOES NOT SEE: state outside git — a gitignored build output, a database, a running service,
 * an environment variable. A check that depends on those can be reused when it should not be; that
 * is why reuse is limited to passes in the same checkout, and why "run anyway" exists everywhere.
 *
 * ── THE MEASUREMENT ────────────────────────────────────────────────────────────────────
 * Every row says `ran` or `reused`, how long it took, and (reused) how long the run it stands on
 * took. checkStats() adds them up per feature / epic / project — and counts the passes that could
 * NOT be reused and why (no fingerprint; the check wrote into the tree), which is what to fix next.
 */
import os from 'os';
import { randomUUID } from 'crypto';
import db from '../db.js';
import { normalizeRepoPath } from './resolve-agent.js';
import { checkTimeoutMs, sha256, NO_FINGERPRINT, type RepoAccess, type CommandRun, type Fingerprint } from './repo-access.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS check_results (
    id TEXT PRIMARY KEY,
    site TEXT NOT NULL,                       -- one of CHECK_SITES
    pilot_id TEXT NOT NULL DEFAULT '',
    epic_id TEXT NOT NULL DEFAULT '',
    criterion_id TEXT NOT NULL DEFAULT '',
    repo_path TEXT NOT NULL,                  -- the checkout it ran in (normalized)
    machine TEXT NOT NULL,
    command TEXT NOT NULL,
    files_hash TEXT NOT NULL DEFAULT '',      -- the test files it stands for: paths + content hashes
    fingerprint TEXT NOT NULL DEFAULT '',     -- of the code before the command ('' = none)
    fingerprint_after TEXT NOT NULL DEFAULT '',
    head TEXT NOT NULL DEFAULT '',            -- the commit checked out — recorded, never matched on
    changed_files INTEGER,                    -- files the command itself changed (null = unknown)
    exit_code INTEGER,
    passed INTEGER NOT NULL,
    timed_out INTEGER NOT NULL DEFAULT 0,
    output TEXT NOT NULL DEFAULT '',
    duration_ms INTEGER NOT NULL DEFAULT 0,   -- time spent NOW: 0 for a reused result
    outcome TEXT NOT NULL,                    -- ran | reused
    reused_from TEXT NOT NULL DEFAULT '',     -- the id of the run a reused result stands on
    saved_ms INTEGER NOT NULL DEFAULT 0,      -- what that run took
    at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_check_results_match ON check_results(fingerprint, command, repo_path);
  CREATE INDEX IF NOT EXISTS idx_check_results_pilot ON check_results(pilot_id, at);
  CREATE INDEX IF NOT EXISTS idx_check_results_epic ON check_results(epic_id, at);
`);
// Evidence that matters lives on the contract and the epic run; this is the working record.
// The project a check belongs to when no feature or epic does (a workflow's suite step, a test build).
try { db.exec("ALTER TABLE check_results ADD COLUMN project_id TEXT NOT NULL DEFAULT ''"); } catch { /* already there */ }
// Which files a command changed (the first 50, JSON) — what the "ignore these paths" offer names.
try { db.exec("ALTER TABLE check_results ADD COLUMN changed_paths TEXT NOT NULL DEFAULT '[]'"); } catch { /* already there */ }
db.prepare('DELETE FROM check_results WHERE at < ?').run(new Date(Date.now() - 90 * 24 * 3600_000).toISOString());

/** Every place the server runs a check command. A new one is added HERE, and test/check-reuse.test.ts fails until it is covered. */
export const CHECK_SITES = ['baseline', 'stage', 'retest', 'epic', 'qa-command', 'suite', 'test-build', 'security'] as const;
export type CheckSite = typeof CHECK_SITES[number];

export interface CheckOutcome extends CommandRun {
  /** Answered from an earlier passing run on the identical tree — nothing was executed now. */
  reused: boolean;
  /** When that earlier run happened ('' when this one ran). */
  reusedFrom: string;
  /** Files the command itself changed in the checkout (a run that did so can never be reused). Absent when reused or unknown. */
  changedFiles?: number | null;
  changedPaths?: string[];
}

export interface CheckSessionOptions {
  site: CheckSite;
  pilotId?: string;
  epicId?: string;
  /** The project, for a check no feature or epic owns (a workflow's suite step, a test build). */
  projectId?: string;
  /** How long a command of this batch may run (default: the check timeout). */
  timeoutMs?: number;
  /** "Run anyway": execute even when a reusable pass exists. */
  force?: boolean;
  /** The other repos this work spans: a change in any of them is a change. `access: null` = cannot be reached, so nothing is reused. */
  also?: { repoPath: string; access: RepoAccess | null }[];
  /** Paths left out of the fingerprint (per project; empty unless the person says so). */
  ignore?: string[];
}

export interface CheckSession {
  run(command: string, files: { path: string; sha256: string }[], criterionId?: string): Promise<CheckOutcome>;
  /**
   * The last time this command ran here, if it FAILED and the tree is still exactly what that run
   * left behind — or null. Never a reason to call something failed again on the record alone (a
   * failure is not reused): it lets a caller that would run the same red command on the same bytes
   * say "nothing changed" instead of spending the time. Null with no fingerprint.
   */
  failedHere(command: string, files: { path: string; sha256: string }[]): Promise<{ output: string; exitCode: number | null; timedOut: boolean; at: string } | null>;
  /** The commit checked out, as of the last fingerprint taken ('' = unknown). */
  head(): Promise<string>;
}

interface State { key: string; head: string; trees: string[] }
const NONE: State = { key: '', head: '', trees: [] };

/** The machine a repo access runs on — part of what a result is a result OF. */
export const machineOf = (a: RepoAccess): string => (a.where === 'local' ? os.hostname() : a.label);
const filesHashOf = (files: { path: string; sha256: string }[]): string =>
  (files.length ? sha256(JSON.stringify(files.map((f) => [f.path, f.sha256]).sort((x, y) => x[0].localeCompare(y[0])))) : '');

async function fingerprintOf(a: RepoAccess | null, opts: { ignore?: string[]; since?: string }): Promise<Fingerprint> {
  // Stand-ins and anything else without the op: no fingerprint, never an error.
  if (!a || typeof a.fingerprint !== 'function') return NO_FINGERPRINT;
  try { return (await a.fingerprint(opts)) ?? NO_FINGERPRINT; } catch { return NO_FINGERPRINT; }
}

/**
 * One batch of checks in one checkout. The fingerprint is taken once at the start and again after
 * every command that really ran (that "after" is the next check's "before"), so N checks cost at
 * most N+1 fingerprints — and a batch that is all reuse costs one.
 */
export function checkSession(a: RepoAccess, repoPath: string, opts: CheckSessionOptions): CheckSession {
  const repo = normalizeRepoPath(repoPath);
  const machine = machineOf(a);
  const others = (opts.also ?? []).filter((o) => normalizeRepoPath(o.repoPath) !== repo);
  let current: State | null = null;

  /** The state of every repo of the set, and how many files differ from `since` (the main repo first). */
  const take = async (since?: State): Promise<{ state: State; changed: number | null; paths: string[] }> => {
    const all = [{ repoPath: repo, access: a as RepoAccess | null }, ...others];
    const prints = await Promise.all(all.map((o, i) => fingerprintOf(o.access, { ignore: opts.ignore, since: since?.trees[i] })));
    if (prints.some((p) => !p.tree)) return { state: NONE, changed: null, paths: [] };
    const key = sha256(JSON.stringify(all.map((o, i) => [normalizeRepoPath(o.repoPath), o.access ? machineOf(o.access) : '', prints[i].tree])));
    const changed = since ? prints.reduce<number | null>((n, p) => (n === null || p.changed === null ? null : n + p.changed), 0) : null;
    // Paths are the checkout's own: an ignore entry is relative to one repo.
    return { state: { key, head: prints[0].head, trees: prints.map((p) => p.tree) }, changed, paths: since ? (prints[0].changedPaths ?? []) : [] };
  };

  const insert = db.prepare(`INSERT INTO check_results
    (id, site, pilot_id, epic_id, project_id, criterion_id, repo_path, machine, command, files_hash, fingerprint, fingerprint_after, head, changed_files, changed_paths,
     exit_code, passed, timed_out, output, duration_ms, outcome, reused_from, saved_ms, at)
    VALUES (@id, @site, @pilot_id, @epic_id, @project_id, @criterion_id, @repo_path, @machine, @command, @files_hash, @fingerprint, @fingerprint_after, @head, @changed_files, @changed_paths,
     @exit_code, @passed, @timed_out, @output, @duration_ms, @outcome, @reused_from, @saved_ms, @at)`);
  const find = db.prepare(`SELECT id, exit_code, output, duration_ms, at FROM check_results
    WHERE fingerprint = ? AND fingerprint_after = fingerprint AND command = ? AND repo_path = ? AND machine = ? AND files_hash = ?
      AND passed = 1 AND timed_out = 0 AND outcome = 'ran'
    ORDER BY at DESC LIMIT 1`);

  const last = db.prepare(`SELECT passed, timed_out, exit_code, output, fingerprint_after, at FROM check_results
    WHERE command = ? AND repo_path = ? AND machine = ? AND files_hash = ? AND site = ? AND outcome = 'ran'
    ORDER BY at DESC, rowid DESC LIMIT 1`);

  return {
    async failedHere(command, files) {
      const now = current ?? (await take()).state;
      current = now;
      if (!now.key) return null;
      const r = last.get(command, repo, machine, filesHashOf(files), opts.site) as
        { passed: number; timed_out: number; exit_code: number | null; output: string; fingerprint_after: string; at: string } | undefined;
      if (!r || r.passed || r.fingerprint_after !== now.key) return null;
      return { output: r.output, exitCode: r.exit_code, timedOut: !!r.timed_out, at: r.at };
    },
    async head() {
      current = current ?? (await take()).state;
      return current.head;
    },
    async run(command, files, criterionId = '') {
      const filesHash = filesHashOf(files);
      const before = current ?? (await take()).state;
      current = before;
      const row = {
        id: randomUUID(), site: opts.site, pilot_id: opts.pilotId ?? '', epic_id: opts.epicId ?? '', project_id: opts.projectId ?? '', criterion_id: criterionId,
        repo_path: repo, machine, command, files_hash: filesHash, fingerprint: before.key, head: before.head, at: new Date().toISOString(),
      };
      if (before.key && !opts.force) {
        const hit = find.get(before.key, command, repo, machine, filesHash) as { id: string; exit_code: number; output: string; duration_ms: number; at: string } | undefined;
        if (hit) {
          insert.run({
            ...row, fingerprint_after: before.key, changed_files: 0, changed_paths: '[]', exit_code: hit.exit_code, passed: 1, timed_out: 0, output: '',
            duration_ms: 0, outcome: 'reused', reused_from: hit.id, saved_ms: hit.duration_ms,
          });
          return { exitCode: hit.exit_code, timedOut: false, output: hit.output, durationMs: 0, reused: true, reusedFrom: hit.at };
        }
      }
      const r = await a.run(command, opts.timeoutMs ?? checkTimeoutMs());
      // After: is the tree what it was? A command that wrote into it did not test the tree it left behind.
      const after = before.key ? await take(before) : { state: NONE, changed: null, paths: [] };
      current = after.state;
      insert.run({
        ...row, fingerprint_after: after.state.key, changed_files: after.changed, changed_paths: JSON.stringify(after.paths), exit_code: r.exitCode,
        passed: r.exitCode === 0 && !r.timedOut ? 1 : 0, timed_out: r.timedOut ? 1 : 0, output: r.output,
        duration_ms: Math.round(r.durationMs), outcome: 'ran', reused_from: '', saved_ms: 0,
      });
      return { ...r, reused: false, reusedFrom: '', changedFiles: after.changed, changedPaths: after.paths };
    },
  };
}

// ── the measurement ──────────────────────────────────────────────────────────────

export interface CheckStats {
  /** Commands executed, and the time they took. */
  ran: number;
  ranMs: number;
  /** Results answered from the record, and the time their original runs took. */
  reused: number;
  savedMs: number;
  /** Passing runs nothing can ever reuse, by reason. */
  notReusable: { noFingerprint: number; changedTheTree: number };
}

export interface CheckRow {
  id: string; site: CheckSite; pilotId: string; epicId: string; criterionId: string; repoPath: string; command: string;
  passed: boolean; timedOut: boolean; exitCode: number | null; durationMs: number; outcome: 'ran' | 'reused'; savedMs: number;
  changedFiles: number | null; changedPaths: string[]; hasFingerprint: boolean; at: string;
}

type Scope = { pilotId: string } | { epicId: string } | { projectId: string };

function where(scope: Scope): { sql: string; arg: string } {
  if ('pilotId' in scope) return { sql: 'pilot_id = ?', arg: scope.pilotId };
  if ('epicId' in scope) return { sql: 'epic_id = ?', arg: scope.epicId };
  // One anonymous parameter, named once: better-sqlite3 binds ?1 by name, not by position.
  return {
    sql: `id IN (SELECT c.id FROM check_results c, (SELECT ? AS project) s
           WHERE c.project_id = s.project
              OR c.pilot_id IN (SELECT gp.id FROM goal_pilots gp JOIN goals g ON g.id = gp.goal_id WHERE g.project_id = s.project)
              OR c.epic_id IN (SELECT id FROM epics WHERE project_id = s.project))`,
    arg: scope.projectId,
  };
}

export function checkStats(scope: Scope): CheckStats {
  const w = where(scope);
  const r = db.prepare(`SELECT
      COALESCE(SUM(outcome = 'ran'), 0) AS ran,
      COALESCE(SUM(CASE WHEN outcome = 'ran' THEN duration_ms ELSE 0 END), 0) AS ranMs,
      COALESCE(SUM(outcome = 'reused'), 0) AS reused,
      COALESCE(SUM(saved_ms), 0) AS savedMs,
      COALESCE(SUM(outcome = 'ran' AND passed = 1 AND fingerprint = ''), 0) AS noFingerprint,
      COALESCE(SUM(outcome = 'ran' AND passed = 1 AND fingerprint != '' AND fingerprint_after != fingerprint), 0) AS changedTheTree
    FROM check_results WHERE ${w.sql}`).get(w.arg) as { ran: number; ranMs: number; reused: number; savedMs: number; noFingerprint: number; changedTheTree: number };
  return { ran: r.ran, ranMs: r.ranMs, reused: r.reused, savedMs: r.savedMs, notReusable: { noFingerprint: r.noFingerprint, changedTheTree: r.changedTheTree } };
}

/** The most recent checks of a scope, newest first — without their output. */
export function recentChecks(scope: Scope, limit = 200): CheckRow[] {
  const w = where(scope);
  const rows = db.prepare(`SELECT * FROM check_results WHERE ${w.sql} ORDER BY at DESC, rowid DESC LIMIT ?`).all(w.arg, Math.max(1, Math.min(limit, 1000))) as Record<string, any>[];
  return rows.map((r) => ({
    id: r.id, site: r.site, pilotId: r.pilot_id, epicId: r.epic_id, criterionId: r.criterion_id, repoPath: r.repo_path, command: r.command,
    passed: !!r.passed, timedOut: !!r.timed_out, exitCode: r.exit_code, durationMs: r.duration_ms, outcome: r.outcome, savedMs: r.saved_ms,
    changedFiles: r.changed_files, changedPaths: (() => { try { return JSON.parse(r.changed_paths || '[]') as string[]; } catch { return []; } })(),
    hasFingerprint: !!r.fingerprint, at: r.at,
  }));
}

// ── read helpers for the verification ledger (lib/verification-ledger.ts) ────────────

/** A check with what the ledger shows about it: where it ran, on which code, and what a reused result stands on. */
export interface CheckDetail extends CheckRow {
  projectId: string; machine: string; fingerprint: string; head: string;
  /** The run a reused result stands on ('' when this one ran), and when that run happened. */
  reusedFromId: string; reusedFromAt: string;
  hasOutput: boolean;
}

const detail = (r: Record<string, any>): CheckDetail => ({
  id: r.id, site: r.site, pilotId: r.pilot_id, epicId: r.epic_id, criterionId: r.criterion_id, repoPath: r.repo_path, command: r.command,
  passed: !!r.passed, timedOut: !!r.timed_out, exitCode: r.exit_code, durationMs: r.duration_ms, outcome: r.outcome, savedMs: r.saved_ms,
  changedFiles: r.changed_files, changedPaths: (() => { try { return JSON.parse(r.changed_paths || '[]') as string[]; } catch { return []; } })(),
  hasFingerprint: !!r.fingerprint, at: r.at,
  projectId: r.project_id ?? '', machine: r.machine, fingerprint: r.fingerprint, head: r.head,
  reusedFromId: r.reused_from, reusedFromAt: r.reused_from_at ?? '',
  hasOutput: !!r.has_output,
});

const DETAIL_SQL = `SELECT c.id, c.site, c.pilot_id, c.epic_id, c.project_id, c.criterion_id, c.repo_path, c.machine, c.command, c.fingerprint, c.head,
    c.changed_files, c.changed_paths, c.exit_code, c.passed, c.timed_out, c.duration_ms, c.outcome, c.reused_from, c.saved_ms, c.at,
    o.at AS reused_from_at, (length(c.output) > 0 OR length(COALESCE(o.output, '')) > 0) AS has_output
  FROM check_results c LEFT JOIN check_results o ON o.id = c.reused_from AND c.reused_from != ''`;

/** Every check recorded for one feature's pipeline, newest first — without output. */
export function checksOfPilot(pilotId: string): CheckDetail[] {
  return (db.prepare(`${DETAIL_SQL} WHERE c.pilot_id = ? ORDER BY c.at DESC, c.rowid DESC`).all(pilotId) as Record<string, any>[]).map(detail);
}

export function checkById(id: string): CheckDetail | null {
  const r = db.prepare(`${DETAIL_SQL} WHERE c.id = ?`).get(id) as Record<string, any> | undefined;
  return r ? detail(r) : null;
}

/** A check's output. A reused result stored none of its own: it is the output of the run it stands on. */
export function checkOutput(id: string): { id: string; outcome: 'ran' | 'reused'; output: string; outputOf: string; at: string } | null {
  const r = db.prepare('SELECT id, outcome, output, reused_from, at FROM check_results WHERE id = ?').get(id) as
    { id: string; outcome: 'ran' | 'reused'; output: string; reused_from: string; at: string } | undefined;
  if (!r) return null;
  if (r.outcome !== 'reused' || !r.reused_from) return { id: r.id, outcome: r.outcome, output: r.output, outputOf: r.id, at: r.at };
  const o = db.prepare('SELECT id, output, at FROM check_results WHERE id = ?').get(r.reused_from) as { id: string; output: string; at: string } | undefined;
  return { id: r.id, outcome: 'reused', output: o?.output ?? '', outputOf: o?.id ?? '', at: o?.at ?? r.at };
}
