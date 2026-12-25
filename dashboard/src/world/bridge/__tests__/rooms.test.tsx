/**
 * EVERY SCREEN HAS ITS PICTURE (the owner, 24 Dec 2026: "any other screens that could benefit from more
 * imagery"). Set-based: every room, every post in every state, every small scene, every portrait.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { DECK_VIEWS, RoomPost, STAGE_ROOMS, STAND, deckProps, roomOf } from '../Decks';
import { DECK_ART } from '../art';
import { useTell } from '../signals';
import { hunterAnim, inspectorAnim, operatorAnim } from '../deckState';
import { TRIAGE_COLUMN_KEYS } from '../../../components/triage/stages';
import { EMPTY_SCENES } from '../../../components/EmptyScene';
import { ROOM_BANNERS } from '../../../components/RoomBanner';
import { GuideModal } from '../../../components/GuideModal';
import { PROJECT_STAGES, SIDE_PAGES } from '../../../lib/projectStages';
import { CHARACTERS, castCrew } from '../../sheets';
import { AgentPortrait } from '../../AgentPortrait';

afterEach(cleanup);
const inPublic = (src: string) => existsSync(resolve(process.cwd(), 'public', src.replace(/^\//, '')));

describe('the rooms', () => {
  it('every deck and every stage room has a drawn backdrop on disk and a place to stand in it', () => {
    const bad = [...DECK_VIEWS, ...STAGE_ROOMS].filter((r) => {
      const src = DECK_ART.backdrops[r]; const s = STAND[r];
      return !src || !inPublic(src) || !s || s.x < 0.1 || s.x > 0.4 || s.floor < 0.05 || !deckProps(r).className.includes('bridge-room');
    });
    expect(bad).toEqual([]);
  });

  it('a project page is in its stage\'s room, or on the bridge; no other screen changes with the stage', () => {
    for (const page of [...PROJECT_STAGES, ...SIDE_PAGES]) expect(roomOf('projects', page)).toBe((STAGE_ROOMS as readonly string[]).includes(page) ? page : 'projects');
    for (const v of DECK_VIEWS.filter((x) => x !== 'projects')) expect(roomOf(v, 'release')).toBe(v);
  });

  it.each((['logs', 'qa', 'triage'] as const).flatMap((room) => (['idle', 'work', 'call'] as const).map((say) => ({ room, say }))))('$room: the figure does what its page says — $say — and stands down when the page closes', ({ room, say }) => {
    const Page = () => { useTell(room, say); return null; };
    const view = render(<><RoomPost room={room} /><Page /></>);
    const post = () => view.container.querySelector<HTMLElement>('[data-room-post]')!;
    expect(post().dataset.deckState).toBe(say);
    expect(post().querySelector('[data-deck-sprite] > div')).not.toBeNull();
    act(() => { view.rerender(<RoomPost room={room} />); });
    expect(post().dataset.deckState).toBe('idle');
    view.rerender(<RoomPost room={room} urgent />);
    expect(post().dataset.deckState).toBe('call');
  });

  it('the cues: a fresh problem calls the operator, a waiting repair the inspector, a bug that needs a person the hunter', () => {
    const now = Date.parse('2026-12-24T12:00:00Z'); const at = (min: number) => new Date(now - min * 60_000).toISOString();
    expect([[], [{ at: at(1), level: 'info' }], [{ at: at(5), level: 'info' }], [{ at: at(5), level: 'problem' }], [{ at: at(11), level: 'problem' }]].map((l) => operatorAnim(l, now))).toEqual(['idle', 'work', 'idle', 'call', 'idle']);
    expect([inspectorAnim([], 0), inspectorAnim([{ status: 'running' }], 0), inspectorAnim([{ status: 'passed' }], 0), inspectorAnim([{ status: 'running' }], 1)]).toEqual(['idle', 'work', 'idle', 'call']);
    expect(TRIAGE_COLUMN_KEYS.filter((c) => hunterAnim([c], false, false) === 'call')).toEqual(['follow_up', 'ready_to_approve']);
    expect([hunterAnim(['triage'], true, false), hunterAnim(['triage'], true, true)]).toEqual(['work', 'idle']);
  });

  it('every small scene is on disk, and none is drawn that nothing uses', () => {
    expect(readdirSync(resolve(process.cwd(), 'public/world/empty')).sort()).toEqual(EMPTY_SCENES.map((s) => `${s}.png`).sort());
  });

  it('the land under the route is on disk', () => {
    expect(readFileSync(resolve(process.cwd(), 'src/world/roadmap/roadmapArt.generated.ts'), 'utf8')).toContain("route: '/world/roadmap/route.jpg'");
    expect(inPublic('/world/roadmap/route.jpg')).toBe(true);
  });

  it('an agent has one face: the same on the map and in the list, whoever else is shown', () => {
    const all = castCrew(['m:a', 'm:b', 'm:c']);
    expect(castCrew(['m:b']).get('m:b')).toBe(all.get('m:b'));
    expect([...castCrew(['m:c', 'm:a', 'm:b'])].sort()).toEqual([...all].sort());
    for (const c of CHARACTERS) expect(render(<AgentPortrait character={c} />).container.querySelector('[data-agent-portrait]')).not.toBeNull();
    expect(render(<AgentPortrait character={undefined} />).container.innerHTML).toBe('');
  });
});

describe('the figures and the panels', () => {
  it('a figure never takes a click meant for the panel beside it: only its readouts do', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');
    expect(css).toMatch(/\.deck-post \{[^}]*pointer-events: none/);
    expect(css).not.toMatch(/\.deck-post > \* \{ pointer-events: auto/);
  });
});

describe('the windows with a room of their own', () => {
  it('every banner is on disk, and none is left over', () => {
    expect(readdirSync(resolve(process.cwd(), 'public/world/rooms')).sort()).toEqual(ROOM_BANNERS.map((s) => `${s}.jpg`).sort());
  });
  it('every chapter of the Guide has its own object, on disk, and none is left over', () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} unobserve() {} });
    try {
      render(<GuideModal onClose={() => {}} />);
      const art = [...document.querySelectorAll<HTMLElement>('[data-chapter-art]')];
      expect(art.length).toBe(document.querySelectorAll('h2').length);
      expect(new Set(art.map((a) => a.dataset.chapterArt)).size).toBe(art.length);
      expect(readdirSync(resolve(process.cwd(), 'public/world/guide')).sort()).toEqual(art.map((a) => `${a.dataset.chapterArt}.png`).sort());
    } finally { vi.unstubAllGlobals(); }
  });
});
