import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act, renderHook } from '@testing-library/react';
import type { AtlasImpact } from '@neoncore/client';
import { ImpactTab } from '../atlas/ImpactTab';
import { useImpactWave, RING_MS, MAX_LIT } from '../../atlas/useImpactWave';

/**
 * T11 — the Impact tab and the shockwave (docs/codeatlas-impact/plan.md; the locked contract in
 * acceptance/codeatlas-impact/helpers.ts).
 *   tab   SET-BASED over every way to ask: a pasted diff ("Show impact"), the uncommitted changes, a
 *         branch range — each sends exactly its own change; an empty diff or range sends nothing
 *   wave  the affected symbols light outward by distance: ring n+1 only after ring n, never together;
 *         a new result restarts it; no result → nothing lit; at most MAX_LIT stars are lit
 */
beforeEach(() => cleanup());

describe('ImpactTab', () => {
  const CASES: [string, (s: typeof screen) => void, unknown][] = [
    ['a pasted diff', (s) => { fireEvent.change(s.getByRole('textbox', { name: /diff/i }), { target: { value: 'diff --git a/x b/x' } }); fireEvent.click(s.getByRole('button', { name: /show impact/i })); }, { diff: 'diff --git a/x b/x' }],
    ['the uncommitted changes', (s) => fireEvent.click(s.getByRole('button', { name: /uncommitted changes/i })), { workingTree: true }],
    ['a branch range', (s) => { fireEvent.change(s.getByRole('textbox', { name: /branch or range/i }), { target: { value: 'main...feature' } }); fireEvent.click(s.getByRole('button', { name: /range impact/i })); }, { range: 'main...feature' }],
  ];
  for (const [name, act_, want] of CASES) {
    it(`${name} → asks exactly that`, () => {
      const onAsk = vi.fn();
      render(<ImpactTab busy={false} onAsk={onAsk} />);
      act_(screen);
      expect(onAsk).toHaveBeenCalledTimes(1);
      expect(onAsk).toHaveBeenCalledWith(want);
    });
  }
  it('an empty diff or range asks nothing', () => {
    const onAsk = vi.fn();
    render(<ImpactTab busy={false} onAsk={onAsk} />);
    fireEvent.click(screen.getByRole('button', { name: /show impact/i }));
    fireEvent.click(screen.getByRole('button', { name: /range impact/i }));
    expect(onAsk).not.toHaveBeenCalled();
  });
});

describe('useImpactWave', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const result = (affected: { id: string; distance: number }[]) => ({ affected: affected.map((a) => ({ ...a, path: [] })) } as unknown as AtlasImpact);

  it('lights ring by ring, outward, never two rings at once', () => {
    const r = result([{ id: 'b', distance: 1 }, { id: 'a', distance: 2 }, { id: 'a2', distance: 2 }, { id: 'm', distance: 3 }]);
    const { result: wave } = renderHook(() => useImpactWave(r));
    expect(wave.current.map((x) => x.id)).toEqual(['b']);
    act(() => { vi.advanceTimersByTime(RING_MS - 1); });
    expect(wave.current.map((x) => x.id)).toEqual(['b']);
    act(() => { vi.advanceTimersByTime(1); });
    expect(wave.current.map((x) => x.id).sort()).toEqual(['a', 'a2', 'b']);
    act(() => { vi.advanceTimersByTime(RING_MS); });
    expect(Object.fromEntries(wave.current.map((x) => [x.id, x.distance]))).toEqual({ b: 1, a: 2, a2: 2, m: 3 });
  });

  it('no result: nothing lit; a new result starts over; the wave is capped', () => {
    const { result: wave, rerender } = renderHook(({ r }) => useImpactWave(r), { initialProps: { r: null as AtlasImpact | null } });
    expect(wave.current).toEqual([]);
    rerender({ r: result([{ id: 'x', distance: 1 }, { id: 'y', distance: 2 }]) });
    act(() => { vi.advanceTimersByTime(RING_MS * 5); });
    expect(wave.current.map((x) => x.id)).toEqual(['x', 'y']);
    rerender({ r: result([{ id: 'z', distance: 1 }]) });
    expect(wave.current.map((x) => x.id)).toEqual(['z']);
    const many = result(Array.from({ length: MAX_LIT + 50 }, (_, i) => ({ id: `s${i}`, distance: 1 + (i % 3) })));
    rerender({ r: many });
    act(() => { vi.advanceTimersByTime(RING_MS * 5); });
    expect(wave.current.length).toBe(MAX_LIT);
  });
});
