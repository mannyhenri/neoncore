import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { Agent, DesignAssets, DesignFeature, DesignLoadTarget, DesignPage, Goal, MockupSummary, Project } from '../types';
import { DESIGN_PARTS } from '../lib/projectStages';

/**
 * REQUESTED: "in the design phase, I'd like to make sure we map to this step Designing an app
 * visually (mockup), then create the design system and also design the architecture, all part of
 * that step so we can visually see the full app in its glory and that all these assets are visible
 * and easy to navigate in this section and also commited with the repo."
 *
 * Set-based: SCREENS names every status a feature's blueprint can have (typed as a Record, so a new
 * status fails to compile until it is placed), and the gallery is checked over all of them.
 */
vi.mock('../components/DesignSystemTab', () => ({ DesignSystemTab: () => <div data-testid="design-system-tab" /> }));
vi.mock('../components/ProjectHub', () => ({
  DocsBar: () => <div data-testid="docs-bar" />,
  RefreshFromCode: ({ initial }: { initial: string[] }) => <div data-testid="refresh-from-code" data-initial={initial.join(',')} />,
  ArchitectureTab: () => <div data-testid="architecture-tab" />,
  REFRESH_INITIAL: { spec: ['features'], changelog: ['changelog'], architecture: ['architecture'] },
}));
vi.mock('../components/BlueprintBay', () => ({ BlueprintBay: ({ goalId }: { goalId: string }) => <div data-testid="blueprint-bay" data-goal={goalId} /> }));

const summary = (goalId: string, status: MockupSummary['status']): MockupSummary => ({
  id: `m-${goalId}`, goalId, projectId: 'p', agentId: 'a1', status, round: 1, feedback: '', pagePath: '', canvasUrl: '', notes: '', error: '',
  createdAt: '', completedAt: '', decidedAt: '', hasHtml: status === 'ready' || status === 'approved',
});
/** Every status a feature's blueprint can have (and "never asked"): is its screen in the gallery? */
const SCREENS: Record<Exclude<MockupSummary['status'], 'superseded'> | 'none', { drawn: boolean }> = {
  none: { drawn: false }, pending: { drawn: false }, ready: { drawn: true }, approved: { drawn: true }, skipped: { drawn: false }, failed: { drawn: false },
};
const STATUSES = Object.keys(SCREENS) as (keyof typeof SCREENS)[];
const features: DesignFeature[] = [
  ...STATUSES.map((st) => ({ goalId: `g-${st}`, name: `Screen ${st}`, slug: `screen-${st}`, area: '', imported: false, mockup: st === 'none' ? null : summary(`g-${st}`, st) })),
  { goalId: 'g-old', name: 'Already in the product', slug: 'already', area: '', imported: true, mockup: null },
];
const assets = (over: Partial<DesignAssets> = {}): DesignAssets => ({
  projectId: 'p', features, drawn: 2,
  designSystem: { finalized: true, name: 'Quiet Editorial', version: 2, publishedVersion: 2 },
  architecture: { notes: true, page: true },
  pages: [],
  files: ['design/README.md', 'design/index.html'],
  repos: [{ repoPath: '/code/atlas-web', state: 'behind', detail: '3 files changed since the last commit' }, { repoPath: '/code/atlas-api', state: 'none', detail: 'Not committed in this repo yet' }],
  ...over,
});
const loadedPage = (id: string, part: DesignPage['part'], name: string): DesignPage => ({ id, projectId: 'p', part, name, slug: id, source: `${name}.html`, size: 10, createdAt: '' });
let served: DesignAssets | Error = assets();
let loadFails = '';
vi.mock('../lib/api', () => {
  const client = {
    getDesignAssets: vi.fn(async () => { if (served instanceof Error) throw served; return served; }),
    commitDesign: vi.fn(async () => ({
      repos: [
        { repoPath: '/code/atlas-web', status: 'pushed', detail: 'Committed and pushed to origin/main', branch: 'main', commit: 'abc1234' },
        { repoPath: '/code/atlas-api', status: 'failed', detail: 'Not a git repository', branch: '', commit: '' },
      ],
      assets: assets({ repos: [{ repoPath: '/code/atlas-web', state: 'current', detail: 'The last commit holds the current design' }, { repoPath: '/code/atlas-api', state: 'unavailable', detail: 'Not a git repository' }] }),
    })),
    loadDesignPage: vi.fn(async (_p: string, target: string, name: string) => {
      if (loadFails) throw new Error(loadFails);
      return { notes: ['Scripts and embeds were removed: the page is kept as a static page.'], assets: assets({ pages: target === 'architecture' ? [] : [loadedPage('new', target as 'app' | 'system', name.replace(/\.html$/, ''))] }) };
    }),
    loadMockup: vi.fn(async (goalId: string) => { if (loadFails) throw new Error(loadFails); return { mockup: summary(goalId, 'ready'), notes: [] }; }),
    removeDesignPage: vi.fn(async () => ({ assets: assets() })),
    getFeatureMockup: vi.fn(async (goalId: string) => ({ mockup: features.find((f) => f.goalId === goalId)?.mockup ?? null, comparison: null })),
  };
  return { api: client, apiFor: () => client };
});
import { api } from '../lib/api';
import { DesignStage } from '../components/DesignStage';

