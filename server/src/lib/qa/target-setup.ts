/**
 * A PROJECT'S QA TARGET IS FOUND, NOT TYPED.
 *
 * A target used to be a form: its address, its start command, the folder that command runs in.
 * Every one of those is written in the project's repos, so the person who picked the repos was
 * asked to read them out again. Now a cartridge of the project is asked instead (a `target`
 * request, the same delivery as author / repair / explore — lib/qa/dispatch.ts), and its answer
 * becomes the target:
 *
 *   project has repos, no target ──► ensureQaTarget ──► a connected cartridge of one of its repos?
 *        no  → waiting   (the sweep asks once one connects)
 *        yes → asking    (queued behind the cartridge's own work, like every QA request)
 *                 ├─ { target: { repo, baseUrl, startCommand } } → the target is created → done
 *                 ├─ { none: "why" }                             → none   (no app to open in a browser)
 *                 └─ the cartridge never answered                → failed (asked again by hand)
 *
 * WHO CALLS IT: the project routes, when a project is created or its repos change — and
 * sweepTargetSetups, on the QA engine's timer, for every project that has repos and no target.
 * The sweep is what makes this true of projects made by ANY code (the Goal Pilot, an import, a
 * plan sync): nothing has to remember to call in.
 *
 * WHAT AN ANSWER MAY NOT DO: name a folder that is not one of the project's repos, or an address
 * that is not on this machine. A target made with nobody looking never points a run at a
 * deployed site; a person can still set one in the target's settings.
 */
import db from '../../db.js';
import { agentIdsForRepo, getProjectCartridges, normalizeRepoPath } from '../resolve-agent.js';
import { completeRequest, dispatchRequest, failRequest, getRequest, type QaRequest } from './dispatch.js';
import { createTarget, hostOf, type QaTarget } from './store.js';
import { targetPrompt } from './prompts.js';
import { QaError } from './types.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS qa_target_setups (
    project_id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    request_id TEXT NOT NULL DEFAULT '',
    agent_id TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL DEFAULT '',
    repos TEXT NOT NULL DEFAULT '[]',   -- JSON string[]: the repos the question was about
    updated_at TEXT NOT NULL
  );
