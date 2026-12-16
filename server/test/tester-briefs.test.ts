/**
 * TEST ROUNDS — "the testers need to understand how to test this new feature, what are the questions
 * they need to answer, and neoncore needs to track specific issues as a trend across several users
 * or an issue a single user has faced and why" (2026-12-15).
 *
 * A ROUND is a feature that reached the testers (a preview or build made since it was done). SCOPE:
 *   B1 a round opens → a cartridge is asked to write the brief in plain words, from the criteria and
 *      the app's own screens; until it has, the feature has a stand-in that copies NOTHING from the
 *      criteria (they are written for machines);
 *   B2 the cartridge's brief replaces the stand-in (strict fields); the owner's edit is never overwritten;
 *   B3 the tester's page lists each round: the feature, its version, where to try it, the brief;
 *   B4 answers are checked, kept per tester per round (answering again replaces them); a "No" becomes
 *      a feedback item about that feature — once — and joins the normal loop;
 *   B5 a newer delivery is a new round: asked again; the earlier round's answers stay, for the trend;
 *   B6 the owner sees, per question and round, how the testers answered;
 *   B7 each issue's reach: one tester or several; for one tester, how many others did the same thing fine;
 *   B8 the classifier says WHY (defect / usage / unclear), seeing the other testers' answers; a
 *      single-tester usage issue is not planned; when a second tester reports it, it is planned;
 *   B9 the routes: only with the tester's own link; the owner edits the brief;
 *   B10 NOTHING WRITTEN FOR AN ENGINEER REACHES A TESTER ("The current questions on the testing form
 *      is literally for an engineer", 2026-12-16): while the brief is being written the tester is told
 *      so and asked nothing; if nobody can write it they get the plain stand-in; and a cartridge's
 *      brief that talks like a spec is sent back.
 */
import './helpers/isolated-db.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { Server } from 'node:http';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-briefs-'));
process.env.NEONCORE_TESTER_DIR = path.join(TMP, 'shots');

import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import { fleetAuth } from '../src/lib/auth.ts';
import testerRouter, { testerPublicRouter, resetRateLimits, projectView } from '../src/routes/tester.ts';
import { enableTesting, updateTesterProject, addTester, getTesterProject, createFeedback, getFeedback, listFeedback } from '../src/lib/tester/store.ts';
import { getGroup } from '../src/lib/tester/groups.ts';
import { setTesterSender, getTesterRequest, failTesterRequest, applyClassification, normaliseClassification, classifyPrompt } from '../src/lib/tester/classify.ts';
import { getBrief, sweepBriefs, submitBrief, setBriefByOwner, roundsForTester, answerRound, roundSummary, groupReach } from '../src/lib/tester/briefs.ts';
import { createPilotRow } from '../src/lib/goal-pilot.ts';
import { stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';
import { setProjectCartridges } from '../src/lib/resolve-agent.ts';

const io = installStubIO();
const sent: { agentId: string; prompt: string }[] = [];
setTesterSender((agentId, prompt) => { sent.push({ agentId, prompt }); return { ok: true }; });

const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
const P = 'br-proj';
const REPO = '/tmp/nc-briefs-repo';
db.prepare(`INSERT INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, 'Studio', ?, ?, ?)`).run(P, REPO, iso(), iso());
setProjectCartridges(P, [REPO]);
db.prepare(`INSERT INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, agent_type) VALUES ('br-cart', 'mac/studio', 'mac', ?, 'studio', 'idle', ?, 'claude')`).run(REPO, iso());
io.connect('br-cart');

const CRITERIA = [
  { id: 'AC-1', text: 'When text is typed in the Gallery search box before the list has arrived, the system shall filter the list and the count by that text as soon as the list appears.', expect: 'headless Chrome…', verify: 'test' },
  { id: 'AC-2', text: 'When the search box is emptied again, the system shall show every item.', expect: '…', verify: 'test' },
  { id: 'AC-3', text: 'The system shall still pass every existing check.', expect: 'npm run sandbox:check exits 0', verify: 'command', command: 'npm run sandbox:check' },
];
let n = 0;
/** A done feature with criteria, and a live preview of it made now. */
function feature(name = 'Gallery: early search is kept') {
  const goalId = `br-g-${++n}`;
  db.prepare(`INSERT INTO goals (id, name, status, created_at, updated_at, project_id, origin, done_at) VALUES (?, ?, 'achieved', ?, ?, ?, 'planned', ?)`)
    .run(goalId, name, iso(), iso(), P, iso(120_000));
  const pilot = createPilotRow({ goalId, plannerAgentId: 'br-cart', intake: { goal: 'x' } });
  db.prepare(`UPDATE goal_pilots SET phase = 'completed', criteria = ? WHERE id = ?`).run(JSON.stringify(CRITERIA), pilot.id);
  return goalId;
}
function preview(goalId: string, msAgo = 0) {
  const id = randomUUID();
  db.prepare(`INSERT INTO tester_previews (id, project_id, slug, feature_name, feature_goal_id, repo_path, branch, commit_sha, source_machine, changes, worktree, data_dir, gateway_port, status, public_url, created_at, updated_at, expires_at)
    VALUES (?, ?, ?, 'x', ?, ?, 'b', ?, 'hub', '', '', '', 4101, 'live', 'https://pv.example.com', ?, ?, ?)`)
    .run(id, P, `s-${id.slice(0, 6)}`, goalId, REPO, `c0ffee${id.slice(0, 4)}`, iso(msAgo), iso(msAgo), iso(-86_400_000));
  // Only the newest preview of a feature is live.
  db.prepare(`UPDATE tester_previews SET status = 'stopped' WHERE feature_goal_id = ? AND id != ?`).run(goalId, id);
  return id;
}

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
  updateTesterProject(P, { recipe: { command: 'npm run dev' } });
  KEY = getTesterProject(P)!.key;
  for (const name of ['Ann', 'Ben', 'Cy', 'Dee']) { const t = addTester(P, name); T[name] = { id: t.id, token: t.token }; }
});
after(() => { server?.close(); stopGoalPilotRunner(); });

