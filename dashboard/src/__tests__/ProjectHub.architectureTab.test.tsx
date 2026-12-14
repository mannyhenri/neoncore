import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Project } from '../types';

/**
 * REQUESTED: "for the architecture generation, I'd like instead of doing an MD to generate an
 * artifact that shows in the architecture tab. and don't ask to generate everything there."
 *
 * The tab shows the generated page in a sandboxed frame (no permissions: the page is written by a
 * cartridge). Since the 2.0 plan the page is drawn through the one ✦ Refresh from code panel above the
 * tabs (ProjectHub.refreshFromCode.test.tsx); on this tab that panel ticks the architecture ONLY, so it
 * still does not ask to generate everything here.
 */
const mocks = vi.hoisted(() => ({ getArchitecturePage: vi.fn(async () => ({ html: '<h1>How it is built</h1><svg></svg>' })) }));
vi.mock('../lib/api', () => {
  const client = { getProjectImports: vi.fn(async () => []), getArchitecturePage: mocks.getArchitecturePage };
  return { api: client, apiFor: () => client };
});

import { ArchitectureTab, REFRESH_INITIAL } from '../components/ProjectHub';

const project = (over: Partial<Project>) => ({ id: 'p', name: 'P', cartridges: ['/r'], primaryRepo: '/r', architecture: '', ...over }) as unknown as Project;

describe('the Architecture tab', () => {
  it('asks for the architecture only — Refresh from code ticks nothing else on this tab', () => {
    expect(REFRESH_INITIAL.architecture).toEqual(['architecture']);
    render(<ArchitectureTab project={project({})} version={0} onChanged={() => {}} />);
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.getByText(/Not drawn yet: ✦ Refresh from code above, with Architecture ticked, draws it\./)).toBeTruthy();
  });

  it('shows the generated page in a frame with no permissions', async () => {
    const { container } = render(<ArchitectureTab project={project({ hasArchitecturePage: true })} version={0} onChanged={() => {}} />);
    await waitFor(() => expect(container.querySelector('iframe')).toBeTruthy());
    const frame = container.querySelector('iframe')!;
    expect(frame.getAttribute('sandbox')).toBe('');
    expect(frame.getAttribute('srcdoc')).toContain('How it is built');
  });
});
