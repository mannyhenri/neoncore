/**
 * CODEATLAS 2, T3 — the starmap layout (docs/codeatlas-starmap/plan.md). SET-BASED over every star
 * and every system of the maps below.
 *   radius      starRadius grows with lines of code, and is strictly larger at twice the lines
 *   pack        a system per folder (nested like the folders); every star inside its folder's system;
 *               every system inside its parent's; no two stars overlap; files at the top have no system
 *   determined  the same files in any order give the same positions
 *   reconcile   adding files (to a folder, a new folder, a new nested folder, the top) and removing files
 *               never moves an existing star or system; new stars overlap nothing and sit inside their
 *               system; folders left empty lose their system
 *   full        a folder filled far past its headroom grows around its fixed centre; nothing moves
 *   stored      layoutFor keeps positions in atlas_positions: the same answer every time, nothing
 *               rewritten when nothing changed; deletePositions removes a map's rows
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import db from '../src/db.ts';
import { starRadius, packLayout, reconcile, layoutFor, deletePositions, type Layout } from '../src/lib/atlas/layout.ts';

type F = { path: string; loc: number };
const folderOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : null);
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
const EPS = 1e-6;

const BASE: F[] = [
  ...['config', 'customers', 'dynamic', 'engine', 'index', 'orders', 'pricing', 'report'].map((n, i) => ({ path: `src/${n}.ts`, loc: 4 + i * 3 })),
  { path: 'src/util/math.ts', loc: 4 }, { path: 'src/util/strings.ts', loc: 9 },
  { path: 'lib/deep/er/x.ts', loc: 30 }, { path: 'lib/deep/y.ts', loc: 2 },
  { path: 'README.ts', loc: 12 },
];

/** Every structural rule of a layout over exactly these files. */
function checkShape(l: Layout, files: F[], label: string) {
  assert.deepEqual([...l.files.keys()].sort(), files.map((f) => f.path).sort(), `${label}: stars`);
  const folders = new Set<string>();
  for (const f of files) { let d = folderOf(f.path); while (d) { folders.add(d); d = folderOf(d); } }
  assert.deepEqual([...l.systems.keys()].sort(), [...folders].sort(), `${label}: systems`);
  for (const f of files) assert.equal(l.files.get(f.path)!.r, starRadius(f.loc), `${label}: ${f.path} radius`);
  for (const [p, s] of l.systems) {
    assert.equal(s.parent, folderOf(p), `${label}: ${p}.parent`);
    if (s.parent) { const P = l.systems.get(s.parent)!; assert.ok(dist(s, P) + s.r <= P.r + EPS, `${label}: system ${p} outside ${s.parent}`); }
  }
  for (const [p, c] of l.files) {
    const d = folderOf(p);
    if (d) { const S = l.systems.get(d)!; assert.ok(dist(c, S) + c.r <= S.r + EPS, `${label}: ${p} outside ${d}`); }
  }
  const stars = [...l.files.entries()];
  for (let i = 0; i < stars.length; i++) for (let j = i + 1; j < stars.length; j++) {
    const [a, A] = stars[i]; const [b, B] = stars[j];
    assert.ok(dist(A, B) >= A.r + B.r - EPS, `${label}: ${a} overlaps ${b}`);
  }
}
const where = (l: Layout) => ({
  files: Object.fromEntries([...l.files].map(([k, v]) => [k, [v.x, v.y]])),
  systems: Object.fromEntries([...l.systems].map(([k, v]) => [k, [v.x, v.y]])),
});

test('radius: grows with lines, strictly larger at twice the lines', () => {
  const locs = [1, 2, 3, 4, 7, 10, 20, 40, 100, 1000, 5000];
  for (const a of locs) for (const b of locs) {
    if (a > b) assert.ok(starRadius(a) > starRadius(b), `${a} vs ${b}`);
    if (a >= 2 * b) assert.ok(starRadius(a) > starRadius(b), `2× ${a} vs ${b}`);
  }
  assert.ok(starRadius(0) > 0);
});

test('pack: systems nested like folders, stars inside, no overlaps, same answer in any order', () => {
  const l = packLayout(BASE);
  checkShape(l, BASE, 'pack');
  assert.equal(folderOf('README.ts'), null);
  const shuffled = [...BASE].reverse();
  assert.deepEqual(where(packLayout(shuffled)), where(l), 'input order changed the layout');
  assert.deepEqual(where(packLayout(BASE)), where(l), 'not deterministic');
});

