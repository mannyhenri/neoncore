# CodeAtlas 1 — Map any codebase on demand (plan)

Slug `codeatlas-map` · Epic: CodeAtlas in NeonCore · Due 2026-11-26 · Size L.
Inputs: the scope brief, the eng review (step 598a9344) and the CE plan research (step 3fb366ac).
Acceptance contract v1 is LOCKED: `acceptance/codeatlas-map/*` and
`dashboard/src/components/__tests__/ac-10-maps-panel.test.tsx`. The header of
`acceptance/codeatlas-map/helpers.ts` is the authoritative API contract. Do not edit those files.

## Overview

NeonCore gains the ability to map any codebase on demand: a folder on this Mac, a repo on another of the
person's machines, or a git URL. A map records the files, symbols and connections (imports, calls,
inheritance, references) and what git history says about them: hotspots, hidden coupling, ownership and age.
It is the foundation every later CodeAtlas feature reads from (starmap, Ask, impact, review queue).

It is built as one engine package, `packages/codeatlas`:
- web-tree-sitter for parsing;
- the TypeScript compiler API and a static Python resolver for connections;
- a git miner for history;
- a SQLite atlas per repo.

NeonCore drives the engine three ways:
- the server's `/api/atlas` routes, running the engine in a child process, for folders and git-URL clones;
- a new operation on each machine's runner, which maps there and sends back records only;
- a plain Maps screen in the dashboard.

Prototype measurements on NeonCore@acaf16a, about 169k lines:
- TS program + call resolution: ~5 s.
- tree-sitter parse: 2.0 s.
- git log: 0.6 s.

A cold map is therefore ~10–15 s against the 180 s target, and a one-file refresh ~2–4 s against the 10 s target.

## Scope

**In:**
- `packages/codeatlas`: indexer, history miner, atlas store and its own vitest suite.
- Deterministic practice repos (TS + Python) with planted problems, and `fixtures/README.md` holding the expected results.
- Server `/api/atlas`: list, create from `{path}|{machineId,path}|{gitUrl}`, open, refresh and remove, behind fleetAuth.
- Git-URL clones under `<ATLAS_DIR>/clones/`, made with this Mac's git credentials.
- Runner operations to map inside a machine's allowlisted repos, returning records only.
- Maps that update only when asked: Map/Refresh, and re-map when opened if the repo has moved on.
- Dashboard **Maps** screen (nav item), and **Map this repo** on each project repo.

**Out (no-gos):**
- The starmap and any graphical map (CodeAtlas 2).
- Lenses, Ask, impact, MCP tools, provenance/review, rules, coverage, tours, data flow, time travel (CodeAtlas 2–8).
- Background watching or re-indexing.
- Languages beyond TS/JS/Python.
- Per-function history beyond what's cheap.
- Everything in the design doc's A9.
- CodeAtlas's own CLI, server, web app or Claude API use.
- A mobile Maps screen.

## Architecture

```
MapsPanel / MapThisRepoButton ── POST /api/atlas {path|gitUrl|machineId+path}  (fleetAuth)
        │
server/src/routes/atlas.ts ─► atlas_maps row (neoncore.db): id, source, status, error, atlas_file,
        │                     clone_path, fingerprint, built_from, summary_json
        │                     GET /api/atlas lists rows only: never opens an atlas, never maps
        ├─ gitUrl → hardened `git clone` (full history) → <ATLAS_DIR>/clones/<id>/
        ├─ path / clone → jobs.ts: ONE job per map id → child process (packages/codeatlas worker)
        │        collect(repo) ─ files: git ls-files -co --exclude-standard (GIT_OPTIONAL_LOCKS=0)
        │                       ─ plugins: tree-sitter extract → TS Program resolve / Python resolve
        │                       ─ history: git log --no-merges -M --name-status
        │        store.write(<ATLAS_DIR>/<id>.db) → summary JSON → row
        └─ machineId → MachineCall (repo-access.setMachineCall) → runner repo_op
                 handleRepoOp: allowedRepo check → atlas_collect / atlas_chunk (bundled collector)
                 → records in ~2 MB chunks → server worker writeRecords → row
GET /api/atlas/:id  → fingerprint(repo) == row.fingerprint ? answer from the row (atlas untouched)
                                                            : re-map first (same pipeline)
?wait=1 on POST, GET /:id and refresh → answer once status is ready | failed
```

### Interfaces

