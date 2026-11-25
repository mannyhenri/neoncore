/**
 * Moving to another map never leaves the last one behind (todos/codeatlas-starmap/p2.md): switching
 * to a map that is not ready, to one that does not exist, or to one whose starmap fails to load
 * clears the previous starmap —
 * its search results, inspector and drawing — instead of showing it under the new map's name.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor, screen, cleanup, fireEvent, act } from '@testing-library/react';

vi.mock('../../hooks/useSocket', () => ({ useSocket: () => ({ on: () => {}, off: () => {}, emit: () => {} }) }));

const map = (id: string, status: string) => ({
  id, status, source: { kind: 'path', path: `/repos/${id}` }, atlasFile: `/atlas/${id}.db`, builtFrom: { commit: 'abc1234' },
  summary: { files: 1, symbols: 0, connections: 0 }, cycles: [], hotspots: [], hiddenCoupling: [], singleAuthor: [],
});
const file = (path: string) => ({
  path, language: 'ts', loc: 10, complexity: 1, commits: 1, authors: 1, mainAuthor: null, mainAuthorShare: 0,
  firstSeen: null, lastChanged: null, fanIn: 0, fanOut: 0, x: 0, y: 0, r: 2,
});
const payload = (id: string) => ({
  mapId: id, builtFrom: { commit: 'abc1234' }, files: [file('src/alpha.ts'), file('src/alphabet.ts')], systems: [{ path: 'src', parent: null, x: 0, y: 0, r: 10 }],
  symbols: [], edges: [], unresolvedEdges: 0, cycles: [], hotspots: [], coupling: [],
});
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  cleanup();
  window.location.hash = '';
  localStorage.clear();
  vi.resetModules();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const p = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost').pathname;
    if (p.endsWith('/api/atlas')) return json([map('a', 'ready'), map('busy', 'mapping'), map('broken', 'ready')]);
    if (p.endsWith('/api/atlas/a/starmap')) return json(payload('a'));
    if (p.endsWith('/api/atlas/broken/starmap')) return json({ error: 'the atlas file is missing — Refresh to map it again' }, 409);
    return json([]);
  }));
});

async function openA() {
  window.location.hash = '#atlas/a';
  const { AtlasPanel } = await import('../AtlasPanel');
  render(<AtlasPanel />);
  fireEvent.change(await screen.findByRole('searchbox', { name: /search/i }), { target: { value: 'alpha' } });
  await waitFor(() => expect(screen.getByText(/2 matches/i)).toBeTruthy(), { timeout: 5000 });
}

describe('switching maps', () => {
  it('to a map that is not ready clears the last starmap', async () => {
    await openA();
    act(() => { window.location.hash = '#atlas/busy'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
    await waitFor(() => expect(screen.queryAllByText(/not ready \(mapping\)/i).length).toBeGreaterThan(0));
    expect(screen.getByText(/0 matches/i)).toBeTruthy();
  });

  it('to a map that does not exist clears the last starmap', async () => {
    await openA();
    act(() => { window.location.hash = '#atlas/gone'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
    await waitFor(() => expect(screen.getByText(/map not found/i)).toBeTruthy());
    expect(screen.getByText(/0 matches/i)).toBeTruthy();
  });

  it('to a map whose starmap fails clears the last starmap', async () => {
    await openA();
    act(() => { window.location.hash = '#atlas/broken'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
    await waitFor(() => expect(screen.getByText(/atlas file is missing/i)).toBeTruthy());
    expect(screen.getByText(/0 matches/i)).toBeTruthy();
  });
});
