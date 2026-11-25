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

### T4 — The starmap endpoint (development; start 582a1fb)
Acceptance: GET /api/atlas/:id/starmap → contract payload, read-only; 404 unknown; 409 not ready / atlas missing; positions removed with the map; orphans swept at boot. Turns AC-2 and AC-3 green.
- Red: `NODE_ENV=test node --import tsx --test test/atlas-starmap.test.ts` → `does not provide an export named 'sweepOrphanPositions'`, pass 0 fail 1.
- Built: server/src/lib/atlas/starmap.ts (codeatlas store loaded lazily: src under tsx, dist under node), route in routes/atlas.ts, deletePositions in deleteMapRow, sweepOrphanPositions at boot (index.ts).
- Green: test/atlas-starmap.test.ts → pass 3 fail 0.
- LOCKED AC-2 `node --import tsx --test acceptance/codeatlas-starmap/ac-2-starmap-endpoint.test.ts` → exit 0, pass 1 fail 0.
- LOCKED AC-3 `node --import tsx --test acceptance/codeatlas-starmap/ac-3-stable-layout.test.ts` → exit 1: `SyntaxError: Unterminated string in JSON at position 8184`. Cause (in the locked test, not the product): its restarted-server child does `process.stdout.write(...)` then `process.exit(0)` at once; on macOS a pipe write beyond 8,192 bytes completes asynchronously, so exit truncates it at exactly 8,192 bytes (8,184 of JSON + the 8-byte `\n@@200@@` prefix). The fixture payload is 10,808 bytes (files 4,104, edges 2,960, symbols 2,723, hotspots 523 …); the contract's own required fields exceed 8 KB, so no legitimate payload change fits.
- Evidence the product meets AC-3: a scratch copy (scratchpad/ac3-fixed.test.mts) differing ONLY in that line — `process.stdout.write(…, () => process.exit(0))` (diff shown, 1 line) — → pass 1 fail 0: same positions on reopen and from a restarted process; add/edit/delete move nothing; new star inside src without overlap.
- `npx tsc --noEmit -p server` → exit 0. `npm test -w @neoncore/server` → tests 2015, pass 2014, fail 1 (pre-existing fleet token).
- STOPPED FOR DISCUSSION: the locked AC-3 cannot pass on this Mac as written. T4 left uncommitted (not marked DONE). Options: (A) the person unlocks AC-3 for the one-line flush fix above [recommended]; (B) the person accepts AC-3 on this evidence / switches it to checklist; (C) make stdout blocking from product modules the child imports — rejected: it changes the live server's logging behaviour to satisfy a test.

### T5 — Client and Playwright (development; start b08b6c2; T4 waiting on the person, T5 independent of it)
Acceptance: client getStarmap(id) → GET /api/atlas/:id/starmap with the StarmapPayload type; @playwright/test pinned in the dashboard and resolvable as `npx playwright` from the root; browser specs fail on the missing UI, not on the missing tool.
- Red: extended dashboard/src/__tests__/client.atlas.test.ts (row + method set + typed starmap / 409 ApiError) → `× covers every atlas method of the client`.
- Green: `npx vitest run --root dashboard src/__tests__/client.atlas.test.ts` → `Tests 12 passed (12)`.
- `npm i -D -w @neoncore/dashboard --save-exact @playwright/test@1.49.1`; `npx playwright --version` (root) → `Version 1.49.1`; `npx playwright install chromium` → cached chromium_headless_shell-1148 present.
- `npx playwright test -c acceptance/codeatlas-starmap/playwright.config.ts ac-4-drawn` → `TimeoutError: page.waitForFunction … __neoncoreAtlas` (1 failed): Vite started, the real payload was built, the Atlas does not exist yet — as expected until T7.
- Suites: dashboard `Tests 1 failed | 2165 passed (2166)` (pre-existing AppChrome stale bundle; locked ac-8 red until T11); codeatlas 121 passed; server tests 2015 pass 2014 fail 1 (fleet token). `tsc --noEmit -p dashboard` errors only in the locked ac-8 file (AtlasPanel / atlasIdFromHash arrive in T11).
- Metric: not applicable (no renderer yet). Verdict: DONE.

