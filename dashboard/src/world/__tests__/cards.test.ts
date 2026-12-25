/** Name cards do not cover each other, however many agents stand together (cards.ts). */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { overlap, spreadCards } from '../cards';
import type { Box, Card } from '../cards';

const crowd = (n: number, gap: number, wide = 100): { cards: Card[]; figures: Box[] } => {
  const feet = Array.from({ length: n }, (_, i) => ({ x: 500 + (i % 3) * gap + (i % 2) * 7, y: 500 + Math.floor(i / 3) * gap * 0.6 }));
  return { cards: feet.map((f, i) => ({ id: `a${i}`, x: f.x - wide / 2, y: f.y - 100, w: wide, h: i === 1 ? 90 : 30, urgent: i === 1 })), figures: feet.map((f) => ({ x: f.x - 18, y: f.y - 66, w: 36, h: 66 })) };
};
const after = (cards: Card[], figures: Box[]) => { const s = spreadCards(cards, figures); return cards.map((c) => ({ ...c, x: c.x + s.get(c.id)!.dx, y: c.y + s.get(c.id)!.dy, last: s.get(c.id)! })); };

describe('name cards', () => {
  for (const n of [2, 3, 4, 5, 6, 8]) for (const gap of [12, 30, 60]) {
    it(`${n} agents ${gap}px apart: no card covers another, and each stays near its agent`, () => {
      const { cards, figures } = crowd(n, gap);
      const now = after(cards, figures);
      const hits = now.flatMap((a, i) => now.slice(i + 1).filter((b) => overlap(a, b) > 0).map((b) => `${a.id}/${b.id}`));
      expect(hits).toEqual([]);
      for (const c of now) expect(Math.hypot(c.last.dx, c.last.dy)).toBeLessThan(250);
    });
  }
  it('a card nobody is in the way of stays over the head, and the one that needs you keeps its place', () => {
    expect(spreadCards([{ id: 'a', x: 0, y: 0, w: 100, h: 30 }], []).get('a')).toEqual({ dx: 0, dy: 0 });
    const { cards } = crowd(4, 20);
    expect(spreadCards(cards, []).get('a1')).toEqual({ dx: 0, dy: 0 });
  });
  it('a card is never left under the controls that lie over the map, nor over a project sign when there is room', () => {
    const { cards, figures } = crowd(6, 30);
    const hud = [{ x: 300, y: 330, w: 260, h: 60 }]; const signs = [{ x: 520, y: 430, w: 90, h: 24 }];
    const s = spreadCards(cards, figures, { hud, signs });
    for (const c of cards) { const b = { ...c, x: c.x + s.get(c.id)!.dx, y: c.y + s.get(c.id)!.dy }; expect(overlap(b, hud[0]), c.id).toBe(0); expect(overlap(b, signs[0]), c.id).toBe(0); }
  });
  it('is at rest: laid out again from where they are, nothing moves', () => {
    const { cards, figures } = crowd(8, 30);
    const one = after(cards, figures);
    const two = spreadCards(cards.map((c, i) => ({ ...c, last: one[i].last })), figures);
    expect(one.map((c) => c.last)).toEqual(cards.map((c) => two.get(c.id)));
  });
});

describe('walking', () => {
  it('the feet of every character turn at the pace the map moves them', () => {
    const src = readFileSync(path.resolve(__dirname, '../WorldScene.tsx'), 'utf8');
    const pace = Number(/WALK_CELLS_PER_SECOND = ([\d.]+)/.exec(src)![1]);
    for (const who of ['mechanic', 'pilot', 'scout']) {
      const b = readFileSync(path.resolve(__dirname, `../../../public/world/crew/${who}.motion/walk.webp`));
      let ms = 0;
      for (let o = 12; o < b.length;) { const n = b.readUInt32LE(o + 4); if (b.toString('latin1', o, o + 4) === 'ANMF') ms += b.readUIntLE(o + 20, 3); o += 8 + n + (n & 1); }
      expect(Math.abs(0.656 / (ms / 1000) - pace), who).toBeLessThan(0.03);
    }
  });
});
