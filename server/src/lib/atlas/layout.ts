/**
 * CODEATLAS 2 — WHERE EVERY STAR SITS (docs/codeatlas-starmap/plan.md, eng-review.md).
 *
 * A folder is a star system nested in its parent's; a file is a star in its folder's system; a file at
 * the top of the repo sits in the open, outside every system. The first layout packs circles (d3
 * pack), children ordered by name, each star packed at HEADROOM × its radius so its system keeps free
 * space. After that the layout is STATE, not a function of the tree: atlas_positions keeps it, and a
 * re-map only reconciles —
 *   a new file        a free spot inside its system (ring search); a full system grows around its
 *                     fixed centre, and its ancestors grow to keep containing it
 *   a new folder      its subtree is packed on its own and placed, as one circle, in free space of
 *                     its parent (or of the top level)
 *   a removed file    its star goes; a folder left empty loses its system
 * Nothing that stays ever moves. A star's radius always follows its lines (starRadius), so a file that
 * grows may come to touch a neighbour: that is accepted rather than moving anything. Its system (and
 * their ancestors) do grow around their fixed centres so that it stays inside them.
 */
import { hierarchy, pack, type HierarchyCircularNode } from 'd3-hierarchy';
import db from '../../db.js';

export interface Circle { x: number; y: number; r: number }
export interface SystemCircle extends Circle { parent: string | null }
export interface Layout { files: Map<string, Circle>; systems: Map<string, SystemCircle> }
export interface PositionRow { kind: 'file' | 'system'; path: string; x: number; y: number; r: number }
export interface LayoutFile { path: string; loc: number }

const HEADROOM = 1.25;
const PADDING = 3;
const GAP = 1; // the least clearance between a placed star and its neighbours
const TOP_CENTRE = { x: 0.5, y: 0.5 }; // where d3 pack centres the root (size [1, 1])

/** A star's radius: grows with lines of code, strictly larger at twice the lines. */
export function starRadius(loc: number): number {
  return 2 + 0.6 * Math.sqrt(Math.max(0, loc));
}

export const folderOf = (p: string): string | null => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : null);
const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

interface TNode { name: string; full: string; children?: TNode[]; loc?: number }

/** The folder tree under `base` ('' = the repo root), children in name order. */
function treeOf(files: LayoutFile[], base: string): TNode {
  const root: TNode = { name: base, full: base, children: [] };
  for (const f of [...files].sort((a, b) => byPath(a.path, b.path))) {
    const parts = (base ? f.path.slice(base.length + 1) : f.path).split('/');
    let node = root;
    for (const part of parts.slice(0, -1)) {
      let c = node.children!.find((x) => x.children && x.name === part);
      if (!c) node.children!.push((c = { name: part, full: node.full ? `${node.full}/${part}` : part, children: [] }));
      node = c;
    }
    node.children!.push({ name: parts[parts.length - 1], full: f.path, loc: f.loc });
  }
  return root;
}

/** Pack a tree; the root circle is returned too (it is a system unless it is the repo root). */
function packTree(root: TNode): { files: Map<string, Circle>; systems: Map<string, SystemCircle>; root: Circle } {
  const h = hierarchy(root, (d) => d.children).sort((a, b) => byPath(a.data.name, b.data.name));
  const packed = pack<TNode>().radius((d) => HEADROOM * starRadius(d.data.loc ?? 0)).padding(PADDING)(h) as HierarchyCircularNode<TNode>;
  const files = new Map<string, Circle>();
  const systems = new Map<string, SystemCircle>();
  packed.each((n) => {
    if (!n.data.children) files.set(n.data.full, { x: n.x, y: n.y, r: starRadius(n.data.loc ?? 0) });
    else if (n.data.full) systems.set(n.data.full, { x: n.x, y: n.y, r: n.r, parent: folderOf(n.data.full) });
  });
  return { files, systems, root: { x: packed.x, y: packed.y, r: packed.r } };
}

