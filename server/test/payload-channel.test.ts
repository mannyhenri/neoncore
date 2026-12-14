/**
 * THE PAYLOAD CHANNEL — testers install the app once; a published test build reaches them the next
 * time they open it (lib/payload-channel.ts, docs/payload-channel.md).
 *
 * The SETS this file holds to:
 *   · the 4 channel kinds (none, url, artifact, payload): payload round-trips and refuses what is not valid;
 *   · the 4 steps of publishing (PUBLISH_STEPS: copy · manifest · command · retain), in that order;
 *   · every file a build delivered: in the payload, in the manifest, with its real size and hash, at a URL under the base;
 *   · every reason a publish is refused (PUBLISH_REFUSALS): refused, and nothing a tester's app reads changes;
 *   · what the installed app reads (manifest.json) only ever names a payload that is completely there.
 */
import './helpers/isolated-db.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import express from 'express';
import type { Server } from 'node:http';
import db from '../src/db.js';
import { installStubIO } from './helpers/stub-io.js';
import testBuildsRouter from '../src/routes/test-builds.ts';
import { clearChannels } from '../src/lib/channels.ts';
import { localRepoAccess, setRepoAccessForTests, type RepoAccess } from '../src/lib/repo-access.ts';
import { settleTestBuildsForTests } from '../src/lib/test-builds.ts';
import { CHANNEL_KINDS } from '../src/lib/delivery-profile.ts';
import { PUBLISH_STEPS, PUBLISH_REFUSALS, KEEP_PAYLOADS, MANIFEST_FILE, PAYLOADS_DIR, MANIFEST_SCHEMA } from '../src/lib/payload-channel.ts';

installStubIO();
const app = express();
app.use(express.json({ limit: '2mb' }));
app.use('/api/test-builds', testBuildsRouter);
let server!: Server;
const base = await new Promise<string>((resolve) => {
  server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`));
});
after(() => { server.close(); clearChannels(); setRepoAccessForTests(null); });

async function call(method: string, route: string, body?: unknown): Promise<{ status: number; json: any; text: string }> {
  const res = await fetch(`${base}/api/test-builds${route}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, json, text };
}
const get = (r: string) => call('GET', r);
const post = (r: string, b?: unknown) => call('POST', r, b ?? {});
const put = (r: string, b?: unknown) => call('PUT', r, b ?? {});
const NODE = JSON.stringify(process.execPath);
const git = (repo: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8' }).trim();
const tmp = (prefix: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const sha = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// Every command the server executes goes through here, with what the manifest said at that moment.
const ran: { repo: string; command: string }[] = [];
setRepoAccessForTests((repo: string): RepoAccess => {
  const a = localRepoAccess(repo);
  return { ...a, ...(elsewhere.has(repo) ? { where: 'remote' as const, label: 'another machine' } : {}), run: (command, t) => { ran.push({ repo, command }); return a.run(command, t); } };
});
/** Repos that are, as far as NeonCore can tell, on another machine. */
const elsewhere = new Set<string>();

// Two files per build, one in a sub-folder: a payload is rarely a single file.
const BUILD = `${NODE} -e "const fs=require('fs');fs.mkdirSync('dist/assets',{recursive:true});const v=fs.readFileSync('app.txt','utf8');fs.writeFileSync('dist/app.js','app '+v);fs.writeFileSync('dist/assets/data.json',JSON.stringify({v}))"`;
const BASE_URL = 'https://updates.example.com/my app';

let n = 0;
function project(channel: Record<string, unknown> | null = {}) {
  const repo = tmp('pc-repo-');
  git(repo, 'init', '-q');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'dist/\n');
  fs.writeFileSync(path.join(repo, 'app.txt'), 'v1');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'first');
  const projectId = `pc-p-${++n}`;
  db.prepare(`INSERT INTO projects (id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,?,'',?,'#fff',?,?)`)
    .run(projectId, `Payload ${n}`, repo, '2026-01-01', '2026-01-01');
  const folder = tmp('pc-out-');
  return { projectId, repo, folder, channel: channel === null ? null : { kind: 'payload', folder, baseUrl: BASE_URL, ...channel } };
}
async function configure(p: ReturnType<typeof project>, build: unknown[] = [{ name: 'web', command: BUILD, artifact: 'dist/**' }]) {
  const r = await put(`/projects/${p.projectId}/profile`, { build, ...(p.channel ? { channel: p.channel } : {}) });
  assert.equal(r.status, 200, r.text);
}
/** A new commit, then a cut; returns the build once the background work is over. */
async function cut(p: { projectId: string; repo: string }, version?: string) {
  if (version) { fs.writeFileSync(path.join(p.repo, 'app.txt'), version); git(p.repo, 'commit', '-q', '-am', version); }
  const r = await post(`/projects/${p.projectId}/cut`);
  await settleTestBuildsForTests();
  assert.ok(r.status === 200 || r.status === 202, r.text);
  return (await get(`/${r.json.build.id}`)).json.build;
}
const manifestOf = (folder: string) => JSON.parse(fs.readFileSync(path.join(folder, MANIFEST_FILE), 'utf8'));
const payloadDirs = (folder: string) => (fs.existsSync(path.join(folder, PAYLOADS_DIR)) ? fs.readdirSync(path.join(folder, PAYLOADS_DIR)).sort() : []);

