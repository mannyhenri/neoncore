/**
 * A FEATURE BUILT IN THE PROJECT'S OWN FOLDER REACHES THE TESTERS AS QA TESTED IT.
 *
 * Found on a real run (2026-12-16): the fast lane built a feature straight in the project's checkout
 * on main and left it uncommitted. QA passed on that folder; the preview was then built from
 * origin/main — without the feature — in a fresh worktree with no node_modules, and died on
 * "Cannot find package 'esbuild'". Testers got nothing.
 *
 *   the folder, when the feature is delivered      what the testers' copy holds
 *     uncommitted edits and new files          ─►  those edits and files (a snapshot; the folder,
 *                                                  its index and its branch are not touched)
 *     committed here, not pushed               ─►  that commit — not origin's older one
 *     committed and pushed                     ─►  that commit
 *   …for BOTH things made from it: the preview and the tester build.
 *   a worktree with a package.json and no node_modules gets its dependencies before the app starts.
 *   a hub on another Mac cannot fetch what was never pushed: said, not built from the old code.
 */
import './helpers/isolated-db.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-inplace-'));
process.env.NEONCORE_TESTER_DIR = path.join(TMP, 'shots');
process.env.NEONCORE_PREVIEW_DIR = path.join(TMP, 'previews');
process.env.NEONCORE_RELEASES_DIR = path.join(TMP, 'releases');
process.env.NEONCORE_PREVIEW_PORT_START = String(5200 + Math.floor(Math.random() * 400));

import db from '../src/db.ts';
import { createPilotRow, setPhase } from '../src/lib/goal-pilot.ts';
import { enableTesting, updateTesterProject } from '../src/lib/tester/store.ts';
import { getPreview, listPreviews, previewSettled, stopAllPreviewProcesses } from '../src/lib/tester/previews.ts';
import { deliveryOf, deliverPreview, linkHub, hubCode } from '../src/lib/tester/hub.ts';
import { listReleases, getRelease } from '../src/lib/tester/releases.ts';
import { setBuildShellForTests, buildSettled } from '../src/lib/tester/builds.ts';
import { setInstallerForTests } from '../src/lib/qa/checkout.ts';
import { openGate, setGateState } from '../src/lib/qa/delivery-gate-store.ts';
import express from 'express';
import testerRouter from '../src/routes/tester.ts';

const now = () => new Date().toISOString();
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const APP = (word: string) => `const http = require('http');
let extra = ''; try { extra = require('./feature.js'); } catch {}
http.createServer((req, res) => { res.writeHead(200, {'Content-Type': 'text/html'}); res.end('<html><head></head><body>${word} ' + extra + '</body></html>'); }).listen(process.env.PORT, '127.0.0.1');
`;

const installs: string[] = [];
const built: { cwd: string; held: string }[] = [];
let n = 0;

/** A project whose feature was built in its own folder, on main, with no branch of its own. */
function project(): { projectId: string; repo: string; pilotId: string; goalId: string } {
  const k = ++n;
  const origin = path.join(TMP, `origin-${k}.git`);
  const repo = path.join(TMP, `app-${k}`);
  execFileSync('git', ['init', '--bare', '-q', '-b', 'main', origin]);
  execFileSync('git', ['clone', '-q', origin, repo], { stdio: 'ignore' });
  for (const [key, v] of [['user.email', 't@t'], ['user.name', 't']]) git(repo, 'config', key, v);
  fs.writeFileSync(path.join(repo, 'server.js'), APP('OLD'));
  fs.writeFileSync(path.join(repo, 'package.json'), '{"name":"app","private":true}');
  fs.writeFileSync(path.join(repo, 'package-lock.json'), '{}');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'init'); git(repo, 'push', '-q', 'origin', 'main');
  fs.mkdirSync(path.join(repo, 'node_modules'));   // the person's folder has its dependencies; a fresh worktree does not

  const projectId = `ip-p-${k}`, goalId = `ip-g-${k}`;
  db.prepare(`INSERT INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, 'App', ?, ?, ?)`).run(projectId, repo, now(), now());
  db.prepare(`INSERT INTO goals (id, name, description, project_id, status, created_at, updated_at) VALUES (?, ?, 'What changed.', ?, 'active', ?, ?)`).run(goalId, `Feature ${k}`, projectId, now(), now());
  const pilot = createPilotRow({ goalId, plannerAgentId: 'agent-x', intake: { goal: 'x' } });
  setPhase(pilot.id, 'completed');
  enableTesting(projectId, []);
  updateTesterProject(projectId, {
    recipe: { command: 'node server.js', path: '/', waitSec: 20 },
    builds: { baseVersion: '1.0.0', android: { enabled: true, command: 'make android' } },
  });
  return { projectId, repo, pilotId: pilot.id, goalId };
}

