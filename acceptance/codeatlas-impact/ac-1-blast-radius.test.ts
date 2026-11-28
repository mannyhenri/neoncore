/**
 * AC-1 — the impact of c() lists every symbol that depends on it at any depth and no other, each
 * with its distance and the route that reached it: b 1, a 2, main 3. d() (unrelated) and e()
 * (reaches c only through a dynamic, unresolved call) are not listed. src/notes.ts co-changes with
 * c's file in history but has no edge to it: it is under 'also check', never affected. Asking for
 * the file src/c.ts gives the same blast radius through the import edges.
 *
 *   node --import tsx --test acceptance/codeatlas-impact/ac-1-blast-radius.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { A, B, C, D, E, MAIN, distances, exitWhenDone, impactOf, makeRepo, mapRepo, startImpactServer } from './helpers.ts';

exitWhenDone();

test('AC-1: the blast radius of c() is exactly b, a and main, by distance; co-change is only "also check"', async () => {
  const { base, close } = await startImpactServer();
  try {
    const repo = makeRepo();
    const map = await mapRepo(base, repo);

    const r = await impactOf(base, map.id, { symbol: C });
    assert.deepEqual([...r.changed].sort(), [C]);
    assert.deepEqual(distances(r), { [A]: 2, [B]: 1, [MAIN]: 3 }, `affected: ${JSON.stringify(r.affected)}`);
    const ids = r.affected.map((x) => x.id);
    assert.ok(!ids.includes(D), 'd() does not depend on c()');
    assert.ok(!ids.includes(E), 'e() reaches c() only through an unresolved call, which is never followed');
    assert.ok(!ids.includes(C), 'the changed symbol is not listed as affected');
    const pathOf = (id: string) => r.affected.find((x) => x.id === id)!.path;
    assert.deepEqual(pathOf(B), [C, B]);
    assert.deepEqual(pathOf(A), [C, B, A]);
    assert.deepEqual(pathOf(MAIN), [C, B, A, MAIN]);

    const also = r.alsoCheck.map((x) => x.file);
    assert.ok(also.includes('src/notes.ts'), `src/notes.ts co-changes with src/c.ts: also check ${JSON.stringify(also)}`);
    assert.ok(!also.includes('src/c.ts'), 'the changed file is not its own "also check"');
    assert.ok(r.alsoCheck.find((x) => x.file === 'src/notes.ts')!.together >= 3, 'they changed together in 3+ commits');
    assert.ok(!ids.some((id) => id.startsWith('src/notes.ts')), 'co-change alone never makes anything affected');

    // The same change asked as its file: its importers' symbols, by the same distances.
    const f = await impactOf(base, map.id, { file: 'src/c.ts' });
    assert.deepEqual([...f.changed].sort(), ['src/c.ts']);
    assert.deepEqual(distances(f), { [A]: 2, [B]: 1, [MAIN]: 3 }, `affected by the file: ${JSON.stringify(f.affected)}`);

    // An unrelated symbol affects nothing that does not use it.
    const d = await impactOf(base, map.id, { symbol: D });
    assert.deepEqual(distances(d), {}, `d() is used by no symbol: ${JSON.stringify(d.affected)}`);

    // Not in the map → 400, not an empty answer.
    const { call } = await import('./helpers.ts');
    assert.equal((await call(base, 'POST', `/api/atlas/${map.id}/impact`, { symbol: 'src/c.ts#nope' })).status, 400);
    assert.equal((await call(base, 'POST', `/api/atlas/${map.id}/impact`, {})).status, 400);
  } finally {
    await close();
  }
});
