/**
 * A SOURCE FROM A BOARD LINK — paste the address of a Jira board and get the site and its projects,
 * instead of typing them.
 *
 * The link alone gives the site, the board number and (usually) one project. With the board number
 * and the source's login, Jira is asked for the board's name and every project on it. When Jira is
 * not asked or does not answer — no board in the link, the login's variables not set, a refusal —
 * what the link said is still returned, with a note saying why the rest is missing: a form that is
 * half filled and says so beats an error.
 *
 * The login is ENV NAMES here too (lib/triage/jira.ts): names in, values read at call time, and
 * nothing returned carries one.
 */
import { JiraClient } from './jira.js';
import { TriageError } from './types.js';

export interface BoardLink { jiraBaseUrl: string; boardId: number | null; projectKey: string }
export interface BoardLookup {
  jiraBaseUrl: string; boardId: number | null; boardName: string; projects: string[];
  /** True when the projects were read from Jira; false when they are only what the link named. */
  fromJira: boolean; note: string;
}

const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
const KEY = '([A-Za-z][A-Za-z0-9_]*)';
const NOT_A_BOARD = 'That is not a link to a Jira board. Open the board in Jira and copy the address from the browser.';

/** The site, board number and project a Jira address names. Throws (400) for anything that is not one. */
export function parseBoardUrl(input: string): BoardLink {
  let u: URL;
  try { u = new URL(String(input ?? '').trim()); } catch { throw new TriageError(NOT_A_BOARD); }
  if (!/^https?:$/.test(u.protocol)) throw new TriageError(NOT_A_BOARD);
  const path = u.pathname.replace(/\/+$/, '');
  const link = (prefix: string, boardId: number | null, key: string): BoardLink =>
    ({ jiraBaseUrl: `${u.origin}${prefix}`, boardId, projectKey: key.toUpperCase() });
  let m: RegExpMatchArray | null;

  // The classic board, and every board on Data Center (which may live under a context path).
  if ((m = path.match(/^(.*)\/secure\/RapidBoard\.jspa$/i))) {
    const id = Number(u.searchParams.get('rapidView'));
    if (!Number.isInteger(id) || id <= 0) throw new TriageError(NOT_A_BOARD);
    const key = u.searchParams.get('projectKey') ?? '';
    return link(m[1], id, new RegExp(`^${KEY}$`).test(key) ? key : '');
  }
  // Jira Cloud: /jira/software[/c]/projects/KEY/boards/12[/backlog…], and a project's other pages.
  if ((m = path.match(new RegExp(`^/jira/(?:software|core|servicedesk)/(?:c/)?projects/${KEY}(?:/boards/(\\d+))?(?:/|$)`)))) {
    return link('', m[2] ? Number(m[2]) : null, m[1]);
  }
  // A board that belongs to a person, not a project.
  if ((m = path.match(/^\/jira\/people\/[^/]+\/boards\/(\d+)(?:\/|$)/))) return link('', Number(m[1]), '');
  if ((m = path.match(new RegExp(`^(.*)/browse/${KEY}-\\d+$`)))) return link(m[1], null, m[2]);
  if ((m = path.match(new RegExp(`^(.*)/projects/${KEY}(?:/|$)`)))) return link(m[1], null, m[2]);
  throw new TriageError(NOT_A_BOARD);
}

type BoardJira = Pick<JiraClient, 'board' | 'boardProjects'>;
let jiraFor: (s: { jiraBaseUrl: string; authEnv: { email: string; token: string } }) => BoardJira = (s) => new JiraClient(s);
export function setBoardJira(f: typeof jiraFor | null): void { jiraFor = f ?? ((s) => new JiraClient(s)); }

export async function lookupBoard(url: unknown, authEnvIn?: unknown): Promise<BoardLookup> {
  const link = parseBoardUrl(String(url ?? ''));
  const a = (authEnvIn ?? {}) as Record<string, unknown>;
  const authEnv = { email: String(a.email ?? '').trim() || 'JIRA_EMAIL', token: String(a.token ?? '').trim() || 'JIRA_API_TOKEN' };
  for (const n of [authEnv.email, authEnv.token]) if (!ENV_NAME.test(n)) throw new TriageError('authEnv must name ENVIRONMENT VARIABLES (like JIRA_EMAIL), never the values');

  const fromLink: BoardLookup = {
    jiraBaseUrl: link.jiraBaseUrl, boardId: link.boardId, boardName: '', projects: link.projectKey ? [link.projectKey] : [], fromJira: false, note: '',
  };
  if (link.boardId === null) return { ...fromLink, note: 'This link names a project, not a numbered board, so only that project was filled in.' };
  // Said here, before any request: the commonest reason, and the one the person can fix.
  if (!process.env[authEnv.email] || !process.env[authEnv.token]) {
    return { ...fromLink, note: `The board was not read from Jira: ${authEnv.email} and ${authEnv.token} are not set where NeonCore runs. Only what the link names was filled in.` };
  }
  try {
    const jira = jiraFor({ jiraBaseUrl: link.jiraBaseUrl, authEnv });
    const board = await jira.board(link.boardId);
    const onBoard = await jira.boardProjects(link.boardId);
    const projects = onBoard.length > 0 ? onBoard : board.projectKey ? [board.projectKey] : fromLink.projects;
    return { ...fromLink, boardName: board.name, projects: [...new Set(projects.map((p) => p.toUpperCase()))], fromJira: true };
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return { ...fromLink, note: `The board was not read from Jira (${why.slice(0, 200)}). Only what the link names was filled in.` };
  }
}
