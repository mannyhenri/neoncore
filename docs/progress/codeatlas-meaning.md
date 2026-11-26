# CodeAtlas 3: Meaning and Ask — progress

Plan: `docs/codeatlas-meaning/plan.md`.
Locked contract: `acceptance/codeatlas-meaning/*` (never edited; the contract text is the header of `helpers.ts`).
Metric (no regression only): CodeAtlas 2 AC-1 p95 frame time on the synthetic 5,000-file map, ≤ 33 ms.
Every task: a set-based test first (red), then the code, then the named acceptance commands. Commit per task
(author manny@algofields.com, no Claude co-author line).

| ID | Title | Status | Commit | Notes |
|---|---|---|---|---|
| T1 | Commit the contract and the plan; record the red baseline | DONE | 867114a | AC-1..AC-8 all red (ERR_MODULE_NOT_FOUND server/src/lib/atlas/cartridges.ts) |
| T2 | Per-symbol content hash, SCHEMA_VERSION 2 | DONE | 8f7287e | AC-3, AC-4. sha256 of lines line..endLine; TS + Python plugins; codeatlas symbol-hash test |
| T3 | Meaning sidecar `<id>.meaning.db`: tables, Merkle folder/repo hashes, computed stale, removed with the map | DONE | 864661d | AC-2, AC-3, AC-4. atlasFilesOf includes it; meaning-store test |
| T4 | `setAtlasCartridges` seam + restricted relay launcher; stop on every exit | DONE | ddfdef2 | AC-1, AC-8. Launcher args per plan D3; atlas-cartridges test (every exit path) |
| T5 | prompt.ts (repoData escaping, preamble, blocks), batch planner, estimate | DONE | 0d6598f | AC-1, AC-5, AC-8. chars/4 from stats; atlas-prompt + atlas-meaning-batches tests |
| T6 | Run: estimate/cancel/run/runs routes, cap, timeouts, meaning submit route + MCP tool, GET /meaning, socket event | DONE | a3cc554 | AC-1, AC-2, AC-3, AC-4, AC-5. atlas-meaning-cap test |
| T7 | Ask: routes, citation check, answer submit route + MCP tool, timeout | DONE | 70e8b1c | AC-6, AC-8. atlas-ask test |
| T8 | Submission hardening: batch membership, size caps, one run per map, map deleted mid-run/Ask | DONE | 9d91bb3 | AC-2..AC-6 + invariants. atlas-meaning-submit test |
| T9 | Client types and calls; `atlas_meaning_token_cap` validation | DONE | 4a3627a | AC-1, AC-5 (supports the UI) |
| T10 | Dashboard: Explain dialog, stale count, inspector summary, probe.select | DONE | 0eb531f | AC-1, AC-2, AC-4 (Playwright halves) |
| T11 | Dashboard: Ask box, Concepts tab, highlight + flyThrough | DONE | 8139815 | AC-6, AC-7 |
| T12 | Full verification + DESIGN.md note | DONE | (this commit) | All 8 acceptance commands; existing server/dashboard/codeatlas/acceptance suites; starmap AC-1 p95; bundle size before/after |

## Log
- 2026-11-26 — Plan written (Phase 2). 12 tasks TODO. Baseline: 8/8 locked tests failing before any work.
- 2026-11-26 — T1 DONE. Locked files committed unchanged (sha256 prefixes in runlog); red baseline 7 node tests exit 1 + 5 Playwright specs failed, all on the missing cartridges.ts. 11 tasks remain.
- 2026-11-26 — T2 DONE. symbols.hash = sha256(lines line..endLine), SCHEMA_VERSION 2, runner bundle rebuilt; codeatlas 124/124, server atlas 57/57, AC-1 p95 16.8 ms. 10 tasks remain.
- 2026-11-26 — T3 DONE. meaning-store.ts (currentItems, Merkle, openMeaning, meaningState) + readHashes; DELETE removes the sidecar. codeatlas 130/130, server 2017/2018 (fleet token only), AC-1 p95 16.7 ms. 9 tasks remain.
- 2026-11-26 — T4 DONE. cartridges.ts seam + withCartridge + relayLauncher; live CLI check: --tools pins Read/Grep/Glob, no writes, no worktree, no messaging. server 2022/2023 (fleet token only), AC-1 p95 16.7 ms. 8 tasks remain.
- 2026-11-26 — T5 DONE. prompt.ts + meaning-plan.ts + meaning-types.ts; escaping mutation-checked. server 2028/2029 (fleet token only), AC-1 p95 16.8 ms. 7 tasks remain.
- 2026-11-26 — T6 DONE. meaning.ts + routes + MCP tool; AC-1..AC-5 server halves green. server 2032/2033 (fleet token only), AC-1 p95 16.7 ms. 6 tasks remain.
- 2026-11-26 — T7 DONE. ask.ts + routes + MCP tool; AC-6 and AC-8 server tests green (all 7 node acceptance tests now pass). server 2036/2038 (fleet token + one load flake, green alone), AC-1 p95 16.7 ms. 5 tasks remain.
- 2026-11-26 — T8 DONE. Concept limits, concepts only on the repository batch, endMeaningFor/endAsksFor on DELETE, post-await re-check. server atlas 83/83, full 2042/2043 (fleet token only), AC-1 p95 16.8 ms. 4 tasks remain.
- 2026-11-26 — T9 DONE. 7 client calls + types; meaning-settings.ts cap validation. server 2043/2044 (fleet token only), dashboard 2240/2240, AC-1 p95 16.7 ms. 3 tasks remain.
- 2026-11-26 — T10 DONE. Explain dialog, N stale, inspector summary, probe.select, live updates; AC-1, AC-2, AC-4 fully green. dashboard 2245/2246 (stale built bundle only, rebuilt at T12), AC-1 p95 16.7 ms. 2 tasks remain.
- 2026-11-26 — T11 DONE. Ask box, Concepts tab, lit stars + timed fly-through; malformed meaning replies no longer crash the Atlas. All 8 locked criteria green. dashboard 2256/2257 (stale built bundle only), AC-1 p95 16.7 ms. 1 task remains.
- 2026-11-26 — T12 DONE. 8/8 locked acceptance green; codeatlas 130/130, server 2043/2044 (fleet token only), dashboard 2257/2257; bundle +11.6 kB (+0.8%); AC-1 p95 16.8 ms. Cartridge paths in docs/codeatlas-meaning/cartridge-paths.md. 0 tasks remain.