/** The brief a cartridge writes: what to click and type, and what the person should see. */
const PLAIN = {
  intro: 'Search now works the moment the Gallery opens.',
  steps: ['Open the Gallery.', 'Straight away, type 00002 in the search box.', 'Wait for the pictures to appear.'],
  questions: [
    { text: 'Did only the picture named 00002 stay on the screen?', kind: 'yes_no', criterionId: 'AC-1' },
    { text: 'How easy was this to do? (1 = very hard, 5 = very easy)', kind: 'rating' },
    { text: 'Was anything confusing or unexpected?', kind: 'text' },
  ],
};
/** A feature in front of the testers with its brief written. */
function openRound(name?: string, msAgo = 0) {
  const g = feature(name); const pv = preview(g, msAgo); sweepBriefs();
  submitBrief(getBrief(g)!.requestId, PLAIN);
  return { g, pv };
}

const yesTo = (goalId: string, tester: string, extra: Record<string, unknown> = {}) => {
  const r = roundsForTester(P, T[tester].id).find((x) => x.goalId === goalId)!;
  const answers: Record<string, { value: string; note?: string }> = {};
  for (const q of r.questions) answers[q.id] = { value: q.kind === 'yes_no' ? 'yes' : q.kind === 'rating' ? '4' : '' };
  return answerRound(P, T[tester].id, goalId, { deliveryKey: r.deliveryKey, answers: { ...answers, ...extra } });
};

test('B1 · a round opens → a cartridge is asked to write the brief plainly; the stand-in copies nothing from the criteria', () => {
  const g = feature();
  assert.equal(getBrief(g), null);
  sweepBriefs();
  assert.equal(getBrief(g), null, 'no delivery yet: no round');
  preview(g);
  sent.length = 0;
  sweepBriefs();
  const b = getBrief(g)!;
  assert.equal(b.source, 'criteria');
  assert.deepEqual(b.questions.map((q) => q.kind), ['yes_no', 'rating', 'text']);
  const words = JSON.stringify([b.intro, b.steps, b.questions.map((q) => q.text)]);
  for (const c of CRITERIA) for (const bit of [c.text.slice(0, 30), c.text.split(', the system shall ').pop()!.slice(0, 30)]) {
    assert.ok(!words.includes(bit), `the stand-in copies nothing from ${c.id}: "${bit}"`);
  }
  assert.doesNotMatch(words, /shall|AC-\d/);
  assert.ok(b.requestId);
  assert.equal(sent.length, 1);
  assert.match(sent[0].prompt, /test brief request/i);
  assert.match(sent[0].prompt, /AC-1/);
  assert.match(sent[0].prompt, /YES MUST MEAN IT WORKED/, 'a "No" is what reports a problem, so every question is asked that way round');
  sweepBriefs();
  assert.equal(sent.length, 1, 'asked once');
});

