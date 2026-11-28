# CodeAtlas 4: Change impact — run log

Append-only journal of experiments and measurements across every task. Newest at the bottom.

**Metric contract (no regression only).** CodeAtlas 2 AC-1: p95 frame time in ms, lower is better. Target ≤ 33 ms, with max frame ≤ 100 ms. Reference before this work: p95 16.7 ms, max 16.8 ms on this Mac (docs/codeatlas-meaning/runlog.md, T12).
Workload: `make-payload.ts synthetic` (5,000 files, 200 folders) served by the stubbed API, fit-to-view, 1 s warm-up, 5 s scripted pan and zoom.
Measure: `npx playwright test -c acceptance/codeatlas-starmap/playwright.config.ts ac-1-smooth-5000` (prints `AC-1: … p95 frame time X ms, max Y ms`).
Measured after each dashboard task (T10, T11) and at T12. No optimisation experiments: impact must simply not slow the starmap down.

**Correctness.**
- Per task: its own set-based tests (red first), then the acceptance commands of the ACs it names (docs/progress/codeatlas-impact.md).
- Full suite: `npm test -w @neoncore/codeatlas && npm test -w @neoncore/server && npm test -w @neoncore/dashboard`, plus the 7 acceptance commands (AC-1..AC-6 `node --import tsx --test acceptance/codeatlas-impact/<f>.test.ts`, AC-7 `npx playwright test -c acceptance/codeatlas-impact/playwright.config.ts ac-7`).
- Known failures from before this stage: the server's `the fleet token is a real secret` (this Mac's token; needs the person); load-sensitive timing tests (CodeAtlas 3 runlog).

## Entries
- 2026-11-28 — Stage 3 set up (one cartridge, CE Develop and Optimize). 12 tasks TODO. Baseline: 7/7 locked acceptance tests failing (404 on /impact; tool not listed; no "## Change impact").

### T1 — Commit the contract and the plan (development; start 53e9774)
Acceptance: the locked files and plan docs committed byte-for-byte; red baseline recorded.
- `node --import tsx --test acceptance/codeatlas-impact/<f>.test.ts`:
  - ac-1-blast-radius, ac-2-change-inputs, ac-3-risk, ac-4-retest → each exit 1; `Cannot POST /api/atlas/<id>/impact` (404)
  - ac-5-mcp-tool → exit 1; `listed tools: neoncore_register, …` (no neoncore_atlas_impact)
  - ac-6-planner-impact → exit 1; `no "## Change impact" section in the Plan stage's context` and `docs/WORK-STANDARD.md SCOPE does not name the impact tool`
- `npx playwright test -c acceptance/codeatlas-impact/playwright.config.ts ac-7` → `1 failed`, while building its world on the same 404.
- Locked file sha256 (prefix) at commit: 190b51db3daa ac-1-blast-radius.test.ts; 11390ced6849 ac-2-change-inputs.test.ts; 57bf0a095371 ac-3-risk.test.ts; cf8d667df7f8 ac-4-retest.test.ts; 7254ccba0e0a ac-5-mcp-tool.test.ts; 6b5fb5e3ead6 ac-6-planner-impact.test.ts; 13cadca38dec ac-7-shockwave.spec.ts; 8d6870be034f helpers.ts; 609158e6c5fb package.json; f0fa5c666535 playwright.config.ts; 976ed216a72a ui.ts (all under acceptance/codeatlas-impact/) — identical to the hashes taken when the tests were locked.
- Playwright's test-results/ output (not part of the contract) removed, not committed.
- Verdict: DONE. Metric not applicable (no product code).

### T2 — impact-types.ts + readCoupling / readImpactGraph (development; start e057f03)
Acceptance: the one result shape exists for every later task; the engine can read every co-change pair (hidden or not) and every symbol line range, edge and file stat. Supports AC-1..AC-4.
- Red first: `npx vitest run test/impact-store.test.ts` → `Cannot find module '../src/impact-types.ts'` (no tests ran).
- Green: `npx vitest run test/impact-store.test.ts` → `Tests 3 passed (3)`.
- Mutation: readCoupling restricted to `WHERE hidden = 1` → `1 failed | 2 passed`; restored.
- `npm test -w @neoncore/codeatlas` → `1 failed | 132 passed (133)`: runner-bundle "is fresh" (store.ts is hashed). Rebuilt: `node scripts/build-codeatlas-runner.mjs` → `codeatlas runner collector → agent/runner/codeatlas (source 8baa13bcbd7b)`; rerun → `Tests 133 passed (133)`.
- tsc: server → 0 errors; packages/codeatlas → 1 error, pre-existing and untouched (test/meaning-store.test.ts:134, TS2769, a CodeAtlas 3 test file not changed here).
- Note: a repo-wide `git stash` / `stash pop` was used to compare the type check before and after; every working-tree file came back (git status identical, the stash list holds only the older stash@{0}). Not to be repeated: other people's uncommitted files live in this checkout.
- Verdict: DONE. Metric not applicable (no dashboard change).
