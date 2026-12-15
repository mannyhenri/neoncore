/**
 * BUG TRIAGE — connecting a source by pasting a Jira board link.
 *
 * Two sets, both iterated:
 *   LINKS     every shape a board (or project) address takes in Jira Cloud and Data Center → the
 *             site, the board number and the project the link itself names;
 *   OUTCOMES  what the lookup answers: the board read from Jira, a link with no board in it,
 *             credentials that are not set, a Jira that refuses, and a link that is not Jira's.
 * The login stays ENV NAMES: the lookup takes names, reads the values at call time, and nothing it
 * answers contains one.
 */
import './helpers/isolated-db.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import type { Server } from 'node:http';
import { installStubIO } from './helpers/stub-io.ts';
import triageRouter from '../src/routes/triage.ts';
import { parseBoardUrl } from '../src/lib/triage/board.ts';

installStubIO();

const LINKS: [string, string, { jiraBaseUrl: string; boardId: number | null; projectKey: string }][] = [
  ['team-managed board', 'https://acme.atlassian.net/jira/software/projects/WEB/boards/12', { jiraBaseUrl: 'https://acme.atlassian.net', boardId: 12, projectKey: 'WEB' }],
  ['company-managed board', 'https://acme.atlassian.net/jira/software/c/projects/WEB/boards/34', { jiraBaseUrl: 'https://acme.atlassian.net', boardId: 34, projectKey: 'WEB' }],
  ['a board\'s backlog, with a query', 'https://acme.atlassian.net/jira/software/c/projects/web/boards/34/backlog?selectedIssue=WEB-9', { jiraBaseUrl: 'https://acme.atlassian.net', boardId: 34, projectKey: 'WEB' }],
  ['a board\'s timeline', 'https://acme.atlassian.net/jira/software/projects/WEB/boards/12/timeline', { jiraBaseUrl: 'https://acme.atlassian.net', boardId: 12, projectKey: 'WEB' }],
  ['service project board', 'https://acme.atlassian.net/jira/servicedesk/projects/HELP/boards/5', { jiraBaseUrl: 'https://acme.atlassian.net', boardId: 5, projectKey: 'HELP' }],
  ['business project board (it has no number)', 'https://acme.atlassian.net/jira/core/projects/OPS/board', { jiraBaseUrl: 'https://acme.atlassian.net', boardId: null, projectKey: 'OPS' }],
  ['a person\'s board', 'https://acme.atlassian.net/jira/people/5b10a2844c20165700ede21g/boards/77', { jiraBaseUrl: 'https://acme.atlassian.net', boardId: 77, projectKey: '' }],
  ['classic board', 'https://acme.atlassian.net/secure/RapidBoard.jspa?rapidView=8&projectKey=WEB&view=planning', { jiraBaseUrl: 'https://acme.atlassian.net', boardId: 8, projectKey: 'WEB' }],
  ['classic board, no project', 'https://acme.atlassian.net/secure/RapidBoard.jspa?rapidView=8', { jiraBaseUrl: 'https://acme.atlassian.net', boardId: 8, projectKey: '' }],
  ['Data Center under a context path', 'https://tools.acme.com/jira/secure/RapidBoard.jspa?rapidView=3', { jiraBaseUrl: 'https://tools.acme.com/jira', boardId: 3, projectKey: '' }],
  ['a project\'s issue list', 'https://acme.atlassian.net/jira/software/c/projects/WEB/issues', { jiraBaseUrl: 'https://acme.atlassian.net', boardId: null, projectKey: 'WEB' }],
  ['Data Center project page', 'https://tools.acme.com/jira/projects/WEB/summary', { jiraBaseUrl: 'https://tools.acme.com/jira', boardId: null, projectKey: 'WEB' }],
  ['an issue', 'https://acme.atlassian.net/browse/WEB-41', { jiraBaseUrl: 'https://acme.atlassian.net', boardId: null, projectKey: 'WEB' }],
  ['surrounding spaces', '  https://acme.atlassian.net/jira/software/projects/WEB/boards/12  ', { jiraBaseUrl: 'https://acme.atlassian.net', boardId: 12, projectKey: 'WEB' }],
];
const NOT_LINKS = ['', 'WEB board', 'ftp://acme.atlassian.net/jira/software/projects/WEB/boards/12', 'https://acme.atlassian.net/', 'https://acme.atlassian.net/jira/dashboards/10000',
  'https://acme.atlassian.net/secure/RapidBoard.jspa', 'https://github.com/acme/web/pull/3'];

test(`every shape of board link (${LINKS.length}) gives its site, board and project`, () => {
  const wrong: string[] = [];
  for (const [what, url, want] of LINKS) {
    try { assert.deepEqual(parseBoardUrl(url), want); } catch (err) { wrong.push(`${what}: ${err instanceof Error ? err.message.split('\n')[0] : err}`); }
  }
  assert.deepEqual(wrong, [], `${wrong.length} of ${LINKS.length} links were read wrong`);
});

test(`what is not a Jira link (${NOT_LINKS.length}) is refused with a reason`, () => {
  const taken = NOT_LINKS.filter((url) => { try { parseBoardUrl(url); return true; } catch { return false; } });
  assert.deepEqual(taken, []);
});

// ── the lookup, over HTTP, against a fake Jira ──────────────────────────────────────────────