before(() => {
  setInstallerForTests(async (dir) => { installs.push(dir); });
  setBuildShellForTests(async (command, o) => {
    if (command !== 'make android') return 127;
    built.push({ cwd: o.cwd, held: fs.readFileSync(path.join(o.cwd, 'server.js'), 'utf8') + (fs.existsSync(path.join(o.cwd, 'feature.js')) ? fs.readFileSync(path.join(o.cwd, 'feature.js'), 'utf8') : '') });
    fs.writeFileSync(path.join(o.env.NEONCORE_OUT!, 'app-release.apk'), 'APK');
    return 0;
  });
});
after(() => { stopAllPreviewProcesses(); setInstallerForTests(null); setBuildShellForTests(null); });

/** The states the folder can be in when its feature is delivered. Each leaves the folder saying NEW + "search". */
const STATES: { name: string; make: (repo: string) => void; pushed: boolean }[] = [
  { name: 'uncommitted edits and a new file', pushed: false, make: (repo) => {
    fs.writeFileSync(path.join(repo, 'server.js'), APP('NEW'));
    fs.writeFileSync(path.join(repo, 'feature.js'), `module.exports = 'search';\n`);
  } },
  { name: 'committed here, not pushed', pushed: false, make: (repo) => {
    STATES[0].make(repo);
    git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'the feature');
  } },
  { name: 'committed and pushed', pushed: true, make: (repo) => {
    STATES[1].make(repo);
    git(repo, 'push', '-q', 'origin', 'main');
  } },
];

test(`in place: the preview and the tester build both hold the folder as it stands — in each of its ${STATES.length} states`, async () => {
  for (const s of STATES) {
    const p = project();
    s.make(p.repo);
    const before = [git(p.repo, 'status', '--porcelain'), git(p.repo, 'rev-parse', 'HEAD'), git(p.repo, 'rev-parse', '--abbrev-ref', 'HEAD')];
    installs.length = 0; built.length = 0;

    const d = deliveryOf(p.pilotId);
    assert.ok(d, `${s.name}: there is something to deliver`);
    const out = await deliverPreview(d!);
    assert.deepEqual(out, [{ where: 'here' }, { where: 'here' }], `${s.name}: a build and a preview, no error`);
    assert.deepEqual([git(p.repo, 'status', '--porcelain'), git(p.repo, 'rev-parse', 'HEAD'), git(p.repo, 'rev-parse', '--abbrev-ref', 'HEAD')], before,
      `${s.name}: the person's folder, index and branch are untouched`);

    // the preview
    const [pv] = listPreviews(p.projectId);
    await previewSettled(pv.id);
    const live = getPreview(pv.id)!;
    assert.equal(live.status, 'live', `${s.name}: ${live.error}\n${live.log}`);
    const page = await (await fetch(`http://127.0.0.1:${live.port}/`)).text();
    assert.match(page, /NEW search/, `${s.name}: the preview runs the feature, not origin's older code`);
    assert.deepEqual(installs, [live.worktree], `${s.name}: the fresh worktree got its dependencies before the app started`);
    assert.match(live.log, /\$ npm ci/, `${s.name}: the log says what was installed`);

    // the tester build
    const [rel] = listReleases(p.projectId);
    await buildSettled(rel.id);
    const r = getRelease(rel.id)!;
    assert.equal(r.status, 'ready', `${s.name}: ${r.error}`);
    assert.equal(built.length, 1);
    assert.match(built[0].held, /NEW/, `${s.name}: the build holds the feature`);
    assert.match(built[0].held, /search/, `${s.name}: the build holds the new file`);
    assert.equal(r.commitSha, live.commitSha, `${s.name}: the build and the preview are the same code`);
    if (s.pushed) assert.equal(live.commitSha, git(p.repo, 'rev-parse', 'origin/main'), 'pushed: exactly that commit');
  }
});

