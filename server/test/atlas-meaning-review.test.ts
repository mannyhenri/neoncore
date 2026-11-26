/**
 * Phase 4 review fixes (todos/codeatlas-meaning/p1.md, p2.md), through the real routes with a
 * scriptable fake cartridge.
 *   P1 provenance   a summary is only ever stored for the code it was written from: a file edited or
 *                   deleted after mapping — before the run, or mid-run before its batch — stops the
 *                   run ("changed since the map was built — Refresh"), nothing of it is sent or
 *                   stored, and the cartridge is stopped; unchanged code is summarized as usual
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

process.env.NEONCORE_ATLAS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-meaning-review-'));
installStubIO();
const { default: router } = await import('../src/routes/atlas.ts');
const { setAtlasCartridges } = await import('../src/lib/atlas/cartridges.ts');
const app = express();
app.use(express.json({ limit: '10mb' }));
app.use('/api/atlas', router);
const server = await new Promise<import('node:http').Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => new Promise<void>((r) => server.close(() => r())));

async function call(method: string, url: string, body?: unknown) {
  const res = await fetch(base + url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const t = await res.text();
  return { status: res.status, json: t ? JSON.parse(t) : null };
}

type Batch = { runId: string; batchId: string; tokens: number; items: { level: string; id: string }[] };
export const fake = {
  started: 0, live: new Set<string>(), batches: [] as Batch[], prompts: [] as string[], n: 0,
  onBatch: null as null | ((b: Batch, i: number) => void),
  answer: true,
  /** While set, start() waits for it: a cartridge that is still starting. */
  gate: null as Promise<void> | null,
  reset() { this.started = 0; this.live.clear(); this.batches = []; this.prompts = []; this.onBatch = null; this.answer = true; this.gate = null; },
};
export const summary = (i: { level: string; id: string }) => ({ ...i, purpose: `p ${i.id}`, inputsOutputs: 'io', sideEffects: 'none', surprises: 'none' });
setAtlasCartridges({
  async start() { fake.started++; if (fake.gate) await fake.gate; const id = `r${++fake.n}`; fake.live.add(id); return id; },
  async send(_id, prompt) {
    fake.prompts.push(prompt);
    const m = prompt.match(/```json atlas-meaning-batch\s*\n([\s\S]*?)\n```/);
    if (!m) return;
    const b = JSON.parse(m[1]) as Batch;
    fake.batches.push(b);
    fake.onBatch?.(b, fake.batches.length - 1);
    if (!fake.answer) return;
    const repoBatch = b.items.some((i) => i.level === 'repository');
    setTimeout(() => void call('POST', '/api/atlas/meaning/submit', { runId: b.runId, batchId: b.batchId, summaries: b.items.map(summary), ...(repoBatch ? { concepts: [] } : {}) }), 0);
  },
  async stop(id) { fake.live.delete(id); },
});

export function gitRepo(files: Record<string, string>): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'review-repo-')));
  for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); }
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t' };
  for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'init']]) execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: d, env });
  return d;
}
const SMALL = { 'src/a.ts': 'export function foo(): number {\n  return 1;\n}\n', 'lib/b.ts': 'export function bar(): number {\n  return 2;\n}\n' };
async function mapped(files: Record<string, string> = SMALL) { const repo = gitRepo(files); const r = await call('POST', '/api/atlas?wait=1', { path: repo }); assert.equal(r.json.status, 'ready', r.json.error); return { id: r.json.id as string, repo }; }
async function explain(id: string) {
  const e = await call('POST', `/api/atlas/${id}/meaning/estimate`);
  assert.equal(e.status, 201, JSON.stringify(e.json));
  return (await call('POST', `/api/atlas/${id}/meaning/run?wait=1`, { estimateId: e.json.id })).json;
}
const stored = async (id: string) => (await call('GET', `/api/atlas/${id}/meaning`)).json;
// One function per file, each file over the 24k-token batch budget, so every file is its own batch.
const big = (name: string) => `export function ${name}(): number {\n${'  // filler line for size\n'.repeat(4000)}  return 1;\n}\n`;

