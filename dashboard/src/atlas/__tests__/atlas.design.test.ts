/**
 * CodeAtlas 2, T12 — the sci-fi starmap is Night Glass (docs/DESIGN.md), and DESIGN.md says so.
 *   tokens   the ground is bg-ink, the selection and hyperlanes are the neon accent (neon-500), cycles
 *            use the failed/danger red; no Atlas colour is ember (ember means "needs you")
 *   text     label colours are the Night Glass text greys
 *   doc      DESIGN.md has "## The Atlas": what it draws, that panels over it are Night Glass, that repo
 *            text is drawn as text only, and where the fantasy realm atlas comes from
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { STARMAP } from '../style';
import { LENSES } from '../lenses';

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const tailwind = fs.readFileSync(path.join(ROOT, 'dashboard', 'tailwind.config.js'), 'utf8');
const token = (re: RegExp) => (tailwind.match(re)?.[1] ?? '').toLowerCase();
const INK = token(/ink:\s*'(#[0-9A-Fa-f]{6})'/);
const NEON_500 = token(/const neon = \{[\s\S]*?500:\s*'(#[0-9A-Fa-f]{6})'/);
const EMBER = [...tailwind.matchAll(/ember:\s*\{([^}]*)\}/g)].flatMap((m) => [...m[1].matchAll(/'(#[0-9A-Fa-f]{6})'/g)].map((x) => x[1].toLowerCase()));

describe('the sci-fi starmap is Night Glass', () => {
  it('ground = ink, selection and hyperlanes = neon-500, cycles = danger red', () => {
    expect(INK).toBe('#04060c');
    expect(NEON_500).toBe('#5aaeff');
    expect(STARMAP.background).toBe(INK);
    expect(STARMAP.selected).toBe(NEON_500);
    expect(STARMAP.lane).toBe(NEON_500);
    expect(STARMAP.cycle).toBe('#ff6b6b');
  });

  it('no colour the Atlas draws with is ember', () => {
    expect(EMBER.length).toBeGreaterThan(0);
    const used = [STARMAP.background, STARMAP.star, STARMAP.planet, STARMAP.systemRing, STARMAP.lane, STARMAP.cycle, STARMAP.arc, STARMAP.selected, ...LENSES.flatMap((l) => l.scale)].map((c) => c.toLowerCase());
    for (const c of used) expect(EMBER, `${c} is ember`).not.toContain(c);
  });

  it('labels use the Night Glass text greys', () => {
    for (const c of [STARMAP.textSystem, STARMAP.textStar, STARMAP.textPlanet]) expect(['#e8eeff', '#c9d3ec', '#a9b5d3', '#8a97b8']).toContain(c.toLowerCase());
  });

  it('DESIGN.md documents the Atlas', () => {
    const design = fs.readFileSync(path.join(ROOT, 'docs', 'DESIGN.md'), 'utf8');
    const start = design.indexOf('## The Atlas');
    expect(start, 'no "## The Atlas" section').toBeGreaterThan(-1);
    const next = design.indexOf('\n## ', start + 5);
    const section = design.slice(start, next === -1 ? undefined : next);
    for (const must of ['AtlasPanel', 'Night Glass', 'fillText', 'realm', 'lens', 'components/AtlasInspector', 'atlas/renderer.ts']) expect(section, must).toContain(must);
  });
});
