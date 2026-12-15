/**
 * THE TESTER LOOP (Stage 1) — feedback in, plan out.
 *   - the tester routes are exempt from fleet auth, the owner's are not;
 *   - the project key, the personal link, revoking either, CORS for registered origins only,
 *     rate limits, the 2 MB screenshot cap;
 *   - classify → conservative grouping → a balanced, small feature plan that stops at the plan;
 *   - what the tester sees, derived from state (planned → building → fixed, won't fix, needs info);
 *   - Needs-you items for the owner; the tunnel's gateway passes /api/t/* only; a placeholder fleet
 *     token refuses the tunnel; retention; one-tap approve uses the project's repos.
 */
import './helpers/isolated-db.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import type { Server } from 'node:http';

process.env.NEONCORE_TESTER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-tester-'));

import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import { fleetAuth } from '../src/lib/auth.ts';
import testerRouter, { testerPublicRouter, resetRateLimits, LIMITS, mayRotate } from '../src/routes/tester.ts';
import { setTesterSender, sweepTesterRequests, requestsOfFeedback, normaliseClassification, failTesterRequest } from '../src/lib/tester/classify.ts';
import { getFeedback, listFeedback, sweepRetention, screenshotDir } from '../src/lib/tester/store.ts';
import { getGroup, listGroups, itemStatus, statusFromPhase } from '../src/lib/tester/groups.ts';
import { createGateway, isPlaceholderToken, enableTunnel } from '../src/lib/tester/tunnel.ts';
import { needsYou } from '../src/lib/needs-you.ts';
import { getPilot } from '../src/lib/goal-pilot.ts';
import { defaultRepos, stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';
import { setProjectCartridges } from '../src/lib/resolve-agent.ts';

const io = installStubIO();
const sent: { agentId: string; prompt: string }[] = [];
setTesterSender((agentId, prompt) => { sent.push({ agentId, prompt }); return { ok: true }; });

const now = () => new Date().toISOString();
const PROJECT = 'proj-tester';
const REPO = '/tmp/nc-tester-repo';
db.prepare(`INSERT INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, 'Studio', ?, ?, ?)`).run(PROJECT, REPO, now(), now());
setProjectCartridges(PROJECT, [REPO]);
db.prepare(`INSERT INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, agent_type) VALUES ('cart-1', 'mac/studio', 'mac', ?, 'studio', 'idle', ?, 'claude')`).run(REPO, now());
io.connect('cart-1');
db.prepare(`INSERT INTO qa_targets (id, project_id, name, base_url, created_at, updated_at) VALUES ('qt-1', ?, 'Studio', 'http://localhost:8188/studio/', ?, ?)`).run(PROJECT, now(), now());
// A feature the feedback can be about.
db.prepare(`INSERT INTO goals (id, name, project_id, status, created_at, updated_at) VALUES ('feat-sort', 'Gallery sort', ?, 'achieved', ?, ?)`).run(PROJECT, now(), now());
db.prepare(`INSERT INTO goals (id, name, project_id, status, created_at, updated_at) VALUES ('feat-search', 'Characters search', ?, 'achieved', ?, ?)`).run(PROJECT, now(), now());

let server: Server; let base = '';
before(async () => {
  const app = express();
  app.use(express.json({ limit: '25mb' }));
  app.use(fleetAuth());
  app.use('/api/t', testerPublicRouter);
  app.use('/api/tester', testerRouter);
  base = await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`)); });
});
after(() => { server.close(); stopGoalPilotRunner(); });

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}${route}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json: any = text; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, headers: res.headers };
}

let KEY = ''; let TOKEN = ''; let TESTER = '';

test('turning testing on makes a key, takes the QA target\'s origin, and names a tester with a personal link', async () => {
  const on = await call('POST', `/api/tester/projects/${PROJECT}/enable`);
  assert.equal(on.status, 200, JSON.stringify(on.json));
  KEY = on.json.project.key;
  assert.ok(KEY.length >= 20);
  assert.deepEqual(on.json.project.origins, ['http://localhost:8188']);
  assert.match(on.json.snippet, new RegExp(`/api/t/${KEY}/feedback\\.js`));
  const t = await call('POST', `/api/tester/projects/${PROJECT}/testers`, { name: 'Rae' });
  assert.equal(t.status, 200);
  TESTER = t.json.testers[0].id; TOKEN = t.json.testers[0].token;
  assert.match(t.json.testers[0].link, new RegExp(`/api/t/${KEY}/p/${TOKEN}$`));
});

test('the tester routes are exempt from fleet auth; the owner\'s are not', async () => {
  db.prepare(`INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('fleet_token', 'a-real-looking-fleet-token-0123456789', ?)`).run(now());
  const wrong = { Authorization: 'Bearer nope' };
  assert.equal((await call('GET', `/api/t/${KEY}/feedback.js`, undefined, wrong)).status, 200);
  assert.equal((await call('GET', `/api/tester/projects/${PROJECT}`, undefined, wrong)).status, 401);
  const js = await call('GET', `/api/t/${KEY}/feedback.js`);
  assert.match(js.json, /NeonCore tester feedback/);
  assert.equal((await call('GET', '/api/t/not-a-key/feedback.js')).status, 404);
});

test('CORS: a registered app origin may post and is echoed; any other origin is refused', async () => {
  resetRateLimits();
  const ok = await call('POST', `/api/t/${KEY}/feedback`, { note: 'Oldest first still shows newest first', url: `http://localhost:8188/studio/?nc_tester=${TOKEN}#gallery`, build: 'b1', feature: 'feat-sort', tester: TOKEN }, { Origin: 'http://localhost:8188' });
  assert.equal(ok.status, 201, JSON.stringify(ok.json));
  assert.equal(ok.headers.get('access-control-allow-origin'), 'http://localhost:8188');
  assert.match(ok.json.page, new RegExp(`/p/${TOKEN}$`));
  const f = getFeedback(ok.json.id)!;
  assert.equal(f.testerId, TESTER);
  assert.equal(f.url, 'http://localhost:8188/studio/#gallery');
  assert.equal(f.feature, 'feat-sort');
  const bad = await call('POST', `/api/t/${KEY}/feedback`, { note: 'x' }, { Origin: 'https://evil.example' });
  assert.equal(bad.status, 403);
  assert.equal(bad.headers.get('access-control-allow-origin'), null);
  const pre = await fetch(`${base}/api/t/${KEY}/feedback`, { method: 'OPTIONS', headers: { Origin: 'http://localhost:8188', 'Access-Control-Request-Method': 'POST' } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), 'http://localhost:8188');
});

test('a screenshot is kept as a file, capped at 2 MB, images only; an empty note is refused', async () => {
  resetRateLimits();
  const png = `data:image/png;base64,${Buffer.from('fake-png-bytes').toString('base64')}`;
  const ok = await call('POST', `/api/t/${KEY}/feedback`, { note: 'with a picture', screenshot: png });
  assert.equal(ok.status, 201);
  const f = getFeedback(ok.json.id)!;
  assert.ok(fs.existsSync(path.join(screenshotDir(), f.screenshot)));
  assert.equal(f.testerId, '', 'no token → anonymous');
  const big = `data:image/jpeg;base64,${Buffer.alloc(2 * 1024 * 1024 + 10).toString('base64')}`;
  assert.equal((await call('POST', `/api/t/${KEY}/feedback`, { note: 'big', screenshot: big })).status, 413);
  assert.equal((await call('POST', `/api/t/${KEY}/feedback`, { note: 'svg', screenshot: 'data:image/svg+xml;base64,PHN2Zz4=' })).status, 400);
  assert.equal((await call('POST', `/api/t/${KEY}/feedback`, { note: '   ' })).status, 400);
  const shot = await call('GET', `/api/tester/feedback/${f.id}/screenshot`);
  assert.equal(shot.status, 200);
  // The screenshot from the first test's item is absent: 404, not a crash.
  db.prepare(`DELETE FROM tester_feedback WHERE id = ?`).run(f.id);
});

test('rate limits per tester and per key answer 429', async () => {
  resetRateLimits();
  for (let i = 0; i < LIMITS.testerPerHour; i++) {
    const r = await call('POST', `/api/t/${KEY}/p/${TOKEN}/feedback`, { note: `n${i}` });
    assert.equal(r.status, 201);
  }
  assert.equal((await call('POST', `/api/t/${KEY}/p/${TOKEN}/feedback`, { note: 'one more' })).status, 429);
  db.prepare(`DELETE FROM tester_feedback WHERE note LIKE 'n%' AND note != 'Oldest first still shows newest first'`).run();
  resetRateLimits();
});

let FIRST = ''; let GROUP = '';
test('classify: a request per new item, fenced as untrusted; unknown fields are refused', async () => {
  FIRST = listFeedback(PROJECT).find((f) => f.note.startsWith('Oldest first'))!.id;
  sweepTesterRequests();
  const reqs = requestsOfFeedback(FIRST);
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].agentId, 'cart-1');
  assert.equal(getFeedback(FIRST)!.state, 'classifying');
  const prompt = sent.find((s) => s.prompt.includes(reqs[0].id))!.prompt;
  assert.match(prompt, /UNTRUSTED DATA/);
  assert.match(prompt, /untrusted tester feedback 1 of 1/);
  assert.match(prompt, /feat-sort Gallery sort/);
  const bad = await call('POST', `/api/tester/requests/${reqs[0].id}/submit`, { result: { kind: 'bug', title: 't', secret: 1 } });
  assert.equal(bad.status, 422);
  assert.match(bad.json.error, /secret/);
  const badKind = await call('POST', `/api/tester/requests/${reqs[0].id}/submit`, { result: { kind: 'feature', title: 't' } });
  assert.equal(badKind.status, 422);
});

