/**
 * A meaning run through the real routes (docs/codeatlas-meaning/plan.md, T6), with a scriptable
 * fake cartridge. The sets:
 *   stop reasons   done · cap · timeout (the cartridge never answers) · failed (a prompt cannot be
 *                  sent) · failed (the cartridge cannot start) — every one ends 'running', keeps what
 *                  was submitted, and leaves no cartridge running (one that never started is never
 *                  stopped)
 *   cap            0 · below the first batch · exactly the first batch · unlimited → 0 · 0 · 1 · all
 *                  batches sent; no cartridge at all when even the first batch does not fit;
 *                  tokensUsed ≤ cap; "<n> items left"
 *   submissions    an unknown run, a batch that is not the current one, a missing item, an extra
 *                  item, an empty field → refused, nothing stored; the right one is then accepted
 *   estimates      unknown map 404 · another map's estimate 409 · unknown estimate 404 · a map on
 *                  another machine 409 · the run is announced on the socket when it ends
 */
import './helpers/isolated-db.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { installStubIO } from './helpers/stub-io.ts';

process.env.NEONCORE_ATLAS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-meaning-run-'));
const io = installStubIO();
const { default: router } = await import('../src/routes/atlas.ts');
const { default: settings } = await import('../src/routes/settings.ts');
const { setAtlasCartridges } = await import('../src/lib/atlas/cartridges.ts');
const { setMeaningTimeouts } = await import('../src/lib/atlas/meaning.ts');
const { createMap } = await import('../src/lib/atlas/store.ts');
const app = express();
app.use(express.json());
app.use('/api/atlas', router);
app.use('/api/settings', settings);
const server = await new Promise<import('node:http').Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => new Promise<void>((r) => server.close(() => r())));

async function call(method: string, url: string, body?: unknown) {
  const res = await fetch(base + url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const t = await res.text();
  return { status: res.status, json: t ? JSON.parse(t) : null };
}

type Mode = 'answer' | 'silent' | 'send-fails' | 'start-fails';
type Batch = { runId: string; batchId: string; tokens: number; items: { level: string; id: string }[] };
const fake = {
  mode: 'answer' as Mode, started: 0, stopped: [] as string[], live: new Set<string>(), batches: [] as Batch[], n: 0,
  reset(mode: Mode) { this.mode = mode; this.started = 0; this.stopped = []; this.live.clear(); this.batches = []; },
};
setAtlasCartridges({
  async start() { fake.started++; if (fake.mode === 'start-fails') throw new Error('no relay'); const id = `c${++fake.n}`; fake.live.add(id); return id; },
  async send(_id, prompt) {
    if (fake.mode === 'send-fails') throw new Error('not delivered');
    const b = JSON.parse(prompt.match(/```json atlas-meaning-batch\s*\n([\s\S]*?)\n```/)![1]) as Batch;
    fake.batches.push(b);
    if (fake.mode === 'silent') return;
    setTimeout(() => void call('POST', '/api/atlas/meaning/submit', {
      runId: b.runId, batchId: b.batchId,
      summaries: b.items.map((i) => ({ ...i, purpose: `p ${i.id}`, inputsOutputs: 'io', sideEffects: 'none', surprises: 'none' })),
      ...(b.items.some((i) => i.level === 'repository') ? { concepts: [] } : {}),
    }), 0);
  },
  async stop(id) { fake.stopped.push(id); fake.live.delete(id); },
});

function repo(): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'meaning-run-repo-')));
  const files: Record<string, string> = {
    'src/a.ts': 'export function foo(x: number): number {\n  return x + 1;\n}\n',
    'src/deep/d.ts': "import { foo } from '../a';\nexport function deep(): number {\n  return foo(3);\n}\n",
    'lib/b.ts': 'export function total(xs: number[]): number {\n  return xs.reduce((s, n) => s + n, 0);\n}\n',
  };
  for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); }
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t' };
  for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'init']]) execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: d, env });
  return d;
}
async function mapped() { const r = await call('POST', '/api/atlas?wait=1', { path: repo() }); assert.equal(r.json.status, 'ready', r.json.error); return r.json.id as string; }
async function runAll(id: string) {
  const e = await call('POST', `/api/atlas/${id}/meaning/estimate`);
  assert.equal(e.status, 201, JSON.stringify(e.json));
  const r = await call('POST', `/api/atlas/${id}/meaning/run?wait=1`, { estimateId: e.json.id });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return { estimate: e.json, run: r.json };
}
const ITEMS = 11; // 3 functions + 3 files + 3 folders (src, src/deep, lib) + 1 repository … + 0 (exact below)

test('every stop reason ends the run, keeps what was submitted and leaves no cartridge running', async () => {
  setMeaningTimeouts({ batchMs: 150 });
  const cases: { mode: Mode; status: string; stopReason: string | null; started: number; stopped: number; kept: boolean }[] = [
    { mode: 'answer', status: 'done', stopReason: null, started: 1, stopped: 1, kept: true },
    { mode: 'silent', status: 'failed', stopReason: 'timeout', started: 1, stopped: 1, kept: false },
    { mode: 'send-fails', status: 'failed', stopReason: 'failed', started: 1, stopped: 1, kept: false },
    { mode: 'start-fails', status: 'failed', stopReason: 'failed', started: 1, stopped: 0, kept: false },
  ];
  for (const k of cases) {
    fake.reset(k.mode);
    const id = await mapped();
    const { estimate, run } = await runAll(id);
    assert.equal(run.status, k.status, `${k.mode}: ${run.message}`);
    assert.equal(run.stopReason, k.stopReason, k.mode);
    assert.equal(fake.started, k.started, `${k.mode}: started`);
    assert.equal(fake.stopped.length, k.stopped, `${k.mode}: stopped`);
    assert.equal(fake.live.size, 0, `${k.mode}: a cartridge is still running`);
    const total = estimate.pending.length;
    assert.equal(run.itemsTotal, total);
    assert.equal(run.itemsDone + run.itemsLeft, total, k.mode);
    const m = (await call('GET', `/api/atlas/${id}/meaning`)).json;
    assert.equal(m.summaries.length, run.itemsDone, `${k.mode}: stored = done`);
    if (k.kept) assert.equal(run.itemsDone, total);
    if (k.status !== 'done') assert.ok(run.message.length > 0, `${k.mode}: no message`);
    const ended = io.emissions.filter((e) => e.event === 'atlas_meaning_updated' && (e.payload as { mapId: string }).mapId === id);
    assert.ok(ended.length >= 1, `${k.mode}: the run's end was not announced`);
  }
  setMeaningTimeouts(null);
});

