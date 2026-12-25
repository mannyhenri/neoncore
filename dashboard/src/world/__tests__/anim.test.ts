import { describe, it, expect } from 'vitest';
import { WORK_CYCLES } from '../props';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { ANIMATIONS, ANIMATION_NAMES, OPTIONAL_ANIMATIONS, STAND_IN, WAVES, waving, untilNextWave, animationFor, WORK_POSTURES, WORK_CYCLE } from '../anim';
import { CREW_SHEETS, sheetFor } from '../sheets';
import { CREW_STATUSES, ATTENTION_ORDER } from '../crew';
import { PLATES } from '../sites';

const HERE = dirname(fileURLToPath(import.meta.url));
const WORLD = resolve(HERE, '..');

/**
 * EVERY ANIMATION, EVERY STATE — AND NO CODE-DRAWN FIGURES.
 *
 * "Please remove your ugly code drawn ones, I don't want them and didn't ask for them. We'll
 * have the sprites for this." So the avatars are drawn sprite sheets or nothing: this file
 * checks the registry and the state mapping as sets, checks every registered sheet against
 * the registry, and fails if a figure drawn from code ever comes back.
 */
describe('avatar animations', () => {
  it('the registry has the sixteen cycles the scene uses', () => {
    expect([...ANIMATION_NAMES].sort()).toEqual(['alert', 'call', 'cheer', 'idle', 'jump', 'kneel', 'repair', 'rest', 'review', 'sit', 'talk', 'tend', 'wait', 'walk', 'watch', 'work']);
    // Eleven are on every character's first sheet; the other five are on its second one, and each has a stand-in from the first.
    expect([...OPTIONAL_ANIMATIONS]).toEqual(['wait', 'review', 'watch', 'cheer', 'talk']);
    expect(Object.keys(STAND_IN).sort()).toEqual([...OPTIONAL_ANIMATIONS].sort());
    for (const n of Object.values(STAND_IN)) expect(OPTIONAL_ANIMATIONS).not.toContain(n);
    expect(Object.keys(ANIMATIONS).sort()).toEqual([...ANIMATION_NAMES].sort());
    for (const name of ANIMATION_NAMES) expect(ANIMATIONS[name].fps, name).toBeGreaterThan(0);
  });

  it('every crew state plays an animation, and walking overrides all of them', () => {
    for (const status of CREW_STATUSES) {
      for (const attention of [null, ...ATTENTION_ORDER]) {
        const still = animationFor({ status, attention }, false);
        expect(ANIMATION_NAMES, `${status}/${attention}`).toContain(still);
        expect(animationFor({ status, attention }, true)).toBe('walk');
        // Stuck calls out, work to look at is held out to you, and everything else that needs you waves.
        if (attention) expect(still, `${attention} must be visible as motion`).toBe({ stuck: 'call', review: 'review', approval: 'alert', question: 'alert' }[attention]);
        // Good news never hides that it needs you.
        expect(animationFor({ status, attention }, false, 'stand', { cheering: true })).toBe(attention ? still : 'cheer');
        expect(animationFor({ status, attention }, false, 'stand', { talking: true })).toBe(attention ? still : 'talk');
        // A finished task wipes its brow, whatever else is true — except while walking.
        expect(animationFor({ status, attention }, false, 'stand', { finishing: true })).toBe('rest');
        expect(animationFor({ status, attention }, true, 'stand', { finishing: true })).toBe('walk');
      }
    }
    expect(animationFor({ status: 'working', attention: null }, false)).toBe('kneel');
    for (const posture of WORK_POSTURES) {
      expect(animationFor({ status: 'working', attention: null }, false, posture)).toBe(WORK_CYCLE[posture]);
      expect(animationFor({ status: 'working', attention: null }, true, posture)).toBe('walk');
      expect(animationFor({ status: 'working', attention: 'approval' }, false, posture)).toBe('alert');
      expect(animationFor({ status: 'idle', attention: null }, false, posture)).toBe('idle');
    }
    expect(animationFor({ status: 'idle', attention: null }, false)).toBe('idle');
    expect(animationFor({ status: 'waiting', attention: null }, false)).toBe('wait');
  });

  it('needing you: it waves at once, and after that more of the time the longer it has waited', () => {
    const share = (waited: number) => { let n = 0; for (let t = 0; t < 1600; t++) if (waving(waited, 1_766_000_000_000 + t * 1000)) n++; return n / 1600; };
    expect([0, 7999].map(share)).toEqual([1, 1]);
    expect([8000, 119_000, 120_000, 599_000, 600_000, 1_799_000, 1_800_000, 9e7].map(share)).toEqual([0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1]);
    expect([...WAVES].map((w) => w.after)).toEqual([...WAVES].map((w) => w.after).sort((a, b) => b - a));
    for (const now of [0, 1, 3999, 4000, 123_456]) { const ms = untilNextWave(now); expect(ms).toBeGreaterThan(0); expect(waving(60_000, now + ms - 1)).toBe(waving(60_000, now)); }
    expect(animationFor({ status: 'idle', attention: 'approval' }, false, 'stand', { waving: false })).toBe('wait');
    expect(animationFor({ status: 'working', attention: null, background: true }, false)).toBe('watch');
  });

  it('every work posture has a cycle, and every one of them is floor work', () => {
    expect([...WORK_POSTURES].sort()).toEqual(['kneel', 'repair', 'stand', 'tend']);
    expect(Object.keys(WORK_CYCLE).sort()).toEqual([...WORK_POSTURES].sort());
    for (const p of WORK_POSTURES) expect(['kneel', 'repair', 'tend'], p).toContain(WORK_CYCLE[p]);
  });

  it.each(PLATES.flatMap((p) => p.sites.map((site) => ({ name: `${p.id}/${site.id}`, site }))))('$name declares how work is done there and which way to face', ({ site }) => {
    expect(WORK_POSTURES).toContain(site.work);
    expect([1, -1]).toContain(site.faces);
  });

  it.each(PLATES.map((p) => ({ name: p.id, plate: p })))('$name has a site for every way of working', ({ plate }) => {
    for (const posture of WORK_POSTURES) expect(plate.sites.some((s) => s.work === posture), posture).toBe(true);
  });

  it('the stylesheet has the stepped strip animation, and stops it for reduced motion', () => {
    const css = readFileSync(resolve(HERE, '../../index.css'), 'utf8');
    expect(css).toMatch(/@keyframes world-strip/);
    const reduced = css.slice(css.indexOf('prefers-reduced-motion: reduce', css.indexOf('world-strip')));
    expect(reduced).toMatch(/\.world-strip[^}]*animation:\s*none/);
  });
});

