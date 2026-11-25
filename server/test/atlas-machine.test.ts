/**
 * CODEATLAS ON ANOTHER MACHINE (docs/codeatlas-map/plan.md step 17). The runner maps the repo itself,
 * with its bundled collector, and sends back only records, in chunks; the server writes them.
 *   runner   atlas_collect / atlas_chunk / atlas_fingerprint, inside handleRepoOp AFTER the allowlist:
 *            EVERY atlas op refuses a repo outside the allowlist (set-based over ATLAS_OPS); chunks
 *            reassemble to the records; a chunk is bound to its job and its repo; no source text
 *   server   machine source: ready and equal to the local map; offline → failed "machine offline";
 *            a records schema the server does not read → failed "runner out of date"; the runner's
 *            refusal carried through; open asks the runner's fingerprint (offline → from the row)
 */
import './helpers/isolated-db.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installStubIO } from './helpers/stub-io.ts';
import { setMachineCall } from '../src/lib/repo-access.ts';
import { createMap, getMap } from '../src/lib/atlas/store.ts';
import { startMapJob } from '../src/lib/atlas/jobs.ts';
import { SOURCE_HANDLERS } from '../src/lib/atlas/sources.ts';
import { ATLAS_SCHEMA_VERSION } from '../src/lib/atlas/machine.ts';
import { SCHEMA_VERSION } from '../../packages/codeatlas/src/records.ts';
// @ts-expect-error — the runner is plain JS
import * as runner from '../../agent/runner/repo-ops.js';

installStubIO();
process.env.NEONCORE_ATLAS_DIR = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-machine-')));
after(() => { setTimeout(() => process.exit(), 1000).unref(); });

const ENV = { ...process.env, GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@t', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@t' };
const BODY = 'MACHINE_BODY_MARKER_77aa';
const COMMENT = 'MACHINE_COMMENT_MARKER_31bc';
function gitRepo(): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-machine-repo-')));
  fs.writeFileSync(path.join(d, 'a.ts'), `import { b } from './b';\n// ${COMMENT}\nexport function a(): string { return '${BODY}' + b(); }\n`);
  fs.writeFileSync(path.join(d, 'b.py'), `def helper():\n    return "${BODY}"\n`);
  fs.writeFileSync(path.join(d, 'b.ts'), `export function b(): string { return 'b'; }\n`);
  execFileSync('git', ['-c', 'init.defaultBranch=main', 'init', '-q'], { cwd: d });
  execFileSync('git', ['add', '-A'], { cwd: d });
  execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-qm', 'init'], { cwd: d, env: ENV });
  return d;
}
const repo = gitRepo();
const outside = gitRepo();
const REPOS = [{ path: repo, name: 'repo' }];

/** The other machine: m1 answers through the runner's own handler; anyone else is offline. */
const answers: unknown[] = [];
let tamper: ((res: Record<string, unknown>) => Record<string, unknown>) | null = null;
setMachineCall(async (machineId, request) => {
  if (machineId !== 'm1') return { ok: false, error: 'its runner is not connected' };
  let res = await runner.handleRepoOp({ ...(request as object), machineId }, { repos: REPOS });
  if (tamper) res = tamper(res);
  answers.push(res);
  return res;
});

test('the server reads the schema version the engine writes', () => {
  assert.equal(ATLAS_SCHEMA_VERSION, SCHEMA_VERSION);
});

