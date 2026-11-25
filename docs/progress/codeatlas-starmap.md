# CodeAtlas 2: the starmap — progress

Plan: `docs/codeatlas-starmap/plan.md`. Experiment journal: `docs/codeatlas-starmap/runlog.md`.
Locked contract: `acceptance/codeatlas-starmap/*` and `dashboard/src/components/__tests__/ac-8-atlas-nav.test.tsx` (never edited).
Metric: AC-1 p95 frame time (ms, lower is better), target ≤ 33 ms and max frame ≤ 100 ms, on the synthetic 5,000-file map.

| ID | Title | Status | Commit | Notes |
|---|---|---|---|---|
| T1 | Commit the contract and the plan | DONE | 1e22380 | Red baseline: AC-2/AC-3 404 on /starmap, AC-8 no AtlasPanel, Playwright not installed |
| T2 | Main author per file (readOwnership) | DONE | 23b7975 | AC-2; packages/codeatlas/test/ownership.test.ts 2/2; runner bundle rebuilt (source de658d5701b9) |
| T3 | Positions table and layout | DONE | 582a1fb | AC-3, AC-4; server/test/atlas-layout.test.ts 5/5; pack 5,000 files 28 ms, reconcile +50 54 ms |
| T4 | The starmap endpoint | DONE | 93132bb | AC-2 + AC-3 green; AC-3 amended (contract v2: stdout flush before exit); server/test/atlas-starmap.test.ts 3/3 |
| T5 | Client and Playwright | DONE | c4dd4d5 | getStarmap + Starmap types; @playwright/test 1.49.1 (chromium 1148); AC-4 now fails on the missing Atlas, not the tool |
| T6 | Scene, camera, hit-test, labels, search (pure) | DONE | 0a21e2a | AC-4, AC-7 logic; dashboard/src/atlas/__tests__/atlas-logic.test.ts 11/11 |
| T7 | Renderer, probe, AtlasPanel shell | DONE | 137081c | AC-1 PASS: p95 16.7–16.8 ms, max 16.8 ms (4 runs). Brought the bare view wiring forward from T11 (AC-1 opens #atlas/<id>) |
| T8 | Lenses | DONE | 776fd06 | AC-5 PASS; lenses.test.ts 11/11; AC-1 re-measured p95 16.8 ms |
| T9 | Inspector and selection | DONE | 9043a01 | AC-6 PASS, AC-4 PASS; AtlasInspector.test 4/4; planet zoom 14, fit cap 12; AC-1 16.7 ms |
| T10 | Search and cycles | DONE | 8d2f538 | AC-7 green after amendment (contract v3: line 19 adds `src/hotel.ts#HotelRoom.rate`); flight.test.ts 5/5 |
| T11 | The Atlas view wiring | DONE | 4471b5a | AC-8 PASS 5/5; last map remembered, No maps yet → Maps, Map not found, Open in Atlas; committed without T10's hunks; AC-1 16.7 ms |
| T12 | Sci-fi style and docs | DONE | 9e50f11 | AC-9 sci-fi half passes (stops only at `fantasy: style` → T14); DESIGN.md `## The Atlas`; star drawn size capped; labels off stars; bundle 1,445.54 → 1,480.41 kB (+34.9 kB, gzip +12.0 kB) |
| T13 | Full verification | DONE | 62828ba | 8/9 locked green on contract v4 (AC-1 6/6, p95 16.7 ms); AC-9 fantasy half → T14 |
| T14 | Fantasy realm atlas (waits for the person's sheet) | DEFERRED by the person | | AC-9 fantasy half; the person will add the realm sheet later — a follow-up, not this run |

## Log
- 2026-11-25 — Stage 3 set up. 14 tasks TODO. Baseline: 9/9 locked tests failing (before any work). Dashboard bundle before: `App-*.js` 1,454,716 bytes (server/public, last built bundle).
- 2026-11-25 — T1 DONE. Locked files committed unchanged (sha256 prefixes in runlog). 13 tasks remain (T14 waits for the sheet).
- 2026-11-25 — T2 DONE. readOwnership (non-bulk, by email, tie → first email, read-only). codeatlas 121/121. 12 tasks remain.
- 2026-11-25 — T3 DONE. atlas_positions + lib/atlas/layout.ts (d3-hierarchy 3.1.2). server 2011/2012 (fleet token only). 11 tasks remain.
- 2026-11-25 — T4 BLOCKED on a defect in the locked AC-3 test (child stdout truncated at 8,192 bytes). Product passes AC-3 with the one-line flush fix (scratch). Work kept uncommitted.
- 2026-11-25 — T5 DONE (T4 waits on the person's AC-3 decision; T5 does not depend on it). 9 tasks remain after T4 (T4, T6–T13), T14 waits for the sheet.
- 2026-11-25 — T6 DONE. Pure Atlas modules (scene, camera, hitTest, labels, search). T4 still waits on the person. 9 remaining (T4, T7–T14).
- 2026-11-25 — T7 DONE. WebGL2 renderer + probe + AtlasPanel shell + atlas view/route. AC-1 passes (p95 16.8 ms). T4 still waits on the person. 8 remaining (T4, T8–T14).
- 2026-11-25 — T8 DONE. Lens registry (7 files), Lens select, legend, ranked list, coupling arcs. AC-5 passes. T4 still waits on the person. 7 remaining (T4, T9–T14).
- 2026-11-25 — T9 DONE. Inspector, click selection, Escape, selection lanes. AC-4 and AC-6 pass. T4 still waits on the person. 6 remaining (T4, T10–T14).
- 2026-11-25 — T10 WAITING: a second locked-test defect (AC-7 line 19). Product passes AC-7 with the one-line fix (scratch). Kept uncommitted with T4.
- 2026-11-25 — T12 DONE (committed without T10's hunks, which stay uncommitted with T10). T11 waits behind T10 (same file). 6 remaining (T4, T10, T11, T13, T14) + T12 done.
- 2026-11-25 — No workable task: T4 (AC-3) and T10 (AC-7) wait on the person; T11 behind T10; T13 behind T4/T10/T11; T14 waits for the realm sheet.
- 2026-11-25 — T11 DONE (built ahead of T10: same file, independent criterion; committed without T10's hunks). AC-8 passes. 4 remaining (T4, T10, T13, T14).
- 2026-11-25 — T4 DONE. AC-3 amendment approved (contract v2, approve-anyway at the person's request); endpoint + fixed AC-3 test committed.
- 2026-11-25 — T10 DONE. AC-7 amendment approved (contract v3); search, fly-to and cycles committed with the fixed AC-7 test.
- 2026-11-25 — AC-1 amended (contract v4, 3adcbea). T13 DONE: 8/9 locked pass; only AC-9's fantasy half remains (T14, waits for the realm sheet). 1 remaining (T14).
- 2026-11-25 — T14 DEFERRED by the person ("we'll add the realm fantasy map later"). Run closed: 13/13 in-scope tasks done, T14 deferred.
- 2026-11-25 — Review triage (stage 4): P1 0, P2 6 (todos/codeatlas-starmap/p2.md), P3 4 resolved: loading notice added (AtlasPanel.loading.test.tsx); the brief's 'small stars merged into their system's glow when zoomed out' is NOT implemented — stars stay at a minimum drawn size (renderer.ts:49); recorded here as a descope for the person to confirm or schedule (labels and planets do follow LOD); demo mode shows 'No maps yet' (no demo starmap) — accepted as is; starmap.ts hand-copies the codeatlas read types because server tsconfig rootDir=src forbids importing packages/codeatlas/src types — drift is caught at runtime by AC-2 and server/test/atlas-starmap.test.ts, no change.