test('P1 provenance: summaries only ever describe the code they were written from', async () => {
  // Unchanged: done, every item stored.
  fake.reset();
  const ok = await mapped();
  const done = await explain(ok.id);
  assert.equal(done.status, 'done', done.message);
  assert.equal((await stored(ok.id)).summaries.length, done.itemsTotal);

  // Edited, or deleted, after mapping and before the run: nothing is sent, nothing stored.
  for (const how of ['edited', 'deleted'] as const) {
    fake.reset();
    const m = await mapped();
    if (how === 'edited') fs.writeFileSync(path.join(m.repo, 'src/a.ts'), 'export function foo(): number {\n  return 42;\n}\n');
    else fs.rmSync(path.join(m.repo, 'src/a.ts'));
    const run = await explain(m.id);
    assert.equal(run.status, 'failed', `${how}: ${run.message}`);
    assert.match(run.message, /src\/a\.ts/);
    assert.match(run.message, /changed since the map was built|missing/i);
    assert.match(run.message, /refresh/i);
    assert.equal(fake.started, 0, `${how}: a cartridge started`);
    assert.equal(fake.prompts.length, 0);
    assert.equal((await stored(m.id)).summaries.length, 0, `${how}: something was stored`);
  }

  // Edited mid-run, after batch 1 was sent and before its own batch: the run stops there.
  fake.reset();
  const m = await mapped({ 'a/one.ts': big('one'), 'b/two.ts': big('two') });
  fake.onBatch = (_b, i) => { if (i === 0) fs.writeFileSync(path.join(m.repo, 'b/two.ts'), big('two').replace('return 1', 'return 2')); };
  const run = await explain(m.id);
  assert.equal(run.status, 'failed', run.message);
  assert.match(run.message, /b\/two\.ts/);
  assert.equal(fake.batches.length, 1, 'a batch was sent for the changed file');
  assert.equal(fake.live.size, 0, 'the cartridge was left running');
  const kept = (await stored(m.id)).summaries.map((s: { id: string }) => s.id).sort();
  assert.deepEqual(kept, ['a/one.ts', 'a/one.ts#one'], 'what was done before is kept, nothing of the changed file');
  assert.ok(!fake.prompts.some((p) => p.includes('return 2')), 'the changed code reached a prompt');
});

test('P1 concepts: the repository batch must carry a concepts list (empty is fine) — without one it is refused and nothing is stored', async () => {
  fake.reset();
  const m = await mapped();
  let held: Batch | null = null;
  fake.onBatch = (b) => { if (b.items.some((i) => i.level === 'repository')) { held = b; fake.answer = false; } };
  const e = await call('POST', `/api/atlas/${m.id}/meaning/estimate`);
  const running = call('POST', `/api/atlas/${m.id}/meaning/run?wait=1`, { estimateId: e.json.id });
  while (!held) await new Promise((r) => setTimeout(r, 5));
  const b = held as Batch;
  const before = (await stored(m.id)).summaries.length;
  for (const concepts of [undefined, null, 'none', { name: 'x' }]) {
    const r = await call('POST', '/api/atlas/meaning/submit', { runId: b.runId, batchId: b.batchId, summaries: b.items.map(summary), ...(concepts === undefined ? {} : { concepts }) });
    assert.equal(r.status, 400, `concepts ${JSON.stringify(concepts)} → ${r.status}`);
    assert.match(r.json.error, /concepts/);
    assert.equal((await stored(m.id)).summaries.length, before, 'a refused repository batch stored summaries');
  }
  const ok = await call('POST', '/api/atlas/meaning/submit', { runId: b.runId, batchId: b.batchId, summaries: b.items.map(summary), concepts: [] });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal((await running).json.status, 'done');
});

