# CodeAtlas 3: Meaning and Ask — run log

Append-only journal of experiments and measurements across every task. Newest at the bottom.

**Metric contract (no regression only).** CodeAtlas 2 AC-1: p95 frame time in ms, lower is better. Target ≤ 33 ms, with max frame ≤ 100 ms. CodeAtlas 2's own reference is p95 16.7 ms on this Mac (docs/codeatlas-starmap/runlog.md, T13).
Workload: `make-payload.ts synthetic` (5,000 files, 200 folders) served by the stubbed API, fit-to-view, 1 s warm-up, 5 s scripted pan and zoom.
Measure: `npx playwright test -c acceptance/codeatlas-starmap/playwright.config.ts ac-1-smooth-5000` (prints `AC-1: … p95 frame time X ms, max Y ms`).
Measured after each dashboard task (T10, T11) and at T12. There are no optimisation experiments: the meaning layer must simply not slow the starmap down.

**Correctness.**
- Per task: its own set-based tests (red first), then the acceptance commands of the ACs it names (the contract in docs/progress/codeatlas-meaning.md).
- Full suite: `npm test -w @neoncore/codeatlas && npm test -w @neoncore/server && npm test -w @neoncore/dashboard`, plus the 8 acceptance commands.
- Known failures from before this stage (CodeAtlas 2 runlog): the server's `the fleet token is a real secret` (this Mac's token; needs the person).

## Entries
- 2026-11-26 — Stage 3 set up. 12 tasks TODO. Baseline: 8/8 locked acceptance tests failing (`ERR_MODULE_NOT_FOUND …/server/src/lib/atlas/cartridges.ts`).

### T1 — Commit the contract and the plan (development; start e6a8304)
Acceptance: the locked files and plan docs committed byte-for-byte; red baseline recorded.
- `node --import tsx --test acceptance/codeatlas-meaning/<f>.test.ts` for ac-1-estimate, ac-2-run, ac-3-cache, ac-4-stale, ac-5-cap, ac-6-citations, ac-8-repo-is-data → each exit 1; `Cannot find module '…/server/src/lib/atlas/cartridges.ts'`
- `npx playwright test -c acceptance/codeatlas-meaning/playwright.config.ts` → `5 failed` (ac-1-estimate, ac-2-inspector, ac-4-stale, ac-6-citations, ac-7-flight), each failing while building its world on the same missing module
- Locked file sha256 (prefix) at commit: 8a55aefe87ce ac-1-estimate.spec.ts; bd2f2d00bbb6 ac-1-estimate.test.ts; 2cedca3d531a ac-2-inspector.spec.ts; d0a1acdb6ab0 ac-2-run.test.ts; d6cec16ac984 ac-3-cache.test.ts; 95493ea073ba ac-4-stale.spec.ts; 70b0321d41a0 ac-4-stale.test.ts; d0bde28ae263 ac-5-cap.test.ts; 5d8adaf08f1f ac-6-citations.spec.ts; 66289c4f7285 ac-6-citations.test.ts; dafb0f7fe27a ac-7-flight.spec.ts; 497225cabe09 ac-8-repo-is-data.test.ts; 367fdb681970 helpers.ts; 609158e6c5fb package.json; 3e5f12716035 playwright.config.ts; 3787b73279fa ui.ts (all under acceptance/codeatlas-meaning/)
- Playwright's test-results/ output (not part of the contract) removed, not committed.
- Verdict: DONE. Metric not applicable (no product code).