const project = { id: 'p', name: 'Atlas', cartridges: ['/code/atlas-web'], primaryRepo: '/code/atlas-web', architecture: 'Two services.', hasArchitecturePage: true } as unknown as Project;
const agents = [] as Agent[];
const goals = features.map((f) => ({ id: f.goalId, name: f.name, projectId: 'p', origin: f.imported ? 'imported' : 'planned' })) as unknown as Goal[];
const show = (part: (typeof DESIGN_PARTS)[number] = 'app', onPart = vi.fn()) =>
  render(<DesignStage project={project} agents={agents} repos={['/code/atlas-web', '/code/atlas-api']} features={goals} version={0} onChanged={() => {}} part={part} onPart={onPart} />);

beforeEach(() => { vi.clearAllMocks(); served = assets(); loadFails = ''; });

describe('the Design stage', () => {
  it('is one place with three parts, in order: the app, the design system, the architecture', async () => {
    const onPart = vi.fn();
    show('app', onPart);
    const tabs = await screen.findAllByRole('tab');
    expect(tabs.map((t) => t.getAttribute('data-design-part'))).toEqual([...DESIGN_PARTS]);
    expect(tabs[0].textContent).toMatch(/2 of 6 screens drawn/);
    expect(tabs[1].textContent).toMatch(/Quiet Editorial/);
    expect(tabs[2].textContent).toMatch(/written/i);
    for (const [i, part] of DESIGN_PARTS.entries()) { fireEvent.click(tabs[i]); expect(onPart).toHaveBeenLastCalledWith(part); }
  });

  it.each(DESIGN_PARTS.map((part) => ({ part })))('the "$part" part shows its own asset, and only that one', async ({ part }) => {
    show(part);
    await screen.findAllByRole('tab');
    await waitFor(() => expect(api.getDesignAssets).toHaveBeenCalledWith('p'));
    expect(!!screen.queryByTestId('design-gallery')).toBe(part === 'app');
    expect(!!screen.queryByTestId('design-system-tab')).toBe(part === 'system');
    expect(!!screen.queryByTestId('architecture-tab')).toBe(part === 'architecture');
    expect(!!screen.queryByTestId('docs-bar')).toBe(part === 'architecture');
    if (part === 'architecture') expect(screen.getByTestId('refresh-from-code').getAttribute('data-initial')).toBe('architecture');
  });

  it.each(STATUSES.map((status) => ({ status, ...SCREENS[status] })))('a feature whose blueprint is "$status": in the gallery = $drawn', async ({ status, drawn }) => {
    show();
    const gallery = await screen.findByTestId('design-gallery');
    const card = gallery.querySelector(`[data-screen="g-${status}"]`);
    const waiting = gallery.querySelector(`[data-not-drawn="g-${status}"]`);
    expect(!!card).toBe(drawn);
    expect(!!waiting).toBe(!drawn);
    if (card) {
      const frame = card.querySelector('iframe')!;
      expect(frame.getAttribute('sandbox')).toBe('');
      expect(frame.getAttribute('src')).toBe(`/api/mockups/m-g-${status}/html`);
      expect(card.textContent).toContain(`Screen ${status}`);
    } else {
      expect(waiting!.textContent).toContain(`Screen ${status}`);
    }
  });

  it('a feature that was imported as already built, with no blueprint, is not asked for one', async () => {
    show();
    const gallery = await screen.findByTestId('design-gallery');
    expect(gallery.querySelector('[data-not-drawn="g-old"]')).toBeNull();
    expect(gallery.querySelector('[data-screen="g-old"]')).toBeNull();
  });

  it('opening a screen, drawn or not, shows that feature\'s Blueprint Bay: review, approve or draw it there', async () => {
    show();
    const gallery = await screen.findByTestId('design-gallery');
    for (const status of STATUSES) {
      const el = gallery.querySelector(`[data-screen="g-${status}"], [data-not-drawn="g-${status}"]`)!;
      fireEvent.click(el.tagName === 'BUTTON' ? el : within(el as HTMLElement).getByRole('button', { name: /^(draw|open)$/i }));
      expect(screen.getByTestId('blueprint-bay').getAttribute('data-goal')).toBe(`g-${status}`);
      fireEvent.click(screen.getByText('Back to all screens'));
      expect(screen.queryByTestId('blueprint-bay')).toBeNull();
    }
  });

  it('says for every repo whether it holds the design, and commits it to all of them on one click', async () => {
    show();
    const bar = await screen.findByTestId('design-in-repo');
    expect(bar.querySelector('[data-repo="/code/atlas-web"]')!.getAttribute('data-state')).toBe('behind');
    expect(bar.querySelector('[data-repo="/code/atlas-api"]')!.getAttribute('data-state')).toBe('none');
    fireEvent.click(within(bar).getByRole('button', { name: /commit the design/i }));
    await waitFor(() => expect(api.commitDesign).toHaveBeenCalledWith('p'));
    await waitFor(() => expect(bar.querySelector('[data-repo="/code/atlas-web"]')!.getAttribute('data-state')).toBe('current'));
    expect(bar.querySelector('[data-repo="/code/atlas-api"]')!.getAttribute('data-state')).toBe('unavailable');
    expect(bar.textContent).toContain('Committed and pushed to origin/main');
    expect(bar.textContent).toContain('Not a git repository');
  });

  it('the commit bar stays on every part, so the repo state is one glance away', async () => {
    for (const part of DESIGN_PARTS) {
      const { unmount } = show(part);
      expect(await screen.findByTestId('design-in-repo')).toBeTruthy();
      unmount();
    }
  });

  it('on a server that predates the one-set route, the gallery is still built (feature by feature) and committing says what it needs', async () => {
    served = new Error('Not found');
    show();
    const gallery = await screen.findByTestId('design-gallery');
    await waitFor(() => expect(gallery.querySelectorAll('[data-screen]').length).toBe(2));
    expect((api.getFeatureMockup as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]).sort()).toEqual(features.map((f) => f.goalId).sort());
    const bar = screen.getByTestId('design-in-repo');
    expect(within(bar).queryByRole('button', { name: /commit the design/i })).toBeNull();
    expect(bar.textContent).toMatch(/restart/i);
  });
});

