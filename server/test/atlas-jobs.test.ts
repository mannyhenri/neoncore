/**
 * CODEATLAS JOBS (docs/codeatlas-map/plan.md step 14) — a map is built by the packages/codeatlas worker
 * in a child process, ONE job per map id at a time, killed on a timeout, its summary kept in the row.
 *   entry    under tsx the server spawns src/worker.ts through tsx; built, it spawns dist/worker.js
 *   ready    a repo path → status ready, counts/cycles/hotspots/hidden coupling/single authors, the commit
 *            and fingerprint in the row; the atlas file under the atlas dir
 *   records  a runner's records → written, ready, no repo read
 *   once     a second start while one runs gets the SAME promise (one worker, not two)
 *   mapping  the row says 'mapping' while the worker runs
 *   errors   a missing repo, a timeout (SIGKILL) and an unknown map all end 'failed' with a reason
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMap, getMap } from '../src/lib/atlas/store.ts';
import { startMapJob, jobFor, workerCommand, WORKER_MODES, REPO_ROOT } from '../src/lib/atlas/jobs.ts';
import { ATLAS_SCHEMA_VERSION } from '../src/lib/atlas/machine.ts';

const ATLAS = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-jobs-')));
process.env.NEONCORE_ATLAS_DIR = ATLAS;
const ENV = { ...process.env, GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@t', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@t' };
function gitRepo(files: Record<string, string>): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-jobs-repo-')));
  for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true }); fs.writeFileSync(path.join(d, rel), text); }
  const git = (args: string[]) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: d, env: ENV, encoding: 'utf8' }).trim();
  git(['-c', 'init.defaultBranch=main', 'init', '-q']); git(['add', '-A']); git(['commit', '-qm', 'init']);
  return d;
}
const A = `import { helper } from './b';\nexport function main(): number { return helper(); }\n`;
const B = `import { main } from './a';\nexport function helper(): number { return main ? 1 : 0; }\n`;

test('worker entry, every mode: src → tsx + src/worker.ts; dist → dist/worker.js', () => {
  assert.deepEqual([...WORKER_MODES].sort(), ['dist', 'src']);
  for (const mode of WORKER_MODES) {
    const args = workerCommand(mode);
    if (mode === 'src') assert.deepEqual(args, ['--import', 'tsx', path.join(REPO_ROOT, 'packages', 'codeatlas', 'src', 'worker.ts')]);
    else assert.deepEqual(args, [path.join(REPO_ROOT, 'packages', 'codeatlas', 'dist', 'worker.js')]);
  }
  assert.ok(fs.existsSync(workerCommand('src').at(-1)!), 'the src worker exists');
});

test('a repo path maps to ready, with the summary, commit and fingerprint in the row', async () => {
  const repo = gitRepo({ 'a.ts': A, 'b.ts': B });
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  const map = createMap({ kind: 'path', path: repo });
  const done = await startMapJob(map.id, { repoPath: repo });
  assert.equal(done.status, 'ready', done.error);
  assert.equal(done.error, undefined);
  assert.deepEqual(done.summary, { files: 2, symbols: 2, connections: 4 });
  assert.deepEqual(done.cycles, [['a.ts', 'b.ts']]);
  assert.ok(done.hotspots!.length > 0);
  assert.ok(Array.isArray(done.hiddenCoupling));
  assert.deepEqual(done.singleAuthor, ['a.ts', 'b.ts']);
  assert.deepEqual(done.builtFrom, { commit: head });
  assert.match(done.fingerprint ?? '', /^[0-9a-f]{64}$/);
  assert.ok(fs.existsSync(done.atlasFile) && done.atlasFile.startsWith(ATLAS + path.sep));
  assert.deepEqual(getMap(map.id), done);
});

test('one job per map: a second start while it runs gets the same promise; the row says mapping meanwhile', async () => {
  const repo = gitRepo({ 'a.ts': A, 'b.ts': B });
  const map = createMap({ kind: 'path', path: repo });
  const p1 = startMapJob(map.id, { repoPath: repo });
  const p2 = startMapJob(map.id, { repoPath: repo });
  assert.equal(p1, p2);
  assert.equal(jobFor(map.id), p1);
  assert.equal(getMap(map.id)!.status, 'mapping');
  assert.equal((await p1).status, 'ready');
  assert.equal(jobFor(map.id), undefined, 'a finished job is forgotten');
  const again = startMapJob(map.id, { repoPath: repo });
  assert.notEqual(again, p1, 'after it finished, a new start is a new job');
  assert.equal((await again).status, 'ready');
});

test('records from a runner are written without reading any repo', async () => {
  const map = createMap({ kind: 'machine', machineId: 'box', path: '/far/away' });
  const records = {
    schemaVersion: ATLAS_SCHEMA_VERSION,
    meta: { builtFromCommit: 'c'.repeat(40), fingerprint: 'fp-remote', warnings: [], isGit: true, shallow: false },
    files: [{ path: 'x.py', language: 'py', hash: 'h', loc: 1, complexity: 2, fanIn: 0, fanOut: 0, externalCalls: 0, commits: 3, authors: 1, mainAuthorShare: 1, firstSeen: 1, lastChanged: 2 }],
    symbols: [], edges: [], commits: [], changes: [], coupling: [],
  };
  const done = await startMapJob(map.id, { records });
  assert.equal(done.status, 'ready', done.error);
  assert.deepEqual(done.summary, { files: 1, symbols: 0, connections: 0 });
  assert.equal(done.fingerprint, 'fp-remote');
  assert.deepEqual(done.builtFrom, { commit: 'c'.repeat(40) });
});

test('errors end failed with a reason: missing repo, timeout (killed), unknown map', async () => {
  const missing = createMap({ kind: 'path', path: '/no/such/repo/anywhere' });
  const m = await startMapJob(missing.id, { repoPath: '/no/such/repo/anywhere' });
  assert.equal(m.status, 'failed');
  assert.match(m.error ?? '', /does not exist/);

  const repo = gitRepo({ 'a.ts': A });
  const slow = createMap({ kind: 'path', path: repo });
  const t = await startMapJob(slow.id, { repoPath: repo }, { timeoutMs: 50 });
  assert.equal(t.status, 'failed');
  assert.match(t.error ?? '', /timed out/);

  await assert.rejects(startMapJob('no-such-map', { repoPath: repo }), /no map/);
});

test('the server build also builds the worker, so a server running from dist can spawn dist/worker.js', () => {
  const build = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'server', 'package.json'), 'utf8')).scripts.build as string;
  assert.match(build, /codeatlas/, `server's build script does not build packages/codeatlas: "${build}"`);
});

// ── review P2: workers are capped (a screen opening many maps cannot start them all at once) ─────────
test('map jobs over the limit wait as queued, then run; fingerprint checks never exceed their limit', { timeout: 180_000 }, async () => {
  const { setJobLimits, jobLoad, repoFingerprint } = await import('../src/lib/atlas/jobs.ts');
  setJobLimits({ maps: 1, fingerprints: 2 });
  try {
    const r1 = gitRepo({ 'a.ts': A, 'b.ts': B }); const r2 = gitRepo({ 'a.ts': A });
    const m1 = createMap({ kind: 'path', path: r1 }); const m2 = createMap({ kind: 'path', path: r2 });
    const p1 = startMapJob(m1.id, { repoPath: r1 });
    const p2 = startMapJob(m2.id, { repoPath: r2 });
    assert.equal(getMap(m1.id)!.status, 'mapping');
    assert.equal(getMap(m2.id)!.status, 'queued', 'the second map started past the limit');
    const [d1, d2] = await Promise.all([p1, p2]);
    assert.equal(d1.status, 'ready', d1.error);
    assert.equal(d2.status, 'ready', d2.error);

    let peak = 0;
    const sampler = setInterval(() => { peak = Math.max(peak, jobLoad().fingerprints); }, 5);
    const prints = await Promise.all(Array.from({ length: 6 }, () => repoFingerprint(r1)));
    clearInterval(sampler);
    assert.equal(new Set(prints).size, 1);
    assert.ok(peak <= 2, `${peak} fingerprint workers ran at once (limit 2)`);
    assert.ok(peak >= 1);
    assert.deepEqual(jobLoad(), { maps: 0, fingerprints: 0, waiting: 0 });
  } finally {
    setJobLimits({});
  }
});

// ── review P2: the worker's warnings reach the map (the scope's "clear warning" on a shallow clone etc.) ─
test('warnings from mapping are kept on the map (a folder that is not a git repo says so)', async () => {
  const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-jobs-plain-')));
  fs.writeFileSync(path.join(plain, 'a.ts'), 'export const a = 1;\n');
  const m = createMap({ kind: 'path', path: plain });
  const done = await startMapJob(m.id, { repoPath: plain });
  assert.equal(done.status, 'ready', done.error);
  assert.ok(Array.isArray(done.warnings), 'the map has no warnings list');
  assert.ok(done.warnings!.some((w) => /not a git repository/.test(w)), JSON.stringify(done.warnings));
  assert.deepEqual(getMap(m.id)!.warnings, done.warnings);
});

// ── review P2: a job can be cancelled (Remove during mapping must not wait out the job) ─────────────
test('cancelJob ends a job at once — while it prepares and while its worker runs — and frees its slot', { timeout: 60_000 }, async () => {
  const { cancelJob, jobLoad } = await import('../src/lib/atlas/jobs.ts');
  const r1 = gitRepo({ 'a.ts': A });
  const m1 = createMap({ kind: 'path', path: r1 });
  const slow = startMapJob(m1.id, () => new Promise((res) => { setTimeout(() => res({ repoPath: r1 }), 30_000).unref(); }));
  const t0 = Date.now();
  assert.equal(cancelJob(m1.id), true);
  const d1 = await slow;
  assert.ok(Date.now() - t0 < 2000, `cancel while preparing took ${Date.now() - t0} ms`);
  assert.equal(d1.status, 'failed');
  assert.match(d1.error ?? '', /cancelled/);

  const r2 = gitRepo({ 'a.ts': A, 'b.ts': B });
  const m2 = createMap({ kind: 'path', path: r2 });
  const running = startMapJob(m2.id, { repoPath: r2 });
  await new Promise((r) => setTimeout(r, 300)); // the worker has been spawned
  const t1 = Date.now();
  assert.equal(cancelJob(m2.id), true);
  const d2 = await running;
  assert.ok(Date.now() - t1 < 2000, `cancel while mapping took ${Date.now() - t1} ms`);
  assert.equal(d2.status, 'failed');
  assert.match(d2.error ?? '', /cancelled/);
  assert.equal(jobLoad().maps, 0, 'a cancelled job kept its slot');
  assert.equal(cancelJob('no-such-job'), false);
});

// ── review P2: the atlas file itself records what it maps ───────────────────────────────────────────
test('every job kind writes the map source into the atlas (a folder map, and records from a runner)', async () => {
  const { readAtlas } = await import('../../packages/codeatlas/src/store.ts');
  const repo = gitRepo({ 'a.ts': A });
  const pathMap = createMap({ kind: 'path', path: repo });
  const p = await startMapJob(pathMap.id, { repoPath: repo });
  assert.equal(p.status, 'ready', p.error);
  assert.deepEqual(readAtlas(p.atlasFile).source, pathMap.source);

  const remote = createMap({ kind: 'machine', machineId: 'box-src', path: '/far/repo' });
  const records = {
    schemaVersion: ATLAS_SCHEMA_VERSION, meta: { builtFromCommit: null, fingerprint: 'fp-src', warnings: [], isGit: false, shallow: false },
    files: [], symbols: [], edges: [], commits: [], changes: [], coupling: [],
  };
  const r = await startMapJob(remote.id, { records });
  assert.equal(r.status, 'ready', r.error);
  assert.deepEqual(readAtlas(r.atlasFile).source, remote.source);
});
