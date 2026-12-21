/**
 * THE SUITE, RUN BY THE SERVER — once, where the project has a test command, instead of by every
 * agent at every step.
 *
 * A `suite` workflow step asks no agent anything. It finds the checkouts the run worked in, looks up
 * each repo's test command in the project's check settings (lib/project-checks.ts), and runs it
 * through the check recorder (lib/check-results.ts) — so a suite that already passed on these exact
 * bytes is answered from the record, and a suite that failed on these exact bytes is not run again
 * until something changes or a person says "run anyway".
 *
 *   · WHICH COMMAND. The delta command, when the repo has one and there is a commit to compare with
 *     ({base}: the merge-base with the default branch in a feature/step worktree; in a home repo the
 *     last commit a server suite passed at on a clean tree). Otherwise the full command. NeonCore
 *     never guesses which tests a change affects — the project's own tool does, or everything runs.
 *   · SEVERAL REPOS. Each repo's command in that repo's checkout; all must pass. A change in any of
 *     them is a change for all (the fingerprint covers the set).
 *   · NO COMMAND. A repo with none is not run and is said so. When NO repo of the run has one, the
 *     step is not a server suite at all: the executor falls back to the agent gate it replaced.
 *   · SECURITY. A repo's security commands (project-checks SECURITY_CHECKS: a secrets scan, a
 *     dependency audit) run after its tests, each through the recorder as the `security` site and
 *     filed under the run's feature — so each is a server entry in that feature's ledger. One red
 *     makes the suite red. A repo may have these and no test command: they still run here, and the
 *     tests are then the agent gate's to run (green security is not a green suite).
 *
 * The result is text a routing rule can read: `STATUS: PASS` or `STATUS: FAIL` on line 1, then one
 * block per repo with the command, ran-or-reused, the time, and the output of anything red.
 */
import db from '../db.js';
import { normalizeRepoPath } from './resolve-agent.js';
import { repoAccessFor, type RepoAccess } from './repo-access.js';
import { checkSession, machineOf } from './check-results.js';
import {
  checkSettings, lastSuiteGreen, projectOfGoal, recordSuiteGreen, SECURITY_CHECKS, SECURITY_CHECK_LABEL,
  type CheckSettings, type RepoCommands, type SecurityCheck, type SecurityCommands,
} from './project-checks.js';
import { mainRepoOf } from './worktree.js';

const GIT_TIMEOUT_MS = 20_000;
const OUTPUT_TAIL_CHARS = 6000;
const SHA = /^[0-9a-f]{7,64}$/;

export interface SuiteTarget {
  /** Where the command runs: the worktree the work happened in, or the repo itself. */
  checkout: string;
  /** The project's repo this checkout stands for — what the settings are keyed by. */
  home: string;
  commands: RepoCommands | null;
  /** The repo's security commands. Left out (the run on the base commit) = none are run. */
  security?: SecurityCommands | null;
}

/** One security check of a repo, as the server ran it (or answered it from the record). */
export interface SuiteSecurityResult {
  check: SecurityCheck;
  command: string;
  passed: boolean; timedOut: boolean; exitCode: number | null;
  /** ran | reused (a pass answered from the record) | unchanged (red, and nothing changed since — not run) */
  outcome: 'ran' | 'reused' | 'unchanged';
  reusedAt?: string;
  durationMs: number;
  output: string;
}

export interface SuiteRepoResult {
  checkout: string; home: string;
  /** '' when the repo has no test command (nothing ran). */
  command: string;
  mode: 'delta' | 'full' | 'none';
  base: string;
  passed: boolean; timedOut: boolean; exitCode: number | null;
  /** ran | reused (a pass answered from the record) | unchanged (red, and nothing changed since — not run) | skipped (no command) | unreachable */
  outcome: 'ran' | 'reused' | 'unchanged' | 'skipped' | 'unreachable';
  /** `reused` only: when the run this pass stands on happened. */
  reusedAt?: string;
  durationMs: number;
  /** Files the command itself changed in the checkout — such a pass can never be reused. */
  changedFiles: number | null;
  changedPaths: string[];
  output: string;
  /** The repo's security checks, in SECURITY_CHECKS order — only those with a command. */
  security: SuiteSecurityResult[];
}

export interface SuiteResult { passed: boolean; repos: SuiteRepoResult[]; text: string; durationMs: number }