/** The first layout of these files: deterministic, whatever order they come in. */
export function packLayout(files: LayoutFile[]): Layout {
  if (!files.length) return { files: new Map(), systems: new Map() };
  const { files: f, systems } = packTree(treeOf(files, ''));
  return { files: f, systems };
}

/**
 * What a new circle must clear, found without scanning the whole map: every star (in a grid, so only
 * the nearby ones are checked) and the systems directly inside the container it goes into. Inside a
 * system that is the same set the old full scan used (its child systems, and any star near enough to
 * touch); past a system's edge it is every star; at the top level the stars inside a system are
 * already covered by that system.
 */
class Obstacles {
  private readonly cell = 32;
  private readonly grid = new Map<number, Circle[]>();
  private readonly systemsIn = new Map<string | null, Circle[]>();
  private maxR = 0;
  private blocker: Circle | null = null;
  /** One number per cell (cells stay well inside ±2^20 at any map size). */
  private static key(i: number, j: number) { return (i + 1_048_576) * 2_097_152 + (j + 1_048_576); }

  constructor(l: Layout) {
    for (const c of l.files.values()) this.addStar(c);
    for (const s of l.systems.values()) this.addSystem(s);
  }

  addStar(c: Circle) {
    const k = Obstacles.key(Math.floor(c.x / this.cell), Math.floor(c.y / this.cell));
    const list = this.grid.get(k);
    if (list) list.push(c); else this.grid.set(k, [c]);
    if (c.r > this.maxR) this.maxR = c.r;
  }

  addSystem(s: SystemCircle) {
    const list = this.systemsIn.get(s.parent);
    if (list) list.push(s); else this.systemsIn.set(s.parent, [s]);
  }

  /** Whether a circle of radius r at (x, y) clears every star and every system directly in `container`. */
  fits(x: number, y: number, r: number, container: string | null): boolean {
    // The ring search tries neighbouring spots in turn, and the circle that blocked the last one
    // usually blocks the next: checking it first only saves work, it never changes the answer.
    const last = this.blocker;
    if (last && Math.hypot(x - last.x, y - last.y) < r + last.r + GAP) return false;
    for (const o of this.systemsIn.get(container) ?? []) if (Math.hypot(x - o.x, y - o.y) < r + o.r + GAP) { this.blocker = o; return false; }
    const reach = r + this.maxR + GAP;
    const x0 = Math.floor((x - reach) / this.cell); const x1 = Math.floor((x + reach) / this.cell);
    const y0 = Math.floor((y - reach) / this.cell); const y1 = Math.floor((y + reach) / this.cell);
    for (let i = x0; i <= x1; i++) for (let j = y0; j <= y1; j++) {
      for (const o of this.grid.get(Obstacles.key(i, j)) ?? []) if (Math.hypot(x - o.x, y - o.y) < r + o.r + GAP) { this.blocker = o; return false; }
    }
    return true;
  }
}

/**
 * The first free spot for a circle of radius r around `centre`, scanning rings outward from the centre
 * (64 angles per ring, more on wide rings). Bounded by `limit` (the room inside a system) or unbounded.
 */
function ringSearch(centre: { x: number; y: number }, r: number, free: (x: number, y: number) => boolean, from: number, limit: number | null): { x: number; y: number } | null {
  const step = Math.max(0.5, r / 2);
  for (let rho = from; limit === null || rho + r <= limit + 1e-9; rho += step) {
    const n = rho === 0 ? 1 : Math.max(64, Math.ceil((2 * Math.PI * rho) / step));
    for (let k = 0; k < n; k++) {
      const a = (2 * Math.PI * k) / n;
      const x = centre.x + rho * Math.cos(a); const y = centre.y + rho * Math.sin(a);
      if (free(x, y)) return { x, y };
    }
    if (limit === null && rho > 1e7) break;
  }
  return null;
}

