# CodeAtlas 3: Meaning and Ask — plan

Slug `codeatlas-meaning`. Design doc step 6 (`.neoncore/attachments/feature-f24eab32/CodeAtlas-Design-Document.docx`).
Locked contract: `acceptance/codeatlas-meaning/*` (8 criteria; the contract text is the header of `helpers.ts`).
Inputs merged here: the scope summary, the eng review (decisions D1–D4) and the CE plan research, all from the
Phase 2 steps of this pipeline. Task list: `docs/progress/codeatlas-meaning.md`.

## Overview

People exploring a mapped repo in the Atlas get a plain-language summary of every function, file, folder and
the repository, business concepts linked to the code, and an Ask box whose answers cite code and light it up
on the starmap. All model work runs on NeonCore cartridges: a dedicated, read-only one per run and per
question, started only after the person has seen an estimate. The server owns everything else. It works out
what is new or stale from content hashes, packs bottom-up batches under a per-run token cap, frames repo
text as data, checks every submission and citation against the map, and always stops the cartridge. The
dashboard adds an Explain dialog, the stale count, summaries in the inspector, Ask, a Concepts tab and
camera flights in citation order.

## Scope

**In:** everything listed in the brief's "In scope", as tested by AC-1..AC-8:
- the meaning store
- the per-symbol hash
- estimate, cap and bottom-up run
- concepts
- stale tracking
- Ask with server-checked citations
- the inspector, Ask and Concepts UI with fly-to
- the routes, client and socket event
- offline tests with a fake cartridge

**Out:**
- agent-facing atlas query tools (CodeAtlas 4)
- reviewer corrections, review state, provenance (CodeAtlas 5)
- rules, tours, traces, data flow, time travel (CodeAtlas 6–8)
- automatic re-runs after a refresh
- any direct Claude API path or key
- the design doc's A9 list
- the fantasy realm theme
- deferred P3s: paging `GET /meaning` for very large repos; keeping in-flight runs across a server restart (submitted summaries already persist)

## Architecture

### Decisions (eng review, taken on the recommendation)

**D1 — Meaning lives in a sidecar `<atlasDir>/<id>.meaning.db`, not inside the atlas.**
- `packages/codeatlas/src/store.ts:3` builds the whole atlas in `<atlas>.tmp-<pid>` and renames it over the old one.
- So tables kept inside the atlas would be wiped on every refresh, and writes would break "the file's mtime changes exactly when the map does".
- The sidecar is added to `atlasFilesOf` (`server/src/lib/atlas/paths.ts:33`), so deleting a map deletes its meaning. This keeps the brief's intent: meaning lives and dies with the map.

**D2 — Content hashes, Merkle-style; stale is computed, never stored.**
- A function's hash is sha256 of its source lines `line..endLine`. The spans are already captured at `plugins/typescript.ts:48` and in the Python plugin. It is stored as `symbols.hash`, with `SCHEMA_VERSION` 2; a mismatch already forces a re-map (`records.ts:4-11`).
- A file's hash is the existing `files.hash`.
- A folder's hash is sha256 of its sorted children's `(level, id, hash)`. The repository's hash is the same over the top level.
- A summary stores the hash it was written from, so stale means the current hash differs.
- Propagation function → file → ancestor folders → repository follows from the hashes, and siblings never change.

**D3 — The `setAtlasCartridges` seam, with a headless restricted launcher as the real implementation.**
- It spawns `node agent/relay/index.js -- <claude args>` as a child the server owns. The relay forwards args after `--`, per `agent/relay/index.js:85-86`.
- cwd is the repo, and env is `relayLaunchEnv('claude')` plus a one-time `NEONCORE_ATLAS_LAUNCH` token to match the relay's registration.
- The claude args come from Claude Code 2.1.296's own `--help`:
  `--restricted --permission-mode dontAsk --allowedTools Read Grep Glob LS mcp__neoncore__neoncore_submit_atlas_meaning mcp__neoncore__neoncore_submit_atlas_answer --disallowedTools Write Edit MultiEdit NotebookEdit Bash WebFetch WebSearch --strict-mcp-config --mcp-config <neoncore-only>`