test('the declared sets are the ones this file covers', () => {
  assert.deepEqual([...CHANNEL_KINDS], ['none', 'url', 'artifact', 'payload']);
  assert.deepEqual([...PUBLISH_STEPS], ['copy', 'manifest', 'command', 'retain']);
  assert.deepEqual(Object.keys(PUBLISH_REFUSALS), ['no-channel', 'not-ready', 'busy', 'nothing-built', 'files-missing', 'remote-repo']);
});

test('channel "payload": round-trips, and refuses what is not valid', async () => {
  const p = project();
  const saved = await put(`/projects/${p.projectId}/profile`, { channel: { ...p.channel, baseUrl: `${BASE_URL}/`, publishCommand: '  rsync -a out/ host:/srv/  ' } });
  assert.equal(saved.status, 200, saved.text);
  // The base is stored without its trailing slash and as a real URL; the command trimmed.
  assert.deepEqual(saved.json.profile.channel, { kind: 'payload', folder: p.folder, baseUrl: 'https://updates.example.com/my%20app', publishCommand: 'rsync -a out/ host:/srv/' });
  const invalid: unknown[] = [
    { kind: 'payload', folder: p.folder },                                            // no base URL
    { kind: 'payload', baseUrl: BASE_URL },                                           // no folder
    { kind: 'payload', folder: 'relative/folder', baseUrl: BASE_URL },
    { kind: 'payload', folder: p.folder, baseUrl: 'ftp://updates.example.com' },
    { kind: 'payload', folder: p.folder, baseUrl: 'javascript:alert(1)' },
    { kind: 'payload', folder: p.folder, baseUrl: 'https://updates.example.com/?token=1' },   // a query cannot be a base
    { kind: 'payload', folder: p.folder, baseUrl: 'https://user:pw@updates.example.com' },     // nor can credentials: the manifest is public
  ];
  for (const channel of invalid) {
    const r = await put(`/projects/${p.projectId}/profile`, { channel });
    assert.equal(r.status, 400, `${JSON.stringify(channel)} should be refused: ${r.text}`);
  }
  assert.deepEqual((await get(`/projects/${p.projectId}/profile`)).json.profile.channel, saved.json.profile.channel, 'a refused save changes nothing');
  // Nothing is published yet: the channel says so.
  const state = await get(`/projects/${p.projectId}/channel`);
  assert.equal(state.status, 200);
  assert.deepEqual([state.json.channel.kind, state.json.current, state.json.history], ['payload', null, []]);
});

