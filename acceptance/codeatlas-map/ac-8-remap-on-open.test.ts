/**
 * AC-8 — opening a map whose repo has moved on (a new commit, or an uncommitted change) re-maps it
 * before answering. Nothing else maps: listing maps, or the repo changing on its own, leaves the
 * atlas file untouched.
 */
import './setup-env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { call, commitAll, exitWhenDone, generateFixtures, mapVia, startAtlasServer, tmp, trackedSources } from './helpers.ts';

exitWhenDone();
const { base } = await startAtlasServer();

test('AC-8: a map is re-mapped when opened after its repo moved on, and at no other time', async () => {
  const { ts } = generateFixtures(tmp('fixtures'));
  const { map: a } = await mapVia(base, { path: ts });
  assert.equal(a.status, 'ready', `map failed: ${a.error ?? ''}`);
  const commitA = a.builtFrom!.commit;
  const symbolsA = a.summary!.symbols;
  const mtime = () => fs.statSync(a.atlasFile).mtimeMs;
  const t0 = mtime();

  // The repo moves on: a new commit adding one function.
  const file = trackedSources(ts, 'ts').find((f) => f.endsWith('.ts'))!;
  fs.appendFileSync(path.join(ts, file), '\nexport function accOpenedLater(): number { return 1; }\n');
  const commitB = commitAll(ts, 'add accOpenedLater');
  assert.notEqual(commitB, commitA);

  // Listing does not map, and nothing happened in the background.
  const list = await call(base, 'GET', '/api/atlas');
  const listed = (list.json as { id: string; builtFrom?: { commit: string } }[]).find((m) => m.id === a.id)!;
  assert.equal(listed.builtFrom?.commit, commitA, 'listing re-mapped the repo');
  assert.equal(mtime(), t0, 'the atlas changed without Map, Refresh or open');

  // Opening it re-maps first.
  const opened = await call(base, 'GET', `/api/atlas/${a.id}?wait=1`);
  assert.equal(opened.status, 200);
  assert.equal(opened.json.status, 'ready');
  assert.equal(opened.json.builtFrom.commit, commitB, 'opened map was not rebuilt from the new commit');
  assert.equal(opened.json.summary.symbols, symbolsA + 1, 'opened map does not have the new function');

  // An uncommitted change counts as moving on too.
  fs.appendFileSync(path.join(ts, file), '\nexport function accUncommitted(): number { return 2; }\n');
  const t1 = mtime();
  assert.equal((await call(base, 'GET', '/api/atlas')).status, 200);
  assert.equal(mtime(), t1, 'listing re-mapped the repo');
  const reopened = await call(base, 'GET', `/api/atlas/${a.id}?wait=1`);
  assert.equal(reopened.json.summary.symbols, symbolsA + 2, 'an uncommitted change was not picked up on open');

  // Opened again with nothing new: no work, the atlas file is left alone.
  const t2 = mtime();
  const same = await call(base, 'GET', `/api/atlas/${a.id}?wait=1`);
  assert.equal(same.json.summary.symbols, symbolsA + 2);
  assert.equal(mtime(), t2, 'an up-to-date map was rebuilt on open');
});