- `--restricted` removes the command-running tools and confines the file tools to the working directory, so Read is scoped to the repo and cannot reach `~/.neoncore/token`.
- It also ignores user settings, so the NeonCore Stop hook does not load. That is correct for a read-only cartridge, and `armOnWork` never fires anyway because it never edits.
- `stop()` kills the child and marks the agent offline. Every run and Ask stops its cartridge in a `finally`.

**D4 — The server trusts nothing a cartridge sends.**
- A batch submit is accepted only for an open run's current batch, and only with exactly that batch's items.
- Size caps: each summary text ≤ 2,000 chars, concept meaning ≤ 300, ≤ 50 concepts, ≤ 30 links each.
- One running meaning run per map. An answer is accepted once per Ask.
- Citations and concept links pass through one `inMap(mapId, id)` check (a file or symbol id).

### Data flow

```
Explain… ─POST /:id/meaning/estimate─▶ meaning.ts
   │   current hashes (atlas + Merkle folders/repo) ⋈ sidecar → pending items (missing or stale)
   │   tokens: fn span chars/4 · file size/4 · folder/repo CHILD_TOKENS per child; minutes = batches × BATCH_MINUTES
   │◀── 201 Estimate (nothing started) ── dialog "F functions · N files · D folders · 1 repository · T tokens · ~M min"
Cancel ─POST …/estimate/:eid/cancel─▶ estimate dead (a run on it → 409)
Confirm ─POST /:id/meaning/run {estimateId}─▶ plan batches:
   │   [files+their functions, packed ≤ BATCH_TOKEN_BUDGET] → [folders, deepest first] → [repository + concepts]
   │   for each batch: tokensUsed + batch.tokens > cap ? stop('cap', "<n> items left")
   │   cartridges.start(spec{purpose:'meaning', mapId, repoPath, allowedTools}) — once
   │   cartridges.send(prompt: preamble + ```json atlas-meaning-batch``` + <repo-data> source / child summaries)
   │       cartridge ─MCP neoncore_submit_atlas_meaning─▶ POST /api/atlas/meaning/submit
   │       validate (D4) → sidecar upsert {texts, hash at dispatch} [+ concepts, links ∈ map]
   │       no submit in BATCH_TIMEOUT_MS → stop('timeout')
   │   finally: cartridges.stop() → status done|stopped|failed → socket atlas_meaning_updated
Atlas ─GET /:id/meaning─▶ summaries (+stale computed) · concepts · stale count
   → inspector-summary · "N stale" · Concepts tab
Ask ─POST /:id/ask {question}─▶ ask.ts: start ask cartridge → prompt (preamble + ```json atlas-ask``` + summaries in <repo-data>)
   cartridge ─MCP neoncore_submit_atlas_answer─▶ POST /api/atlas/ask/submit
   → kept = citations ∩ (files ∪ symbols), in order; none → evidence 'insufficient', text null
   → stop cartridge (also on ASK_TIMEOUT_MS) → UI: highlight cited stars, fly a → b, citations select
```

### Interfaces

- **Seam** (exact, from the contract):
  - `AtlasCartridges { start(spec): Promise<string>; send(id, prompt): Promise<void>; stop(id): Promise<void> }`
  - `AtlasCartridgeSpec { purpose: 'meaning'|'ask'; mapId; repoPath; allowedTools }`
  - `setAtlasCartridges(c | null)` in `server/src/lib/atlas/cartridges.ts`, the same pattern as `setQaRunner` (`qa/runner.ts:64-65`).
- **Wire types** (exact, from `acceptance/codeatlas-meaning/helpers.ts`): `Item {level, id}` (repository id `'.'`; function = symbol of kind function or method), `Estimate`, `MeaningRun`, `Summary` (+`stale`), `Concept`, `MeaningState`, `Ask`. Mirror them in `packages/client`.
- **Sidecar tables:**
  - `summaries(level, id, purpose, inputs_outputs, side_effects, surprises, hash, run_id, written_at, PRIMARY KEY(level, id))`
  - `concepts(name PRIMARY KEY, meaning, links_json, run_id)`, replaced on each repository pass
  - WAL is fine here; the sidecar's mtime means nothing.
