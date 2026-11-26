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

### T2 — Per-symbol content hash, SCHEMA_VERSION 2 (development; start 867114a)
Acceptance: every symbol carries sha256 of its own lines line..endLine; line shifts change no hash; an edit changes exactly the symbols whose span holds it; moves AC-3, AC-4 (stale keys).
- Red: `npx vitest run test/symbol-hash.test.ts` (packages/codeatlas) → 2 failed: `src/config.ts#DEFAULT_REGION: expected undefined to be '181eaee7…'`; `editing inside src/config.ts#region: expected [] to deeply equal [ 'src/config.ts#region' ]`.
- Change: `hashSpan()` (files.ts), `SymbolRecord.hash` + `SCHEMA_VERSION = 2` (records.ts), computed in collect.ts from the file text, `symbols.hash` column (store.ts); server `ATLAS_SCHEMA_VERSION = 2` (machine.ts); runner bundle rebuilt `node scripts/build-codeatlas-runner.mjs` → `source c1c2d793d6d3`. Hand-written test records gained a hash (store/worker tests); atlas-jobs test records use ATLAS_SCHEMA_VERSION instead of a literal 1.
- Green: same command → `✓ test/symbol-hash.test.ts (3 tests)` (every symbol of the TS and Python practice repos; shift; every multi-line function/method edited).
- `npm test -w @neoncore/codeatlas` → `Test Files 19 passed (19) · Tests 124 passed (124)`.
- `node --import tsx --test test/atlas-*.test.ts` (server) → `tests 57 · pass 57`.
- `npm test -w @neoncore/server` (run in parallel with the dashboard suite) → `tests 2017 · pass 2014 · fail 3`: the pre-existing fleet token test (needs the person), plus `1,000 new files … place quickly` and `openInTerminal launches with a hostile context` (timing under load). Rerun alone: `node --import tsx --test test/atlas-layout-review.test.ts test/no-shell-injection.test.ts` → `tests 8 · pass 8`.
- `npm test -w @neoncore/dashboard` → under parallel load 8 failed / 2221; alone `Test Files 147 passed (147) · Tests 2229 passed (2229)` (T2 touches no dashboard code).
- Earlier locked suites still green: acceptance/codeatlas-map ac-1…ac-9 all exit 0; codeatlas-starmap ac-2, ac-3 exit 0.
- Measure: `npx playwright test -c acceptance/codeatlas-starmap/playwright.config.ts ac-1-smooth-5000` → `303 frames in 5 s, p95 frame time 16.8 ms, max 16.8 ms` (reference 16.7 ms; within noise, target ≤ 33 MET).
- Note: existing atlases of schema 1 map again from scratch on their next index (existing behaviour, incremental.test "another schema version"); runners on other machines need their setup re-run to send version 2 (the server says so: "runner out of date").
- Verdict: DONE.