`);

export const SETUP_STATUSES = ['waiting', 'asking', 'done', 'none', 'failed'] as const;
export type SetupStatus = (typeof SETUP_STATUSES)[number];

export interface TargetSetup {
  projectId: string; status: SetupStatus; requestId: string; agentId: string; reason: string; repos: string[]; updatedAt: string;
}

const nowIso = () => new Date().toISOString();

export function getSetup(projectId: string): TargetSetup | null {
  const r = db.prepare('SELECT * FROM qa_target_setups WHERE project_id = ?').get(projectId) as Record<string, unknown> | undefined;
  if (!r) return null;
  let repos: string[] = [];
  try { repos = JSON.parse(String(r.repos)) as string[]; } catch { /* an unreadable list is an empty one */ }
  return {
    projectId: String(r.project_id), status: String(r.status) as SetupStatus, requestId: String(r.request_id), agentId: String(r.agent_id),
    reason: String(r.reason), repos, updatedAt: String(r.updated_at),
  };
}

/** Write the project's state — only when it differs, so a sweep that changes nothing writes nothing. */
function save(projectId: string, next: Pick<TargetSetup, 'status'> & Partial<TargetSetup>): TargetSetup {
  const prev = getSetup(projectId);
  const row = { requestId: '', agentId: '', reason: '', repos: [] as string[], ...next };
  if (prev && prev.status === row.status && prev.requestId === row.requestId && prev.agentId === row.agentId && prev.reason === row.reason && sameRepos(prev.repos, row.repos)) return prev;
  db.prepare(`INSERT INTO qa_target_setups (project_id, status, request_id, agent_id, reason, repos, updated_at) VALUES (?,?,?,?,?,?,?)
              ON CONFLICT(project_id) DO UPDATE SET status = excluded.status, request_id = excluded.request_id, agent_id = excluded.agent_id,
                reason = excluded.reason, repos = excluded.repos, updated_at = excluded.updated_at`)
    .run(projectId, row.status, row.requestId, row.agentId, row.reason, JSON.stringify(row.repos), nowIso());
  return getSetup(projectId)!;
}

const sameRepos = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].map(normalizeRepoPath).sort().join('\n') === [...b].map(normalizeRepoPath).sort().join('\n');

interface ProjectRow { id: string; name: string; primary_repo: string; archived_at: string }
const projectRow = (id: string) => db.prepare('SELECT id, name, primary_repo, archived_at FROM projects WHERE id = ?').get(id) as ProjectRow | undefined;
const targetIdOf = (projectId: string) =>
  (db.prepare('SELECT id FROM qa_targets WHERE project_id = ? ORDER BY created_at LIMIT 1').get(projectId) as { id: string } | undefined)?.id ?? '';

/** The project's repos, its main one first, each once. */
export function projectRepos(p: { id: string; primary_repo: string }): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const repo of [p.primary_repo, ...getProjectCartridges(p.id)]) {
    const key = normalizeRepoPath(String(repo ?? '').trim());
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(String(repo).trim().replace(/[\\/]+$/, ''));
  }
  return out;
}

/** A cartridge sitting in this repo that can be typed into (any status but offline). */
function connectedIn(repo: string): string {
  const ids = agentIdsForRepo(repo);
  if (!ids.length) return '';
  const rows = db.prepare(`SELECT id, status FROM agents WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY last_seen DESC`).all(...ids) as { id: string; status: string }[];
  return rows.find((r) => r.status !== 'offline')?.id ?? '';
}

/**
 * Make sure the project has a target or somebody has been asked for one. Safe to call any number
 * of times: a question that is still open is not asked twice, and an answer ("no browser app", a
 * failure) stands until the project's repos change or `force` says to ask again.
 */
export function ensureQaTarget(projectId: string, opts: { force?: boolean } = {}): TargetSetup | null {
  const p = projectRow(projectId);
  if (!p || p.archived_at) return null;
  if (targetIdOf(p.id)) return save(p.id, { status: 'done' });

  const repos = projectRepos(p);
  if (!repos.length) return save(p.id, { status: 'waiting', reason: 'the project has no repo yet — pick its repos and NeonCore finds the app' });

  const prev = getSetup(p.id);
  if (prev?.status === 'asking') {
    const open = getRequest(prev.requestId);
    if (open?.status === 'pending') {
      if (sameRepos(prev.repos, repos)) return prev;
      // The question was about other repos: it is withdrawn, and asked again about these.
      db.prepare(`UPDATE qa_requests SET status = 'superseded', completed_at = ? WHERE id = ? AND status = 'pending'`).run(nowIso(), open.id);
    }
  } else if (prev && (prev.status === 'none' || prev.status === 'failed') && !opts.force && sameRepos(prev.repos, repos)) {
    return prev;
  }

  let agentId = '';
  for (const repo of repos) { agentId = connectedIn(repo); if (agentId) break; }
  if (!agentId) return save(p.id, { status: 'waiting', repos, reason: 'no connected cartridge in any of its repos — NeonCore asks as soon as one is open' });

  const req = dispatchRequest({
    runId: '', kind: 'target', agentId, context: { projectId: p.id, repos },
    prompt: (requestId) => targetPrompt(requestId, { name: p.name, repos, mainRepo: repos.find((r) => normalizeRepoPath(r) === normalizeRepoPath(p.primary_repo)) ?? '' }),
  });
  if (req.status === 'failed') return save(p.id, { status: 'failed', requestId: req.id, agentId, repos, reason: req.error });
  return save(p.id, { status: 'asking', requestId: req.id, agentId, repos });
}

/** One pass over every live project without a target: ask, ask again when a cartridge has connected, pick up new repos. */
export function sweepTargetSetups(): void {
  const projects = db.prepare(`SELECT id FROM projects WHERE archived_at = '' AND id NOT IN (SELECT project_id FROM qa_targets)`).all() as { id: string }[];
  for (const { id } of projects) {
    try { ensureQaTarget(id); } catch (err) { console.error(`[qa] finding the target of project ${id} failed:`, err); }
  }
}

// ── the cartridge's answer ──────────────────────────────────────────────────────────────

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/;

/** The answer to a `target` request. Invalid → QaError, and the request stays open so it can be sent again. */
export function submitTargetAnswer(req: QaRequest, raw: unknown): { message: string; target: QaTarget | null } {
  const projectId = String(req.context.projectId ?? '');
  const p = projectRow(projectId);
  if (!p) {
    failRequest(req.id, 'the project was deleted');
    throw new QaError('the project for this request is gone', 410);
  }
  const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const repos = projectRepos(p);

  // Somebody made the target while the cartridge was reading: theirs stands.
  if (targetIdOf(p.id)) {
    completeRequest(req.id, body);
    save(p.id, { status: 'done' });
    return { message: `${p.name} already has a QA target — nothing was changed.`, target: null };
  }

  const t = body.target && typeof body.target === 'object' ? body.target as Record<string, unknown> : null;
  const none = typeof body.none === 'string' ? body.none.trim() : '';
  if (!t) {
    if (!none) throw new QaError('the answer needs "target": { "repo", "baseUrl", "startCommand" } — or "none": "<why there is nothing to open in a browser>"');
    completeRequest(req.id, body);
    save(p.id, { status: 'none', requestId: req.id, agentId: req.agentId, repos, reason: none.slice(0, 500) });
    return { message: `Recorded: ${p.name} has no browser app to test.`, target: null };
  }

  const asked = normalizeRepoPath(String(t.repo ?? '').trim());
  const repo = asked ? repos.find((r) => normalizeRepoPath(r) === asked) : undefined;
  if (!repo) throw new QaError(`"${String(t.repo ?? '')}" is not one of this project's repos (${repos.join(', ')}) — "repo" is the one the start command runs in`);

  const baseUrl = String(t.baseUrl ?? '').trim();
  hostOf(baseUrl);
  if (!LOOPBACK.test(new URL(baseUrl).hostname.toLowerCase())) {
    throw new QaError(`${baseUrl} is not on this machine — "baseUrl" is where the app answers when it is started here (http://localhost:<port>). NeonCore does not point an automatic target at a deployed site`);
  }

  const startCommand = String(t.startCommand ?? '').trim();
  if (!startCommand) throw new QaError('the answer needs the start command: the one line that brings the app up from the repo\'s folder');
  if (/[\r\n]/.test(startCommand)) throw new QaError('the start command is one line — join the steps with && or name a script');

  const target = createTarget({
    projectId: p.id,
    name: String(t.name ?? '').trim().slice(0, 120) || p.name,
    baseUrl, startCommand, startDir: repo,
    startWaitSec: t.startWaitSec === undefined || t.startWaitSec === null ? 60 : t.startWaitSec,
    agentId: connectedIn(repo) || req.agentId,
  });
  completeRequest(req.id, body);
  save(p.id, { status: 'done', requestId: req.id, agentId: req.agentId, repos, reason: String(t.reason ?? '').trim().slice(0, 500) });
  return { message: `QA target "${target.name}" created for ${p.name}: ${target.baseUrl}, started with \`${target.startCommand}\` in ${repo}.`, target };
}

