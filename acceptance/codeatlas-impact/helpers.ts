/**
 * CODEATLAS 4 — CHANGE IMPACT — ACCEPTANCE CONTRACT (docs/codeatlas-impact). Locked: the build must
 * meet it as written. The CodeAtlas 1 contract (acceptance/codeatlas-map/helpers.ts: ids, edges, the
 * atlas file, the /api/atlas routes), the CodeAtlas 2 contract (acceptance/codeatlas-starmap/
 * contract.ts: the starmap payload, window.__neoncoreAtlas) and the CodeAtlas 3 contract
 * (acceptance/codeatlas-meaning/helpers.ts: <repo-data> quoting, the probe's select(id)) still hold.
 *
 * ── What a change affects ────────────────────────────────────────────────────────────────────
 *   The CHANGED items of a query are symbol ids and file ids. A diff hunk resolves to every symbol
 *   whose line..endLine (in the map) it touches; a hunk that touches no symbol resolves to its file.
 *   AFFECTED = every SYMBOL that depends on a changed item at any depth, by following RESOLVED edges
 *   (call, import, inheritance, reference) backwards — from a symbol to what uses it, from a file to
 *   what imports it. A file reached this way contributes its symbols; a file with no symbol
 *   contributes nothing to `affected`. Unresolved edges are never followed. Changed items are never
 *   listed as affected. distance = the fewest hops from a changed item; path = the changed item,
 *   then each symbol on one shortest route, ending with the affected symbol itself.
 *   ALSO CHECK = files that co-change in git history with a changed item's file (CodeAtlas 1's
 *   coupling: ≥ minShared commits together), excluding the changed items' own files. Never counted
 *   as affected.
 *   RETEST = the map's test files (a path under a test/ or __tests__/ folder, or named *.test.*,
 *   *.spec.*, test_*.py, *_test.*) that are listed for one of two reasons:
 *     'graph'    the test file, or one of its symbols, has a resolved edge to an affected or changed
 *                symbol or to a file that holds one;
 *     'history'  it co-changes in git history with a changed item's file or an affected symbol's file;
 *     'both'     both.  A test file with neither reason is not listed.
 *   RISK = { score: integer 0..100, band 'Low' | 'Medium' | 'High', breakdown, coverage, summary }.
 *   breakdown lists what raised the score, one entry per factor: 'fanIn', 'blastRadius',
 *   'complexity', 'churn', 'authors', and 'coverage' ONLY when a coverage file was read. A coverage
 *   file is an lcov file (lcov.info, *.lcov) or Istanbul JSON (coverage-final.json,
 *   coverage-summary.json) found in the mapped repo's working tree — read, never produced: no test
 *   command and no code of the repo is ever run. Without one, coverage = 'unknown' and the summary
 *   says "coverage unknown". Less covered changed code scores higher, all else equal.
 *
 * ── The server: added to server/src/routes/atlas.ts (mounted at /api/atlas) ──────────────────
 *   POST /api/atlas/:id/impact   body: ONE change input → 200 ImpactResult
 *        { symbol: "<symbol id>" } | { file: "<file id>" } | { workingTree: true }   (git diff vs HEAD)
 *        | { range: "<rev>...<rev>" | "<rev>..<rev>" } | { diff: "<unified diff text>" }
 *        400 for none, two, or an id that is not in the map.
 *   POST /api/atlas/impact       body: { repoPath: "<absolute path>" } | { mapId } plus ONE change input
 *        → 200 ImpactResult, for agents: a repo with no map is mapped first; a map whose builtFrom
 *        commit is not the repo's HEAD is refreshed first. Either way the answer carries `map`.
 *   Both answer the same ImpactResult for the same map and the same change. Neither writes to the
 *   repo: files, index and refs are byte-identical afterwards (git reads only).
 *
 * ── MCP: server/src/mcp-server.ts lists the tool neoncore_atlas_impact ───────────────────────
 *   arguments { repoPath? , mapId?, symbol?, file?, workingTree?, range?, diff? } — what POST
 *   /api/atlas/impact takes; it returns ONE text content holding the ImpactResult as JSON.
 *
 * ── The planner and the Work Standard ────────────────────────────────────────────────────────
 *   When a pipeline stage running the "CE: Phase 2 — Plan" workflow is launched, its run's context
 *   (workflows.initial_context) has a section starting "## Change impact". It names
 *   neoncore_atlas_impact. For the files (written as their path) and symbols (written as `name()`,
 *   `name` in backticks, or the full symbol id) that the feature's brief names AND that are in the
 *   map of the stage's repo, it gives the affected symbols, the risk band and the retest files —
 *   every id and path from the repo inside <repo-data …>…</repo-data> elements. Plain words of the
 *   brief ("a", "main", "data") are not names. When nothing is named, the section says
 *   "No impact found" and the stage launches anyway.
 *   docs/WORK-STANDARD.md (its SCOPE step, "### 1. SCOPE" up to "### 2.") and the standard injected
 *   into dispatched prompts (WORK_STANDARD_SHORT, exported by server/src/lib/work-standard.ts and
 *   appended by server/src/lib/send-command.ts) — in its SCOPE line — both name neoncore_atlas_impact.
 *
 * ── The dashboard (the Atlas) ────────────────────────────────────────────────────────────────
 *   The Inspector (complementary "Inspector") of a selected symbol or file has a button "Impact":
 *   it POSTs /api/atlas/:id/impact { symbol } (or { file }) and shows the result.
 *   A tab "Impact" holds a textbox named /diff/i and a button "Show impact" that POSTs { diff };
 *   (choosing the working tree or a range is there too, not tested here).
 *   The result: data-testid="atlas-impact" holds the score, the band, one [data-factor="<factor>"]
 *   per breakdown entry, one [data-also-check="<file>"] per also-check file and one
 *   [data-retest="<file>"][data-why="graph|history|both"] per retest file. Clicking an also-check
 *   or retest item selects that file's star.
 *   The shockwave: the probe's scene() gains `impact: { id: string; distance: number }[]` — the
 *   affected symbols lit SO FAR. They light outward by distance: no symbol at distance n+1 is lit
 *   before every symbol at distance n is, and not in the same frame.
 */