### T6 — Scene, camera, hit-test, labels, search (development; start c4dd4d5; T4 still waiting on the person)
Acceptance: pure modules in dashboard/src/atlas — scene (stars at payload positions; planets = function/class/method on rings; file-level import+call lanes both ways; cycle files and lanes; hidden pairs), camera (round-trip, fit with cap, zoom about a point, pan), hit-test (planet > star > system, grid), labels (greedy, no overlap, inside viewport, priority), search (path / name, any case). Moves AC-4 and AC-7 (logic).
- Red: `npx vitest run src/atlas/__tests__/atlas-logic.test.ts` → `Failed to resolve import "../scene"`.
- Green: same → `✓ src/atlas/__tests__/atlas-logic.test.ts (11 tests)`.
- Mutations: inheritance counted as a hyperlane → `1 failed | 10 passed`; label overlap check disabled → `1 failed | 10 passed`; both restored → 11 passed.
- `.gitignore`: acceptance/codeatlas-starmap/test-results/ (Playwright's output folder, created by the T5 run).
- `npm test -w @neoncore/dashboard` → `Tests 1 failed | 2176 passed (2177)`, files 2 failed: pre-existing AppChrome stale bundle; locked ac-8 (red until T11). `tsc --noEmit -p dashboard`: no errors outside the locked ac-8 file. Server and codeatlas untouched by this task (last run at T5: 2014/2015, 121/121).
- Metric: not applicable (no renderer yet). Verdict: DONE.

### T7 — Renderer, probe, AtlasPanel shell (development + metric; start 0a21e2a; T4 still waiting on the person)
Acceptance: WebGL2 renderer (instanced system rings, stars with glow, planets, selection/cycle rings; hyperlanes and coupling arcs as lines; labels on a 2D overlay via fillText; colours in their own buffer; redraw only when dirty; context loss handled; DPR ≤ 2); window.__neoncoreAtlas probe (contract.ts); AtlasPanel with canvas, wheel zoom, drag pan, Map picker, no-WebGL notice. TASK_TARGET = OVERALL_TARGET (AC-1: p95 ≤ 33 ms, max ≤ 100 ms).
- Scope note: AC-1 opens the full app at `#atlas/<id>`, so the bare view wiring moved here from T11: `atlas` in VIEWS (after maps) + title, the Atlas NavItem next to Maps, `<AtlasPanel />` in <main>, `atlasIdFromHash` routing on load and hashchange, views.registry.test.ts updated. T11 keeps: empty / not-found states, the remembered last map, the Maps "Open in Atlas" link, demo mode.
- MEASURE (env: Mac Pro, AMD Radeon Pro Vega II, Chromium headless shell 131 / ANGLE Metal, Playwright 1.49.1, viewport 1440×900, synthetic 5,000 files / 200 folders):
  - run 1: `AC-1: 303 frames in 5 s, p95 frame time 16.8 ms, max 16.8 ms, redraws 228` ✓
  - run 2: `p95 16.7 ms, max 16.8 ms, redraws 228` ✓
  - run 3: `p95 16.7 ms, max 16.8 ms, redraws 228` ✓
  - run 4 (final committed state, after the centreOn rename): `p95 16.8 ms, max 16.8 ms, redraws 228` ✓
  Baseline = first measurement (no renderer existed before); the numbers sit on the 60 Hz frame cadence, so the renderer is not the limit. Target MET; no optimisation needed, no experiments run.
- Gate fix: `focusTheft.test.tsx` (a convention scan for `.focus(`) flagged `r.focus(id, zoom)` in probe.ts — a camera move, not DOM focus. Renamed the renderer method to `centreOn`; the probe keeps its contract name `focus` → focusTheft, views.registry, designGuard, App.demoMode.smoke: `Tests 52 passed (52)`.
- `npm test -w @neoncore/dashboard` → `Tests 5 failed | 2178 passed (2183)`: pre-existing AppChrome stale bundle (1) + locked ac-8 cases for T11 (4: picker/last map, no maps, not found, Maps link); ac-8's view-registry case now passes. `tsc --noEmit -p dashboard`: no errors outside the locked ac-8 file.
- Verdict: DONE · baseline 16.8 ms · final 16.8 ms · task target MET.

### T8 — Lenses (development; start 137081c; T4 still waiting on the person)
Acceptance: lens registry in dashboard/src/atlas/lenses (one file per lens: structure, complexity, churn, hotspots, ownership, age, coupling; palettes.ts; lens.ts helpers); `<select aria-label="Lens">`, `atlas-legend`, `atlas-ranked` (top 10, highest first); coupling arcs only under the coupling lens; colour buffer rewritten on a switch, positions untouched. Moves AC-5.
- Red: `npx vitest run src/atlas/__tests__/lenses.test.ts` → `Failed to resolve import "../lenses"`.
- Green: → `✓ src/atlas/__tests__/lenses.test.ts (11 tests)`.
- Mutation: the top stop returned one stop early → `6 failed | 5 passed`; restored → 11 passed.
- LOCKED AC-5 first run → `strict mode violation: getByLabel('Lens', { exact: true }) resolved to 2 elements` — my sidebar aside was also labelled "Lens"; relabelled it "Legend and ranking" → `npx playwright test … ac-5-lenses` → `1 passed (9.0s)`.
- MEASURE after the panel change (sidebar narrows the canvas): `AC-1: 304 frames in 5 s, p95 frame time 16.8 ms, max 16.8 ms, redraws 228` ✓ — no regression.
- `npm test -w @neoncore/dashboard` → `Tests 5 failed | 2189 passed (2194)`: pre-existing AppChrome stale bundle (1) + locked ac-8 cases for T11 (4). tsc: no errors outside the locked ac-8 file.
- Verdict: DONE · AC-1 regression check 16.8 ms (target met, not a task target).

### T9 — Inspector and selection (development; start 776fd06; T4 still waiting on the person)
Acceptance: click → hit-test (planet > star > system) → selection; `<aside aria-label="Inspector">` with dt/dd rows (file: Path…Last changed UTC; symbol: Name, Kind, Line, Complexity; folder: Folder, Files); Depends on / Used by entries select their file; Escape and Close clear; the selection's file-level lanes drawn; repo text as React text. Moves AC-6, AC-4.
- Red: `npx vitest run src/atlas/__tests__/AtlasInspector.test.tsx` → `Failed to resolve import "../../components/AtlasInspector"`. Green → `(4 tests)` passed.
- Mutation: Used by fed the depends-on list → `1 failed | 3 passed`; restored → 4 passed.
- First locked runs: AC-6 → `expect(panel).toBeVisible()` failed after clicking a planet; AC-4 → `planet src/report.ts#Report is not named` (labels: `["report.ts", "RegionalReport.title"]`). One cause: at planetZoom × 2 = 80 px/unit a fixture star is ~320 px across its radius, so its planets orbit ~430 px out — off the canvas (no label, no clickable point). Fix: PLANET_ZOOM 40 → 14 and FIT_ZOOM_CAP 30 → 12 (planets still never at fit: 14 > 12). Unit tests `src/atlas` → 26 passed.
- LOCKED: AC-6 `1 passed (8.3s)`; AC-4 `1 passed (8.1s)`; AC-5 regression `1 passed (8.3s)`.
- MEASURE: `AC-1: 303 frames in 5 s, p95 frame time 16.7 ms, max 16.8 ms, redraws 228` ✓.
- `npm test -w @neoncore/dashboard` → `Tests 5 failed | 2193 passed (2198)`: pre-existing AppChrome (1) + locked ac-8 for T11 (4). tsc: no errors outside the locked ac-8 file.
- Verdict: DONE · AC-1 16.7 ms (regression check).

### T10 — Search and cycles (development; start 9043a01; T4 still waiting on the person)
Acceptance: input type=search "Search the map"; `atlas-search-results` entries with data-id; choosing one selects it and flies the camera there (eased, wheel/drag take over); "Cycles" checkbox highlights cycle files and the lanes inside the cycle (added to the selection's). Moves AC-7.
- Red: `npx vitest run src/atlas/__tests__/flight.test.ts` → `Failed to resolve import "../flight"`. Green → `(5 tests)` passed. `npx vitest run src/atlas` → 31 passed.
- PLANET_ZOOM moved to camera.ts (re-exported by renderer.ts) so flight.ts ↔ renderer.ts do not import each other.
- LOCKED AC-7 → 1 failed at the test's own line 19: `expect(want).toEqual(sorted(['src/hotel.ts', 'src/util/shotgun.ts', 'src/hotel.ts#HotelRoom', 'src/thermal.ts#hotSpotCount']))` — received also `src/hotel.ts#HotelRoom.rate`. `want` is computed from the payload (symbols whose NAME contains "hot"); CodeAtlas 1 names a method by its qualified name (`HotelRoom.rate`, cf. `RegionalReport.title` in AC-4), and AC-2 requires payload names to equal the atlas's. The hard-coded list is wrong; no product change can satisfy both AC-2 and this line. DEFECT IN THE LOCKED TEST (second, after AC-3).
- Evidence the product meets AC-7: a temporary copy (.scratch-ac7/, deleted after) differing only in line 19 (adds `'src/hotel.ts#HotelRoom.rate'`; diff shown, plus the ./ui.ts import made absolute) → `1 passed (9.9s)`: exact search set, fly-to centred within 10 %, selection + Inspector, cycles highlight and lanes, off clears.
- Regression: AC-1 `p95 16.7 ms, max 16.8 ms, redraws 228` ✓; AC-4, AC-5, AC-6 each `1 passed`.
- `npm test -w @neoncore/dashboard` → `Tests 5 failed | 2198 passed (2203)`: pre-existing AppChrome (1) + locked ac-8 for T11 (4). tsc: no errors outside the locked ac-8 file.
- STOPPED FOR DISCUSSION (same rule as T4): T10 left uncommitted, not marked DONE. Options: (A) the person unlocks AC-7 for the one-line fix — add 'src/hotel.ts#HotelRoom.rate' to the list on line 19 [recommended]; (B) the person accepts AC-7 on this evidence; (C) shorten method names in the payload to 'rate' — rejected: breaks AC-2 (payload names must equal the atlas's) and loses the class context.

### T12 — Sci-fi style and docs (development; start 66a9348 = 9043a01 + heartbeats; T4 and T10 waiting on the person; T11 waits behind T10 — same file)
Acceptance: the starmap is Night Glass (ink ground, neon-500 selection/lanes, danger red cycles, text greys, no ember); DESIGN.md `## The Atlas`; AC-9's sci-fi half passes (fit and file zoom: dark ground, not blank, labels clear); bundle size before/after.
- Red: `npx vitest run src/atlas/__tests__/atlas.design.test.ts` → 3 passed, 1 failed (`no "## The Atlas" section`) — the tokens were already right from T7. DESIGN.md section written → design test + designGuard `15 passed`.
- LOCKED AC-9 first run → `scifi: the ground is not dark space — Expected < 0.25, Received 0.278`. Screenshot (scratch .scratch-ac9 probe, deleted after): at file zoom stars were drawn at full world size (~120 px radius) — flat discs flooding the canvas, incl. the corner (fit corner 0.024, file corner 0.278).
  Fix: drawn star radius compressed past STAR_CAP_PX = 40 (`starDrawnPx = cap · tanh(r·zoom / cap)`, monotone), used by the shader (u_cap), labels and hit-testing; world radii and positions unchanged. Test star-size.test.ts (red first: `starDrawnPx is not a function`) → passes. Corner after: fit 0.024, file 0.045.
- Look check (screenshots): labels ran under neighbouring stars at fit. Fix: placeLabels takes obstacles (drawn star discs ≥ 3 px) and keyed alternative spots (stars: right, left; planets: right, left, above, below). Test labels-obstacles.test.ts (red first: 4 labels placed, wanted 2) → passes. `npx vitest run src/atlas` → 38 passed.
- Regression caught: AC-4 `planet src/report.ts#RegionalReport.title is not named` (its only label spot ran into its own star) → fixed by the planet alternatives → AC-4 `1 passed`.
- LOCKED now: AC-4 ✓, AC-5 ✓, AC-6 ✓; AC-9 → fails only at `fantasy: style — Expected "realm", Received "starmap"` (after the whole sci-fi half) → T14.
- MEASURE AC-1: 11 runs in this task. One run (after the planet-label change) FAILED with `p95 16.7 ms, max 16.8 ms` printed — the failing assertion was NOT captured (my output filter cut it); the next 10 consecutive runs all passed, p95 16.7–16.8 ms, max 16.8 ms. Recorded as an unexplained, non-reproduced failure for the review stage.
- Bundle (vite build to scratch outDir, never server/public): before = commit c4dd4d5 (pre-Atlas UI, temporary worktree, removed) `App-*.js 1,445.54 kB │ gzip 415.01 kB`; now `1,480.41 kB │ gzip 426.97 kB` → +34.9 kB raw / +12.0 kB gzip, inside the +60 kB budget; no runtime dependency added.
- `npm test -w @neoncore/dashboard` → `Tests 5 failed | 2205 passed (2210)`: pre-existing AppChrome (1) + locked ac-8 for T11 (4).
- Commit hygiene: camera.ts and renderer.ts also hold T10's uncommitted hunks; the commit stages T12-only versions (the T12 diff applied to HEAD's files; one import line hand-merged because PLANET_ZOOM still lives in renderer.ts at HEAD). The staged tree was exported (git checkout-index) and type-checked + unit-tested on its own before committing.
- Verdict: DONE · AC-1 16.7 ms (regression check).

### Dispatch 12 — nothing workable (HEAD 162b77f)
- `sed -n 19p acceptance/codeatlas-starmap/ac-7-search-cycles.spec.ts | grep -c HotelRoom.rate` → 0 (AC-7 unchanged); ac-3 lines 37–38 unchanged (`write(...)` then `process.exit(0)`); `ls designs/fantasy | grep -iE 'realm|atlas|parchment'` → nothing.
- T4 waits on AC-3, T10 on AC-7, T11 behind T10 (same file), T13 behind T4/T10/T11, T14 on the realm sheet. No commit this dispatch except this record.

## Audit — Verify Coverage and Evidence (HEAD 446b1af, working tree incl. uncommitted T4 + T10)
**Coverage.** DONE 9/14: T1 1e22380, T2 23b7975, T3 582a1fb, T5 c4dd4d5, T6 0a21e2a, T7 137081c, T8 776fd06, T9 9043a01, T12 9e50f11 — one scoped commit each (T2 also carries the rebuilt runner bundle agent/runner/codeatlas/collector.mjs, required by the engine-source hash test; dcb9472 is a record-only commit tagged [T12], no code). BLOCKED 4: T4 (locked AC-3 defect), T10 (locked AC-7 defect), T11 (behind T10, same file), T14 (realm sheet not supplied). OUTSTANDING 1: T13 (full verification, after T4/T10/T11). Skipped 0.
**TESTS (working tree, this audit):**
- `npm test -w @neoncore/codeatlas` → exit 0, `Tests 121 passed (121)`.
- `npm test -w @neoncore/server` → exit 1, tests 2015 pass 2014 fail 1: `the fleet token is a real secret, not a placeholder` (pre-existing; this Mac's ~/.neoncore/token).
- `npm test -w @neoncore/dashboard` → exit 1, `Tests 5 failed | 2205 passed (2210)`: AppChrome stale bundle (pre-existing; server/public not rebuilt) + 4 locked ac-8 cases (T11 not built).
- Locked: AC-1 exit 0 (`p95 frame time 16.7 ms, max 16.8 ms, redraws 228`); AC-2 exit 0 (pass 1); AC-3 exit 1 (`Unterminated string in JSON at position 8184` — test defect); AC-4 exit 0; AC-5 exit 0; AC-6 exit 0; AC-7 exit 1 (line-19 hard-coded list — test defect); AC-8 exit 1 (`4 failed | 17 passed (21)` — the 4 are T11's; ac-10 + MapsPanel all pass); AC-9 exit 1 (`fantasy: style` — T14; sci-fi half passes). → 5/9 locked pass.
  (First pass of the six Playwright commands exited 127 — my zsh loop did not word-split `$P`; rerun spelled out, results above.)
- Locked files: sha256 of all 14 identical to the T1 record; `git diff 1e22380 HEAD -- acceptance/codeatlas-starmap …ac-8-atlas-nav.test.tsx` empty.
**Metrics.** Metric-bearing task: T7 (TASK_TARGET = OVERALL_TARGET). RUNLOG §T7 has MEASURE (exact command), fixed workload, environment identity (Mac Pro, AMD Radeon Pro Vega II, Chromium headless shell 131 / ANGLE Metal, Playwright 1.49.1, 1440×900), 4 run summaries, correctness gates, and "no experiments" (target met on first build). Regression measurements after T8, T9, T10, T12 and this audit: p95 16.7–16.8 ms, max 16.8 ms. Overall AC-1 p95: baseline 16.8 ms (first build; plan-stage prototype 16.7 ms) → final 16.7 ms; target ≤ 33 ms MET.
**Evidence gaps.**
1. The final AC-1/AC-4/AC-5/AC-6 values come from the WORKING TREE: the browser tests build their payload through GET /api/atlas/:id/starmap, which exists only in T4's uncommitted code (`git show HEAD:server/src/routes/atlas.ts | grep -c starmap` → 0; `server/src/lib/atlas/starmap.ts` not in HEAD). The committed tree alone cannot reproduce them until T4 is committed.
2. Raw per-frame samples are not retained; RUNLOG holds the test's printed summary (frame count, p95, max, redraws) per run.
3. T12 recorded one unexplained AC-1 failure (1 of 11 runs; failing assertion not captured; 10 consecutive passes after; passes again in this audit).
4. AC-1 has no pre-change comparable baseline (there was no renderer before T7); the plan-stage prototype (16.7 ms, same MEASURE loop, discarded code) is the reference.

### Coverage pass 1 — the person's answers (HEAD de2fe9c)
- Asked (AskUserQuestion): AC-3/AC-7 → "Unlock both for 1-line fixes"; realm sheet → "I'll add it, then tell you".
- NeonCore state: `sqlite3 -readonly server/neoncore.db "SELECT … FROM acceptance_contracts WHERE goal_id='fc886f2b-…'"` → `locked|1|` (no amendment in progress). The unlock itself happens in the dashboard (POST /api/goal-pilots/:id/acceptance/criteria/:criterionId/unlock, server/src/routes/goal-pilots.ts:397), which opens an amendment and sends a tests request. Until then the locked files must not change (hash check after every stage) — no edit made.
- Next: when the amendment for AC-3 and AC-7 arrives, edit exactly ac-3-stable-layout.test.ts:37 (write(…, () => process.exit(0))) and ac-7-search-cycles.spec.ts:19 (add 'src/hotel.ts#HotelRoom.rate'); then commit T4 and T10, build T11, run T13. T14 when the sheet is in the repo.

## Audit 2 — Verify Coverage and Evidence (HEAD 2a5e20a, working tree incl. uncommitted T4 + T10)
**Coverage.** DONE 9/14 (T1 1e22380, T2 23b7975, T3 582a1fb, T5 c4dd4d5, T6 0a21e2a, T7 137081c, T8 776fd06, T9 9043a01, T12 9e50f11). Each one is a single commit that touches only that task's files, checked with `git show --stat`. T2 also carries the rebuilt runner bundle, which the hash test requires. BLOCKED 4: T4 (locked AC-3 defect, ac-3-stable-layout.test.ts:37–38), T10 (locked AC-7 defect, ac-7-search-cycles.spec.ts:19), T11 (behind T10, same AtlasPanel.tsx), T14 (no realm sheet). OUTSTANDING 1: T13. Skipped 0. Unchanged since Audit 1.
**Unblock state.** `sqlite3 -readonly server/neoncore.db "SELECT status, version, amending, locked_at FROM acceptance_contracts WHERE goal_id LIKE 'fc886f2b%'"` → `locked|1||2026-11-25T11:34:47.350Z`, with no amendment open. `ls designs/fantasy | grep -iE 'realm|atlas|parchment'` → nothing. The feature attachments hold only CodeAtlas-Design-Document.docx.
**Locked files.** sha256 of all 14 match the T1 record. `git diff 1e22380 HEAD --stat` on them is empty, and `git status` shows them unmodified.
**TESTS (this audit, working tree):**
- `npm test -w @neoncore/codeatlas` → exit 0, `Tests 121 passed (121)`.
- `npm test -w @neoncore/server` → exit 1, tests 2015 pass 2014 fail 1: `the fleet token is a real secret, not a placeholder` (pre-existing, comes from this Mac's ~/.neoncore/token).
- `npm test -w @neoncore/dashboard` → exit 1, `Tests 5 failed | 2205 passed (2210)`: the AppChrome stale bundle (pre-existing) plus 4 locked ac-8 cases (T11 not built).
- Locked: AC-1 exit 0 (`303 frames in 5 s, p95 frame time 16.7 ms, max 16.8 ms, redraws 228`); AC-2 exit 0 (pass 1); AC-3 exit 1 (`Unterminated string in JSON at position 8184`); AC-4, AC-5, AC-6 exit 0 (1 passed each); AC-7 exit 1 (an extra `src/hotel.ts#HotelRoom.rate` vs line 19); AC-8 exit 1 (`4 failed | 1 passed (5)`); AC-9 exit 1 (`fantasy: style — Expected "realm", Received "starmap"`). → 5/9 locked pass.
**Metrics.** One task carries the metric: T7. §T7 has the MEASURE command, the fixed workload, the environment identity, 4 run summaries, the correctness gates and a keep decision. No experiments were run because the target was met on the first build. Overall AC-1 p95: 16.8 ms (first build) → 16.7 ms now. Target ≤ 33 ms MET, and max 16.8 ms ≤ 100 MET.
**Retained tree vs reported values.** AC-1/4/5/6 pass only on the WORKING TREE. Their payload comes from GET /api/atlas/:id/starmap (server/src/routes/atlas.ts:65), which is in T4's uncommitted code (`git show HEAD:server/src/routes/atlas.ts | grep -c starmap` → 0; server/src/lib/atlas/starmap.ts is untracked). The committed tree alone does not reproduce them.
**Evidence gaps (unchanged).** (1) The point above: T4 is uncommitted. (2) Per-frame raw samples are not kept; only the printed summary is (ac-1-smooth-5000.spec.ts:65). (3) T12's one unexplained AC-1 failure was never reproduced. (4) AC-1 has no baseline from before the change; the plan-stage prototype is the reference.
**Unrelated working-tree edit.** dashboard/src/components/GoalPilotPanel.tsx and its test hold uncommitted changes from another agent or the person (the inline blocked/coverage choice). They are not part of this run and were left untouched.

### Dispatch 57fd5389 — nothing workable (HEAD 18c2e57)
- PICK: T4, the first open task. It needs the AC-3 unlock, which only the person can do. T10 needs the AC-7 unlock (also the person's). T11 depends on T10 (same AtlasPanel.tsx). T13 depends on T4, T10 and T11. T14 needs the realm sheet (the person's). → every open task is WAITING ON the person.
- `sqlite3 -readonly server/neoncore.db "SELECT status, version, amending, locked_at FROM acceptance_contracts WHERE goal_id LIKE 'fc886f2b%'"` → `locked|1||2026-11-25T11:34:47.350Z` (no amendment open).
- `sed -n 37,38p acceptance/codeatlas-starmap/ac-3-stable-layout.test.ts` → still `write(...)` then `process.exit(0)`. `sed -n 19p …ac-7-search-cycles.spec.ts | grep -c HotelRoom.rate` → 0. `git status --short acceptance` → clean.
- `ls designs/fantasy | grep -iE 'realm|atlas|parchment'` → nothing. Attachments: only CodeAtlas-Design-Document.docx.
- The person already answered at Coverage pass 1 ("Unlock both for 1-line fixes"; "I'll add [the sheet], then tell you"). Not asked again. No product edit, no task commit; this record only.
- Dispatch 2 of 5 (HEAD 54cbc5b): same checks → contract `locked|1||2026-11-25T11:34:47.350Z`, AC-3:38 still `process.exit(0)`, AC-7:19 HotelRoom.rate count 0, `git status --short acceptance` clean, no realm sheet. Still waiting on the person; no edit.

## Audit 3 — Verify Coverage and Evidence (HEAD 9fd7156, working tree incl. uncommitted T4 + T10)
**Coverage.** Same as Audit 2. DONE 9/14: T1 1e22380, T2 23b7975, T3 582a1fb, T5 c4dd4d5, T6 0a21e2a, T7 137081c, T8 776fd06, T9 9043a01, T12 9e50f11, one scoped commit each. BLOCKED 4: T4 (AC-3), T10 (AC-7), T11 (behind T10), T14 (sheet). OUTSTANDING 1: T13. Skipped 0. Since 64aef09 only the RUNLOG and journal changed (`git diff --stat 64aef09 HEAD`). Contract `locked|1|` with no amendment. Locked files are unmodified (`git status --short acceptance` is clean).
**TESTS (this audit):**
- `npm test -w @neoncore/codeatlas` → exit 0, `Tests 121 passed (121)`.
- `npm test -w @neoncore/server` → exit 1, tests 2015 pass 2014 fail 1 (`the fleet token is a real secret, not a placeholder`, pre-existing).
- `npm test -w @neoncore/dashboard` → exit 1, `Tests 5 failed | 2205 passed (2210)` (AppChrome stale bundle, pre-existing, plus 4 locked ac-8 cases for T11).
- Locked: AC-2 exit 0; AC-3 exit 1 (`Unterminated string in JSON at position 8184`); AC-4, AC-5, AC-6 exit 0; AC-7 exit 1 (extra `src/hotel.ts#HotelRoom.rate`); AC-8 exit 1 (`4 failed | 1 passed (5)`); AC-9 exit 1 (`fantasy: style`).
- **AC-1: exit 1 on the first run**, `303 frames in 5 s, p95 frame time 16.8 ms, max 16.8 ms, redraws 228`, failing at ac-1-smooth-5000.spec.ts:67 with `the scripted zoom changed the camera — Expected: > 1, Received: 1`. Reran 5×: rep1 exit 1 (same assertion, p95 16.7 / max 16.8), rep2 exit 1 (same), rep3 exit 0, rep4 exit 0, rep5 exit 0 (all p95 16.7 / max 16.8, redraws 228). → **AC-1 failed 3 of 6 runs in this audit**, always at line 67 and never on frame time. This is very likely T12's "unexplained failure" (T12 did not capture the assertion).
- Locked tally this audit: 4/9 pass reliably (AC-2, 4, 5, 6); AC-1 flaky.
**AC-1 flake — root-cause analysis (not fixed; audit only).**
- The drive loop alternates `wheel(0, -150)` and `wheel(0, +150)` (ac-1-smooth-5000.spec.ts:34), with drags in between (:36–39). The product zooms by `Math.exp(-e.deltaY * 0.0015)` (dashboard/src/components/AtlasPanel.tsx:91), so each in/out pair multiplies by exp(0.225)·exp(−0.225).
- Zoom is sampled only after each `drive(250)` chunk (:55), and `i` restarts at 0 in every chunk (:33). If every chunk ends after an even number of wheels, every sample reads the same zoom.
- `node -e` check: `z*Math.exp(0.225)*Math.exp(-0.225) === z` holds exactly for 299 of 549 zooms between 0.01 and 12. For those starting zooms the camera returns bit-for-bit, so `zooms.size` stays 1 whenever the chunk timing is regular. The fit zoom is deterministic, so pass or fail depends only on chunk timing.
- So this is a test-design weakness in the locked AC-1 rather than a smoothness defect: the frame-time metric (lines 70–71) passed in all 6 runs. Possible ways out, all the person's call: (A) unlock AC-1 to sample zoom inside the drive loop or use unequal in/out steps; (B) a product change that legitimately makes the sampled zoom vary, such as eased wheel zoom (a UX change, not to be made just to satisfy a test); (C) accept AC-1 on this evidence.
**Metrics.** T7 is the one metric-bearing task. The MEASURE command, environment, run summaries and keep decision are in §T7. Overall AC-1 p95 16.8 ms (first build) → 16.7 ms (this audit, 6 runs: 16.7–16.8, max 16.8). The frame-time target is MET in every run, but the AC-1 command itself is not reliably green (above).
**Retained tree.** AC-1/4/5/6 still need T4's uncommitted /starmap route (server/src/routes/atlas.ts:65; HEAD has none).
**Evidence gaps.** (1) Final values come from the working tree, because T4 is uncommitted. (2) No raw per-frame samples, only the summary (:65). (3) NEW: AC-1 fails 3 of 6 runs at :67, which supersedes Audit 2's "one unexplained failure". (4) No pre-renderer AC-1 baseline; the prototype is the reference.

### T11 — The Atlas view wiring (development; start a012230; T4 and T10 still uncommitted, waiting on the person)
SWITCHED order: T11 was marked "behind T10" only because both edit AtlasPanel.tsx. AC-8 does not depend on AC-7, so T11 is built on the working tree and committed without T10's hunks (as T12 was).
Acceptance (AC-8 contract + plan §T11): the picker lists READY maps only; `#atlas/<id>` opens that map; with no hash it opens the map last opened in this browser (localStorage, try/catch); no ready map → "No maps yet" + a way to the Maps screen, and no starmap request; an unknown id → "Map not found" with the picker; each Maps card has "Open in Atlas" → `#atlas/<id>`; demo mode answers. The view, nav item, `<AtlasPanel>` in main and hash routing came forward in T7. No TASK_TARGET; AC-1 is a regression check.
- Red: `npm test -w @neoncore/dashboard -- ac-8-atlas-nav` → `Tests 4 failed | 1 passed (5)` (picker/last map, no maps, not found, Maps link).
- Built: AtlasPanel remembers the last opened map (`neoncore:atlas:lastMap`, try/catch) and opens it when no hash asks, falling back to the first ready map if it has gone; the starmap is requested only for an id that is in the list AND ready; "No maps yet" + "Go to Maps" (`onOpenMaps`, App passes `setActiveView('maps')`); "Map not found" with the picker; a listed-but-not-ready map says so and is never loaded. MapsPanel: "Open in Atlas" (`atlasHash(id)`) on ready cards only — nothing else on the Maps screen changed. Demo mode: `/api/atlas` already answers `[]` (lib/demoMode.ts default collection) → the Atlas shows "No maps yet".
- New test dashboard/src/components/__tests__/AtlasPanel.mapChoice.test.tsx (gone remembered map, not-ready map, Go to Maps) → `3 passed`. Written after the code, so mutation instead of red-first: fallback changed to `setMapId(last ?? ready[0].id)` → `1 failed | 2 passed`; restored → `3 passed`.
- Green: `npx vitest run ac-8-atlas-nav AtlasPanel.mapChoice` → `Tests 8 passed (8)`. LOCKED AC-8 (`npm test -w @neoncore/dashboard -- ac-8-atlas-nav`) → 5/5.
- `npx tsc --noEmit -p dashboard` → exit 0 (the locked ac-8 file now type-checks too).
- `npm test -w @neoncore/dashboard` → `Test Files 1 failed | 139 passed (140)`, `Tests 1 failed | 2212 passed (2213)`: only the pre-existing AppChrome stale bundle.
- Regression (browser, working tree): AC-1 `303 frames in 5 s, p95 frame time 16.7 ms, max 16.8 ms, redraws 228` exit 0; AC-4, AC-5, AC-6 `1 passed` each.
- Commit hygiene: AtlasPanel.tsx also holds T10's uncommitted hunks. The commit stages a T11-only version (HEAD + the T11 edits; no searchMap/flightTarget/cycles). Checked in a temporary worktree at HEAD with only the T11 files: `tsc --noEmit -p dashboard` exit 0; vitest ac-8, AtlasPanel.mapChoice, views.registry, MapsPanel, ac-10-maps-panel, App.demoMode.smoke → `Test Files 6 passed (6) · Tests 42 passed (42)`. Worktree removed.
- Verdict: DONE · AC-1 16.7 ms (regression check, no task target).

### The person's answer — AC-1 (HEAD 1569328)
- Asked (AskUserQuestion) after T11: AC-1 → "Unlock AC-1 too (Recommended)". It joins the AC-3/AC-7 amendment, which the person opens with the dashboard Unlock. The route is person-only (server/src/routes/goal-pilots.ts:375), so it is not called from here.
- When the amendment arrives: ac-1-smooth-5000.spec.ts samples the zoom inside the drive loop (after each wheel, not only at chunk ends, :55) so a zoom-in/zoom-out pair is seen; ac-3-stable-layout.test.ts:37 `write(…, () => process.exit(0))`; ac-7-search-cycles.spec.ts:19 adds 'src/hotel.ts#HotelRoom.rate'. Then commit T4 and T10 and run T13.
- Contract right now: `locked|1|` (no amendment).

### AC-3 amendment — tests request b4b588ab (the person unlocked AC-3)
- Edited ONLY acceptance/codeatlas-starmap/ac-3-stable-layout.test.ts:37–38 → `process.stdout.write(…, () => process.exit(0))` plus a one-line comment. contract.ts and package.json are untouched.
- `node --import tsx --test acceptance/codeatlas-starmap/ac-3-stable-layout.test.ts` (working tree, uncommitted T4) → tests 1 pass 1 fail 0.
- Same test in a temporary worktree at committed HEAD → pass 0 fail 1, `Cannot GET /api/atlas/<id>/starmap` (red without T4). Worktree removed.
- Submitted via neoncore_submit_goal_pilot; it now waits for the person's approval. The test file is left uncommitted until the approval locks v2.
- Dispatch #9a8685aa (HEAD 0a63547): contract `review|1|{"criterionIds":["AC-3"]}`, so the AC-3 rewrite waits for the person's approval. Open tasks: T4 (commit after v2 locks), T10 (AC-7 unlock comes after AC-3 is approved; one amendment at a time, acceptance-runner.ts:448), T13 (after T4 and T10; AC-1 unlock chosen), T14 (sheet). T11 is already DONE (4471b5a); the dispatch's open list predates it. No product edit.
- Dispatch 2 of 5 (#eb9136ab, HEAD 8e08f7f): unchanged, `review|1|AC-3` (last updated 19:10:19Z); no sheet. Waiting on the person's AC-3 approval; no edit.
- Dispatch 3 of 5 (#ecbce4c0, HEAD e3b668a): unchanged, `review|1|AC-3` (19:10:19Z); no sheet. No edit.

## Audit 4 — Verify Coverage and Evidence (HEAD 9665fc8 + heartbeats; working tree incl. uncommitted T4, T10 and the pending AC-3 rewrite)
**Coverage.** DONE 10/14: T1 1e22380, T2 23b7975, T3 582a1fb, T5 c4dd4d5, T6 0a21e2a, T7 137081c, T8 776fd06, T9 9043a01, T11 4471b5a, T12 9e50f11. Each is one commit touching only that task's files (T11 checked with `git show --stat 4471b5a`: App.tsx, AtlasPanel.tsx, MapsPanel.tsx, AtlasPanel.mapChoice.test.tsx, runlog, progress; 1569328 is a record-only follow-up). BLOCKED 3: T4 (the AC-3 amendment is in `review`, waiting for the person's approval), T10 (AC-7 unlock, which can only follow AC-3; acceptance-runner.ts:448), T14 (no realm sheet). OUTSTANDING 1: T13. Skipped 0.
**Contract.** `review|1|{"criterionIds":["AC-3"],"reason":"Unlock"}` (19:10:19Z). Locked files in HEAD: `git diff --stat 1e22380 HEAD -- acceptance …ac-8` is empty. Working tree: only ac-3-stable-layout.test.ts differs (the submitted one-line rewrite, uncommitted until the approval).
**TESTS (this audit):**
- `npm test -w @neoncore/codeatlas` → exit 0, `Tests 121 passed (121)`.
- `npm test -w @neoncore/server` → exit 1, tests 2015 pass 2014 fail 1 (`the fleet token is a real secret, not a placeholder`, pre-existing).
- `npm test -w @neoncore/dashboard` → exit 1, `Tests 1 failed | 2212 passed (2213)`: only the pre-existing AppChrome stale bundle (the 4 ac-8 failures are gone with T11).
- Locked: AC-2 exit 0 (pass 1). AC-3: the working-tree rewrite exits 0 (pass 1); the locked v1 text (a scratch copy of HEAD's file, deleted after) exits 1 with `Unterminated string in JSON at position 8184`. AC-4, AC-5, AC-6 exit 0. AC-7 exit 1 (line 19). AC-8 command (`npm test -w dashboard -- ac-8-atlas-nav ac-10-maps-panel MapsPanel.test`) exit 0, `Tests 21 passed (21)`. AC-9 exit 1 (`fantasy: style`, T14).
- AC-1 run 6×: run1 exit 1 (`the scripted zoom changed the camera`, spec:67; p95 16.8 / max 16.8), runs 2–6 exit 0 (p95 16.7–16.8, max 16.8, redraws 228 each). → flaky (1/6 this audit; 3/6 in Audit 3), never on frame time.
- Locked tally: 5/9 pass reliably on the committed v1 contract (AC-2, 4, 5, 6, 8). AC-3 passes once the rewrite is approved. AC-1 is flaky (unlock chosen). AC-7 is a test defect (unlock pending). AC-9 waits for T14.
**Metrics.** T7 is the one metric-bearing task (MEASURE, environment, run summaries and keep decision in §T7). AC-1 p95: 16.8 ms (first build) → 16.7 ms (this audit; 6 runs 16.7–16.8, max 16.8). Frame-time target ≤ 33 / ≤ 100 MET in every run.
**Retained tree.** AC-1/3/4/5/6 still depend on T4's uncommitted /starmap route (server/src/routes/atlas.ts:65); committed HEAD alone fails AC-3 with `Cannot GET …/starmap` (checked at the AC-3 amendment).
**Evidence gaps.** (1) T4 is uncommitted, so the final values come from the working tree. (2) No raw per-frame samples (spec:65 prints the summary only). (3) The AC-1 flake at spec:67 is open until the AC-1 unlock. (4) No pre-renderer AC-1 baseline (the prototype is the reference). (5) GoalPilotPanel.tsx and its test still hold someone else's uncommitted edits, outside this run.
- Coverage pass 4 (#f3cbb464, HEAD c2db585): contract `review|1|AC-3`, updated 20:03:22Z. `approval` = `{"confirmPassing":false,"blocked":"AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-8 already pass before any work — … Ask for changes, or approve anyway."}`; the baseline run at 20:03:22Z shows those passing. The person's approval was held by NeonCore's red-baseline gate. That is expected for an amendment to a built product: the AC-3 rewrite changes only the stdout flush, and the product already implements it. Next: the person chooses "approve anyway" (confirmPassing) in the Acceptance contract card. T4, T10, T13 and T14 are unchanged; no product edit.
- Dispatch 2 of 4 (#607187cd, HEAD 9cc3ea5): unchanged — `review|1|AC-3`, approval still held (confirmPassing false, 20:03:22Z). Waiting on the person's "Approve anyway". No edit.

## Audit 5 — Verify Coverage and Evidence (HEAD 0613401; working tree incl. uncommitted T4, T10 and the pending AC-3 rewrite)
**Coverage.** DONE 10/14: T1 1e22380, T2 23b7975, T3 582a1fb, T5 c4dd4d5, T6 0a21e2a, T7 137081c, T8 776fd06, T9 9043a01, T11 4471b5a, T12 9e50f11. Rechecked with `git show --stat`: each is one commit touching only that task's files plus runlog/progress (T2 also carries agent/runner/codeatlas/collector.mjs, required by the engine-hash test; T3/T5 carry package-lock.json for their pinned deps; T6 one .gitignore line for Playwright output). BLOCKED 3: T4 (AC-3 amendment `review|1|AC-3`, approval held by the red-baseline gate — `confirmPassing:false`, updated 2026-11-25T20:03:22.717Z; needs the person's "Approve anyway"), T10 (AC-7 unlock, after AC-3; one amendment at a time), T14 (no realm sheet: `ls designs/fantasy | grep -iE 'realm|atlas|parchment'` → nothing). OUTSTANDING 1: T13 (needs T4, T10, and the AC-1 unlock the person chose). Skipped 0. Unchanged since Audit 4.
**Locked files.** `git diff --stat 1e22380 HEAD -- acceptance …ac-8-atlas-nav.test.tsx` empty. `git status --short acceptance` → only ` M ac-3-stable-layout.test.ts` (the submitted rewrite, uncommitted until v2 locks).
**TESTS (this audit, Node v23.11.0):**
- `npm test -w @neoncore/codeatlas` → exit 0, `Tests 121 passed (121)`.
- `npm test -w @neoncore/server` → exit 1, tests 2015 pass 2014 fail 1 (`the fleet token is a real secret, not a placeholder`, pre-existing; this Mac's ~/.neoncore/token).
- `npm test -w @neoncore/dashboard` → exit 1, `Test Files 1 failed | 139 passed (140)`, `Tests 1 failed | 2212 passed (2213)` — only the pre-existing `AppChrome.placement … served bundle is not older than the source` (server/public not rebuilt).
- Locked: AC-2 exit 0 (pass 1). AC-3 working-tree rewrite exit 0 (pass 1); locked v1 text (scratch copy of HEAD's file, deleted after) exit 1 `Unterminated string in JSON at position 8184`. AC-4, AC-5, AC-6 exit 0 (`1 passed` each). AC-7 exit 1 at spec:19 (extra `src/hotel.ts#HotelRoom.rate`). AC-8 (`npm test -w dashboard -- ac-8-atlas-nav ac-10-maps-panel MapsPanel.test`) exit 0, `Tests 21 passed (21)`. AC-9 exit 1 at spec:74 (`Expected "realm", Received "starmap"` — T14).
- AC-1 ×6: all exit 0, each `303 frames in 5 s, p95 frame time 16.7 ms, max 16.8 ms, redraws 228`. The spec:67 flake did not fire this time (Audit 3: 3/6, Audit 4: 1/6) — still open; cause in Audit 3.
- Locked tally on the committed v1 contract: 5/9 (AC-2, 4, 5, 6, 8) pass; AC-1 passes 6/6 here but is known-flaky; AC-3 passes with the pending rewrite; AC-7 test defect; AC-9 waits on T14.
**Metrics.** One metric-bearing task: T7. §T7 has MEASURE (exact command), fixed workload, environment identity (Mac Pro, AMD Radeon Pro Vega II, Chromium headless shell 131 / ANGLE Metal, Playwright 1.49.1, 1440×900), 4 run summaries, correctness gates and the keep decision (no experiments; target met on first build). AC-1 p95: 16.8 ms (T7 first build) → 16.7 ms (this audit, 6/6 runs; max 16.8). Target p95 ≤ 33 ms, max ≤ 100 ms: MET.
**Retained tree.** The reported AC-1/3/4/5/6 values come from the WORKING TREE: they need T4's uncommitted /starmap route (server/src/routes/atlas.ts:65; `git show HEAD:server/src/routes/atlas.ts | grep -c starmap` → 0; server/src/lib/atlas/starmap.ts untracked). Committed HEAD alone does not reproduce them.
**Evidence gaps.** (1) T4 uncommitted → final values not reproducible from HEAD. (2) No raw per-frame samples; only the printed summary (ac-1-smooth-5000.spec.ts:65). (3) AC-1 flake at spec:67 open until the AC-1 unlock. (4) No pre-renderer AC-1 baseline; the plan-stage prototype (16.7 ms) is the reference. (5) GoalPilotPanel.tsx + test, designs/_to_delete/, server/feature-files/ are uncommitted changes outside this run; untouched.

### T4 — committed after the AC-3 amendment (contract v2, locked 2026-11-25T20:47:07Z)
- The person asked for the approval to be pushed through; approved with confirmPassing via POST /api/goal-pilots/aeabcb21…/acceptance/approve → `locked|2`.
- `npx tsc --noEmit -p server` → exit 0. `node --import tsx --test test/atlas-starmap.test.ts test/atlas-layout.test.ts` → pass 8 fail 0. AC-3 (locked v2) → pass 1 fail 0 (Audit 5). AC-2 → pass 1.
- Verdict: DONE.

### T10 — committed after the AC-7 amendment (contract v3)
- Unlocked AC-7 and approved with confirmPassing at the person's request → `locked|3`. The only test change: ac-7-search-cycles.spec.ts:19 adds 'src/hotel.ts#HotelRoom.rate'.
- `npx playwright test -c acceptance/codeatlas-starmap/playwright.config.ts ac-7-search-cycles` → `1 passed (9.9s)`. `npx tsc --noEmit -p dashboard` → exit 0. `npx vitest run --root dashboard src/atlas` → `Tests 38 passed (38)`.
- Verdict: DONE.

### T13 — Full verification (HEAD 3adcbea, contract v4 locked; working tree clean for this run)
- AC-1 amendment (3adcbea): zoom sampled after every wheel (spec:31–41), measurement and thresholds unchanged; approved with confirmPassing at the person's request → `locked|4`.
- `npm test -w @neoncore/codeatlas` → exit 0, `Tests 121 passed (121)`.
- `npm test -w @neoncore/server` → exit 1, tests 2015 pass 2014 fail 1 (`the fleet token is a real secret, not a placeholder`, pre-existing, this Mac's token).
- `npm test -w @neoncore/dashboard` → exit 1, `Tests 1 failed | 2212 passed (2213)` (pre-existing AppChrome stale bundle; server/public not rebuilt).
- Locked: AC-2 exit 0 · AC-3 exit 0 · AC-4 exit 0 (`1 passed`) · AC-5 exit 0 · AC-6 exit 0 · AC-7 exit 0 · AC-8 exit 0 (`Tests 21 passed (21)`) · AC-9 exit 1 (`fantasy: style — Expected "realm", Received "starmap"`, T14) · AC-1 ×6 exit 0, each `303 frames in 5 s, p95 frame time 16.7 ms, max 16.8 ms, redraws 228`.
- Retained tree: every value above comes from committed code (T4 93132bb, T10 8d2f538 now in HEAD; `git status --short acceptance server dashboard/src/atlas` clean).
- Metric: AC-1 p95 16.8 ms (T7 first build) → 16.7 ms final; max 16.8 ms. Target ≤ 33 / ≤ 100 MET.
- Verdict: DONE · 8/9 locked green; AC-9 waits on T14 (realm sheet).

## Close — the person defers T14 (HEAD 62828ba)
- The person: "mark the feature tasks as completed … we'll add the realm fantasy map later". T14 (fantasy realm atlas, AC-9's fantasy half) is DEFERRED to a follow-up.
- Final: DONE 13/14 (T1–T13), DEFERRED 1 (T14), blocked 0, skipped 0. Locked 8/9 green on contract v4; AC-9 red only on `fantasy: style` (T14). AC-1 p95 16.8 → 16.7 ms, max 16.8 ms; target MET. Evidence from committed code (T13).
- Coverage hold on "Verify Coverage and Evidence" accepted as-is at the person's request.