interface StepRow { id: string; workflow_id: string; executor_type: string; executor_id: string; executor_config: string; depends_on: string; dispatch_agent_id?: string | null }

const json = <T,>(raw: unknown, fallback: T): T => { try { return JSON.parse(String(raw ?? '')) as T; } catch { return fallback; } };

/** The project whose settings a run's suite uses: the run's own, else its feature's, else one that names the repo. */
export function suiteProjectOf(workflowId: string, homes: string[] = []): string {
  const w = db.prepare('SELECT project_id, goal_id FROM workflows WHERE id = ?').get(workflowId) as { project_id?: string | null; goal_id?: string | null } | undefined;
  if (w?.project_id) return w.project_id;
  if (w?.goal_id) { const p = projectOfGoal(w.goal_id); if (p) return p; }
  return projectForRepos(homes);
}

/** A project whose check settings name one of these repos ('' = none). */
export function projectForRepos(homes: string[]): string {
  const want = new Set(homes.map(normalizeRepoPath));
  if (!want.size) return '';
  const rows = db.prepare('SELECT project_id, repos, security_commands FROM project_check_settings ORDER BY updated_at DESC').all() as { project_id: string; repos: string; security_commands: string }[];
  const named = (raw: string) => Object.keys(json<Record<string, unknown>>(raw, {})).some((k) => want.has(normalizeRepoPath(k)));
  return rows.find((r) => named(r.repos) || named(r.security_commands))?.project_id ?? '';
}

const agentRepo = (agentId: string): string =>
  (agentId && agentId !== '__deferred__'
    ? (db.prepare('SELECT repo_path FROM agents WHERE id = ?').get(agentId) as { repo_path?: string } | undefined)?.repo_path
    : '') || '';

/**
 * The checkouts a suite step answers for: where every step upstream of it worked (a step's own
 * worktree, else its cartridge's folder; every participant of a confer), then the suite step's own
 * cartridge when nothing upstream names a repo. In run order, each checkout once.
 */
export function suiteCheckouts(stepId: string): string[] {
  const me = db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(stepId) as StepRow | undefined;
  if (!me) return [];
  const all = db.prepare('SELECT * FROM workflow_steps WHERE workflow_id = ?').all(me.workflow_id) as StepRow[];
  const byId = new Map(all.map((s) => [s.id, s]));
  const seen = new Set<string>();
  const order: StepRow[] = [];
  const walk = (ids: string[]) => {
    for (const id of ids) {
      const s = byId.get(id);
      if (!s || seen.has(id)) continue;
      seen.add(id);
      walk(json<string[]>(s.depends_on, []));
      order.push(s);
    }
  };
  walk(json<string[]>(me.depends_on, []));

  const out: string[] = [];
  // Each checkout once, compared case-blind like every repo key — but kept as written: the path is
  // where the command runs, and a lowercased path is another folder on a case-sensitive disk.
  const keys = new Set<string>();
  const add = (p: string) => {
    const n = p ? normalizeRepoPath(p) : '';
    if (!n || keys.has(n)) return;
    keys.add(n);
    out.push(p.replace(/\\/g, '/').replace(/\/+$/, '') || p);
  };
  for (const s of order) {
    const cfg = json<Record<string, unknown>>(s.executor_config, {});
    if (typeof cfg._worktreePath === 'string' && cfg._worktreePath) { add(cfg._worktreePath); continue; }
    if (s.executor_type === 'confer' || s.executor_type === 'deliberation') {
      const ids = [cfg.conferAgentIds, cfg.panelAgentIds].flatMap((v) => (Array.isArray(v) ? v : [])).filter((x): x is string => typeof x === 'string');
      for (const id of ids) add(agentRepo(id));
    }
    if (s.executor_type === 'connector' || s.executor_type === 'decision' || s.executor_type === 'suite') continue;
    add(agentRepo(String(s.dispatch_agent_id || '')) || agentRepo(s.executor_id));
  }
  if (!out.length) add(agentRepo(me.executor_id));
  return out;
}

export function suiteTargets(stepId: string, settings: CheckSettings | null, checkouts = suiteCheckouts(stepId)): SuiteTarget[] {
  return checkouts.map((checkout) => {
    const home = normalizeRepoPath(mainRepoOf(checkout));
    return { checkout, home, commands: settings?.repos[home] ?? null, security: settings?.security[home] ?? null };
  });
}

