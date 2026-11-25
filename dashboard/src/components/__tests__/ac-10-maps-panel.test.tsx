/**
 * AC-10 (CodeAtlas 1, docs/codeatlas-map) — the dashboard's Maps panel.
 *
 * CONTRACT (locked):
 *   dashboard/src/components/MapsPanel.tsx          exports MapsPanel (no required props)
 *   dashboard/src/components/MapThisRepoButton.tsx  exports MapThisRepoButton({ repoPath })
 *   Both talk to the server's /api/atlas and /api/machines (acceptance/codeatlas-map/helpers.ts
 *   describes the map shape); the app shows MapsPanel from its navigation, and the Projects
 *   workspace puts a MapThisRepoButton on each repo.
 *
 * The server is a recorded fetch: whichever client call the panel uses, the requests are seen.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, waitFor, screen, cleanup } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../hooks/useSocket', () => ({ useSocket: () => ({ on: () => {}, off: () => {}, emit: () => {} }) }));

const READY_MAP = {
  id: 'a1',
  status: 'ready',
  source: { kind: 'path', path: '/fixtures/ts' },
  atlasFile: '/atlas/a1.db',
  builtFrom: { commit: 'abc1234' },
  summary: { files: 17, symbols: 42, connections: 63 },
  cycles: [['src/cyc-alpha.ts', 'src/cyc-beta.ts']],
  hotspots: [{ file: 'src/engine-hot.ts', score: 9.5 }, { file: 'src/minor-warm.ts', score: 2.1 }],
  hiddenCoupling: [{ a: 'src/left-twin.ts', b: 'src/right-twin.ts', support: 8 }],
  singleAuthor: ['src/lonely-one.ts'],
};
const MACHINES = [
  { id: 'm1', hostname: 'studio-online', platform: 'darwin', arch: 'arm64', status: 'online', lastSeen: '', repos: [{ path: '/r/exposed-repo', name: 'exposed-repo' }] },
  { id: 'm2', hostname: 'laptop-offline', platform: 'darwin', arch: 'arm64', status: 'offline', lastSeen: '', repos: [{ path: '/r/away-repo', name: 'away-repo' }] },
];

type Call = { method: string; path: string; body: unknown };
let calls: Call[] = [];
let maps: unknown[] = [];

function json(data: unknown, status = 200) {
  return new Response(data === null ? null : JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}
async function fakeFetch(input: RequestInfo | URL, init?: RequestInit) {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost');
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  let body: unknown = null;
  try { body = init?.body ? JSON.parse(String(init.body)) : null; } catch { body = init?.body; }
  calls.push({ method, path: url.pathname, body });
  const p = url.pathname;
  if (p.endsWith('/api/machines')) return json(MACHINES);
  if (p.endsWith('/api/atlas') && method === 'GET') return json(maps);
  if (p.endsWith('/api/atlas') && method === 'POST') return json({ ...READY_MAP, id: 'new1', source: { kind: 'path', path: (body as { path?: string })?.path } }, 201);
  const one = p.match(/\/api\/atlas\/([^/]+)(\/refresh)?$/);
  if (one && method === 'DELETE') return new Response(null, { status: 204 });
  if (one && one[2]) return json(READY_MAP);
  if (one) return json((maps as { id: string }[]).find((m) => m.id === one[1]) ?? READY_MAP);
  return json([]);
}

beforeEach(() => {
  cleanup();
  calls = [];
  maps = [READY_MAP];
  vi.resetModules();
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
  vi.stubGlobal('confirm', () => true);
});

const text = (re: RegExp) => screen.queryAllByText(re).length > 0;

describe('AC-10: the Maps panel', () => {
  it('shows a ready map: status, counts, cycle, hotspots in order, hidden coupling, single-author file', async () => {
    const { MapsPanel } = await import('../MapsPanel');
    render(<MapsPanel />);
    await waitFor(() => expect(text(/engine-hot\.ts/)).toBe(true));
    expect(text(/ready/i)).toBe(true);
    for (const n of [/\b17\b/, /\b42\b/, /\b63\b/]) expect(text(n), String(n)).toBe(true);
    for (const f of [/cyc-alpha\.ts/, /cyc-beta\.ts/, /left-twin\.ts/, /right-twin\.ts/, /lonely-one\.ts/, /minor-warm\.ts/]) expect(text(f), String(f)).toBe(true);
    const hot = screen.getAllByText(/engine-hot\.ts/)[0];
    const warm = screen.getAllByText(/minor-warm\.ts/)[0];
    expect(hot.compareDocumentPosition(warm) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('Refresh and Remove call /api/atlas refresh and remove', async () => {
    const { MapsPanel } = await import('../MapsPanel');
    render(<MapsPanel />);
    await waitFor(() => expect(text(/engine-hot\.ts/)).toBe(true));

    fireEvent.click(screen.getAllByRole('button', { name: /refresh/i })[0]);
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/api/atlas/a1/refresh'))).toBe(true));

    fireEvent.click(screen.getAllByRole('button', { name: /remove/i })[0]);
    for (let i = 0; i < 2 && !calls.some((c) => c.method === 'DELETE'); i++) {
      await new Promise((r) => setTimeout(r, 0));
      const confirmBtn = screen.queryAllByRole('button', { name: /^(yes|confirm|remove|delete)/i }).at(-1);
      if (confirmBtn && !calls.some((c) => c.method === 'DELETE')) fireEvent.click(confirmBtn);
    }
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.path.endsWith('/api/atlas/a1'))).toBe(true));
  });

  it('the add form offers Folder, Machine (online machines and their repos) and Git URL', async () => {
    const { MapsPanel } = await import('../MapsPanel');
    render(<MapsPanel />);
    await waitFor(() => expect(text(/engine-hot\.ts/)).toBe(true));
    expect(text(/folder/i)).toBe(true);
    expect(text(/git url/i)).toBe(true);

    const machine = screen.getAllByText(/^\s*machine\s*$/i)[0];
    if (machine.tagName === 'OPTION') {
      const select = machine.closest('select')!;
      fireEvent.change(select, { target: { value: (machine as HTMLOptionElement).value } });
    } else {
      fireEvent.click(machine);
    }
    await waitFor(() => expect(text(/studio-online/)).toBe(true));
    await waitFor(() => expect(text(/exposed-repo/)).toBe(true));
    expect(text(/laptop-offline/)).toBe(false);
    expect(text(/away-repo/)).toBe(false);
  });
});

describe('AC-10: Map this repo', () => {
  it('creates the map when the repo has none', async () => {
    maps = [];
    const { MapThisRepoButton } = await import('../MapThisRepoButton');
    render(<MapThisRepoButton repoPath="/r/project-repo" />);
    fireEvent.click(await screen.findByRole('button', { name: /map this repo/i }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/api/atlas') && (c.body as { path?: string })?.path === '/r/project-repo')).toBe(true));
  });

  it('opens the existing map instead of creating a second one', async () => {
    maps = [{ ...READY_MAP, id: 'p1', source: { kind: 'path', path: '/r/project-repo' } }];
    const { MapThisRepoButton } = await import('../MapThisRepoButton');
    render(<MapThisRepoButton repoPath="/r/project-repo" />);
    fireEvent.click(await screen.findByRole('button', { name: /map this repo/i }));
    await waitFor(() => expect(calls.some((c) => c.path.includes('/api/atlas'))).toBe(true));
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/api/atlas'))).toBe(false);
  });

  it('is on each repo in the Projects workspace, and the Maps panel is in the app', () => {
    const src = path.resolve(__dirname, '..', '..');
    const files: string[] = [];
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== '__tests__') walk(p); } else if (/\.tsx$/.test(e.name)) files.push(p); } };
    walk(src);
    const uses = (tag: string, own: string) => files.filter((f) => path.basename(f) !== own && fs.readFileSync(f, 'utf8').includes(`<${tag}`));
    expect(uses('MapThisRepoButton', 'MapThisRepoButton.tsx').some((f) => /Project/.test(path.basename(f)))).toBe(true);
    expect(uses('MapsPanel', 'MapsPanel.tsx').length).toBeGreaterThan(0);
  });
});