describe('crew sprite sheets', () => {
  it('an unknown character draws nothing rather than a stand-in', () => {
    expect(sheetFor('nobody')).toBeNull();
    expect(Object.keys(CREW_SHEETS).length).toBeGreaterThanOrEqual(3);
  });

  // Set-based over whatever is registered: empty today, checked automatically as sheets land.
  it.each(Object.entries(CREW_SHEETS).map(([character, sheet]) => ({ character, sheet: sheet! })))('$character sheet: the file exists and it has a row for every animation', ({ sheet }) => {
    expect(existsSync(resolve(HERE, '../../../public', sheet.src.replace(/^\//, ''))), `${sheet.src} is missing from public/`).toBe(true);
    expect(sheet.frameW).toBeGreaterThan(0);
    expect(sheet.frameH).toBeGreaterThan(0);
    // Every cycle is drawn, except those a sheet is allowed not to have yet — and a sheet has all or none of each.
    const drawn = ANIMATION_NAMES.filter((n) => sheet.rows[n] !== undefined);
    expect(ANIMATION_NAMES.filter((n) => !drawn.includes(n)).every((n) => OPTIONAL_ANIMATIONS.includes(n)), 'a required cycle is missing').toBe(true);
    expect(Object.keys(sheet.rows).sort()).toEqual([...drawn].sort());
    const rows = new Set<number>();
    for (const name of drawn) {
      expect(sheet.rows[name]!.frames, name).toBeGreaterThanOrEqual(2);
      // Where the character's head (or raised hand) starts in the cell — the panel sits just above it.
      expect(sheet.rows[name]!.top, name).toBeGreaterThanOrEqual(0);
      expect(sheet.rows[name]!.top, name).toBeLessThan(0.6);
      rows.add(sheet.rows[name]!.row);
    }
    expect(rows.size, 'two animations point at the same row').toBe(drawn.length);
    // The image really is the grid the registry describes (read from the PNG header).
    const png = readFileSync(resolve(HERE, '../../../public', sheet.src.replace(/^\//, '')));
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    const cols = Math.max(...drawn.map((n) => sheet.rows[n]!.frames));
    expect(width, 'atlas width').toBe(sheet.frameW * cols);
    expect(height, 'atlas height').toBe(sheet.frameH * drawn.length);
    expect(png[25], 'atlas must have an alpha channel (colour type 6)').toBe(6);
  });

  it('nothing in the World view draws a figure from code', () => {
    const files = readdirSync(WORLD).filter((f) => /\.tsx?$/.test(f));
    expect(files.length).toBeGreaterThan(3);
    for (const f of files) {
      const src = readFileSync(resolve(WORLD, f), 'utf8');
      // The retired placeholder: character maps stacked into frames and painted as rects.
      expect(src, `${f} still has a character map`).not.toMatch(/'[.hsebdkt]{10,}'/);
      expect(src, `${f} still paints pixels as rects`).not.toMatch(/<rect\b|<ellipse\b|framesFor|FRAME_W|compose\(/);
    }
  });

  it('ONE LOOK PER STATE: what a figure is doing tells you its state, wherever it stands — every status, attention and posture, seated or not', () => {
    const FLOOR = ['kneel', 'repair', 'tend', 'work'];
    const looks = new Map<string, Set<string>>();
    for (const status of CREW_STATUSES) for (const attention of [null, ...ATTENTION_ORDER]) for (const posture of WORK_POSTURES) for (const seated of [false, true]) {
      // `seated` = it has reached its bench. Only an idle agent with nothing to ask ever does.
      for (const workCycle of [undefined, ...WORK_CYCLES]) {
      const anim = animationFor({ status, attention }, false, posture, { seated: seated && status === 'idle' && attention === null, workCycle });
      const state = attention === 'stuck' ? 'stuck' : attention === 'review' ? 'to review' : attention ? 'needs you' : status;
      // Busy with a tool = working. The four work cycles are one look, and only a working agent plays them.
      const look = FLOOR.includes(anim) ? 'floor' : anim;
      looks.set(state, (looks.get(state) ?? new Set()).add(look));
      }
    }
    expect(Object.fromEntries([...looks].map(([k, v]) => [k, [...v]]))).toEqual({
      working: ['floor'],       // down at its work
      idle: ['idle', 'sit'],    // sitting on its bench — standing still only while it is off it
      waiting: ['wait'],        // arms folded
      'needs you': ['alert'],   // waving
      'to review': ['review'],  // holding out a clipboard
      stuck: ['call'],          // calling out
    });
  });
});

