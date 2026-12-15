/**
 * TESTERS CONFIRM EACH OTHER'S ISSUES; THE OWNER DECIDES WHAT BECOMES WORK (2026-12-15).
 *
 * REQUESTED: "can other testers see the trends too … so if there is a bug or issue identified we can
 * confirm it with others" and "I should approve if a new feature needs to be created from feedback
 * … if one declares a bug but it's a user not using the feature properly it's not a bug but a
 * learning issue."
 *
 * SCOPE:
 *   D1 sorting feedback never creates a feature: every bug or change waits for the owner — a Needs-you
 *      "decide" item that says how many testers it is confirmed by;
 *   D2 the owner's four answers: plan a bug fix / plan a change / a learning issue (their how-to goes to
 *      the tester as the answer; required) / won't fix;
 *   D3 a tester sees the open issues OTHER testers found — title, feature, how many hit it, its status —
 *      never another tester's name or words; not the ones they reported themselves;
 *   D4 "I see this too" counts them in (Confirmed by N testers); "Works for me" counts against;
 *      answering again changes it; closed issues and noise cannot be confirmed;
 *   D5 the routes: the tester's own link only.
 */
import './helpers/isolated-db.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import type { Server } from 'node:http';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-confirm-'));
process.env.NEONCORE_TESTER_DIR = path.join(TMP, 'shots');