test('B2 · the cartridge brief replaces the draft; strict; the owner\'s edit wins', () => {
  const g = feature(); preview(g); sweepBriefs();
  const rid = getBrief(g)!.requestId;
  assert.throws(() => submitBrief(rid, { steps: ['x'], questions: [{ text: 'q?', kind: 'yes_no' }], extra: 1 }), /not accepted/);
  assert.throws(() => submitBrief(rid, { steps: ['x'], questions: [{ text: 'q?', kind: 'essay' }] }), /kind/);
  assert.throws(() => submitBrief(rid, { steps: ['x'], questions: [{ text: 'q?', kind: 'text' }] }), /yes\/no/);
  submitBrief(rid, {
    intro: 'Search the Gallery the moment it opens.',
    steps: ['Open the Gallery.', 'Straight away, type 00002 in the search box.', 'Wait for the pictures to appear.'],
    questions: [{ text: 'Did only the matching picture show?', kind: 'yes_no', criterionId: 'AC-1' }, { text: 'How easy was it?', kind: 'rating' }],
  });
  const b = getBrief(g)!;
  assert.equal(b.source, 'cartridge');
  assert.equal(b.steps[1], 'Straight away, type 00002 in the search box.');
  assert.equal(getTesterRequest(rid)!.status, 'ready');

  const g2 = feature(); preview(g2); sweepBriefs();
  const rid2 = getBrief(g2)!.requestId;
  setBriefByOwner(g2, { intro: 'Mine', steps: ['Do it my way'], questions: [{ text: 'Worked?', kind: 'yes_no' }] });
  submitBrief(rid2, { steps: ['cartridge'], questions: [{ text: 'x?', kind: 'yes_no' }] });
  assert.deepEqual(getBrief(g2)!.steps, ['Do it my way'], 'the owner\'s words are not overwritten');
  assert.equal(getBrief(g2)!.source, 'owner');
});