test('publish: every delivered file is in the payload and in the manifest, and the manifest is written last', async () => {
  const p = project();
  await configure(p);
  const build = await cut(p);
  assert.equal(build.status, 'ready', JSON.stringify(build.verdict ?? build.error));
  const delivered: string[] = build.targets.flatMap((t: any) => t.delivered);
  assert.equal(delivered.length, 2, 'the build delivered its two files');
  // Cutting publishes nothing: a tester's app changes only when the owner says so.
  assert.equal(fs.existsSync(path.join(p.folder, MANIFEST_FILE)), false);
  assert.equal(build.publishedAt, null);

  const r = await post(`/${build.id}/publish`);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.steps, [...PUBLISH_STEPS].filter((s) => s !== 'command'), 'no publish command set: that step is not taken');
  const m = manifestOf(p.folder);
  assert.deepEqual(m, r.json.manifest, 'the response is the file');
  assert.equal(m.schema, MANIFEST_SCHEMA);
  assert.deepEqual([m.build.id, m.build.number, m.build.commit, m.build.label], [build.id, 1, build.commit, 'build 1']);
  assert.equal(m.previous, null);
  assert.equal(m.files.length, delivered.length);
  for (const file of delivered) {
    const entry = m.files.find((f: any) => f.name === path.basename(file));
    assert.ok(entry, `${file} is in the manifest`);
    const copy = path.join(p.folder, ...entry.path.split('/'));
    assert.equal(sha(copy), sha(file), `${entry.path} is the delivered file`);
    assert.deepEqual([entry.sha256, entry.bytes, entry.target], [sha(file), fs.statSync(file).size, 'web']);
    assert.ok(entry.path.startsWith(`${PAYLOADS_DIR}/build-1-${build.commit.slice(0, 12)}/`), entry.path);
    assert.equal(entry.url, `https://updates.example.com/my%20app/${entry.path.split('/').map(encodeURIComponent).join('/')}`);
  }
  // The sheet travels with the payload, and tells the tester to open what they already have.
  const sheet = fs.readFileSync(path.join(p.folder, ...m.sheet.path.split('/')), 'utf8');
  assert.match(sheet, /already (have )?installed/);
  assert.doesNotMatch(sheet, /same folder as this sheet/);
  assert.equal((await get(`/${build.id}/sheet`)).text, sheet, 'the route serves the same sheet');
  // The payload carries its own copy of the manifest: what was published, kept even when another build goes live.
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(p.folder, PAYLOADS_DIR, `build-1-${build.commit.slice(0, 12)}`, MANIFEST_FILE), 'utf8')), m);

  const after = (await get(`/${build.id}`)).json.build;
  assert.ok(after.publishedAt);
  const state = (await get(`/projects/${p.projectId}/channel`)).json;
  assert.deepEqual([state.current.buildId, state.current.ok, state.history.length], [build.id, true, 1]);
  assert.equal(state.current.manifestUrl, `https://updates.example.com/my%20app/${MANIFEST_FILE}`);

  // Publishing the same build again is the same payload, not a second one.
  const again = await post(`/${build.id}/publish`);
  assert.equal(again.status, 200, again.text);
  assert.deepEqual(payloadDirs(p.folder), [`build-1-${build.commit.slice(0, 12)}`]);
  assert.deepEqual(manifestOf(p.folder).files, m.files);
});

