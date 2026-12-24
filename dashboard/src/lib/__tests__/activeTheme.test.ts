import { describe, it, expect, vi } from 'vitest';
import { syncActiveTheme } from '../activeTheme';
import type { ThemeId } from '../../world/theme';

// One base is built in today; the switch is kept for the next one, so it is tested against a browser built with another.
const OTHER = 'other' as ThemeId;

const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };

describe('the theme in use for everyone decides how this browser draws NeonCore', () => {
  it('a browser on the other base switches to it', async () => {
    const choose = vi.fn();
    expect(await syncActiveTheme({ fetch: async () => ({ activeBase: 'scifi' }), current: OTHER, choose, session: store() })).toBe('scifi');
    expect(choose).toHaveBeenCalledWith('scifi');
  });
  it('a browser already on it does nothing', async () => {
    const choose = vi.fn();
    expect(await syncActiveTheme({ fetch: async () => ({ activeBase: 'scifi' }), current: 'scifi', choose, session: store() })).toBeNull();
    expect(choose).not.toHaveBeenCalled();
  });
  it('a browser that could not keep the switch does not reload again and again', async () => {
    const choose = vi.fn(); const session = store();
    await syncActiveTheme({ fetch: async () => ({ activeBase: 'scifi' }), current: OTHER, choose, session });
    await syncActiveTheme({ fetch: async () => ({ activeBase: 'scifi' }), current: OTHER, choose, session });
    expect(choose).toHaveBeenCalledTimes(1);
  });
  it('no server (demo, offline): keeps what it has', async () => {
    const choose = vi.fn();
    expect(await syncActiveTheme({ fetch: async () => { throw new Error('offline'); }, current: OTHER, choose, session: store() })).toBeNull();
    expect(choose).not.toHaveBeenCalled();
  });
});
