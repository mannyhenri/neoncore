/**
 * BUG TRIAGE — A BOARD LINK IS THE WHOLE SETUP.
 *
 * REQUESTED: "for adding a jira board it should be JUST adding a url link....and neoncore does the rest."
 *
 * Two sets, both iterated:
 *   OUTCOMES  what POST /api/triage/sources/from-board {url} does with a link and nothing else: a
 *             new source, a second board of a site joined to that site's source, the same board
 *             again, a link Jira could not be asked about, and the links nothing can be made from;
 *   MATCHES   how a Jira project finds its repository among NeonCore's projects, with no typing.
 * The login stays ENV NAMES: the default names are saved, the values are never in an answer.
 */
import './helpers/isolated-db.ts';
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import { setBoardJira } from '../src/lib/triage/board.ts';
import { listSources } from '../src/lib/triage/store.ts';
import { repoForJiraProject, triageCartridgeOf } from '../src/lib/triage/connect.ts';
import { setProjectCartridges } from '../src/lib/resolve-agent.ts';
import triageRouter from '../src/routes/triage.ts';

installStubIO();
const ISO = () => new Date().toISOString();
const SITE = 'https://acme.atlassian.net';
const BOARDS: Record<number, { name: string; projectKey: string; projects: string[] }> = {
  12: { name: 'Web board', projectKey: 'WEB', projects: ['WEB', 'APP'] },
  13: { name: 'Billing', projectKey: 'BILL', projects: ['BILL'] },
};
const asked: number[] = [];
setBoardJira(() => ({
  board: async (id: number) => { asked.push(id); const b = BOARDS[id]; if (!b) throw new Error('Jira answered 404'); return { id, name: b.name, projectKey: b.projectKey }; },
  boardProjects: async (id: number) => BOARDS[id]?.projects ?? [],
}) as never);

let n = 0;
function project(name: string, repos: string[], archived = false): string {
  const id = `proj-${++n}`;
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, archived_at, created_at, updated_at) VALUES (?,NULL,?,'',?,'#fff',?,?,?)`)
    .run(id, name, repos[0] ?? '', archived ? ISO() : '', ISO(), ISO());
  setProjectCartridges(id, repos);
  return id;
}
function cartridge(repo: string, status = 'idle'): string {
  const id = `cart-${++n}`;
  db.prepare(`INSERT INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, agent_type) VALUES (?,?, 'box', ?, ?, ?, ?, 'claude')`)
    .run(id, `box/${id}`, repo, repo.split('/').pop(), status, ISO());
  return id;
}

const app = express();
app.use(express.json());
app.use('/api/triage', triageRouter);
const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => { server.close(); setBoardJira(null); });
async function connect(url: unknown) {
  const res = await fetch(`${base}/api/triage/sources/from-board`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) });
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text) as Record<string, any>, text };
}
const link = (key: string, board: number) => `${SITE}/jira/software/c/projects/${key}/boards/${board}`;

const ENV = ['JIRA_EMAIL', 'JIRA_API_TOKEN'] as const;
const saved = ENV.map((k) => process.env[k]);
const login = (on: boolean) => { for (const k of ENV) { if (on) process.env[k] = k === 'JIRA_EMAIL' ? 'bot@acme.com' : 'secret-token-789'; else delete process.env[k]; } };
after(() => ENV.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; }));

beforeEach(() => {
  asked.length = 0;
  login(true);
  db.prepare('DELETE FROM triage_sources').run();
  db.prepare('DELETE FROM projects').run();
  db.prepare('DELETE FROM agents').run();
});

// ── OUTCOMES ────────────────────────────────────────────────────────────────────────────

test('a board link and nothing else makes a working source', async () => {
  project('Web', ['/code/web']); project('App', ['/code/app']);
  const cart = cartridge('/code/web');
  const r = await connect(link('WEB', 12));
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.created, true);
  assert.deepEqual(r.body.added, ['WEB', 'APP']);
  const s = r.body.source;
  assert.deepEqual(
    [s.name, s.jiraBaseUrl, s.projects, s.issueTypes, s.authEnv, s.repoFor, s.triageAgentId, s.enabled],
    ['Web board', SITE, ['WEB', 'APP'], ['Bug'], { email: 'JIRA_EMAIL', token: 'JIRA_API_TOKEN' }, { WEB: '/code/web', APP: '/code/app' }, cart, true],
  );
  assert.deepEqual(listSources().map((x) => x.id), [s.id]);
  assert.deepEqual(r.body.notes, [], 'nothing is left for a person to do, so nothing is said');
  assert.ok(!r.text.includes('secret-token-789') && !r.text.includes('bot@acme.com'), 'the answer carries a credential');
});

test('a second board of the same site joins that site\'s source; the same board again adds nothing', async () => {
  project('Web', ['/code/web']); project('App', ['/code/app']); project('Billing', ['/code/billing']);
  const first = await connect(link('WEB', 12));
  const second = await connect(`${SITE}/secure/RapidBoard.jspa?rapidView=13`);
  assert.equal(second.status, 200, second.text);
  assert.deepEqual([second.body.created, second.body.added, second.body.source.id], [false, ['BILL'], first.body.source.id]);
  assert.deepEqual(second.body.source.projects, ['WEB', 'APP', 'BILL']);
  assert.deepEqual(second.body.source.repoFor, { WEB: '/code/web', APP: '/code/app', BILL: '/code/billing' });
  assert.equal(second.body.source.name, 'Web board', 'the source keeps its name');
  const again = await connect(link('WEB', 12));
  assert.deepEqual([again.body.created, again.body.added], [false, []]);
  assert.equal(listSources().length, 1);
});

test('joining a source never undoes what a person set on it', async () => {
  project('Web', ['/code/web']); project('Billing', ['/code/billing']);
  const first = await connect(link('WEB', 12));
  const id = first.body.source.id;
  await fetch(`${base}/api/triage/sources/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repoFor: { WEB: '/code/web-fork' }, triageAgentId: 'picked-by-hand', reporters: 'external' }) });
  const second = await connect(link('BILL', 13));
  assert.deepEqual(
    [second.body.source.repoFor, second.body.source.triageAgentId, second.body.source.reporters],
    [{ WEB: '/code/web-fork', BILL: '/code/billing' }, 'picked-by-hand', 'external'],
  );
});

