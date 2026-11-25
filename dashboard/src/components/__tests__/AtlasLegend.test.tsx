/**
 * The legend shows what the CURRENT lens says its colours mean (todos/codeatlas-starmap/p2.md): a new
 * categorical lens brings its own entries in its own file, and never inherits the ownership authors.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import type { StarmapPayload } from '@neoncore/client';
import { Legend } from '../AtlasPanel';
import { ownership } from '../../atlas/lenses/ownership';
import type { Lens } from '../../atlas/lenses';

afterEach(cleanup);

const file = (path: string, mainAuthor: string | null) => ({
  path, language: 'ts', loc: 10, complexity: 1, commits: 1, authors: 1, mainAuthor, mainAuthorShare: 1,
  firstSeen: null, lastChanged: null, fanIn: 0, fanOut: 0, x: 0, y: 0, r: 1,
});
const payload = {
  mapId: 'm', builtFrom: { commit: null }, systems: [], symbols: [], edges: [], unresolvedEdges: 0, cycles: [], hotspots: [], coupling: [],
  files: [file('a.ts', 'ada@example.com'), file('b.ts', 'ada@example.com'), file('c.ts', 'bob@example.com')],
} as unknown as StarmapPayload;

const language: Lens = {
  id: 'language', label: 'Language', explain: 'Each colour is a language.', kind: 'categorical', scale: ['#111111', '#222222'],
  value: () => null, colours: (p) => ({ colours: p.files.map(() => '#111111'), brightness: p.files.map(() => 1) }),
  ranked: () => [], arcs: () => [], format: String,
  legend: () => [{ label: 'TypeScript', colour: '#111111' }, { label: 'Python', colour: '#222222' }],
};

describe('the Atlas legend', () => {
  it('shows a categorical lens its own entries, not the ownership authors', () => {
    render(<Legend lens={language} payload={payload} />);
    expect(screen.getByText('TypeScript')).toBeTruthy();
    expect(screen.getByText('Python')).toBeTruthy();
    expect(screen.queryByText('ada@example.com')).toBeNull();
  });

  it('shows the ownership lens its authors, most files first', () => {
    render(<Legend lens={ownership} payload={payload} />);
    const items = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toEqual(['ada@example.com', 'bob@example.com']);
  });
});
