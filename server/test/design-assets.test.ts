import './helpers/isolated-db.js';
/**
 * THE DESIGN STAGE, AS ONE SET — the app's screens, the design system and the architecture are
 * read as one list (GET /api/design-assets/:projectId) and committed to the project's repos as the
 * `design/` folder (POST …/commit). Real git repositories, in a temp folder, with a real remote.
 *
 * Set-based: the feature fixtures cover every mockup status (MOCKUP_STATUSES below is checked
 * against the statuses a row can hold), and every assertion about files runs over designFiles().
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { execFileSync } from 'node:child_process';
import db from '../src/db.js';
import { installStubIO } from './helpers/stub-io.js';
import { createFeature } from '../src/routes/goals.ts';
import { setMockupSender, requestMockup, submitMockup, approveMockup, skipMockup, failMockup, currentMockup, type MockupStatus } from '../src/lib/mockups.js';
import { designAssets, designFiles, commitDesign, repoState, ASSETS_DIR, MOCKUPS_DIR } from '../src/lib/design-assets.js';
import designAssetsRouter from '../src/routes/design-assets.js';

installStubIO();
setMockupSender(() => ({ ok: true, queued: false }));
const app = express();
app.use(express.json());
app.use('/api/design-assets', designAssetsRouter);
let server!: Server;
const base = await new Promise<string>((resolve) => {
  server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`));
});
after(() => server.close());

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'design-assets-'));
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const ISO = '2026-12-21T00:00:00.000Z';
let n = 0;
function repo(remote = true): { dir: string; remote: string } {
  const dir = path.join(ROOT, `repo-${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.email', 'test@example.com'); sh(dir, 'config', 'user.name', 'Test');
  fs.writeFileSync(path.join(dir, 'README.md'), '# app\n');
  sh(dir, 'add', '.'); sh(dir, 'commit', '-q', '-m', 'first');
  let bare = '';
  if (remote) {
    bare = `${dir}.git`;
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    sh(dir, 'remote', 'add', 'origin', bare); sh(dir, 'push', '-q', '-u', 'origin', 'main');
  }
  return { dir, remote: bare };
}
const page = (name: string) => `<!doctype html><html><body><h1>${name}</h1></body></html>`;

/** Every status a current mockup can have, plus "never asked". `superseded` is never current: it is the older round. */
const MOCKUP_STATUSES: (MockupStatus | 'none')[] = ['none', 'pending', 'ready', 'approved', 'skipped', 'failed'];
const DRAWN = new Set(['ready', 'approved']);