import '../codeatlas-map/setup-env.ts';
import fs from 'node:fs';
import path from 'node:path';
import { call, commitAll, git, mapVia, tmp, writeRepo } from '../codeatlas-map/helpers.ts';

export { call, engine, exitWhenDone, git, snapshot, tmp } from '../codeatlas-map/helpers.ts';

// ── the contract's types ─────────────────────────────────────────────────────────────────────
export type Factor = 'fanIn' | 'blastRadius' | 'complexity' | 'churn' | 'authors' | 'coverage';
export interface ImpactResult {
  map: { id: string; madeAt: string; commit: string | null };
  changed: string[];
  affected: { id: string; distance: number; path: string[] }[];
  alsoCheck: { file: string; together: number }[];
  risk: {
    score: number; band: 'Low' | 'Medium' | 'High'; coverage: 'known' | 'unknown'; summary: string;
    breakdown: { factor: Factor; points: number; detail: string }[];
  };
  retest: { file: string; why: 'graph' | 'history' | 'both' }[];
}
export type ChangeInput = { symbol: string } | { file: string } | { workingTree: true } | { range: string } | { diff: string };

// ── the practice repo ────────────────────────────────────────────────────────────────────────
//   main() → a() → b() → c()      (calls and imports, all resolved)
//   d()                           unrelated
//   e()                           reaches a c only through a dynamic call (unresolved)
//   src/notes.ts                  no edge to anything; co-changes with src/c.ts in history
//   test/a.test.ts                imports src/a.ts           → retest 'graph'
//   test/d.test.ts                imports src/d.ts only      → not listed
//   test/hist.test.ts             no edge; co-changes with src/c.ts → retest 'history'
export const C = 'src/c.ts#c';
export const B = 'src/b.ts#b';
export const A = 'src/a.ts#a';
export const MAIN = 'src/main.ts#main';
export const D = 'src/d.ts#d';
export const E = 'src/e.ts#e';