/**
 * REQUESTED: "we should be able to load an html into any of the design items in case it was designed
 * out of the neoncore process. For example I have a grid (gridlight manager) design"
 *
 * Set-based: LOADS names every item a page can be loaded into (a Record over DesignLoadTarget, so a
 * new target fails to compile until it is placed): where its control is, and what loading calls.
 */
const FILE = () => new File(['<h1>Gridlight Manager</h1>'], 'Gridlight Manager.html', { type: 'text/html' });
const LOADS: Record<DesignLoadTarget, { part: (typeof DESIGN_PARTS)[number]; open?: string; replaces: boolean; called: () => unknown[] | undefined }> = {
  app: { part: 'app', replaces: false, called: () => (api.loadDesignPage as ReturnType<typeof vi.fn>).mock.calls[0] },
  system: { part: 'system', replaces: false, called: () => (api.loadDesignPage as ReturnType<typeof vi.fn>).mock.calls[0] },
  architecture: { part: 'architecture', replaces: true, called: () => (api.loadDesignPage as ReturnType<typeof vi.fn>).mock.calls[0] },
  feature: { part: 'app', open: 'g-none', replaces: false, called: () => (api.loadMockup as ReturnType<typeof vi.fn>).mock.calls[0] },
};
const TARGETS = Object.keys(LOADS) as DesignLoadTarget[];
const HTML = '<h1>Gridlight Manager</h1>';
const expected = (target: DesignLoadTarget, goal = 'g-none') => (target === 'feature' ? [goal, 'Gridlight Manager.html', HTML] : ['p', target, 'Gridlight Manager.html', HTML]);

