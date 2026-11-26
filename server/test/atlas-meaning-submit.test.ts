/**
 * Submission hardening (docs/codeatlas-meaning/plan.md D4, T8): the server trusts nothing a cartridge
 * sends, and a map that goes away takes its runs and questions with it.
 *   concepts     on the repository batch, each refused and storing nothing: more than 50 · a name
 *                over 80 chars · a meaning over 300 · more than 30 links · two with the same name ·
 *                concepts on a batch that is not the repository's. A valid set keeps only links
 *                that are files or symbols of the map.
 *   fields       a summary text over 2,000 chars is refused
 *   one run      a second run on a map that has one going → 409
 *   map removed  mid-run: the run fails ("removed"), its cartridge stops, a late submit is refused
 *                and the sidecar is not recreated · mid-Ask: the Ask fails and its cartridge stops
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

process.env.NEONCORE_ATLAS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-meaning-submit-'));
installStubIO();
const { default: router } = await import('../src/routes/atlas.ts');
const { setAtlasCartridges } = await import('../src/lib/atlas/cartridges.ts');
const app = express();
app.use(express.json({ limit: '5mb' }));
app.use('/api/atlas', router);
const server = await new Promise<import('node:http').Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => new Promise<void>((r) => server.close(() => r())));

async function call(method: string, url: string, body?: unknown) {
  const res = await fetch(base + url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const t = await res.text();
  return { status: res.status, json: t ? JSON.parse(t) : null };
}

type Batch = { runId: string; batchId: string; items: { level: string; id: string }[] };
const fake = { holdRepository: false, holdAll: false, live: new Set<string>(), held: [] as Batch[], asks: [] as string[], n: 0 };
const body = (i: { level: string; id: string }) => ({ ...i, purpose: `p ${i.id}`, inputsOutputs: 'io', sideEffects: 'none', surprises: 'none' });
setAtlasCartridges({
  async start() { const id = `s${++fake.n}`; fake.live.add(id); return id; },
  async send(_id, prompt) {
    const ask = prompt.match(/```json atlas-ask\s*\n([\s\S]*?)\n```/);
    if (ask) { fake.asks.push(JSON.parse(ask[1]).askId); return; }
    const b = JSON.parse(prompt.match(/```json atlas-meaning-batch\s*\n([\s\S]*?)\n```/)![1]) as Batch;
    if (fake.holdAll || (fake.holdRepository && b.items.some((i) => i.level === 'repository'))) { fake.held.push(b); return; }
    setTimeout(() => void call('POST', '/api/atlas/meaning/submit', { runId: b.runId, batchId: b.batchId, summaries: b.items.map(body), ...(b.items.some((i) => i.level === 'repository') ? { concepts: [] } : {}) }), 0);
  },
  async stop(id) { fake.live.delete(id); },
});

function repo(): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'submit-repo-')));
  const files: Record<string, string> = { 'src/a.ts': 'export function foo(): number {\n  return 1;\n}\n', 'lib/b.ts': 'export function bar(): number {\n  return 2;\n}\n' };
  for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); }
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t' };
  for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'init']]) execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: d, env });
  return d;
}
async function mapped() { const r = await call('POST', '/api/atlas?wait=1', { path: repo() }); return r.json as { id: string; atlasFile: string }; }
async function startRun(id: string) {
  const e = await call('POST', `/api/atlas/${id}/meaning/estimate`);
  return { estimate: e.json, done: call('POST', `/api/atlas/${id}/meaning/run?wait=1`, { estimateId: e.json.id }) };
}
const until = async (f: () => boolean) => { for (let i = 0; i < 2000 && !f(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(f(), 'timed out waiting'); };
const stored = async (id: string) => (await call('GET', `/api/atlas/${id}/meaning`)).json;

test('concepts and fields: every over-limit or misplaced submission is refused and stores nothing', async () => {
  fake.holdRepository = true; fake.holdAll = false; fake.held = [];
  const map = await mapped();
  const { done } = await startRun(map.id);
  await until(() => fake.held.length === 1);
  const b = fake.held[0];
  const good = b.items.map(body);
  const c = (n: number, over: Record<string, unknown> = {}) => Array.from({ length: n }, (_, i) => ({ name: `C${i}`, meaning: 'm', links: ['src/a.ts'], ...over }));
  const bad: [string, unknown][] = [
    ['51 concepts', c(51)],
    ['a name over 80', c(1, { name: 'n'.repeat(81) })],
    ['a meaning over 300', c(1, { meaning: 'm'.repeat(301) })],
    ['31 links', c(1, { links: Array.from({ length: 31 }, () => 'src/a.ts') })],
    ['the same name twice', [{ name: 'Invoice', meaning: 'a', links: [] }, { name: 'invoice', meaning: 'b', links: [] }]],
    ['not a list', { name: 'x' }],
  ];
  const before = (await stored(map.id)).summaries.length;
  for (const [name, concepts] of bad) {
    const r = await call('POST', '/api/atlas/meaning/submit', { runId: b.runId, batchId: b.batchId, summaries: good, concepts });
    assert.equal(r.status, 400, `${name}: ${JSON.stringify(r.json)}`);
    const s = await stored(map.id);
    assert.equal(s.summaries.length, before, `${name} stored summaries`);
    assert.deepEqual(s.concepts, [], `${name} stored concepts`);
  }
  const long = await call('POST', '/api/atlas/meaning/submit', { runId: b.runId, batchId: b.batchId, summaries: [{ ...good[0], surprises: 's'.repeat(2001) }] });
  assert.equal(long.status, 400);
  const ok = await call('POST', '/api/atlas/meaning/submit', {
    runId: b.runId, batchId: b.batchId, summaries: good,
    concepts: [{ name: 'Invoice', meaning: 'totals', links: ['src/a.ts', 'src', '.', 'src/ghost.ts', 'lib/b.ts#bar', 'src/a.ts'] }],
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal((await done).json.status, 'done');
  assert.deepEqual((await stored(map.id)).concepts, [{ name: 'Invoice', meaning: 'totals', links: ['src/a.ts', 'lib/b.ts#bar'] }]);
  fake.holdRepository = false;
});

test('concepts on a batch that is not the repository\'s are refused', async () => {
  fake.holdAll = true; fake.held = [];
  const map = await mapped();
  const { done } = await startRun(map.id);
  await until(() => fake.held.length === 1);
  const b = fake.held[0];
  assert.ok(!b.items.some((i) => i.level === 'repository'));
  const r = await call('POST', '/api/atlas/meaning/submit', { runId: b.runId, batchId: b.batchId, summaries: b.items.map(body), concepts: [{ name: 'X', meaning: 'x', links: [] }] });
  assert.equal(r.status, 400);
  assert.equal((await stored(map.id)).summaries.length, 0);
  fake.holdAll = false;
  // Let the run finish: answer the held batch properly; later batches are answered by the fake.
  assert.equal((await call('POST', '/api/atlas/meaning/submit', { runId: b.runId, batchId: b.batchId, summaries: b.items.map(body) })).status, 200);
  assert.equal((await done).json.status, 'done');
});

test('one run per map: a second run while one is going is refused', async () => {
  fake.holdAll = true; fake.held = [];
  const map = await mapped();
  const first = await startRun(map.id);
  await until(() => fake.held.length === 1);
  const e2 = await call('POST', `/api/atlas/${map.id}/meaning/estimate`);
  const second = await call('POST', `/api/atlas/${map.id}/meaning/run?wait=1`, { estimateId: e2.json.id });
  assert.equal(second.status, 409, JSON.stringify(second.json));
  fake.holdAll = false;
  const b = fake.held[0];
  await call('POST', '/api/atlas/meaning/submit', { runId: b.runId, batchId: b.batchId, summaries: b.items.map(body) });
  assert.equal((await first.done).json.status, 'done');
});

test('a map removed mid-run ends the run, stops its cartridge, refuses a late submit and leaves no sidecar', async () => {
  fake.holdAll = true; fake.held = [];
  const map = await mapped();
  const { done } = await startRun(map.id);
  await until(() => fake.held.length === 1 && fake.live.size === 1);
  assert.equal((await call('DELETE', `/api/atlas/${map.id}`)).status, 204);
  const run = (await done).json;
  assert.equal(run.status, 'failed');
  assert.match(run.message, /removed/i);
  assert.equal(fake.live.size, 0, 'the cartridge was left running');
  const b = fake.held[0];
  const late = await call('POST', '/api/atlas/meaning/submit', { runId: b.runId, batchId: b.batchId, summaries: b.items.map(body) });
  assert.ok(late.status === 404 || late.status === 409, `late submit → ${late.status}`);
  const sidecar = map.atlasFile.replace(/\.db$/, '.meaning.db');
  assert.equal(fs.existsSync(sidecar), false, 'the sidecar was recreated');
  fake.holdAll = false;
});

test('a map removed mid-Ask ends the Ask and stops its cartridge', async () => {
  fake.asks = [];
  const map = await mapped();
  const pending = call('POST', `/api/atlas/${map.id}/ask?wait=1`, { question: 'Anything?' });
  await until(() => fake.asks.length === 1 && fake.live.size === 1);
  assert.equal((await call('DELETE', `/api/atlas/${map.id}`)).status, 204);
  const a = (await pending).json;
  assert.equal(a.status, 'failed');
  assert.match(a.error, /removed/i);
  assert.equal(fake.live.size, 0);
  const late = await call('POST', '/api/atlas/ask/submit', { askId: fake.asks[0], text: 'late', citations: ['src/a.ts'] });
  assert.equal(late.status, 409);
});
