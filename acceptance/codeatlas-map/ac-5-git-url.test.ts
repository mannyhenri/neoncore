/**
 * AC-5 — a git URL is cloned, with its full history, into a scratch copy under
 * NEONCORE_ATLAS_DIR/clones/ and mapped; the result is the same as mapping the repo's own folder.
 * Remove deletes the clone and the atlas, and the map leaves the list. A URL that cannot be cloned
 * gives a 'failed' map carrying git's reason.
 */
import './setup-env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ATLAS_DIR, call, comparable, exitWhenDone, generateFixtures, git, mapVia, startAtlasServer, tmp } from './helpers.ts';

exitWhenDone();
const { base } = await startAtlasServer();

test('AC-5: a git URL is cloned with full history, mapped like its folder, and Remove deletes clone and atlas', async () => {
  const { ts } = generateFixtures(tmp('fixtures'));

  const byPath = await mapVia(base, { path: ts });
  assert.equal(byPath.map.status, 'ready', `path map failed: ${byPath.map.error ?? ''}`);
  const byUrl = await mapVia(base, { gitUrl: `file://${ts}` });
  assert.equal(byUrl.map.status, 'ready', `git URL map failed: ${byUrl.map.error ?? ''}`);
  assert.equal(byUrl.map.source.kind, 'git');
  assert.equal(byUrl.map.source.gitUrl, `file://${ts}`);

  const clone = byUrl.map.clonePath!;
  assert.ok(path.resolve(clone).startsWith(path.resolve(ATLAS_DIR, 'clones') + path.sep), `clone ${clone} is not under ${ATLAS_DIR}/clones/`);
  assert.ok(fs.existsSync(path.join(clone, '.git')), 'the clone is not a git repo');
  assert.equal(git(clone, ['rev-parse', '--is-shallow-repository']), 'false', 'the clone is shallow');
  assert.equal(git(clone, ['rev-list', '--count', 'HEAD']), git(ts, ['rev-list', '--count', 'HEAD']), 'the clone lacks history');
  assert.ok(fs.existsSync(byUrl.map.atlasFile), 'no atlas file');

  assert.deepEqual(comparable(byUrl.map), comparable(byPath.map), 'git URL map differs from the folder map');

  const removed = await call(base, 'DELETE', `/api/atlas/${byUrl.map.id}`);
  assert.equal(removed.status, 204);
  assert.equal(fs.existsSync(clone), false, 'the clone is still there');
  assert.equal(fs.existsSync(byUrl.map.atlasFile), false, 'the atlas file is still there');
  const list = await call(base, 'GET', '/api/atlas');
  assert.equal((list.json as { id: string }[]).some((m) => m.id === byUrl.map.id), false, 'the removed map is still listed');
  assert.ok((list.json as { id: string }[]).some((m) => m.id === byPath.map.id), 'removing one map removed another');
  assert.ok(fs.existsSync(path.join(ts, '.git')), 'Remove touched the source repo');
});

test('AC-5: a URL that cannot be cloned gives a failed map with git\'s reason', async () => {
  const missing = path.join(tmp('nothing-here'), 'no-such-repo.git');
  const { map } = await mapVia(base, { gitUrl: `file://${missing}` });
  assert.equal(map.status, 'failed');
  assert.match(String(map.error ?? ''), /does not exist|not appear to be a git repository|repository .* not found|Could not read from remote/i, `error was: ${map.error}`);
});
