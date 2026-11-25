/**
 * CODEATLAS 2 review fixes to the starmap layout (todos/codeatlas-starmap/p2.md).
 *   contained   a kept file whose lines grew keeps its centre, and its system (and that system's
 *               ancestors) grow around their fixed centres until they contain it again
 *   fast        placing 1,000 new files into the existing folders of a 5,000-file map takes well
 *               under the 813 ms the per-star scan took (it runs inside the starmap request)
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packLayout, reconcile } from '../src/lib/atlas/layout.ts';

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
const EPS = 1e-6;

test('a file that grows stays inside its system, and nothing moves', () => {
  const files = [
    { path: 'src/a.ts', loc: 1 }, { path: 'src/b.ts', loc: 4 }, { path: 'src/deep/c.ts', loc: 9 },
    { path: 'lib/d.ts', loc: 16 },
  ];
  const before = packLayout(files);
  const grown = files.map((f) => (f.path === 'src/deep/c.ts' ? { ...f, loc: 10_000 } : f));
  const { layout, changed } = reconcile(before, grown);

  for (const [p, c] of before.files) assert.deepEqual([layout.files.get(p)!.x, layout.files.get(p)!.y], [c.x, c.y], `${p} moved`);
  for (const [p, s] of before.systems) assert.deepEqual([layout.systems.get(p)!.x, layout.systems.get(p)!.y], [s.x, s.y], `system ${p} moved`);

  const star = layout.files.get('src/deep/c.ts')!;
  for (const sys of ['src/deep', 'src']) {
    const S = layout.systems.get(sys)!;
    assert.ok(dist(star, S) + star.r <= S.r + EPS, `src/deep/c.ts (r ${star.r}) reaches past ${sys} (r ${S.r})`);
  }
  const upserted = changed.upsert.filter((u) => u.kind === 'system').map((u) => u.path).sort();
  assert.deepEqual(upserted, ['src', 'src/deep'], 'the grown systems are written back');
});

test('1,000 new files into the existing folders of a 5,000-file map place quickly', () => {
  const mk = (per: number, tag: string) => {
    const out: { path: string; loc: number }[] = [];
    for (let d = 0; d < 200; d++) for (let i = 0; i < per; i++) {
      out.push({ path: `src/d${String(d).padStart(3, '0')}/${tag}${String(i).padStart(3, '0')}.ts`, loc: 20 + ((d * 31 + i * 7) % 400) });
    }
    return out;
  };
  const base = mk(25, 'x');
  const start = packLayout(base);
  const added = mk(5, 'n');
  const t = performance.now();
  const { layout } = reconcile(start, [...base, ...added]);
  const ms = performance.now() - t;

  assert.equal(layout.files.size, 6000);
  for (const [p, c] of start.files) assert.deepEqual([layout.files.get(p)!.x, layout.files.get(p)!.y], [c.x, c.y], `${p} moved`);
  // Every new star overlaps no other star and sits inside its folder's system.
  const all = [...layout.files];
  for (const f of added) {
    const c = layout.files.get(f.path)!;
    const S = layout.systems.get(f.path.slice(0, f.path.lastIndexOf('/')))!;
    assert.ok(dist(c, S) + c.r <= S.r + EPS, `${f.path} outside its system`);
    for (const [q, o] of all) if (q !== f.path) assert.ok(dist(c, o) >= c.r + o.r - EPS, `${f.path} overlaps ${q}`);
  }
  assert.ok(ms < 250, `reconcile +1000 took ${ms.toFixed(0)} ms (want < 250)`);
});
