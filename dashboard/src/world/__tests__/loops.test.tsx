/** Every figure moves as a filmed loop, in every cycle it is ever shown in; the drawn sheet stands in when a loop is not to be had. */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { Avatar } from '../Avatar';
import { Figure } from '../bridge/Figure';
import { DECK_ART } from '../bridge/art';
import { CREW_SHEETS } from '../sheets';
import { loopFor } from '../loops';
import { LOOPS } from '../loops.generated';

const PUBLIC = path.resolve(__dirname, '../../../public');
/** Drawn but played nowhere (anim.ts). */
const UNUSED = new Set(['jump']);
const crew = Object.values(CREW_SHEETS).map((s) => ({ src: s.src, frameW: s.frameW, cycles: Object.keys(s.rows).filter((c) => !UNUSED.has(c)) }));
const deck = Object.values(DECK_ART.sheets).filter((s) => s !== null).map((s) => ({ src: s.src, frameW: s.frameW, cycles: Object.keys(s.rows) }));
const SETS = [...crew, ...deck];

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the filmed loops', () => {
  it('there is one for every cycle of every figure, on disk, animated, endless and wide enough', () => {
    const all = SETS.flatMap((s) => s.cycles.map((c) => ({ s, c })));
    expect(all.length).toBe(79);
    const wrong = all.filter(({ s, c }) => {
      const loop = loopFor(s.src, c); const file = loop && path.join(PUBLIC, loop.src);
      if (!loop || !file || !existsSync(file)) return true;
      const b = readFileSync(file); const at = b.indexOf('ANIM');
      const frames = b.toString('latin1').split('ANMF').length - 1;
      return at < 0 || b.readUInt16LE(at + 12) !== 0 || frames < 10 || loop.w < s.frameW - 1;
    }).map(({ s, c }) => `${s.src} ${c}`);
    expect(wrong).toEqual([]);
  });

  it('none is left over: every file and every entry belongs to a figure', () => {
    const want = SETS.flatMap((s) => s.cycles.map((c) => s.src.replace(/\.png$/, `.motion/${c}.webp`))).sort();
    const have = ['world/bridge', 'world/crew'].flatMap((d) => readdirSync(path.join(PUBLIC, d)).filter((n) => n.endsWith('.motion')).flatMap((n) => readdirSync(path.join(PUBLIC, d, n)).map((f) => `/${d}/${n}/${f}`))).sort();
    expect(have).toEqual(want);
    expect(Object.entries(LOOPS).flatMap(([s, r]) => Object.keys(r).map((c) => s.replace(/\.png$/, `.motion/${c}.webp`))).sort()).toEqual(want);
  });

  const players = [
    ['the crew', () => <Avatar character={Object.keys(CREW_SHEETS)[0]} height={100} anim="walk" />],
    ['the rooms', () => <Figure sheet={DECK_ART.sheets.captain} cycle="call" fps={6} height={300} />],
  ] as const;
  for (const [who, make] of players) {
    it(`${who}: the drawing holds until the loop is here, and plays if it never comes`, () => {
      const { container } = render(make());
      const strip = () => container.querySelector<HTMLElement>('.world-strip')!; const img = () => container.querySelector('img');
      expect(strip().style.animationPlayState).toBe('paused'); expect(strip().style.visibility).toBe(''); expect(img()!.style.opacity).toBe('0');
      fireEvent.load(img()!);
      expect(strip().style.visibility).toBe('hidden'); expect(img()!.style.opacity).toBe('1');
      cleanup();
      const again = render(make()).container;
      fireEvent.error(again.querySelector('img')!);
      expect(again.querySelector('img')).toBeNull(); expect(again.querySelector<HTMLElement>('.world-strip')!.style.animationPlayState).toBe('');
    });
    it(`${who}: no film for someone who asked for less motion`, () => {
      vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener() {}, removeEventListener() {} }));
      expect(render(make()).container.querySelector('img')).toBeNull();
    });
  }
});