const UNREAD: [string, () => void, string, RegExp][] = [
  ['the login is not set where NeonCore runs', () => login(false), link('WEB', 12), /JIRA_EMAIL.*JIRA_API_TOKEN/],
  ['Jira refuses the board', () => undefined, link('WEB', 99), /404/],
  ['the link names a project, not a numbered board', () => undefined, `${SITE}/browse/WEB-41`, /project/i],
];
for (const [what, arrange, url, says] of UNREAD) {
  test(`${what}: the source is still made from what the link names, and the answer says what is missing`, async () => {
    project('Web', ['/code/web']);
    arrange();
    const r = await connect(url);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.body.created, r.body.source.jiraBaseUrl, r.body.source.projects, r.body.source.repoFor], [true, SITE, ['WEB'], { WEB: '/code/web' }]);
    assert.equal(r.body.source.name, 'acme.atlassian.net', 'with no board name, the site names the source');
    assert.ok(r.body.notes.some((x: string) => says.test(x)), `notes do not say why: ${JSON.stringify(r.body.notes)}`);
  });
}

const NOTHING: [string, () => void, string][] = [
  ['not a link', () => undefined, 'web board'],
  ['empty', () => undefined, ''],
  ['another site\'s address', () => undefined, 'https://github.com/acme/web/pull/3'],
  ['a board with no project in the link, and Jira not asked', () => login(false), `${SITE}/jira/people/5b10a2844c20165700ede21g/boards/77`],
];
test(`a link nothing can be made from (${NOTHING.length}) is refused with a reason and makes no source`, async () => {
  for (const [what, arrange, url] of NOTHING) {
    login(true); arrange();
    const r = await connect(url);
    assert.equal(r.status, 400, `${what} → ${r.status}`);
    assert.ok(r.body.error, `${what}: no reason`);
  }
  assert.equal(listSources().length, 0);
});