### T3 — Meaning sidecar: tables, Merkle hashes, computed stale, removed with the map (development; start 8f7287e)
Acceptance: items = every function/method, file, folder, repository '.', each with a current hash (symbol/file hash; Merkle for folders and repository); summaries at current hashes are fresh; an edit stales exactly its functions, file, ancestor folders and repository; a new file is pending and stales its folder chain; a removed file's summaries leave; concepts replaced as an ordered set; sidecar `<id>.meaning.db` beside the atlas, never touching the atlas; DELETE removes the sidecar and its WAL/SHM/journal. Moves AC-2, AC-3, AC-4.
- Red: `npx vitest run test/meaning-store.test.ts` → `Cannot find module '../src/meaning-store.ts'`; server `node --import tsx --test test/atlas-routes.test.ts` → `✖ DELETE removes the map's meaning sidecar with its WAL files` (pass 11, fail 1).
- Change: packages/codeatlas/src/meaning-store.ts (currentItems, Merkle hashes, openMeaning with WAL, meaningState with computed stale and pending), store.ts `readHashes` (lean hash read, schema-checked), index.ts exports; server/src/lib/atlas/paths.ts `meaningFileFor` + `atlasFilesOf` includes the sidecar files.
- One correction while going green: `pending` first returned `{item, hash}`; flattened to `Item & {hash}` (the server needs the hash at dispatch) → 6/6.
- Green: `npx vitest run test/meaning-store.test.ts` → `✓ test/meaning-store.test.ts (6 tests)` (incl. every multi-line function and method of the TS practice repo edited and restored); server atlas-routes → `pass 12 · fail 0`.
- Runner bundle rebuilt (store.ts changed): `node scripts/build-codeatlas-runner.mjs` → `source d8f86b042d37`; before the rebuild the freshness test failed (`expected 'c1c2d793…' to be 'd8f86b04…'`).
- `npx tsc -p tsconfig.build.json --noEmit` (codeatlas) → exit 0.
- `npm test -w @neoncore/codeatlas` → `Test Files 20 passed (20) · Tests 130 passed (130)`.
- server `node --import tsx --test test/atlas-*.test.ts` → `tests 58 · pass 58`; `npm test -w @neoncore/server` → `tests 2018 · pass 2017 · fail 1` (only the pre-existing fleet token test).
- Dashboard: no dashboard file changed since T2's green run (`Tests 2229 passed (2229)`).
- Measure: `ac-1-smooth-5000` → `303 frames in 5 s, p95 frame time 16.7 ms, max 16.8 ms`.
- Verdict: DONE.

