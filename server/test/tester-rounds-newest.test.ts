/**
 * EVERY ROUND IS TESTED ON THE NEWEST VERSION (2026-12-16).
 *
 * REQUESTED: "make every round point at the newest version and therefore it could show regression
 * if your code regresses a previously untested feature. But the user who hasn't provided feedback
 * would see all the tests he hasn't completed." — the owner moves on to the next feature before
 * testers finish the last one.
 *
 * Before: a round opened its own feature's preview — the code as it was the day that feature was
 * done — and the round disappeared when that preview expired.
 *
 *   N1 3 features delivered one after the other: all 3 rounds open the newest preview
 *   N2 a feature whose code is NOT in the newest version (another branch) keeps its own preview
 *   N3 a feature whose own preview has expired is still to test while a newer one has its code —
 *      and is gone when nothing running has it
 *   N4 answers: answering once is enough (a later feature does not ask again); what is not answered
 *      comes first; the answer and a "No" record the version that was really opened
 *   N5 the same feature delivered again is still a new round — asked again
 *   N6 builds follow the same rule as previews
 *   N8 features built in place and never committed (each delivery is a snapshot of the folder, and
 *      one snapshot is not in the next one's history): the earlier feature still opens the newest —
 *      a later snapshot, or a later commit of that folder; a branch that left before it does not count
 *   N7 the page: every round has its link, a preview that rounds already open is not listed again,
 *      and an answered round is folded away
 *      (2026-12-19, "the tester screen gets quickly too busy … easier to browse": every row is now
 *      folded except the first one still to test, and a row opens by its name, not by a
 *      "Change my answers" button — test/tester-page-rows.test.ts. What N7 asks is unchanged.)
 */
import './helpers/isolated-db.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import express from 'express';
import type { Server } from 'node:http';
import { JSDOM } from 'jsdom';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-newest-'));
process.env.NEONCORE_TESTER_DIR = path.join(TMP, 'shots');