test('the publish command runs after the manifest is in place; when it fails, testers keep the build they had', async () => {
  const p = project();
  const seen = path.join(tmp('pc-seen-'), 'seen.json');
  // The command is the owner's upload. This one records what the manifest named when it ran, and fails on demand.
  const upload = `${NODE} -e "const fs=require('fs');const m=JSON.parse(fs.readFileSync(${JSON.stringify(path.join(p.folder, MANIFEST_FILE)).replace(/"/g, "'")},'utf8'));fs.writeFileSync(${JSON.stringify(seen).replace(/"/g, "'")},JSON.stringify({n:m.build.number,all:m.files.every(f=>fs.existsSync(require('path').join(${JSON.stringify(p.folder).replace(/"/g, "'")},f.path)))}));if(fs.existsSync('fail-upload')){console.log('upload refused: quota');process.exit(3)}"`;
  p.channel = { ...p.channel!, publishCommand: upload };
  await configure(p);
  const one = await cut(p);
  const ok = await post(`/${one.id}/publish`);
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual(ok.json.steps, [...PUBLISH_STEPS]);
  assert.deepEqual(JSON.parse(fs.readFileSync(seen, 'utf8')), { n: 1, all: true }, 'the command saw the new manifest, and every file it names');
  assert.deepEqual(ran.filter((r) => r.command === upload).map((r) => r.repo), [p.repo], 'run once, in the project\'s repo');

  const two = await cut(p, 'v2');
  fs.writeFileSync(path.join(p.repo, 'fail-upload'), '');
  const bad = await post(`/${two.id}/publish`);
  assert.equal(bad.status, 502, bad.text);
  assert.match(bad.json.error, /upload refused: quota/);
  assert.equal(manifestOf(p.folder).build.id, one.id, 'the manifest is back to the build testers have');
  assert.equal((await get(`/${two.id}`)).json.build.publishedAt, null, 'a build that did not go out is not marked published');
  const state = (await get(`/projects/${p.projectId}/channel`)).json;
  assert.equal(state.current.buildId, one.id);
  assert.deepEqual(state.history.map((h: any) => [h.buildId, h.ok]), [[two.id, false], [one.id, true]], 'the failed attempt is on record');

  fs.rmSync(path.join(p.repo, 'fail-upload'));
  const retry = await post(`/${two.id}/publish`);
  assert.equal(retry.status, 200, retry.text);
  assert.deepEqual([manifestOf(p.folder).build.id, manifestOf(p.folder).previous.buildId], [two.id, one.id]);

  // Going back is publishing the older build again.
  const back = await post(`/${one.id}/publish`);
  assert.equal(back.status, 200, back.text);
  assert.deepEqual([manifestOf(p.folder).build.id, manifestOf(p.folder).previous.buildId], [one.id, two.id]);
  assert.equal((await get(`/projects/${p.projectId}/channel`)).json.current.buildId, one.id);
});

test('every reason to refuse a publish: refused, and what testers read is untouched', async () => {
  // no-channel: the project delivers by folder, not by payload.
  const plain = project(null);
  await configure(plain);
  const plainBuild = await cut(plain);
  const noChannel = await post(`/${plainBuild.id}/publish`);
  assert.equal(noChannel.status, 409, noChannel.text);
  assert.equal(noChannel.json.reason, 'no-channel');

  // nothing-built: no build target, so there is no payload to publish.
  const empty = project();
  await configure(empty, []);
  const emptyBuild = await cut(empty);
  const nothing = await post(`/${emptyBuild.id}/publish`);
  assert.deepEqual([nothing.status, nothing.json.reason], [409, 'nothing-built'], nothing.text);

  const p = project();
  await configure(p);
  const good = await cut(p);
  assert.equal((await post(`/${good.id}/publish`)).status, 200);
  const before = fs.readFileSync(path.join(p.folder, MANIFEST_FILE), 'utf8');

  // not-ready: a build whose target failed stays a draft; one the tester failed is not sent to more testers.
  await put(`/projects/${p.projectId}/profile`, { build: [{ name: 'web', command: `${NODE} -e "process.exit(1)"`, artifact: 'dist/**' }] });
  const draft = await cut(p, 'v2');
  assert.equal(draft.status, 'draft');
  const notReady = await post(`/${draft.id}/publish`);
  assert.deepEqual([notReady.status, notReady.json.reason], [409, 'not-ready'], notReady.text);
  assert.equal((await post(`/${good.id}/verdict`, { status: 'failed', note: 'broken' })).status, 200);
  const failed = await post(`/${good.id}/publish`);
  assert.deepEqual([failed.status, failed.json.reason], [409, 'not-ready'], failed.text);

  // files-missing: the collected files were deleted since the cut.
  await put(`/projects/${p.projectId}/profile`, { build: [{ name: 'web', command: BUILD, artifact: 'dist/**' }] });
  const gone = await cut(p, 'v3');
  assert.equal(gone.status, 'ready', JSON.stringify(gone.error));
  fs.rmSync(gone.targets[0].delivered[0]);
  const missing = await post(`/${gone.id}/publish`);
  assert.deepEqual([missing.status, missing.json.reason], [409, 'files-missing'], missing.text);
  assert.equal(fs.readFileSync(path.join(p.folder, MANIFEST_FILE), 'utf8'), before, 'no refused publish changed the manifest');

  // busy: one publish per project at a time — the second is refused, not queued behind the first.
  const fresh = await cut(p, 'v4');
  const both = await Promise.all([post(`/${fresh.id}/publish`), post(`/${fresh.id}/publish`)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], both.map((r) => r.text).join(' | '));
  assert.equal(both.find((r) => r.status === 409)!.json.reason, 'busy');
  assert.equal((await post(`/${good.id}/verdict`, { status: 'passed' })).status, 200);
  assert.equal((await post(`/${good.id}/publish`)).status, 200, 'back to the first build');
  const live = fs.readFileSync(path.join(p.folder, MANIFEST_FILE), 'utf8');

  // remote-repo: the publish command runs on the machine NeonCore is on, in the project's repo.
  await put(`/projects/${p.projectId}/profile`, { channel: { ...p.channel, publishCommand: 'echo uploaded' } });
  elsewhere.add(p.repo);
  const remote = await post(`/${fresh.id}/publish`);
  elsewhere.delete(p.repo);
  assert.deepEqual([remote.status, remote.json.reason], [409, 'remote-repo'], remote.text);
  assert.equal(fs.readFileSync(path.join(p.folder, MANIFEST_FILE), 'utf8'), live, 'refused before anything was written');

  assert.equal((await post('/no-such-build/publish')).status, 404);
  assert.equal((await get('/projects/no-such-project/channel')).status, 404);
});