```ts
// packages/codeatlas/src/index.ts — LOCKED surface
export function indexRepo(repoPath: string, atlasPath: string): Promise<{ status: 'ready' | 'up-to-date'; parsed: string[] }>;
export function readAtlas(atlasPath: string): AtlasData; // summary, builtFrom, files[{path,commits,…}], symbols, edges, cycles, hotspots, hiddenCoupling, singleAuthor
// also exported
export function collect(repoPath: string, prev?: { hashes: Record<string, string> }): Promise<Records>; // pure: no SQLite, no writes
export function writeRecords(atlasPath: string, records: Records): void;
export function fingerprint(repoPath: string): Fingerprint; // { head: string|null; status: string; dirty: Record<path, sha256> }

interface LanguagePlugin {
  id: 'ts' | 'py'; extensions: string[]; grammars: Record<string, string>; // ext → grammar .wasm
  extract(file: string, tree: Tree, text: string): FileFacts;              // symbols, imports, raw calls/refs, loc, complexity
  resolve(view: ProjectView, changed: Set<string>): EdgeRecord[];          // TS: one ts.Program (oldProgram reuse); Python: static table
}

// server
type AtlasSource = { kind: 'path'; path: string } | { kind: 'git'; gitUrl: string } | { kind: 'machine'; machineId: string; path: string };
type AtlasMap = { id; status: 'queued'|'mapping'|'ready'|'failed'; error?; source; atlasFile; clonePath?; builtFrom?; summary?; cycles?; hotspots?; hiddenCoupling?; singleAuthor? };
// server/src/types.ts RepoOpRequest gains:
//   { op: 'atlas_collect'; repoPath; prevHashes? } → { ok, jobId, total, chunk, schemaVersion }
//   { op: 'atlas_chunk'; repoPath; jobId; cursor } → { ok, chunk, done }
//   { op: 'atlas_fingerprint'; repoPath }          → { ok, fingerprint }
```

### Settled semantics (the locked tests depend on them)

- **Ids:**
  - A file id is its repo-relative path with `/`.
  - A symbol id is `<file>#<Qualified.name>`.
  - Symbols are functions, classes, methods and exported TS/JS variables; locals and parameters are not.
- **Edges:** `{from, to|null, kind: import|call|inheritance|reference, certainty: resolved|unresolved}`.
  - Import edges are file→file.
  - Other edges are symbol→symbol, with `from` = the file id at module scope.
- **Resolved / external / unresolved:**
  - *Resolved*: the target's declaration maps to a recorded symbol id.
  - *External*: the target is declared outside the repo (lib.d.ts, node_modules, a Python builtin or stdlib/third-party import). It is **not** stored as an edge; it is counted in metrics only.
  - *Unresolved*: everything else (element access, parameters, unknown attributes). Such an edge has `to = null` and is never guessed.
- **Python imports:**
  - `from M import n` → `M/n.py` (or `M/n/__init__.py`) when n is a module, else M's own file.
  - `import a.b` → `a/b.py` or `a/b/__init__.py`.
  - Relative imports resolve from the importing file's package.
- **TS/JS imports:** relative specifiers only, resolved to the tracked file (`.js` → `.ts` mapping as the TS resolver does).
- **Cycles:** strongly connected components (SCCs) of size ≥ 2 over resolved import edges.
- **`parsed`:** only files whose content hash changed. Their dependents' edges are re-resolved without counting as parsed.
- **History:**
  - Ignore merge commits, bulk commits (> 30 files, configurable) and lock files (configurable) for coupling.
  - Coupling defaults: min shared 3, min coupling 50%.
  - *Hidden* means no resolved edge of any kind between the two files.
  - Hotspot = file commits × file complexity.
  - Single-author = one distinct author email.
  - A shallow repo gives a warning in meta.
- **Fingerprint:**
  - `GIT_OPTIONAL_LOCKS=0`: HEAD + `git status --porcelain=v1 -z` + sha256 of each dirty or untracked source file.
  - A non-git folder uses the sha256 of every source file, with size and mtime as a pre-check.

### Atlas schema (one SQLite file per map, WAL, checkpointed after each write)

```sql
meta(key TEXT PRIMARY KEY, value TEXT)          -- source, built_from_commit, fingerprint, schema_version, warnings
files(path TEXT PRIMARY KEY, lang, hash, loc, complexity, fan_in, fan_out, external_calls,
      commits, authors, main_author_share, first_seen, last_changed)
symbols(id TEXT PRIMARY KEY, file, name, kind, line, end_line, loc, complexity, fan_in, fan_out)
edges(from_id, to_id NULL, kind, certainty)     -- index on from_id, to_id
commits(sha TEXT PRIMARY KEY, author, at, files_changed, bulk)
changes(sha, path)
coupling(a, b, together, support, hidden)
```

