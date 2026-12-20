/**
 * A BOARD LINK IS THE WHOLE SETUP — paste a Jira board's address and the source exists.
 *
 * The link (and Jira, when it answers) gives the site and its projects (board.ts). Everything else
 * a source needs is worked out here, not typed:
 *   - the login is the default NAMES, JIRA_EMAIL and JIRA_API_TOKEN (names only, as everywhere);
 *   - each Jira project's repository is the NeonCore project it resembles (`repoForJiraProject`);
 *   - the triage cartridge is one connected in a mapped repo — looked for again whenever a bug
 *     needs it (`triageCartridgeOf`), so a cartridge opened later is used without a re-save;
 *   - the rest are the source's defaults.
 * A second board of a site joins that site's source; it only ever ADDS — what a person has set on
 * the source stands. What could not be worked out is said in `notes`, by name, and can be set in
 * Source settings.
 */
import path from 'node:path';
import db from '../../db.js';
import { agentIdsForRepo, getProjectCartridges, normalizeRepoPath } from '../resolve-agent.js';
import { lookupBoard } from './board.js';
import { createSource, listSources, updateSource } from './store.js';
import { TriageError, type TriageSource } from './types.js';

export interface BoardConnect { source: TriageSource; created: boolean; /** Jira projects this link added. */ added: string[]; notes: string[] }

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const words = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(Boolean);
const initials = (s: string) => words(s).map((w) => w[0]).join('').toLowerCase();
/** Words a board's name carries that say nothing about whose board it is. */
const BOARD_NOISE = new Set(['board', 'boards', 'bug', 'bugs', 'kanban', 'scrum', 'team', 'jira', 'the']);

/** Every repo of every live NeonCore project, under the names it can be recognised by. */
function candidates(): { name: string; repo: string; projectId: string }[] {
  const out: { name: string; repo: string; projectId: string }[] = [];
  const projects = db.prepare(`SELECT id, name, primary_repo FROM projects WHERE archived_at = '' ORDER BY created_at`).all() as { id: string; name: string; primary_repo: string }[];
  for (const p of projects) {
    const repos = [...new Map([p.primary_repo, ...getProjectCartridges(p.id)].map((r) => String(r ?? '').trim().replace(/[\\/]+$/, '')).filter(Boolean)
      .map((r) => [normalizeRepoPath(r), r])).values()];
    if (!repos.length) continue;
    out.push({ name: p.name, repo: repos[0], projectId: p.id });
    for (const r of repos) out.push({ name: path.basename(r), repo: r, projectId: p.id });
  }
  return out;
}

/**
 * The repository a Jira project's code lives in, or '' when NeonCore's projects do not say.
 * Strongest first: the key IS a project's or repo folder's name; the key is its initials, or the
 * board is named after it; the key starts it. A tie between two repos is no answer — a bug fixed
 * in the wrong repo is worse than a mapping left for a person. With a single NeonCore project
 * there is nothing to choose between.
 */
export function repoForJiraProject(projectKey: string, boardName = ''): string {
  const key = norm(projectKey);
  const board = norm(words(boardName).filter((w) => !BOARD_NOISE.has(w.toLowerCase())).join(''));
  const all = candidates();
  let best = 0; let repos = new Set<string>();
  for (const c of all) {
    const name = norm(c.name);
    const score = !key || !name ? 0
      : name === key ? 4
      : (key.length >= 2 && words(c.name).length >= 2 && initials(c.name) === key) || (board && board === name) ? 3
      : key.length >= 3 && name.startsWith(key) ? 2
      : 0;
    if (score > best) { best = score; repos = new Set([c.repo]); } else if (score && score === best) repos.add(c.repo);
  }
  if (best && repos.size === 1) return [...repos][0];
  if (best) return '';
  const projects = new Set(all.map((c) => c.projectId));
  return projects.size === 1 ? all[0].repo : '';
}

/** A cartridge sitting in this repo that can be asked (any status but offline). */
function connectedIn(repo: string): string {
  const ids = agentIdsForRepo(repo);
  if (!ids.length) return '';
  const rows = db.prepare(`SELECT id, status FROM agents WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY last_seen DESC`).all(...ids) as { id: string; status: string }[];
  return rows.find((r) => r.status !== 'offline')?.id ?? '';
}

/** A Jira label that sends a bug to a repository: the repo's folder name. */
export interface RepoLabel { label: string; repo: string; project: string }