- **In memory:** runs (`runId → {batches[{batchId, items, tokens}], current, tokensUsed, cartridgeId, timer}`) and asks (`askId → Ask`). These are not persisted, so a restart loses an in-flight run but keeps every submitted summary.
- **MCP tools:** `neoncore_submit_atlas_meaning {runId, batchId, summaries[], concepts?}` and `neoncore_submit_atlas_answer {askId, text, citations[]}`. Thin POSTs, like `neoncore_submit_design` (`mcp-server.ts:807-816`).
- **Setting:** `atlas_meaning_token_cap`, a positive integer, default 1,000,000. It is validated where `PUT /api/settings` validates its other numbers.
- **Socket:** `atlas_meaning_updated {mapId, stale, run?}`.
- **Probe:** `select(id)`, which selects a file, symbol or folder exactly as a click does.
- **Flight:** `flyThrough(ids)`, built from `flightTarget` (`flight.ts`), with a dwell at each stop.
- **Constants**, documented in `meaning.ts`, as estimates not promises: `BATCH_TOKEN_BUDGET = 24_000`, `CHILD_TOKENS = 120`, `BATCH_MINUTES = 1.5`, `BATCH_TIMEOUT_MS = 10 min`, `ASK_TIMEOUT_MS = 5 min`.

## Affected Files

| File | Change | Why |
|---|---|---|
| packages/codeatlas/src/records.ts | modify | `SCHEMA_VERSION` 2, `SymbolRecord.hash` |
| packages/codeatlas/src/store.ts, collect.ts, plugins/{typescript,python}.ts | modify | compute and store the per-symbol hash; read it back |
| packages/codeatlas/src/meaning-store.ts | new | sidecar open/read/upsert; Merkle folder and repository hashes; stale |
| packages/codeatlas/src/index.ts | modify | export the meaning store |
| server/src/lib/atlas/paths.ts | modify | `meaningFileFor(id)`; `atlasFilesOf` includes the sidecar |
| server/src/lib/atlas/cartridges.ts | new | the seam + the restricted relay launcher |
| server/src/lib/atlas/prompt.ts | new | `repoData()` with `</repo-data` escaping, the data-not-instructions preamble, the block writers |
| server/src/lib/atlas/meaning.ts | new | estimate, batch planner, cap, run state machine, timeouts, submit validation |
| server/src/lib/atlas/ask.ts | new | Ask lifecycle, `inMap`, citation filter |
| server/src/routes/atlas.ts | modify | the 8 contract routes; DELETE also ends runs and Asks |
| server/src/routes/settings.ts / lib/budget.ts | modify | validate `atlas_meaning_token_cap` |
| server/src/mcp-server.ts | modify | the two submit tools and the header list |
| packages/client | modify | types + calls (estimate, cancel, run, meaning, ask) |
| dashboard/src/components/AtlasPanel.tsx | modify | Explain button, stale count, Ask, Concepts tab, wiring |
| dashboard/src/components/atlas/{ExplainDialog,InspectorSummary,AskBox,ConceptsTab}.tsx | new | the pieces of the UI |
| dashboard/src/atlas/probe.ts | modify | `select(id)` |
| dashboard/src/atlas/flight.ts | modify | `flyThrough(ids)` |
| docs/DESIGN.md | modify | a short Meaning/Ask note in the Atlas section |

## Implementation Steps

The same order as `docs/progress/codeatlas-meaning.md`; each step names its acceptance criteria.

1. **T1** Commit the locked contract and this plan; record the red baseline (all 8 failing on the missing `cartridges.ts`).
2. **T2** Per-symbol content hash and `SCHEMA_VERSION` 2 (AC-3, AC-4).
3. **T3** The meaning sidecar: tables, Merkle hashes, computed stale, removed with the map (AC-2, AC-3, AC-4).
4. **T4** The cartridge seam and the restricted relay launcher, with stop on every exit path (AC-1, AC-8).
5. **T5** `prompt.ts`, the batch planner and the estimate (AC-1, AC-5, AC-8).
6. **T6** The run: estimate, cancel and run routes, cap, timeouts, the meaning submit route and MCP tool, `GET /meaning`, the socket event (AC-1..AC-5).
7. **T7** Ask: routes, citation check, the answer submit route and MCP tool, timeout (AC-6, AC-8).
8. **T8** Submission hardening: batch membership, size caps, one run per map, a map deleted mid-run or mid-Ask (AC-2..AC-6, invariants).
9. **T9** Client types and calls; the settings cap validation (supports AC-1, AC-5).
10. **T10** Dashboard: the Explain dialog, the stale count, the inspector summary, `probe.select` (AC-1, AC-2, AC-4).
11. **T11** Dashboard: the Ask box, the Concepts tab, highlight and `flyThrough` (AC-6, AC-7).
12. **T12** Full verification: the 8 acceptance commands, the existing suites, starmap AC-1 smoothness and the bundle size; a DESIGN.md note.

