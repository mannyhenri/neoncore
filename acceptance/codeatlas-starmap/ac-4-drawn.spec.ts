/**
 * AC-4 — the map is drawn as a starmap: a system per folder, nested like the folders (labelled);
 * a star per file, at the server's position, sized by lines of code; planets for a file's
 * functions, classes and methods only once zoomed in past planetZoom; and, for the selected file,
 * a hyperlane to each file it imports or calls and from each file that imports or calls it.
 */
import { test, expect } from '@playwright/test';
import { buildPayload, clickItem, fileLinks, nextFrames, openAtlas, probe, sorted } from './ui.ts';

test('AC-4: systems, stars sized by lines, planets on zoom, hyperlanes of the selected file', async ({ page }) => {
  const built = buildPayload('fixture');
  const { payload } = built;
  await openAtlas(page, built);
  await page.evaluate(() => window.__neoncoreAtlas!.fit());
  await nextFrames(page);
  const scene = await probe(page, (a) => a.scene());

  // Stars: one per file, exactly where the server put it.
  expect(sorted(scene.stars.map((s) => s.id))).toEqual(sorted(payload.files.map((f) => f.path)));
  for (const f of payload.files) {
    const s = scene.stars.find((x) => x.id === f.path)!;
    expect([s.x, s.y], `${f.path} is not drawn at the server's position`).toEqual([f.x, f.y]);
  }
  // Sized by lines of code.
  for (const a of payload.files) for (const b of payload.files) {
    const ra = scene.stars.find((s) => s.id === a.path)!.r; const rb = scene.stars.find((s) => s.id === b.path)!.r;
    if (a.loc > b.loc) expect(ra, `${a.path} (${a.loc} lines) smaller than ${b.path} (${b.loc})`).toBeGreaterThanOrEqual(rb);
    if (a.loc >= 2 * b.loc) expect(ra, `${a.path} (${a.loc} lines) not larger than ${b.path} (${b.loc})`).toBeGreaterThan(rb);
  }
  // Systems: one per folder, nested, each labelled; every star inside its folder's system.
  const folders = new Set<string>();
  for (const f of payload.files) { let d = f.path.split('/').slice(0, -1); while (d.length) { folders.add(d.join('/')); d = d.slice(0, -1); } }
  expect(sorted(scene.systems.map((s) => s.id))).toEqual(sorted(folders));
  const sys = (id: string) => scene.systems.find((s) => s.id === id)!;
  for (const s of scene.systems) {
    const parent = s.id.includes('/') ? s.id.slice(0, s.id.lastIndexOf('/')) : null;
    expect(s.parent).toBe(parent);
    if (parent) { const p = sys(parent); expect(Math.hypot(s.x - p.x, s.y - p.y) + s.r, `${s.id} is not inside ${parent}`).toBeLessThanOrEqual(p.r + 1e-6); }
    expect(scene.labels.map((l) => l.text), `system ${s.id} is not labelled at fit-to-view`).toContain(s.id.split('/').at(-1));
  }
  for (const st of scene.stars) {
    const s = sys(st.id.slice(0, st.id.lastIndexOf('/')));
    expect(Math.hypot(st.x - s.x, st.y - s.y) + st.r, `${st.id} is outside its system`).toBeLessThanOrEqual(s.r + 1e-6);
  }

  // Planets: none at fit-to-view; zoomed in on a file, one per function/class/method, named.
  expect(scene.planets, 'planets drawn at fit-to-view').toEqual([]);
  const file = 'src/report.ts';
  const want = payload.symbols.filter((s) => s.file === file && ['function', 'class', 'method'].includes(s.kind));
  expect(want.length).toBeGreaterThanOrEqual(4);
  await page.evaluate((f) => { const a = window.__neoncoreAtlas!; a.focus(f, a.planetZoom * 2); }, file);
  await nextFrames(page);
  const zoomed = await probe(page, (a) => a.scene());
  expect(sorted(zoomed.planets.filter((p) => p.file === file).map((p) => p.id))).toEqual(sorted(want.map((s) => s.id)));
  for (const s of want) expect(zoomed.labels.map((l) => l.text), `planet ${s.id} is not named`).toContain(s.name);
  expect(zoomed.planets.every((p) => payload.symbols.some((s) => s.id === p.id && ['function', 'class', 'method'].includes(s.kind))), 'a planet that is not a function/class/method').toBe(true);

  // Hyperlanes: exactly the selected file's imports and calls, both ways.
  await page.evaluate(() => window.__neoncoreAtlas!.fit());
  await nextFrames(page);
  expect(await probe(page, (a) => a.scene().lanes), 'hyperlanes drawn with nothing selected').toEqual([]);
  const sel = 'src/orders.ts';
  await clickItem(page, sel);
  expect(await probe(page, (a) => a.selected)).toBe(sel);
  const { dependsOn, usedBy } = fileLinks(payload, sel);
  const wantLanes = sorted([...[...dependsOn].map((t) => `${sel} -> ${t}`), ...[...usedBy].map((f) => `${f} -> ${sel}`)]);
  expect(wantLanes.length).toBeGreaterThanOrEqual(4);
  const lanes = await probe(page, (a) => a.scene().lanes);
  expect(sorted(new Set(lanes.map((l) => `${l.from} -> ${l.to}`)))).toEqual(wantLanes);
});