/** Grow a system's ancestors (centres fixed) until each contains its child again. */
function growAncestors(l: Layout, system: string, upserts: Map<string, PositionRow>) {
  let child = l.systems.get(system)!; let parent = child.parent;
  while (parent) {
    const P = l.systems.get(parent)!;
    const need = dist(child, P) + child.r;
    if (need > P.r) { P.r = need; upserts.set(`system:${parent}`, { kind: 'system', path: parent, x: P.x, y: P.y, r: P.r }); }
    child = P; parent = P.parent;
  }
}

/** Put a circle of radius r into a container: free space first; a full system grows. */
function place(l: Layout, obstacles: Obstacles, container: string | null, r: number, upserts: Map<string, PositionRow>): { x: number; y: number } {
  const free = (x: number, y: number) => obstacles.fits(x, y, r, container);
  if (container === null) return ringSearch(TOP_CENTRE, r, free, 0, null)!;
  const S = l.systems.get(container)!;
  // A system that has grown may cover stars of its neighbours: every star is cleared, not only its own.
  const inside = ringSearch(S, r, free, 0, S.r);
  if (inside) return inside;
  // Past the old edge the system reaches into its neighbours' space: still every star on the map.
  const outside = ringSearch(S, r, free, Math.max(0, S.r - r), null)!;
  S.r = dist(outside, S) + r;
  upserts.set(`system:${container}`, { kind: 'system', path: container, x: S.x, y: S.y, r: S.r });
  growAncestors(l, container, upserts);
  return outside;
}

/**
 * Bring a stored layout up to date with these files without moving anything that stays. Returns the
 * layout and the rows to write (new or grown) and to delete (gone).
 */
export function reconcile(stored: Layout | null, files: LayoutFile[]): { layout: Layout; changed: { upsert: PositionRow[]; remove: { kind: 'file' | 'system'; path: string }[] } } {
  if (!stored || (!stored.files.size && !stored.systems.size)) {
    const layout = packLayout(files);
    const upsert: PositionRow[] = [
      ...[...layout.systems].map(([path, s]) => ({ kind: 'system' as const, path, x: s.x, y: s.y, r: s.r })),
      ...[...layout.files].map(([path, c]) => ({ kind: 'file' as const, path, x: c.x, y: c.y, r: c.r })),
    ];
    return { layout, changed: { upsert, remove: [] } };
  }
  const want = new Map(files.map((f) => [f.path, f]));
  const folders = new Set<string>();
  for (const f of files) { let d = folderOf(f.path); while (d) { folders.add(d); d = folderOf(d); } }

  const layout: Layout = { files: new Map(), systems: new Map() };
  const remove: { kind: 'file' | 'system'; path: string }[] = [];
  for (const [p, c] of stored.files) {
    const f = want.get(p);
    if (f) layout.files.set(p, { x: c.x, y: c.y, r: starRadius(f.loc) }); else remove.push({ kind: 'file', path: p });
  }
  for (const [p, s] of stored.systems) {
    if (folders.has(p)) layout.systems.set(p, { ...s, parent: folderOf(p) }); else remove.push({ kind: 'system', path: p });
  }
  const upserts = new Map<string, PositionRow>();
  // A kept star whose lines grew keeps its centre; its system and their ancestors grow around theirs to contain it.
  for (const [p, c] of layout.files) {
    const folder = folderOf(p);
    const S = folder ? layout.systems.get(folder) : undefined;
    if (!S || dist(c, S) + c.r <= S.r) continue;
    S.r = dist(c, S) + c.r;
    upserts.set(`system:${folder}`, { kind: 'system', path: folder!, x: S.x, y: S.y, r: S.r });
    growAncestors(layout, folder!, upserts);
  }
  const fresh = files.filter((f) => !layout.files.has(f.path)).sort((a, b) => byPath(a.path, b.path));

  // New folders: the topmost missing folder of each new file roots a subtree placed as one circle.
  const subtreeRoots: string[] = [];
  for (const f of fresh) {
    const chain: string[] = []; let d = folderOf(f.path);
    while (d) { chain.unshift(d); d = folderOf(d); }
    const top = chain.find((c) => !layout.systems.has(c));
    if (top && !subtreeRoots.includes(top)) subtreeRoots.push(top);
  }
  const obstacles = new Obstacles(layout);
  for (const root of subtreeRoots.sort(byPath)) {
    const inside = fresh.filter((f) => f.path.startsWith(`${root}/`));
    const sub = packTree(treeOf(inside, root));
    const rootCircle = sub.systems.get(root)!;
    const at = place(layout, obstacles, folderOf(root), rootCircle.r, upserts);
    const dx = at.x - rootCircle.x; const dy = at.y - rootCircle.y;
    for (const [p, s] of sub.systems) {
      const moved = { x: s.x + dx, y: s.y + dy, r: s.r, parent: folderOf(p) };
      layout.systems.set(p, moved);
      obstacles.addSystem(moved);
      upserts.set(`system:${p}`, { kind: 'system', path: p, x: moved.x, y: moved.y, r: moved.r });
    }
    for (const [p, c] of sub.files) {
      const moved = { x: c.x + dx, y: c.y + dy, r: c.r };
      layout.files.set(p, moved);
      obstacles.addStar(moved);
      upserts.set(`file:${p}`, { kind: 'file', path: p, ...moved });
    }
  }
  // New files in folders that already have a system (or at the top level).
  for (const f of fresh) {
    if (layout.files.has(f.path)) continue;
    const r = starRadius(f.loc);
    const at = place(layout, obstacles, folderOf(f.path), r, upserts);
    const star = { x: at.x, y: at.y, r };
    layout.files.set(f.path, star);
    obstacles.addStar(star);
    upserts.set(`file:${f.path}`, { kind: 'file', path: f.path, x: at.x, y: at.y, r });
  }
  return { layout, changed: { upsert: [...upserts.values()], remove } };
}

