import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act, renderHook } from '@testing-library/react';
import type { AtlasImpact, StarmapPayload } from '@neoncore/client';
import { buildScene } from '../../atlas/scene';

const { impactAtlas } = vi.hoisted(() => ({ impactAtlas: vi.fn() }));
vi.mock('../../lib/api', () => ({ api: { impactAtlas } }));
const { ImpactPanel } = await import('../atlas/ImpactPanel');
const { AtlasInspector } = await import('../AtlasInspector');
const { useImpact } = await import('../../atlas/useImpact');

/**
 * T10 — impact in the Atlas (docs/codeatlas-impact/plan.md; the locked contract in
 * acceptance/codeatlas-impact/helpers.ts):
 *   panel      data-testid="atlas-impact": the score and band; one [data-factor] per breakdown entry;
 *              one [data-also-check] per also-check file; one [data-retest][data-why] per retest file —
 *              SET-BASED over the result; clicking an also-check or retest file selects its star
 *   inspector  a selected file or symbol has a button "Impact" asking for ITS impact; a folder has none
 *   hook       useImpact asks the server, keeps the latest answer, and a malformed reply is an error,
 *              never a crash; a new map clears it
 */
const RESULT: AtlasImpact = {
  map: { id: 'm1', madeAt: '2026-11-28T00:00:00.000Z', commit: 'abc' },
  changed: ['src/c.ts#c'],
  affected: [{ id: 'src/b.ts#b', distance: 1, path: ['src/c.ts#c', 'src/b.ts#b'] }, { id: 'src/a.ts#a', distance: 2, path: ['src/c.ts#c', 'src/b.ts#b', 'src/a.ts#a'] }],
  alsoCheck: [{ file: 'src/notes.ts', together: 4 }, { file: 'test/hist.test.ts', together: 4 }],
  risk: {
    score: 40, band: 'Medium', coverage: 'known', summary: 'Medium risk (40/100): 100% of the changed lines never ran; coverage read.',
    breakdown: [
      { factor: 'fanIn', points: 5, detail: '1 direct dependent' }, { factor: 'blastRadius', points: 4, detail: '2 affected symbols' },
      { factor: 'complexity', points: 2, detail: 'complexity 1' }, { factor: 'churn', points: 12, detail: '4 commits' },
      { factor: 'authors', points: 0, detail: '1 author' }, { factor: 'coverage', points: 15, detail: '100% of the changed lines never ran' },
    ],
  },
  retest: [{ file: 'test/a.test.ts', why: 'graph' }, { file: 'test/hist.test.ts', why: 'history' }, { file: 'test/both.test.ts', why: 'both' }],
  warnings: [],
};

beforeEach(() => { cleanup(); impactAtlas.mockReset(); });

describe('ImpactPanel', () => {
  it('shows the score, the band, every factor, every also-check file and every retest file with its reason', () => {
    render(<ImpactPanel result={RESULT} onSelect={() => {}} onClose={() => {}} />);
    const panel = screen.getByTestId('atlas-impact');
    expect(panel.textContent).toContain('40');
    expect(panel.textContent).toContain('Medium');
    for (const b of RESULT.risk.breakdown) expect(panel.querySelectorAll(`[data-factor="${b.factor}"]`)).toHaveLength(1);
    for (const a of RESULT.alsoCheck) expect(panel.querySelectorAll(`[data-also-check="${a.file}"]`)).toHaveLength(1);
    for (const r of RESULT.retest) expect(panel.querySelectorAll(`[data-retest="${r.file}"][data-why="${r.why}"]`)).toHaveLength(1);
    expect(panel.textContent).toContain('2 affected');
  });

  it('every listed file selects its star', () => {
    const onSelect = vi.fn();
    render(<ImpactPanel result={RESULT} onSelect={onSelect} onClose={() => {}} />);
    const panel = screen.getByTestId('atlas-impact');
    const files = [...RESULT.alsoCheck.map((a) => `[data-also-check="${a.file}"]`), ...RESULT.retest.map((r) => `[data-retest="${r.file}"]`)];
    for (const sel of files) {
      fireEvent.click(panel.querySelector(sel)!);
      expect(onSelect).toHaveBeenLastCalledWith(panel.querySelector(sel)!.getAttribute(sel.startsWith('[data-also') ? 'data-also-check' : 'data-retest'));
    }
    expect(onSelect).toHaveBeenCalledTimes(files.length);
  });

  it('repo text is shown as text, never as markup', () => {
    const hostile = { ...RESULT, retest: [{ file: 'test/<img src=x onerror=alert(1)>.test.ts', why: 'graph' as const }] };
    render(<ImpactPanel result={hostile} onSelect={() => {}} onClose={() => {}} />);
    expect(document.querySelector('img')).toBeNull();
  });
});

describe('AtlasInspector — Impact', () => {
  const file = (path: string) => ({ path, language: 'ts', loc: 10, complexity: 1, commits: 1, authors: 1, mainAuthor: null, mainAuthorShare: 0, firstSeen: null, lastChanged: null, fanIn: 0, fanOut: 0, x: 0, y: 0, r: 2 });
  const payload = {
    mapId: 'm1', builtFrom: { commit: 'abc' }, files: [file('src/c.ts')], systems: [{ path: 'src', parent: null, x: 0, y: 0, r: 10 }],
    symbols: [{ id: 'src/c.ts#c', file: 'src/c.ts', name: 'c', kind: 'function', line: 1, loc: 3, complexity: 1 }],
    edges: [], unresolvedEdges: 0, cycles: [], hotspots: [], coupling: [],
  } as unknown as StarmapPayload;
  const scene = buildScene(payload);

  for (const [kind, id, want] of [['a symbol', 'src/c.ts#c', { symbol: 'src/c.ts#c' }], ['a file', 'src/c.ts', { file: 'src/c.ts' }]] as const) {
    it(`${kind}: Impact asks for its impact`, () => {
      const onImpact = vi.fn();
      render(<AtlasInspector scene={scene} selected={id} onSelect={() => {}} onClose={() => {}} onImpact={onImpact} />);
      fireEvent.click(screen.getByRole('complementary', { name: 'Inspector' }).querySelector('button[data-testid="inspector-impact"]')!);
      expect(screen.getByRole('button', { name: /^impact$/i })).toBeTruthy();
      expect(onImpact).toHaveBeenCalledWith(want);
    });
  }
  it('a folder has no Impact button', () => {
    render(<AtlasInspector scene={scene} selected="src" onSelect={() => {}} onClose={() => {}} onImpact={() => {}} />);
    expect(screen.queryByRole('button', { name: /^impact$/i })).toBeNull();
  });
});

describe('useImpact', () => {
  it('asks the server, keeps the answer, clears on a new map; a malformed reply is an error', async () => {
    impactAtlas.mockResolvedValueOnce(RESULT).mockResolvedValueOnce({ nope: true });
    const { result, rerender } = renderHook(({ id }) => useImpact(id), { initialProps: { id: 'm1' as string | null } });
    await act(async () => { await result.current.ask({ symbol: 'src/c.ts#c' }); });
    expect(impactAtlas).toHaveBeenCalledWith('m1', { symbol: 'src/c.ts#c' });
    expect(result.current.result).toEqual(RESULT);
    await act(async () => { await result.current.ask({ file: 'src/c.ts' }); });
    expect(result.current.result).toBeNull();
    expect(result.current.error).toMatch(/could not read/i);
    await act(async () => { await result.current.ask({ symbol: 'src/c.ts#c' }).catch(() => {}); });
    rerender({ id: 'm2' });
    expect(result.current.result).toBeNull();
  });
});