test('P2 memory: ended runs, ended Asks and old estimates are evicted after the retention; a running run never is', async () => {
  const { setMeaningRetention, meaningMemory, setMeaningTimeouts } = await import('../src/lib/atlas/meaning.ts');
  const { setAskTimeout } = await import('../src/lib/atlas/ask.ts');
  fake.reset();
  const m = await mapped();
  // A used estimate is dropped at once.
  const before = meaningMemory().estimates;
  const done = await explain(m.id);
  assert.equal(done.status, 'done');
  assert.equal(meaningMemory().estimates, before, 'a used estimate stayed in memory');
  // Old estimates (open or cancelled), the ended run and an ended Ask go after the retention.
  const open = (await call('POST', `/api/atlas/${m.id}/meaning/estimate`)).json;
  const cancelled = (await call('POST', `/api/atlas/${m.id}/meaning/estimate`)).json;
  await call('POST', `/api/atlas/${m.id}/meaning/estimate/${cancelled.id}/cancel`);
  setAskTimeout(30);
  const ask = (await call('POST', `/api/atlas/${m.id}/ask?wait=1`, { question: 'anyone?' })).json;
  assert.equal(ask.status, 'failed');
  setMeaningRetention(0);
  // A run that is still going, on another map, must survive the sweep.
  const other = await mapped();
  fake.answer = false;
  setMeaningTimeouts({ batchMs: 3000 });
  const e2 = (await call('POST', `/api/atlas/${other.id}/meaning/estimate`)).json;
  const sentBefore = fake.batches.length;
  const going = call('POST', `/api/atlas/${other.id}/meaning/run?wait=1`, { estimateId: e2.id });
  while (fake.batches.length === sentBefore) await new Promise((r) => setTimeout(r, 5));
  const runningId = fake.batches[sentBefore].runId;
  await call('POST', `/api/atlas/${m.id}/meaning/estimate`); // any new estimate sweeps
  assert.equal((await call('GET', `/api/atlas/${m.id}/meaning/runs/${done.id}`)).status, 404, 'the ended run is still kept');
  assert.equal((await call('GET', `/api/atlas/${m.id}/ask/${ask.id}`)).status, 404, 'the ended Ask is still kept');
  assert.equal((await call('POST', `/api/atlas/${m.id}/meaning/run?wait=1`, { estimateId: open.id })).status, 409, 'an expired estimate ran');
  assert.equal((await call('POST', `/api/atlas/${m.id}/meaning/estimate/${cancelled.id}/cancel`)).status, 404, 'the old cancelled estimate is still kept');
  const r = await call('GET', `/api/atlas/${other.id}/meaning/runs/${runningId}`);
  assert.equal(r.status, 200, 'a running run was evicted');
  assert.equal(r.json.status, 'running');
  fake.answer = true;
  setMeaningTimeouts({ batchMs: 50 });
  await going;
  setMeaningTimeouts(null); setMeaningRetention(null); setAskTimeout(null);
});

test('P2 batches: a run reads the stored summaries once, however many batches it sends', async () => {
  const { meaningEngine } = await import('../src/lib/atlas/meaning.ts');
  const engine = await meaningEngine();
  const original = engine.openMeaning;
  let reads = 0;
  engine.openMeaning = (file: string) => { const s = original(file); const summaries = s.summaries.bind(s); return { ...s, summaries: () => { reads++; return summaries(); } }; };
  try {
    fake.reset();
    const m = await mapped({ 'a/x/one.ts': 'export function one(): number {\n  return 1;\n}\n', 'a/two.ts': 'export function two(): number {\n  return 2;\n}\n', 'b/three.ts': 'export function three(): number {\n  return 3;\n}\n' });
    const run = await explain(m.id);
    assert.equal(run.status, 'done', run.message);
    assert.ok(fake.batches.length >= 3, `${fake.batches.length} batches`);
    assert.equal(reads, 1, `${reads} full reads of the summaries for ${fake.batches.length} batches`);
    // Parents still quote the children submitted earlier in the same run.
    const folderBatch = fake.prompts.find((p) => p.includes('"id":"a"') && p.includes('"level":"folder"'))!;
    assert.match(folderBatch, /p a\/two\.ts/, 'a folder prompt does not quote its child written in this run');
  } finally { engine.openMeaning = original; }
});

test('P2 caching: GET /meaning recomputes only when the map or its summaries changed; a never-explained map costs nothing on refresh', async () => {
  const { meaningEngine } = await import('../src/lib/atlas/meaning.ts');
  const engine = await meaningEngine();
  const original = engine.meaningState;
  let computed = 0;
  engine.meaningState = (a: string, s: string) => { computed++; return original(a, s); };
  try {
    fake.reset();
    const m = await mapped();
    // Never explained: a refresh announces without computing the state.
    let c0 = computed;
    assert.equal((await call('POST', `/api/atlas/${m.id}/refresh?wait=1`)).status, 200);
    assert.equal(computed, c0, 'a refresh of a never-explained map computed the meaning state');
    // Two opens of an unchanged map: one computation.
    c0 = computed;
    const first = (await call('GET', `/api/atlas/${m.id}/meaning`)).json;
    const second = (await call('GET', `/api/atlas/${m.id}/meaning`)).json;
    assert.deepEqual(second, first);
    assert.equal(computed - c0, 1, 'the second open recomputed an unchanged state');
    // A run writes summaries: the next open shows them.
    await explain(m.id);
    const after = (await call('GET', `/api/atlas/${m.id}/meaning`)).json;
    assert.ok(after.summaries.length > 0, 'the cache hid the new summaries');
    // An edit + refresh changes the map: the next open shows the stale items.
    fs.writeFileSync(path.join(m.repo, 'src/a.ts'), 'export function foo(): number {\n  return 7;\n}\n');
    await call('POST', `/api/atlas/${m.id}/refresh?wait=1`);
    const stale = (await call('GET', `/api/atlas/${m.id}/meaning`)).json;
    assert.ok(stale.stale > 0, 'the cache hid the stale items after a refresh');
  } finally { engine.meaningState = original; }
});