const securityOf = (t: SuiteTarget): SecurityCheck[] => SECURITY_CHECKS.filter((c) => !!t.security?.[c]);

/** The feature a run is a stage of (else the feature it was started for), or '' — whose ledger its security checks are filed in. */
export function pilotOfRun(workflowId: string): string {
  const staged = db.prepare("SELECT pilot_id FROM goal_pilot_stages WHERE run_id = ? AND run_id != '' LIMIT 1").get(workflowId) as { pilot_id?: string } | undefined;
  if (staged?.pilot_id) return staged.pilot_id;
  const goalId = (db.prepare('SELECT goal_id FROM workflows WHERE id = ?').get(workflowId) as { goal_id?: string | null } | undefined)?.goal_id;
  if (!goalId) return '';
  return (db.prepare('SELECT id FROM goal_pilots WHERE goal_id = ? ORDER BY created_at DESC LIMIT 1').get(goalId) as { id?: string } | undefined)?.id ?? '';
}

export interface SuitePlan {
  projectId: string;
  /** The feature this run belongs to ('' = none). */
  pilotId: string;
  settings: CheckSettings | null;
  targets: SuiteTarget[];
  /** Some repo has a test command: the server runs the tests. */
  testRun: boolean;
  /** The server has something to run here: a test command or a security command. */
  serverRun: boolean;
}

/** Everything a suite step needs to know before it runs — and whether it is a server suite at all. */
export function suitePlan(stepId: string): SuitePlan {
  const row = db.prepare('SELECT workflow_id FROM workflow_steps WHERE id = ?').get(stepId) as { workflow_id: string } | undefined;
  const checkouts = suiteCheckouts(stepId);
  const homes = checkouts.map((c) => normalizeRepoPath(mainRepoOf(c)));
  const projectId = row ? suiteProjectOf(row.workflow_id, homes) : '';
  const settings = projectId ? checkSettings(projectId) : null;
  const targets = suiteTargets(stepId, settings, checkouts);
  const testRun = targets.some((t) => !!t.commands);
  return {
    projectId, pilotId: row ? pilotOfRun(row.workflow_id) : '', settings, targets,
    testRun, serverRun: testRun || targets.some((t) => securityOf(t).length > 0),
  };
}

const quiet = async (a: RepoAccess, command: string): Promise<string | null> => {
  try {
    const r = await a.run(command, GIT_TIMEOUT_MS);
    return r.exitCode === 0 && !r.timedOut ? r.output.trim() : null;
  } catch { return null; }
};