test(`retention: the last ${KEEP_PAYLOADS} payloads are kept, older ones NeonCore made are removed, and nothing else in the folder is touched`, async () => {
  const p = project();
  await configure(p);
  // Something the owner put there, and something that only looks like a payload.
  fs.mkdirSync(path.join(p.folder, PAYLOADS_DIR, 'build-0-handmade'), { recursive: true });
  fs.writeFileSync(path.join(p.folder, PAYLOADS_DIR, 'build-0-handmade', 'keep.txt'), 'mine');
  fs.writeFileSync(path.join(p.folder, 'index.html'), 'the download page');
  const builds: any[] = [];
  for (let i = 1; i <= KEEP_PAYLOADS + 2; i++) {
    const b = await cut(p, i === 1 ? undefined : `v${i}`);
    assert.equal((await post(`/${b.id}/publish`)).status, 200);
    builds.push(b);
  }
  const kept = builds.slice(-KEEP_PAYLOADS).map((b) => `build-${b.number}-${b.commit.slice(0, 12)}`);
  assert.deepEqual(payloadDirs(p.folder), ['build-0-handmade', ...kept].sort());
  assert.equal(fs.readFileSync(path.join(p.folder, PAYLOADS_DIR, 'build-0-handmade', 'keep.txt'), 'utf8'), 'mine');
  assert.equal(fs.readFileSync(path.join(p.folder, 'index.html'), 'utf8'), 'the download page');
  // Every file the live manifest names is there.
  const m = manifestOf(p.folder);
  assert.equal(m.build.id, builds.at(-1).id);
  for (const f of m.files) assert.ok(fs.existsSync(path.join(p.folder, ...f.path.split('/'))), f.path);
  // Rolling back to a build whose payload was removed puts it back: the collected files are the source.
  const old = await post(`/${builds[0].id}/publish`);
  assert.equal(old.status, 200, old.text);
  for (const f of manifestOf(p.folder).files) assert.ok(fs.existsSync(path.join(p.folder, ...f.path.split('/'))), f.path);
  // The live payload is never the one removed, however old its build.
  assert.ok(payloadDirs(p.folder).includes(`build-1-${builds[0].commit.slice(0, 12)}`));
  assert.equal(payloadDirs(p.folder).length, KEEP_PAYLOADS + 1, 'the handmade one + the last ones');
});
