/**
 * EVERY TESTER SEES ALL THE FEEDBACK — AND THE SERVER, NOT THE TESTER, NAMES THE BUILD (2026-12-16).
 *
 * REQUESTED: "we don't see reported bugs/feedback from other people … we should see all
 * feedback/bugs … from all testers so they have the ability to click me too or didn't experience
 * this" and "users have no idea what builds they're on, we should track this ourselves."
 *
 * Before: a tester saw another tester's feedback only once it had been sorted into an open bug or
 * change — and only its title. Feedback still waiting to be sorted, questions and closed issues
 * never showed, so the list was usually empty.
 *
 *   F1 the list: 4 kinds of someone else's feedback show, with what was written — not yet sorted,
 *      a sorted bug, a sorted question, a closed one (shown, not open); noise and their own do not;
 *      never the other tester's name, link token or what their browser recorded
 *   F2 "Me too" / "Didn't experience this" work on feedback that is not sorted yet, and the answers
 *      stay with it once it is sorted into an issue
 *   F3 the build: feedback from the page names none — it gets the preview that tester was last in,
 *      else the newest thing they were given to test; what the app itself reports is kept
 */
import './helpers/isolated-db.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import type { Server } from 'node:http';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-feed-'));
process.env.NEONCORE_TESTER_DIR = path.join(TMP, 'shots');

