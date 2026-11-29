/**
 * AC-2 — the same edit of c()'s body, asked three ways — uncommitted working-tree changes, a branch
 * range main...feature, a pasted unified diff — resolves to changed = [c] and the same blast radius
 * as asking c() directly: b 1, a 2, main 3. A hunk that touches no symbol (src/d.ts's header
 * comment) counts as its file. The repo's files, index and refs are byte-identical afterwards.
 *
 *   node --import tsx --test acceptance/codeatlas-impact/ac-2-change-inputs.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  A, B, C, C_EDIT, D, D_HEADER_EDIT, MAIN, branchWithCEdit, diffOf, distances, edit, essence, exitWhenDone, git,
  impactOf, makeRepo, mapRepo, snapshot, startImpactServer,
} from './helpers.ts';

exitWhenDone();

const RADIUS = { [A]: 2, [B]: 1, [MAIN]: 3 };

test('AC-2: uncommitted edits, a branch range and a pasted diff each resolve to c() and its blast radius', async () => {
  const { base, close } = await startImpactServer();
  try {
    const repo = makeRepo();
    const map = await mapRepo(base, repo);
    const direct = await impactOf(base, map.id, { symbol: C });
    assert.deepEqual(distances(direct), RADIUS, `asked directly: ${JSON.stringify(direct.affected)}`);

    // (3) A pasted diff — the repo has no change at all.
    const diff = diffOf(repo, [{ file: 'src/c.ts', e: C_EDIT }]);
    let before = snapshot(repo);
    const pasted = await impactOf(base, map.id, { diff });
    assert.deepEqual(snapshot(repo), before, 'a pasted diff changed the repo');
    assert.deepEqual([...pasted.changed].sort(), [C]);
    assert.deepEqual(distances(pasted), RADIUS);
    assert.deepEqual(essence(pasted).affected, essence(direct).affected);

    // A hunk outside every symbol counts as its file.
    const two = diffOf(repo, [{ file: 'src/c.ts', e: C_EDIT }, { file: 'src/d.ts', e: D_HEADER_EDIT }]);
    const mixed = await impactOf(base, map.id, { diff: two });
    assert.deepEqual([...mixed.changed].sort(), [C, 'src/d.ts'], `a header-comment hunk is its file, not d(): ${JSON.stringify(mixed.changed)}`);
    assert.ok(!mixed.changed.includes(D));
    assert.deepEqual(distances(mixed), RADIUS, 'src/d.ts is imported only by a test file, which has no symbol');

    // (2) A branch range: main is checked out and clean; feature holds the edit.
    branchWithCEdit(repo);
    before = snapshot(repo);
    const ranged = await impactOf(base, map.id, { range: 'main...feature' });
    assert.deepEqual(snapshot(repo), before, 'a range query changed the repo (files, index or refs)');
    assert.deepEqual([...ranged.changed].sort(), [C]);
    assert.deepEqual(distances(ranged), RADIUS);
    assert.equal(git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']), 'main');

    // (1) Uncommitted working-tree changes.
    edit(repo, 'src/c.ts', C_EDIT);
    before = snapshot(repo);
    const tree = await impactOf(base, map.id, { workingTree: true });
    assert.deepEqual(snapshot(repo), before, 'a working-tree query changed the repo');
    assert.deepEqual([...tree.changed].sort(), [C]);
    assert.deepEqual(distances(tree), RADIUS);
    assert.match(git(repo, ['status', '--porcelain']), /^\s?M src\/c\.ts$/m, 'the edit is still uncommitted, untouched');
  } finally {
    await close();
  }
});
