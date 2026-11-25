/**
 * AC-4 — mapping leaves the mapped repo exactly as it was: every file (in .git too, except the
 * index git itself refreshes), its status and HEAD. It also creates nothing beside the repo: what
 * CodeAtlas writes goes under NEONCORE_ATLAS_DIR. Checked for a local path and for a git URL (whose
 * source repo must not change either).
 */
import './setup-env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ATLAS_DIR, call, exitWhenDone, generateFixtures, mapVia, snapshot, startAtlasServer, tmp, trackedSources } from './helpers.ts';

exitWhenDone();
const { base } = await startAtlasServer();

for (const how of ['path', 'gitUrl'] as const) {
  test(`AC-4: mapping by ${how} changes nothing in the repo and writes only under the atlas folder`, async () => {
    const parent = tmp(`readonly-${how}`);
    const { ts } = generateFixtures(parent);
    // Leave something uncommitted too: an untracked file and an edit must survive untouched.
    fs.writeFileSync(path.join(ts, 'NOTES.txt'), 'not committed\n');
    const edited = trackedSources(ts, 'ts')[0];
    fs.appendFileSync(path.join(ts, edited), '\n// edited, not committed\n');
    const before = snapshot(ts);
    const beside = fs.readdirSync(parent).sort();

    const { map } = await mapVia(base, how === 'path' ? { path: ts } : { gitUrl: `file://${ts}` });
    assert.equal(map.status, 'ready', `map failed: ${map.error ?? ''}`);
    assert.ok(path.resolve(map.atlasFile).startsWith(path.resolve(ATLAS_DIR) + path.sep), `atlas ${map.atlasFile} is outside ${ATLAS_DIR}`);
    if (how === 'gitUrl') assert.ok(path.resolve(map.clonePath!).startsWith(path.resolve(ATLAS_DIR) + path.sep), 'clone is outside the atlas folder');

    // Refresh and open must not write into the repo either.
    assert.equal((await call(base, 'POST', `/api/atlas/${map.id}/refresh?wait=1`)).status < 300, true);
    assert.equal((await call(base, 'GET', `/api/atlas/${map.id}?wait=1`)).status, 200);

    assert.deepEqual(snapshot(ts), before, 'the mapped repo changed');
    assert.deepEqual(fs.readdirSync(parent).sort(), beside, 'files were created beside the repo');
  });
}
