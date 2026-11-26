/**
 * Browser helpers for Meaning and Ask (Playwright). The data the Atlas is shown — the map, its
 * starmap, the meaning state, the estimate and the Ask answers — is produced by the REAL server
 * code with fake cartridges, in a child process and a throwaway world (helpers.ts --world). Every
 * /api call is answered here from that data and recorded; the socket is cut.
 */
import { expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canvasBox, waitDrawn } from '../codeatlas-starmap/ui.ts';
import type { StarmapPayload } from '../codeatlas-starmap/contract.ts';
import type { Ask, Estimate, MeaningState } from './helpers.ts';

export { canvasBox, clickItem, field, inspector, nextFrames, probe } from '../codeatlas-starmap/ui.ts';

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, '..', '..');

export interface World {
  map: { id: string; status: string } & Record<string, unknown>;
  payload: StarmapPayload;
  estimate?: Estimate;
  meaning?: MeaningState;
  answers?: { cited: Ask; insufficient: Ask; path: Ask };
}

export function buildWorld(mode: 'fresh' | 'summarized' | 'stale'): World {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'meaning-world-')), `${mode}.json`);
  execFileSync(process.execPath, ['--import', 'tsx', path.join(HERE, 'helpers.ts'), '--world', mode, out], { cwd: ROOT, stdio: ['ignore', 'inherit', 'inherit'], timeout: 240_000 });
  return JSON.parse(fs.readFileSync(out, 'utf8'));
}

export interface Logged { method: string; path: string; body: unknown }

/** Answer the dashboard's API calls from the world and open the Atlas on its map. */
export async function openMeaningAtlas(page: Page, w: World): Promise<Logged[]> {
  const log: Logged[] = [];
  const map = { ...w.map, status: 'ready' };
  const id = map.id;
  const asks = Object.values(w.answers ?? {});
  const empty: MeaningState = { mapId: id, summaries: [], concepts: [], stale: 0, staleItems: [] };
  const run = { id: 'run-1', mapId: id, status: 'done', stopReason: null, itemsTotal: 0, itemsDone: 0, itemsLeft: 0, tokensUsed: 0, tokenCap: 1_000_000, message: 'done' };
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
    if (p === `/api/atlas/${id}/meaning` && method === 'GET') return json(w.meaning ?? empty);
    if (p === `/api/atlas/${id}/meaning/estimate` && method === 'POST') return w.estimate ? json(w.estimate, 201) : json({ error: 'no estimate in this world' }, 500);
    if (/^\/api\/atlas\/[^/]+\/meaning\/estimate\/[^/]+\/cancel$/.test(p)) return json({ ok: true });
    if (p === `/api/atlas/${id}/meaning/run` && method === 'POST') return json({ ...run, status: 'running' }, 202);
    if (p.startsWith(`/api/atlas/${id}/meaning/runs/`)) return json(run);
    if (p === `/api/atlas/${id}/ask` && method === 'POST') {
      const q = (body as { question?: string } | null)?.question;
      const a = asks.find((x) => x.question === q);
      return a ? json(a, 202) : json({ error: 'no answer prepared for this question' }, 500);
    }
    const ask = p.match(new RegExp(`^/api/atlas/${id}/ask/([^/]+)$`));
    if (ask) { const a = asks.find((x) => x.id === ask[1]); return a ? json(a) : json({ error: 'unknown ask' }, 404); }
    if (p === `/api/atlas/${id}`) return json(map);
    if (p.startsWith('/api/atlas/')) return json({ error: 'not found' }, 404);
    return route.fulfill({ status: 502, contentType: 'text/plain', body: 'server down (acceptance stub)' });
  });
  await page.goto(`/#atlas/${id}`);
  await waitDrawn(page, id);
  return log;
}

/** Select a file, symbol or folder the way a click would (the probe's select, see helpers.ts). */
export async function select(page: Page, id: string) {
  await page.evaluate((i) => (window.__neoncoreAtlas as unknown as { select(id: string): void }).select(i), id);
}

/** Point the camera far into one star, so none of the stars under test is near the centre. */
export async function lookAway(page: Page, id: string) {
  await page.evaluate((i) => { const a = window.__neoncoreAtlas!; a.focus(i, a.planetZoom * 3); }, id);
}

/**
 * Record, every frame, which of `ids` the camera is centred on (within 6% of the canvas). The
 * visit order is the order the camera actually went to them — not what the code says it did.
 */
export async function startVisits(page: Page, ids: string[]) {
  const c = await canvasBox(page);
  await page.evaluate(({ ids: watch, c: box }) => {
    const w = window as unknown as { __visits: string[]; __neoncoreAtlas?: { screenOf(id: string): { x: number; y: number } | null } };
    w.__visits = [];
    const tol = Math.min(box.width, box.height) * 0.06;
    const cx = box.x + box.width / 2; const cy = box.y + box.height / 2;
    const tick = () => {
      const a = w.__neoncoreAtlas;
      if (a) for (const id of watch) {
        const at = a.screenOf(id);
        if (at && Math.hypot(at.x - cx, at.y - cy) <= tol && w.__visits[w.__visits.length - 1] !== id) w.__visits.push(id);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, { ids, c });
}
/** The ids in the order they were FIRST centred. */
export async function visits(page: Page): Promise<string[]> {
  const all = await page.evaluate(() => (window as unknown as { __visits: string[] }).__visits);
  return all.filter((id, i) => all.indexOf(id) === i);
}

export async function citations(page: Page): Promise<string[]> {
  return page.getByTestId('atlas-ask-answer').locator('[data-citation]').evaluateAll((es) => es.map((e) => e.getAttribute('data-citation')!));
}

export async function ask(page: Page, question: string) {
  const box = page.getByRole('textbox', { name: /ask/i });
  await expect(box).toBeVisible();
  await box.fill(question);
  await box.press('Enter');
}

export const sorted = <T>(xs: Iterable<T>) => [...xs].sort();
