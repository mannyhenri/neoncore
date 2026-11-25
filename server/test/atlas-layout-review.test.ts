/**
 * CODEATLAS 2 review fixes to the starmap layout (todos/codeatlas-starmap/p2.md).
 *   contained   kept files whose lines grew (top level, a top-level folder, nested, two deep) keep
 *               their centres; every star stays inside its system and every system inside its
 *               parent, over the whole layout, because the systems grow around their fixed centres
 *   fast        placing 1,000 new files into the existing folders of a 5,000-file map takes well
 *               under the 813 ms the per-star scan took (it runs inside the starmap request)
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packLayout, reconcile, folderOf, type Layout } from '../src/lib/atlas/layout.ts';

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
const EPS = 1e-6;

/** Every star inside its folder's system, every system inside its parent's: over the whole layout. */
function checkContained(l: Layout, label: string) {
  for (const [p, c] of l.files) {
    const d = folderOf(p);
    if (d) { const S = l.systems.get(d)!; assert.ok(dist(c, S) + c.r <= S.r + EPS, `${label}: ${p} (r ${c.r}) outside ${d} (r ${S.r})`); }
  }
  for (const [p, s] of l.systems) {
    if (s.parent) { const P = l.systems.get(s.parent)!; assert.ok(dist(s, P) + s.r <= P.r + EPS, `${label}: system ${p} outside ${s.parent}`); }
  }
}

test('files that grow stay inside their systems, at every depth, and nothing moves', () => {
  const files = [
    { path: 'README.ts', loc: 4 },
    { path: 'src/a.ts', loc: 1 }, { path: 'src/b.ts', loc: 4 },
    { path: 'src/deep/c.ts', loc: 9 }, { path: 'src/deep/d.ts', loc: 2 },
    { path: 'src/deep/er/e.ts', loc: 3 },
    { path: 'lib/f.ts', loc: 16 }, { path: 'lib/g.ts', loc: 1 },
  ];
  const before = packLayout(files);
  // One file grows a lot in a top-level folder, one in a nested folder, one two levels down, plus the top level.
  const growth: Record<string, number> = { 'lib/g.ts': 5_000, 'src/deep/c.ts': 10_000, 'src/deep/er/e.ts': 2_500, 'README.ts': 900 };
  const grown = files.map((f) => (growth[f.path] ? { ...f, loc: growth[f.path] } : f));
  const { layout, changed } = reconcile(before, grown);

  for (const [p, c] of before.files) assert.deepEqual([layout.files.get(p)!.x, layout.files.get(p)!.y], [c.x, c.y], `${p} moved`);
  for (const [p, s] of before.systems) assert.deepEqual([layout.systems.get(p)!.x, layout.systems.get(p)!.y], [s.x, s.y], `system ${p} moved`);
  checkContained(layout, 'after growth');

  const upserted = changed.upsert.filter((u) => u.kind === 'system').map((u) => u.path).sort();
  assert.deepEqual(upserted, ['lib', 'src', 'src/deep', 'src/deep/er'], 'every grown system is written back');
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
