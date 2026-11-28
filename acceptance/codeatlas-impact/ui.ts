/**
 * Browser helpers for Change impact (Playwright). The data the Atlas is shown — the map, its
 * starmap and the impact results — is produced by the REAL server code in a child process and a
 * throwaway world (helpers.ts --world). Every /api call is answered here from that data and
 * recorded; the socket is cut.
 */
import { type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { waitDrawn } from '../codeatlas-starmap/ui.ts';
import type { StarmapPayload } from '../codeatlas-starmap/contract.ts';
import type { ImpactResult } from './helpers.ts';

export { inspector, nextFrames, probe } from '../codeatlas-starmap/ui.ts';

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, '..', '..');

export interface World {
  map: { id: string; status: string } & Record<string, unknown>;
  payload: StarmapPayload;
  diff: string;
  bySymbol: ImpactResult;
  byDiff: ImpactResult;
}

export function buildWorld(): World {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'impact-world-')), 'world.json');
  execFileSync(process.execPath, ['--import', 'tsx', path.join(HERE, 'helpers.ts'), '--world', out], { cwd: ROOT, stdio: ['ignore', 'inherit', 'inherit'], timeout: 240_000 });
  return JSON.parse(fs.readFileSync(out, 'utf8'));
}

export interface Logged { method: string; path: string; body: unknown }

/** Answer the dashboard's API calls from the world and open the Atlas on its map. */
export async function openImpactAtlas(page: Page, w: World): Promise<Logged[]> {
  const log: Logged[] = [];
  const map = { ...w.map, status: 'ready' };
  const id = map.id;
  const meaning = { mapId: id, summaries: [], concepts: [], stale: 0, staleItems: [] };
  await page.routeWebSocket(/socket\.io/, (ws) => ws.close());
  await page.route('**/socket.io/**', (r) => r.abort());
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    const method = req.method();
    let body: unknown = null;
    try { body = req.postDataJSON(); } catch { body = req.postData(); }
    log.push({ method, path: p, body });
    const json = (b: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(b) });
    if (p === '/api/atlas' && method === 'GET') return json([map]);
    if (p === `/api/atlas/${id}/starmap`) return json(w.payload);
    if (p === `/api/atlas/${id}/meaning` && method === 'GET') return json(meaning);
    if (p === `/api/atlas/${id}/impact` && method === 'POST') {
      const b = (body ?? {}) as Record<string, unknown>;
      if (b.symbol === 'src/c.ts#c' && Object.keys(b).length === 1) return json(w.bySymbol);
      if (b.diff === w.diff && Object.keys(b).length === 1) return json(w.byDiff);
      return json({ error: `no impact prepared for ${JSON.stringify(b).slice(0, 120)}` }, 400);
    }
    if (p === `/api/atlas/${id}`) return json(map);
    if (p.startsWith('/api/atlas/')) return json({ error: 'not found' }, 404);
    return route.fulfill({ status: 502, contentType: 'text/plain', body: 'server down (acceptance stub)' });
  });
  await page.goto(`/#atlas/${id}`);
  await waitDrawn(page, id);
  return log;
}

/** Select a file or symbol the way a click would (the probe's select, CodeAtlas 3). */
export async function select(page: Page, id: string) {
  await page.evaluate((i) => (window.__neoncoreAtlas as unknown as { select(id: string): void }).select(i), id);
}

/**
 * Record, every frame, the impact ids the shockwave has lit (probe scene().impact): for each id,
 * the index of the frame it was FIRST seen lit. Ids never lit are absent.
 */
export async function startWave(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __wave: Record<string, number>; __waveFrame: number; __neoncoreAtlas?: { scene(): { impact?: { id: string }[] } } };
    w.__wave = {};
    w.__waveFrame = 0;
    const tick = () => {
      w.__waveFrame++;
      const lit = w.__neoncoreAtlas?.scene().impact ?? [];
      for (const x of lit) if (!(x.id in w.__wave)) w.__wave[x.id] = w.__waveFrame;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
export async function wave(page: Page): Promise<Record<string, number>> {
  return page.evaluate(() => ({ ...(window as unknown as { __wave: Record<string, number> }).__wave }));
}
