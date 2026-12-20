/**
 * BUG TRIAGE — A LABEL SAYS WHICH REPOSITORY (2026-12-16).
 *
 * REQUESTED: "this board is related to multiple repos so how do we automatically triage this?
 * Labels on the jira board?" … "let's build the triage with labels = repos".
 *
 * Before: one repository per Jira project (`repoFor`), nothing read a label, and a board with no
 * mapping handed every bug over with "no triage cartridge is set for this source".
 *
 * Three sets, each iterated:
 *   ROUTES  9 ways a bug finds its repository — the label is a repo's folder name (any case or
 *           punctuation, with or without `repo:`), or a project's name; other labels are ignored;
 *           a label beats the Jira project's mapping; with no repo label the mapping still works.
 *           Each is checked twice: who triages it (a cartridge open in THAT repo) and where its
 *           code is checked (in that repo's own folder).
 *   STOPS   3 bugs nothing is guessed for — no label and no mapping, labels naming two
 *           repositories, a label naming an archived project's repo. Each is handed over saying
 *           which labels would work, and nothing is asked of a cartridge.
 *   WAITS   6 things that happen after — the label is added in Jira (poll, and webhook) and the bug
 *           goes on by itself, once; one of two labels is removed; a bug handed over before this
 *           existed; a bug a PERSON handed over is left alone; a label changed after the bug has
 *           its repository moves nothing.
 *   PROJECT 9 bugs and the NeonCore project each belongs to ("make sure to capture which project
 *           should be used for it") — kept on the bug the moment its repository is known, also when
 *           no cartridge is open there or one cartridge triages the whole board; said once in its
 *           trail; served with the bug (GET /issues, GET /issues/:id). Nothing is kept for a bug
 *           whose repository is not known.
 * And the list of labels that work is served (GET /api/triage/repo-labels).
 */
import './helpers/isolated-db.ts';
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import { createSource, eventsOf, getIssue, findIssue, updateIssue, updateSettings } from '../src/lib/triage/store.ts';
import { setMessengerJira } from '../src/lib/triage/messenger.ts';
import { setTriageSender } from '../src/lib/triage/dispatch.ts';
import { setSandbox } from '../src/lib/triage/sandbox.ts';
import { applyOutcome, handOver, handleWebhook, intake, manualHandOver, pollSource, setEngineJira, triageSettled } from '../src/lib/triage/engine.ts';
import { setProjectCartridges } from '../src/lib/resolve-agent.ts';
import triageRouter from '../src/routes/triage.ts';
import type { JiraIssue } from '../src/lib/triage/jira.ts';

installStubIO();
const ISO = () => new Date().toISOString();

// ── stubs: nothing leaves the process ─────────────────────────────────────────────────────
setMessengerJira(() => ({ addComment: async () => ({ id: '1' }), addLabels: async () => null, transitionTo: async () => true, addRemoteLink: async () => null }));
const sent: { agentId: string; prompt: string }[] = [];
setTriageSender((agentId, prompt) => { sent.push({ agentId, prompt }); return { ok: true }; });
const made: { repo: string; branch: string }[] = [];   // branches started
const asked: string[] = [];                            // folders a code cartridge was looked for in
setSandbox({
  agentFor: (repo) => { asked.push(repo); return 'lr-code'; },
  folderState: async () => ({ branch: 'main', base: 'main', changed: [], untracked: [] }),
  startBranch: async (repo, branch) => { made.push({ repo, branch }); },
  leaveBranch: async () => ({ moved: true, kept: false, committed: false }),
  runCommand: async () => ({ code: 0, output: '' }),
  diff: async () => '',
  openPr: async () => 'https://github.com/acme/x/pull/1',
  prState: async () => ({ state: 'OPEN' as const, reviewDecision: '', mergeCommit: '', reviewComments: [] }),
  isReleased: async () => false,
});
let jiraIssues: JiraIssue[] = [];
setEngineJira(() => ({
  search: async () => jiraIssues,
  getIssue: async (key) => jiraIssues.find((j) => j.key === key)!,
  comments: async () => [],
  myself: async () => ({ accountId: 'svc', displayName: 'NeonCore' }),
  createIssue: async () => ({ key: 'GRD-999' }),
  addRemoteLink: async () => null,
}));

