/**
 * The panel hands the renderer "no map" whenever there is no starmap to draw (todos/codeatlas-starmap
 * /p2.md): after a map was drawn, switching to an unknown map, a map that is not ready, or a map whose
 * starmap fails calls renderer.clearScene(), so the old drawing never stays on the canvas. jsdom has no
 * WebGL, so the renderer is replaced by a recorder here.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor, cleanup, act } from '@testing-library/react';

const calls: string[] = [];
vi.mock('../../hooks/useSocket', () => ({ useSocket: () => ({ on: () => {}, off: () => {}, emit: () => {} }) }));
vi.mock('../../atlas/probe', () => ({ installProbe: () => () => {} }));
vi.mock('../../atlas/renderer', () => ({
  AtlasRenderer: class {
    camera = { x: 0, y: 0, zoom: 1 }; viewport = { width: 1, height: 1 }; scene: unknown = null; style = {}; planetFiles = new Set();
    setViewport() {}
    setScene(s: { stars: unknown[] }) { this.scene = s; calls.push('setScene'); }
    clearScene() { this.scene = null; calls.push('clearScene'); }
    setColours() {} setLinks() {} setImpact() {} setCamera() {} flyTo() {} destroy() {}
  },
}));

const map = (id: string, status: string) => ({
  id, status, source: { kind: 'path', path: `/repos/${id}` }, atlasFile: `/atlas/${id}.db`, builtFrom: { commit: 'abc1234' },
  summary: { files: 1, symbols: 0, connections: 0 }, cycles: [], hotspots: [], hiddenCoupling: [], singleAuthor: [],
});
const payload = (id: string) => ({
  mapId: id, builtFrom: { commit: 'abc1234' }, files: [], systems: [], symbols: [], edges: [],
  unresolvedEdges: 0, cycles: [], hotspots: [], coupling: [],
});
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  cleanup();
  calls.length = 0;
  window.location.hash = '';
  localStorage.clear();
  vi.resetModules();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const p = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost').pathname;
    if (p.endsWith('/api/atlas')) return json([map('a', 'ready'), map('busy', 'mapping'), map('broken', 'ready')]);
    if (p.endsWith('/api/atlas/a/starmap')) return json(payload('a'));
    if (p.endsWith('/api/atlas/broken/starmap')) return json({ error: 'the atlas file is missing' }, 409);
    return json([]);
  }));
});

describe('the panel clears the renderer when there is no starmap', () => {
  for (const target of ['gone', 'busy', 'broken']) {
    it(`after a drawn map, switching to "${target}" clears the canvas`, async () => {
      window.location.hash = '#atlas/a';
      const { AtlasPanel } = await import('../AtlasPanel');
      render(<AtlasPanel />);
      await waitFor(() => expect(calls).toContain('setScene'), { timeout: 5000 });
      calls.length = 0;
      act(() => { window.location.hash = `#atlas/${target}`; window.dispatchEvent(new HashChangeEvent('hashchange')); });
      await waitFor(() => expect(calls).toContain('clearScene'));
      expect(calls).not.toContain('setScene');
    });
  }
});