/** The file control of one item, with the feature opened first when the item is a feature's screen. */
async function control(target: DesignLoadTarget, openGoal?: string): Promise<{ input: HTMLInputElement; unmount: () => void }> {
  const { part, open } = LOADS[target];
  const { unmount, container } = show(part);
  await waitFor(() => expect(api.getDesignAssets).toHaveBeenCalled());
  const goal = openGoal ?? open;
  let scope = `[data-load-target="${target}"]`;
  if (goal) {
    const gallery = await screen.findByTestId('design-gallery');
    await waitFor(() => expect(gallery.querySelector(`[data-screen="${goal}"], [data-not-drawn="${goal}"]`)).toBeTruthy());
    const el = gallery.querySelector(`[data-screen="${goal}"], [data-not-drawn="${goal}"]`)!;
    fireEvent.click(el.tagName === 'BUTTON' ? el : within(el as HTMLElement).getByRole('button', { name: /^(draw|open)$/i }));
    await screen.findByTestId('blueprint-bay');
    scope = `[data-opened-screen="${goal}"] ${scope}`;
  }
  await waitFor(() => expect(container.querySelector(`input[type="file"]${scope.includes(' ') ? '' : scope}`)).toBeTruthy());
  return { input: container.querySelector(scope.includes(' ') ? `${scope.split(' ')[0]} input[type="file"]${scope.split(' ')[1]}` : `input[type="file"]${scope}`)!, unmount };
}