test('B3/B4 · the tester\'s round; answers checked and kept; a "No" becomes feedback once', () => {
  const { g, pv } = openRound('Checkout: total');
  const r = roundsForTester(P, T.Ann.id).find((x) => x.goalId === g)!;
  assert.equal(r.feature, 'Checkout: total');
  assert.equal(r.deliveryKey, `preview:${pv}`);
  assert.ok(r.version && r.steps.length && r.questions.length);
  assert.equal(r.answered, false);
  const yn = r.questions.find((q) => q.kind === 'yes_no')!;
  const rating = r.questions.find((q) => q.kind === 'rating')!;

  assert.throws(() => answerRound(P, T.Ann.id, g, { deliveryKey: 'preview:old', answers: {} }), /newer|round/);
  assert.throws(() => answerRound(P, T.Ann.id, g, { deliveryKey: r.deliveryKey, answers: { nope: { value: 'yes' } } }), /question/);
  assert.throws(() => answerRound(P, T.Ann.id, g, { deliveryKey: r.deliveryKey, answers: { [yn.id]: { value: 'maybe' } } }), /yes, no or not sure/);
  assert.throws(() => answerRound(P, T.Ann.id, g, { deliveryKey: r.deliveryKey, answers: { [rating.id]: { value: '9' } } }), /1 to 5/);
  assert.throws(() => answerRound(P, T.Ann.id, g, { deliveryKey: r.deliveryKey, answers: { [yn.id]: { value: 'no' } } }), /what happened/);

  const before = listFeedback(P).length;
  const out = answerRound(P, T.Ann.id, g, { deliveryKey: r.deliveryKey, answers: { [yn.id]: { value: 'no', note: 'all three pictures stayed' }, [rating.id]: { value: '2' } } });
  assert.equal(out.reported, 1);
  const fb = listFeedback(P).filter((f) => f.feature === g);
  assert.equal(listFeedback(P).length, before + 1);
  assert.match(fb[0].note, /all three pictures stayed/);
  assert.match(fb[0].note, new RegExp(yn.text.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.equal(fb[0].testerId, T.Ann.id);
  assert.equal(roundsForTester(P, T.Ann.id).find((x) => x.goalId === g)!.answered, true);

  answerRound(P, T.Ann.id, g, { deliveryKey: r.deliveryKey, answers: { [yn.id]: { value: 'no', note: 'still all three' }, [rating.id]: { value: '3' } } });
  assert.equal(listFeedback(P).length, before + 1, 'answering again does not report twice');
  assert.equal(roundSummary(g).rounds[0].questions.find((q) => q.id === rating.id)!.average, 3, 'replaced, not added');
});

test('B5/B6 · a newer delivery is a new round; the owner sees each round per question', () => {
  const { g } = openRound('Search: round two', 60_000);
  const yn = getBrief(g)!.questions.find((q) => q.kind === 'yes_no')!;
  yesTo(g, 'Ann'); yesTo(g, 'Ben', { [yn.id]: { value: 'no', note: 'nothing filtered' } }); yesTo(g, 'Cy', { [yn.id]: { value: 'unsure' } });
  let s = roundSummary(g);
  assert.equal(s.rounds.length, 1);
  assert.equal(s.rounds[0].testers, 3);
  assert.deepEqual((({ yes, no, unsure }) => ({ yes, no, unsure }))(s.rounds[0].questions.find((q) => q.id === yn.id)!), { yes: 1, no: 1, unsure: 1 });

  const pv2 = preview(g, 0);
  const r2 = roundsForTester(P, T.Ann.id).find((x) => x.goalId === g)!;
  assert.equal(r2.deliveryKey, `preview:${pv2}`);
  assert.equal(r2.answered, false, 'asked again for the new version');
  yesTo(g, 'Ann'); yesTo(g, 'Ben');
  s = roundSummary(g);
  assert.equal(s.rounds.length, 2);
  assert.equal(s.rounds[0].deliveryKey, `preview:${pv2}`, 'newest first');
  assert.equal(s.rounds[0].questions.find((q) => q.id === yn.id)!.no, 0, 'Ben says it works now');
  assert.equal(s.rounds[1].questions.find((q) => q.id === yn.id)!.no, 1, 'the earlier round is kept');
  const view = projectView(P) as { rounds?: { goalId: string }[] };
  assert.ok(view.rounds?.some((x) => x.goalId === g), 'in the owner\'s view');
});

test('B7 · reach: one tester or several; for one, how many others did it fine', () => {
  const { g } = openRound('Export: reach');
  const yn = getBrief(g)!.questions.find((q) => q.kind === 'yes_no')!;
  yesTo(g, 'Ann'); yesTo(g, 'Ben'); yesTo(g, 'Cy');
  answerRound(P, T.Dee.id, g, { deliveryKey: roundsForTester(P, T.Dee.id).find((x) => x.goalId === g)!.deliveryKey, answers: { [yn.id]: { value: 'no', note: 'it did nothing' } } });
  const dee = listFeedback(P).find((f) => f.feature === g && f.testerId === T.Dee.id)!;
  const single = applyClassification(dee.id, { kind: 'bug', title: 'Export does nothing', summary: '', duplicateOf: '', sourceFeature: g, size: 'small', reason: '', cause: 'unclear', causeReason: '' });
  const reach = groupReach(single.groupId);
  assert.equal(reach.testers, 1);
  assert.equal(reach.spread, 'single');
  assert.equal(reach.othersFine, 3, 'Ann, Ben and Cy answered the same question "yes"');

  const other = createFeedback(P, T.Ann.id, { note: 'export button does nothing for me either', feature: g });
  applyClassification(other.id, { kind: 'bug', title: 'Export does nothing', summary: '', duplicateOf: single.groupId, sourceFeature: g, size: 'small', reason: '', cause: 'defect', causeReason: '' });
  assert.equal(groupReach(single.groupId).spread, 'several');
  assert.equal(groupReach(single.groupId).testers, 2);
});

test('B8 · the classifier says why; nothing is planned by itself — a second tester makes it a confirmed trend for the owner', () => {
  const ctx = { groupIds: new Set<string>(), featureIds: new Set<string>() };
  assert.equal(normaliseClassification({ kind: 'bug', title: 't', summary: '', size: 'small', reason: '', cause: 'usage', causeReason: 'others did it fine' }, ctx).value!.cause, 'usage');
  assert.equal(normaliseClassification({ kind: 'bug', title: 't', summary: '', size: 'small', reason: '' }, ctx).value!.cause, 'unclear', 'old answers still accepted');
  assert.match(normaliseClassification({ kind: 'bug', title: 't', size: 'small', cause: 'weather' }, ctx).notes.join(' '), /cause/);

  const { g } = openRound('Tags: usage');
  yesTo(g, 'Ann'); yesTo(g, 'Ben');
  const f = createFeedback(P, T.Cy.id, { note: 'I cannot find where to add a tag', feature: g });
  const prompt = classifyPrompt('req-x', getFeedback(f.id)!, { groups: [], features: [{ id: g, name: 'Tags: usage' }] });
  assert.match(prompt, /cause/);
  assert.match(prompt, /2 testers answered/i, 'the classifier sees the other testers\' answers');

  const usage = applyClassification(f.id, { kind: 'bug', title: 'Adding a tag is hard to find', summary: '', duplicateOf: '', sourceFeature: g, size: 'small', reason: '', cause: 'usage', causeReason: 'Two others added tags fine' });
  let grp = getGroup(usage.groupId)!;
  assert.equal(grp.pilotId, '', 'one tester, likely how it was used: waits for the owner');
  assert.equal(grp.cause, 'usage');
  assert.equal(grp.causeReason, 'Two others added tags fine');

  const f2 = createFeedback(P, T.Dee.id, { note: 'where do tags go?', feature: g });
  applyClassification(f2.id, { kind: 'bug', title: 'Adding a tag is hard to find', summary: '', duplicateOf: usage.groupId, sourceFeature: g, size: 'small', reason: '', cause: 'usage', causeReason: '' });
  grp = getGroup(usage.groupId)!;
  assert.equal(groupReach(usage.groupId).spread, 'several', 'a second tester: a trend');
  assert.equal(grp.pilotId, '', 'still the owner\'s call (REQUESTED: approve before feedback becomes a feature)');

  const defect = createFeedback(P, T.Ann.id, { note: 'the save button crashes', feature: g });
  const d = applyClassification(defect.id, { kind: 'bug', title: 'Save crashes', summary: '', duplicateOf: '', sourceFeature: g, size: 'small', reason: '', cause: 'defect', causeReason: '' });
  assert.equal(getGroup(d.groupId)!.pilotId, '', 'a defect waits for the owner too');
});

test('B9 · routes: the tester\'s own link only; the owner edits the brief', async () => {
  resetRateLimits();
  const { g } = openRound('Routes');
  const r = await fetch(`${base}/api/t/${KEY}/p/${T.Ann.token}/rounds`);
  assert.equal(r.status, 200);
  const round = ((await r.json()) as { rounds: { goalId: string; deliveryKey: string; questions: { id: string; kind: string }[]; link: string }[] }).rounds.find((x) => x.goalId === g)!;
  assert.ok(round && /^https:\/\/pv\.example\.com/.test(round.link), 'a link to try it, with their identity');
  assert.equal((await fetch(`${base}/api/t/${KEY}/p/not-a-token/rounds`)).status, 404);
  const page = await (await fetch(`${base}/api/t/${KEY}/p/${T.Ann.token}`, { headers: { Accept: 'text/html' } })).text();
  assert.match(page, /What to test/);
  assert.match(page, /'\/rounds'/, 'the page loads the rounds');
  assert.match(page, /\/answers'/, 'and sends the answers');
  const answers = Object.fromEntries(round.questions.map((q) => [q.id, { value: q.kind === 'yes_no' ? 'yes' : q.kind === 'rating' ? '5' : 'fine' }]));
  const post = await fetch(`${base}/api/t/${KEY}/p/${T.Ann.token}/rounds/${g}/answers`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ deliveryKey: round.deliveryKey, answers }) });
  assert.equal(post.status, 200, await post.clone().text());
  const bad = await fetch(`${base}/api/t/${KEY}/p/${T.Ann.token}/rounds/${g}/answers`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ deliveryKey: 'preview:x', answers }) });
  assert.equal(bad.status, 409);

  const put = await fetch(`${base}/api/tester/briefs/${g}`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer dev-token' }, body: JSON.stringify({ intro: 'Hi', steps: ['One'], questions: [{ text: 'Did it work?', kind: 'yes_no' }] }) });
  assert.equal(put.status, 200, await put.clone().text());
  assert.equal(getBrief(g)!.source, 'owner');
  const rewrite = await fetch(`${base}/api/tester/briefs/${g}/rewrite`, { method: 'POST', headers: { Authorization: 'Bearer dev-token' } });
  assert.equal(rewrite.status, 200);
  assert.equal(getBrief(g)!.source, 'criteria', 'back to the draft, and a cartridge asked again');
});