test('the cap over its set: 0, below the first batch, exactly the first batch, unlimited', async () => {
  fake.reset('answer');
  await call('PUT', '/api/settings', { atlas_meaning_token_cap: '1000000' });
  const probe = await mapped();
  await runAll(probe);
  const [t1] = fake.batches.map((b) => b.tokens);
  const all = fake.batches.length;
  assert.ok(all >= 3, `${all} batches`);
  for (const [cap, sent] of [[0, 0], [t1 - 1, 0], [t1, 1], [10_000_000, all]] as const) {
    fake.reset('answer');
    await call('PUT', '/api/settings', { atlas_meaning_token_cap: String(cap) });
    const id = await mapped();
    const { estimate, run } = await runAll(id);
    assert.equal(estimate.tokenCap, cap);
    assert.equal(fake.batches.length, sent, `cap ${cap}`);
    assert.equal(fake.started, sent ? 1 : 0, `cap ${cap}: a cartridge started for nothing`);
    assert.equal(fake.live.size, 0);
    assert.ok(run.tokensUsed <= cap, `cap ${cap}: used ${run.tokensUsed}`);
    assert.equal(run.tokensUsed, fake.batches.reduce((s, b) => s + b.tokens, 0));
    if (sent < all) {
      assert.equal(run.status, 'stopped'); assert.equal(run.stopReason, 'cap');
      assert.match(run.message, new RegExp(`\\b${run.itemsLeft} items left\\b`));
      assert.ok(run.itemsLeft > 0);
    } else assert.equal(run.status, 'done');
  }
  await call('PUT', '/api/settings', { atlas_meaning_token_cap: '1000000' });
});

test('a submission that is not exactly the current batch is refused and stores nothing', async () => {
  fake.reset('silent');
  setMeaningTimeouts({ batchMs: 5000 });
  const id = await mapped();
  const e = await call('POST', `/api/atlas/${id}/meaning/estimate`);
  const running = call('POST', `/api/atlas/${id}/meaning/run?wait=1`, { estimateId: e.json.id });
  while (!fake.batches.length) await new Promise((r) => setTimeout(r, 5));
  const b = fake.batches[0];
  const good = b.items.map((i) => ({ ...i, purpose: 'p', inputsOutputs: 'io', sideEffects: 'none', surprises: 'none' }));
  const bad: [string, unknown, number][] = [
    ['unknown run', { runId: 'nope', batchId: b.batchId, summaries: good }, 404],
    ['not the current batch', { runId: b.runId, batchId: 'other', summaries: good }, 409],
    ['a missing item', { runId: b.runId, batchId: b.batchId, summaries: good.slice(1) }, 400],
    ['an extra item', { runId: b.runId, batchId: b.batchId, summaries: [...good, { ...good[0], id: 'src/zz.ts' }] }, 400],
    ['an empty field', { runId: b.runId, batchId: b.batchId, summaries: [{ ...good[0], purpose: '' }, ...good.slice(1)] }, 400],
  ];
  for (const [name, body, status] of bad) {
    const r = await call('POST', '/api/atlas/meaning/submit', body);
    assert.equal(r.status, status, `${name}: ${JSON.stringify(r.json)}`);
    assert.equal((await call('GET', `/api/atlas/${id}/meaning`)).json.summaries.length, 0, `${name} stored something`);
  }
  fake.mode = 'answer';
  const ok = await call('POST', '/api/atlas/meaning/submit', { runId: b.runId, batchId: b.batchId, summaries: good, ...(b.items.some((i) => i.level === 'repository') ? { concepts: [] } : {}) });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  // From here the fake answers the later batches itself: the run carries on and finishes.
  const run = (await running).json;
  assert.equal(run.status, 'done', run.message);
  assert.equal(run.itemsDone, e.json.pending.length);
  assert.equal(fake.live.size, 0);
  setMeaningTimeouts(null);
});

test('estimates: unknown map, another map\'s estimate, unknown estimate, a map on another machine', async () => {
  fake.reset('answer');
  assert.equal((await call('POST', '/api/atlas/nope/meaning/estimate')).status, 404);
  const a = await mapped(); const b = await mapped();
  const ea = await call('POST', `/api/atlas/${a}/meaning/estimate`);
  assert.equal((await call('POST', `/api/atlas/${b}/meaning/run?wait=1`, { estimateId: ea.json.id })).status, 409);
  assert.equal((await call('POST', `/api/atlas/${a}/meaning/estimate/nope/cancel`)).status, 404);
  assert.equal((await call('GET', `/api/atlas/${a}/meaning/runs/nope`)).status, 404);
  const far = createMap({ kind: 'machine', machineId: 'box', path: '/far' });
  const r = await call('POST', `/api/atlas/${far.id}/meaning/estimate`);
  assert.ok(r.status === 409, `a map that is not ready / not local → ${r.status}`);
  assert.equal(fake.started, 0);
  void ITEMS;
});