import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import { fleetAuth } from '../src/lib/auth.ts';
import testerRouter, { testerPublicRouter, resetRateLimits, projectView } from '../src/routes/tester.ts';
import { enableTesting, addTester, getTesterProject, createFeedback, getFeedback } from '../src/lib/tester/store.ts';
import { getGroup, itemStatus } from '../src/lib/tester/groups.ts';
import { setTesterSender, applyClassification } from '../src/lib/tester/classify.ts';
import { groupReach } from '../src/lib/tester/briefs.ts';
import { othersIssues, confirmIssue } from '../src/lib/tester/confirm.ts';
import { needsYou } from '../src/lib/needs-you.ts';
import { stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';
import { setProjectCartridges } from '../src/lib/resolve-agent.ts';

const io = installStubIO();
setTesterSender(() => ({ ok: true }));
const iso = () => new Date().toISOString();
const P = 'cf-proj';
const REPO = '/tmp/nc-confirm-repo';
db.prepare(`INSERT INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, 'Studio', ?, ?, ?)`).run(P, REPO, iso(), iso());
setProjectCartridges(P, [REPO]);
db.prepare(`INSERT INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, agent_type) VALUES ('cf-cart', 'mac/studio', 'mac', ?, 'studio', 'idle', ?, 'claude')`).run(REPO, iso());
io.connect('cf-cart');
db.prepare(`INSERT INTO goals (id, name, status, created_at, updated_at, project_id, origin) VALUES ('cf-feat', 'Gallery', 'achieved', ?, ?, ?, 'planned')`).run(iso(), iso(), P);

let server: Server; let base = ''; let KEY = '';
const T: Record<string, { id: string; token: string }> = {};
before(async () => {
  const app = express();
  app.use(express.json());
  app.use(fleetAuth());
  app.use('/api/t', testerPublicRouter);
  app.use('/api/tester', testerRouter);
  base = await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`)); });
  process.env.NEONCORE_URL = base;
  enableTesting(P);
  KEY = getTesterProject(P)!.key;
  for (const name of ['Ann', 'Ben', 'Cy']) { const t = addTester(P, name); T[name] = { id: t.id, token: t.token }; }
});
after(() => { server?.close(); stopGoalPilotRunner(); });
const AUTH = { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.NEONCORE_FLEET_TOKEN ?? 'dev-token'}` };

function report(tester: string, note: string, kind: 'bug' | 'change' | 'question' | 'noise' = 'bug', cause: 'defect' | 'usage' | 'unclear' = 'defect') {
  const f = createFeedback(P, T[tester].id, { note, feature: 'cf-feat' });
  const out = applyClassification(f.id, { kind, title: `Gallery: ${note}`, summary: '', duplicateOf: '', sourceFeature: 'cf-feat', size: 'small', reason: '', cause, causeReason: '' });
  return { feedbackId: f.id, groupId: out.groupId };
}

test('D1 · sorting never creates a feature; the owner is asked to decide, with the confirmations', () => {
  const bug = report('Ann', 'the count is wrong');
  const usage = report('Ann', 'cannot find the tag button', 'bug', 'usage');
  const change = report('Ben', 'please add a dark mode', 'change');
  for (const g of [bug, usage, change]) assert.equal(getGroup(g.groupId)!.pilotId, '', 'no feature until the owner says');
  const asks = needsYou().filter((i) => i.key.startsWith('tester:group:') && i.key.endsWith(':decide'));
  assert.ok(asks.some((i) => i.key.includes(bug.groupId)) && asks.some((i) => i.key.includes(change.groupId)));
  assert.match(asks.find((i) => i.key.includes(bug.groupId))!.what, /One tester/);
  confirmIssue(bug.groupId, T.Ben.id, 'same', 'same here');
  assert.match(needsYou().find((i) => i.key.includes(bug.groupId) && i.key.endsWith(':decide'))!.what, /Confirmed by 2 testers/);
  assert.equal(getGroup(bug.groupId)!.pilotId, '', 'confirmed: flagged, still the owner\'s call');
});

test('D2 · the owner decides: plan / learning issue (how-to required, the tester gets it) / won\'t fix', async () => {
  const plan = report('Cy', 'export does nothing');
  const r = await fetch(`${base}/api/tester/groups/${plan.groupId}/plan`, { method: 'POST', headers: AUTH, body: '{}' });
  assert.equal(r.status, 200, await r.clone().text());
  assert.ok(getGroup(plan.groupId)!.pilotId, 'planned when the owner says');
  assert.ok(!needsYou().some((i) => i.key === `tester:group:${plan.groupId}:decide`));

  const learn = report('Cy', 'cannot find where tags go', 'bug', 'usage');
  const noNote = await fetch(`${base}/api/tester/groups/${learn.groupId}/close`, { method: 'POST', headers: AUTH, body: JSON.stringify({ how: 'learning', note: '' }) });
  assert.equal(noNote.status, 400, 'a learning issue needs the how-to');
  const ok = await fetch(`${base}/api/tester/groups/${learn.groupId}/close`, { method: 'POST', headers: AUTH, body: JSON.stringify({ how: 'learning', note: 'Tags are under ⋯ → Add tag.' }) });
  assert.equal(ok.status, 200, await ok.clone().text());
  const g = getGroup(learn.groupId)!;
  assert.equal(g.cause, 'usage');
  assert.equal(g.pilotId, '');
  assert.equal(itemStatus(getFeedback(learn.feedbackId)!), 'answered');
  const items = await (await fetch(`${base}/api/t/${KEY}/p/${T.Cy.token}/items`)).json() as { items: { id: string; ownerNote: string; statusWords: string }[] };
  const mine = items.items.find((x) => x.id === learn.feedbackId)!;
  assert.equal(mine.ownerNote, 'Tags are under ⋯ → Add tag.');
  assert.ok(!needsYou().some((i) => i.key === `tester:group:${learn.groupId}:decide`));
});

test('D3/D4 · testers see others\' open issues (no names, no words), confirm or not; it counts', () => {
  const a = report('Ann', 'thumbnails are blurry');
  const own = othersIssues(P, T.Ann.id);
  assert.ok(!own.some((x) => x.groupId === a.groupId), 'not the one they reported');
  const seen = othersIssues(P, T.Ben.id).find((x) => x.groupId === a.groupId)!;
  assert.equal(seen.title, 'Gallery: thumbnails are blurry');
  assert.equal(seen.feature, 'Gallery');
  assert.equal(seen.testers, 1);
  assert.equal(seen.mine, '');
  assert.ok(!JSON.stringify(seen).includes('Ann') && !JSON.stringify(seen).includes(a.feedbackId), 'no names, no ids of others\' items');

  confirmIssue(a.groupId, T.Ben.id, 'same', 'blurry on my phone too');
  assert.equal(groupReach(a.groupId).testers, 2);
  assert.equal(groupReach(a.groupId).spread, 'several');
  assert.equal(othersIssues(P, T.Cy.id).find((x) => x.groupId === a.groupId)!.testers, 2);
  confirmIssue(a.groupId, T.Cy.id, 'works', '');
  assert.equal(groupReach(a.groupId).worksFor, 1);
  confirmIssue(a.groupId, T.Ben.id, 'works', '');
  assert.equal(groupReach(a.groupId).testers, 1, 'Ben changed his answer');
  assert.equal(groupReach(a.groupId).worksFor, 2);
  assert.equal(othersIssues(P, T.Ben.id).find((x) => x.groupId === a.groupId)!.mine, 'works');

  assert.throws(() => confirmIssue(a.groupId, T.Ann.id, 'same', ''), /reported/);
  assert.throws(() => confirmIssue(a.groupId, T.Ben.id, 'maybe', ''), /I see it too|works for me/i);
  const noise = report('Ann', 'test 123', 'noise');
  assert.throws(() => confirmIssue(noise.groupId, T.Ben.id, 'same', ''), /not open/);
  assert.ok(!othersIssues(P, T.Ben.id).some((x) => x.groupId === noise.groupId));

  const view = projectView(P) as { groups: { id: string; confirmations?: { tester: string; verdict: string; note: string }[] }[] };
  const owner = view.groups.find((g) => g.id === a.groupId)!;
  assert.ok(owner.confirmations?.some((c) => c.tester === 'Cy' && c.verdict === 'works'), 'the owner sees who said what');
});

test('D5 · routes: list and confirm only with the tester\'s own link', async () => {
  resetRateLimits();
  const a = report('Ann', 'the slider sticks');
  const list = await fetch(`${base}/api/t/${KEY}/p/${T.Cy.token}/issues`);
  assert.equal(list.status, 200);
  assert.ok(((await list.json()) as { issues: { groupId: string }[] }).issues.some((x) => x.groupId === a.groupId));
  assert.equal((await fetch(`${base}/api/t/${KEY}/p/nope/issues`)).status, 404);
  const post = await fetch(`${base}/api/t/${KEY}/p/${T.Cy.token}/issues/${a.groupId}/confirm`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ verdict: 'same', note: 'sticks for me' }) });
  assert.equal(post.status, 200, await post.clone().text());
  assert.equal(groupReach(a.groupId).testers, 2);
  const page = await (await fetch(`${base}/api/t/${KEY}/p/${T.Cy.token}`, { headers: { Accept: 'text/html' } })).text();
  assert.match(page, /Issues other testers found/);
  assert.match(page, /I see this too/);
});
