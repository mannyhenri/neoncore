/**
 * Ask (docs/codeatlas-meaning/plan.md, T7) through the real routes with a scriptable fake cartridge.
 *   citations   over every kind — a file, a function, a method, a missing file, a missing symbol of a
 *               real file, a folder, the repository ".", an empty string, a number, a duplicate — only
 *               files and symbols of the map are kept, in the order given, once; the rest go to
 *               `dropped`; none kept → evidence 'insufficient' and NO answer text
 *   lifetime    one dedicated Ask cartridge per question, stopped before the answer is returned;
 *               a cartridge that never answers → 'failed' and stopped; one that cannot start →
 *               'failed', never stopped
 *   submissions an unknown ask → 404; a second answer → 409, the first one stands
 *   questions   empty → 400; unknown map → 404; a map on another machine → 409
 *   summaries   summariesMissing is true with none, false once there are; the prompt quotes them in
 *               <repo-data>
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

process.env.NEONCORE_ATLAS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-ask-'));
installStubIO();
const { default: router } = await import('../src/routes/atlas.ts');
const { setAtlasCartridges } = await import('../src/lib/atlas/cartridges.ts');
const { setAskTimeout } = await import('../src/lib/atlas/ask.ts');
const { meaningEngine } = await import('../src/lib/atlas/meaning.ts');
const { createMap, getMap } = await import('../src/lib/atlas/store.ts');
const app = express();
app.use(express.json());
app.use('/api/atlas', router);
const server = await new Promise<import('node:http').Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => new Promise<void>((r) => server.close(() => r())));

async function call(method: string, url: string, body?: unknown) {
  const res = await fetch(base + url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const t = await res.text();
  return { status: res.status, json: t ? JSON.parse(t) : null };
}

type Mode = 'answer' | 'silent' | 'start-fails';
const fake = {
  mode: 'answer' as Mode, started: [] as string[], stopped: [] as string[], live: new Set<string>(), prompts: [] as string[], n: 0,
  answer: { text: '', citations: [] as unknown[] },
};
setAtlasCartridges({
  async start(spec) { fake.started.push(spec.purpose); if (fake.mode === 'start-fails') throw new Error('no relay'); const id = `a${++fake.n}`; fake.live.add(id); return id; },
  async send(_id, prompt) {
    fake.prompts.push(prompt);
    if (fake.mode === 'silent') return;
    const { askId } = JSON.parse(prompt.match(/```json atlas-ask\s*\n([\s\S]*?)\n```/)![1]);
    setTimeout(() => void call('POST', '/api/atlas/ask/submit', { askId, ...fake.answer }), 0);
  },
  async stop(id) { fake.stopped.push(id); fake.live.delete(id); },
});

function repo(): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ask-repo-')));
  const files: Record<string, string> = {
    'src/a.ts': 'export function foo(x: number): number {\n  return x + 1;\n}\nexport class Cart {\n  total(): number { return 1; }\n}\n',
    'lib/b.ts': 'export function bar(): number {\n  return 2;\n}\n',
  };
  for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); }
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t' };
  for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'init']]) execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: d, env });
  return d;
}
const mapId = (await call('POST', '/api/atlas?wait=1', { path: repo() })).json.id as string;
const ask = (q: string, id = mapId) => call('POST', `/api/atlas/${id}/ask?wait=1`, { question: q });

test('citations over every kind: files and symbols of the map kept in order, once; the rest dropped', async () => {
  fake.mode = 'answer';
  const cited = ['src/a.ts', 'src/a.ts#foo', 'src/a.ts#Cart.total', 'src/nope.ts', 'src/a.ts#nope', 'src', '.', '', 42, 'lib/b.ts#bar', 'src/a.ts'];
  fake.answer = { text: 'foo adds one; Cart.total totals.', citations: cited };
  const before = fake.started.length;
  const r = await ask('Where is foo?');
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.status, 'answered');
  assert.equal(r.json.evidence, 'cited');
  assert.equal(r.json.text, 'foo adds one; Cart.total totals.');
  assert.deepEqual(r.json.citations, ['src/a.ts', 'src/a.ts#foo', 'src/a.ts#Cart.total', 'lib/b.ts#bar']);
  assert.deepEqual(r.json.dropped, ['src/nope.ts', 'src/a.ts#nope', 'src', '.', '', '42']);
  assert.deepEqual(fake.started.slice(before), ['ask']);
  assert.equal(fake.live.size, 0, 'the Ask cartridge was not stopped before the answer came back');
  assert.deepEqual((await call('GET', `/api/atlas/${mapId}/ask/${r.json.id}`)).json, r.json);

  for (const citations of [[], ['src/nope.ts', 'src', '.'], [7, null]]) {
    fake.answer = { text: 'A confident-sounding guess.', citations };
    const x = (await ask('Where is the moon?')).json;
    assert.equal(x.status, 'answered');
    assert.equal(x.evidence, 'insufficient', JSON.stringify(citations));
    assert.equal(x.text, null, 'an uncited answer must carry no text');
    assert.deepEqual(x.citations, []);
    assert.equal(fake.live.size, 0);
  }
});

test('an Ask cartridge that never answers, or cannot start, fails the Ask and is never left running', async () => {
  setAskTimeout(60);
  fake.mode = 'silent';
  const silent = (await ask('Anyone there?')).json;
  assert.equal(silent.status, 'failed');
  assert.equal(silent.text, null);
  assert.match(silent.error, /did not answer/i);
  assert.equal(fake.live.size, 0);
  fake.mode = 'start-fails';
  const stopped = fake.stopped.length;
  const nostart = (await ask('Anyone?')).json;
  assert.equal(nostart.status, 'failed');
  assert.equal(fake.stopped.length, stopped, 'a cartridge that never started was stopped');
  setAskTimeout(null);
  fake.mode = 'answer';
});

test('submissions: unknown ask 404; a second answer 409 and the first stands', async () => {
  fake.mode = 'answer';
  fake.answer = { text: 'first', citations: ['src/a.ts'] };
  const a = (await ask('Once?')).json;
  assert.equal((await call('POST', '/api/atlas/ask/submit', { askId: 'nope', text: 'x', citations: [] })).status, 404);
  const again = await call('POST', '/api/atlas/ask/submit', { askId: a.id, text: 'second', citations: ['lib/b.ts'] });
  assert.equal(again.status, 409);
  assert.equal((await call('GET', `/api/atlas/${mapId}/ask/${a.id}`)).json.text, 'first');
});

test('questions: empty 400, unknown map 404, a map on another machine 409', async () => {
  assert.equal((await ask('   ')).status, 400);
  assert.equal((await ask('Q', 'nope')).status, 404);
  const far = createMap({ kind: 'machine', machineId: 'box', path: '/far' });
  assert.equal((await ask('Q', far.id)).status, 409);
  assert.equal((await call('GET', `/api/atlas/${mapId}/ask/nope`)).status, 404);
});

test('summariesMissing follows the store; the prompt quotes the summaries in <repo-data>', async () => {
  fake.mode = 'answer';
  fake.answer = { text: 'ok', citations: ['src/a.ts'] };
  assert.equal((await ask('Before?')).json.summariesMissing, true);
  assert.match(fake.prompts.at(-1)!, /no summaries/i);
  const engine = await meaningEngine();
  const atlas = getMap(mapId)!.atlasFile;
  const item = engine.currentItems(atlas).find((c) => c.item.id === 'src/a.ts')!;
  const store = engine.openMeaning(engine.meaningFileOf(atlas));
  store.upsert([{ ...item.item, purpose: 'UNIQUE-PURPOSE-TEXT', inputsOutputs: 'io', sideEffects: 'none', surprises: 'none', hash: item.hash, runId: 't' }]);
  store.close();
  const after = (await ask('After?')).json;
  assert.equal(after.summariesMissing, false);
  const p = fake.prompts.at(-1)!;
  assert.match(p, /<repo-data level="file" id="src\/a.ts">[^]*UNIQUE-PURPOSE-TEXT[^]*<\/repo-data>/);
});