export const FIXTURE: Record<string, string> = {
  'src/c.ts': 'export function c(x: number): number {\n  const doubled = x * 2;\n  return doubled;\n}\n',
  'src/b.ts': "import { c } from './c';\n\nexport function b(x: number): number {\n  return c(x) + 1;\n}\n",
  'src/a.ts': "import { b } from './b';\n\nexport function a(x: number): number {\n  return b(x) + 1;\n}\n",
  'src/main.ts': "import { a } from './a';\n\nexport function main(): number {\n  return a(1);\n}\n",
  'src/d.ts': '// d: an unrelated helper\nexport function d(): number {\n  return 4;\n}\n',
  'src/e.ts': "export function e(registry: Record<string, (x: number) => number>, name: string): number {\n  return registry[name](1);\n}\n",
  'src/notes.ts': '// notes kept next to c\nconst revision = 1;\nvoid revision;\n',
  'test/a.test.ts': "import { a } from '../src/a';\n\nif (a(1) !== 4) throw new Error('a(1) should be 4');\n",
  'test/d.test.ts': "import { d } from '../src/d';\n\nif (d() !== 4) throw new Error('d() should be 4');\n",
  'test/hist.test.ts': '// kept in step with c by hand\nconst checked = 1;\nvoid checked;\n',
  // If anything ever ran the repo's tests, these would leave a file behind: the snapshot catches it.
  'package.json': JSON.stringify({ name: 'impact-fixture', private: true, scripts: { pretest: "node -e \"require('fs').writeFileSync('TESTS-RAN','')\"", test: "node -e \"require('fs').writeFileSync('TESTS-RAN','')\"" } }, null, 2) + '\n',
  '.gitignore': 'coverage/\nnode_modules/\n',
};

/** The body of c() edited in place (same lines): what every change input of AC-2 describes. */
export const C_EDIT = { from: '  const doubled = x * 2;', to: '  const doubled = x * 3;' };
/** A line of src/d.ts outside any symbol (its header comment). */
export const D_HEADER_EDIT = { from: '// d: an unrelated helper', to: '// d: an unrelated helper, kept apart' };

/**
 * The practice repo, its history ending with 3 commits in which src/c.ts, src/notes.ts and
 * test/hist.test.ts change together (and nothing else does). `coverage` writes an lcov file into
 * the ignored coverage/ folder (untracked: git status stays clean) marking c() not run at all or
 * fully run.
 */
export function makeRepo(opts: { coverage?: 'none' | 'uncovered' | 'covered' } = {}): string {
  const repo = writeRepo(tmp('impact-repo'), FIXTURE);
  for (let i = 1; i <= 3; i++) {
    for (const [f, marker] of [['src/c.ts', '//'], ['src/notes.ts', '//'], ['test/hist.test.ts', '//']] as const) {
      fs.appendFileSync(path.join(repo, f), `${marker} co-change ${i}\n`);
    }
    commitAll(repo, `c, notes and hist together ${i}`);
  }
  if (opts.coverage && opts.coverage !== 'none') writeCoverage(repo, opts.coverage);
  return repo;
}

export function writeCoverage(repo: string, kind: 'uncovered' | 'covered'): void {
  const hits = kind === 'covered' ? 5 : 0;
  const lines = [1, 2, 3, 4];
  const lcov = [
    'TN:', 'SF:src/c.ts', 'FN:1,c', `FNDA:${hits},c`, 'FNF:1', `FNH:${hits ? 1 : 0}`,
    ...lines.map((l) => `DA:${l},${hits}`), `LF:${lines.length}`, `LH:${hits ? lines.length : 0}`, 'end_of_record', '',
  ].join('\n');
  fs.mkdirSync(path.join(repo, 'coverage'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'coverage', 'lcov.info'), lcov);
}

/** Apply an edit to a file of the working tree (no commit). */
export function edit(repo: string, file: string, e: { from: string; to: string }): void {
  const f = path.join(repo, file);
  const text = fs.readFileSync(f, 'utf8');
  if (!text.includes(e.from)) throw new Error(`fixture changed: ${file} has no "${e.from}"`);
  fs.writeFileSync(f, text.replace(e.from, e.to));
}

