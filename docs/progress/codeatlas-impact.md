# CodeAtlas 4: Change impact — progress

Plan: `docs/codeatlas-impact/plan.md`.
Locked contract: `acceptance/codeatlas-impact/*` (never edited; the contract text is the header of `helpers.ts`).
Metric (no regression only): CodeAtlas 2 AC-1 p95 frame time on the synthetic 5,000-file map, ≤ 33 ms (16.7 ms before this work).
Every task: a set-based test first (red), then the code, then the named acceptance commands. Commit per task
(author manny@algofields.com, no Claude co-author line).

Built by ONE cartridge in `/Users/mannyhenri/code/neoncore`, working T1→T12 in order (the person chose a single-cartridge
build on 2026-11-28; the shard split was dropped). S1/S2/S3 below are task groups, built in that order.

## Task groups (formerly shards)

| Shard | Owns | May stub until merge | Criteria |
|---|---|---|---|
| S1 engine | `packages/codeatlas/src/{impact-types,impact,impact-diff,impact-risk,coverage}.ts`, `store.ts` (readers), `index.ts`, `packages/codeatlas/test/impact-*`, the runner bundle | nothing — it goes first | AC-1..AC-4 (engine halves) |
| S2 server + MCP + wiring | `server/src/lib/atlas/impact.ts`, `impact-brief.ts`, the two impact routes in `server/src/routes/atlas.ts`, `server/src/mcp-server.ts`, `server/src/lib/goal-pilot-runner.ts`, `server/src/lib/work-standard.ts`, `docs/WORK-STANDARD.md`, `docs/local-model-routing.md`, `server/test/atlas-impact*` | `resolveChange` / `computeImpact` with a fixed ImpactCore until T3–T5 land | AC-1..AC-6 (green end to end), AC-5, AC-6 |
| S3 dashboard | `packages/client` impact call + types, `dashboard/src/atlas/useImpact.ts`, renderer/probe impact, `dashboard/src/components/atlas/Impact*.tsx`, `AtlasPanel.tsx` + inspector wiring, dashboard tests, `docs/DESIGN.md` note | the route: hand-made ImpactResult fixtures until T6 lands | AC-7 |

**Order.** S1 (T1–T5) first, then S2 (T6–T9) on the real engine, then S3 (T10–T11), then T12. The "may stub" column
no longer applies: each group builds on the finished one before it.

## Tasks

| ID | Shard | Title | Status | Commit | Notes |
|---|---|---|---|---|---|
| T1 | S1 | Commit the contract and the plan; record the red baseline | DONE | e057f03 | AC-1..AC-7 red (404 /impact; tool not listed; no "## Change impact") |
| T2 | S1 | `impact-types.ts` (ImpactCore, ImpactResult, ChangeInput, Factor, warnings) + `readCoupling`, `readImpactGraph` | DONE | ea21948 | Unblocks S2 and S3 — push first |
| T3 | S1 | `computeImpact` for symbol / file: reverse BFS, distance, path, alsoCheck, retest graph + history | DONE | d4b9827 | AC-1, AC-4. impact-bfs set test (every edge kind × certainty, cycles) |
| T4 | S1 | `impact-risk.ts` (D6) + `coverage.ts` (lcov, Istanbul final / summary) | DONE | c3ef1a9 | AC-3. impact-risk + coverage set tests |
| T5 | S1 | `impact-diff.ts`: diff parser, Myers line diff, working tree via cat-file, range via tree diff, D4 line rule; rebuild runner bundle | DONE | afd8b1c | AC-2. impact-diff set + impact-git-safety tests |
| T6 | S2 | `server/src/lib/atlas/impact.ts` + `POST /api/atlas/:id/impact`, `POST /api/atlas/impact` (map-or-refresh, 200 s wait, 400/413/503) | DONE | af1d6f5 | AC-1..AC-4 end to end once T3–T5 land. atlas-impact route test |
| T7 | S2 | MCP tool `neoncore_atlas_impact` (thin POST, JSON text) | DONE | 7cb0487 | AC-5 |
| T8 | S2 | `impact-brief.ts` + two-phase launch of the "CE: Phase 2 — Plan" stage | DONE | 7bbda41 | AC-6 (first test). pilot impact test: named / nothing named / map fails / timeout |
| T9 | S2 | Work Standard SCOPE clause (`work-standard.ts`, `docs/WORK-STANDARD.md`) (the `docs/local-model-routing.md` row came with T7) | DONE | d79b261 | AC-6 (second test); existing work-standard tests stay green |
| T10 | S3 | Client call + types; `useImpact`; `ImpactPanel`; Inspector Impact button | DONE | 163ba83 | AC-7 (panel). AtlasImpact component test |
| T11 | S3 | Impact tab (diff, working tree, range); shockwave rings + `scene().impact`; clicks select | DONE | 23c15e3 | AC-7 (wave, tab) |
| T12 | all | Join + full verification; DESIGN.md note | DONE | 998d732 | All 7 locked commands; CodeAtlas 1/2/3 acceptance; codeatlas / server / dashboard suites; tsc; starmap p95; `npm run build -w dashboard` |

