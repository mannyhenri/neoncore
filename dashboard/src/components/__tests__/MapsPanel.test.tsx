/**
 * The Maps panel beyond the locked AC-10 contract (docs/codeatlas-map/plan.md step 20):
 *   add      EVERY source kind sends its own body: Folder {path}, Machine {machineId, path}, Git URL {gitUrl}
 *   refusal  a server 400 shows its reason and adds nothing
 *   failed   a failed map shows why (e.g. "machine offline")
 *   mapping  a map still mapping is polled until it is ready, then its lists appear
 *   empty    no maps yet says so
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor, screen, cleanup, act } from '@testing-library/react';

let socketHandlers: Record<string, (data: unknown, origin: string) => void> = {};
vi.mock('../../hooks/useSocket', () => ({ useSocket: (h: Record<string, (data: unknown, origin: string) => void>) => { socketHandlers = h ?? {}; return { on: () => {}, off: () => {}, emit: () => {} }; } }));

const MACHINES = [{ id: 'm1', hostname: 'studio', platform: 'darwin', arch: 'arm64', status: 'online', lastSeen: '', repos: [{ path: '/r/one', name: 'one' }, { path: '/r/two', name: 'two' }] }];
type Call = { method: string; path: string; body: unknown };
let calls: Call[] = [];
let maps: Record<string, unknown>[] = [];
let postStatus = 202;
let onGet: ((id: string) => Record<string, unknown>) | null = null;

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
async function fakeFetch(input: RequestInfo | URL, init?: RequestInit) {
  const url = new URL(String(input), 'http://localhost');
  const method = (init?.method ?? 'GET').toUpperCase();
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  calls.push({ method, path: url.pathname, body });
  if (url.pathname.endsWith('/api/machines')) return json(MACHINES);
  if (url.pathname.endsWith('/api/atlas') && method === 'GET') return json(maps);
  if (url.pathname.endsWith('/api/atlas') && method === 'POST') {
    if (postStatus >= 400) return json({ error: 'the folder path must be absolute: relative/dir' }, postStatus);
    const m = { id: `new${calls.length}`, status: 'mapping', source: body.gitUrl ? { kind: 'git', gitUrl: body.gitUrl } : body.machineId ? { kind: 'machine', ...body } : { kind: 'path', path: body.path }, atlasFile: '/a.db' };
    maps = [...maps, m];
    return json(m, postStatus);
  }
  const one = url.pathname.match(/\/api\/atlas\/([^/]+)$/);
  if (one && method === 'GET' && onGet) return json(onGet(one[1]));
  return json([]);
}

beforeEach(() => {
  cleanup(); calls = []; maps = []; postStatus = 202; onGet = null;
  vi.resetModules();
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
  vi.stubGlobal('confirm', () => true);
});
afterEach(() => { vi.useRealTimers(); });

async function panel() {
  const { MapsPanel } = await import('../MapsPanel');
  render(<MapsPanel pollMs={20} />);
  await waitFor(() => expect(calls.some((c) => c.method === 'GET' && c.path.endsWith('/api/atlas'))).toBe(true));
}
const posted = () => calls.filter((c) => c.method === 'POST' && c.path.endsWith('/api/atlas')).map((c) => c.body);

describe('Maps panel', () => {
  it('says there are no maps yet', async () => {
    await panel();
    await waitFor(() => expect(screen.queryAllByText(/no maps yet/i).length).toBeGreaterThan(0));
  });

  const KINDS: { kind: string; fill: () => Promise<void>; body: unknown }[] = [
    { kind: 'Folder', fill: async () => { fireEvent.change(screen.getByLabelText(/folder path/i), { target: { value: '/Users/me/code/app' } }); }, body: { path: '/Users/me/code/app' } },
    {
      kind: 'Machine',
      fill: async () => {
        await waitFor(() => expect(screen.getByLabelText(/^repo$/i)).toBeTruthy());
        fireEvent.change(screen.getByLabelText(/^repo$/i), { target: { value: '/r/two' } });
      },
      body: { machineId: 'm1', path: '/r/two' },
    },
    { kind: 'Git URL', fill: async () => { fireEvent.change(screen.getByLabelText(/git url/i, { selector: 'input' }), { target: { value: 'https://github.com/me/app.git' } }); }, body: { gitUrl: 'https://github.com/me/app.git' } },
  ];
  for (const k of KINDS) {
    it(`${k.kind}: sends ${JSON.stringify(k.body)}`, async () => {
      await panel();
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${k.kind}$`, 'i') }));
      await k.fill();
      fireEvent.click(screen.getByRole('button', { name: /^map it$/i }));
      await waitFor(() => expect(posted()).toEqual([k.body]));
    });
  }

  it('a refusal shows the server\'s reason', async () => {
    postStatus = 400;
    await panel();
    fireEvent.change(screen.getByLabelText(/folder path/i), { target: { value: 'relative/dir' } });
    fireEvent.click(screen.getByRole('button', { name: /^map it$/i }));
    await waitFor(() => expect(screen.queryAllByText(/must be absolute/).length).toBeGreaterThan(0));
  });

  it('a failed map shows why', async () => {
    maps = [{ id: 'f1', status: 'failed', error: 'machine offline: its runner is not connected', source: { kind: 'machine', machineId: 'm9', path: '/r/x' }, atlasFile: '/f.db' }];
    await panel();
    await waitFor(() => expect(screen.queryAllByText(/machine offline: its runner is not connected/).length).toBeGreaterThan(0));
    expect(screen.queryAllByText(/failed/i).length).toBeGreaterThan(0);
  });

  it("a map's warnings are shown on its card", async () => {
    maps = [{ id: 'w1', status: 'ready', source: { kind: 'path', path: '/r/w' }, atlasFile: '/w.db', summary: { files: 1, symbols: 0, connections: 0 }, cycles: [], hotspots: [], hiddenCoupling: [], singleAuthor: [],
      warnings: ['shallow clone: history is incomplete — churn, coupling, ownership and age only cover the commits that were fetched'] }];
    onGet = () => maps[0];
    await panel();
    await waitFor(() => expect(screen.queryAllByText(/shallow clone: history is incomplete/).length).toBeGreaterThan(0));
  });

  it('Remove shows it is working and cannot be pressed twice while its request runs', async () => {
    maps = [{ id: 'r1', status: 'ready', source: { kind: 'path', path: '/r/rm' }, atlasFile: '/r.db', summary: { files: 1, symbols: 0, connections: 0 }, cycles: [], hotspots: [], hiddenCoupling: [], singleAuthor: [] }];
    onGet = () => maps[0];
    let release: () => void = () => {};
    const base = fakeFetch;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? 'GET').toUpperCase() === 'DELETE') { calls.push({ method: 'DELETE', path: new URL(String(input), 'http://localhost').pathname, body: null }); return new Promise<Response>((res) => { release = () => res(new Response(null, { status: 204 })); }); }
      return base(input, init);
    }));
    await panel();
    await waitFor(() => expect(screen.getByRole('button', { name: /^remove$/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /^remove$/i }));
    const busy = await screen.findByRole('button', { name: /removing/i });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(busy);
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
    release();
    await waitFor(() => expect(screen.queryAllByText(/\/r\/rm/).length).toBe(0));
  });

  it('a map update pushed over the socket is shown at once; a removal takes the card away', async () => {
    maps = [{ id: 's1', status: 'mapping', source: { kind: 'path', path: '/r/pushed' }, atlasFile: '/s.db' }];
    const { MapsPanel } = await import('../MapsPanel');
    render(<MapsPanel pollMs={600_000} />); // polling far away: only the socket can update it
    await waitFor(() => expect(screen.queryAllByText(/\/r\/pushed/).length).toBeGreaterThan(0));
    act(() => socketHandlers.onAtlasMapUpdated?.({ ...maps[0], status: 'ready', summary: { files: 2, symbols: 3, connections: 4 }, cycles: [], hotspots: [{ file: 'src/pushed-hot.ts', score: 7 }], hiddenCoupling: [], singleAuthor: [] }, ''));
    await waitFor(() => expect(screen.queryAllByText(/pushed-hot\.ts/).length).toBeGreaterThan(0));
    act(() => socketHandlers.onAtlasMapUpdated?.({ id: 's1', removed: true }, ''));
    await waitFor(() => expect(screen.queryAllByText(/\/r\/pushed/).length).toBe(0));
  });

  it('a map still mapping is polled until ready, then shows its lists', async () => {
    let n = 0;
    const mapping = { id: 'p1', status: 'mapping', source: { kind: 'path', path: '/r/slow' }, atlasFile: '/p.db' };
    maps = [mapping];
    onGet = () => (++n < 3 ? mapping : { ...mapping, status: 'ready', summary: { files: 3, symbols: 5, connections: 8 }, cycles: [], hotspots: [{ file: 'src/polled-hot.ts', score: 4 }], hiddenCoupling: [], singleAuthor: [] });
    await panel();
    await waitFor(() => expect(screen.queryAllByText(/polled-hot\.ts/).length).toBeGreaterThan(0), { timeout: 3000 });
    expect(calls.filter((c) => c.method === 'GET' && c.path.endsWith('/api/atlas/p1')).length).toBeGreaterThanOrEqual(3);
  });
});