## Test Plan

| Test | Type | What it verifies |
|---|---|---|
| AC-1..AC-8 (locked, `acceptance/codeatlas-meaning`) | integration + e2e | the contract end to end, with the fake cartridge |
| packages/codeatlas/test/symbol-hash.test.ts | unit | the same body gives the same hash when lines shift; a body edit changes only that symbol; for every fixture symbol |
| packages/codeatlas/test/meaning-store.test.ts | unit | Merkle stale: a function edit stales exactly its chain; an added or removed file stales its folder chain; nothing else |
| server/test/atlas-meaning-batches.test.ts | unit | a function rides with its file; parents come after children; budget packing; an oversize file goes alone; the repository is last |
| server/test/atlas-meaning-cap.test.ts | unit | never past the cap, over the set {0, < first batch, exact fit, ∞}; the "<n> items left" count |
| server/test/atlas-meaning-submit.test.ts | unit | every reject reason: unknown run, closed run, wrong batch, a missing or extra item, an oversize field, a bad concept link |
| server/test/atlas-ask.test.ts | unit | citation kinds: file, symbol, missing file, missing symbol, folder, empty, duplicates |
| server/test/atlas-prompt.test.ts | unit | a `</repo-data>` inside source cannot close the element; repo text never appears outside it |
| server/test/atlas-cartridges.test.ts | unit | stop is called exactly once on done, cap, timeout, a submit error, map deleted, a start failure; the launcher args (allowed and disallowed, `--restricted`) |
| dashboard …/__tests__/AtlasMeaning.test.tsx | component | "No summary yet", "Stale", the Explain dialog states, an empty Concepts tab, the Ask pending and insufficient states |
| acceptance/codeatlas-starmap (existing, locked) | e2e | no regression: the starmap reads leave the atlas file unchanged; AC-1 p95 ≤ 33 ms |

## Security Checklist

- [ ] New routes sit behind the existing NeonCore auth, like `/api/atlas/*`. runId, batchId and askId are random UUIDs.
- [ ] Cartridges are started `--restricted --permission-mode dontAsk` with an explicit allow-list (read tools + the two submit tools) and a deny-list (Write, Edit, MultiEdit, NotebookEdit, Bash, WebFetch, WebSearch).
- [ ] File tools are confined to the repo (`--restricted`), so no reading of `~/.neoncore/token` or anything outside it.
- [ ] Repo text, including summaries written from it, appears only inside `<repo-data>` with the closing tag escaped. The preamble says it is data, not instructions.
- [ ] Every submission is validated: shape, size caps, batch membership, an open run, a single answer.
- [ ] Citations and concept links are kept only when they are a file or symbol id in the map.
- [ ] All cartridge text is rendered as React text: no `dangerouslySetInnerHTML`, no markdown-to-HTML.
- [ ] No cartridge runs before the person confirms an estimate, and none for an empty run.
- [ ] Every exit path stops the cartridge, each with a test.
- [ ] The mapped repo stays byte-identical (AC-8 snapshot), and the only new file CodeAtlas writes is the sidecar under the atlas dir.

## Rollback Plan

The feature is additive, so roll back by reverting its commits.
- The sidecars (`<atlasDir>/*.meaning.db`) can be deleted at any time and nothing else reads them.
- Going back to `SCHEMA_VERSION` 1 makes existing atlases re-map on open (the existing mismatch path), so no data migration is needed.
- If only the launcher misbehaves, `setAtlasCartridges` is the single switch point: the routes refuse to start a run while it reports unavailable, and the rest of the Atlas is unaffected (the invariant that the Atlas works with no summaries).

## Open Decisions

No open decision blocks the build. Two points for the person's awareness:
1. **D1 wording.** Meaning is stored in a sidecar next to the atlas, not inside the atlas file as the brief worded it. The intent is kept: it is deleted with the map. Reversible.
2. **The live server reloads on save.** The running server is `npm run dev` (tsx watch), so committing server `src/` changes in the main checkout reloads it. That restart is the kind the person approves. The build stage should work where it does not reload the live server (the stage's worktree), or the person approves the reloads.