test('runner: EVERY atlas op refuses a repo outside the allowlist, before doing anything', async () => {
  assert.deepEqual([...runner.ATLAS_OPS].sort(), ['atlas_chunk', 'atlas_collect', 'atlas_fingerprint']);
  for (const op of runner.ATLAS_OPS) {
    const res = await runner.handleRepoOp({ op, repoPath: outside, jobId: 'x', cursor: 1 }, { repos: REPOS });
    assert.equal(res.ok, false, op);
    assert.match(res.error, /not one of this machine's exposed repos/, op);
  }
});

test('runner: collect in small chunks reassembles to the records; a chunk is bound to its job and repo; no source text', async () => {
  runner.setAtlasChunkChars(500);
  try {
    const first = await runner.handleRepoOp({ op: 'atlas_collect', repoPath: repo }, { repos: REPOS });
    assert.equal(first.ok, true, first.error);
    assert.equal(first.schemaVersion, SCHEMA_VERSION);
    assert.ok(first.total > 2, `expected several chunks, got ${first.total}`);
    const parts = [first.chunk];
    const sent = [first];
    for (let cursor = 1; cursor < first.total; cursor++) {
      const r = await runner.handleRepoOp({ op: 'atlas_chunk', repoPath: repo, jobId: first.jobId, cursor }, { repos: REPOS });
      assert.equal(r.ok, true, r.error);
      assert.ok(r.chunk.length <= 500);
      assert.equal(r.done, cursor === first.total - 1);
      parts.push(r.chunk); sent.push(r);
    }
    const records = JSON.parse(parts.join(''));
    assert.deepEqual(records.files.map((f: { path: string }) => f.path).sort(), ['a.ts', 'b.py', 'b.ts']);
    assert.ok(records.symbols.some((s: { id: string }) => s.id === 'a.ts#a'));
    const text = JSON.stringify(sent);
    assert.equal(text.includes(BODY), false, 'a function body left the machine');
    assert.equal(text.includes(COMMENT), false, 'a comment left the machine');
    // a finished job is gone; an unknown job or a bad cursor is an error
    assert.equal((await runner.handleRepoOp({ op: 'atlas_chunk', repoPath: repo, jobId: first.jobId, cursor: 1 }, { repos: REPOS })).ok, false);
    assert.match((await runner.handleRepoOp({ op: 'atlas_chunk', repoPath: repo, jobId: 'nope', cursor: 1 }, { repos: REPOS })).error, /no such/);
    const again = await runner.handleRepoOp({ op: 'atlas_collect', repoPath: repo }, { repos: REPOS });
    assert.equal((await runner.handleRepoOp({ op: 'atlas_chunk', repoPath: repo, jobId: again.jobId, cursor: 999 }, { repos: REPOS })).ok, false);
  } finally {
    runner.setAtlasChunkChars(0);
  }
});

test('runner: atlas_fingerprint answers the same key a local fingerprint gives', async () => {
  const r = await runner.handleRepoOp({ op: 'atlas_fingerprint', repoPath: repo }, { repos: REPOS });
  assert.equal(r.ok, true, r.error);
  assert.match(r.fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(r.fingerprint, await SOURCE_HANDLERS.path.fingerprint(createMap({ kind: 'path', path: repo })));
});

test('server: a machine map is ready and equal to the local map; open asks the runner and leaves an unchanged map alone', async () => {
  const local = await startMapJob(createMap({ kind: 'path', path: repo }).id, { repoPath: repo });
  const m = createMap({ kind: 'machine', machineId: 'm1', path: repo });
  const done = await startMapJob(m.id, () => SOURCE_HANDLERS.machine.prepare(m));
  assert.equal(done.status, 'ready', done.error);
  assert.deepEqual(done.summary, local.summary);
  assert.deepEqual(done.cycles, local.cycles);
  assert.deepEqual(done.singleAuthor, local.singleAuthor);
  assert.equal(await SOURCE_HANDLERS.machine.fingerprint(getMap(m.id)!), done.fingerprint, 'the runner fingerprint matches what was mapped');
});

test('server: offline → failed "machine offline"; outside the allowlist → the runner\'s refusal; old runner → "runner out of date"', async () => {
  const off = createMap({ kind: 'machine', machineId: 'm2', path: repo });
  const o = await startMapJob(off.id, () => SOURCE_HANDLERS.machine.prepare(off));
  assert.equal(o.status, 'failed');
  assert.match(o.error ?? '', /machine offline/i);
  assert.equal(await SOURCE_HANDLERS.machine.fingerprint(getMap(off.id)!), null, 'offline: cannot tell, answer from the row');

  const far = createMap({ kind: 'machine', machineId: 'm1', path: outside });
  const f = await startMapJob(far.id, () => SOURCE_HANDLERS.machine.prepare(far));
  assert.equal(f.status, 'failed');
  assert.match(f.error ?? '', /not one of this machine's exposed repos/);
  assert.ok(!f.summary, 'nothing was indexed');

  tamper = (res) => (res.schemaVersion !== undefined ? { ...res, schemaVersion: 99 } : res);
  try {
    const old = createMap({ kind: 'machine', machineId: 'm1', path: repo + '/' + '.' });
    const r = await startMapJob(old.id, () => SOURCE_HANDLERS.machine.prepare(old));
    assert.equal(r.status, 'failed');
    assert.match(r.error ?? '', /runner out of date/);
  } finally { tamper = null; }
});

// ── review P1: chunks must fit through a real socket with the server's default packet limit ─────────
test('runner: every chunk of the worst-case text fits a default socket packet (1,000,000 bytes) once escaped', () => {
  const LIMIT = 1_000_000;
  for (const unit of ['"', '\\', 'é', '€', '漢', 'a']) {
    const text = unit.repeat(3_000_000);
    const chunks: string[] = runner.atlasChunks(text);
    assert.equal(chunks.join(''), text, `${JSON.stringify(unit)}: chunks must reassemble exactly`);
    for (const chunk of chunks) {
      const packet = JSON.stringify({ ok: true, jobId: crypto.randomUUID(), total: chunks.length, chunk, done: false, schemaVersion: 1 });
      assert.ok(Buffer.byteLength(packet) < LIMIT, `${JSON.stringify(unit)}: a chunk packet is ${Buffer.byteLength(packet)} bytes`);
    }
  }
});

test('runner over a real socket (server defaults): a repo whose records exceed one packet maps completely', { timeout: 120_000 }, async () => {
  const http = await import('node:http');
  const { Server } = await import('socket.io');
  const { createRequire } = await import('node:module');
  const { io: connect } = createRequire(path.resolve(import.meta.dirname, '..', '..', 'agent', 'runner', 'package.json'))('socket.io-client');
  // A plain folder big enough that its records are well over 1 MB.
  const big = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-machine-big-')));
  for (let i = 0; i < 1500; i++) fs.writeFileSync(path.join(big, `module_with_a_long_descriptive_name_${i}.ts`), `export function first_function_with_long_name_${i}(): number { return ${i}; }\nexport function second_function_with_long_name_${i}(): number { return first_function_with_long_name_${i}(); }\n`);
  const srv = http.createServer();
  const io = new Server(srv); // like ws.ts: no maxHttpBufferSize, so the 1e6-byte default applies
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const client = connect(`http://127.0.0.1:${(srv.address() as { port: number }).port}`, { transports: ['websocket'] });
  client.on('repo_op', (payload: object, ack: (r: unknown) => void) => { runner.handleRepoOp(payload, { repos: [{ path: big, name: 'big' }] }).then(ack); });
  const sock = await new Promise<import('socket.io').Socket>((r) => io.on('connection', r));
  let disconnected = '';
  sock.on('disconnect', (why) => { disconnected = why; });
  setMachineCall((_m, request, timeoutMs) => new Promise((resolve) => {
    sock.timeout(timeoutMs).emit('repo_op', request, (err: Error | null, res: never) => resolve(err ? { ok: false, error: err.message } : res));
  }));
  try {
    const { collectFromMachine } = await import('../src/lib/atlas/machine.ts');
    const { records } = await collectFromMachine('m-big', big) as { records: { files: unknown[] } };
    assert.equal(records.files.length, 1500);
    assert.equal(disconnected, '', 'the runner socket was dropped');
  } finally {
    client.close(); io.close(); srv.close();
  }
});

// ── review P2: runner-side collection can be stopped ───────────────────────────────────────────────
test('runner: a collect that outruns its time limit is stopped and refused; the next collect works', { timeout: 120_000 }, async () => {
  runner.setAtlasCollectTimeoutMs(1);
  try {
    const r = await runner.handleRepoOp({ op: 'atlas_collect', repoPath: repo }, { repos: REPOS });
    assert.equal(r.ok, false);
    assert.match(r.error, /timed out/);
  } finally {
    runner.setAtlasCollectTimeoutMs(0);
  }
  const ok = await runner.handleRepoOp({ op: 'atlas_collect', repoPath: repo }, { repos: REPOS });
  assert.equal(ok.ok, true, ok.error);
  assert.ok(JSON.parse(ok.chunk.length && ok.total === 1 ? ok.chunk : '{"files":[1]}').files.length > 0);
});
