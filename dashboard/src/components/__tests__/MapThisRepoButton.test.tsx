/**
 * "Map this repo" (docs/codeatlas-map/plan.md step 21) — on each repo in the Projects workspace.
 *   open     a folder map of the same path exists (trailing slash or not) → its #map/<id> link, no new map
 *   create   none → POST {path}, then that map's link
 *   only     a machine or git-URL map of the same path is not this folder's map
 *   refusal  the server's reason is shown and the link does not move
 *   link     #map/<id> round-trips; the Maps panel focuses that map; App switches to Maps for it
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, waitFor, screen, cleanup } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../hooks/useSocket', () => ({ useSocket: () => ({ on: () => {}, off: () => {}, emit: () => {} }) }));

type Call = { method: string; path: string; body: unknown };
let calls: Call[] = [];
let maps: Record<string, unknown>[] = [];
let postFails = false;
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
async function fakeFetch(input: RequestInfo | URL, init?: RequestInit) {
  const url = new URL(String(input), 'http://localhost');
  const method = (init?.method ?? 'GET').toUpperCase();
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  calls.push({ method, path: url.pathname, body });
  if (url.pathname.endsWith('/api/atlas') && method === 'GET') return json(maps);
  if (url.pathname.endsWith('/api/atlas') && method === 'POST') return postFails ? json({ error: 'the folder does not exist' }, 400) : json({ id: 'made1', status: 'mapping', source: { kind: 'path', path: body.path }, atlasFile: '/x.db' }, 202);
  if (url.pathname.endsWith('/api/machines')) return json([]);
  const one = url.pathname.match(/\/api\/atlas\/([^/]+)$/);
  if (one) return json(maps.find((m) => m.id === one[1]) ?? {});
  return json([]);
}
const posts = () => calls.filter((c) => c.method === 'POST' && c.path.endsWith('/api/atlas'));

beforeEach(() => {
  cleanup(); calls = []; maps = []; postFails = false;
  window.location.hash = '';
  vi.resetModules();
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
});

async function button(repoPath: string) {
  const { MapThisRepoButton } = await import('../MapThisRepoButton');
  render(<MapThisRepoButton repoPath={repoPath} />);
  fireEvent.click(await screen.findByRole('button', { name: /map this repo/i }));
}

describe('Map this repo', () => {
  it('opens the existing folder map (trailing slash ignored) without creating one', async () => {
    maps = [{ id: 'have1', status: 'ready', source: { kind: 'path', path: '/r/app' }, atlasFile: '/a.db' }];
    await button('/r/app/');
    await waitFor(() => expect(window.location.hash).toBe('#map/have1'));
    expect(posts()).toEqual([]);
  });

  it('creates the map when there is none, then opens it', async () => {
    await button('/r/new-app');
    await waitFor(() => expect(window.location.hash).toBe('#map/made1'));
    expect(posts().map((c) => c.body)).toEqual([{ path: '/r/new-app' }]);
  });

  it('a machine or git-URL map of the same path is not this folder\'s map', async () => {
    maps = [
      { id: 'far', status: 'ready', source: { kind: 'machine', machineId: 'm1', path: '/r/app' }, atlasFile: '/f.db' },
      { id: 'url', status: 'ready', source: { kind: 'git', gitUrl: '/r/app' }, atlasFile: '/g.db' },
    ];
    await button('/r/app');
    await waitFor(() => expect(posts().map((c) => c.body)).toEqual([{ path: '/r/app' }]));
  });

  it('a refusal shows the reason and the link does not move', async () => {
    postFails = true;
    await button('/r/missing');
    await waitFor(() => expect(screen.queryAllByText(/the folder does not exist/).length).toBeGreaterThan(0));
    expect(window.location.hash).toBe('');
  });
});

describe('the #map link', () => {
  it('round-trips an id; other hashes are not map links', async () => {
    const { mapHash, mapIdFromHash } = await import('../../lib/mapLink');
    for (const id of ['a1', 'x y', '0a7c-uuid']) expect(mapIdFromHash(mapHash(id))).toBe(id);
    for (const h of ['', '#', '#map/', '#project/p1', 'map/a1']) expect(mapIdFromHash(h)).toBeNull();
  });

  it('the Maps panel focuses the map the link names', async () => {
    maps = [
      { id: 'm-a', status: 'failed', error: 'x', source: { kind: 'path', path: '/r/a' }, atlasFile: '/a.db' },
      { id: 'm-b', status: 'failed', error: 'y', source: { kind: 'path', path: '/r/b' }, atlasFile: '/b.db' },
    ];
    window.location.hash = '#map/m-b';
    const { MapsPanel } = await import('../MapsPanel');
    const { container } = render(<MapsPanel />);
    await waitFor(() => expect(container.querySelector('[data-map-id="m-b"]')?.getAttribute('data-focused')).toBe('true'));
    expect(container.querySelector('[data-map-id="m-a"]')?.getAttribute('data-focused')).toBe('false');
  });

  it('App switches to Maps for a #map link, on load and on hashchange', () => {
    const app = fs.readFileSync(path.resolve(__dirname, '..', '..', 'App.tsx'), 'utf8');
    expect(app).toMatch(/mapIdFromHash\(window\.location\.hash\)[^\n]*'maps'/);
    expect(app).toMatch(/if \(mapIdFromHash\(window\.location\.hash\)\) setActiveView\('maps'\)/);
  });
});