test('P2 progress: GET /meaning carries the run in progress, and nothing once it ended', async () => {
  fake.reset();
  fake.answer = false;
  const m = await mapped();
  const e = (await call('POST', `/api/atlas/${m.id}/meaning/estimate`)).json;
  const going = call('POST', `/api/atlas/${m.id}/meaning/run?wait=1`, { estimateId: e.id });
  while (!fake.batches.length) await new Promise((r) => setTimeout(r, 5));
  const during = (await call('GET', `/api/atlas/${m.id}/meaning`)).json;
  assert.equal(during.run?.status, 'running', 'a reload cannot see the run in progress');
  assert.equal(during.run.id, fake.batches[0].runId);
  assert.equal(during.run.itemsTotal, e.pending.length);
  fake.answer = true;
  const b = fake.batches[0];
  await call('POST', '/api/atlas/meaning/submit', { runId: b.runId, batchId: b.batchId, summaries: b.items.map(summary), ...(b.items.some((i) => i.level === 'repository') ? { concepts: [] } : {}) });
  assert.equal((await going).json.status, 'done');
  assert.equal('run' in (await call('GET', `/api/atlas/${m.id}/meaning`)).json, false, 'an ended run is still reported as in progress');
});

test('P2 old atlas: a map built by an older CodeAtlas asks for a Refresh instead of failing with a 500', async () => {
  const { writeRecords } = await import('../../packages/codeatlas/src/store.ts');
  fake.reset();
  const m = await mapped();
  const atlasFile = (await call('GET', `/api/atlas`)).json.find((x: { id: string }) => x.id === m.id).atlasFile as string;
  writeRecords(atlasFile, { schemaVersion: 1, meta: { builtFromCommit: null, fingerprint: 'old', warnings: [], isGit: true, shallow: false }, files: [], symbols: [], edges: [], commits: [], changes: [], coupling: [] } as never);
  const est = await call('POST', `/api/atlas/${m.id}/meaning/estimate`);
  assert.equal(est.status, 409, JSON.stringify(est.json));
  assert.match(est.json.error, /older CodeAtlas.*Refresh/i);
  const ask = await call('POST', `/api/atlas/${m.id}/ask?wait=1`, { question: 'q' });
  assert.equal(ask.status, 409, JSON.stringify(ask.json));
  assert.match(ask.json.error, /Refresh/);
  const got = await call('GET', `/api/atlas/${m.id}/meaning`);
  assert.equal(got.status, 200, JSON.stringify(got.json));
  assert.deepEqual([got.json.summaries, got.json.stale], [[], 0]);
  assert.equal(fake.started, 0);
  // A Refresh maps it again with this CodeAtlas, and it can be explained.
  assert.equal((await call('POST', `/api/atlas/${m.id}/refresh?wait=1`)).json.status, 'ready');
  assert.equal((await call('POST', `/api/atlas/${m.id}/meaning/estimate`)).status, 201);
});

test('P2 logging: a run logs its start and its end (status, items, tokens), and a failed Ask logs why', async () => {
  const { setAskTimeout } = await import('../src/lib/atlas/ask.ts');
  const lines: string[] = [];
  const log = console.log; const err = console.error;
  console.log = (...a: unknown[]) => { lines.push(a.join(' ')); };
  console.error = (...a: unknown[]) => { lines.push(a.join(' ')); };
  try {
    fake.reset();
    const m = await mapped();
    const run = await explain(m.id);
    const mine = lines.filter((l) => l.includes(run.id));
    assert.ok(mine.some((l) => /\[atlas\].*meaning run.*start/i.test(l) && l.includes(m.id)), `no start line:\n${lines.join('\n')}`);
    assert.ok(mine.some((l) => /\[atlas\].*meaning run.*done/.test(l) && l.includes(`${run.itemsDone}/${run.itemsTotal}`) && l.includes(String(run.tokensUsed))), `no end line:\n${lines.join('\n')}`);
    setAskTimeout(20);
    const ask = (await call('POST', `/api/atlas/${m.id}/ask?wait=1`, { question: 'q' })).json;
    assert.equal(ask.status, 'failed');
    assert.ok(lines.some((l) => /\[atlas\].*Ask/.test(l) && l.includes(ask.id) && /did not answer/.test(l)), `no Ask failure line:\n${lines.join('\n')}`);
  } finally { console.log = log; console.error = err; setAskTimeout(null); }
});