import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import { fleetAuth } from '../src/lib/auth.ts';
import { testerPublicRouter, resetRateLimits } from '../src/routes/tester.ts';
import { enableTesting, addTester, getTesterProject, createFeedback, getFeedback } from '../src/lib/tester/store.ts';
import { closeGroup } from '../src/lib/tester/groups.ts';
import { setTesterSender, applyClassification } from '../src/lib/tester/classify.ts';
import { groupReach } from '../src/lib/tester/briefs.ts';
import { othersIssues, confirmIssue, confirmationsOf } from '../src/lib/tester/confirm.ts';
import { recordVisit } from '../src/lib/tester/presence.ts';
import { stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';

installStubIO();
setTesterSender(() => ({ ok: true }));
const iso = (ms = 0) => new Date(Date.now() + ms).toISOString();
const P = 'fd-proj';
db.prepare(`INSERT INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, 'Studio', '/tmp/nc-feed-repo', ?, ?)`).run(P, iso(), iso());
for (const [id, name] of [['fd-a', 'Gallery'], ['fd-b', 'Export']]) db.prepare(`INSERT INTO goals (id, name, status, created_at, updated_at, project_id, origin) VALUES (?, ?, 'achieved', ?, ?, ?, 'planned')`).run(id, name, iso(), iso(), P);

let server: Server; let base = ''; let KEY = '';
const T: Record<string, { id: string; token: string }> = {};
before(async () => {
  const app = express();
  app.use(express.json());
  app.use(fleetAuth());
  app.use('/api/t', testerPublicRouter);
  base = await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`)); });
  enableTesting(P);
  KEY = getTesterProject(P)!.key;
  for (const name of ['Ann', 'Ben', 'Cy']) { const t = addTester(P, name); T[name] = { id: t.id, token: t.token }; }
});
after(() => { server?.close(); stopGoalPilotRunner(); });

const sort = (feedbackId: string, kind: 'bug' | 'question' | 'noise', title: string) =>
  applyClassification(feedbackId, { kind, title, summary: '', duplicateOf: '', sourceFeature: 'fd-a', size: 'small', reason: '', cause: 'defect', causeReason: '' }).groupId;

test('F1 · the list: 4 kinds of someone else\'s feedback show, with their words; noise and their own do not; no names', () => {
  const waiting = createFeedback(P, T.Ann.id, { note: 'the upload spinner never stops', console: [{ kind: 'error', text: 'SECRET-CONSOLE-LINE' }] });
  const bug = createFeedback(P, T.Ann.id, { note: 'thumbnails are blurry' });
  const bugGroup = sort(bug.id, 'bug', 'Gallery: blurry thumbnails');
  const question = createFeedback(P, T.Cy.id, { note: 'where do I rename an album?' });
  const questionGroup = sort(question.id, 'question', 'How to rename an album');
  const closed = createFeedback(P, T.Ann.id, { note: 'the old crash on open' });
  const closedGroup = sort(closed.id, 'bug', 'Crash on open');
  closeGroup(closedGroup, 'wont_fix', 'cannot reproduce');
  const noise = createFeedback(P, T.Ann.id, { note: 'asdf test' });
  const noiseGroup = sort(noise.id, 'noise', 'noise');
  const own = createFeedback(P, T.Ben.id, { note: 'my own thing' });

  const list = othersIssues(P, T.Ben.id);
  const by = (id: string) => list.find((x) => x.groupId === id);
  const SHOWN: [string, string, RegExp, boolean][] = [
    ['not sorted yet', `f:${waiting.id}`, /the upload spinner never stops/, true],
    ['a sorted bug', bugGroup, /thumbnails are blurry/, true],
    ['a sorted question', questionGroup, /where do I rename an album\?/, true],
    ['a closed one', closedGroup, /the old crash on open/, false],
  ];
  assert.equal(SHOWN.length, 4);
  for (const [name, id, words, open] of SHOWN) {
    const row = by(id);
    assert.ok(row, `${name}: listed`);
    assert.match(row.note, words, `${name}: what was written`);
    assert.equal(row.open, open, `${name}: open`);
    assert.ok(row.at && row.statusWords, name);
  }
  assert.equal(by(bugGroup)!.title, 'Gallery: blurry thumbnails');
  assert.equal(by(bugGroup)!.feature, 'Gallery');
  assert.ok(!by(noiseGroup), 'noise is not shown');
  assert.ok(!by(`f:${own.id}`), 'their own is not in the others\' list');
  const all = JSON.stringify(list);
  for (const secret of ['Ann', 'Cy', T.Ann.token, T.Ann.id, 'SECRET-CONSOLE-LINE']) assert.ok(!all.includes(secret), `never ${secret === T.Ann.token ? 'a link token' : secret}`);
  assert.deepEqual(list.map((x) => x.at), list.map((x) => x.at).sort().reverse(), 'newest first');
});

test('F2 · "Me too" / "Didn\'t experience this" on feedback that is not sorted yet — and they stay once it is', async () => {
  resetRateLimits();
  const f = createFeedback(P, T.Ann.id, { note: 'the share sheet is blank' });
  const id = `f:${f.id}`;
  const post = (who: string, verdict: string) => fetch(`${base}/api/t/${KEY}/p/${T[who].token}/issues/${encodeURIComponent(id)}/confirm`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ verdict }) });
  const ben = await post('Ben', 'same');
  assert.equal(ben.status, 200, await ben.clone().text());
  assert.deepEqual(await ben.json(), { testers: 2, worksFor: 0 });
  assert.deepEqual(await (await post('Cy', 'works')).json(), { testers: 2, worksFor: 1 });
  assert.equal((await post('Ann', 'same')).status, 409, 'not on their own');

  const seen = async (who: string) => ((await (await fetch(`${base}/api/t/${KEY}/p/${T[who].token}/issues`)).json()) as { issues: { groupId: string; testers: number; mine: string }[] }).issues;
  assert.deepEqual((await seen('Ben')).filter((x) => x.groupId === id).map((x) => [x.testers, x.mine]), [[2, 'same']]);
  assert.deepEqual((await seen('Cy')).filter((x) => x.groupId === id).map((x) => [x.testers, x.mine]), [[2, 'works']]);

  // Sorted into an issue: it is listed as the issue now, and both answers came with it.
  const g = sort(f.id, 'bug', 'Share sheet is blank');
  assert.deepEqual([groupReach(g).testers, groupReach(g).worksFor], [2, 1]);
  assert.deepEqual((await seen('Ben')).filter((x) => x.groupId === g || x.groupId === id).map((x) => [x.groupId, x.testers, x.mine]), [[g, 2, 'same']]);
  assert.deepEqual(confirmationsOf(g).map((c) => [c.tester, c.verdict]).sort(), [['Ben', 'same'], ['Cy', 'works']], 'the owner sees who said what');
  // Answering again — now on the issue — replaces the earlier answer, it does not count twice.
  confirmIssue(g, T.Cy.id, 'same');
  assert.deepEqual([groupReach(g).testers, groupReach(g).worksFor], [3, 0]);
  // The old address still lands on the issue.
  assert.deepEqual(confirmIssue(id, T.Cy.id, 'works'), { testers: 2, worksFor: 1 });
});

test('F3 · the build: the page names none — the server uses the preview the tester was last in, else the newest one to test', async () => {
  resetRateLimits();
  const send = async (who: string, body: Record<string, unknown>) => {
    const r = await fetch(`${base}/api/t/${KEY}/p/${T[who].token}/feedback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(r.status, 201, await r.clone().text());
    const f = getFeedback(((await r.json()) as { id: string }).id)!;
    return [f.build, f.feature];
  };
  assert.deepEqual(await send('Ben', { note: 'nothing to test yet' }), ['', ''], 'nothing delivered: nothing claimed');

  const preview = (id: string, goal: string, name: string, sha: string, at: string, status = 'live') =>
    db.prepare(`INSERT INTO tester_previews (id, project_id, slug, feature_name, feature_goal_id, repo_path, commit_sha, status, public_url, created_at, updated_at, expires_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, P, id, name, goal, '/tmp/nc-feed-repo', sha, status, `https://${id}.example`, at, at, iso(86_400_000));
  preview('fd-pv-a', 'fd-a', 'Gallery', 'aaaaaaaaaaaa1111', iso(-60_000));
  preview('fd-pv-b', 'fd-b', 'Export', 'bbbbbbbbbbbb2222', iso(-30_000));
  preview('fd-pv-old', 'fd-a', 'Gallery', 'cccccccccccc3333', iso(-90_000), 'stopped');

  const CASES: [string, () => Promise<string[]>, string[]][] = [
    ['opened no preview: the newest one live', () => send('Cy', { note: 'general remark' }), ['bbbbbbbbbbbb', 'fd-b']],
    ['was last in Gallery', async () => { recordVisit('fd-pv-b', T.Ben.id, Date.now() - 600_000); recordVisit('fd-pv-a', T.Ben.id, Date.now() - 5_000); return send('Ben', { note: 'the grid jumps' }); }, ['aaaaaaaaaaaa', 'fd-a']],
    ['a stopped preview is not where they are', async () => { recordVisit('fd-pv-old', T.Ann.id, Date.now() - 1_000); recordVisit('fd-pv-b', T.Ann.id, Date.now() - 900_000); return send('Ann', { note: 'export is slow' }); }, ['bbbbbbbbbbbb', 'fd-b']],
    ['what the app reports is kept', () => send('Ben', { note: 'from the app', build: '9.9.9', feature: 'fd-b' }), ['9.9.9', 'fd-b']],
  ];
  assert.equal(CASES.length, 4);
  for (const [name, run, want] of CASES) assert.deepEqual(await run(), want, name);
});
