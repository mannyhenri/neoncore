/**
 * A8 — fixtures/README.md's ```json codeatlas-expected block: the answers the locked AC-1/2/3 compare
 * the map against. Its lists were written by hand from the generator's source; here they are held to
 * account three ways:
 *   · it parses exactly as the locked acceptance helper parses it (one block, { ts, py });
 *   · its counts agree with its own lists, and its file count with the repo;
 *   · the engine's plugins, graph and history produce exactly it — so a disagreement is caught here,
 *     in the package suite, not first in the locked tests.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadProject } from '../src/project.ts';
import { PLUGINS } from '../src/plugins/index.ts';
import { computeGraph } from '../src/graph.ts';
import { mineHistory } from '../src/history.ts';
import type { EdgeRecord } from '../src/plugin.ts';

const README = path.resolve(import.meta.dirname, '..', 'fixtures', 'README.md');
const key = (e: EdgeRecord) => `${e.kind} ${e.from} -> ${e.certainty === 'unresolved' ? '?' : e.to}`;

function readExpected() {
  const blocks = [...fs.readFileSync(README, 'utf8').matchAll(/```json codeatlas-expected\s*\n([\s\S]*?)\n```/g)];
  expect(blocks.length).toBe(1);
  return JSON.parse(blocks[0][1]);
}

describe('fixtures/README.md expected results', () => {
  const out = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-expected-')));
  execFileSync(process.execPath, [path.resolve(import.meta.dirname, '..', 'fixtures', 'generate.mjs'), out]);

  for (const lang of ['ts', 'py'] as const) {
    describe(lang, () => {
      it('is internally consistent', () => {
        const w = readExpected()[lang];
        expect(w.symbols).toBe(w.symbolIds.length);
        expect(w.connections).toBe(w.resolvedEdges.length + w.unresolvedEdges.length);
        expect(new Set(w.symbolIds).size).toBe(w.symbolIds.length);
        expect(new Set(w.resolvedEdges).size).toBe(w.resolvedEdges.length);
        expect(w.unresolvedEdges.length).toBeGreaterThan(0);
        for (const e of w.unresolvedEdges) expect(e).toMatch(/^call \S+ -> \?$/);
      });

      it('matches what the engine finds', async () => {
        const w = readExpected()[lang];
        const repo = path.join(out, lang);
        const project = await loadProject(repo);
        const files = project.files.filter((f) => project.facts(f));
        expect(files.length).toBe(w.files);
        const symbols = files.flatMap((f) => project.facts(f)!.symbols.map((s) => s.id));
        expect(symbols.sort()).toEqual([...w.symbolIds].sort());
        const { edges } = await PLUGINS[lang]!.resolve(project, new Set(files));
        expect(edges.filter((e) => e.certainty === 'resolved').map(key).sort()).toEqual([...w.resolvedEdges].sort());
        expect(edges.filter((e) => e.certainty === 'unresolved').map(key).sort()).toEqual([...w.unresolvedEdges].sort());

        const graph = computeGraph(files, symbols, edges);
        expect(graph.cycles).toEqual([[...w.cycle].sort()]);
        const fileOf = (id: string) => id.split('#')[0];
        const linkedPairs = new Set(edges.filter((e) => e.to).map((e) => [fileOf(e.from), fileOf(e.to!)].sort().join('\0')));
        const history = await mineHistory(repo, {
          files, complexity: Object.fromEntries(files.map((f) => [f, project.facts(f)!.complexity])),
          linked: (a, b) => linkedPairs.has([a, b].sort().join('\0')),
        });
        expect(history.hotspots[0].file).toBe(w.hotspot);
        expect(history.coupling.filter((c) => c.hidden).map((c) => [c.a, c.b])).toEqual([[...w.coupledPair].sort()]);
        expect(history.singleAuthor).toEqual([w.singleAuthor]);
      });
    });
  }
});
