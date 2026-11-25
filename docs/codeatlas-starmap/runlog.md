# CodeAtlas 2: the starmap — run log

Append-only journal of experiments and measurements across every task. Newest at the bottom.

**Metric contract.** AC-1 p95 frame time, ms, lower is better; target ≤ 33 ms with max ≤ 100 ms.
Workload: `make-payload.ts synthetic` (5,000 files, 200 folders) served by the stubbed API, fit-to-view, 1 s warm-up, 5 s scripted pan and zoom.
Measure: `npx playwright test -c acceptance/codeatlas-starmap/playwright.config.ts ac-1-smooth-5000` (prints `AC-1: … p95 frame time X ms, max Y ms`).

## Entries
- 2026-11-25 — Plan-stage prototype (discarded code, see eng-review.md): raw WebGL2 with 5,000 instanced stars and 200 overlay labels, Chromium headless shell 131, ANGLE Metal (AMD Radeon Pro Vega II). p95 16.7 / 16.8 ms, max 16.8 ms. This is the reference the real renderer is held against.

### T1 — Commit the contract and the plan (development; start e0ac49b)
Acceptance: the locked files and plan docs are committed byte-for-byte; the red baseline is recorded.
- `node --import tsx --test acceptance/codeatlas-starmap/ac-2-starmap-endpoint.test.ts` → exit 1; Cannot GET /api/atlas/96d13907-af15-4417-8d25-e7b43993b152/starmap
- `node --import tsx --test acceptance/codeatlas-starmap/ac-3-stable-layout.test.ts` → exit 1; Cannot GET /api/atlas/d0cd79d1-eac6-4b84-bc03-419bbe3fe256/starmap
- `npm test -w @neoncore/dashboard -- ac-8-atlas-nav` → exit 1; Failed to resolve import "../AtlasPanel"
- `npx --no-install playwright test … ac-1-smooth-5000` → exit 127; sh: playwright: command not found
- Locked file sha256 (prefix) at commit: 7cf5a8cffc94 acceptance/codeatlas-starmap/ac-1-smooth-5000.spec.ts; 388a269b4ff9 acceptance/codeatlas-starmap/ac-2-starmap-endpoint.test.ts; 14766ec44023 acceptance/codeatlas-starmap/ac-3-stable-layout.test.ts; ce2c5d911add acceptance/codeatlas-starmap/ac-4-drawn.spec.ts; 56b7f500e218 acceptance/codeatlas-starmap/ac-5-lenses.spec.ts; bdd2890a31ec acceptance/codeatlas-starmap/ac-6-inspector.spec.ts; 9bfdb1e6bfd5 acceptance/codeatlas-starmap/ac-7-search-cycles.spec.ts; 7ac34d526ae5 acceptance/codeatlas-starmap/ac-9-themes.spec.ts; f2a266cae4d6 acceptance/codeatlas-starmap/contract.ts; 7794a3049d8e acceptance/codeatlas-starmap/make-payload.ts; 609158e6c5fb acceptance/codeatlas-starmap/package.json; 5ca86b780974 acceptance/codeatlas-starmap/playwright.config.ts; 7c0a6a7d0b17 acceptance/codeatlas-starmap/ui.ts; 74515984428c dashboard/src/components/__tests__/ac-8-atlas-nav.test.tsx; 
- Verdict: DONE. No metric for this task (not applicable).

### T2 — Main author per file (development; start 1e22380)
Acceptance: readOwnership(atlasPath) gives each file's main author by non-bulk commits per email (tie → lexicographically first email) and its share; files with no non-bulk history are absent; read-only; moves AC-2.
- Red: `npx vitest run test/ownership.test.ts` (packages/codeatlas) → 2 failed, `(0 , readOwnership) is not a function`.
- Green: same command → `✓ test/ownership.test.ts (2 tests)`.
- `npm test` (packages/codeatlas) → first run 120/121: runner-bundle freshness (`expected '82811feb…' to be 'de658d57…'`) because the engine sources changed; `node scripts/build-codeatlas-runner.mjs` → `codeatlas runner collector → agent/runner/codeatlas (source de658d5701b9)`; rerun → `Test Files 18 passed (18) · Tests 121 passed (121)`.
- `npm test -w @neoncore/server` → `tests 2007 · pass 2006 · fail 1` — the one failure is the pre-existing `the fleet token is a real secret, not a placeholder` (this Mac's ~/.neoncore/token; needs the person).
- `npm test -w @neoncore/dashboard` → `Tests 1 failed | 2163 passed (2164)`, files 2 failed: the pre-existing `AppChrome.placement … served bundle is not older than the source` (server/public not rebuilt; not ours to rebuild) and the locked `ac-8-atlas-nav` (red until T11: no AtlasPanel yet).
- Metric: not applicable (no renderer yet). Verdict: DONE.

### T3 — Positions table and layout (development; start 23b7975)
Acceptance: deterministic pack (systems nested like folders, stars inside, no overlap, files at the top in the open); reconcile adds/removes without moving anything that stays; a full system grows around its fixed centre; positions kept in atlas_positions, nothing rewritten when unchanged; deletePositions per map. Moves AC-3, AC-4.
- `npm i -w @neoncore/server --save-exact d3-hierarchy@3.1.2` and `-D @types/d3-hierarchy@3.1.7`.
- Red: `NODE_ENV=test node --import tsx --test test/atlas-layout.test.ts` → `ERR_MODULE_NOT_FOUND … lib/atlas/layout.ts`, pass 0 fail 1.
- First green attempt: pass 4 fail 1 — `full: README.ts overlaps src/util/x044.ts`: a grown system's new stars could land on stars outside it. Fix 1 (search past the edge clears every star) → still `README.ts overlaps src/util/x044.ts` (the next insertion searched inside the now-larger system against its own children only). Fix 2 (inside search also clears any star reaching into the system's disc) → pass 5 fail 0.
- Mutation: kept stars nudged by 0.001 in reconcile → pass 2 fail 3; restored.
- Timing (scratch script, 200 folders × 25 files): `pack 5000 28 ms`, `reconcile +50 54 ms, upserts 50`, `reconcile unchanged 4 ms`.
- `npx tsc --noEmit -p server` → exit 0. `npm test -w @neoncore/server` → tests 2012, pass 2011, fail 1 (pre-existing fleet token). Dashboard → 1 failed | 2163 passed (pre-existing AppChrome stale bundle; locked ac-8 red until T11). codeatlas → 121 passed.
- Metric: not applicable. Verdict: DONE.
