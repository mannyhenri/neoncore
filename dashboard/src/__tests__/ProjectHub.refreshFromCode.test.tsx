import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import type { Project, ProjectSpec } from '../types';

/**
 * REQUESTED (NeonCore 2.0 plan, §6 Spec and Architecture):
 *   - "Spec = what the product does and whether it's proven. Architecture = how it's built. Label them that way."
 *   - "Replace the four 'Generate with AI' buttons with one 'Refresh from code'."
 *   - "Generate the architecture diagram page from the notes so the two stay in sync."
 *
 * SET-BASED: the tabs that read the codebase (Spec, Changelog, Architecture) each had their own
 * "✦ Generate with AI" panel; none may keep one. The single Refresh from code panel offers every part
 * read from the code. (Roadmap's "Plan from a document" reads an uploaded document, not the code — it stays.)
 */
const spec: ProjectSpec = {
  generatedAt: '', project: { id: 'p', name: 'P', description: '', repos: [], mainRepo: '', color: '' }, architecture: '',
  features: [], groups: [],
  totals: { features: 0, existing: 0, planned: 0, inProgress: 0, delivered: 0, done: 0, paused: 0, verified: 0, gaps: 0, intentOnly: 0 },
};
vi.mock('../lib/api', () => {
  const client = {
    getProjectImports: vi.fn(async () => []),
    getProjectSpec: vi.fn(async () => spec),
    getProjectChangelog: vi.fn(async () => ({ entries: [] })),
    getArchitecturePage: vi.fn(async () => ({ html: '<h1>How it is built</h1>' })),
  };
  return { api: client, apiFor: () => client };
});

import { SpecTab, ChangelogTab, ArchitectureTab, RefreshFromCode } from '../components/ProjectHub';

const project = (over: Partial<Project> = {}) => ({ id: 'p', name: 'P', cartridges: ['/r'], primaryRepo: '/r', architecture: '', ...over }) as unknown as Project;
const GENERATE = /generate with ai|generate the architecture|regenerate|write the spec|fill in history|write the changelog|refresh from code/i;

describe('one Refresh from code instead of a Generate with AI panel per tab', () => {
  const TABS: [string, () => ReactElement, string][] = [
    ['Spec', () => <SpecTab project={project()} version={0} onOpenFeature={() => {}} />, 'planned features done'],
    ['Changelog', () => <ChangelogTab project={project()} version={0} onChanged={() => {}} />, '+ Add an entry'],
    ['Architecture', () => <ArchitectureTab project={project()} version={0} onChanged={() => {}} />, 'Planner notes'],
  ];
  for (const [name, el, loaded] of TABS) {
    it(`the ${name} tab has no generate panel of its own`, async () => {
      render(el());
      await waitFor(() => expect(screen.getAllByText(loaded, { exact: false }).length).toBeGreaterThan(0));
      expect(screen.queryAllByRole('button', { name: GENERATE })).toHaveLength(0);
      expect(screen.queryAllByRole('heading', { name: GENERATE })).toHaveLength(0);
    });
  }

  it('the one panel has one button and offers every part read from the code, ticking only what it is given', () => {
    render(<RefreshFromCode project={project()} agents={[]} version={0} onChanged={() => {}} initial={['changelog']} />);
    expect(screen.getAllByRole('button', { name: /refresh from code/i })).toHaveLength(1);
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    const labels = boxes.map((b) => b.closest('label')!.textContent!.trim());
    expect(labels).toEqual(['Architecture', 'Existing features + specs', 'Changelog', 'Backlog']);
    expect(boxes.filter((b) => b.checked).map((b) => b.closest('label')!.textContent!.trim())).toEqual(['Changelog']);
  });
});

describe('labelled by the question each answers', () => {
  it('Spec: what the product does, and whether it is proven', async () => {
    render(<SpecTab project={project()} version={0} onOpenFeature={() => {}} />);
    await waitFor(() => expect(screen.getByRole('heading', { name: /what the product does.*whether it.s proven/i })).toBeTruthy());
  });
  it('Architecture: how it is built', () => {
    render(<ArchitectureTab project={project()} version={0} onChanged={() => {}} />);
    expect(screen.getByRole('heading', { name: /how it.s built/i })).toBeTruthy();
  });
});

describe('the diagram page and the notes stay in sync', () => {
  it('says so when the notes changed after the page was drawn', async () => {
    const { container } = render(<ArchitectureTab project={project({ hasArchitecturePage: true, architecturePageStale: true, architecture: 'edited' })} version={0} onChanged={() => {}} />);
    await waitFor(() => expect(container.querySelector('iframe')).toBeTruthy());
    expect(screen.getByText(/notes changed since this page was drawn/i)).toBeTruthy();
  });
  it('says nothing when they agree', async () => {
    const { container } = render(<ArchitectureTab project={project({ hasArchitecturePage: true, architecturePageStale: false })} version={0} onChanged={() => {}} />);
    await waitFor(() => expect(container.querySelector('iframe')).toBeTruthy());
    expect(screen.queryByText(/notes changed since this page was drawn/i)).toBeNull();
  });
});
