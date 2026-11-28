/**
 * Ask and Concepts in the Atlas (docs/codeatlas-meaning/plan.md T11), with the renderer replaced by
 * a recorder (jsdom has no WebGL) so the highlight and the camera's stops can be read:
 *   ask        the textbox named Ask sends {question} on Enter; an answered reply shows at once —
 *              its text and one [data-citation] per citation, in order; a pending reply is followed
 *              until it is answered; "Not enough evidence" with no text when nothing is cited; only
 *              the latest answer is shown
 *   light+fly  an answer lights its cited files' stars (a symbol lights its file) and the camera
 *              stops on each in citation order; a citation click selects it
 *   concepts   a "Concepts" tab lists [data-concept] with their links; picking one lights its
 *              linked stars and flies the camera through them in link order; none → says so
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent, within } from '@testing-library/react';
import type { MeaningState, StarmapPayload, AtlasAsk } from '@neoncore/client';

const rec = { highlighted: [] as string[][], flights: [] as { x: number; y: number }[] };
vi.mock('../../hooks/useSocket', () => ({ useSocket: () => ({ on: () => {}, off: () => {}, emit: () => {} }) }));
vi.mock('../../atlas/probe', () => ({ installProbe: () => () => {} }));
vi.mock('../../atlas/renderer', () => ({
  PLANET_ZOOM: 14,
  AtlasRenderer: class {
    camera = { x: 0, y: 0, zoom: 1 }; viewport = { width: 800, height: 600 }; scene: unknown = null; style = {}; planetFiles = new Set();
    setViewport() {} setScene(s: unknown) { this.scene = s; } clearScene() { this.scene = null; } setColours() {} setCamera() {} destroy() {}
    setLinks(o: { highlighted: string[] }) { rec.highlighted.push([...o.highlighted]); }
    setImpact() {}
    flyTo(c: { x: number; y: number }) { rec.flights.push({ x: c.x, y: c.y }); this.camera = { ...this.camera, ...c }; }
  },
}));

const file = (path: string, x: number) => ({ path, language: 'ts', loc: 10, complexity: 1, commits: 1, authors: 1, mainAuthor: null, mainAuthorShare: 0, firstSeen: null, lastChanged: null, fanIn: 0, fanOut: 0, x, y: 0, r: 2 });
const payload = {
  mapId: 'm1', builtFrom: { commit: 'abc' }, files: [file('src/a.ts', 0), file('lib/b.ts', 100), file('src/c.ts', 50)],
  systems: [{ path: 'src', parent: null, x: 25, y: 0, r: 60 }, { path: 'lib', parent: null, x: 100, y: 0, r: 10 }],
  symbols: [{ id: 'src/a.ts#foo', file: 'src/a.ts', name: 'foo', kind: 'function', line: 1, loc: 3, complexity: 1 }],
  edges: [], unresolvedEdges: 0, cycles: [], hotspots: [], coupling: [],
} as unknown as StarmapPayload;
const meaning: MeaningState = { mapId: 'm1', summaries: [], stale: 0, staleItems: [], concepts: [
  { name: 'Invoice', meaning: 'Totalling an invoice.', links: ['lib/b.ts', 'src/a.ts'] },
  { name: 'Billing', meaning: 'Charging.', links: ['src/c.ts'] },
] };
const ask = (over: Partial<AtlasAsk>): AtlasAsk => ({ id: 'q1', mapId: 'm1', question: 'Q', status: 'answered', evidence: 'cited', text: 'foo is in a; totals in b.', citations: ['src/a.ts#foo', 'lib/b.ts'], dropped: [], summariesMissing: false, ...over });
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

function serve(answers: Record<string, { post: AtlasAsk; get?: AtlasAsk }>, concepts = meaning) {
  const posted: unknown[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const p = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost').pathname;
    const method = (init?.method ?? 'GET').toUpperCase();
    if (p.endsWith('/api/atlas') && method === 'GET') return json([{ id: 'm1', status: 'ready', source: { kind: 'path', path: '/r/m1' }, atlasFile: '/a/m1.db' }]);
    if (p.endsWith('/api/atlas/m1/starmap')) return json(payload);
    if (p.endsWith('/api/atlas/m1/meaning')) return json(concepts);
    if (p.endsWith('/api/atlas/m1/ask') && method === 'POST') {
      const body = JSON.parse(String(init!.body)); posted.push(body);
      const a = answers[body.question]; return a ? json(a.post, 202) : json({ error: 'no' }, 500);
    }
    const g = p.match(/\/api\/atlas\/m1\/ask\/([^/]+)$/);
    if (g) { const a = Object.values(answers).find((x) => x.post.id === g[1]); return json(a?.get ?? a?.post); }
    return json({ error: 'not found' }, 404);
  }));
  return posted;
}
async function open() {
  window.location.hash = '#atlas/m1';
  const { AtlasPanel } = await import('../AtlasPanel');
  render(<AtlasPanel />);
  return screen.findByRole('textbox', { name: /ask/i }, { timeout: 5000 });
}
const send = (box: HTMLElement, q: string) => { fireEvent.change(box, { target: { value: q } }); fireEvent.keyDown(box, { key: 'Enter' }); };
const citations = () => [...screen.getByTestId('atlas-ask-answer').querySelectorAll('[data-citation]')].map((e) => e.getAttribute('data-citation'));
const lastHighlight = () => [...(rec.highlighted.at(-1) ?? [])].sort();
const xOf = (id: string) => payload.files.find((f) => f.path === id)!.x;

beforeEach(() => { cleanup(); vi.resetModules(); window.location.hash = ''; localStorage.clear(); rec.highlighted = []; rec.flights = []; });

describe('Ask', () => {
  it('sends the question; shows the text and its citations in order; lights and flies through them', async () => {
    const posted = serve({ 'Where is foo?': { post: ask({}) } });
    const box = await open();
    send(box, 'Where is foo?');
    await waitFor(() => expect(citations()).toEqual(['src/a.ts#foo', 'lib/b.ts']));
    expect(posted).toEqual([{ question: 'Where is foo?' }]);
    expect(screen.getByTestId('atlas-ask-answer').textContent).toContain('foo is in a; totals in b.');
    await waitFor(() => expect(lastHighlight()).toEqual(['lib/b.ts', 'src/a.ts']));
    await waitFor(() => expect(rec.flights.map((c) => c.x)).toEqual([xOf('src/a.ts'), xOf('lib/b.ts')]), { timeout: 5000 });
    fireEvent.click(screen.getByTestId('atlas-ask-answer').querySelector('[data-citation="lib/b.ts"]')!);
    const inspector = await screen.findByRole('complementary', { name: 'Inspector' });
    expect(inspector.textContent).toContain('lib/b.ts');
  });

  it('follows a pending answer; "Not enough evidence" with no text; only the latest is shown', async () => {
    serve({
      first: { post: ask({ id: 'q1', status: 'pending', evidence: null, text: null, citations: [] }), get: ask({ id: 'q1', text: 'The first answer.', citations: ['src/c.ts'] }) },
      second: { post: ask({ id: 'q2', evidence: 'insufficient', text: null, citations: [], dropped: ['src/moon.ts'] }) },
    });
    const box = await open();
    send(box, 'first');
    await waitFor(() => expect(screen.getByTestId('atlas-ask-answer').textContent).toContain('The first answer.'), { timeout: 6000 });
    send(box, 'second');
    await waitFor(() => expect(screen.getByTestId('atlas-ask-answer').textContent).toMatch(/not enough evidence/i));
    expect(screen.getByTestId('atlas-ask-answer').textContent).not.toContain('The first answer.');
    expect(screen.getByTestId('atlas-ask-answer').textContent).not.toContain('src/moon.ts');
    expect(citations()).toEqual([]);
  });
});

describe('Concepts', () => {
  it('lists the concepts with their links; picking one lights its stars and flies through them in order', async () => {
    serve({});
    await open();
    fireEvent.click(screen.getByRole('tab', { name: /concepts/i }));
    const invoice = await screen.findByTestId('concept-Invoice');
    expect(invoice.getAttribute('data-concept')).toBe('Invoice');
    expect(invoice.textContent).toContain('Totalling an invoice.');
    expect(within(invoice).getAllByText(/lib\/b\.ts|src\/a\.ts/).length).toBeGreaterThanOrEqual(2);
    fireEvent.click(invoice);
    await waitFor(() => expect(lastHighlight()).toEqual(['lib/b.ts', 'src/a.ts']));
    await waitFor(() => expect(rec.flights.map((c) => c.x)).toEqual([xOf('lib/b.ts'), xOf('src/a.ts')]), { timeout: 5000 });
  });

  it('with no concepts says so', async () => {
    serve({}, { ...meaning, concepts: [] });
    await open();
    fireEvent.click(screen.getByRole('tab', { name: /concepts/i }));
    expect(await screen.findByText(/no concepts yet/i)).toBeTruthy();
  });
});

describe('a meaning reply the Atlas cannot read', () => {
  it('shows no meaning and never breaks the Atlas — for every malformed shape', async () => {
    for (const bad of [[], {}, 'text', { summaries: null, concepts: [], stale: 0 }, { summaries: [], concepts: 'x', stale: 0 }, null]) {
      cleanup(); vi.resetModules();
      serve({}, bad as unknown as MeaningState);
      await open();
      expect(screen.queryByTestId('atlas-stale'), JSON.stringify(bad)).toBeNull();
      fireEvent.click(screen.getByRole('tab', { name: /concepts/i }));
      expect(await screen.findByText(/no concepts yet/i), JSON.stringify(bad)).toBeTruthy();
    }
  });
});
