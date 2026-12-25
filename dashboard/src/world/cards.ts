/**
 * NAME CARDS THAT DO NOT PILE UP. Agents of one project stand close together, so their cards would cover
 * each other. Each card is moved the shortest way to a free place near its agent, and a thin line ties it
 * back (index.css .crew-lead). Where nobody is in the way a card stays right over the head.
 *
 * `spreadCards` is the whole rule, in plain rectangles. `useCardSpread` measures the scene a few times a
 * second and writes the result straight onto the cards, so nothing re-renders.
 */
import { useEffect } from 'react';
import type { RefObject } from 'react';

export interface Box { x: number; y: number; w: number; h: number }
export interface Shift { dx: number; dy: number }
/** A card where it would be over its agent's head. `last`: the place it has now. `urgent`: it needs you. */
export interface Card extends Box { id: string; last?: Shift; urgent?: boolean }

const GAP = 4;
export const overlap = (a: Box, b: Box, gap = 0) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) + gap) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) + gap);

/** What else a card keeps clear of: `hud` lies over the map and would hide it; `signs` say which project this is. */
export interface Around { stage?: Box; hud?: readonly Box[]; signs?: readonly Box[] }

/** Where each card goes. `figures` are the agents' bodies: not to be covered if it can be helped. */
export function spreadCards(cards: readonly Card[], figures: readonly Box[], { stage, hud = [], signs = [] }: Around = {}): Map<string, Shift> {
  const out = new Map<string, Shift>();
  const placed: Box[] = [];
  // Whoever needs you keeps the best place; then the nearest (lowest on the map) first.
  const order = [...cards].sort((a, b) => Number(!!b.urgent) - Number(!!a.urgent) || b.y - a.y || a.id.localeCompare(b.id));
  for (const c of order) {
    let best: Shift = { dx: 0, dy: 0 }; let cost = Infinity;
    const at = (dx: number, dy: number) => {
      const b = { x: c.x + dx, y: c.y + dy, w: c.w, h: c.h };
      let sum = Math.hypot(dx * 1.1, dy > 0 ? dy * 1.6 : dy);
      if (c.last && c.last.dx === dx && c.last.dy === dy) sum -= 14;      // no hopping between two equal places
      if (sum >= cost) return;
      for (const p of placed) if (overlap(b, p, GAP) > 0) sum += 400 + overlap(b, p, GAP);
      for (const p of hud) { const o = overlap(b, p, GAP); if (o > 0) sum += 300 + o; }
      for (const p of signs) { const o = overlap(b, p); if (o > 0) sum += 20 + o * 0.1; }
      for (const f of figures) sum += overlap(b, f) * 0.06;
      if (stage) sum += 6 * (Math.max(0, stage.x + 6 - b.x) + Math.max(0, b.x + b.w + 6 - stage.x - stage.w) + Math.max(0, stage.y - b.y));
      if (sum < cost) { cost = sum; best = { dx: dx || 0, dy: dy || 0 }; }
    };
    if (c.last) at(c.last.dx, c.last.dy);
    for (let dy = 0; dy <= 176; dy += 8) for (let dx = 0; dx <= 176; dx += 8) { at(dx, -dy); at(-dx, -dy); if (dy <= 96) { at(dx, dy); at(-dx, dy); } }
    out.set(c.id, best);
    placed.push({ x: c.x + best.dx, y: c.y + best.dy, w: c.w, h: c.h });
  }
  return out;
}

const EVERY_MS = 400;

/** Keeps the cards of the figures inside `root` apart. A card is `[data-card]` (it never moves) around `[data-card-face]` (it does). */
export function useCardSpread(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const last = new WeakMap<Element, Shift>();
    const set = (el: HTMLElement, s: Shift) => {
      const had = last.get(el);
      if (had && had.dx === s.dx && had.dy === s.dy) return;
      last.set(el, s);
      el.style.setProperty('--card-x', `${s.dx}px`); el.style.setProperty('--card-y', `${s.dy}px`);
      const far = Math.hypot(s.dx, s.dy);
      el.style.setProperty('--lead', `${far < 14 ? 0 : far}px`); el.style.setProperty('--lead-turn', `${Math.atan2(s.dy, s.dx)}rad`);
    };
    const pass = () => {
      const el = root.current;
      if (!el || document.hidden) return;
      const cards: Card[] = []; const els = new Map<string, HTMLElement>(); const figures: Box[] = [];
      el.querySelectorAll<HTMLElement>('.world-member').forEach((m, i) => {
        const card = m.querySelector<HTMLElement>('[data-card]'); const face = card?.querySelector<HTMLElement>('[data-card-face]');
        if (!card || !face) return;
        const r = card.getBoundingClientRect(); const all = m.getBoundingClientRect();
        if (r.width === 0) return;
        // The body: under the card, down to the feet, about as wide as it is drawn.
        const tall = all.bottom - r.bottom; figures.push({ x: all.left + all.width / 2 - tall * 0.27, y: r.bottom, w: tall * 0.54, h: tall });
        // On the move, being read, or hovered: left alone (it is in front of everything then).
        if (m.dataset.anim === 'walk') { set(card, { dx: 0, dy: 0 }); return; }
        const w = face.offsetWidth; const id = String(i);
        els.set(id, card); cards.push({ id, x: r.left + r.width / 2 - w / 2, y: r.top, w, h: r.height, last: last.get(card), urgent: !!m.querySelector('[data-attention]') });
      });
      if (el.querySelector('.world-member:hover, .world-member:focus-within')) return;
      const s = el.getBoundingClientRect();
      const boxes = (what: string) => [...el.querySelectorAll(what)].map((x) => { const b = x.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
      const around: Around = { stage: { x: s.left, y: s.top, w: s.width, h: s.height }, hud: boxes('[data-scene-hud] > *, [data-world-nav], [data-feature-hud]'), signs: boxes('[data-sign-board], [data-zone-rewards]') };
      for (const [id, shift] of spreadCards(cards, figures, around)) set(els.get(id)!, shift);
    };
    const t = setInterval(pass, EVERY_MS);
    const first = requestAnimationFrame(pass);
    return () => { clearInterval(t); cancelAnimationFrame(first); };
  }, [root]);
}
