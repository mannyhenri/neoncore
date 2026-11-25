import { describe, it, expect } from 'vitest';
import { createClient, ApiError, type AtlasMap, type StarmapPayload } from '@neoncore/client';

/**
 * CodeAtlas maps in the shared client (docs/codeatlas-map/plan.md step 19): the five calls the Maps
 * screen and "Map this repo" use, against /api/atlas. SET-BASED: one table row per method — the
 * request it sends (method, path, body) and what it returns — so a method left out fails here.
 */

type Seen = { method: string; url: string; body: unknown };

function recorder(status = 200, reply: unknown = { id: 'm1' }) {
  const seen: Seen[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    seen.push({ method: (init?.method ?? 'GET').toUpperCase(), url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (status === 204) return new Response(null, { status });
    return new Response(JSON.stringify(reply), { status, headers: { 'content-type': 'application/json' } });
  };
  return { seen, client: createClient({ baseUrl: 'http://box:4040', fetchImpl }) };
}

describe('client: CodeAtlas maps', () => {
  const ROWS = [
    { name: 'listMaps', call: (c: ReturnType<typeof createClient>) => c.listMaps(), method: 'GET', url: '/api/atlas', body: undefined },
    { name: 'createMap path', call: (c: ReturnType<typeof createClient>) => c.createMap({ path: '/r/repo' }), method: 'POST', url: '/api/atlas', body: { path: '/r/repo' } },
    { name: 'createMap machine', call: (c: ReturnType<typeof createClient>) => c.createMap({ machineId: 'm1', path: '/r/repo' }), method: 'POST', url: '/api/atlas', body: { machineId: 'm1', path: '/r/repo' } },
    { name: 'createMap git', call: (c: ReturnType<typeof createClient>) => c.createMap({ gitUrl: 'https://h/x.git' }, { wait: true }), method: 'POST', url: '/api/atlas?wait=1', body: { gitUrl: 'https://h/x.git' } },
    { name: 'getMap', call: (c: ReturnType<typeof createClient>) => c.getMap('a 1'), method: 'GET', url: '/api/atlas/a%201', body: undefined },
    { name: 'getMap wait', call: (c: ReturnType<typeof createClient>) => c.getMap('a1', { wait: true }), method: 'GET', url: '/api/atlas/a1?wait=1', body: undefined },
    { name: 'refreshMap', call: (c: ReturnType<typeof createClient>) => c.refreshMap('a1'), method: 'POST', url: '/api/atlas/a1/refresh', body: {} },
    { name: 'removeMap', call: (c: ReturnType<typeof createClient>) => c.removeMap('a1'), method: 'DELETE', url: '/api/atlas/a1', body: undefined },
    { name: 'getStarmap', call: (c: ReturnType<typeof createClient>) => c.getStarmap('a 1'), method: 'GET', url: '/api/atlas/a%201/starmap', body: undefined },
  ];

  it('covers every atlas method of the client', () => {
    const methods = new Set(ROWS.map((r) => r.name.split(' ')[0]));
    expect([...methods].sort()).toEqual(['createMap', 'getMap', 'getStarmap', 'listMaps', 'refreshMap', 'removeMap']);
    const { client } = recorder();
    for (const m of methods) expect(typeof (client as unknown as Record<string, unknown>)[m], m).toBe('function');
  });

  for (const row of ROWS) {
    it(`${row.name} sends ${row.method} ${row.url}`, async () => {
      const { seen, client } = recorder(row.method === 'DELETE' ? 204 : 200, row.name === 'listMaps' ? [] : { id: 'a1' });
      const out = await row.call(client);
      expect(seen).toHaveLength(1);
      expect(seen[0].method).toBe(row.method);
      expect(seen[0].url).toBe(`http://box:4040${row.url}`);
      expect(seen[0].body).toEqual(row.body);
      if (row.method === 'DELETE') expect(out).toBeUndefined();
    });
  }

  it('a map comes back typed; an unknown map is an ApiError with the server reason', async () => {
    const map: AtlasMap = { id: 'a1', status: 'ready', source: { kind: 'git', gitUrl: 'https://h/x.git' }, atlasFile: '/a/a1.db', summary: { files: 1, symbols: 2, connections: 3 } };
    const ok = recorder(200, map);
    expect((await ok.client.getMap('a1')).summary?.files).toBe(1);
    const missing = recorder(404, { error: 'no such map' });
    await expect(missing.client.getMap('nope')).rejects.toBeInstanceOf(ApiError);
    await expect(missing.client.getMap('nope')).rejects.toThrow(/no such map/);
  });

  it('a starmap comes back typed; a map not ready is an ApiError with the server reason (409)', async () => {
    const sm: StarmapPayload = {
      mapId: 'a1', builtFrom: { commit: 'abc' },
      files: [{ path: 'src/a.ts', language: 'ts', loc: 3, complexity: 1, commits: 1, authors: 1, mainAuthor: 'a@t', mainAuthorShare: 1, firstSeen: 1, lastChanged: 2, fanIn: 0, fanOut: 0, x: 1, y: 2, r: 3 }],
      systems: [{ path: 'src', parent: null, x: 0, y: 0, r: 9 }], symbols: [], edges: [], unresolvedEdges: 0, cycles: [], hotspots: [], coupling: [],
    };
    expect((await recorder(200, sm).client.getStarmap('a1')).files[0].mainAuthor).toBe('a@t');
    const busy = recorder(409, { error: 'the map is mapping, not ready' });
    await expect(busy.client.getStarmap('a1')).rejects.toBeInstanceOf(ApiError);
    await expect(busy.client.getStarmap('a1')).rejects.toThrow(/not ready/);
  });
});