/** Every label that works — one per repo of every live NeonCore project. */
export function repoLabels(): RepoLabel[] {
  const names = new Map(db.prepare(`SELECT id, name FROM projects`).all().map((p) => [(p as { id: string }).id, (p as { name: string }).name]));
  const seen = new Set<string>();
  const out: RepoLabel[] = [];
  for (const c of candidates()) {
    if (c.name !== path.basename(c.repo) || seen.has(normalizeRepoPath(c.repo))) continue;
    seen.add(normalizeRepoPath(c.repo));
    out.push({ label: c.name, repo: c.repo, project: names.get(c.projectId) ?? '' });
  }
  return out;
}

/**
 * The repositories a bug's Jira labels name. A label is a repo's folder name, or a project's name
 * (its first repo) — any case or punctuation, with or without `repo:` / `repo-` in front. A label that is
 * some repo's folder name means that repo only. Every other label says nothing.
 */
export function reposOfLabels(labels: readonly string[]): string[] {
  const all = candidates();
  const repos = new Map<string, string>();
  for (const raw of labels) {
    const label = norm(String(raw).replace(/^\s*repo\s*[:=_-]/i, ''));
    if (!label) continue;
    const named = all.filter((c) => norm(c.name) === label);
    const folders = named.filter((c) => c.name === path.basename(c.repo));
    for (const c of folders.length ? folders : named) repos.set(normalizeRepoPath(c.repo), c.repo);
  }
  return [...repos.values()];
}

/** Who triages a bug: the cartridge set on the source, else one connected in the bug's repo, else in the Jira project's repo, else in any of the source's repos. */
export function triageCartridgeOf(source: Pick<TriageSource, 'triageAgentId' | 'repoFor'>, projectKey: string, bugRepo = ''): string {
  if (source.triageAgentId) return source.triageAgentId;
  const own = source.repoFor[projectKey.toUpperCase()];
  for (const repo of [...(bugRepo ? [bugRepo] : []), ...(own ? [own] : []), ...Object.values(source.repoFor)]) { const id = connectedIn(repo); if (id) return id; }
  return '';
}

const sameSite = (a: string, b: string) => a.replace(/\/+$/, '').toLowerCase() === b.replace(/\/+$/, '').toLowerCase();

export async function connectBoard(url: unknown): Promise<BoardConnect> {
  const b = await lookupBoard(url);
  if (b.projects.length === 0) {
    throw new TriageError(`This link does not say which Jira project to watch. ${b.note || 'Paste the address of a board that belongs to a project.'}`);
  }
  const notes = b.note ? [b.note] : [];
  const existing = listSources().find((s) => sameSite(s.jiraBaseUrl, b.jiraBaseUrl));
  const added = b.projects.filter((p) => !existing?.projects.includes(p));

  const repoFor: Record<string, string> = { ...(existing?.repoFor ?? {}) };
  for (const key of b.projects) {
    if (repoFor[key]) continue;
    const repo = repoForJiraProject(key, b.boardName);
    if (repo) repoFor[key] = repo;
    else notes.push(`No repository was matched to Jira project ${key} — none of NeonCore's projects resembles it. Label each bug in Jira with its repository's name (${repoLabels().map((l) => l.label).join(', ') || 'no project has a repository yet'}), or set one repository for the whole project in Source settings.`);
  }

  const body = { projects: [...(existing?.projects ?? []), ...added], repoFor };
  let source = existing
    ? updateSource(existing.id, body)
    : createSource({ ...body, name: b.boardName || new URL(b.jiraBaseUrl).host, jiraBaseUrl: b.jiraBaseUrl, authEnv: { email: 'JIRA_EMAIL', token: 'JIRA_API_TOKEN' } });
  const cartridge = triageCartridgeOf(source, b.projects[0]);
  // A new source starts with the cartridge that is open now; with none, each bug looks again (engine.ts).
  if (cartridge && !existing) source = updateSource(source.id, { triageAgentId: cartridge });
  if (!cartridge) {
    notes.push(Object.keys(source.repoFor).length
      ? 'No cartridge is open in its repositories yet — NeonCore uses one as soon as it is; until then bugs wait for a person.'
      : 'No repository is mapped: each bug goes to the repository its Jira label names, and is triaged by a cartridge open there.');
  }
  return { source, created: !existing, added, notes };
}
