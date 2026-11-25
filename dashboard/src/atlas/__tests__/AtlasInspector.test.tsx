/**
 * CodeAtlas 2, T9 — the Inspector (docs/codeatlas-starmap/plan.md; contract.ts):
 *   file     Path, Language, Lines, Complexity, Commits, Authors, Main author, Last changed (UTC date)
 *            as dt/dd; "Depends on" / "Used by" list exactly the file-level import + call links, each
 *            entry selecting its file; unresolved connections are counted, not listed
 *   symbol   Name, Kind, Line, Complexity, and its file (which selects the file)
 *   system   the folder and how many files it holds
 *   text     names from the repo are text — markup in a name is shown literally, never rendered
 *   close    the Close button closes it
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import type { StarmapPayload } from '@neoncore/client';
import { buildScene } from '../scene';
import { AtlasInspector } from '../../components/AtlasInspector';

afterEach(cleanup);
const EVIL = '<img src=x onerror=alert(1)>';
const f = (path: string, o: Partial<StarmapPayload['files'][number]> = {}) => ({ path, language: 'ts', loc: 13, complexity: 4, commits: 7, authors: 2, mainAuthor: 'bob@t', mainAuthorShare: 0.6, firstSeen: 1767225600, lastChanged: 1767729600, fanIn: 1, fanOut: 2, x: 0, y: 0, r: 3, ...o });
const P: StarmapPayload = {
  mapId: 'm', builtFrom: { commit: 'c' },
  files: [f('src/orders.ts'), f('src/customers.ts'), f('src/logger.ts'), f('src/index.ts'), f('src/util/x.ts')],
  systems: [{ path: 'src', parent: null, x: 0, y: 0, r: 30 }, { path: 'src/util', parent: 'src', x: 5, y: 5, r: 5 }],
  symbols: [
    { id: 'src/orders.ts#placeOrder', file: 'src/orders.ts', name: 'placeOrder', kind: 'function', line: 3, loc: 5, complexity: 2 },
    { id: 'src/orders.ts#evil', file: 'src/orders.ts', name: EVIL, kind: 'function', line: 9, loc: 1, complexity: 1 },
    { id: 'src/customers.ts#find', file: 'src/customers.ts', name: 'find', kind: 'function', line: 1, loc: 2, complexity: 1 },
  ],
  edges: [
    { from: 'src/orders.ts', to: 'src/customers.ts', kind: 'import', certainty: 'resolved' },
    { from: 'src/orders.ts#placeOrder', to: 'src/logger.ts', kind: 'call', certainty: 'resolved' },
    { from: 'src/index.ts', to: 'src/orders.ts', kind: 'import', certainty: 'resolved' },
    { from: 'src/customers.ts#find', to: 'src/orders.ts#placeOrder', kind: 'call', certainty: 'resolved' },
    { from: 'src/util/x.ts', to: 'src/orders.ts', kind: 'reference', certainty: 'resolved' },
  ],
  unresolvedEdges: 1, cycles: [], hotspots: [], coupling: [],
};
const scene = buildScene(P);
const field = (label: string) => {
  const dt = screen.getAllByRole('term').find((e) => e.textContent?.trim() === label);
  expect(dt, `no ${label}`).toBeTruthy();
  return (dt!.nextElementSibling as HTMLElement).textContent?.trim();
};
const ids = (testId: string) => [...screen.getByTestId(testId).querySelectorAll('[data-id]')].map((e) => e.getAttribute('data-id')).sort();

describe('the Inspector', () => {
  it('a file: its details and exactly its import/call links both ways; an entry selects its file', () => {
    const onSelect = vi.fn();
    render(<AtlasInspector scene={scene} selected="src/orders.ts" onSelect={onSelect} onClose={() => {}} />);
    const aside = screen.getByRole('complementary', { name: 'Inspector' });
    expect(aside).toBeTruthy();
    expect(field('Path')).toBe('src/orders.ts');
    expect(field('Language')).toBe('ts');
    expect(field('Lines')).toBe('13');
    expect(field('Complexity')).toBe('4');
    expect(field('Commits')).toBe('7');
    expect(field('Authors')).toBe('2');
    expect(field('Main author')).toBe('bob@t');
    expect(field('Last changed')).toContain(new Date(1767729600 * 1000).toISOString().slice(0, 10));
    expect(ids('inspector-depends-on')).toEqual(['src/customers.ts', 'src/logger.ts']);
    expect(ids('inspector-used-by')).toEqual(['src/customers.ts', 'src/index.ts']);
    fireEvent.click(within(screen.getByTestId('inspector-used-by')).getByText('src/index.ts'));
    expect(onSelect).toHaveBeenCalledWith('src/index.ts');
  });

  it('a symbol: name, kind, line, complexity; its file selects the file; markup in a name is literal text', () => {
    const onSelect = vi.fn();
    const { container } = render(<AtlasInspector scene={scene} selected="src/orders.ts#evil" onSelect={onSelect} onClose={() => {}} />);
    expect(field('Name')).toBe(EVIL);
    expect(field('Kind')).toBe('function');
    expect(field('Line')).toBe('9');
    expect(field('Complexity')).toBe('1');
    expect(container.querySelector('img')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'src/orders.ts' }));
    expect(onSelect).toHaveBeenCalledWith('src/orders.ts');
  });

  it('a system: the folder and its file count; Close closes', () => {
    const onClose = vi.fn();
    render(<AtlasInspector scene={scene} selected="src" onSelect={() => {}} onClose={onClose} />);
    expect(field('Folder')).toBe('src');
    expect(field('Files')).toBe('5');
    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    expect(onClose).toHaveBeenCalled();
  });

  it('nothing selected (or an unknown id) renders nothing', () => {
    const { container } = render(<AtlasInspector scene={scene} selected={null} onSelect={() => {}} onClose={() => {}} />);
    expect(container.innerHTML).toBe('');
    cleanup();
    const again = render(<AtlasInspector scene={scene} selected="nope.ts" onSelect={() => {}} onClose={() => {}} />);
    expect(again.container.innerHTML).toBe('');
  });
});
