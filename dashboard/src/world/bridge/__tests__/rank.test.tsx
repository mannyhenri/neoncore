/**
 * THE CAPTAIN'S RANK, as it is shown. Set-based over every rank: the plate's title and stars, what
 * it says of the next one, and which sheet the captain is drawn from (his rank's costume when its
 * art is in, his own until then).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, waitFor } from '@testing-library/react';
import type { ProjectRank } from '../../../types';

const calls = vi.hoisted(() => ({ getProjectRewards: vi.fn() }));
vi.mock('../../../lib/api', () => ({ api: calls }));
import { RANKS, RANK_SHEETS, RANK_COSTUMES, RankPlate, captainSheet, costumesFor, rankLine, useProjectRank } from '../rank';
import { DECK_ART as DECK_ART_BASE } from '../bridge.generated';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));

afterEach(() => { cleanup(); calls.getProjectRewards.mockReset(); });

/** The server's rankFor, for a number of epics that earned a promotion. */
const rank = (n: number, closest: ProjectRank['closest'] = null): ProjectRank => {
  const index = Math.min(n, RANKS.length - 1);
  return { index, id: RANKS[index].id, title: RANKS[index].title, epics: n, commendations: 0, next: index < RANKS.length - 1 ? { title: RANKS[index + 1].title, at: index + 1 } : null, closest };
};
const epic = (missing: string[]): NonNullable<ProjectRank['closest']> =>
  ({ id: 'e1', name: 'Checkout', delivered: true, onTime: true, qaPassed: !missing.some((m) => /QA/.test(m)), tested: !missing.some((m) => /tester/.test(m)), tester: '', signed: 2, features: 5, earned: false, missing });
const base = { src: '/world/bridge/captain.png', frameW: 224, frameH: 320, rows: { idle: { row: 0, frames: 4 } } };

