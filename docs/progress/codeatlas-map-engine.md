# Progress — CodeAtlas 1, Part A: the mapping engine (packages/codeatlas)

Epic: docs/codeatlas-map/plan.md, Part A (steps 1–12). One commit per task.
Tests: `npm test -w packages/codeatlas`, plus the locked acceptance tests for this part:
`node --import tsx --test acceptance/codeatlas-map/ac-{1,2,3,7,9}-*.test.ts` (AC-4 runs through the
server route, which comes in Part B; this part keeps the engine read-only, which AC-4 also needs).

| ID | Title | Status | Commit | Notes |
|---|---|---|---|---|
| A1 | Commit the locked contract + plan; scaffold packages/codeatlas (pinned deps, vitest, build) | DONE | (this commit) | Package + pinned deps; test/scaffold.test.ts 6/6; tsc build emits dist |
| A2 | Fixture generator fixtures/generate.mjs (deterministic TS + Python repos, planted problems) | DONE | (this commit) | git fast-import, 0.3 s/run; TS 14 files/39 commits, Py 15/40; test/fixtures.test.ts 15/15 |
| A3 | Plugin interface, file walker (git ls-files, GIT_OPTIONAL_LOCKS=0), parser bootstrap, content hashes | DONE | (this commit) | src/{languages,files,parser,plugin}.ts; test/files.test.ts 18/18 |
| A4 | TS/JS plugin: tree-sitter extract + one ts.Program resolve; resolved / external / unresolved | DONE | (this commit) | src/plugins/typescript.ts + project.ts; test/typescript-plugin.test.ts 8/8 (the locked AC-1 inline repo's expectations, at plugin level) |
| A5 | Python plugin: extract + static import table + call resolution | DONE | (this commit) | src/plugins/python.ts; test/python-plugin.test.ts 7/7 (the locked AC-2 inline repo's exact symbols and edges, at plugin level) |
| A6 | Graph and metrics: fan-in/out per file and symbol, SCC cycles over import edges | TODO | | AC-3 |
| A7 | History miner: churn, coupling (3 / 50%), hidden pairs, hotspots, ownership, age, shallow warning | TODO | | AC-3 |
| A8 | fixtures/README.md with the `json codeatlas-expected` block, checked by hand | TODO | | AC-1, AC-2, AC-3 |
| A9 | Store (SQLite, WAL, one transaction, checkpoint, readonly reads) + readAtlas | TODO | | AC-1, AC-4, AC-8 |
| A10 | Fingerprint + incremental indexRepo ('up-to-date', parsed = changed files only) | TODO | | AC-7 |
| A11 | Worker entry (src/worker.ts) + package build (dist) | TODO | | Part B |
| A12 | AC-9 speed check on NeonCore@acaf16a (--shared clone); print both times | TODO | | AC-9 |

## Log
- 2026-11-24 — Progress doc created from docs/codeatlas-map/plan.md Part A. 12 tasks, all TODO.
- 2026-11-24 — A1 DONE. Locked acceptance files (acceptance/codeatlas-map/*, AC-10 test) and docs/codeatlas-map/plan.md committed unchanged. packages/codeatlas scaffolded: web-tree-sitter 0.25.10, tree-sitter-wasms 0.1.13, typescript 5.9.3, better-sqlite3 ^11.7.0, vitest. `npm test -w packages/codeatlas` → 6 passed. The locked AC-1/2/3/7 still fail on the missing generator (A2).
- 2026-11-24 — A2 DONE. fixtures/generate.mjs writes both repos with one `git fast-import` stream each (fixed authors Alice/Bob, fixed hourly dates, global/system git config ignored). Planted: orders↔customers cycle; engine hotspot (21 commits, most branches); pricing + invoice-template co-change 7/7 with no import; legacy-export Bob-only (the only single-author file); dispatch() table[name]() unresolved; console.log/print external. A first version made ~160 git calls (6.7 s/run) and timed out the suite, so it was switched to fast-import (0.3 s). Locked AC-3 'identical on every run' now passes; the rest of AC-3 waits on the README (A8).
- 2026-11-24 — A3 DONE. languages.ts (extension → language → grammar; .d.ts excluded), files.ts (git ls-files -co --exclude-standard with GIT_OPTIONAL_LOCKS=0; plain folders listed through a throwaway bare git dir in the OS temp folder so .gitignore applies and nothing is written; symlinks and files > 1 MB skipped with warnings), parser.ts (web-tree-sitter init once, grammar cache, setGrammarDir for the runner bundle), plugin.ts (LanguagePlugin extract/resolve, ids, EdgeRecord, ProjectView). Tests prove that listing writes nothing, including .git/index.
- 2026-11-24 — A4 DONE. TS/JS plugin: tree-sitter extraction (module-level functions and classes, class methods incl. accessors and constructor, exported variables incl. `export { x }`; complexity = 1 + decisions; non-blank loc). Resolution through one ts.Program (allowJs, noEmit, types:[], tsconfig read as data, plugins off; oldProgram kept per repo). Rules: resolved when the declaration is a recorded symbol; external = lib, a bare-specifier import or an undeclared global (counted only); unresolved otherwise (element access, parameter, local, any). Module scope comes from the file id. super()/import() give no edge. On the TS practice repo it gives the designed 34 edges (1 unresolved). The locked AC-1 needs the store (A9) and indexRepo (A10) to run end to end.
- 2026-11-24 — A5 DONE. Python plugin, fully static. Extract: module-level functions and classes, methods (decorated too), complexity (if/elif/for/while/except/conditional/comprehension clauses/and/or), loc. Resolve: a per-file binding table following the locked import rule (from M import n → M/n.py or M's file; import a.b binds a; relative from the package; outside modules external), then calls through names, module aliases, Class.method and self.method with repo bases; builtins external; parameters, locals, subscripts, unknown attributes, undefined names and super() unresolved. One fix: the head of a dotted callee (Base in Base.greet(self)) is part of the call, not a separate reference. On the Python practice repo: 19 symbols, 30 edges (2 unresolved: dispatch, pad_left's s.rjust), and the 13 imports equal the locked importGraph.