/** A project with one feature per status, architecture notes and page, in `repos`. */
function project(repos: string[], opts: { architecture?: boolean } = {}): { pid: string; byStatus: Map<string, string> } {
  const pid = `da-${++n}`;
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,NULL,?,'',?,'#fff',?,?)`).run(pid, 'Atlas', repos[0] ?? '', ISO, ISO);
  for (const r of repos.slice(1)) db.prepare('INSERT INTO project_cartridges (project_id, repo_path) VALUES (?, ?)').run(pid, r);
  if (opts.architecture !== false) db.prepare('UPDATE projects SET architecture = ?, architecture_html = ? WHERE id = ?').run('Two services and a queue.', '<!doctype html><html><body><h1>Architecture</h1></body></html>', pid);
  const byStatus = new Map<string, string>();
  for (const status of MOCKUP_STATUSES) {
    const gid = createFeature({ projectId: pid, name: `Screen ${status}`, description: '' });
    byStatus.set(status, gid);
    if (status === 'none') continue;
    if (status === 'skipped') { skipMockup(gid); continue; }
    const { mockup } = requestMockup(gid, 'agent-1');
    if (status === 'failed') failMockup(mockup.id, 'The cartridge went away');
    if (status === 'ready' || status === 'approved') submitMockup(mockup.id, { html: page(`Screen ${status}`) });
    if (status === 'approved') approveMockup(mockup.id);
  }
  return { pid, byStatus };
}

test('the fixtures hold every status a current mockup can have', () => {
  const { byStatus } = project([]);
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'lib', 'mockups.ts'), 'utf8');
  const declared = /export type MockupStatus = ([^;]+);/.exec(src)![1].split('|').map((s) => s.trim().replace(/'/g, ''));
  assert.deepEqual([...declared].sort(), [...MOCKUP_STATUSES.filter((s) => s !== 'none'), 'superseded'].sort(), 'a status was added: cover it here');
  for (const status of MOCKUP_STATUSES) {
    const cur = currentMockup(byStatus.get(status)!);
    assert.equal(cur?.status ?? 'none', status, `fixture for ${status}`);
  }
});

test('one read holds all three parts: every feature with its screen, the design system, the architecture', async () => {
  const { pid, byStatus } = project([]);
  const res = await fetch(`${base}/api/design-assets/${pid}`);
  assert.equal(res.status, 200);
  const a = await res.json() as ReturnType<typeof designAssets>;
  assert.equal(a.features.length, MOCKUP_STATUSES.length, 'every feature of the project is listed, drawn or not');
  for (const status of MOCKUP_STATUSES) {
    const f = a.features.find((x) => x.goalId === byStatus.get(status))!;
    assert.ok(f, `feature for ${status}`);
    assert.equal(f.mockup?.status ?? 'none', status);
    assert.equal('html' in (f.mockup ?? {}), false, 'the list does not carry pages');
  }
  assert.equal(a.drawn, DRAWN.size);
  assert.deepEqual(a.architecture, { notes: true, page: true });
  assert.deepEqual(a.designSystem, { finalized: false, name: '', version: 0, publishedVersion: 0 });
  assert.deepEqual(a.repos, []);
  assert.equal((await fetch(`${base}/api/design-assets/nope`)).status, 404);
});

test('the folder: one page per drawn screen, the index of all of them, the architecture twice, and nothing for a screen that is not drawn', () => {
  const { pid } = project([]);
  const files = designFiles(pid);
  const paths = files.map((f) => f.path).sort();
  assert.deepEqual(paths, [
    `${ASSETS_DIR}/README.md`, `${ASSETS_DIR}/architecture.html`, `${ASSETS_DIR}/architecture.md`, `${ASSETS_DIR}/index.html`,
    `${MOCKUPS_DIR}/screen-approved.html`, `${MOCKUPS_DIR}/screen-ready.html`,
  ].sort());
  const index = files.find((f) => f.path === `${ASSETS_DIR}/index.html`)!.content;
  const readme = files.find((f) => f.path === `${ASSETS_DIR}/README.md`)!.content;
  for (const status of MOCKUP_STATUSES) {
    for (const [name, doc] of [['index.html', index], ['README.md', readme]] as const) {
      assert.ok(doc.includes(`Screen ${status}`), `${name} names the ${status} feature`);
      assert.equal(doc.includes(`mockups/screen-${status}.html`), DRAWN.has(status), `${name} links ${status} only when it is drawn`);
    }
  }
  for (const doc of [index, readme]) { assert.match(doc, /architecture\.html/); assert.match(doc, /architecture\.md/); assert.match(doc, /[Nn]ot finalized yet/); }
  for (const f of files) assert.ok(f.path.startsWith(`${ASSETS_DIR}/`), `${f.path} is inside ${ASSETS_DIR}/`);

  const bare = project([], { architecture: false });
  assert.deepEqual(designFiles(bare.pid).map((f) => f.path).filter((p) => p.includes('architecture')), [], 'no architecture file when none is written');
});

test('commit: every repo of the project gets design/ in one commit, pushed, and nothing else of the repo is touched', async () => {
  const a = repo(), b = repo(), c = repo(false);
  const { pid } = project([a.dir, b.dir, c.dir]);
  // Somebody's work in progress: one file modified, one staged, one untracked.
  fs.writeFileSync(path.join(a.dir, 'README.md'), '# app\nmine\n');
  fs.writeFileSync(path.join(a.dir, 'staged.txt'), 'staged\n'); sh(a.dir, 'add', 'staged.txt');
  fs.writeFileSync(path.join(a.dir, 'loose.txt'), 'loose\n');

  for (const r of designAssets(pid).repos) assert.equal(r.state, 'none', `${r.repoPath} before the commit`);
  const res = await fetch(`${base}/api/design-assets/${pid}/commit`, { method: 'POST' });
  assert.equal(res.status, 200);
  const out = await res.json() as ReturnType<typeof commitDesign>;
  assert.deepEqual(out.repos.map((r) => r.status), ['pushed', 'pushed', 'committed'], JSON.stringify(out.repos));
  const files = designFiles(pid);
  for (const r of [a, b, c]) {
    const inCommit = sh(r.dir, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort();
    assert.deepEqual(inCommit, files.map((f) => f.path).sort(), `${r.dir}: the commit is exactly the set`);
    for (const f of files) assert.equal(fs.readFileSync(path.join(r.dir, f.path), 'utf8'), f.content);
    if (r.remote) assert.equal(sh(r.remote, 'rev-parse', 'main'), sh(r.dir, 'rev-parse', 'HEAD'), 'the remote has the commit');
  }
  for (const r of out.assets.repos) assert.equal(r.state, 'current', `${r.repoPath} after the commit`);
  const status = execFileSync('git', ['status', '--porcelain'], { cwd: a.dir, encoding: 'utf8' }).split('\n').filter(Boolean).sort();
  assert.deepEqual(status, [' M README.md', '?? loose.txt', 'A  staged.txt'].sort(), 'the work in progress is as it was');

  const again = commitDesign(pid);
  assert.deepEqual(again.repos.map((r) => r.status), ['unchanged', 'unchanged', 'unchanged'], 'a second commit with nothing new makes no commit');
});

test('a repo falls behind when a screen is redrawn, and a screen that left the plan leaves the repo on the next commit', () => {
  const a = repo();
  const { pid, byStatus } = project([a.dir]);
  commitDesign(pid);
  const files = () => designFiles(pid);
  assert.equal(repoState(a.dir, files()).state, 'current');

  const { mockup } = requestMockup(byStatus.get('none')!, 'agent-1');
  submitMockup(mockup.id, { html: page('Now drawn') });
  const behind = repoState(a.dir, files());
  assert.equal(behind.state, 'behind');
  assert.match(behind.detail, /3 files changed/, 'the new screen, the index and the README');

  db.prepare('DELETE FROM goals WHERE id = ?').run(byStatus.get('ready')!);
  commitDesign(pid);
  assert.equal(repoState(a.dir, files()).state, 'current');
  assert.equal(fs.existsSync(path.join(a.dir, MOCKUPS_DIR, 'screen-ready.html')), false, 'the removed screen is gone from the folder');
  assert.equal(fs.existsSync(path.join(a.dir, MOCKUPS_DIR, 'screen-none.html')), true);
  assert.equal(sh(a.dir, 'ls-tree', '-r', '--name-only', 'HEAD', '--', MOCKUPS_DIR).includes('screen-ready.html'), false, 'and from the commit');
});

test('a folder that is not a repo of its own is reported, never written to; a project without repos says so', async () => {
  const outer = repo(false);
  const inner = path.join(outer.dir, 'packages', 'web');
  fs.mkdirSync(inner, { recursive: true });
  const gone = path.join(ROOT, 'not-here');
  const { pid } = project([inner, gone]);
  const out = commitDesign(pid);
  assert.deepEqual(out.repos.map((r) => r.status), ['failed', 'failed']);
  assert.match(out.repos[0].detail, /inside another repository/);
  assert.match(out.repos[1].detail, /not on this machine/);
  assert.equal(fs.existsSync(path.join(inner, ASSETS_DIR)), false);
  assert.equal(fs.existsSync(gone), false);
  for (const r of out.assets.repos) assert.equal(r.state, 'unavailable');

  const none = project([]);
  const res = await fetch(`${base}/api/design-assets/${none.pid}/commit`, { method: 'POST' });
  assert.equal(res.status, 400);
  assert.match((await res.json() as { error: string }).error, /no repos yet/);
});