test('what NeonCore could not work out is said, by name', async () => {
  // No NeonCore project resembles WEB or APP, and there are two to choose from.
  project('Gridlight', ['/code/gridlight']); project('Interlag', ['/code/interlag']);
  const r = await connect(link('WEB', 12));
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.source.repoFor, {});
  assert.equal(r.body.source.triageAgentId, '');
  for (const key of ['WEB', 'APP']) assert.ok(r.body.notes.some((x: string) => x.includes(key) && /repositor/i.test(x)), `${key} is not named: ${JSON.stringify(r.body.notes)}`);
});

// ── MATCHES ─────────────────────────────────────────────────────────────────────────────

/** [what, NeonCore projects (name, repos, archived?), Jira key, board name, the repo expected ('' = none)] */
const MATCHES: [string, [string, string[], boolean?][], string, string, string][] = [
  ['the key is the project\'s name', [['Web', ['/c/web-app']], ['Other', ['/c/other']]], 'WEB', '', '/c/web-app'],
  ['the key is a repo folder\'s name', [['Storefront', ['/c/api', '/c/web']], ['Other', ['/c/other']]], 'WEB', '', '/c/web'],
  ['the key is the name\'s initials', [['Gridlight AI', ['/c/gridlight']], ['Other', ['/c/other']]], 'GA', '', '/c/gridlight'],
  ['the key is initials of a hyphenated repo', [['Storefront', ['/c/backend-interlag']], ['Other', ['/c/other']]], 'BI', '', '/c/backend-interlag'],
  ['the key starts the name', [['Interlag', ['/c/interlag']], ['Other', ['/c/other']]], 'INT', '', '/c/interlag'],
  ['the board is named after the project', [['Neoncore', ['/c/neoncore']], ['Other', ['/c/other']]], 'KAN', 'Neoncore board', '/c/neoncore'],
  ['one NeonCore project only: it is that one', [['Gridlight', ['/c/gridlight', '/c/extra']]], 'ZZZ', '', '/c/gridlight'],
  ['an archived project is not a candidate', [['Web', ['/c/web'], true], ['A', ['/c/a']], ['B', ['/c/b']]], 'WEB', '', ''],
  ['two projects fit equally: no guess', [['Web', ['/c/web-one']], ['Web', ['/c/web-two']]], 'WEB', '', ''],
  ['nothing fits and there is a choice: no guess', [['Alpha', ['/c/alpha']], ['Beta', ['/c/beta']]], 'WEB', '', ''],
  ['a short key does not match by prefix', [['Alpha', ['/c/alpha']], ['Beta', ['/c/beta']]], 'A', '', ''],
  ['no NeonCore project at all', [], 'WEB', '', ''],
];
test(`a Jira project finds its repository (${MATCHES.length} cases)`, () => {
  const wrong: string[] = [];
  for (const [what, projects, key, board, want] of MATCHES) {
    db.prepare('DELETE FROM projects').run();
    for (const [name, repos, archived] of projects) project(name, repos, archived);
    const got = repoForJiraProject(key, board);
    if (got !== want) wrong.push(`${what}: got "${got}", want "${want}"`);
  }
  assert.deepEqual(wrong, []);
});

test('the triage cartridge: the one set, else one connected in a mapped repo, found when it is needed', async () => {
  project('Web', ['/code/web']); project('App', ['/code/app']);
  const r = await connect(link('WEB', 12));
  const s = r.body.source;
  assert.equal(s.triageAgentId, '', 'no cartridge is open yet');
  assert.ok(r.body.notes.some((x: string) => /cartridge/i.test(x)), 'it does not say a cartridge has to be open');
  assert.equal(triageCartridgeOf(s, 'APP'), '');
  cartridge('/code/app', 'offline');
  assert.equal(triageCartridgeOf(s, 'APP'), '', 'an offline cartridge cannot be asked');
  const app = cartridge('/code/app');
  assert.equal(triageCartridgeOf(s, 'APP'), app, 'the cartridge opened later is used without anyone saving the source again');
  assert.equal(triageCartridgeOf(s, 'WEB'), app, 'no cartridge in its own repo: another of the source\'s repos');
  assert.equal(triageCartridgeOf({ ...s, triageAgentId: 'picked' }, 'APP'), 'picked');
});
