# CodeAtlas 4: Change impact, wired into NeonCore — plan

Slug `codeatlas-impact`. Locked contract: `acceptance/codeatlas-impact/*` — the contract text is the
header of `acceptance/codeatlas-impact/helpers.ts`; the files are never edited. Progress and the
tasks: `docs/progress/codeatlas-impact.md`. Built in one repo (`/Users/mannyhenri/code/neoncore`)
by one cartridge (CE Develop and Optimize), working the tasks in order: S1 engine, then S2 server + MCP +
wiring, then S3 dashboard. (Planned as three Confer shards; switched to one cartridge by the person on 2026-11-28.)

## Overview

People and agents ask CodeAtlas what a change would affect — a symbol, a file, the uncommitted
working tree, a branch or commit range, or a pasted unified diff — and get its blast radius (every
symbol that depends on it through resolved edges, with distance and route), the files that only
co-change with it ("also check"), a 0–100 risk score with a Low / Medium / High band and its reasons,
and the tests to rerun. It is computed, never written by a model: one engine in `packages/codeatlas`
reads the map CodeAtlas 1 already builds (edges, symbol line ranges, file stats, the coupling table),
plus a coverage file when the repo has one. Three surfaces use that one engine through one server
service: the atlas API and the MCP tool `neoncore_atlas_impact` (same result), the feature pipeline's
Plan stage (a "## Change impact" section in its prompt), and the Atlas (an Impact button, an Impact
tab, a shockwave across the starmap). The Work Standard's SCOPE step points agents at the tool. This
completes checkpoint v0.5 with CodeAtlas 3: agents check impact before they change code.

## Scope

**In** (from the brief, settled by the person):
- Impact engine: reverse BFS over resolved call / import / inheritance / reference edges; distance
  and path per affected symbol; unresolved edges never followed.
- Also check: co-change files from history coupling, separate from affected.
- Change inputs: symbol, file, working tree (vs HEAD), range (`A...B` / `A..B`), pasted diff.
- Risk: 0–100, band, breakdown (fan-in, blast radius, complexity, churn, authors, coverage).
- Coverage: read an lcov or Istanbul file already in the repo; never run tests; else "coverage unknown".
- Retest: test files reached through the graph ('graph') and co-changing ones ('history'), or 'both'.
- Server routes, the MCP tool, map-or-refresh-first, the Plan-stage section, the Work Standard text.
- Atlas UI: Inspector Impact button, Impact tab, shockwave by distance, panel with score, breakdown,
  also-check and retest; clicking a listed file selects its star.

**Out** (no-gos): producing coverage, other coverage formats, traces (CodeAtlas 7); provenance and the
review queue (CodeAtlas 5); rules (6); time travel (8); CI or PR comments; calibrating the risk score;
following dynamic edges or a model guessing dependents; the design doc's A9 exclusions. The CEO review
was skipped by the pipeline plan: scoping settled what and why.

## Architecture

### Data flow

```
Person (Atlas)                      Cartridge                           Goal Pilot
 Inspector [Impact] / Impact tab     neoncore_atlas_impact (MCP stdio)   launchStage("CE: Phase 2 — Plan")
        │ POST /api/atlas/:id/impact        │ POST /api/atlas/impact           │ briefImpactSection (async, once)
        │ {symbol|file|workingTree|          │ {repoPath|mapId, change}         │ names in the brief → map ids
        │  range|diff}                       ▼                                  ▼
        └──────────────► server/src/lib/atlas/impact.ts   impactFor(target, change)
                           │ 1. find or create the map (createMap reuses by source_key)
                           │ 2. builtFrom ≠ HEAD → start(map) (jobFor reuses a running job), wait ≤ IMPACT_MAP_WAIT_MS
                           │ 3. resolveChange(atlas, repo, input)  — git cat-file / tree diff -U0 / JS line diff
                           │ 4. computeImpact(atlas, repo, changed[])   (packages/codeatlas)
                           │      edges → reverse BFS → affected {id, distance, path}
                           │      coupling table → alsoCheck, retest 'history'
                           │      test-file pattern + edges → retest 'graph'
                           │      symbols, files, coverage file → risk
                           ▼
                      ImpactResult {map{id, madeAt, commit}, changed, affected, alsoCheck, risk, retest, warnings}
        ┌───────────────────┼──────────────────────────────┐
        ▼                   ▼                              ▼
 dashboard useImpact    MCP: one text content (JSON)   "## Change impact" (ids inside <repo-data>)
 → ImpactPanel + probe       → cartridge                → impactSections cache → advancePilot
   scene().impact rings                                   → buildStageContext → workflows.initial_context
   (ring n lit at t0 + n·RING_MS)
```