const seen: { url: string; auth: string }[] = [];
let jira: Server; let jiraUrl = ''; let server: Server; let base = '';
before(async () => {
  jira = http.createServer((req, res) => {
    seen.push({ url: req.url!, auth: String(req.headers.authorization ?? '') });
    const send = (status: number, o: unknown) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
    if (req.url === '/rest/agile/1.0/board/7') return send(200, { id: 7, name: 'Web bugs', type: 'kanban', location: { projectKey: 'WEB' } });
    if (req.url?.startsWith('/rest/agile/1.0/board/7/project')) {
      const second = /startAt=1\b/.test(req.url);
      return send(200, { startAt: second ? 1 : 0, maxResults: 1, isLast: second, values: [second ? { key: 'APP', name: 'App' } : { key: 'WEB', name: 'Web' }] });
    }
    if (req.url === '/rest/agile/1.0/board/9') return send(200, { id: 9, name: 'Mine', type: 'scrum', location: { projectKey: 'OPS' } });
    if (req.url?.startsWith('/rest/agile/1.0/board/9/project')) return send(200, { isLast: true, values: [] });
    if (req.url?.startsWith('/rest/agile/1.0/board/401')) return send(401, { message: 'Client must be authenticated' });
    send(404, { errorMessages: ['Board does not exist'] });
  });
  await new Promise<void>((r) => jira.listen(0, '127.0.0.1', () => r()));
  jiraUrl = `http://127.0.0.1:${(jira.address() as { port: number }).port}`;
  const app = express();
  app.use(express.json());
  app.use('/api/triage', triageRouter);
  base = await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`)); });
  process.env.BL_EMAIL = 'bot@acme.com'; process.env.BL_TOKEN = 'secret-token-456';
});
after(() => { server.close(); jira.close(); });

const AUTH = { email: 'BL_EMAIL', token: 'BL_TOKEN' };
async function lookup(body: unknown) {
  const res = await fetch(`${base}/api/triage/board-lookup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, json: JSON.parse(text) as Record<string, any>, text };
}
const board = (n: number, extra = '') => `${jiraUrl}/secure/RapidBoard.jspa?rapidView=${n}${extra}`;

test('every outcome of the lookup', async (t) => {
  await t.test('a board Jira knows: its name and ALL its projects, read with the login the names point at', async () => {
    seen.length = 0;
    const r = await lookup({ url: board(7), authEnv: AUTH });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { jiraBaseUrl: jiraUrl, boardId: 7, boardName: 'Web bugs', projects: ['WEB', 'APP'], fromJira: true, note: '' });
    assert.ok(seen.length >= 3, 'the projects were not read to the last page');
    for (const s of seen) assert.equal(s.auth, `Basic ${Buffer.from('bot@acme.com:secret-token-456').toString('base64')}`);
    assert.ok(!r.text.includes('secret-token-456') && !r.text.includes('bot@acme.com'), 'the answer carries a credential');
  });

  await t.test('a board with no project list falls back to the project it lives in', async () => {
    const r = await lookup({ url: board(9), authEnv: AUTH });
    assert.deepEqual([r.json.projects, r.json.fromJira, r.json.boardName], [['OPS'], true, 'Mine']);
  });

  await t.test('a link with no board in it: answered from the link, Jira is not called', async () => {
    seen.length = 0;
    const r = await lookup({ url: `${jiraUrl}/browse/WEB-3`, authEnv: AUTH });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.json.jiraBaseUrl, r.json.boardId, r.json.projects, r.json.fromJira], [jiraUrl, null, ['WEB'], false]);
    assert.ok(r.json.note, 'it does not say why the board was not read');
    assert.equal(seen.length, 0);
  });

  await t.test('credentials not set: the link still fills the form, and the note names the variables', async () => {
    seen.length = 0;
    const r = await lookup({ url: board(7, '&projectKey=web'), authEnv: { email: 'BL_UNSET_EMAIL', token: 'BL_UNSET_TOKEN' } });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.json.jiraBaseUrl, r.json.boardId, r.json.projects, r.json.fromJira], [jiraUrl, 7, ['WEB'], false]);
    assert.match(r.json.note, /BL_UNSET_EMAIL/);
    assert.equal(seen.length, 0);
  });

  await t.test('the default names are JIRA_EMAIL and JIRA_API_TOKEN', async () => {
    const before = [process.env.JIRA_EMAIL, process.env.JIRA_API_TOKEN];
    delete process.env.JIRA_EMAIL; delete process.env.JIRA_API_TOKEN;
    try { assert.match((await lookup({ url: board(7) })).json.note, /JIRA_EMAIL.*JIRA_API_TOKEN/); }
    finally { if (before[0] !== undefined) process.env.JIRA_EMAIL = before[0]; if (before[1] !== undefined) process.env.JIRA_API_TOKEN = before[1]; }
  });

  for (const [n, status] of [[401, '401'], [55, '404']] as const) {
    await t.test(`Jira answers ${status}: the link still fills the form, and the note says what Jira said`, async () => {
      const r = await lookup({ url: board(n, '&projectKey=WEB'), authEnv: AUTH });
      assert.equal(r.status, 200, r.text);
      assert.deepEqual([r.json.boardId, r.json.projects, r.json.fromJira], [n, ['WEB'], false]);
      assert.match(r.json.note, new RegExp(status));
    });
  }

  await t.test('a Jira that cannot be reached is a note, not a crash', async () => {
    const r = await lookup({ url: 'http://127.0.0.1:1/secure/RapidBoard.jspa?rapidView=7', authEnv: AUTH });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.fromJira, false);
    assert.ok(r.json.note);
  });

  await t.test('not a Jira link → 400 with a reason; a login given as values → 400', async () => {
    for (const url of NOT_LINKS) {
      const r = await lookup({ url, authEnv: AUTH });
      assert.equal(r.status, 400, `${url} → ${r.status}`);
      assert.ok(r.json.error);
    }
    const r = await lookup({ url: board(7), authEnv: { email: 'me@acme.com', token: 'ATATT3xFfGF0' } });
    assert.equal(r.status, 400);
  });
});