/** A `target` request that ended with no answer (silence, budget, delivery). Not retried on a timer. */
export function targetRequestFailed(req: QaRequest): void {
  const projectId = String(req.context.projectId ?? '');
  const setup = getSetup(projectId);
  if (!setup || setup.requestId !== req.id || setup.status !== 'asking') return;
  save(projectId, { ...setup, status: 'failed', reason: req.error });
}

// ── what the QA section shows ───────────────────────────────────────────────────────────

export interface TargetSetupRow {
  projectId: string; projectName: string; status: SetupStatus; reason: string; targetId: string; agentId: string;
  /** Asking, and the question has not reached the cartridge yet: it is busy with its own work. */
  queued: boolean; updatedAt: string;
}

/** Every live project, and where its target stands. */
export function listSetups(): TargetSetupRow[] {
  const projects = db.prepare(`SELECT id, name FROM projects WHERE archived_at = '' ORDER BY name COLLATE NOCASE`).all() as { id: string; name: string }[];
  return projects.map((p) => {
    const targetId = targetIdOf(p.id);
    const s = getSetup(p.id);
    if (targetId) return { projectId: p.id, projectName: p.name, status: 'done' as const, reason: '', targetId, agentId: s?.agentId ?? '', queued: false, updatedAt: s?.updatedAt ?? '' };
    // A row that says done with no target: the target was deleted since. It is looked for again.
    const status = !s || s.status === 'done' ? 'waiting' as const : s.status;
    return {
      projectId: p.id, projectName: p.name, status, reason: !s || s.status === 'done' ? 'not looked at yet' : s.reason, targetId: '', agentId: s?.agentId ?? '',
      queued: status === 'asking' && getRequest(s!.requestId)?.queued === true, updatedAt: s?.updatedAt ?? '',
    };
  });
}

/** "Ask again" from the QA section: one project, or every project without a target. */
export function askForTargets(projectId?: string): TargetSetupRow[] {
  if (projectId) {
    if (!projectRow(projectId)) throw new QaError('project not found', 404);
    ensureQaTarget(projectId, { force: true });
  } else {
    for (const row of listSetups()) if (!row.targetId) ensureQaTarget(row.projectId, { force: true });
  }
  return listSetups();
}
