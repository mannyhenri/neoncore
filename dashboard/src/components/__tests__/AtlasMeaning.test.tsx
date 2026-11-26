/**
 * Meaning in the Atlas (docs/codeatlas-meaning/plan.md T10):
 *   inspector  the summary section for a file, a function and a folder with a summary (its four
 *              texts), a stale one ("Stale"), one with none yet ("No summary yet"); a class has none
 *   stale      "<n> stale" while n > 0, nothing at 0; an atlas_meaning_updated push for the open map
 *              reloads it
 *   explain    "Explain…" shows the estimate in a dialog — the counts per level, tokens and time — and
 *              starts nothing; Cancel sends the cancel and no run; Confirm sends one run with exactly
 *              {estimateId}; with nothing pending it says so and Confirm is disabled
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent, act, within } from '@testing-library/react';
import type { MeaningState, StarmapPayload } from '@neoncore/client';
import { buildScene } from '../../atlas/scene';

type H = (d: Record<string, unknown>) => void;
const socket: { onAtlasMeaningUpdated?: H } = {};
vi.mock('../../hooks/useSocket', () => ({
  useSocket: (h: { onAtlasMeaningUpdated?: H }) => { socket.onAtlasMeaningUpdated = h.onAtlasMeaningUpdated; return { on: () => {}, off: () => {}, emit: () => {} }; },
}));

const file = (path: string) => ({ path, language: 'ts', loc: 10, complexity: 1, commits: 1, authors: 1, mainAuthor: null, mainAuthorShare: 0, firstSeen: null, lastChanged: null, fanIn: 0, fanOut: 0, x: 0, y: 0, r: 2 });
const sym = (id: string, kind: string) => ({ id, file: id.split('#')[0], name: id.split('#')[1], kind, line: 1, loc: 3, complexity: 1 });
const payload = {
  mapId: 'm1', builtFrom: { commit: 'abc' }, files: [file('src/a.ts'), file('lib/b.ts')],
  systems: [{ path: 'src', parent: null, x: 0, y: 0, r: 10 }, { path: 'lib', parent: null, x: 5, y: 0, r: 10 }],
  symbols: [sym('src/a.ts#foo', 'function'), sym('src/a.ts#bar', 'function'), sym('src/a.ts#Cart', 'class')],
  edges: [], unresolvedEdges: 0, cycles: [], hotspots: [], coupling: [],
} as unknown as StarmapPayload;
const summary = (level: string, id: string, stale = false) => ({ level, id, purpose: `Purpose of ${id}`, inputsOutputs: `IO of ${id}`, sideEffects: `SE of ${id}`, surprises: `Surprises of ${id}`, stale });
const meaning = (over: Partial<MeaningState> = {}): MeaningState => ({
  mapId: 'm1', concepts: [], staleItems: [], stale: 0,
  summaries: [summary('file', 'src/a.ts'), summary('function', 'src/a.ts#foo', true), summary('folder', 'src')],
  ...over,
} as MeaningState);

beforeEach(() => { cleanup(); vi.resetModules(); window.location.hash = ''; localStorage.clear(); socket.onAtlasMeaningUpdated = undefined; });

describe('the inspector summary', () => {
  it('shows each kind of item its own summary, stale, missing, or none for a class', async () => {
    const { AtlasInspector } = await import('../AtlasInspector');
    const scene = buildScene(payload);
    const cases: { id: string; texts?: string[]; stale?: boolean; none?: boolean; absent?: boolean }[] = [
      { id: 'src/a.ts', texts: ['Purpose of src/a.ts', 'IO of src/a.ts', 'SE of src/a.ts', 'Surprises of src/a.ts'] },
      { id: 'src/a.ts#foo', texts: ['Purpose of src/a.ts#foo'], stale: true },
      { id: 'src', texts: ['Purpose of src', 'Surprises of src'] },
      { id: 'lib/b.ts', none: true },
      { id: 'src/a.ts#bar', none: true },
      { id: 'lib', none: true },
      { id: 'src/a.ts#Cart', absent: true },
    ];
    for (const k of cases) {
      cleanup();
      render(<AtlasInspector scene={scene} selected={k.id} meaning={meaning()} onSelect={() => {}} onClose={() => {}} />);
      const box = screen.queryByTestId('inspector-summary');
      if (k.absent) { expect(box, `${k.id} has a summary section`).toBeNull(); continue; }
      expect(box, k.id).not.toBeNull();
      for (const t of k.texts ?? []) expect(box!.textContent, k.id).toContain(t);
      expect(/no summary yet/i.test(box!.textContent ?? ''), `${k.id}: no summary yet`).toBe(!!k.none);
      expect(/stale/i.test(box!.textContent ?? ''), `${k.id}: stale`).toBe(!!k.stale);
    }
  });
});

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
type Seen = { method: string; path: string; body: unknown };

function serve(o: { meanings: MeaningState[]; estimate?: unknown }) {
  const seen: Seen[] = [];
  let m = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const p = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost').pathname;
    const method = (init?.method ?? 'GET').toUpperCase();
    seen.push({ method, path: p, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (p.endsWith('/api/atlas') && method === 'GET') return json([{ id: 'm1', status: 'ready', source: { kind: 'path', path: '/r/m1' }, atlasFile: '/a/m1.db' }]);
    if (p.endsWith('/api/atlas/m1/starmap')) return json(payload);
    if (p.endsWith('/api/atlas/m1/meaning')) return json(o.meanings[Math.min(m++, o.meanings.length - 1)]);
    if (p.endsWith('/api/atlas/m1/meaning/estimate')) return json(o.estimate, 201);
    if (/\/meaning\/estimate\/[^/]+\/cancel$/.test(p)) return json({ ok: true });
    if (p.endsWith('/api/atlas/m1/meaning/run')) return json({ id: 'run-1', mapId: 'm1', status: 'running', stopReason: null, itemsTotal: 11, itemsDone: 0, itemsLeft: 11, tokensUsed: 0, tokenCap: 1000000, message: '' }, 202);
    if (p.includes('/meaning/runs/')) return json({ id: 'run-1', mapId: 'm1', status: 'done', stopReason: null, itemsTotal: 11, itemsDone: 11, itemsLeft: 0, tokensUsed: 900, tokenCap: 1000000, message: 'Explained 11 items.' });
    return json({ error: 'not found' }, 404);
  }));
  return seen;
}
async function openPanel() {
  window.location.hash = '#atlas/m1';
  const { AtlasPanel } = await import('../AtlasPanel');
  render(<AtlasPanel />);
}
const ESTIMATE = { id: 'est-1', mapId: 'm1', items: { functions: 4, files: 3, folders: 3, repository: 1 }, pending: [], estimatedTokens: 12345, estimatedMinutes: 4.5, tokenCap: 1000000 };

describe('the Atlas: stale count and live updates', () => {
  it('shows "<n> stale" while there are any, and reloads when the server says the map changed', async () => {
    const seen = serve({ meanings: [meaning({ stale: 4 }), meaning({ stale: 0 })] });
    await openPanel();
    await waitFor(() => expect(screen.getByTestId('atlas-stale').textContent).toMatch(/^\s*4 stale\s*$/), { timeout: 5000 });
    expect(socket.onAtlasMeaningUpdated, 'the Atlas listens for atlas_meaning_updated').toBeTypeOf('function');
    act(() => socket.onAtlasMeaningUpdated!({ mapId: 'other', stale: 9 }));
    const before = seen.filter((s) => s.path.endsWith('/meaning')).length;
    act(() => socket.onAtlasMeaningUpdated!({ mapId: 'm1', stale: 0 }));
    await waitFor(() => expect(screen.queryByTestId('atlas-stale')).toBeNull());
    expect(seen.filter((s) => s.path.endsWith('/meaning')).length).toBe(before + 1);
  });
});

describe('the Atlas: Explain', () => {
  it('shows the estimate, starts nothing; Cancel cancels; Confirm runs that estimate once', async () => {
    const seen = serve({ meanings: [meaning()], estimate: ESTIMATE });
    await openPanel();
    const runs = () => seen.filter((s) => s.method === 'POST' && s.path.endsWith('/meaning/run'));
    fireEvent.click(await screen.findByRole('button', { name: /explain/i }, { timeout: 5000 }));
    const dialog = await screen.findByRole('dialog');
    for (const t of [/\b4 functions\b/, /\b3 files\b/, /\b3 folders\b/, /\b1 repository\b/, /12,345 tokens/, /4\.5 min/]) expect(dialog.textContent).toMatch(t);
    expect(runs()).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: /^cancel$/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(seen.filter((s) => s.path.endsWith('/meaning/estimate/est-1/cancel'))).toHaveLength(1);
    expect(runs()).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: /explain/i }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^confirm$/i }));
    await waitFor(() => expect(runs()).toHaveLength(1));
    expect(runs()[0].body).toEqual({ estimateId: 'est-1' });
  });

  it('with nothing pending says so and cannot be confirmed', async () => {
    serve({ meanings: [meaning()], estimate: { ...ESTIMATE, items: { functions: 0, files: 0, folders: 0, repository: 0 }, estimatedTokens: 0, estimatedMinutes: 0 } });
    await openPanel();
    fireEvent.click(await screen.findByRole('button', { name: /explain/i }, { timeout: 5000 }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toMatch(/up to date/i);
    expect((within(dialog).getByRole('button', { name: /^confirm$/i }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('Explain: closing and wording (review P3)', () => {
  it('lists only the levels that have something to do', async () => {
    const { levelsText } = await import('../atlas/ExplainDialog');
    const cases: [Record<string, number>, string][] = [
      [{ functions: 4, files: 3, folders: 3, repository: 1 }, '4 functions, 3 files, 3 folders and 1 repository'],
      [{ functions: 1, files: 1, folders: 0, repository: 0 }, '1 function and 1 file'],
      [{ functions: 0, files: 0, folders: 2, repository: 1 }, '2 folders and 1 repository'],
      [{ functions: 0, files: 0, folders: 0, repository: 1 }, '1 repository'],
      [{ functions: 0, files: 0, folders: 0, repository: 0 }, 'nothing'],
    ];
    for (const [items, want] of cases) expect(levelsText(items as never)).toBe(want);
  });

  for (const how of ['Escape', 'a click outside', 'switching maps'] as const) {
    it(`${how} closes the dialog and cancels the estimate, sending no run`, async () => {
      const seen = serve({ meanings: [meaning()], estimate: ESTIMATE });
      await openPanel();
      fireEvent.click(await screen.findByRole('button', { name: /explain/i }, { timeout: 5000 }));
      const dialog = await screen.findByRole('dialog');
      if (how === 'Escape') fireEvent.keyDown(window, { key: 'Escape' });
      if (how === 'a click outside') fireEvent.click(dialog);
      if (how === 'switching maps') act(() => { window.location.hash = '#atlas/other'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await waitFor(() => expect(seen.filter((s) => s.path.endsWith('/meaning/estimate/est-1/cancel'))).toHaveLength(1));
      expect(seen.filter((s) => s.path.endsWith('/meaning/run'))).toHaveLength(0);
    });
  }
});

describe('Explain: a run already going (review P2)', () => {
  it('after a reload, the run in progress is shown and Explain waits for it', async () => {
    const running = { id: 'run-9', mapId: 'm1', status: 'running', stopReason: null, itemsTotal: 11, itemsDone: 4, itemsLeft: 7, tokensUsed: 300, tokenCap: 1000000, message: '' };
    serve({ meanings: [{ ...meaning(), run: running } as MeaningState] });
    await openPanel();
    await waitFor(() => expect(screen.getByTestId('atlas-run').textContent).toMatch(/Explaining… 4 of 11 items/), { timeout: 5000 });
    expect((screen.getByRole('button', { name: /explain/i }) as HTMLButtonElement).disabled).toBe(true);
  });
});