describe('the captain\'s rank', () => {
  it('the ranks, in order', () => {
    expect(RANKS.map((r) => r.title)).toEqual(['Captain', 'General', 'Commander', 'Admiral', 'President']);
    expect(Object.keys(RANK_SHEETS)).toEqual(RANKS.map((r) => r.id));
  });

  it.each([0, 1, 2, 3, 4, 5, 6].map((n) => ({ n })))('$n epics earned a promotion: the plate names the rank, lights one star per rank reached, and says what is next', ({ n }) => {
    const r = rank(n);
    const { container } = render(<RankPlate rank={r} name="Gridlight" />);
    const plate = container.querySelector('[data-rank]')!;
    expect(plate.getAttribute('data-rank')).toBe(r.id);
    expect(plate.querySelector('[data-rank-title]')!.textContent).toBe(r.title);
    const stars = [...plate.querySelectorAll('[data-rank-star]')].map((s) => s.getAttribute('data-on'));
    expect(stars).toEqual(RANKS.map((_, i) => String(i <= r.index)));
    const line = plate.getAttribute('aria-label')!;
    expect(line).toBe(rankLine(r, 'Gridlight'));
    expect(line).toContain(`Gridlight: ${r.title}.`);
    expect(line).toContain(n === 0 ? 'No epic has earned a promotion yet' : n === 1 ? '1 epic earned a promotion' : `${n} epics earned a promotion`);
    expect(line).toContain(r.next ? `Next: ${r.next.title}, at ${r.next.at} ${r.next.at === 1 ? 'epic' : 'epics'} delivered on time, through QA, and signed off by one tester on every feature.` : 'The highest rank.');
    // The old rule is gone from the plate.
    expect(line).not.toMatch(/goal/i);
  });

  it.each([
    { missing: ['its QA has not passed'] },
    { missing: ['no one tester has signed off every feature (Ana: 2 of 5)'] },
    { missing: ['its QA has not passed', 'no tester has signed off its features yet'] },
  ])('the plate names the epic nearest to the next promotion and what it lacks: $missing', ({ missing }) => {
    const line = rankLine(rank(1, epic(missing)), 'Gridlight');
    expect(line).toContain('Nearest: "Checkout"');
    for (const m of missing) expect(line).toContain(m);
    // At the top there is no next promotion to be near.
    expect(rankLine(rank(4, epic(missing)), 'Gridlight')).not.toContain('Nearest');
  });

  it.each(RANKS.map((r) => ({ id: r.id })))('$id: the captain wears his rank\'s costume when its art is in, and his own until then', ({ id }) => {
    // With no costume in the set given, every rank falls back to the captain's own sheet.
    expect(captainSheet(base, id, {})).toBe(base);
    const costume = { ...base, src: `/world/bridge/captain-${id}.png` };
    expect(captainSheet(base, id, { [id]: costume })).toBe(costume);
    // Another rank's costume is not his.
    expect(captainSheet(base, id, { someone: costume })).toBe(base);
    expect(captainSheet(base, null, { [id]: costume })).toBe(base);
    expect(captainSheet(null, id, {})).toBeNull();
    // With this theme's own costumes (the default), a rank above Captain wears his: never the base sheet.
    expect(captainSheet(base, id)).toBe(id === 'captain' ? base : RANK_COSTUMES[id as keyof typeof RANK_COSTUMES]);
  });

  it('a project\'s rank is read from its rewards; none is shown for a server that sends no rank, or no project', async () => {
    const seen: (string | null)[] = [];
    function Probe({ id }: { id: string | null }) { const r = useProjectRank(id); seen.push(r ? r.title : null); return <span data-probe>{r?.title ?? 'none'}</span>; }
    calls.getProjectRewards.mockResolvedValue({ families: [], rank: rank(2) });
    const view = render(<Probe id="p1" />);
    await waitFor(() => expect(view.container.querySelector('[data-probe]')!.textContent).toBe('Commander'));
    expect(calls.getProjectRewards).toHaveBeenCalledWith('p1');
    cleanup();
    calls.getProjectRewards.mockResolvedValue({ families: [] });
    const old = render(<Probe id="p2" />);
    await waitFor(() => expect(calls.getProjectRewards).toHaveBeenCalledWith('p2'));
    expect(old.container.querySelector('[data-probe]')!.textContent).toBe('none');
    cleanup();
    calls.getProjectRewards.mockClear();
    render(<Probe id={null} />);
    expect(calls.getProjectRewards).not.toHaveBeenCalled();
  });

  it('coming back to a project shows its rank on the FIRST frame — no flash of the plain captain', async () => {
    // Reported: back in a project, the old costume showed for a second, then the General's.
    const seen: (string | null)[] = [];
    function Probe({ id }: { id: string }) { const r = useProjectRank(id); seen.push(r ? r.id : null); return null; }
    calls.getProjectRewards.mockResolvedValue({ families: [], rank: { ...rank(1), id: 'general', title: 'General' } });
    render(<Probe id="p-gen" />);
    await waitFor(() => expect(seen.at(-1)).toBe('general'));
    cleanup();
    // The server is slow this time: until it answers, the remembered rank must already be there.
    calls.getProjectRewards.mockReturnValue(new Promise(() => {}));
    seen.length = 0;
    render(<Probe id="p-gen" />);
    expect(seen[0]).toBe('general');
    expect(seen.every((r) => r === 'general')).toBe(true);
    // And it survives a reload: it is kept in localStorage.
    expect(JSON.parse(localStorage.getItem('neoncore.projectRanks') ?? '{}')['p-gen']?.id).toBe('general');
  });

  it('switching to a project never shows the previous project\'s rank', async () => {
    const seen: (string | null)[] = [];
    function Probe({ id }: { id: string }) { const r = useProjectRank(id); seen.push(r ? r.id : null); return null; }
    calls.getProjectRewards.mockResolvedValue({ families: [], rank: { ...rank(3), id: 'admiral', title: 'Admiral' } });
    const view = render(<Probe id="p-adm" />);
    await waitFor(() => expect(seen.at(-1)).toBe('admiral'));
    calls.getProjectRewards.mockReturnValue(new Promise(() => {}));
    seen.length = 0;
    view.rerender(<Probe id="p-never-seen" />);
    expect(seen.every((r) => r === null)).toBe(true);
  });
});

describe('the sci-fi captain\'s costumes', () => {
  it('every rank above Captain has its own costume: his six cycles, served from public/; Captain wears his own sheet', () => {
    const own = DECK_ART_BASE.sheets.captain!;
    expect(RANK_COSTUMES.captain).toBeNull();
    for (const r of RANKS.slice(1)) {
      const s = RANK_COSTUMES[r.id];
      expect(s, r.id).not.toBeNull();
      expect(s!.src, r.id).toBe(`/world/bridge/captain-${r.id}.png`);
      expect(Object.keys(s!.rows), r.id).toEqual(Object.keys(own.rows));
      expect(existsSync(resolve(HERE, '../../../../public', s!.src.replace(/^\//, ''))), `${s!.src} is missing from public/`).toBe(true);
    }
    expect(costumesFor('scifi')).toEqual(RANK_COSTUMES);
  });
});