/** The repo's default branch, asked of the checkout itself (it may be on another machine). */
async function defaultBranch(a: RepoAccess): Promise<string> {
  const origin = await quiet(a, 'git symbolic-ref --short refs/remotes/origin/HEAD');
  const named = origin?.split('\n')[0].trim().replace(/^origin\//, '') ?? '';
  if (/^[\w./-]+$/.test(named)) return named;
  for (const b of ['main', 'master']) if (await quiet(a, `git rev-parse --verify --quiet refs/heads/${b}`) !== null) return b;
  return '';
}

/** The commit a worktree's branch left the default branch at ('' = cannot be told). */
export async function mergeBase(a: RepoAccess): Promise<string> {
  const branch = await defaultBranch(a);
  if (!branch) return '';
  const base = (await quiet(a, `git merge-base HEAD ${branch}`))?.split('\n')[0].trim() ?? '';
  return SHA.test(base) ? base : '';
}

/** The commit a delta run compares with, or '' — then the full command runs. */
export async function suiteBase(a: RepoAccess, t: SuiteTarget): Promise<string> {
  if (!t.commands) return '';
  if (normalizeRepoPath(t.checkout) !== normalizeRepoPath(t.home)) return mergeBase(a);
  const green = lastSuiteGreen(t.home, machineOf(a), t.commands.testCommand);
  if (!SHA.test(green)) return '';
  // The commit must still exist here (a rebase or a fresh clone can lose it).
  return (await quiet(a, `git cat-file -e ${green}^{commit}`)) !== null ? green : '';
}

function tail(output: string): string {
  const s = (output || '').trim();
  return s.length > OUTPUT_TAIL_CHARS ? `…(${s.length - OUTPUT_TAIL_CHARS} earlier characters cut)\n${s.slice(-OUTPUT_TAIL_CHARS)}` : s;
}

const secs = (ms: number) => (ms >= 60_000 ? `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s` : `${(ms / 1000).toFixed(1)}s`);

export function suiteText(repos: SuiteRepoResult[], passed: boolean): string {
  const lines: string[] = [`STATUS: ${passed ? 'PASS' : 'FAIL'}`, 'Suite run by the NeonCore server (no agent ran it).'];
  for (const r of repos) {
    lines.push('', `── ${r.home}${r.checkout !== r.home ? `  (in ${r.checkout})` : ''}`);
    if (r.outcome === 'unreachable') { lines.push(`FAILED — ${r.output}`); continue; }
    if (r.outcome === 'skipped') lines.push('No test command is set for this repo in the project\'s check settings — not run.');
    else {
      lines.push(`$ ${r.command}${r.mode === 'delta' ? `   (delta against ${r.base.slice(0, 12)})` : ''}`);
      if (r.outcome === 'reused') lines.push('PASSED — already passed on exactly this code; not run again.');
      else if (r.outcome === 'unchanged') lines.push('FAILED — nothing has changed since it last failed here, so it was not run again. Change the code, or use "Run anyway".');
      else lines.push(`${r.passed ? 'PASSED' : r.timedOut ? 'TIMED OUT' : `FAILED (exit ${r.exitCode ?? 'none'})`} in ${secs(r.durationMs)}.`);
      if (r.changedFiles) lines.push(`The command itself changed ${r.changedFiles} file${r.changedFiles === 1 ? '' : 's'} in the checkout${r.changedPaths.length ? `: ${r.changedPaths.slice(0, 8).join(', ')}` : ''}.`);
      if (!r.passed && r.output) lines.push('', tail(r.output));
    }
    // One line per security check. It starts with "Security", never with "$ " or a bare verdict:
    // the lines above are what a reader takes for the repo's tests.
    for (const c of r.security) {
      lines.push(`${SECURITY_LINE} ${SECURITY_CHECK_LABEL[c.check]}: ${securityVerdict(c)} — ran: ${c.command}`);
      if (!c.passed && c.output) lines.push('', tail(c.output), '');
    }
  }
  return lines.join('\n');
}

/** How a security check's line starts in the result text. */
export const SECURITY_LINE = 'Security ·';

function securityVerdict(c: SuiteSecurityResult): string {
  if (c.outcome === 'reused') return 'PASSED, already passed on exactly this code (not run again)';
  if (c.outcome === 'unchanged') return 'FAILED, nothing has changed since it last failed here (not run again)';
  return `${c.passed ? 'PASSED' : c.timedOut ? 'TIMED OUT' : `FAILED (exit ${c.exitCode ?? 'none'})`} in ${secs(c.durationMs)}`;
}

export interface RunSuiteOptions {
  projectId: string;
  /** The feature the run belongs to: its security checks are filed in that feature's ledger. */
  pilotId?: string;
  settings: CheckSettings;
  /** "Run anyway": execute even a suite that passed, or failed, on exactly this code. */
  force?: boolean;
  /** TEST / "run on base": use this access instead of resolving one per checkout. */
  accessFor?: (checkout: string) => RepoAccess;
  /** Never the delta command (the base run). */
  fullOnly?: boolean;
}

/** Run each target's suite in its checkout. Never throws: an unreachable repo is a red result that says why. */
export async function runSuite(targets: SuiteTarget[], opts: RunSuiteOptions): Promise<SuiteResult> {
  const started = Date.now();
  const resolve = opts.accessFor ?? repoAccessFor;
  const reach = (checkout: string): RepoAccess | null => { try { return resolve(checkout); } catch { return null; } };
  const also = targets.map((t) => ({ repoPath: t.checkout, access: reach(t.checkout) }));
  const repos: SuiteRepoResult[] = [];

  for (const t of targets) {
    const blank = { checkout: t.checkout, home: t.home, base: '', timedOut: false, exitCode: null, durationMs: 0, changedFiles: null, changedPaths: [] as string[], security: [] as SuiteSecurityResult[] };
    const untested: SuiteRepoResult = { ...blank, command: '', mode: 'none', passed: true, outcome: 'skipped', output: '' };
    const checks = securityOf(t);
    if (!t.commands && !checks.length) { repos.push(untested); continue; }
    let access: RepoAccess;
    try { access = resolve(t.checkout); } catch (err) {
      repos.push({ ...blank, command: t.commands?.testCommand ?? '', mode: t.commands ? 'full' : 'none', passed: false, outcome: 'unreachable', output: err instanceof Error ? err.message : String(err) });
      continue;
    }
    const repo = t.commands ? await runTests(access, t, t.commands, blank, also, opts) : untested;
    for (const check of checks) repo.security.push(await runSecurityCheck(access, t, check, also, opts));
    repos.push(repo);
  }
  const ran = repos.filter((r) => r.outcome !== 'skipped' || r.security.length > 0);
  const passed = ran.length > 0 && ran.every((r) => r.passed && r.security.every((c) => c.passed));
  return { passed, repos, text: suiteText(repos, passed), durationMs: Date.now() - started };
}

type Also = { repoPath: string; access: RepoAccess | null }[];
type Blank = Pick<SuiteRepoResult, 'checkout' | 'home' | 'base' | 'timedOut' | 'exitCode' | 'durationMs' | 'changedFiles' | 'changedPaths' | 'security'>;

/** A repo's test command (delta when there is a commit to compare with), through the recorder. */
async function runTests(access: RepoAccess, t: SuiteTarget, commands: RepoCommands, blank: Blank, also: Also, opts: RunSuiteOptions): Promise<SuiteRepoResult> {
  const base = !opts.fullOnly && commands.deltaTestCommand.includes('{base}') ? await suiteBase(access, t) : '';
  const mode = base ? 'delta' as const : 'full' as const;
  const command = base ? commands.deltaTestCommand.split('{base}').join(base) : commands.testCommand;
  const session = checkSession(access, t.checkout, {
    site: 'suite', projectId: opts.projectId, timeoutMs: opts.settings.suiteTimeoutMs, force: opts.force, ignore: opts.settings.ignore, also,
  });

  const stale = opts.force ? null : await session.failedHere(command, []);
  if (stale) return { ...blank, command, mode, base, passed: false, timedOut: stale.timedOut, exitCode: stale.exitCode, outcome: 'unchanged', output: stale.output };
  const r = await session.run(command, []);
  const passed = r.exitCode === 0 && !r.timedOut;
  // A pass in the repo itself, with nothing uncommitted: the next delta run there compares with this commit.
  if (passed && normalizeRepoPath(t.checkout) === normalizeRepoPath(t.home)) {
    const dirty = await quiet(access, 'git status --porcelain');
    const head = dirty === '' ? await session.head() : '';
    if (SHA.test(head)) recordSuiteGreen(t.home, machineOf(access), commands.testCommand, head);
  }
  return {
    ...blank, command, mode, base, passed, timedOut: r.timedOut, exitCode: r.exitCode, outcome: r.reused ? 'reused' : 'ran',
    ...(r.reused && r.reusedFrom ? { reusedAt: r.reusedFrom } : {}),
    durationMs: Math.round(r.durationMs), changedFiles: r.changedFiles ?? null, changedPaths: r.changedPaths ?? [], output: r.output,
  };
}

/** One security command of a repo, by the suite's own rule: a pass on this code is reused, a failure on it is not run again. */
async function runSecurityCheck(access: RepoAccess, t: SuiteTarget, check: SecurityCheck, also: Also, opts: RunSuiteOptions): Promise<SuiteSecurityResult> {
  const command = t.security![check];
  const session = checkSession(access, t.checkout, {
    site: 'security', pilotId: opts.pilotId || undefined, projectId: opts.projectId, timeoutMs: opts.settings.suiteTimeoutMs, force: opts.force, ignore: opts.settings.ignore, also,
  });
  const stale = opts.force ? null : await session.failedHere(command, []);
  if (stale) return { check, command, passed: false, timedOut: stale.timedOut, exitCode: stale.exitCode, outcome: 'unchanged', durationMs: 0, output: stale.output };
  const r = await session.run(command, []);
  return {
    check, command, passed: r.exitCode === 0 && !r.timedOut, timedOut: r.timedOut, exitCode: r.exitCode, outcome: r.reused ? 'reused' : 'ran',
    ...(r.reused && r.reusedFrom ? { reusedAt: r.reusedFrom } : {}),
    durationMs: Math.round(r.durationMs), output: r.output,
  };
}