test('reconcile: additions everywhere and removals move nothing that stays', () => {
  const first = packLayout(BASE);
  const added: F[] = [
    { path: 'src/new.ts', loc: 20 },                 // an existing folder
    { path: 'src/util/more.ts', loc: 6 },            // an existing nested folder
    { path: 'tools/run.ts', loc: 15 },               // a new top-level folder
    { path: 'src/feature/a/b.ts', loc: 11 },         // a new nested folder chain
    { path: 'src/feature/c.ts', loc: 3 },
    { path: 'TOP.ts', loc: 5 },                      // a new top-level file
  ];
  const removed = new Set(['src/dynamic.ts', 'lib/deep/y.ts']);
  const files = [...BASE.filter((f) => !removed.has(f.path)), ...added];
  const { layout, changed } = reconcile(first, files);
  checkShape(layout, files, 'reconciled');
  for (const f of BASE) if (!removed.has(f.path)) assert.deepEqual([layout.files.get(f.path)!.x, layout.files.get(f.path)!.y], [first.files.get(f.path)!.x, first.files.get(f.path)!.y], `${f.path} moved`);
  for (const [p, s] of first.systems) if (layout.systems.has(p)) assert.deepEqual([layout.systems.get(p)!.x, layout.systems.get(p)!.y], [s.x, s.y], `system ${p} moved`);
  for (const p of removed) assert.equal(layout.files.has(p), false, `${p} still there`);
  assert.ok(changed.remove.some((r) => r.kind === 'file' && r.path === 'src/dynamic.ts'));
  for (const f of added) assert.ok(changed.upsert.some((r) => r.kind === 'file' && r.path === f.path), `${f.path} not stored`);

  // A folder emptied out loses its system; nothing else moves.
  const noDeep = files.filter((f) => !f.path.startsWith('lib/'));
  const again = reconcile(layout, noDeep);
  checkShape(again.layout, noDeep, 'emptied');
  for (const p of ['lib', 'lib/deep', 'lib/deep/er']) assert.equal(again.layout.systems.has(p), false, `${p} kept`);
  for (const f of noDeep) assert.deepEqual([again.layout.files.get(f.path)!.x, again.layout.files.get(f.path)!.y], [layout.files.get(f.path)!.x, layout.files.get(f.path)!.y]);

  // Nothing changed → nothing to store.
  const same = reconcile(again.layout, noDeep);
  assert.deepEqual(same.changed, { upsert: [], remove: [] });
});

test('full: a folder filled far past its headroom grows around its fixed centre', () => {
  const first = packLayout(BASE);
  const extra: F[] = Array.from({ length: 120 }, (_, i) => ({ path: `src/util/x${String(i).padStart(3, '0')}.ts`, loc: 10 + (i % 30) }));
  const files = [...BASE, ...extra];
  const { layout } = reconcile(first, files);
  checkShape(layout, files, 'full');
  const before = first.systems.get('src/util')!; const after = layout.systems.get('src/util')!;
  assert.deepEqual([after.x, after.y], [before.x, before.y], 'the full system moved');
  assert.ok(after.r > before.r, 'the full system did not grow');
  for (const f of BASE) assert.deepEqual([layout.files.get(f.path)!.x, layout.files.get(f.path)!.y], [first.files.get(f.path)!.x, first.files.get(f.path)!.y], `${f.path} moved`);
});

test('stored: layoutFor keeps and reuses positions; deletePositions removes them', () => {
  const rows = (id: string) => (db.prepare('SELECT COUNT(*) AS n FROM atlas_positions WHERE map_id = ?').get(id) as { n: number }).n;
  const a = layoutFor('map-a', BASE);
  checkShape(a, BASE, 'stored');
  const n = rows('map-a');
  assert.ok(n >= BASE.length, 'positions not stored');
  const stamp = db.prepare('SELECT path, x, y, r FROM atlas_positions WHERE map_id = ? ORDER BY kind, path').all('map-a');
  assert.deepEqual(where(layoutFor('map-a', [...BASE].reverse())), where(a), 'a second open differs');
  assert.deepEqual(db.prepare('SELECT path, x, y, r FROM atlas_positions WHERE map_id = ? ORDER BY kind, path').all('map-a'), stamp, 'rows rewritten with nothing changed');
  const b = layoutFor('map-a', [...BASE, { path: 'src/late.ts', loc: 8 }]);
  for (const f of BASE) assert.deepEqual([b.files.get(f.path)!.x, b.files.get(f.path)!.y], [a.files.get(f.path)!.x, a.files.get(f.path)!.y]);
  assert.equal(rows('map-a'), n + 1);
  layoutFor('map-b', BASE);
  deletePositions('map-a');
  assert.equal(rows('map-a'), 0);
  assert.ok(rows('map-b') > 0, 'another map lost its positions');
});
