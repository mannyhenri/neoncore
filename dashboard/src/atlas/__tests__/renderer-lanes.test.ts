/**
 * The renderer itself, on a stub WebGL2 context (todos/codeatlas-starmap/p2.md):
 *   lanes follow the zoom   the hyperlane vertices in the line buffer end at the stars' drawn edges
 *                           for the CURRENT zoom — after every zoom change, not only the zoom they
 *                           were first built at
 *   clearScene              forgets the map and blanks the canvas, so a previous map is never left
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { StarmapPayload } from '@neoncore/client';
import { AtlasRenderer } from '../renderer';
import { buildScene } from '../scene';
import { laneEnds } from '../camera';
import { styleForTheme } from '../style';

/** Every GL call is a no-op that remembers what each buffer was last filled with, and every clear. */
function stubGl() {
  const data = new Map<unknown, Float32Array>();
  let bound: unknown = null;
  const clears: number[] = [];
  const gl = new Proxy({} as Record<string, unknown>, {
    get(_t, k: string) {
      if (k === 'bindBuffer') return (_target: number, b: unknown) => { bound = b; };
      if (k === 'bufferData') return (_target: number, d: Float32Array) => { data.set(bound, d); };
      if (k === 'clear') return (bits: number) => { clears.push(bits); };
      if (k === 'createBuffer' || k === 'createVertexArray' || k === 'createShader' || k === 'createProgram' || k === 'getUniformLocation') return () => ({});
      if (/^[A-Z_0-9]+$/.test(k)) return 1;
      return () => true;
    },
  });
  return { gl, data, clears };
}

function makeRenderer() {
  const { gl, data, clears } = stubGl();
  const canvas = { getContext: () => gl, addEventListener() {}, removeEventListener() {}, width: 0, height: 0 } as unknown as HTMLCanvasElement;
  const r = new AtlasRenderer(canvas, null, styleForTheme());
  r.setViewport({ width: 800, height: 600 });
  return { r, data, clears };
}

const file = (path: string, x: number, r: number) => ({
  path, language: 'ts', loc: 10, complexity: 1, commits: 1, authors: 1, mainAuthor: null, mainAuthorShare: 0,
  firstSeen: null, lastChanged: null, fanIn: 0, fanOut: 0, x, y: 0, r,
});
const payload = {
  mapId: 'm', builtFrom: { commit: null }, systems: [], symbols: [], unresolvedEdges: 0, cycles: [], hotspots: [], coupling: [],
  files: [file('a.ts', 0, 10), file('b.ts', 1000, 4)],
  edges: [{ from: 'a.ts', to: 'b.ts', kind: 'import', certainty: 'resolved' }],
} as unknown as StarmapPayload;

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});
});

describe('the renderer', () => {
  it('rebuilds the hyperlanes to the drawn star edges after every zoom change', () => {
    const { r, data } = makeRenderer();
    const scene = buildScene(payload);
    r.setScene(scene);
    r.setLinks({ lanes: scene.lanesOf('a.ts'), arcs: [], highlighted: [], selected: 'a.ts' });
    const lineBuf = (r as unknown as { lines: { buf: unknown } }).lines.buf;
    const [a, b] = scene.stars;
    for (const zoom of [0.3, 2, 14, 40]) {
      r.setCamera({ x: 500, y: 0, zoom });
      (r as unknown as { draw(): void }).draw();
      const got = [...data.get(lineBuf)!].slice(0, 4);
      const want = laneEnds(a, b, zoom, 1.4);
      got.forEach((v, i) => expect(v, `zoom ${zoom} vertex ${i}`).toBeCloseTo(want[i], 3));
    }
  });

  it('clearScene forgets the map and blanks the canvas', () => {
    const { r, clears } = makeRenderer();
    r.setScene(buildScene(payload));
    const before = clears.length;
    r.clearScene();
    expect(r.scene).toBeNull();
    expect(r.lanes).toEqual([]);
    expect(clears.length).toBe(before + 1);
  });
});