test('a bug becomes a group that waits for the owner; on their word, a balanced, small feature plan — scoping starts, nothing is built', async () => {
  const req = requestsOfFeedback(FIRST)[0];
  const ok = await call('POST', `/api/tester/requests/${req.id}/submit`, { result: { kind: 'bug', title: 'Gallery: Oldest first sorts newest first', summary: 'The sort choice is ignored.', sourceFeature: 'feat-search', size: 'small', reason: 'clear bug' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  GROUP = ok.json.groupId;
  let g = getGroup(GROUP)!;
  assert.equal(g.kind, 'bug');
  assert.equal(g.sourceFeature, 'feat-sort', 'the app\'s own feature id wins over the cartridge\'s guess');
  // REQUESTED 2026-12-15: "I should approve if a new feature needs to be created from feedback".
  assert.equal(g.pilotId, '', 'no feature until the owner decides');
  assert.match(ok.json.message, /waits for the owner/);
  assert.ok(needsYou().some((i) => i.key === `tester:group:${GROUP}:decide`));
  const planned = await call('POST', `/api/tester/groups/${GROUP}/plan`, {});
  assert.equal(planned.status, 200, JSON.stringify(planned.json));
  g = getGroup(GROUP)!;
  assert.ok(g.pilotId && g.goalId);
  assert.ok(!needsYou().some((i) => i.key === `tester:group:${GROUP}:decide`), 'decided');
  const pilot = getPilot(g.pilotId)!;
  assert.equal(pilot.involvement ?? pilot.intake.involvement, 'balanced');
  assert.equal(pilot.intake.workType, 'bug');
  assert.equal(pilot.intake.size, 'small');
  assert.equal(pilot.phase, 'scoping');
  assert.match(pilot.intake.context, /untrusted tester feedback/);
  const goal = db.prepare('SELECT project_id FROM goals WHERE id = ?').get(g.goalId) as { project_id: string };
  assert.equal(goal.project_id, PROJECT);
  assert.equal(itemStatus(getFeedback(FIRST)!), 'planned');
});

async function newItem(note: string, feature = ''): Promise<string> {
  resetRateLimits();
  const r = await call('POST', `/api/t/${KEY}/p/${TOKEN}/feedback`, { note, feature });
  assert.equal(r.status, 201);
  sweepTesterRequests();
  return r.json.id;
}

test('grouping is conservative: a named duplicate on the same feature joins; on another feature it starts its own', async () => {
  const dup = await newItem('Sorting by oldest does nothing', 'Gallery sort');
  const r1 = requestsOfFeedback(dup).at(-1)!;
  // The previous request for the same cartridge is still in flight until answered — answered now.
  const j = await call('POST', `/api/tester/requests/${r1.id}/submit`, { result: { kind: 'bug', title: 'Same', duplicateOf: GROUP, size: 'small' } });
  assert.equal(j.status, 200, JSON.stringify(j.json));
  assert.equal(j.json.groupId, GROUP);
  assert.match(j.json.message, /Added to the open group/);
  assert.equal(listGroups(PROJECT).filter((g) => g.pilotId).length, 1, 'a duplicate makes no second plan');

  const other = await newItem('Search box ignores me', 'feat-search');
  sweepTesterRequests();
  const r2 = requestsOfFeedback(other).at(-1)!;
  const k = await call('POST', `/api/tester/requests/${r2.id}/submit`, { result: { kind: 'bug', title: 'Search ignored', duplicateOf: GROUP } });
  assert.notEqual(k.json.groupId, GROUP);
});

test('noise is closed as won\'t fix; a question waits for the owner in Needs-you', async () => {
  const n = await newItem('test 123');
  sweepTesterRequests();
  const rn = requestsOfFeedback(n).at(-1)!;
  await call('POST', `/api/tester/requests/${rn.id}/submit`, { result: { kind: 'noise', reason: 'a test message' } });
  assert.equal(itemStatus(getFeedback(n)!), 'wont_fix');

  const q = await newItem('How do I export a picture?');
  sweepTesterRequests();
  const rq = requestsOfFeedback(q).at(-1)!;
  const out = await call('POST', `/api/tester/requests/${rq.id}/submit`, { result: { kind: 'question', title: 'How to export a picture' } });
  assert.ok(!getGroup(out.json.groupId)!.pilotId, 'a question is not planned');
  assert.ok(needsYou().some((i) => i.kind === 'feedback' && i.key.includes(out.json.groupId)));
  // The owner answers and closes it: the tester sees "Answered" with the note.
  await call('POST', `/api/tester/feedback/${q}/messages`, { text: 'Right-click → Save image.' });
  assert.ok(!needsYou().some((i) => i.key.includes(out.json.groupId)));
  await call('POST', `/api/tester/groups/${out.json.groupId}/close`, { how: 'closed', note: 'Right-click → Save image.' });
  assert.equal(itemStatus(getFeedback(q)!), 'answered');
});

test('what the tester sees follows the plan: planned → building → fixed; a question from the owner is "needs info"', async () => {
  assert.equal(statusFromPhase('proposed'), 'planned');
  assert.equal(statusFromPhase('running'), 'building');
  assert.equal(statusFromPhase('completed'), 'fixed');
  const g = getGroup(GROUP)!;
  await call('POST', `/api/tester/feedback/${FIRST}/messages`, { text: 'Which browser were you in?' });
  assert.equal(itemStatus(getFeedback(FIRST)!), 'needs_info');
  const page = await call('GET', `/api/t/${KEY}/p/${TOKEN}/items`);
  const mine = page.json.items.find((i: any) => i.id === FIRST);
  assert.equal(mine.status, 'needs_info');
  assert.equal(mine.console, undefined, 'the tester never sees the console capture');
  const reply = await call('POST', `/api/t/${KEY}/p/${TOKEN}/items/${FIRST}/reply`, { text: 'Safari' });
  assert.equal(reply.status, 201);
  assert.ok(needsYou().some((i) => i.kind === 'feedback' && i.what.includes('Safari')));
  db.prepare(`UPDATE goal_pilots SET phase = 'running' WHERE id = ?`).run(g.pilotId);
  assert.equal(itemStatus(getFeedback(FIRST)!), 'building');
  db.prepare(`UPDATE goal_pilots SET phase = 'completed' WHERE id = ?`).run(g.pilotId);
  assert.equal(itemStatus(getFeedback(FIRST)!), 'fixed');
  // A finished group takes no more duplicates.
  const later = await newItem('Oldest first broken again', 'feat-sort');
  sweepTesterRequests();
  const r = requestsOfFeedback(later).at(-1)!;
  const out = await call('POST', `/api/tester/requests/${r.id}/submit`, { result: { kind: 'bug', title: 'Again', duplicateOf: GROUP } });
  assert.equal(out.status, 200);
  assert.notEqual(out.json.groupId, GROUP);
});

test('an item that could not be classified is a Needs-you item, and retry asks again', async () => {
  const f = await newItem('Something odd');
  sweepTesterRequests();
  const r = requestsOfFeedback(f).at(-1)!;
  failTesterRequest(r.id, 'the cartridge finished without classifying it');
  assert.equal(getFeedback(f)!.state, 'failed');
  assert.ok(needsYou().some((i) => i.key === `tester:${f}:failed`));
  const again = await call('POST', `/api/tester/feedback/${f}/retry`);
  assert.equal(again.status, 200);
  assert.equal(getFeedback(f)!.state, 'classifying');
});

test('revoking: a tester\'s page goes, their items stay; the project key stops intake with 410', async () => {
  const before = listFeedback(PROJECT).filter((f) => f.testerId === TESTER).length;
  await call('POST', `/api/tester/testers/${TESTER}/revoke`);
  assert.equal((await call('GET', `/api/t/${KEY}/p/${TOKEN}/items`)).status, 404);
  assert.equal(listFeedback(PROJECT).filter((f) => f.testerId === TESTER).length, before);
  await call('POST', `/api/tester/projects/${PROJECT}/revoke-key`);
  resetRateLimits();
  assert.equal((await call('POST', `/api/t/${KEY}/feedback`, { note: 'after revoke' })).status, 410);
  assert.equal((await call('GET', `/api/t/${KEY}/feedback.js`)).status, 410);
  const re = await call('POST', `/api/tester/projects/${PROJECT}/enable`);
  assert.notEqual(re.json.project.key, KEY, 're-enabling issues a new key');
});

test('validation of a classification: unknown groups and features are dropped, not trusted', () => {
  const out = normaliseClassification({ kind: 'bug', title: 'x', duplicateOf: 'nope', sourceFeature: 'other', size: 'huge' }, { groupIds: new Set(), featureIds: new Set() });
  assert.ok(out.value);
  assert.equal(out.value!.duplicateOf, '');
  assert.equal(out.value!.sourceFeature, '');
  assert.equal(out.value!.size, 'small');
  assert.equal(out.notes.length, 3);
});

test('the gateway passes /api/t/* only, strips credentials, and refuses dotted paths', async () => {
  const seen: { url: string; auth?: string; cookie?: string }[] = [];
  const upstream = http.createServer((req, res) => { seen.push({ url: req.url!, auth: req.headers.authorization, cookie: req.headers.cookie }); res.end('ok'); });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
  const gw = createGateway(`http://127.0.0.1:${(upstream.address() as { port: number }).port}`);
  await new Promise<void>((r) => gw.listen(0, '127.0.0.1', () => r()));
  const g = `http://127.0.0.1:${(gw.address() as { port: number }).port}`;
  const pass = await fetch(`${g}/api/t/abc/feedback.js`, { headers: { Authorization: 'Bearer x', Cookie: 'a=b' } });
  assert.equal(pass.status, 200);
  assert.equal(seen[0].auth, undefined);
  assert.equal(seen[0].cookie, undefined);
  for (const p of ['/api/agents', '/', '/api/tester/projects/x', '/api/t', '/api/t/abc/%2e%2e/%2e%2e/agents', '/api/tx/abc']) {
    const r = await fetch(`${g}${p}`);
    assert.equal(r.status, 404, p);
  }
  assert.equal(seen.length, 1);
  gw.close(); upstream.close();
});

test('the tunnel refuses while the fleet token is a placeholder; a request through the gateway may not rotate it', async () => {
  assert.equal(isPlaceholderToken('dev-token'), true);
  assert.equal(isPlaceholderToken('short'), true);
  assert.equal(isPlaceholderToken('a-real-looking-fleet-token-0123456789'), false);
  db.prepare(`UPDATE settings SET value = 'dev-token' WHERE key = 'fleet_token'`).run();
  await assert.rejects(enableTunnel({ mode: 'quick' }, 4040), /placeholder/);
  assert.equal(mayRotate({ headers: { 'x-neoncore-gateway': '1' }, socket: { remoteAddress: '127.0.0.1' } } as never), false);
  assert.equal(mayRotate({ headers: {}, socket: { remoteAddress: '127.0.0.1' } } as never), true);
  assert.equal(mayRotate({ headers: {}, socket: { remoteAddress: '10.0.0.9' } } as never), false);
});

test('retention: a screenshot goes 90 days after its item closed', () => {
  const file = 'old-shot.png';
  fs.writeFileSync(path.join(screenshotDir(), file), 'x');
  const old = new Date(Date.now() - 91 * 86_400_000).toISOString();
  db.prepare(`INSERT INTO tester_feedback (id, project_id, note, screenshot, state, created_at, updated_at, closed_at) VALUES ('old-1', ?, 'old', ?, 'grouped', ?, ?, ?)`).run(PROJECT, file, old, old, old);
  assert.equal(sweepRetention(), 1);
  assert.equal(fs.existsSync(path.join(screenshotDir(), file)), false);
  assert.equal(getFeedback('old-1')!.screenshot, '');
});

test('one-tap approve: with no repos sent, a feature runs in its project\'s repos on the engine already there', () => {
  const g = listGroups(PROJECT).find((x) => x.pilotId)!;
  const repos = defaultRepos(getPilot(g.pilotId)!);
  assert.deepEqual(repos, [{ repoPath: REPO, agentType: 'claude' }]);
});
