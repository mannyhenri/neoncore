/**
 * AC-9 — the NeonCore repo at commit acaf16a (about 168k lines of TS/JS/Python) is mapped cold in
 * under 3 minutes on this Mac, and re-mapped after one file changes in under 10 seconds.
 * Measured on a separate copy (a --shared clone checked out at acaf16a), never by checking out
 * that commit in the repo agents are working in. Both times are printed.
 */
import './setup-env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { engine, exitWhenDone, git, ROOT, tmp } from './helpers.ts';

exitWhenDone();
const PINNED = 'acaf16a';

test('AC-9: NeonCore at acaf16a maps in < 180 s cold and < 10 s after a one-file change', async () => {
  const { indexRepo, readAtlas } = await engine();
  const copy = path.join(tmp('neoncore-copy'), 'neoncore');
  git(ROOT, ['clone', '-q', '--shared', '--no-checkout', ROOT, copy]);
  git(copy, ['checkout', '-q', '--detach', PINNED]);
  const lines = git(copy, ['ls-files', '*.ts', '*.tsx', '*.js', '*.mjs', '*.py'])
    .split('\n').filter(Boolean)
    .reduce((n, f) => n + fs.readFileSync(path.join(copy, f), 'utf8').split('\n').length, 0);
  assert.ok(lines >= 100_000, `the pinned copy has only ${lines} lines of TS/JS/Python`);

  const atlasPath = path.join(tmp('atlas'), 'neoncore.db');
  const t0 = performance.now();
  const cold = await indexRepo(copy, atlasPath);
  const coldMs = performance.now() - t0;
  console.log(`AC-9 cold map of NeonCore@${PINNED} (${lines} lines): ${(coldMs / 1000).toFixed(1)} s`);
  assert.equal(cold.status, 'ready');
  const atlas = await readAtlas(atlasPath);
  assert.ok(atlas.summary.files > 500 && atlas.summary.symbols > 2000, `implausibly small map: ${JSON.stringify(atlas.summary)}`);
  assert.ok(coldMs < 180_000, `cold map took ${(coldMs / 1000).toFixed(1)} s (limit 180 s)`);

  const file = git(copy, ['ls-files', 'server/src/routes/*.ts']).split('\n').filter(Boolean)[0];
  fs.appendFileSync(path.join(copy, file), '\nexport function accSpeedProbe(): number { return 1; }\n');
  const t1 = performance.now();
  const warm = await indexRepo(copy, atlasPath);
  const warmMs = performance.now() - t1;
  console.log(`AC-9 re-map after editing ${file}: ${(warmMs / 1000).toFixed(2)} s`);
  assert.equal(warm.status, 'ready');
  assert.deepEqual(warm.parsed, [file]);
  assert.ok((await readAtlas(atlasPath)).symbols.some((s) => s.id === `${file}#accSpeedProbe`), 'the edit is not in the map');
  assert.ok(warmMs < 10_000, `re-map took ${(warmMs / 1000).toFixed(2)} s (limit 10 s)`);
});