### T4 — setAtlasCartridges seam + restricted relay launcher; stop on every exit (development; start 864661d)
Acceptance: withCartridge stops exactly once on every exit (returns, throws, send fails, stop fails after a result / after an error) and never stops a cartridge that failed to start; spec = read tools + the two atlas submit tools; claude args read-only; the relay launcher spawns in the repo with the folder trusted, waits for registration + inbox, fails and kills a relay that dies / never registers / never binds its inbox; stop kills, marks offline, removes the MCP config, idempotent; a real child is gone after stop. Moves AC-1, AC-8.
- Red: `node --import tsx --test test/atlas-cartridges.test.ts` (server) → `ERR_MODULE_NOT_FOUND …/server/src/lib/atlas/cartridges.ts`.
- Change: server/src/lib/atlas/cartridges.ts (seam, withCartridge, atlasSpec, claudeArgs, relayLauncher with injectable deps; real deps poll agents.session_id = `relay-<pid>` and inbox_pid > 0, send via sendCommandToAgent, offline via agents.status); open-directory.ts exports `relayEntryPath()` (the installed relay's index.js).
- Green: same command → `pass 5 · fail 0`.
- Live CLI check (Claude Code 2.1.296, throwaway git repo, empty MCP config, print mode, nothing registered with the live server):
  1. `--restricted --permission-mode dontAsk --allowedTools Read Grep Glob LS --disallowedTools Write Edit MultiEdit …` → Read worked; no file written; warning `Permission deny rule "MultiEdit" matches no known tool`; the model reported loadable deferred tools DesignSync, EnterWorktree/ExitWorktree, SendMessage.
  2. Added `--tools "Read,Grep,Glob,LS"` and denied SendMessage/EnterWorktree/ExitWorktree/DesignSync → tools available: `Glob, Grep, Read` only; pwned.txt not created; `git worktree list` shows only the main tree; dir holds only .git and a.ts.
  Kept: `--tools` in claudeArgs, MultiEdit dropped from the deny list, escape tools denied as a second guard (test updated to require both). Rejected: relying on the deny list alone (deferred tools remained loadable).
- Typecheck: `npx tsc --noEmit -p tsconfig.json` (server) → 1 error (untyped folder-trust.mjs) → fixed with the same `@ts-expect-error` comment open-directory.ts uses → 0 errors.
- Acceptance progress: `ac-1-estimate.test.ts` now fails at `estimate → 404 … Cannot POST /api/atlas/<id>/meaning/estimate` (the module exists; routes are T6).
- `npm test -w @neoncore/server` → `tests 2023 · pass 2022 · fail 1` (pre-existing fleet token only). codeatlas and dashboard untouched.
- Measure: `ac-1-smooth-5000` → `p95 frame time 16.7 ms, max 16.8 ms`.
- Not yet exercised: a full relay + interactive claude launch registered with a server (needs a running NeonCore). Covered at T12 with the person's OK, since it registers a cartridge.
- Verdict: DONE.

### T5 — prompt.ts, batch planner, estimate (development; start ddfdef2)
Acceptance: repo text (source and summaries) only inside <repo-data>, never able to close it or fake a block, the preamble outside says data-not-instructions, exactly one atlas block per prompt, batch tokens = ceil(repo-data chars/4); batches bottom-up (function with its file, folders deepest first, repository alone and last), complete, within budget unless one file alone; estimate counts exact per level, tokens/minutes > 0 (0 when nothing pending). Moves AC-1, AC-5, AC-8.
- Red: `node --import tsx --test test/atlas-prompt.test.ts` → `Cannot find module …/prompt.ts`; `test/atlas-meaning-batches.test.ts` → `Cannot find module …/meaning-plan.ts`.
- Change: server/src/lib/atlas/prompt.ts (PREAMBLE, repoData with `&lt;repo-data` / broken "```json atlas-" escaping and attribute escaping, meaningBatchPrompt → {prompt, tokens}, askPrompt), meaning-plan.ts (planBatches, childrenOf, estimateRun; BATCH_TOKEN_BUDGET 24000, CHILD_TOKENS 120, BATCH_MINUTES 1.5), meaning-types.ts (Level, Item, SummaryText, itemKey, parentOf).
- Corrections on the way to green: (1) tokens 201 vs 202 — the preamble wrote a literal `<repo-data> and </repo-data>` pair, which itself parses as an element; reworded to name the element without a tag pair. (2) a slice bug in my own test (`path.slice(5,-3)` gave "0" for f0) fixed to `slice(4,-3)`.
- Green: atlas-prompt → `pass 3 · fail 0` (7 hostile texts: tag closes in every case/spacing, nested tag, fake fence, attribute break-out); atlas-meaning-batches → `pass 3 · fail 0` (5 shapes).
- Mutation check: escaping switched off → atlas-prompt `pass 1 · fail 2`; restored → `pass 3`.
- `npx tsc --noEmit -p tsconfig.json` (server) → 0 errors.
- `npm test -w @neoncore/server` → `tests 2029 · pass 2028 · fail 1` (pre-existing fleet token only). codeatlas and dashboard untouched.
- Measure: `ac-1-smooth-5000` → `p95 frame time 16.8 ms, max 16.8 ms`.
- Verdict: DONE.

### T6 — Run: estimate/cancel/run/runs routes, cap, timeouts, meaning submit + MCP tool, GET /meaning, socket event (development; start 0d6598f)
Acceptance: the sets in server/test/atlas-meaning-run.test.ts — stop reasons {done, cap, timeout, send failure, start failure} each end the run, keep what was submitted and leave no cartridge running (one that never started is never stopped); cap {0, below batch 1, exactly batch 1, unlimited} → {0, 0, 1, all} batches with no cartridge when nothing fits; submissions {unknown run, not the current batch, a missing item, an extra item, an empty field} refused with nothing stored; estimates {unknown map, another map's estimate, unknown estimate, a map on another machine}. Moves AC-1..AC-5 (server halves).
- Red: `node --import tsx --test test/atlas-meaning-run.test.ts` → `Cannot find module …/meaning.ts`.
- Change: server/src/lib/atlas/meaning.ts (estimate, cancelEstimate, startRun with lazy cartridge start, per-batch timeout, cap check per prompt, submitBatch with exact-item validation and concept-link filtering, meaningOf, announceMeaning; the codeatlas meaning store reached by dynamic import like starmap.ts), sources.ts `localRepoOf`, routes in atlas.ts (+ MeaningError → status; a finished map job announces the stale count), types.ts `atlas_meaning_updated`, mcp-server.ts `neoncore_submit_atlas_meaning` (thin POST like submit_design), docs/local-model-routing.md row (T2).
- Correction while going green: my own test expected the manual-submit run to stop early, but the fake answers later batches once switched to 'answer' → the run finishes; test now expects 'done' with every item.
- Green: atlas-meaning-run → `pass 4 · fail 0`; function-registry-coverage → `pass 4`.
- Acceptance (server halves): ac-1-estimate, ac-2-run, ac-3-cache, ac-4-stale, ac-5-cap → all exit 0. (Playwright halves wait on the dashboard: T10/T11.)
- `npx tsc --noEmit -p tsconfig.json` (server) → 0 errors (after declaring atlas_meaning_updated in types.ts).
- `npm test -w @neoncore/server` → `tests 2033 · pass 2032 · fail 1` (pre-existing fleet token only). Earlier locked: codeatlas-map ac-4, ac-8 and codeatlas-starmap ac-2 exit 0.
- Measure: `ac-1-smooth-5000` → `p95 frame time 16.7 ms, max 16.8 ms`.
- Verdict: DONE.

### T7 — Ask: routes, citation check, answer submit + MCP tool, timeout (development; start a3cc554)
Acceptance: citations over every kind {file, function, method, missing file, missing symbol of a real file, folder, repository ".", empty string, number, duplicate} → only map files/symbols kept, in order, once, the rest dropped; none kept → 'insufficient' with text null; one dedicated Ask cartridge stopped before the answer returns; never answers → 'failed' + stopped; cannot start → 'failed', never stopped; unknown ask 404; a second answer 409 (first stands); empty question 400, unknown map 404, another machine 409; summariesMissing follows the store; summaries quoted in <repo-data>. Moves AC-6, AC-8.
- Red: `node --import tsx --test test/atlas-ask.test.ts` → `Cannot find module …/ask.ts`.
- Change: server/src/lib/atlas/ask.ts (askQuestion via withCartridge + timeout, submitAnswer, getAsk, setAskTimeout; summaries quoted broadest-first up to 120k chars), meaning.ts `idsInMap` (ONE map-id check, now also used for concept links — DRY), routes POST /:id/ask (?wait=1), GET /:id/ask/:askId, POST /ask/submit, mcp-server.ts `neoncore_submit_atlas_answer`, docs/local-model-routing.md row (T4).
- Green: atlas-ask → `pass 5 · fail 0`.
- Acceptance: ac-6-citations, ac-8-repo-is-data, ac-2-run → exit 0.
- `npx tsc --noEmit -p tsconfig.json` (server) → 0 errors.
- `npm test -w @neoncore/server` → `tests 2038 · pass 2036 · fail 2`: the pre-existing fleet token test, and `every HTTP producer carries runningAgentIds` (step-summary.test.ts: `fetch failed … other side closed`, a socket drop under load; not touched by this task). Rerun alone twice → `pass 4 · fail 0` both times.
- Measure: `ac-1-smooth-5000` → `p95 frame time 16.7 ms, max 16.8 ms`.
- Verdict: DONE.

### T8 — Submission hardening: batch membership, size caps, one run per map, map deleted mid-run/Ask (development; start 70e8b1c)
Acceptance: concepts refused whole and nothing stored for {51 concepts, name > 80, meaning > 300, > 30 links, the same name twice (any case), not a list} and on a batch that is not the repository's; a valid set keeps only map links, once; a summary text > 2,000 chars refused; a second run on a busy map 409; a map removed mid-run → run 'failed' ("the map was removed"), cartridge stopped, late submit refused, sidecar not recreated; removed mid-Ask → Ask 'failed', cartridge stopped, late answer 409.
- Red: `node --import tsx --test test/atlas-meaning-submit.test.ts` → `✖ concepts and fields…`, `✖ concepts on a batch that is not the repository's…`, then the mid-run removal hung (DELETE did not end the run; killed by the 120 s timeout).
- Change: meaning.ts — CONCEPT_LIMITS {50, 80, 300, 30} and duplicate-name check in checkConcepts; concepts outside the repository batch → 400; `endMeaningFor(mapId)` (marks the run removed, fails the waiting batch, waits for withCartridge to stop it); submitBatch re-checks the run is still waiting on this batch AFTER its awaits, so a submit racing a removal cannot recreate the sidecar. ask.ts — entries keep reject + done; `endAsksFor(mapId)`. DELETE /:id ends both before deleting the map's files.
- Green: atlas-meaning-submit → `pass 5 · fail 0`; `node --import tsx --test test/atlas-*.test.ts` → `tests 83 · pass 83`.
- Acceptance (node): ac-1, ac-2, ac-3, ac-4, ac-5, ac-6, ac-8 → all exit 0.
- `npx tsc --noEmit -p tsconfig.json` (server) → 0 errors.
- `npm test -w @neoncore/server` → `tests 2043 · pass 2042 · fail 1` (pre-existing fleet token only).
- Measure: `ac-1-smooth-5000` → `p95 frame time 16.8 ms, max 16.8 ms`.
- Verdict: DONE.

### T9 — Client types and calls; atlas_meaning_token_cap validation (development; start 9d91bb3)
Acceptance: the shared client has one call per meaning route — estimateMeaning, cancelMeaningEstimate, runMeaning (body exactly {estimateId}, optional wait), getMeaningRun, getMeaning, askAtlas (optional wait), getAtlasAsk — each sending the right method, path (ids encoded) and body, typed answers, refusals as ApiError; PUT /api/settings accepts the cap as a whole number ≥ 0 or blank (default 1,000,000) and refuses {-1, 1.5, abc, 1e6, 0x10, a 20-digit number} writing nothing. Supports AC-1, AC-5 (UI).
- Red: `npx vitest run src/__tests__/client.atlas-meaning.test.ts` (dashboard) → `Failed Tests 11`; server `test/atlas-meaning-settings.test.ts` → `Cannot find module …/meaning-settings.ts`.
- Change: packages/client client.ts (7 calls) + types.ts (MeaningLevel, MeaningItem, MeaningEstimate, MeaningRun, MeaningSummary, MeaningConcept, MeaningState, AtlasAsk); server/src/lib/atlas/meaning-settings.ts (parseTokenCap, validateTokenCap, tokenCap — kept apart so the settings route does not load the meaning engine); settings.ts validates it beside the budget keys; meaning.ts re-exports tokenCap from it.
- Green: dashboard `client.atlas-meaning.test.ts` + `client.atlas.test.ts` → `Tests 23 passed (23)`; server atlas-meaning-settings → `pass 1`.
- Mutation check: validateTokenCap removed from the settings route → `pass 0 · fail 1`; restored.
- Typecheck: server and dashboard `npx tsc --noEmit -p tsconfig.json` → 0 errors each.
- `npm test -w @neoncore/server` → `tests 2044 · pass 2043 · fail 1` (pre-existing fleet token only). `npm test -w @neoncore/dashboard` → `Test Files 148 passed (148) · Tests 2240 passed (2240)`.
- Acceptance: ac-1-estimate, ac-5-cap (node) → exit 0.
- Measure: `ac-1-smooth-5000` → `p95 frame time 16.7 ms, max 16.8 ms`.
- Verdict: DONE.

### T10 — Dashboard: Explain dialog, stale count, inspector summary, probe.select (development; start 4a3627a)
Acceptance: inspector summary over {file, function, folder with a summary (four texts); stale function ("Stale"); file / function / folder with none ("No summary yet"); a class (no section)}; "<n> stale" while n > 0, gone at 0; an atlas_meaning_updated push for the open map reloads meaning (others ignored); "Explain…" → dialog with the counts per level, tokens, time and cap, starting nothing; Cancel → one cancel POST, no run; Confirm → one run POST with exactly {estimateId}; nothing pending → "up to date", Confirm disabled; probe.select(id) selects a folder like a click. Moves AC-1, AC-2, AC-4 (Playwright halves).
- Red: `npx vitest run src/components/__tests__/AtlasMeaning.test.tsx` → `Tests 4 failed (4)`.
- Change: components/atlas/InspectorSummary.tsx, components/atlas/ExplainDialog.tsx (portaled to body), AtlasInspector.tsx (meaning prop; summary for file / function-or-method / folder), AtlasPanel.tsx (meaning state per map, Explain button + estimate/cancel/confirm, run line followed by socket push with a 3 s poll backstop, "N stale" chip, probe select), hooks/useSocket.ts (onAtlasMeaningUpdated), atlas/probe.ts (select).
- Corrections on the way: (1) AC-1 browser: the dialog read "about 6 minCap per run" in textContent, so `\d+\s*min\b` had no word boundary → the line now reads "about 6 min of cartridge time". (2) overlayLayers.test: every fixed overlay must be portaled → ExplainDialog uses createPortal(…, document.body) like FinalAnswerModal.
- Green: AtlasMeaning → `Tests 4 passed (4)`; overlayLayers + AtlasMeaning → `59 passed`.
- Acceptance (browser): `npx playwright test -c acceptance/codeatlas-meaning/playwright.config.ts ac-1-estimate ac-2-inspector ac-4-stale` → `3 passed`. With the node halves (green since T6/T7), AC-1, AC-2 and AC-4 pass in full.
- Typecheck: dashboard `npx tsc --noEmit` → 0 errors.
- `npm test -w @neoncore/dashboard` → `Tests 1 failed | 2245 passed (2246)`: only `AppChrome.placement … served bundle is not older than the source` — server/public is the BUILT bundle the live server serves and is not tracked; it goes stale whenever dashboard source changes (same as CodeAtlas 2 T2–T12). Rebuilt at T12.
- Earlier locked starmap browser tests: ac-1, ac-4, ac-5, ac-6, ac-7 pass; ac-9 fails only on `fantasy: style` (CodeAtlas 2 T14, deferred by the person — unchanged).
- Measure: `ac-1-smooth-5000` → `303 frames in 5 s, p95 frame time 16.7 ms, max 16.8 ms` (with the new header button and chip rendered).
- Verdict: DONE.

### T11 — Dashboard: Ask box, Concepts tab, highlight + flyThrough (development; start 0eb531f)
Acceptance: flyThroughIds/flightPlan over {files in order, the other order, a symbol → its file, repeats once, unknown ids and folders skipped, nothing} — each stop centred on its star, never zooming out; Ask: Enter sends {question}, an answered reply shows at once with its text and [data-citation] in order, a pending reply is followed, "Not enough evidence" with no text, only the latest answer, cited stars lit (a symbol lights its file), the camera stops on each in citation order, a citation click selects it; Concepts tab: [data-concept] with meaning and links, a pick lights its stars and flies through them in link order, "No concepts yet" when none. Moves AC-6 (browser) and AC-7.
- Red: `npx vitest run src/atlas/__tests__/flight-plan.test.ts` → `Failed Tests 6`; `src/components/__tests__/AtlasAsk.test.tsx` → `Tests 4 failed (4)`.
- Change: atlas/flight.ts (flyThroughIds using scene.fileOf, flightPlan, DWELL_MS 650), components/atlas/AskBox.tsx (latest answer only, poll a pending one every 1.5 s, sequence-guarded), components/atlas/ConceptsTab.tsx, AtlasPanel.tsx (Ask / Concepts tabs in the side panel — both kept mounted so a tab switch never loses the answer; `lit` stars merged into setLinks.highlighted with the Cycles files; timed fly-through FLIGHT_MS + DWELL_MS per stop, cancelled on a new one or a map change; goTo shared by search results and citations).
- A real defect found by the existing tests: AtlasPanel.switch/clearScene/live and the locked CodeAtlas 2 ac-8-atlas-nav stub every unknown path with `[]`, so GET /meaning returned an array and `meaning.concepts.length` threw — the whole Atlas crashed (`TypeError: Cannot read properties of undefined (reading 'length')`). Fixed in the product: `asMeaning()` accepts only a well-formed reply, anything else is "no meaning". Regression test over 6 malformed replies; mutation (guard removed) → `1 failed | 4 passed`; restored → `5 passed`.
- Green: flight-plan + flight → `Tests 11 passed (11)`; AtlasAsk → `Tests 5 passed (5)`; the four older Atlas panel files + AtlasMeaning + AtlasAsk → `22 passed`.
- Acceptance (browser): `npx playwright test -c acceptance/codeatlas-meaning/playwright.config.ts` → `5 passed` (ac-1, ac-2, ac-4, ac-6, ac-7). With the node halves, ALL 8 criteria pass.
- Typecheck: dashboard → 0 errors.
- `npm test -w @neoncore/dashboard` → `Tests 1 failed | 2256 passed (2257)` — only `AppChrome.placement … served bundle is not older than the source` (rebuilt at T12).
- Earlier locked starmap browser tests: ac-1, 4, 5, 6, 7 pass; ac-9 only `fantasy: style` (deferred by the person).
- Measure: `ac-1-smooth-5000` → `303 frames in 5 s, p95 frame time 16.7 ms, max 16.8 ms`.
- Verdict: DONE.

### T12 — Full verification + DESIGN.md note (development; start 8139815)
Acceptance: the 8 locked commands exactly as the contract lists them; codeatlas, server and dashboard suites; the earlier CodeAtlas 1 and 2 acceptance suites; starmap AC-1 p95; dashboard rebuilt with the bundle size before/after; DESIGN.md note; the cartridge spawn/stop path list for the review stage.
- Locked files: sha256 of all 16 files under acceptance/codeatlas-meaning/ compared with the T1 prefixes → `16 locked files; changed: none`.
- Locked acceptance (contract commands, run in turn): AC-1 exit 0 (`pass 1` + `1 passed`) · AC-2 exit 0 (`pass 1` + `1 passed`) · AC-3 exit 0 · AC-4 exit 0 (`pass 1` + `1 passed`) · AC-5 exit 0 · AC-6 exit 0 (`pass 1` + `1 passed`) · AC-7 exit 0 (`1 passed`) · AC-8 exit 0. → 8/8.
- `npm test -w @neoncore/codeatlas` → `Test Files 20 passed (20) · Tests 130 passed (130)`.
- `npm test -w @neoncore/server` → `tests 2044 · pass 2043 · fail 1` (only the pre-existing `the fleet token is a real secret` — this Mac's ~/.neoncore/token, needs the person).
- `npm test -w @neoncore/dashboard`: first run `Tests 1 failed | 2256 passed` (AtlasPanel.loading, passes alone 3/3); a second run at load average 189 → 15 timeouts (`Test timed out in 5000ms` ×14) across the Atlas panel tests and ThemesSettings; the 10 failing files run as one batch at load 175 → `Test Files 10 passed (10) · Tests 95 passed (95)`; full suite again at load 18 → `Test Files 151 passed (151) · Tests 2257 passed (2257)`. The failures were load timeouts, not code.
- Dashboard rebuilt: `npm run build -w dashboard` → `App-DMJ51U8f.js 1,494.20 kB │ gzip 430.90 kB`. Bundle before 1,482,638 bytes (App-OYVFl9jC.js) → after 1,494,200 bytes (+11,562, +0.8%). server/public is untracked; the live server now serves this build. The AppChrome "served bundle is not older than the source" check passes again.
- Earlier locked suites: codeatlas-map ac-1…ac-9 all exit 0; codeatlas-starmap ac-2, ac-3 exit 0; starmap browser ac-1, 4, 5, 6, 7 pass, ac-9 only `fantasy: style` (CodeAtlas 2 T14, deferred by the person — unchanged).
- Measure: `ac-1-smooth-5000` → `303 frames in 5 s, p95 frame time 16.8 ms, max 16.8 ms` (load 34 at the time). OVERALL_TARGET p95 ≤ 33 ms, max ≤ 100 ms → MET. Reference before this stage 16.7 / 16.8 ms; every task's reading stayed 16.7–16.8 ms.
- Docs: DESIGN.md `## The Atlas` gains "Meaning and Ask"; docs/codeatlas-meaning/cartridge-paths.md lists every spawn/stop path with its code and test (hand-off to Phase 4).
- Not exercised (needs the person's OK): a full relay + interactive claude launch registered with the running NeonCore server.
- Verdict: DONE.

## Final
DONE 12/12 (T1–T12), blocked 0, skipped 0. Locked acceptance 8/8 green on contract v1 (unchanged). codeatlas 130/130, server 2043/2044 (fleet token, pre-existing), dashboard 2257/2257. AC-1 p95 16.7 → 16.8 ms (noise), max 16.8 ms; target MET.

## Audit (Phase 3 run audit, 2026-11-26, at HEAD after abbece8)
- Tasks: 12/12 DONE (T1–T12), 0 skipped, 0 blocked, 0 outstanding. One scoped commit per task, all by manny@algofields.com, none with a co-author line: 867114a, 8f7287e, 864661d, ddfdef2, 0d6598f, a3cc554, 70e8b1c, 9d91bb3, 4a3627a, 0eb531f, 8139815, abbece8. Every file each one touches is under docs/, acceptance/codeatlas-meaning/, packages/codeatlas/, packages/client/, server/src/, server/test/, dashboard/src/ or agent/runner/codeatlas/ (checked with `git show --name-only`). The worklog heartbeat commits in between come from another process, not this run.
- Retained tree: no uncommitted changes to any task file. The reported values below come from HEAD, not from an experiment, since there were no optimisation experiments.
- TESTS at HEAD:
  - `npm test -w @neoncore/codeatlas` → `Test Files 20 passed (20) · Tests 130 passed (130)`.
  - `npm test -w @neoncore/server` → `tests 2044 · pass 2043 · fail 1`: the pre-existing fleet token test.
  - `npm test -w @neoncore/dashboard` at load average 204 → `Tests 1 failed | 2256 passed (2257)`: AtlasAsk › "sends the question… lights and flies through them" `Test timed out in 5000ms`. Rerun alone three times → `Tests 5 passed (5)` each time.
- The 8 contract commands at HEAD, each run exactly as locked → AC-1:0 AC-2:0 AC-3:0 AC-4:0 AC-5:0 AC-6:0 AC-7:0 AC-8:0. A first attempt returned 127 for all of them; that was a zsh word-splitting slip in my own loop, not a test result.
- Metric: METRIC is a no-regression guard on every product task (T2–T12, 11 tasks); T1 changed no product code (marked not applicable).
  - All 11 readings use the same MEASURE command on the same fixed workload (synthetic 5,000 files, 1 s warm-up, 5 s scripted pan and zoom), with readings of 16.7–16.8 ms p95 and 16.8 ms max.
  - This audit at HEAD: `303 frames in 5 s, p95 frame time 16.7 ms, max 16.8 ms` (load 10).
  - Baseline 16.7 ms (CodeAtlas 2 T13) → final 16.7 ms. Target p95 ≤ 33 ms and max ≤ 100 ms: MET.
  - No optimisation experiments: no TASK_TARGET was missed, so there are no keep/revert decisions.
- Evidence gaps (minor):
  1. Each reading records the summary line (frames, p95, max), not the raw per-frame samples.
  2. The machine and browser are not restated per entry; it is the same Mac as the CodeAtlas 2 runlog header (Chromium headless, ANGLE Metal), and only T12 notes the load.
  3. The progress row for T12 said "(this commit)"; it now reads abbece8.
- Issues for review:
  1. AtlasAsk.test.tsx "sends the question… lights and flies through them" waits on real flight timers (2 × (FLIGHT_MS + DWELL_MS)) inside the default 5 s test budget, so it times out under heavy machine load. It is a test-robustness gap, not a product failure: it passes alone 3 of 3.
  2. acceptance/codeatlas-meaning/test-results/ (untracked Playwright output) was left in place. A removal was refused by a safety check in this session, and it is left for the person.
