/**
 * AC-1 — the Atlas stays smooth with 5,000 stars in view: a synthetic map of 5,000 files in 200
 * folders (built by the real server code, served by the stub), fit to view, then 5 s of scripted
 * pan and zoom after a 1 s warm-up. The 95th-percentile frame time must be ≤ 33 ms and no frame
 * may take over 100 ms. The renderer must really be redrawing (frames count up) through WebGL.
 */
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { buildPayload, canvasBox, nextFrames, openAtlas } from './ui.ts';

test('AC-1: 5,000 visible stars stay smooth under pan and zoom', async ({ page }) => {
  test.setTimeout(900_000);
  const built = buildPayload('synthetic');
  expect(built.payload.files.length, 'synthetic map size').toBe(5000);
  expect(new Set(built.payload.files.map((f) => path.posix.dirname(f.path))).size, 'folders').toBe(200);

  await openAtlas(page, built);
  expect(await page.evaluate(() => window.__neoncoreAtlas!.gl), 'drawn with WebGL').toMatch(/^webgl2?$/);

  await page.evaluate(() => window.__neoncoreAtlas!.fit());
  await nextFrames(page, 5);
  const box = await canvasBox(page);
  const inView = await page.evaluate((b) => {
    const a = window.__neoncoreAtlas!;
    return a.scene().stars.filter((s) => { const p = a.screenOf(s.id); return !!p && p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height; }).length;
  }, box);
  expect(inView, 'stars in view after fit-to-view').toBe(5000);

  const cx = box.x + box.width / 2; const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  // Zoom is sampled after every wheel: an equal in/out pair can return the camera to the exact same
  // zoom, so sampling only at chunk ends could miss that it ever moved.
  const zooms = new Set<number>();
  const drive = async (ms: number) => {
    const end = Date.now() + ms;
    for (let i = 0; Date.now() < end; i++) {
      if (i % 2 === 0) {
        await page.mouse.wheel(0, i % 4 === 0 ? -150 : 150);
        zooms.add(await page.evaluate(() => window.__neoncoreAtlas!.zoom));
      } else {
        await page.mouse.down();
        await page.mouse.move(cx + 60 * Math.sin(i), cy + 60 * Math.cos(i), { steps: 5 });
        await page.mouse.up();
        await page.mouse.move(cx, cy);
      }
    }
  };

  await page.evaluate(() => {
    const w = window as unknown as { __acc: { deltas: number[]; stop: boolean } };
    w.__acc = { deltas: [], stop: false };
    let last = performance.now();
    const tick = (t: number) => { w.__acc.deltas.push(t - last); last = t; if (!w.__acc.stop) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  await drive(1000); // warm-up
  const before = await page.evaluate(() => { (window as unknown as { __acc: { deltas: number[] } }).__acc.deltas = []; return { frames: window.__neoncoreAtlas!.frames, zoom: window.__neoncoreAtlas!.zoom }; });
  zooms.clear();
  await drive(5000);
  const result = await page.evaluate(() => {
    const w = window as unknown as { __acc: { deltas: number[]; stop: boolean } };
    w.__acc.stop = true;
    return { deltas: w.__acc.deltas.slice(1), frames: window.__neoncoreAtlas!.frames };
  });

  const d = [...result.deltas].sort((a, b) => a - b);
  const p95 = d[Math.min(d.length - 1, Math.ceil(d.length * 0.95) - 1)];
  const max = d[d.length - 1];
  console.log(`AC-1: ${d.length} frames in 5 s, p95 frame time ${p95.toFixed(1)} ms, max ${max.toFixed(1)} ms, redraws ${result.frames - before.frames}`);

  expect(zooms.size, 'the scripted zoom changed the camera').toBeGreaterThan(1);
  expect(result.frames - before.frames, 'the map was redrawn while panned and zoomed').toBeGreaterThanOrEqual(60);
  expect(d.length, 'frames measured').toBeGreaterThanOrEqual(100);
  expect(p95, '95th-percentile frame time (ms)').toBeLessThanOrEqual(33);
  expect(max, 'longest frame (ms)').toBeLessThanOrEqual(100);
});