test('B10 · nothing written for an engineer reaches a tester', async () => {
  resetRateLimits();
  const theirs = async (g: string) => ((await (await fetch(`${base}/api/t/${KEY}/p/${T.Ann.token}/rounds`)).json()) as
    { rounds: { goalId: string; writing: boolean; intro: string; steps: string[]; questions: { text: string }[]; link: string }[] }).rounds.find((x) => x.goalId === g)!;
  const spec = /shall|AC-\d|Gallery search box before the list has arrived|filter the list and the count/;

  // 1. Being written: the tester is told so, can open it, and is asked nothing yet.
  const g = feature('Gallery: plain words'); preview(g); sweepBriefs();
  let r = await theirs(g);
  assert.equal(r.writing, true);
  assert.deepEqual([r.steps, r.questions], [[], []], 'no steps and no questions until they are written for a person');
  assert.match(r.intro, /being written/i);
  assert.match(r.link, /^https:\/\/pv\.example\.com/, 'they can still open it');
  assert.throws(() => answerRound(P, T.Ann.id, g, { deliveryKey: roundsForTester(P, T.Ann.id).find((x) => x.goalId === g)!.deliveryKey, answers: {} }), /being written/);

  // 2. A cartridge's brief that talks like a spec is sent back — each of the 5 ways it can.
  const rid = getBrief(g)!.requestId;
  const SPEC_TALK: [string, { steps?: string[]; q?: string; intro?: string }][] = [
    ['the criterion, copied', { q: 'Did the system filter the list and the count by that text?' }],
    ['a criterion number', { steps: ['Check AC-1 in the Gallery.'] }],
    ['a file name', { steps: ['Open Gallery.tsx and search.'] }],
    ['code', { steps: ['Run `npm run sandbox:check`.'] }],
    ['a command to run', { intro: 'Run npm test first.' }],
  ];
  for (const [what, o] of SPEC_TALK) {
    assert.throws(() => submitBrief(rid, { intro: o.intro ?? PLAIN.intro, steps: o.steps ?? PLAIN.steps, questions: [{ text: o.q ?? PLAIN.questions[0].text, kind: 'yes_no' }] }),
      /plain words/, `${what} is sent back`);
  }
  assert.equal((await theirs(g)).writing, true, 'still being written');

  // 3. Written: the tester gets the cartridge's words.
  submitBrief(rid, PLAIN);
  r = await theirs(g);
  assert.equal(r.writing, false);
  assert.deepEqual(r.steps, PLAIN.steps);
  assert.equal(r.questions[0].text, PLAIN.questions[0].text);

  // 4. Nobody could write it: the plain stand-in, with nothing of the criteria in it.
  const g2 = feature('Gallery: no writer'); preview(g2); sweepBriefs();
  failTesterRequest(getBrief(g2)!.requestId, 'the cartridge did not answer');
  r = await theirs(g2);
  assert.equal(r.writing, false);
  assert.ok(r.steps.length >= 1 && r.questions.length === 3);
  assert.doesNotMatch(JSON.stringify(r), spec);
  assert.match(getBrief(g2)!.error, /did not answer/, 'the owner is told why it is the stand-in');

  // 5. The page says what a round that is being written looks like.
  const page = await (await fetch(`${base}/api/t/${KEY}/p/${T.Ann.token}`, { headers: { Accept: 'text/html' } })).text();
  assert.match(page, /rd\.writing/);
});