test('P2 Ask staleness: a summary of code that changed reaches the Ask prompt marked stale', async () => {
  const { meaningEngine } = await import('../src/lib/atlas/meaning.ts');
  const { setAskTimeout } = await import('../src/lib/atlas/ask.ts');
  fake.reset();
  const m = await mapped();
  const atlasFile = (await call('GET', '/api/atlas')).json.find((x: { id: string }) => x.id === m.id).atlasFile as string;
  const engine = await meaningEngine();
  const items = engine.currentItems(atlasFile);
  const store = engine.openMeaning(engine.meaningFileOf(atlasFile));
  store.upsert(items.map((c) => ({ ...c.item, purpose: `p ${c.item.id}`, inputsOutputs: 'io', sideEffects: 'none', surprises: 'none', hash: c.item.id === 'src/a.ts' ? 'an-older-hash' : c.hash, runId: 't' })));
  store.close();
  setAskTimeout(20);
  await call('POST', `/api/atlas/${m.id}/ask?wait=1`, { question: 'q' });
  setAskTimeout(null);
  const p = fake.prompts.at(-1)!;
  assert.match(p, /<repo-data level="file" id="src\/a\.ts" stale="true">/, 'the stale summary is not marked');
  assert.match(p, /<repo-data level="file" id="lib\/b\.ts">/);
});


test('P2 delete mid-flight, over the whole set: {meaning run, Ask} × {cartridge starting, waiting for an answer} — it ends "removed", sends nothing more, its cartridge stops, no sidecar is left', async () => {
  const { setAskTimeout, setMeaningTimeouts } = { ...(await import('../src/lib/atlas/ask.ts')), ...(await import('../src/lib/atlas/meaning.ts')) };
  setAskTimeout(10_000); setMeaningTimeouts({ batchMs: 10_000 }); // never the timeout: only the removal may end it
  for (const kind of ['meaning', 'ask'] as const) {
    for (const phase of ['starting', 'waiting'] as const) {
      const name = `${kind} while ${phase}`;
      fake.reset();
      fake.answer = false;
      const m = await mapped();
      const atlasFile = (await call('GET', '/api/atlas')).json.find((x: { id: string }) => x.id === m.id).atlasFile as string;
      let release: () => void = () => {};
      if (phase === 'starting') fake.gate = new Promise<void>((r) => { release = r; });
      const pending = kind === 'meaning'
        ? (async () => { const e = (await call('POST', `/api/atlas/${m.id}/meaning/estimate`)).json; return (await call('POST', `/api/atlas/${m.id}/meaning/run?wait=1`, { estimateId: e.id })).json; })()
        : call('POST', `/api/atlas/${m.id}/ask?wait=1`, { question: 'still there?' }).then((r) => r.json);
      if (phase === 'starting') while (fake.started === 0) await new Promise((r) => setTimeout(r, 5));
      else while (fake.prompts.length === 0) await new Promise((r) => setTimeout(r, 5));
      const promptsAtRemoval = fake.prompts.length;
      const removing = call('DELETE', `/api/atlas/${m.id}`);
      await new Promise((r) => setTimeout(r, 30)); // the delete is now waiting on it
      release();
      assert.equal((await removing).status, 204, name);
      const ended = await pending;
      assert.equal(ended.status, 'failed', `${name}: ${JSON.stringify(ended)}`);
      assert.match(ended.message ?? ended.error, /removed/i, name);
      assert.equal(fake.prompts.length, promptsAtRemoval, `${name}: a prompt was sent after the map was removed`);
      assert.equal(fake.live.size, 0, `${name}: the cartridge was left running`);
      assert.equal(fs.existsSync(atlasFile.replace(/\.db$/, '.meaning.db')), false, `${name}: a sidecar was left or recreated`);
    }
  }
  setAskTimeout(null); setMeaningTimeouts(null);
});