/** The map's layout, reconciled with its files and stored, in one write transaction. */
export function layoutFor(mapId: string, files: LayoutFile[]): Layout {
  return db.transaction(() => {
    const rows = db.prepare('SELECT kind, path, x, y, r FROM atlas_positions WHERE map_id = ?').all(mapId) as PositionRow[];
    const stored: Layout = { files: new Map(), systems: new Map() };
    for (const row of rows) {
      if (row.kind === 'file') stored.files.set(row.path, { x: row.x, y: row.y, r: row.r });
      else stored.systems.set(row.path, { x: row.x, y: row.y, r: row.r, parent: folderOf(row.path) });
    }
    const { layout, changed } = reconcile(stored, files);
    const del = db.prepare('DELETE FROM atlas_positions WHERE map_id = ? AND kind = ? AND path = ?');
    for (const g of changed.remove) del.run(mapId, g.kind, g.path);
    const put = db.prepare('INSERT OR REPLACE INTO atlas_positions (map_id, kind, path, x, y, r) VALUES (?, ?, ?, ?, ?, ?)');
    for (const u of changed.upsert) put.run(mapId, u.kind, u.path, u.x, u.y, u.r);
    return layout;
  }).immediate();
}

/** Forget a map's positions (the map was removed). */
export function deletePositions(mapId: string): void {
  db.prepare('DELETE FROM atlas_positions WHERE map_id = ?').run(mapId);
}

/** Boot: drop positions whose map no longer exists. Returns how many maps' positions went. */
export function sweepOrphanPositions(): number {
  const gone = db.prepare('SELECT DISTINCT map_id FROM atlas_positions WHERE map_id NOT IN (SELECT id FROM atlas_maps)').all() as { map_id: string }[];
  if (gone.length) db.prepare('DELETE FROM atlas_positions WHERE map_id NOT IN (SELECT id FROM atlas_maps)').run();
  return gone.length;
}