### Interfaces (`packages/codeatlas/src/impact-types.ts` — S1's first commit; the locked shape)

```ts
export type Factor = 'fanIn' | 'blastRadius' | 'complexity' | 'churn' | 'authors' | 'coverage';
export type ChangeInput = { symbol: string } | { file: string } | { workingTree: true } | { range: string } | { diff: string };
export interface ImpactCore {
  changed: string[];                                              // symbol ids and file ids, sorted
  affected: { id: string; distance: number; path: string[] }[];  // symbols only; path = changed item … itself
  alsoCheck: { file: string; together: number }[];
  risk: { score: number; band: 'Low' | 'Medium' | 'High'; coverage: 'known' | 'unknown'; summary: string;
          breakdown: { factor: Factor; points: number; detail: string }[] };
  retest: { file: string; why: 'graph' | 'history' | 'both' }[];
  warnings: string[];                                             // new file not in map, dynamic calls not followed, …
}
export interface ImpactResult extends ImpactCore { map: { id: string; madeAt: string; commit: string | null } }

// packages/codeatlas
resolveChange(atlasPath, repoPath, input: ChangeInput, opts: { mapHoldsWorkingTree: boolean }): Promise<string[]>
computeImpact(atlasPath, repoPath, changed: string[]): Promise<ImpactCore>
readCoupling(atlasPath): { a: string; b: string; together: number; support: number; hidden: boolean }[]
// server
impactFor(target: { mapId: string } | { repoPath: string }, input: ChangeInput): Promise<ImpactResult>
briefImpactSection(pilot: GoalPilot, stage: PilotStage): Promise<string>
// dashboard probe
scene().impact: { id: string; distance: number }[]   // lit so far
```

### Decisions (engineering review, each from code evidence)

- **D1 One engine, three surfaces.** Route, MCP and planner all call `impactFor`, so the route equals
  the MCP tool by construction (AC-5).
- **D2 Coupling from the table.** `readAtlas` exposes only hidden pairs (`store.ts:122`); the
  `coupling` table holds every pair with `together` (`store.ts:35`). S1 adds `readCoupling`.
  Thresholds stay CodeAtlas 1's (minShared 3, minCoupling 0.5, bulkLimit 30 — `history.ts:66–68`).
- **D3 Git never runs repo code.** No `git diff` and no `git status` against the working tree (clean
  filters, textconv and external drivers run programs — `fingerprint.ts:5–7` already avoids it). The
  working tree: `git cat-file blob HEAD:<path>` + the file on disk + a JS Myers line diff (no new
  dependency). Ranges: tree-to-tree only, `git -c diff.external= diff --no-ext-diff --no-textconv
  --no-color -U0 A...B --`, with `NO_REPO_COMMANDS` and `GIT_OPTIONAL_LOCKS=0` (`files.ts:26, :32`).
- **D4 Which lines a hunk is matched against.** Pasted diff and range: OLD-side line ranges against the
  map. Working tree: NEW-side when the map's fingerprint equals the current one (the map already holds
  the edits — the fingerprint covers working-tree content, `fingerprint.ts:3`), else OLD-side. A map is
  refreshed only when `builtFrom ≠ HEAD`, never for a dirty tree. Old count 0 → the insertion line.
  Rename and delete → the old path. `--- /dev/null` (new file) → its path in `changed`, affects
  nothing, one warning. A hunk touching no symbol's `line..endLine` → its file.