test('in place: a preview whose worktree already has what it needs installs nothing', async () => {
  const p = project();
  fs.rmSync(path.join(p.repo, 'package.json')); fs.rmSync(path.join(p.repo, 'package-lock.json'));
  git(p.repo, 'add', '-A'); git(p.repo, 'commit', '-q', '-m', 'no packages'); git(p.repo, 'push', '-q', 'origin', 'main');
  updateTesterProject(p.projectId, { builds: { android: { enabled: false } } });
  installs.length = 0;
  assert.deepEqual(await deliverPreview(deliveryOf(p.pilotId)!), [{ where: 'here' }]);
  const [pv] = listPreviews(p.projectId);
  await previewSettled(pv.id);
  assert.equal(getPreview(pv.id)!.status, 'live', getPreview(pv.id)!.error);
  assert.deepEqual(installs, [], 'no package.json: nothing to install');
});

test(`in place, hub on another Mac: what was never pushed is not sent as the old code — said instead (${STATES.filter((s) => !s.pushed).length} states); pushed goes`, async () => {
  for (const s of STATES) {
    const p = project();
    s.make(p.repo);
    // This Mac stops being the hub: it links to one.
    db.prepare('DELETE FROM tester_projects WHERE project_id = ?').run(p.projectId);
    linkHub(p.projectId, hubCode('http://hub.example', 'KEY12345', 'p'.repeat(24)));
    const sent: string[] = [];
    const fakeFetch = (async (url: string, init: { body: string }) => { sent.push(String(JSON.parse(init.body).branch)); return new Response('{}', { status: 200 }); }) as unknown as typeof fetch;
    const out = await deliverPreview(deliveryOf(p.pilotId)!, fakeFetch);
    if (s.pushed) {
      assert.deepEqual(out, [{ where: 'hub' }], s.name);
      assert.deepEqual(sent, ['main']);
    } else {
      assert.equal(sent.length, 0, `${s.name}: the hub was not told to build origin's older code`);
      assert.equal(out[0].where, 'hub');
      assert.match(out[0].error ?? '', /not pushed|push/i, `${s.name}: the person is told to push`);
    }
  }
});

test('send again: a built feature whose preview failed is sent again on request — never ahead of QA', async () => {
  const app = express(); app.use(express.json()); app.use('/api/tester', testerRouter);
  const server = app.listen(0); const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/tester`;
  try {
    const p = project();
    STATES[0].make(p.repo);
    updateTesterProject(p.projectId, { builds: { android: { enabled: false } } });
    const send = () => fetch(`${base}/features/${p.goalId}/send`, { method: 'POST' });

    openGate(p.goalId, p.pilotId, '', 'testing');
    assert.equal((await send()).status, 409, 'QA still has it');
    assert.equal(listPreviews(p.projectId).length, 0);

    setGateState(p.goalId, 'sent');
    const r = await send();
    assert.equal(r.status, 202);
    assert.deepEqual(await r.json(), [{ where: 'here' }]);
    const [pv] = listPreviews(p.projectId);
    await previewSettled(pv.id);
    assert.equal(getPreview(pv.id)!.status, 'live', getPreview(pv.id)!.error);
    assert.equal(getPreview(pv.id)!.featureGoalId, p.goalId, 'the preview is the feature\'s, so its round finds it');
    assert.match(await (await fetch(`http://127.0.0.1:${getPreview(pv.id)!.port}/`)).text(), /NEW search/);

    assert.equal((await fetch(`${base}/features/nope/send`, { method: 'POST' })).status, 409, 'not built: said');
  } finally { server.close(); }
});