import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import { fleetAuth } from '../src/lib/auth.ts';
import { testerPublicRouter, resetRateLimits } from '../src/routes/tester.ts';
import { enableTesting, updateTesterProject, addTester, getTesterProject, listFeedback } from '../src/lib/tester/store.ts';
import { setTesterSender } from '../src/lib/tester/classify.ts';
import { setBriefByOwner, answerRound, roundsForTester } from '../src/lib/tester/briefs.ts';
import { testerPage } from '../src/lib/tester/page.ts';
import { folderCommit } from '../src/lib/tester/hub.ts';
import { stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';

installStubIO();
setTesterSender(() => ({ ok: true }));

// A real repository: main is a → b → c, and "side" leaves main at a.
const REPO = path.join(TMP, 'repo');
fs.mkdirSync(REPO);
const git = (...args: string[]) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
git('init', '-q', '-b', 'main');
const commit = (name: string) => { fs.writeFileSync(path.join(REPO, `${name}.txt`), name); git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', name); return git('rev-parse', 'HEAD'); };
const A = commit('a'); const B = commit('b'); const C = commit('c');
git('checkout', '-q', '-b', 'side', A);
const D = commit('d');
git('checkout', '-q', 'main');

const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
const P = 'nw-proj';
db.prepare(`INSERT INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, 'Studio', ?, ?, ?)`).run(P, REPO, iso(), iso());

function feature(id: string, name: string, doneMsAgo: number) {
  db.prepare(`INSERT INTO goals (id, name, status, created_at, updated_at, project_id, origin, done_at) VALUES (?, ?, 'achieved', ?, ?, ?, 'planned', ?)`).run(id, name, iso(), iso(), P, iso(doneMsAgo));
  setBriefByOwner(id, { intro: `${name} is new.`, steps: [`Open ${name}`], questions: [{ text: `Did ${name} work?`, kind: 'yes_no' }] });
}
function preview(id: string, goalId: string, sha: string, msAgo: number, status = 'live') {
  db.prepare(`INSERT INTO tester_previews (id, project_id, slug, feature_name, feature_goal_id, repo_path, commit_sha, status, public_url, created_at, updated_at, expires_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, P, id, goalId, goalId, REPO, sha, status, `https://${id}.example`, iso(msAgo), iso(msAgo), iso(-86_400_000));
}
function release(id: string, goalId: string, sha: string, version: string, msAgo: number) {
  db.prepare(`INSERT INTO tester_releases (id, project_id, seq, version, feature_goal_id, repo_path, commit_sha, status, files, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?, 'ready', ?, ?, ?)`).run(id, P, Number(id.replace(/\D/g, '')) || 1, version, goalId, REPO, sha, JSON.stringify([{ platform: 'mac', name: 'app.dmg' }]), iso(msAgo), iso(msAgo));
}
const stop = (id: string) => db.prepare(`UPDATE tester_previews SET status = 'stopped' WHERE id = ?`).run(id);

let server: Server; let base = ''; let KEY = '';
const T: Record<string, { id: string; token: string }> = {};
before(async () => {
  const app = express();
  app.use(express.json());
  app.use(fleetAuth());
  app.use('/api/t', testerPublicRouter);
  base = await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`)); });
  process.env.NEONCORE_URL = base;
  enableTesting(P);
  updateTesterProject(P, { recipe: { command: 'npm run dev' } });
  KEY = getTesterProject(P)!.key;
  for (const name of ['Ann', 'Ben']) { const t = addTester(P, name); T[name] = { id: t.id, token: t.token }; }
  // Three features done and delivered one after the other, and one on a branch of its own.
  feature('nw-a', 'Albums', 400_000); preview('nw-pa', 'nw-a', A, 300_000);
});
after(() => { server?.close(); stopGoalPilotRunner(); fs.rmSync(TMP, { recursive: true, force: true }); });

interface Row { goalId: string; link: string; version: string; deliveryKey: string; previewId: string; ownPreviewId: string; kind: string; answered: boolean }
const rounds = async (who: string) => { resetRateLimits(); return ((await (await fetch(`${base}/api/t/${KEY}/p/${T[who].token}/rounds`)).json()) as { rounds: Row[] }).rounds; };
const of = (rows: Row[], goalId: string) => rows.find((r) => r.goalId === goalId);
const opens = (r: Row | undefined) => (r ? new URL(r.link).host : 'no round');

test('N4a · before anything newer exists: Ann answers Albums on its own preview', async () => {
  const r = of(await rounds('Ann'), 'nw-a')!;
  assert.equal(opens(r), 'nw-pa.example');
  assert.deepEqual(answerRound(P, T.Ann.id, 'nw-a', { deliveryKey: r.deliveryKey, answers: { q1: { value: 'yes' } } }), { ok: true, reported: 0 });
});

test('N1 · 3 features delivered one after the other: all 3 rounds open the newest preview', async () => {
  feature('nw-b', 'Sharing', 250_000); preview('nw-pb', 'nw-b', B, 200_000);
  feature('nw-c', 'Export', 150_000); preview('nw-pc', 'nw-c', C, 100_000);
  const rows = await rounds('Ben');
  const FEATURES = ['nw-a', 'nw-b', 'nw-c'];
  assert.equal(FEATURES.length, 3);
  for (const g of FEATURES) {
    const r = of(rows, g);
    assert.equal(opens(r), 'nw-pc.example', `${g} opens the newest preview`);
    assert.equal(r!.version, C.slice(0, 7), `${g}: the version it is tested on`);
    assert.equal(r!.previewId, 'nw-pc', g);
  }
  assert.deepEqual(FEATURES.map((g) => of(rows, g)!.ownPreviewId), ['nw-pa', 'nw-pb', 'nw-pc'], 'each still knows its own delivery');
  assert.deepEqual(FEATURES.map((g) => of(rows, g)!.deliveryKey), ['preview:nw-pa', 'preview:nw-pb', 'preview:nw-pc'], 'and is counted under it');
});

test('N2 · a feature whose code is not in the newest version keeps its own preview', async () => {
  feature('nw-d', 'Side work', 90_000); preview('nw-pd', 'nw-d', D, 50_000);
  const rows = await rounds('Ben');
  assert.equal(opens(of(rows, 'nw-d')), 'nw-pd.example', 'its own — nothing else has its code');
  // … and that newer preview, which lacks b and c, does not take the others over.
  for (const g of ['nw-b', 'nw-c']) assert.equal(opens(of(rows, g)), 'nw-pc.example', g);
  // Albums (commit a) is in both lines: it goes to the newest of them.
  assert.equal(opens(of(rows, 'nw-a')), 'nw-pd.example');
  stop('nw-pd');
  assert.equal(opens(of(await rounds('Ben'), 'nw-d')), 'no round', 'nothing running has its code');
});

test('N3 · a feature whose own preview expired is still to test while a newer one has its code', async () => {
  stop('nw-pa'); stop('nw-pb');
  let rows = await rounds('Ben');
  for (const g of ['nw-a', 'nw-b', 'nw-c']) assert.equal(opens(of(rows, g)), 'nw-pc.example', `${g} is still to test`);
  stop('nw-pc');
  rows = await rounds('Ben');
  assert.deepEqual(rows.map((r) => r.goalId), [], 'nothing is running: nothing to test');
  db.prepare(`UPDATE tester_previews SET status = 'live' WHERE id = 'nw-pc'`).run();
});

test('N4 · answering once is enough; what is not answered comes first; the answer records the version opened', async () => {
  const ann = await rounds('Ann');
  assert.deepEqual(ann.map((r) => [r.goalId, r.answered]), [['nw-c', false], ['nw-b', false], ['nw-a', true]], 'not answered first (newest first), then the answered one');
  assert.equal(of(ann, 'nw-a')!.deliveryKey, 'preview:nw-pa', 'the round she answered — two features later');

  const ben = await rounds('Ben');
  assert.deepEqual(ben.map((r) => r.answered), [false, false, false]);
  const r = of(ben, 'nw-a')!;
  assert.deepEqual(answerRound(P, T.Ben.id, 'nw-a', { deliveryKey: r.deliveryKey, answers: { q1: { value: 'no', note: 'albums are empty now' } } }), { ok: true, reported: 1 });
  const row = db.prepare(`SELECT version, delivery_key FROM tester_answers WHERE goal_id = 'nw-a' AND tester_id = ?`).get(T.Ben.id) as { version: string; delivery_key: string };
  assert.deepEqual(row, { version: C.slice(0, 7), delivery_key: 'preview:nw-pa' }, 'tested on c, counted with Albums');
  const fb = listFeedback(P).find((f) => f.testerId === T.Ben.id)!;
  assert.equal(fb.build, C.slice(0, 7), 'the regression names the version it showed up in');
  assert.match(fb.note, new RegExp(C.slice(0, 7)));
  assert.equal(of(await rounds('Ben'), 'nw-a')!.answered, true);
});

test('N5 · the same feature delivered again is a new round — asked again, and the old page is told', async () => {
  const old = of(await rounds('Ann'), 'nw-a')!;
  db.prepare(`UPDATE goals SET done_at = ? WHERE id = 'nw-a'`).run(iso(20_000));
  const E = (() => { git('checkout', '-q', 'main'); return commit('e'); })();
  preview('nw-pa2', 'nw-a', E, 10_000);
  const r = of(await rounds('Ann'), 'nw-a')!;
  assert.deepEqual([r.deliveryKey, r.answered, opens(r)], ['preview:nw-pa2', false, 'nw-pa2.example']);
  assert.throws(() => answerRound(P, T.Ann.id, 'nw-a', { deliveryKey: old.deliveryKey, answers: { q1: { value: 'yes' } } }), /newer version/);
  // … and now the newest version is that one: the other rounds follow it.
  for (const g of ['nw-b', 'nw-c']) assert.equal(opens(of(await rounds('Ann'), g)), 'nw-pa2.example', g);
});

test('N6 · builds follow the same rule: the newest build that has the feature', async () => {
  feature('nw-x', 'Offline mode', 400_000); release('nw-r1', 'nw-x', A, '1.0.0-tester.1', 300_000);
  feature('nw-y', 'Widgets', 250_000); release('nw-r2', 'nw-y', C, '1.0.0-tester.2', 200_000);
  feature('nw-z', 'Side build', 150_000); release('nw-r3', 'nw-z', D, '1.0.0-tester.3', 100_000);
  const rows = roundsForTester(P, T.Ben.id);
  const WANT: [string, string, string][] = [
    // Offline mode (a) is in every build: the newest. Widgets (c) is not in the side build: its own.
    ['nw-x', '1.0.0-tester.3', 'release:nw-r1'], ['nw-y', '1.0.0-tester.2', 'release:nw-r2'], ['nw-z', '1.0.0-tester.3', 'release:nw-r3'],
  ];
  assert.equal(WANT.length, 3);
  for (const [g, version, key] of WANT) {
    const r = rows.find((x) => x.goalId === g)!;
    assert.deepEqual([r.version, r.deliveryKey, r.open.kind], [version, key, 'build'], g);
  }
});

test('N8 · features built in place, never committed: the earlier one still opens the newest snapshot of the folder', async () => {
  for (const id of ['nw-pa2', 'nw-pc']) stop(id);
  git('checkout', '-q', 'main');
  const head = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(REPO, 'skills.txt'), 'feature one, not committed');
  const S1 = folderCommit(REPO, 'nw-s1');
  fs.writeFileSync(path.join(REPO, 'memory.txt'), 'feature two, not committed either');
  const S2 = folderCommit(REPO, 'nw-s2');
  assert.notEqual(S1, head); assert.notEqual(S2, S1);
  assert.throws(() => git('merge-base', '--is-ancestor', S1, S2), 'the first snapshot is not in the second one\'s history');
  feature('nw-s1', 'Skills', 9_000); preview('nw-ps1', 'nw-s1', S1, 8_000);
  feature('nw-s2', 'Memory', 7_000); preview('nw-ps2', 'nw-s2', S2, 6_000);
  let rows = await rounds('Ben');
  assert.deepEqual(['nw-s1', 'nw-s2'].map((g) => opens(of(rows, g))), ['nw-ps2.example', 'nw-ps2.example'], 'a later snapshot of the same folder');

  // The owner commits the folder; the next feature is delivered from that commit.
  git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'both features');
  feature('nw-s3', 'Themes', 5_000); preview('nw-ps3', 'nw-s3', git('rev-parse', 'HEAD'), 4_000);
  rows = await rounds('Ben');
  assert.deepEqual(['nw-s1', 'nw-s2', 'nw-s3'].map((g) => opens(of(rows, g))), ['nw-ps3.example', 'nw-ps3.example', 'nw-ps3.example'], 'a later commit of that folder');

  // A branch that left main before the snapshot was taken does not have it.
  preview('nw-pside', '', D, 1_000);
  rows = await rounds('Ben');
  assert.deepEqual(['nw-s1', 'nw-s2', 'nw-s3'].map((g) => opens(of(rows, g))), ['nw-ps3.example', 'nw-ps3.example', 'nw-ps3.example'], 'not the side branch');
  stop('nw-pside');
});

test('N7 · the page: every round has its link, a preview rounds already open is not listed again, an answered round is folded', async () => {
  const L = 'https://newest.example/?nc_key=K&nc_tester=tok-1';
  const round = (goalId: string, feature: string, own: string, answered: boolean) => ({
    goalId, feature, version: 'ccc3333', deliveryKey: `preview:${own}`, kind: 'preview', writing: false, link: L, previewId: 'p3', ownPreviewId: own,
    intro: '', steps: [`Open ${feature}`], questions: [{ id: 'q1', text: `Did ${feature} work?`, kind: 'yes_no' }], answered, answers: answered ? { q1: { value: 'yes', note: '' } } : {},
  });
  const DATA: Record<string, unknown> = {
    '/rounds': { rounds: [round('g3', 'Export', 'p3', false), round('g2', 'Sharing', 'p2', false), round('g1', 'Albums', 'p1', true)] },
    '/previews': { previews: [
      { id: 'p3', feature: 'Export', changes: '', builtAt: '2026-12-16T12:00:00Z', link: L, phones: ['ios'] },
      { id: 'p2', feature: 'Sharing', changes: '', builtAt: '2026-12-16T11:00:00Z', link: 'https://older.example/?nc_key=K&nc_tester=tok-1', phones: [] },
      { id: 'p9', feature: 'A branch by hand', changes: '', builtAt: '2026-12-16T10:00:00Z', link: 'https://hand.example/?nc_key=K&nc_tester=tok-1', phones: [] },
    ] },
  };
  const dom = new JSDOM(testerPage({ projectName: 'Studio', testerName: 'Rae', appUrl: '', token: 'tok-1' }), {
    url: 'https://t.example/api/t/K/p/tok-1', runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(w) {
      (w as unknown as { fetch: unknown }).fetch = (url: string) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(DATA[String(url).replace('/api/t/K/p/tok-1', '')] ?? {}) });
    },
  });
  await new Promise((r) => setTimeout(r, 30));
  const cards = [...dom.window.document.querySelectorAll('#rounds > .card')] as HTMLElement[];
  assert.deepEqual(cards.map((c) => c.querySelector('strong')!.textContent), ['Export', 'Sharing', 'Albums', 'A branch by hand'], 'the 3 rounds, then the one preview no round opens — "Sharing" is not listed twice');
  assert.deepEqual(cards.slice(0, 3).map((c) => c.querySelector('a')!.getAttribute('href')), [L, L, L], 'each round opens the newest version');
  assert.deepEqual(cards.slice(0, 3).map((c) => [...c.querySelectorAll('button')].some((b) => b.textContent === 'Try on an iPhone')), [true, true, true], 'and each can be tried on its phone');
  const visible = (c: HTMLElement) => !c.querySelector('ol.steps')!.closest('[hidden]');
  assert.deepEqual(cards.slice(0, 3).map(visible), [true, false, false], 'the answered one is folded away — and so is all but the first still to test');
  assert.match(cards[2].textContent!, /You answered this/);
  const show = cards[2].querySelector('button')!;
  assert.ok(show.contains(cards[2].querySelector('strong')), 'its name opens it');
  show.click();
  assert.equal(visible(cards[2]), true, 'and opens again to change an answer');
  assert.ok([...cards[2].querySelectorAll('button')].some((b) => b.textContent === 'Update my answers'));
  dom.window.close();
});
