/**
 * Browser helpers for the starmap acceptance tests (Playwright). The dashboard runs from its Vite
 * dev server (playwright.config.ts); every /api call is answered here, so no test touches a live
 * NeonCore server: the Atlas endpoints serve a payload built by the real server code
 * (make-payload.ts), anything else answers 502 like a server that is down, and the socket is cut.
 */
import { expect, type Page, type Locator } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AtlasProbe, StarmapPayload } from './contract.ts';

export const HERE = import.meta.dirname;
export const ROOT = path.resolve(HERE, '..', '..');

export interface Built { map: { id: string; status: string; source: unknown; atlasFile: string } & Record<string, unknown>; payload: StarmapPayload; repo: string }

/** A payload built by the real server route, in a fresh child process and a throwaway world. */
export function buildPayload(mode: 'fixture' | 'search' | 'synthetic'): Built {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'starmap-payload-')), `${mode}.json`);
  execFileSync(process.execPath, ['--import', 'tsx', path.join(HERE, 'make-payload.ts'), mode, out], { cwd: ROOT, stdio: ['ignore', 'inherit', 'inherit'], timeout: 540_000 });
  return JSON.parse(fs.readFileSync(out, 'utf8'));
}

/** The planted problems of the TS practice repo, read from its README (CodeAtlas 1). */
export function expectedTs(): { cycle: string[]; hotspot: string; coupledPair: [string, string] } {
  const readme = fs.readFileSync(path.join(ROOT, 'packages', 'codeatlas', 'fixtures', 'README.md'), 'utf8');
  return JSON.parse(readme.match(/```json codeatlas-expected\s*\n([\s\S]*?)\n```/)![1]).ts;
}

/** Answer the dashboard's API calls and open the Atlas on the map. */
export async function openAtlas(page: Page, built: Built, opts: { theme?: 'scifi' | 'fantasy'; payload?: StarmapPayload } = {}) {
  const theme = opts.theme ?? 'scifi';
  const payload = opts.payload ?? built.payload;
  const map = { ...built.map, status: 'ready' };
  await page.addInitScript((t) => { try { localStorage.setItem('neoncore.theme', t); } catch { /* none */ } }, theme);
  await page.routeWebSocket(/socket\.io/, (ws) => ws.close());
  await page.route('**/socket.io/**', (r) => r.abort());
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (p === '/api/atlas' && route.request().method() === 'GET') return json([map]);
    if (p === `/api/atlas/${map.id}/starmap`) return json(payload);
    if (p === `/api/atlas/${map.id}`) return json(map);
    if (p.startsWith('/api/atlas/')) return json({ error: 'map not found' }, 404);
    return route.fulfill({ status: 502, contentType: 'text/plain', body: 'server down (acceptance stub)' });
  });
  await page.goto(`/#atlas/${map.id}`);
  await waitDrawn(page, map.id);
}

/** Wait until the Atlas has drawn the map (and one more frame). */
export async function waitDrawn(page: Page, mapId?: string) {
  await page.waitForFunction((id) => { const a = window.__neoncoreAtlas; return !!a && a.frames > 0 && (!id || a.mapId === id); }, mapId ?? null, { timeout: 60_000 });
  await nextFrames(page);
}

/** Let the renderer draw a couple of frames after a change. */
export async function nextFrames(page: Page, n = 3) {
  await page.evaluate((k) => new Promise<void>((res) => { let i = 0; const step = () => (++i >= k ? res() : requestAnimationFrame(step)); requestAnimationFrame(step); }), n);
}

export const probe = <T>(page: Page, fn: (a: AtlasProbe) => T): Promise<T> =>
  page.evaluate(`(${fn.toString()})(window.__neoncoreAtlas)`) as Promise<T>;

export async function canvasBox(page: Page) {
  const box = await page.getByTestId('atlas-canvas').boundingBox();
  expect(box, 'the Atlas has no visible canvas').not.toBeNull();
  return box!;
}

export async function clickItem(page: Page, id: string) {
  const at = await page.evaluate((i) => window.__neoncoreAtlas!.screenOf(i), id);
  expect(at, `${id} is not on the map`).not.toBeNull();
  await page.mouse.click(at!.x, at!.y);
  await nextFrames(page);
}

export const positions = (page: Page) => probe(page, (a) => Object.fromEntries(a.scene().stars.map((s) => [s.id, [s.x, s.y]])));

export function inspector(page: Page): Locator {
  return page.getByRole('complementary', { name: 'Inspector' });
}
export function field(scope: Locator, label: string): Locator {
  return scope.locator(`xpath=.//dt[normalize-space()="${label}"]/following-sibling::dd[1]`);
}

/** File-level links of one file from the payload's resolved import and call edges. */
export function fileLinks(payload: StarmapPayload, file: string) {
  const fileOf = (id: string) => id.split('#')[0];
  const out = new Set<string>(); const into = new Set<string>();
  for (const e of payload.edges) {
    if (e.kind !== 'import' && e.kind !== 'call') continue;
    const a = fileOf(e.from); const b = fileOf(e.to);
    if (a === b) continue;
    if (a === file) out.add(b);
    if (b === file) into.add(a);
  }
  return { dependsOn: out, usedBy: into };
}

export const sorted = <T>(xs: Iterable<T>) => [...xs].sort();

/** Pixel statistics of a region of the page, from a real screenshot. */
export async function pixels(page: Page, clip: { x: number; y: number; width: number; height: number }) {
  const png = (await page.screenshot({ clip })).toString('base64');
  return page.evaluate(async (b64) => {
    const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
    const c = new OffscreenCanvas(img.width, img.height); const g = c.getContext('2d')!;
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, img.width, img.height).data;
    let sum = 0; let sq = 0; const n = d.length / 4;
    for (let i = 0; i < d.length; i += 4) { const l = (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255; sum += l; sq += l * l; }
    const mean = sum / n;
    return { mean, std: Math.sqrt(Math.max(0, sq / n - mean * mean)) };
  }, png);
}

export function overlaps(labels: { x: number; y: number; w: number; h: number; text: string }[]): string[] {
  const bad: string[] = [];
  for (let i = 0; i < labels.length; i++) for (let j = i + 1; j < labels.length; j++) {
    const a = labels[i]; const b = labels[j];
    if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) bad.push(`"${a.text}" overlaps "${b.text}"`);
  }
  return bad;
}
