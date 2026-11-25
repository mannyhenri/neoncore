# Progress — CodeAtlas 1, Part B: wiring mapping into NeonCore (server, runner, dashboard)

Epic: docs/codeatlas-map/plan.md, Part B (steps 13–22). One commit per task. Part A (the engine,
packages/codeatlas) is done: docs/progress/codeatlas-map-engine.md.
Tests: `npm test -w packages/codeatlas && npm test -w server && npm test -w dashboard && npm run build -w server`,
plus every locked acceptance test: `node --import tsx --test acceptance/codeatlas-map/ac-N-*.test.ts` for N = 1…9
(AC-10 is `dashboard/src/components/__tests__/ac-10-maps-panel.test.tsx`, run by `npm test -w dashboard`).
Never restart the live NeonCore server: build and test only.

| ID | Title | Status | Commit | Notes |
|---|---|---|---|---|
| B13 | `atlas_maps` table in server/src/db.ts, atlas paths helper (NEONCORE_ATLAS_DIR, default ~/.neoncore/atlas), boot sweep (mapping/queued → failed "interrupted") | DONE | (this commit) | db.ts table + lib/atlas/{paths,store}.ts + boot sweep in index.ts; test/atlas-store.test.ts 6/6 |
| B14 | Job runner server/src/lib/atlas/jobs.ts: one promise per map id, spawn the codeatlas worker (tsx src / dist), SIGKILL timeout, summary into the row | DONE | (this commit) | jobs.ts + server build now builds packages/codeatlas; test/atlas-jobs.test.ts 6/6; dist smoke run → ready 14/21/31 |
| B15 | Route server/src/routes/atlas.ts: GET /, POST /, GET /:id, POST /:id/refresh, DELETE /:id, ?wait=1, dedupe by source, fingerprint check on open; mounted behind fleetAuth | TODO | | AC-4, AC-8 |
| B16 | Hardened clone server/src/lib/atlas/clone.ts: refuse leading '-', protocol ext/fd off, no hooks/submodules/prompt/LFS smudge, full history, timeout, fetch + ff refresh, remove, credential redaction | TODO | | AC-5 |
| B17 | Runner ops atlas_collect / atlas_chunk / atlas_fingerprint in agent/runner/repo-ops.js (after allowedRepo, ~2 MB chunks, schemaVersion) + server/src/lib/atlas/machine.ts (offline → "machine offline", schema mismatch → "runner out of date") | TODO | | AC-6 |
| B18 | Runner bundle scripts/build-codeatlas-runner.mjs → agent/runner/codeatlas/collector.mjs + .wasm files; agent/runner/package.json deps; freshness test (header hash = source hash) | TODO | | AC-6 |
| B19 | Client methods in packages/client (listMaps, createMap, getMap, refreshMap, removeMap) + AtlasMap type | TODO | | AC-10 |
| B20 | Maps screen dashboard/src/components/MapsPanel.tsx (Folder / Machine / Git URL, status, counts, cycles, hotspots, hidden coupling, single-author, Refresh, Remove with confirm; Night Glass) + NavItem "Maps" in App.tsx | TODO | | AC-10 |
| B21 | MapThisRepoButton.tsx on each repo in ProjectParts.tsx (open the matching map, else POST {path}) | TODO | | AC-10 |
| B22 | Run the whole contract (AC-1…AC-10) and the existing suites (codeatlas, server, dashboard) + `npm run build -w server` | TODO | | all |

## Log
- 2026-11-24 — Progress doc created from docs/codeatlas-map/plan.md Part B (steps 13–22). 10 tasks, all TODO.
- 2026-11-24 — B13 DONE. atlas_maps table (source_json, source_key UNIQUE for dedupe, status, error, atlas_file, clone_path, fingerprint, built_from, summary_json, timestamps). lib/atlas/paths.ts: atlasDir (NEONCORE_ATLAS_DIR, else ~/.neoncore/atlas), atlasFileFor/cloneDirFor (map ids only, no path tricks). lib/atlas/store.ts: checkSource (absolute folder path / machine+path / git URL, normalised), sourceKey, create (same source → same map), get/list/update/delete, AtlasMap in the locked shape, sweepInterruptedMaps (queued|mapping → failed "interrupted: …") called on boot in index.ts next to reconcileInterruptedSteps. Set-based test over ATLAS_STATUSES and SOURCE_KINDS. Suite: codeatlas 100/100; server 1965/1966 — the one failure is fleet-auth-callers 'the fleet token is a real secret', which reads this Mac's ~/.neoncore/token (an environment fact, unrelated; not touched); dashboard 2130 tests pass, only the locked AC-10 file fails (MapsPanel is B20); server build exit 0; AC-1/2/3/7/9 pass; AC-4/5/6/8 still fail only on the missing routes/atlas.ts (B15).
- 2026-11-24 — B14 DONE. lib/atlas/jobs.ts: startMapJob(id, {repoPath} | {records}) marks the row 'mapping', spawns the worker (src mode: node --import tsx packages/codeatlas/src/worker.ts; dist mode: packages/codeatlas/dist/worker.js — chosen by whether jobs itself is .ts), writes the job on stdin, reads the one JSON line, SIGKILLs on timeout (default 10 min) → failed "timed out after N s"; ready → fingerprint, builtFrom, summary (counts, cycles, top-20 hotspots, hidden coupling, single authors) into the row. One job per id: a second start returns the same promise; finished jobs are forgotten. Worker stderr goes to the Logs section (terminalSink), like the QA runner. server/package.json build is now `npm run build -w @neoncore/codeatlas && tsc`, so a server running from dist has dist/worker.js (plan: Risks). Smoke run through server/dist against a throwaway DB: the TS practice repo → ready, 14 files / 21 symbols / 31 connections. Suite: codeatlas 100/100; server 1971/1972 (same fleet-token environment failure); dashboard 2130 pass, only locked AC-10 fails (B20); build OK; AC-1/2/3/7/9 pass, AC-4/5/6/8 wait on routes/atlas.ts (B15).