- **D5 Blast radius.** One reverse adjacency per query over resolved edges (call / inheritance /
  reference by symbol; import by file → the importing file's symbols); BFS with a visited set; `path`
  from parent pointers; changed items never listed as affected. Cached per atlas mtime.
- **D6 Risk formula** (fixed, in `impact-risk.ts`; each factor the maximum over the changed items):

  | Factor | Points |
  |---|---|
  | fanIn — distance-1 count n | min(20, 5·n) |
  | blastRadius — affected count n | min(20, 2·n) |
  | complexity — max symbol complexity cx (for a file: its symbols' max) | min(20, 2·cx) |
  | churn — commits c of the changed files (bulk excluded) | min(15, 3·c) |
  | authors — a of the changed files | min(10, 5·(a−1)) |
  | coverage — uncovered share u of the changed lines, only when a file was read | round(15·u) |

  score = clamp(round(Σ), 0, 100); bands Low < 30 ≤ Medium < 60 ≤ High. The five base factors are
  always listed, even at 0 points. No coverage → coverage 'unknown', summary "… coverage unknown",
  no rescaling. Fixture c(): 5 + 6 + 2 + 12 + 0 = 25 Low; uncovered +15 = 40 Medium; covered +0.
- **D7 Coverage files.** A fixed lookup list, no walk: `coverage/lcov.info`, `lcov.info`,
  `coverage/*.lcov`, `coverage/coverage-final.json`, `coverage/coverage-summary.json`. Read with fs.
  SF / keys relativized to the repo root (realpath both sides). Malformed or no matching path →
  'unknown', never 0 %.
- **D8 Map-or-refresh.** `POST /api/atlas/impact {repoPath}` → `createMap` (reuses by source_key,
  `lib/atlas/store.ts:129`) → `start(map)` (reuses a running job, `routes/atlas.ts:41–47`). Refresh
  when `builtFrom ≠ git rev-parse HEAD`. Wait at most `IMPACT_MAP_WAIT_MS = 200_000` (below the
  cartridge's MCP call timeout), then 503 "still mapping — ask again". `map.madeAt` = the row's
  updatedAt at 'ready'.
- **D9 Plan stage, two-phase.** In `launchStage`, for template "CE: Phase 2 — Plan": no section cached
  for `stageId:attempt` → `setWaiting(stage, 'Working out the change impact…')`, start
  `briefImpactSection` once (a pending set guards it), return. On resolve or reject (after the wait):
  cache the section, `advancePilot`. The next launch appends it; `buildStageContext` stays synchronous.
  Failure → "Impact unavailable: <reason>" and the stage launches anyway.
- **D10 Brief names.** Only map file paths as tokens, full symbol ids, `` `name` ``, `` `name()` `` and
  `name()`. Bare words never. All named items → one engine query. Caps in the prompt: 50 affected,
  30 retest, 20 also-check, each with "(+k more)". Nothing named → "No impact found".
- **D11 Prompt quoting.** Every repo-derived id and path through `repoData()` (`prompt.ts:35`, escapes
  "</repo-data"); band, score and instructions outside. Breakdown details are built from numbers and
  ids only, never repo text.
- **D12 Work Standard.** One clause on the SCOPE line of `WORK_STANDARD_SHORT` (`work-standard.ts:53`,
  injected by `send-command.ts:279`) and in `docs/WORK-STANDARD.md` "### 1. SCOPE": when the repo is
  mapped, enumerate the affected set with `neoncore_atlas_impact`. armOnWork, the Stop hook and the
  done gate are unchanged.

### From the research (sources in the step report)
- Engine changes make the committed runner bundle stale (`packages/codeatlas/test/runner-bundle.test.ts`):
  rebuild with `node scripts/build-codeatlas-runner.mjs` and commit it.
- MCP tools are thin POSTs returning `text(…)` (`mcp-server.ts:431, :868`); the impact tool returns
  `text(JSON.stringify(result))`, or a plain-text error.
- The Impact tab joins the existing "Meaning" tablist (`AtlasPanel.tsx:310`); logic in a `useImpact`
  hook and `Impact*` components, not in AtlasPanel (the CodeAtlas 3 review's rule).
- Static selection misses dynamic dispatch: report "n dynamic calls not followed" in `warnings`; the
  'history' retest reason covers part of the gap.

## Affected Files

| File | Change | Why | Shard |
|---|---|---|---|
| `packages/codeatlas/src/impact-types.ts` | new | The one result shape (first commit) | S1 |
| `packages/codeatlas/src/impact.ts` | new | computeImpact: BFS, alsoCheck, retest | S1 |
| `packages/codeatlas/src/impact-diff.ts` | new | resolveChange for every input; unified-diff parser; Myers line diff | S1 |
| `packages/codeatlas/src/impact-risk.ts` | new | D6 formula and bands | S1 |
| `packages/codeatlas/src/coverage.ts` | new | lcov + Istanbul reader (D7) | S1 |
| `packages/codeatlas/src/store.ts` | modify | readCoupling, readImpactGraph (edges, symbol lines, file stats) | S1 |
| `packages/codeatlas/src/index.ts` | modify | Exports | S1 |
| `packages/codeatlas/test/impact-*.test.ts` | new | Engine set-based tests | S1 |
| `agent/runner/codeatlas/collector.mjs` (+ its hash header) | rebuild | Runner bundle freshness | S1 |
| `server/src/lib/atlas/impact.ts` | new | impactFor: map-or-refresh, wait, `map` block, error → status | S2 |
| `server/src/lib/atlas/impact-brief.ts` | new | Names from the brief; briefImpactSection | S2 |
| `server/src/routes/atlas.ts` | modify | `POST /impact`, `POST /:id/impact` (only these two routes) | S2 |
| `server/src/mcp-server.ts` | modify | Tool `neoncore_atlas_impact` | S2 |
| `server/src/lib/goal-pilot-runner.ts` | modify | Two-phase launch for the Plan template; section appended | S2 |
| `server/src/lib/work-standard.ts` | modify | SCOPE clause | S2 |
| `docs/WORK-STANDARD.md` | modify | SCOPE step names the tool | S2 |
| `docs/local-model-routing.md` | modify | Tool row (as CodeAtlas 3 did) | S2 |
| `server/test/atlas-impact*.test.ts` | new | Route, service, MCP, planner tests | S2 |
| `packages/client/src` (atlas calls + types) | modify | `impact(mapId, change)` | S3 |
| `dashboard/src/atlas/useImpact.ts` | new | Request and state | S3 |
| `dashboard/src/components/atlas/ImpactPanel.tsx`, `ImpactTab.tsx` | new | Panel (data-factor / data-also-check / data-retest + data-why); tab (diff textbox, Show impact, working tree, range) | S3 |
| `dashboard/src/components/AtlasPanel.tsx` + inspector | modify | Impact button, the tab, wiring | S3 |
| `dashboard/src/atlas/renderer.ts`, probe | modify | Shockwave rings; `scene().impact` | S3 |
| `dashboard/src/components/__tests__/AtlasImpact.test.tsx` | new | Panel and wave component tests | S3 |
| `docs/DESIGN.md` | modify | Short Impact note (Night Glass styling) | S3 |

## Implementation Steps

Task ids match `docs/progress/codeatlas-impact.md`. One cartridge works them in this order; see Order below.

1. **T1 (S1)** Commit the locked contract and this plan; record the red baseline (7/7 failing).
2. **T2 (S1)** `impact-types.ts` + `readCoupling` / `readImpactGraph` in store.ts. Push before anything else.
3. **T3 (S1)** `computeImpact` for symbol and file inputs: reverse BFS, distance, path, alsoCheck, retest (AC-1, AC-4 engine halves).
4. **T4 (S1)** `impact-risk.ts` + `coverage.ts` (AC-3 engine half).
5. **T5 (S1)** `impact-diff.ts`: unified-diff parser, Myers line diff, working tree via cat-file, range via tree diff, D4 line rule; git-safety test (AC-2 engine half). Rebuild the runner bundle.
6. **T6 (S2)** `impact.ts` service + both routes, against a stub engine until T2–T5 land; then the real engine (AC-1..AC-4 green).
7. **T7 (S2)** MCP tool `neoncore_atlas_impact` (AC-5 green).
8. **T8 (S2)** `impact-brief.ts` + the two-phase Plan launch (AC-6 first test green).
9. **T9 (S2)** Work Standard SCOPE clause in `work-standard.ts` and `docs/WORK-STANDARD.md`; `docs/local-model-routing.md` row (AC-6 second test green).
10. **T10 (S3)** Client call + types; `useImpact`; `ImpactPanel`; Inspector Impact button — against hand-made ImpactResult fixtures.
11. **T11 (S3)** Impact tab (diff, working tree, range); shockwave rings and `scene().impact`; clicks select (AC-7 green once T6 lands).
12. **T12 (all)** Join and full verification: all 7 locked commands; CodeAtlas 1/2/3 acceptance; codeatlas, server and dashboard suites; tsc; starmap AC-1 p95; `npm run build -w dashboard`; DESIGN.md note.

**Order.** One cartridge works T1→T12 in sequence: the engine (T1–T5), then the server, MCP and wiring on the
real engine (T6–T9), then the Atlas UI against the real route (T10–T11), then the full verification (T12).

## Test Plan

| Test | Type | What it verifies |
|---|---|---|
| Locked AC-1..AC-4 | acceptance (node) | Radius, inputs, risk, retest on a real map of the fixture |
| Locked AC-5 | acceptance (stdio MCP) | Tool listed; equals the routes; map-first; refresh-first |
| Locked AC-6 | acceptance (pilot routes) | Plan run context section; nothing named → "No impact found"; Work Standard text |
| Locked AC-7 | e2e (Playwright) | Shockwave order by frame, panel, clicks, diff tab |
| `impact-bfs` set | unit (S1) | Every edge kind {call, import, inheritance, reference} × {resolved, unresolved}: followed iff resolved; cycles terminate; paths shortest |
| `impact-diff` set | unit (S1) | {modify inside a symbol, hunk outside, rename, delete, new file, old count 0} × {old side, new side} |
| `impact-git-safety` | unit (S1) | A repo with a clean filter, textconv, external diff, fsmonitor and hooks that each `touch` a marker → no marker after working-tree, range and diff queries |
| `impact-risk` | unit (S1) | Each factor's cap; band edges 29/30 and 59/60; no coverage → exactly five factors |
| `coverage` set | unit (S1) | {lcov relative, lcov absolute, Istanbul final, Istanbul summary, malformed, no matching path} → known / unknown |
| `atlas-impact` routes | integration (S2) | 400 for {none, two inputs, unknown id, bad range}; 413 for an oversized diff; 503 after the wait; one map for concurrent first calls |
| `pilot impact` | integration (S2) | {named, nothing named, map fails, timeout} → section text; the stage launches every time; no double computation across sweeps |
| `AtlasImpact` | component (S3) | Panel attributes; ring timing (fake clock); clicks select; a malformed response never crashes the Atlas |
| Regression | suites | CodeAtlas 1/2/3 locked acceptance; codeatlas, server, dashboard; tsc; starmap p95 ≤ 33 ms (today 16.7 ms) |

## Security Checklist

- [ ] New routes sit under the existing `/api` auth middleware (fleet bearer token); the MCP tool sends the fleet token like the other tools.
- [ ] `POST /api/atlas/impact {repoPath}` goes through `checkSource()` — the same power as `POST /api/atlas {path}`, nothing new.
- [ ] Exactly one change input; ids must exist in the map (400 otherwise).
- [ ] Range matches `^[\w./@^~-]+\.{2,3}[\w./@^~-]+$`, no part starts with "-", `--` always before pathspecs (400 otherwise).
- [ ] Pasted diff ≤ 5 MB (413).
- [ ] `execFile` only (no shell); git with `-c core.hooksPath=/dev/null -c core.fsmonitor=false -c diff.external=`, `--no-ext-diff --no-textconv`, `GIT_OPTIONAL_LOCKS=0`; no git command against the working tree (D3); the git-safety test proves it.
- [ ] Never run the repo's tests or code; coverage is read with fs only.
- [ ] Every repo-derived id and path in a prompt goes through `repoData()`; breakdown details contain no repo text.
- [ ] Impact results hold ids, paths and counts only — no source code; the dashboard renders them as text, never markup.
- [ ] No model calls: no Claude API, no cartridge involved in computing impact.

## Rollback Plan

- Every task is its own commit on `main` (author manny@algofields.com, no Claude co-author line);
  `git revert <sha>` undoes one task. The feature is additive: new modules, two new routes, one new
  MCP tool, one new Plan-stage section, one SCOPE clause, new UI.
- Fast off-switch without a revert: the Plan-stage section is behind its template check — removing the
  `launchStage` branch (T8) restores today's synchronous launch; the UI button and tab are independent
  of the rest of the Atlas.
- No database migration and no change to the atlas file schema (the coupling table already exists), so
  nothing to migrate back. The runner bundle rebuild is reverted with T5.
- The live dev server reloads on `server/src` changes in this checkout; a revert is picked up the same
  way. No server restart without the person's OK.

## Open Decisions

- None blocking the build. For the person to confirm (reversible, set in code):
  - The risk weights and bands (D6) — fixed and uncalibrated by decision; tune later from real results.
  - `IMPACT_MAP_WAIT_MS` = 200 s before "still mapping — ask again" (D8).
  - Prompt caps 50 / 30 / 20 and the UI's animated-star cap (start at 500; S3 tunes it against the p95 bar).
- A recorded round-1 answer ("a symbol or a file") is superseded by round 2 ("all four inputs"); the
  brief and the locked AC-2 follow round 2.