// ── NeonCore's projects, their repos, and a cartridge open in each ────────────────────────
const WORK = '/tmp/lr/gridlight-work'; const GRID = '/tmp/lr/gridlight'; const LIC = '/tmp/lr/license-server'; const OLD = '/tmp/lr/old-thing';
let n = 0;
function project(name: string, repos: string[], archived = false) {
  const id = `lr-proj-${++n}`;
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, archived_at, created_at, updated_at) VALUES (?,NULL,?,'',?,'#fff',?,?,?)`)
    .run(id, name, repos[0], archived ? ISO() : '', ISO(), ISO());
  setProjectCartridges(id, repos);
}
project('Gridlight Work', [WORK]);
project('Gridlight AI', [GRID, LIC]);
project('Old Thing', [OLD], true);
const CART: Record<string, string> = { [WORK]: 'lr-cart-work', [GRID]: 'lr-cart-grid', [LIC]: 'lr-cart-lic', [OLD]: 'lr-cart-old' };
for (const [repo, id] of Object.entries(CART)) {
  db.prepare(`INSERT INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, agent_type) VALUES (?,?, 'box', ?, ?, 'idle', ?, 'claude')`)
    .run(id, `box/${id}`, repo, repo.split('/').pop(), ISO());
}
db.prepare(`INSERT INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, agent_type) VALUES ('lr-code', 'box/lr-code', 'box', '/tmp/lr-wt', 'wt', 'idle', ?, 'claude')`).run(ISO());

function source(repoFor: Record<string, string> = {}, over: Record<string, unknown> = {}) {
  return createSource({ name: `board-${++n}`, jiraBaseUrl: 'https://acme.atlassian.net', authEnv: { email: 'JIRA_EMAIL', token: 'JIRA_API_TOKEN' }, projects: ['GRD'], repoFor, ...over });
}
function bug(labels: string[]): JiraIssue {
  return {
    key: `GRD-${++n}`, projectKey: 'GRD', summary: 'It breaks', description: 'Steps…', issueType: 'Bug', status: 'To Do',
    reporter: { accountId: 'rep-1', displayName: 'Rita' }, labels, created: ISO(), updated: ISO(), environment: '', attachments: [], links: [],
  };
}
/** Every cartridge asked to triage this bug, in order — sent, or waiting its turn behind another bug. */
const askedOf = (key: string) => (db.prepare(`SELECT r.agent_id FROM triage_requests r JOIN triage_issues i ON i.id = r.issue_id WHERE i.issue_key = ? AND r.stage = 'triage' ORDER BY r.created_at, r.rowid`).all(key) as { agent_id: string }[]).map((r) => r.agent_id);
const reason = (id: string) => String(getIssue(id)!.findings.handOver ?? '');

beforeEach(() => { sent.length = 0; made.length = 0; asked.length = 0; jiraIssues = []; updateSettings({ paused: false, dailyDispatchCap: 1000 }); });

// ── ROUTES ────────────────────────────────────────────────────────────────────────────────
const ROUTES: [string, string[], Record<string, string>, string][] = [
  ['the label is the repo\'s folder name', ['license-server'], {}, LIC],
  ['any case, any punctuation', ['License_Server'], {}, LIC],
  ['with repo: in front', ['repo:gridlight-work'], {}, WORK],
  ['with repo- in front (the board\'s own habit)', ['repo-license-server'], {}, LIC],
  ['the label is a project\'s name: its first repo', ['Gridlight-AI'], {}, GRID],
  ['other labels are ignored', ['ai-triaged', 'urgent', 'gridlight-work', 'customer'], {}, WORK],
  ['two labels, one repo', ['gridlight', 'Gridlight-AI'], {}, GRID],
  ['a label beats the Jira project\'s mapping', ['license-server'], { GRD: WORK }, LIC],
  ['no repo label: the Jira project\'s mapping, as before', ['urgent'], { GRD: WORK }, WORK],
];
test(`ROUTES · ${ROUTES.length} ways a bug finds its repository: who triages it, and where its code is checked`, async (t) => {
  assert.equal(ROUTES.length, 9);
  for (const [name, labels, repoFor, repo] of ROUTES) {
    await t.test(name, async () => {
      const j = bug(labels);
      const issue = (await intake(source(repoFor), j))!;
      await triageSettled();
      assert.equal(getIssue(issue.id)!.state, 'working', reason(issue.id));
      assert.deepEqual(askedOf(j.key), [CART[repo]], 'triaged by a cartridge open in that repo');
      await applyOutcome(issue.id, 'continue', 'a bug');
      await triageSettled();
      assert.deepEqual([...new Set(asked)], [repo], 'the code check is asked of the cartridge open in that repo');
      assert.deepEqual(made, [], 'the code check is read-only: no branch yet');
      assert.equal(getIssue(issue.id)!.repoPath, repo);
      assert.equal(getIssue(issue.id)!.stage, 'code_check');
    });
  }
});

// ── STOPS ─────────────────────────────────────────────────────────────────────────────────
const STOPS: [string, string[], RegExp][] = [
  ['no repo label and no mapping', ['urgent'], /label .*in Jira/i],
  ['labels naming two repositories', ['gridlight-work', 'license-server'], /2 repositories.*gridlight-work.*license-server.*keep one/i],
  ['a label naming an archived project\'s repo', ['old-thing'], /label .*in Jira/i],
];
test(`STOPS · ${STOPS.length} bugs nothing is guessed for: handed over, saying which labels work`, async (t) => {
  assert.equal(STOPS.length, 3);
  for (const [name, labels, why] of STOPS) {
    await t.test(name, async () => {
      const j = bug(labels);
      const issue = (await intake(source(), j))!;
      await triageSettled();
      assert.equal(getIssue(issue.id)!.state, 'handed_over');
      assert.match(reason(issue.id), why);
      for (const label of ['gridlight-work', 'gridlight', 'license-server']) assert.ok(reason(issue.id).includes(label), `names ${label}`);
      assert.ok(!reason(issue.id).includes('old-thing'), 'not an archived project\'s repo');
      assert.deepEqual(askedOf(j.key), [], 'no cartridge was asked');
      assert.deepEqual(made, []);
    });
  }
});

test('a triage cartridge set on the source triages a bug with no repo; the bug stops where a repo is needed', async () => {
  const j = bug([]);
  const issue = (await intake(source({}, { triageAgentId: 'lr-cart-grid' }), j))!;
  await triageSettled();
  assert.deepEqual(askedOf(j.key), ['lr-cart-grid']);
  await applyOutcome(issue.id, 'continue', 'a bug');
  await triageSettled();
  assert.equal(getIssue(issue.id)!.state, 'handed_over');
  assert.match(reason(issue.id), /label .*in Jira/i);
  assert.deepEqual(made, []);
});

// ── WAITS ─────────────────────────────────────────────────────────────────────────────────
test('WAITS · 6 things that happen after a bug stopped for its repository', async (t) => {
  await t.test('1 · the label is added in Jira: the next poll sends the bug on, once', async () => {
    const src = source(); const j = bug([]);
    jiraIssues = [j];
    assert.deepEqual(await pollSource(src.id), { seen: 1, new: 1 });
    await triageSettled();
    const issue = findIssue(src.id, j.key)!;
    assert.equal(issue.state, 'handed_over');
    j.labels = ['gridlight-work'];
    await pollSource(src.id); await triageSettled();
    assert.equal(getIssue(issue.id)!.state, 'working', reason(issue.id));
    assert.deepEqual(askedOf(j.key), [CART[WORK]]);
    await pollSource(src.id); await triageSettled();
    assert.deepEqual(askedOf(j.key), [CART[WORK]], 'not asked again');
  });

  await t.test('2 · the same through the webhook', async () => {
    const src = source(); const j = bug([]);
    const issue = (await intake(src, j))!;
    await triageSettled();
    j.labels = ['license-server']; jiraIssues = [j];
    assert.deepEqual(await handleWebhook(src.id, { webhookEvent: 'jira:issue_updated', issue: { key: j.key } }), { handled: 'label' });
    await triageSettled();
    assert.equal(getIssue(issue.id)!.state, 'working');
    assert.deepEqual(askedOf(j.key), [CART[LIC]]);
  });

  await t.test('3 · one of two labels is removed', async () => {
    const src = source(); const j = bug(['gridlight-work', 'license-server']);
    jiraIssues = [j];
    await pollSource(src.id); await triageSettled();
    const issue = findIssue(src.id, j.key)!;
    assert.equal(issue.state, 'handed_over');
    await pollSource(src.id); await triageSettled();
    assert.equal(getIssue(issue.id)!.state, 'handed_over', 'still two: still waiting');
    j.labels = ['license-server'];
    await pollSource(src.id); await triageSettled();
    assert.equal(getIssue(issue.id)!.state, 'working');
    assert.deepEqual(askedOf(j.key), [CART[LIC]]);
  });

  await t.test('4 · a bug that stopped at the code check goes on from there', async () => {
    const src = source({}, { triageAgentId: 'lr-cart-grid' }); const j = bug([]);
    jiraIssues = [j];
    await pollSource(src.id); await triageSettled();
    const issue = findIssue(src.id, j.key)!;
    await applyOutcome(issue.id, 'continue', 'a bug'); await triageSettled();
    assert.equal(getIssue(issue.id)!.state, 'handed_over');
    j.labels = ['gridlight-work'];
    await pollSource(src.id); await triageSettled();
    assert.equal(getIssue(issue.id)!.state, 'working');
    assert.equal(getIssue(issue.id)!.stage, 'code_check');
    assert.equal(getIssue(issue.id)!.repoPath, WORK);
  });

  await t.test('5 · a bug handed over before labels were read (the old reason) goes on too', async () => {
    const src = source(); const j = bug(['gridlight-work']);
    const issue = (await intake(src, bug([])))!;
    await triageSettled();
    updateIssue(issue.id, { findings: { handOver: 'no triage cartridge is set for this source, and none is open in its repositories' } });
    jiraIssues = [{ ...j, key: issue.issueKey }];
    await pollSource(src.id); await triageSettled();
    assert.equal(getIssue(issue.id)!.state, 'working');
    assert.deepEqual(askedOf(issue.issueKey), [CART[WORK]]);
  });

  await t.test('6 · left alone: a bug a person handed over, and a bug that already has its repository', async () => {
    const src = source(); const j = bug(['gridlight-work']);
    jiraIssues = [j];
    await pollSource(src.id); await triageSettled();
    const issue = findIssue(src.id, j.key)!;
    await manualHandOver(issue.id, 'I will take this one'); await triageSettled();
    j.labels = ['gridlight-work', 'urgent'];
    await pollSource(src.id); await triageSettled();
    assert.equal(getIssue(issue.id)!.state, 'handed_over');
    assert.deepEqual(askedOf(j.key), [CART[WORK]], 'not asked again');

    const k = bug(['gridlight-work']);
    jiraIssues = [k];
    await pollSource(src.id); await triageSettled();
    const moved = findIssue(src.id, k.key)!;
    await applyOutcome(moved.id, 'continue', 'a bug'); await triageSettled();
    assert.equal(getIssue(moved.id)!.repoPath, WORK);
    await handOver(moved.id, 'the code check request failed');
    k.labels = ['license-server'];
    await pollSource(src.id); await triageSettled();
    assert.equal(getIssue(moved.id)!.repoPath, WORK, 'its repository does not change under it');
    assert.equal(getIssue(moved.id)!.state, 'handed_over');
  });
});

test('a bug already closed in Jira is not taken in — closing old tickets in bulk starts nothing', async () => {
  const src = source({ GRD: WORK });
  const closed = { ...bug(['gridlight-work']), status: 'Done', done: true };
  const open = bug(['gridlight-work']);
  jiraIssues = [closed, open];
  assert.deepEqual(await pollSource(src.id), { seen: 2, new: 1 });
  await triageSettled();
  assert.equal(findIssue(src.id, closed.key), null);
  assert.ok(findIssue(src.id, open.key));
  assert.deepEqual(await handleWebhook(src.id, { webhookEvent: 'jira:issue_created', issue: { key: closed.key } }), { handled: 'ignored' });
});

// ── PROJECT ───────────────────────────────────────────────────────────────────────────────
type Where = { repo: string; project: string } | null;
const PROJECTS: [string, string[], Record<string, string>, { triageAgentId?: string; offline?: string; later?: string[] }, Where][] = [
  ['a repo label', ['license-server'], {}, {}, { repo: LIC, project: 'Gridlight AI' }],
  ['a project-name label', ['Gridlight-AI'], {}, {}, { repo: GRID, project: 'Gridlight AI' }],
  ['the Jira project\'s mapping', ['urgent'], { GRD: WORK }, {}, { repo: WORK, project: 'Gridlight Work' }],
  ['a label beats the mapping', ['gridlight'], { GRD: WORK }, {}, { repo: GRID, project: 'Gridlight AI' }],
  ['no cartridge is open in its repo: handed over, and still known', ['license-server'], {}, { offline: 'lr-cart-lic' }, { repo: LIC, project: 'Gridlight AI' }],
  ['one cartridge triages the whole board', ['gridlight-work'], {}, { triageAgentId: 'lr-cart-grid' }, { repo: WORK, project: 'Gridlight Work' }],
  ['the label is added later', [], {}, { later: ['gridlight-work'] }, { repo: WORK, project: 'Gridlight Work' }],
  ['no label and no mapping', ['urgent'], {}, {}, null],
  ['labels naming two repositories', ['gridlight-work', 'license-server'], {}, {}, null],
];
test(`PROJECT · ${PROJECTS.length} bugs and the project each belongs to: kept on the bug, said once, served with it`, async (t) => {
  assert.equal(PROJECTS.length, 9);
  const app = express();
  app.use('/api/triage', triageRouter);
  const server = app.listen(0);
  after(() => server.close());
  const get = async (p: string) => (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/triage${p}`)).json() as Promise<any>;
  for (const [name, labels, repoFor, how, where] of PROJECTS) {
    await t.test(name, async () => {
      if (how.offline) db.prepare(`UPDATE agents SET status = 'offline' WHERE id = ?`).run(how.offline);
      try {
        const src = source(repoFor, how.triageAgentId ? { triageAgentId: how.triageAgentId } : {});
        const j = bug(labels);
        jiraIssues = [j];
        await pollSource(src.id); await triageSettled();
        const issue = findIssue(src.id, j.key)!;
        if (how.later) {
          assert.equal(issue.findings.route, undefined, 'nothing kept before a label names a repository');
          j.labels = how.later;
          await pollSource(src.id); await triageSettled();
        }
        await pollSource(src.id); await triageSettled();
        const now = getIssue(issue.id)!;
        if (how.offline) assert.equal(now.state, 'handed_over');
        assert.deepEqual(now.findings.route ?? null, where);
        const said = eventsOf(issue.id).filter((e) => /^belongs to /.test(e.summary)).map((e) => e.summary);
        assert.deepEqual(said, where ? [`belongs to ${where.project} — ${where.repo}`] : [], 'said once in the trail');
        const row = (await get(`/issues?sourceId=${src.id}`)).find((r: any) => r.id === issue.id);
        const one = await get(`/issues/${issue.id}`);
        for (const served of [row, one]) assert.deepEqual([served.project, served.repo], where ? [where.project, where.repo] : ['', '']);
      } finally {
        if (how.offline) db.prepare(`UPDATE agents SET status = 'idle' WHERE id = ?`).run(how.offline);
      }
    });
  }
});

// ── the labels that work, for the settings screen ─────────────────────────────────────────
test('GET /api/triage/repo-labels lists every label that sends a bug somewhere', async () => {
  const app = express();
  app.use('/api/triage', triageRouter);
  const server = app.listen(0);
  after(() => server.close());
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/triage/repo-labels`);
  assert.equal(res.status, 200);
  const rows = (await res.json()) as { label: string; repo: string; project: string }[];
  assert.deepEqual(rows.map((r) => [r.label, r.repo, r.project]), [
    ['gridlight-work', WORK, 'Gridlight Work'],
    ['gridlight', GRID, 'Gridlight AI'],
    ['license-server', LIC, 'Gridlight AI'],
  ]);
});