/** The unified diff of an edit, made in a throwaway copy: the repo itself is not touched. */
export function diffOf(repo: string, edits: { file: string; e: { from: string; to: string } }[]): string {
  const copy = tmp('impact-diff');
  git(copy, ['clone', '-q', repo, '.']);
  for (const x of edits) edit(copy, x.file, x.e);
  return git(copy, ['diff', '--no-color', 'HEAD']) + '\n';
}

/** The same edit of c() committed on a branch `feature`; main stays checked out and clean. */
export function branchWithCEdit(repo: string): void {
  git(repo, ['checkout', '-q', '-b', 'feature']);
  edit(repo, 'src/c.ts', C_EDIT);
  commitAll(repo, 'edit c on a branch');
  git(repo, ['checkout', '-q', 'main']);
}

// ── results, made comparable ─────────────────────────────────────────────────────────────────
export const distances = (r: ImpactResult) => Object.fromEntries([...r.affected].sort((x, y) => x.id.localeCompare(y.id)).map((a) => [a.id, a.distance]));
/** What the change affects and what to do about it — everything but `map`. */
export const essence = (r: ImpactResult) => ({
  changed: [...r.changed].sort(),
  affected: [...r.affected].map((a) => ({ id: a.id, distance: a.distance })).sort((x, y) => x.id.localeCompare(y.id)),
  alsoCheck: [...r.alsoCheck].map((x) => x.file).sort(),
  risk: { score: r.risk.score, band: r.risk.band, coverage: r.risk.coverage, factors: r.risk.breakdown.map((b) => b.factor).sort() },
  retest: [...r.retest].map((x) => `${x.file}:${x.why}`).sort(),
});

// ── the server ───────────────────────────────────────────────────────────────────────────────
export async function startImpactServer(): Promise<{ base: string; close: () => Promise<void> }> {
  const { installStubIO } = await import('../../server/test/helpers/stub-io.ts');
  installStubIO();
  const express = (await import('express')).default;
  const atlas = (await import('../../server/src/routes/atlas.ts')).default;
  const app = express();
  app.use(express.json({ limit: '50mb' }));
  app.use('/api/atlas', atlas);
  const server = await new Promise<import('node:http').Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { base, close: () => new Promise<void>((r) => server.close(() => r())) };
}

export async function mapRepo(base: string, repo: string) {
  const { map } = await mapVia(base, { path: repo });
  if (map.status !== 'ready') throw new Error(`map failed: ${map.error ?? map.status}`);
  return map;
}

/** POST /api/atlas/:id/impact — fails the test on anything but 200. */
export async function impactOf(base: string, mapId: string, change: ChangeInput): Promise<ImpactResult> {
  const r = await call(base, 'POST', `/api/atlas/${mapId}/impact`, change);
  if (r.status !== 200) throw new Error(`impact ${JSON.stringify(change).slice(0, 80)} → ${r.status} ${JSON.stringify(r.json)}`);
  return r.json;
}

// ── a world for the browser test, built by the real server in a child process ────────────────
//   node --import tsx acceptance/codeatlas-impact/helpers.ts --world <out.json>
async function world(out: string) {
  const { base, close } = await startImpactServer();
  const repo = makeRepo();
  const map = await mapRepo(base, repo);
  const diff = diffOf(repo, [{ file: 'src/c.ts', e: C_EDIT }]);
  const bySymbol = await impactOf(base, map.id, { symbol: C });
  const byDiff = await impactOf(base, map.id, { diff });
  const sm = await call(base, 'GET', `/api/atlas/${map.id}/starmap`);
  if (sm.status !== 200) throw new Error(`starmap → ${sm.status}`);
  fs.writeFileSync(out, JSON.stringify({ map, payload: sm.json, diff, bySymbol, byDiff }));
  await close();
}

const at = process.argv.indexOf('--world');
if (at >= 0) {
  await world(process.argv[at + 1]);
  process.exit(0);
}