NeonCore's own DB gets `atlas_maps(id PK, source_json, status, error, atlas_file, clone_path, fingerprint,
built_from, summary_json, created_at, updated_at)`. `summary_json` holds summary, cycles, hotspots (top 20),
hiddenCoupling and singleAuthor, so listing and opening an up-to-date map never open the atlas.

## Affected Files

| File | Change | Why |
|---|---|---|
| `acceptance/codeatlas-map/*`, `dashboard/src/components/__tests__/ac-10-maps-panel.test.tsx` | commit as-is | The locked contract, so the build stages have it in git |
| `packages/codeatlas/package.json`, `tsconfig.json`, `vitest.config.ts` | new | Workspace package; deps pinned: web-tree-sitter 0.25.10, tree-sitter-wasms 0.1.13, typescript 5.9.3, better-sqlite3 ^11 |
| `packages/codeatlas/src/index.ts` | new | The locked API plus collect, writeRecords, fingerprint |
| `packages/codeatlas/src/{collect,files,fingerprint}.ts` | new | Pure collection; read-only git calls |
| `packages/codeatlas/src/plugin.ts`, `src/plugins/typescript.ts`, `src/plugins/python.ts` | new | Language plugins |
| `packages/codeatlas/src/{graph,history}.ts` | new | SCC cycles, metrics; churn, coupling, ownership, age |
| `packages/codeatlas/src/{store,schema}.ts` | new | SQLite atlas: WAL, single transaction, checkpoint, readonly reads |
| `packages/codeatlas/src/worker.ts` | new | Child-process entry the server spawns |
| `packages/codeatlas/fixtures/generate.mjs`, `fixtures/README.md` | new | Deterministic practice repos and the `json codeatlas-expected` block |
| `packages/codeatlas/test/*.test.ts` | new | Unit suite |
| `scripts/build-codeatlas-runner.mjs` | new | esbuild bundle of collect → `agent/runner/codeatlas/` + grammar/runtime .wasm files |
| `agent/runner/codeatlas/*` | new (generated, committed) | Collector the runner loads, with a source-hash header |
| `agent/runner/repo-ops.js` | modify | `atlas_collect` / `atlas_chunk` / `atlas_fingerprint` inside `handleRepoOp` (same allowedRepo rule) |
| `agent/runner/package.json` | modify | Pure-JS deps typescript 5.9.3 and web-tree-sitter 0.25.10 (setup.sh:208 already runs npm install) |
| `server/src/types.ts` | modify | RepoOpRequest/Result atlas ops (line 630) |
| `server/src/lib/repo-access.ts` | modify | Export a call through the registered MachineCall for the atlas route |
| `server/src/db.ts` | modify | `atlas_maps` table |
| `server/src/lib/atlas/{paths,jobs,clone,machine}.ts` | new | NEONCORE_ATLAS_DIR, child-process jobs, hardened clone, remote collection |
| `server/src/routes/atlas.ts` | new | The Router (locked shape) |
| `server/src/index.ts` | modify | `app.use('/api/atlas', atlasRouter)` next to `/api/machines` (line 142); boot sweep for interrupted jobs |
| `server/package.json` | modify | `build` also builds packages/codeatlas (dist worker) |
| `packages/client/src/{client,types}.ts` | modify | listMaps, createMap, getMap, refreshMap, removeMap; AtlasMap type |
| `dashboard/src/components/MapsPanel.tsx` | new | The Maps screen (Night Glass, docs/DESIGN.md) |
| `dashboard/src/components/MapThisRepoButton.tsx` | new | Opens the repo's map or creates it |
| `dashboard/src/App.tsx` | modify | NavItem **Maps** (lines 194–197) |
| `dashboard/src/components/ProjectParts.tsx` | modify | A MapThisRepoButton on each project repo (AC-10 looks for it in a `Project*` file) |
| `docs/codeatlas-map/plan.md` | new | This plan |

## Implementation Steps

### Part A: engine (`packages/codeatlas`), built by stage 3

1. **Commit the locked contract and scaffold the package.**
   - Commit `acceptance/codeatlas-map/*` and the AC-10 test unchanged.
   - Create `packages/codeatlas`: package.json with the pinned dependencies, a tsconfig, vitest, and the `test` and `build` scripts.
   - `npm install` at the root.
   - **Done when:** `npm test -w packages/codeatlas` runs (empty suite). *Serves: all.*
2. **Write the practice-repo generator** `fixtures/generate.mjs <outDir>`.
   - It writes `<outDir>/ts` and `<outDir>/py` commit by commit, with fixed names, emails and dates and `init.defaultBranch=main`. Two authors; at least 30 commits per repo; 12–20 source files.
   - Plant per repo:
     - one import cycle;
     - one file that is the most complex and is in strictly the most commits;
     - two files with no edge between them that co-change in ≥ 5 commits and ≥ 80% of either's commits;
     - one file touched only by author 2.
   - Every other pair stays below the coupling thresholds, and there is no other cycle.
   - Include at least one unresolvable call per repo, and at least one external call that must NOT become an edge.
   - **Done when:** two runs give the same HEAD shas. *Serves: AC-1, AC-2, AC-3.*
3. **Define the plugin interface, file walker and parser bootstrap.**
   - `git ls-files -co --exclude-standard -z` with `GIT_OPTIONAL_LOCKS=0`; a non-git walk honouring `.gitignore`; a size cap (1 MB) with a warning.
   - `Parser.init` once; a grammar per extension; `tree.delete()` after each file.
   - Content hashes. *Serves: AC-1, AC-2, AC-4.*
4. **Build the TS/JS plugin.**
   - Extraction (tree-sitter): symbols and kinds, cyclomatic complexity, loc.
   - Resolution: one `ts.Program` (allowJs, skipLibCheck, noEmit, `types: []`, Bundler; tsconfig read as data, no plugins), using `getSymbolAtLocation` + `getAliasedSymbol`.
   - Apply the resolved / external / unresolved rule and module-scope `from`. Import edges from the module resolution.
   - **Done when:** AC-1's inline-repo test passes. *Serves: AC-1.*
5. **Build the Python plugin.**
   - Extraction: symbols, complexity, loc.
   - A static import table following the locked rule.
   - Calls are resolved through local definitions and imports, external when bound to a builtin or an outside import, unresolved otherwise.
   - **Done when:** AC-2's inline-repo test passes. *Serves: AC-2.*
6. **Build the graph and metrics:** fan-in and fan-out per file and per symbol, SCC cycles over import edges. *Serves: AC-3.*
7. **Build the history miner.**
   - One `git log --no-merges -M --name-status` pass, following renames.
   - Ignore bulk commits and lock files for coupling.
   - Compute churn, coupling (defaults 3 / 50%), hidden pairs, hotspot = commits × complexity, ownership, single-author files and age.
   - Warn on a shallow repo.
   - **Done when:** AC-3 passes. *Serves: AC-3.*
8. **Write `fixtures/README.md`.**
   - Fill the `json codeatlas-expected` block from the planted design, cross-checked by hand against the source.
   - Never paste indexer output in unchecked: the locked tests cross-check it against git and the source.
   - **Done when:** AC-1, AC-2 and AC-3 pass. *Serves: AC-1, AC-2, AC-3.*
9. **Build the store and readAtlas.**
   - Schema as above; WAL; one transaction per write; `wal_checkpoint(TRUNCATE)` after each build; readers open `readonly`.
   - `readAtlas` returns the locked AtlasData shape.
   - *Serves: AC-1, AC-4, AC-8.*
10. **Add fingerprinting and incremental indexing.**
    - `indexRepo` compares the fingerprint and returns `up-to-date` with `parsed: []`.
    - Otherwise it re-parses changed hashes only, re-resolves dependents, refreshes history and updates `built_from_commit`.
    - **Done when:** AC-7 passes. *Serves: AC-7.*
11. **Add the worker entry and package build.**
    - `src/worker.ts` takes `{repoPath | records, atlasPath}` over stdin/IPC and writes the atlas.
    - `npm run build -w packages/codeatlas` emits `dist/worker.js` and the rest.
    - *Serves: Part B.*
12. **Run the speed check:** AC-9 on NeonCore@acaf16a. Profile only if it is over budget; the expected result is ~10–15 s cold and ~2–4 s warm. *Serves: AC-9.*

### Part B: integration, built by stage 4

13. **Add the `atlas_maps` table** in `server/src/db.ts`, the paths helper (`NEONCORE_ATLAS_DIR`, default `~/.neoncore/atlas`) and the boot sweep (`mapping`/`queued` → failed "interrupted"). *Serves: AC-5, AC-8.*
14. **Add the job runner** `server/src/lib/atlas/jobs.ts`.
    - One promise per map id.
    - Spawn as in `server/src/lib/qa/runner.ts`: under tsx, `process.execPath --import tsx packages/codeatlas/src/worker.ts`; otherwise `packages/codeatlas/dist/worker.js`.
    - Timeout with SIGKILL; store the summary in the row.
    - *Serves: AC-4, AC-5, AC-8.*
15. **Add the route** `server/src/routes/atlas.ts`.
    - GET `/`, POST `/`, GET `/:id`, POST `/:id/refresh`, DELETE `/:id`, and `?wait=1`. Dedupe the same source to the same map.
    - GET `/:id` compares fingerprints before any work (atlas untouched when equal).
    - Mount it in `server/src/index.ts` behind fleetAuth.
    - *Serves: AC-4, AC-8.*
16. **Add the hardened clone** `server/src/lib/atlas/clone.ts`.
    - Refuse URLs starting with `-`.
    - Run `git -c protocol.ext.allow=never -c protocol.fd.allow=never -c core.hooksPath=/dev/null clone --no-recurse-submodules -- <url> <dir>`, with `GIT_TERMINAL_PROMPT=0` and `GIT_LFS_SKIP_SMUDGE=1`.
    - Full history and a timeout. Refresh = `git fetch` + fast-forward of the clone only.
    - Remove deletes the clone and the atlas.
    - Strip `user:token@` from errors.
    - *Serves: AC-5.*
17. **Add the runner operations** in `agent/runner/repo-ops.js`.
    - `atlas_collect` / `atlas_chunk` / `atlas_fingerprint` sit inside `handleRepoOp`, after the existing allowedRepo check.
    - They lazily import `./codeatlas/collector.mjs` and return records only, in ~2 MB chunks with `schemaVersion`.
    - The server side, `server/src/lib/atlas/machine.ts`, calls through the registered MachineCall, maps "its runner is not connected" to failed "machine offline", and refuses a schema mismatch with "runner out of date".
    - *Serves: AC-6.*
18. **Build the runner bundle.**
    - `scripts/build-codeatlas-runner.mjs` (esbuild, typescript and web-tree-sitter external) writes `agent/runner/codeatlas/collector.mjs`, the grammar `.wasm` files and `tree-sitter.wasm` (passed through `locateFile`).
    - Add the dependencies to `agent/runner/package.json`, and a freshness unit test (header hash = source hash).
    - *Serves: AC-6.*
19. **Add the client methods** in `packages/client` (listMaps, createMap, getMap, refreshMap, removeMap) and the AtlasMap type. *Serves: AC-10.*
20. **Build the Maps screen** `dashboard/src/components/MapsPanel.tsx`.
    - Add form with choices labelled exactly **Folder**, **Machine** (online machines and their allowlisted repos) and **Git URL**.
    - Each map shows inline: status, counts, cycles, hotspots in order, hidden-coupling pairs and single-author files, with **Refresh** and **Remove** (confirm first).
    - Night Glass look. Add the NavItem **Maps** in `App.tsx`.
    - *Serves: AC-10.*
21. **Add `MapThisRepoButton.tsx`.** It lists maps, opens the one whose `source.path` matches, and otherwise does `POST {path}`. Put it on each repo in `ProjectParts.tsx`. *Serves: AC-10.*
22. **Run the whole contract and the existing suites:**
    - AC-1…AC-9 (`node --import tsx --test acceptance/codeatlas-map/ac-N-*.test.ts`);
    - AC-10;
    - `npm test -w packages/codeatlas`, `npm test -w server`, `npm test -w dashboard`;
    - `npm run build -w server`.

    Do not restart the live server. *Serves: all.*

## Test Plan

| Test | Type | What it verifies |
|---|---|---|
| `acceptance/codeatlas-map/ac-1`, `ac-2` (locked) | integration (engine) | Exact symbols and edges on the practice repos and inline repos; unresolved calls have no target |
| `ac-3` (locked) | integration | Planted cycle, hotspot, hidden coupling, single author; deterministic generator |
| `ac-4` (locked) | integration (route) | The mapped repo is byte-identical afterwards (path and git URL); writes only under ATLAS_DIR |
| `ac-5` (locked) | integration (route) | Clone with full history, same map as the folder, Remove deletes both, a bad URL fails with git's reason |
| `ac-6` (locked) | integration (route + runner) | Remote map equals the local one; no bodies or comments leave the machine; allowlist refusal; machine offline |
| `ac-7` (locked) | integration (engine) | `up-to-date` with `parsed: []`; one edit → `[file]`; a new commit reaches history |
| `ac-8` (locked) | integration (route) | Re-map on open after a commit or uncommitted edit; listing and idle never touch the atlas |
| `ac-9` (locked) | perf | NeonCore@acaf16a cold < 180 s, one-file refresh < 10 s |
| `ac-10` (locked) | component | Panel content and order, Refresh/Remove calls, add form, Map this repo, wiring |
| `packages/codeatlas/test/plugins.*` | unit | Per-plugin rule table, iterated: symbol kinds, resolved/external/unresolved, module-scope `from`, Python import forms |
| `packages/codeatlas/test/history.*` | unit | Bulk-commit and lock-file skips, coupling thresholds, renames, shallow warning |
| `packages/codeatlas/test/store.*` | unit | Round trip, checkpoint leaves no -wal growth, readonly reads do not change mtime |
| `packages/codeatlas/test/runner-bundle.*` | unit | The committed collector bundle matches its sources |
| `server/test/atlas-clone.test.ts` | unit | URL hardening: leading `-`, `ext::`, credential redaction, no prompt |
| `server/test/atlas-jobs.test.ts` | unit | One job per map, boot sweep, child timeout → failed |
| existing suites | regression | `npm test -w server`, `npm test -w dashboard` stay green |

## Security Checklist

- [ ] `/api/atlas` is mounted behind `fleetAuth()`. Mapping any readable folder matches `/api/repos/browse` today, so it is no new exposure.
- [ ] Atlas and clone paths come from server-generated ids only; no user input reaches a filesystem path except the folder being mapped.
- [ ] Git URLs: leading `-` refused, `--` before the URL, `protocol.ext.allow=never`, `protocol.fd.allow=never`, `core.hooksPath=/dev/null`, no submodules, `GIT_TERMINAL_PROMPT=0`, `GIT_LFS_SKIP_SMUDGE=1`, a timeout, credentials stripped from errors, logs and API output.
- [ ] Mapped repos: every git call uses `GIT_OPTIONAL_LOCKS=0`. No fetch, checkout, gc or write outside our clones. The TS compiler gets no plugins, `types: []` and no emit. Repo code is never run.
- [ ] Repo text is data: the atlas stores names, paths, identifiers and numbers, never bodies or comments, and nothing reaches an agent prompt.
- [ ] Runner: the atlas ops are only reachable through `handleRepoOp`'s allowedRepo + path rules; records only, chunked; no native modules; schema-version check.
- [ ] Mapping runs in a child process with a timeout, so a hostile or huge repo cannot freeze or crash the server.

## Rollback Plan

- The feature is additive. Revert the feature commits, or unmount `/api/atlas` and remove the Maps NavItem, to disable it.
- The `atlas_maps` table is new and unused by anything else. Leaving it in place is harmless; no migration of existing tables.
- Mapped data lives only under `~/.neoncore/atlas/`. Deleting that folder removes every atlas and clone.
- Runners: the new ops are ignored by older servers. Reverting `repo-ops.js` and the bundle restores the old runner, and other machines pick it up on their next bootstrap.
- The live server is never restarted by this work. The person chooses when to restart onto it, and can roll back by restarting on the previous commit.

## Risks

- **TypeScript 7 (native) changes the compiler API.** Pin `typescript@5.9.3` in the package and the runner, and keep the TS plugin behind the plugin interface.
- **Grammar ABI drift.** Pin web-tree-sitter 0.25.10 and tree-sitter-wasms 0.1.13 exactly (verified ABI 14 on Node 23.11).
- **Stale runner bundles on other machines.** Records carry a schemaVersion and the server refuses a mismatch with "runner out of date: re-run bootstrap".
- **The practice-repo README is hand-written.** If it disagrees with the generator, AC-1/2/3 fail. That's intended: fix the generator or the README, never the tests.
- **AC-10 needs the exact label "Machine"**, and `MapThisRepoButton` must appear in a `Project*` component file.
- **The locked acceptance files are untracked on `main` until step 1 commits them.** Until then, a worktree made from git would not have them.
- **The server builds with tsc.** Its build must also build `packages/codeatlas`, or the production worker path is missing.

## Open Decisions

None. Every choice above was settled by the person's scoping answers, the locked contract, or a measured prototype.