describe('loading a design made outside NeonCore', () => {
  it.each(TARGETS.map((target) => ({ target })))('"$target" takes an HTML file: it is sent with its name, and what was done to it is said', async ({ target }) => {
    const { input } = await control(target);
    expect(input.getAttribute('accept')).toMatch(/\.html/);
    fireEvent.change(input, { target: { files: [FILE()] } });
    if (LOADS[target].replaces) {
      const ask = await screen.findByTestId('load-replace');
      expect(ask.textContent).toMatch(/replace/i);
      expect(LOADS[target].called()).toBeUndefined();
      fireEvent.click(within(ask).getByRole('button', { name: /^replace/i }));
    }
    await waitFor(() => expect(LOADS[target].called()).toEqual(expected(target)));
    const said = await screen.findByTestId('load-said');
    expect(said.textContent).toContain('Gridlight Manager.html');
    if (target !== 'feature') expect(said.textContent).toMatch(/scripts and embeds were removed/i);
  });

  it.each(TARGETS.map((target) => ({ target })))('"$target": a file the server refuses is said, with the reason', async ({ target }) => {
    loadFails = 'this is not an HTML page';
    const { input } = await control(target);
    fireEvent.change(input, { target: { files: [FILE()] } });
    if (LOADS[target].replaces) fireEvent.click(within(await screen.findByTestId('load-replace')).getByRole('button', { name: /^replace/i }));
    const said = await screen.findByTestId('load-said');
    expect(said.textContent).toMatch(/not loaded/i);
    expect(said.textContent).toContain('this is not an HTML page');
  });

  it('what is replaced is asked first, and Cancel sends nothing: the architecture page, and a feature that already has a screen', async () => {
    for (const [target, goal] of [['architecture', undefined], ['feature', 'g-approved'], ['feature', 'g-ready']] as const) {
      const { input, unmount } = await control(target, goal);
      fireEvent.change(input, { target: { files: [FILE()] } });
      const ask = await screen.findByTestId('load-replace');
      fireEvent.click(within(ask).getByRole('button', { name: /cancel/i }));
      expect(screen.queryByTestId('load-replace')).toBeNull();
      expect(api.loadDesignPage).not.toHaveBeenCalled();
      expect(api.loadMockup).not.toHaveBeenCalled();
      unmount();
      vi.clearAllMocks();
    }
  });

  it('a feature that is not drawn can be given a screen from its row, without opening it', async () => {
    show('app');
    const gallery = await screen.findByTestId('design-gallery');
    for (const status of STATUSES.filter((s) => !SCREENS[s].drawn)) {
      await waitFor(() => expect(gallery.querySelector(`[data-not-drawn="g-${status}"] input[type="file"][data-load-target="feature"]`)).toBeTruthy());
      fireEvent.change(gallery.querySelector(`[data-not-drawn="g-${status}"] input[type="file"]`)!, { target: { files: [FILE()] } });
      await waitFor(() => expect((api.loadMockup as ReturnType<typeof vi.fn>).mock.calls.some((c) => c[0] === `g-${status}`)).toBe(true));
    }
  });

  it.each((['app', 'system'] as const).map((part) => ({ part })))('pages loaded into "$part" are shown there, sandboxed, opened full size, and removed after a second click', async ({ part }) => {
    served = assets({ pages: [loadedPage('pg-app', 'app', 'Gridlight Manager'), loadedPage('pg-sys', 'system', 'Style guide')] });
    show(part);
    const mine = part === 'app' ? 'pg-app' : 'pg-sys', other = part === 'app' ? 'pg-sys' : 'pg-app';
    await waitFor(() => expect(document.querySelector(`[data-loaded-page="${mine}"]`)).toBeTruthy());
    expect(document.querySelector(`[data-loaded-page="${other}"]`)).toBeNull();
    const card = document.querySelector(`[data-loaded-page="${mine}"]`) as HTMLElement;
    const frame = card.querySelector('iframe')!;
    expect(frame.getAttribute('sandbox')).toBe('');
    expect(frame.getAttribute('src')).toBe(`/api/design-assets/pages/${mine}/html`);
    fireEvent.click(card);
    const view = await screen.findByTestId('loaded-page-open');
    expect(view.querySelector('iframe')!.getAttribute('sandbox')).toBe('');
    fireEvent.click(within(view).getByRole('button', { name: /^remove$/i }));
    expect(api.removeDesignPage).not.toHaveBeenCalled();
    fireEvent.click(within(view).getByRole('button', { name: /remove it/i }));
    await waitFor(() => expect(api.removeDesignPage).toHaveBeenCalledWith('p', mine));
    await waitFor(() => expect(screen.queryByTestId('loaded-page-open')).toBeNull());
  });

  it('on a server that predates loading, no part offers it', async () => {
    served = new Error('Not found');
    for (const part of DESIGN_PARTS) {
      const { unmount } = show(part);
      await waitFor(() => expect(screen.getByTestId('design-in-repo').textContent).toMatch(/restart/i));
      expect(document.querySelector('input[type="file"]')).toBeNull();
      unmount();
    }
  });
});