## Log
- 2026-11-28 — Plan written (Phase 2). 12 tasks TODO across 3 shards.
- 2026-11-28 — Build switched to one cartridge (CE Develop and Optimize) at the person's request; tasks unchanged, worked in order. Baseline: 7/7 locked tests failing before any work.
- 2026-11-28 — T1 DONE. Locked files committed unchanged (sha256 prefixes in runlog); red baseline 6 node tests exit 1 + 1 Playwright spec failed, all on the missing impact route / tool / section. 11 tasks remain.
- 2026-11-28 — T2 DONE. impact-types.ts + readCoupling/readImpactGraph; runner bundle rebuilt (source 8baa13bcbd7b). codeatlas 133/133. 10 tasks remain.
- 2026-11-28 — T3 DONE. traverse() in impact.ts (risk joins in T4); on the practice repo c → b 1, a 2, main 3, retest a.test:graph + hist.test:history. codeatlas 142/142 excluding repo-config, which hangs on this Mac's git (fsmonitor hook; recorded, the person chose to continue). 9 tasks remain.
- 2026-11-28 — T4 DONE. Risk formula + coverage reader + computeImpact; practice repo c(): 25 Low / 40 Medium uncovered / 25 covered, repo untouched. codeatlas 160/160 excluding repo-config. 8 tasks remain.
- 2026-11-28 — T5 DONE. resolveChange for every input; the booby-trapped repo ran nothing; practice repo: diff / range / working tree all → c, radius b 1 a 2 main 3. codeatlas 184/184 excluding repo-config. 7 tasks remain.
- 2026-11-28 — T6 DONE. Impact service + both routes; AC-1, AC-3, AC-4 green end to end. AC-2: every impact check passes; its last line (git status `^ M`) can never match the trimmed helper output — a locked-test defect, waiting on the person to unlock AC-2. server atlas 104/104. 6 tasks remain.
- 2026-11-28 — T7 DONE. MCP tool neoncore_atlas_impact; AC-5 green over real stdio MCP. The routing-doc row moved in from T9 (the registry test requires it with the tool). 5 tasks remain.
- 2026-11-28 — T8 DONE. Plan-stage "## Change impact" (explicit names only, quoted as data, never blocks); AC-6 test 1 green. Goal-pilot + acceptance + atlas server tests 165/165. 4 tasks remain.
- 2026-11-28 — T9 DONE. SCOPE names neoncore_atlas_impact in the injected standard and the doc; AC-6 fully green; the standard's own 55 tests unchanged. 3 tasks remain.
- 2026-11-28 — T10 DONE. Impact panel + Inspector button + client call; dashboard 2272/2272 after the bundle rebuild; starmap p95 16.8 ms. 2 tasks remain.
- 2026-11-28 — T11 DONE. Impact tab + shockwave; dashboard 2278/2278; p95 16.8 ms. Locked AC-7 fails only at spec line 69 (a poll that throws before the probe exists after a reload); a copy with that one line fixed passes. Waiting on the person to unlock AC-7 (and AC-2). 1 task remains.
- 2026-11-28 — T12 DONE. Full verification: CodeAtlas 1/3 acceptance green, CodeAtlas 2 green but its pre-existing ac-9 fantasy style; codeatlas 184/184, server 2070/2071 (fleet token), dashboard 2277/2278 (AtlasAsk load timeout, 3/3 alone), tsc 0, p95 16.7 ms. Prompt budget: confer-milestone 2950 → 3050 for the SCOPE sentence. Locked AC 5/7; AC-2 and AC-7 wait on the person to unlock their one-line test defects. 0 tasks remain.
- 2026-11-29 — Retry from Develop and Optimize: the person unlocked AC-2 and AC-7; their recorded one-line test defects were fixed (9385d97: AC-2 porcelain regex accepts the trimmed line; AC-7 polls frames safely after reload). All 7 locked tests pass (node --test ac-1..ac-6 exit 0; playwright ac-7 1 passed). Awaiting re-lock. 12/12 tasks DONE.
