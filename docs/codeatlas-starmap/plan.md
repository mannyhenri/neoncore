# CodeAtlas 2: the starmap — plan

Slug `codeatlas-starmap`.
- **Inputs:** the goal brief and its scoping decisions, `eng-review.md` (data flow, interfaces, edge cases, prototype evidence) and `research.md` (repo patterns, framework guidance, 17 sources).
- **Contract:** `acceptance/codeatlas-starmap/contract.ts` and the 9 locked tests (AC-1…AC-9). Never edit them.
- **Progress:** `docs/progress/codeatlas-starmap.md`.

## Overview

**What and who.** NeonCore gets a new **Atlas** screen that draws any map CodeAtlas 1 has built as an interactive starmap:
- folders are star systems;
- files are stars sized by lines of code;
- functions, classes and methods are planets once you zoom in;
- imports and calls are hyperlanes, drawn for the selected file.

Six lenses recolour the same map: complexity, churn, hotspots, ownership, age and hidden coupling. Positions never move between visits or re-maps. An inspector, search and a cycles toggle make it explorable. It is checkpoint v0.1 of the CodeAtlas epic, the first version worth showing.

**How.**
- **Server:** a read-only `GET /api/atlas/:id/starmap` builds the payload from the atlas, which it opens read-only. It lays the stars out deterministically with d3 circle packing, keeps the positions in NeonCore's own database, and reconciles them on each request: new files go into free space, deleted files drop out, nothing else moves.
- **Dashboard:** draws the map with raw WebGL2, one instanced call per layer, with labels on a 2D overlay. A lens registry with one file per lens recolours the stars.
- **Themes:** the sci-fi starmap comes first; the fantasy realm atlas comes last, on the person's art sheet.
- **Prototypes on this Mac** (`eng-review.md`):
  - headless Chromium uses the real GPU and holds a p95 frame time of 16.7 ms with 5,000 stars, against a 33 ms budget;
  - packing lays out 5,000 files in 47 ms, deterministically and with no overlaps, and absorbs 600 insertions without moving any existing star.

## Scope

**In:** everything in the brief's "In scope".
- **Server:** the endpoint (404/409); the main author per file; the positions table.
- **Layout:** stable, with insert and delete that never move other stars.
- **Atlas view:** next to Maps, with `#atlas/<id>`, the remembered last map and the empty / not-found states; an "Open in Atlas" link on Maps cards.
- **Renderer:** WebGL with level of detail.
- **Lenses:** a registry with 6 lenses plus Structure, a legend and a ranked list, colour-blind-safe scales.
- **Exploring:** the inspector, the cycles toggle, search.
- **Themes:** sci-fi first, fantasy realm atlas last.
- **Tooling and docs:** Playwright dev dependency and benchmark; DESIGN.md Atlas section; progress doc.

**Out:**
- **Later CodeAtlas features:** MCP tools for agents; meaning, Ask and summaries (CA 3); change impact (CA 4); provenance and review queue (CA 5); rules and the violations lens (CA 6); coverage, never-executed and traces (CA 7); timeline and snapshots (CA 8).
- **Map and code:** editing code or showing source in the inspector; a 3D map; the iOS app; multi-repo maps; changes to what the engine analyses (only the new read-only `readOwnership` reader is added).
- **Everything else:**
  - making the realm art (the person supplies it);
  - restarting the live server or deploying (build and test only);
  - gzip for big payloads and a WebGL1 fallback (follow-ups).

The CEO review was skipped: scope and product decisions were settled in scoping.

## Architecture

```
Atlas nav / #atlas/<id> / Maps card "Open in Atlas" / last map (localStorage)
  │
  ▼
AtlasPanel ── GET /api/atlas ─────────────▶ store.listMaps() ─▶ ready maps → <select aria-label="Map">
  └────────── GET /api/atlas/:id/starmap ─▶ routes/atlas.ts (fleetAuth, asyncRoute)
                                              getMap: none → 404 · not ready / atlas file gone → 409
                                              lib/atlas/starmap.ts
                                                ├ readAtlas(atlasFile)        readonly (codeatlas store)
                                                ├ readOwnership(atlasFile)    readonly: changes ⋈ commits, bulk=0, by email
                                                └ lib/atlas/layout.ts         atlas_positions (NeonCore DB)
                                                     none → pack all · new → ring search in its system
                                                     gone → delete row · full system → grow r, centre fixed
                                                     one .immediate() transaction
                                              ◀ StarmapPayload (contract.ts)
  ▼
payload (once per open) → atlas/scene.ts → renderer (ref, imperative): stars · planets · lanes · arcs (WebGL2 instanced)
   lens → lenses/<id>.ts → colour+brightness attribute buffer (bufferSubData; positions untouched)
   wheel/drag/fit/focus → atlas/camera.ts → uniforms → redraw when dirty
   click → atlas/hitTest.ts (planet > star > system, grid) → selection → AtlasInspector + lanes
   search → atlas/search.ts → results → focus + select        Cycles → highlighted + cycle lanes
   labels → atlas/labels.ts (LOD, greedy non-overlap) → 2D overlay canvas (fillText)
   window.__neoncoreAtlas ← atlas/probe.ts (what was drawn)
```

**Interfaces.** Full detail is in `eng-review.md` §3.
- **The payload:** `StarmapPayload` and its parts, exactly as in `contract.ts`, mirrored in `packages/client`.
- **Positions table:** `atlas_positions(map_id, kind 'file'|'system', path, x, y, r, PRIMARY KEY(map_id, kind, path))`. The system `r` is stored. A file's `r` is always `starRadius(loc) = 2 + 0.6·√loc`, and the pack uses 1.25× that radius for headroom.
- **Layout and ownership:**
  - `layoutMap(files, stored) → { files, systems, changed }`;
  - `readOwnership(atlasPath) → Map<path, {mainAuthor, share}>`, ties broken by the lexicographically first email.
- **Lenses:** `Lens { id; label; kind: 'ordered'|'categorical'|'none'; scale; value; colour; ranked; arcs? }`. `LENSES` order: structure, complexity, churn, hotspots, ownership, age, coupling.
- **Palettes** (luminance-checked against the AC-5 formula):
  - viridis-5 for complexity and churn;
  - cividis-5 for age and coupling;
  - hotspots `#fff5cc #fdae61 #f46d43 #d73027 #a50026`;
  - Okabe–Ito for authors.
- **The probe:** `AtlasProbe` as in `contract.ts`.

## Affected Files

| File | Change type | Why |
|---|---|---|
| `packages/codeatlas/src/store.ts`, `src/index.ts` | modify | `readOwnership` (read-only), exported |
| `server/package.json` | modify | `d3-hierarchy@3.1.2`, `@types/d3-hierarchy` |
| `server/src/db.ts` | modify | `atlas_positions` table |
| `server/src/lib/atlas/layout.ts` | new | Pack, reconcile, insert, remove, `starRadius` |
| `server/src/lib/atlas/starmap.ts` | new | Payload assembly; atlas-missing → 409 |
| `server/src/lib/atlas/store.ts` | modify | `deleteMapRow` deletes positions; boot sweep of orphaned position rows |
| `server/src/routes/atlas.ts` | modify | `GET /:id/starmap` |
| `server/test/atlas-layout.test.ts`, `atlas-starmap.test.ts` | new | Unit and integration beyond the locked contract |
| `packages/client/src/client.ts`, `types.ts` | modify | `getStarmap(id)`, `StarmapPayload` |
| `dashboard/package.json` | modify | devDependency `@playwright/test@1.49.1` |
| `dashboard/src/atlas/scene.ts`, `camera.ts`, `hitTest.ts`, `labels.ts`, `search.ts` | new | Pure logic (vitest) |
| `dashboard/src/atlas/renderer.ts`, `probe.ts`, `style.ts` | new | WebGL2 layers, context loss, the probe, theme style |
| `dashboard/src/atlas/lenses/{index,palettes,structure,complexity,churn,hotspots,ownership,age,coupling}.ts` | new | Lens registry, one file per lens |
| `dashboard/src/atlas/__tests__/*.test.ts` | new | Lens, scene, hit-test, label, search and camera units |
| `dashboard/src/components/AtlasPanel.tsx`, `AtlasInspector.tsx` | new | The Atlas view and the Inspector |
| `dashboard/src/lib/views.ts`, `App.tsx`, `lib/mapLink.ts` | modify | `atlas` view next to Maps, `#atlas/<id>`, `atlasIdFromHash` |
| `dashboard/src/components/MapsPanel.tsx` | modify | "Open in Atlas" link only |
| `dashboard/src/lib/demoMode.ts` (or the demo transport) | modify | Atlas answers so demo mode stays whole |
| `dashboard/src/__tests__/views.registry.test.ts` | modify (unlocked) | Add `atlas: /<AtlasPanel/` |
| `dashboard/src/world/theme.ts` (+ generated pack data) | modify (last) | `realmAtlasArt()` for the fantasy pack |
| `docs/DESIGN.md` | modify | `## The Atlas` (both themes; Night Glass over the map) |
| `docs/progress/codeatlas-starmap.md` | new | Task progress, commits, p95, bundle size |

## Implementation Steps

Each task is one commit (author manny@algofields.com, no Claude co-author line) and ends with its tests green. Tasks are listed with their files, tests and the acceptance criteria they move; `S` marks a step of a task. Red first.

1. **T1 Commit the contract and the plan.**
   - **Do:** commit `acceptance/codeatlas-starmap/*`, `dashboard/src/components/__tests__/ac-8-atlas-nav.test.tsx` (unchanged), and `docs/codeatlas-starmap/*`. Create the progress doc.
   - **Check:** record the red run (9/9 failing).
2. **T2 Main author per file.**
   - **Files:** `packages/codeatlas/src/store.ts` gets `readOwnership(atlasPath)`, opened read-only; it uses non-bulk changes joined with commits, grouped by email, ties broken by the first email; it is exported.
   - **Tests:** codeatlas unit tests (tie, bulk exclusion, no history → null, read-only open).
   - **Moves:** AC-2.
3. **T3 Positions table and layout.**
   - **Files:** add `d3-hierarchy@3.1.2` to the server; `db.ts` gets `atlas_positions`; new `lib/atlas/layout.ts`:
     - pack sorted with a plain `<` comparison and 1.25× headroom;
     - reconcile in one `.immediate()` transaction;
     - insertion by ring search;
     - growth of a full system around its fixed centre;
     - deletion of stored rows that are gone.
   - **Tests:** `server/test/atlas-layout.test.ts`, set-based: determinism; no overlap; containment; insert and remove never move anything; growth keeps centres; radius order; two concurrent reconciles agree.
   - **Moves:** AC-3, AC-4.
4. **T4 The starmap endpoint.**
   - **Files:** `lib/atlas/starmap.ts` and `GET /:id/starmap` in `routes/atlas.ts` (asyncRoute):
     - 404 unknown, 409 not ready, 409 "atlas missing — Refresh" when the file is gone;
     - resolved edges only, plus `unresolvedEdges`;
     - coupling with `hidden`; systems list folders only;
     - never re-maps, never touches the repo.
   - **Removal:** `deleteMapRow` removes the map's positions; the boot sweep clears orphan position rows.
   - **Tests:** `server/test/atlas-starmap.test.ts`.
   - **Moves:** AC-2 and AC-3 green.
5. **T5 Client and Playwright.**
   - **Files:** `packages/client` gets `getStarmap` and the types. `dashboard/package.json` gets `@playwright/test@1.49.1`.
   - **Do:** `npm install`; `npx playwright install chromium`; confirm `npx playwright --version` resolves from the repo root.
   - **Tests:** client unit test. The Playwright specs now fail on the missing UI, not on the missing tool.
6. **T6 Scene, camera, hit-test, labels, search: pure modules.**
   - **Files:** `dashboard/src/atlas/{scene,camera,hitTest,labels,search}.ts`:
     - **scene:** stars at the payload positions; planets by file (function/class/method); file-level import and call lanes both ways; the cycle set; hidden pairs;
     - **camera:** fit contains every star; focus never moves a star;
     - **hit-test:** a grid, planet > star > system;
     - **labels:** greedy, no overlap, LOD bands;
     - **search:** path or name, case-insensitive.
   - **Tests:** `dashboard/src/atlas/__tests__/`.
   - **Moves:** AC-4, AC-7 (logic).
7. **T7 Renderer, probe, AtlasPanel shell.** Make AC-1 pass and record p95.
   - **Renderer:** `renderer.ts` is WebGL2:
     - one instanced call each for stars (glow), planets, lanes and arcs;
     - a static position buffer plus a dynamic colour buffer;
     - redraw when dirty; DPR capped at 2;
     - context lost and restored handled; a 2D label overlay.
   - **Probe:** `probe.ts` sets `window.__neoncoreAtlas`.
   - **AtlasPanel:**
     - holds the renderer in a ref, never in React state per frame;
     - `<canvas data-testid="atlas-canvas">`, wheel zoom, drag pan;
     - the Map picker; a no-WebGL notice.
   - **Moves:** AC-1.
8. **T8 Lenses.**
   - **Files:** `atlas/lenses/*`:
     - `LENSES`, `palettes.ts`, one file per lens, Structure as the default;
     - `<select aria-label="Lens">`, `atlas-legend`, `atlas-ranked` (top 10, highest first);
     - coupling arcs drawn only under the coupling lens.
   - **Tests:** `lenses.test.ts`, set-based over `LENSES` (scale ends, luminance order, safe author colours, ranked order).
   - **Moves:** AC-5.
9. **T9 Inspector and selection.**
   - **Files:** `AtlasInspector.tsx`, an `<aside aria-label="Inspector">` with dt/dd rows. The file and symbol fields are listed in the contract; Last changed is shown as a UTC YYYY-MM-DD date.
   - **Behaviour:**
     - `inspector-depends-on` and `inspector-used-by` entries select their file;
     - Escape clears the selection and its lanes;
     - selection lanes are neon;
     - repo text appears as React text only.
   - **Moves:** AC-6, AC-4 (lanes).
10. **T10 Search and cycles.**
    - **Files:** a searchbox named "Search the map"; `atlas-search-results` with `data-id` entries; a choice flies to and selects its item (eased camera); the "Cycles" checkbox highlights the cycle files and their lanes.
    - **Moves:** AC-7.
11. **T11 The Atlas view wiring.**
    - **Files:**
      - `lib/views.ts` gets `atlas` with a title;
      - `App.tsx`: the switch next to Maps, `<AtlasPanel` in `<main>`, `atlasIdFromHash` routing and hashchange;
      - `lib/mapLink.ts`: `atlasIdFromHash`;
      - the Atlas remembers the last map (localStorage, inside try/catch); "No maps yet" with a link to Maps; "Map not found" with the picker;
      - MapsPanel: the "Open in Atlas" link only;
      - demo-mode answers;
      - update `views.registry.test.ts`.
    - **Moves:** AC-8. The ac-10, MapsPanel, designGuard and demo-mode smoke tests stay green.
12. **T12 Sci-fi style and docs.**
    - **Style:** `style.ts` `starmap` on Night Glass (`#04060C` ground, neon selection, glass panels), checked at fit-to-view and file zoom with no label overlaps.
    - **Docs:** `docs/DESIGN.md` gets `## The Atlas`. Check the bundle size before and after (budget about +60 KB, no new runtime dependency).
    - **Moves:** AC-9 (sci-fi half).
13. **T13 Full verification.**
    - **Do:** all 9 locked commands; CodeAtlas 1's AC-1…AC-10; the codeatlas, server and dashboard suites; `npm run build -w server`. Record the p95 and the bundle size in the progress doc.
    - **Don't:** restart the live server or rebuild `server/public`.
14. **T14 Fantasy realm atlas. LAST: waits for the person's sheet, path and layout.**
    - **Files:**
      - `world/theme.ts` gets a `realmAtlasArt()` accessor (the URL and cells live only in `src/world/`, per the design guard);
      - `style.ts` gets `realm` (parchment ground, towns and keeps from the sheet, roads, kingdom labels);
      - `probe.art()` returns the sheet URL;
      - DESIGN.md gets the fantasy half.
    - **Moves:** AC-9 (fantasy half). If the sheet is absent when this task starts, report `blocked` and wait.

## Test Plan

| Test | Type | What it verifies |
|---|---|---|
| AC-1 `ac-1-smooth-5000.spec.ts` (locked) | e2e, Playwright | 5,000 stars in view; p95 ≤ 33 ms, max ≤ 100 ms; real redraws through WebGL |
| AC-2 `ac-2-starmap-endpoint.test.ts` (locked) | integration | Payload vs `readAtlas` and the atlas database; main author; read-only; 404 / 409 |
| AC-3 `ac-3-stable-layout.test.ts` (locked) | integration | Same positions across requests and a restarted process; add, edit and delete move nothing; new star inside its system without overlap |
| AC-4 `ac-4-drawn.spec.ts` (locked) | e2e | Systems nested and labelled; server positions drawn; radius by lines of code; planets only on zoom; lanes of the selection |
| AC-5 `ac-5-lenses.spec.ts` (locked) | e2e | Each lens recolours, with legend and ranked list; scale ends; colour-blind rules; arcs; nothing moves |
| AC-6 `ac-6-inspector.spec.ts` (locked) | e2e | Inspector fields and lists; entry selects; planet details; Escape; markup shown as text |
| AC-7 `ac-7-search-cycles.spec.ts` (locked) | e2e | Search set, fly-to and select; cycles highlight and lanes |
| AC-8 `ac-8-atlas-nav.test.tsx` (locked) | component (vitest) | View next to Maps, routing, picker of ready maps only, last map, empty and not-found states, Maps link |
| AC-9 `ac-9-themes.spec.ts` (locked) | e2e | Both styles; same positions; lenses work; ground brightness; not blank; no overlapping labels; realm art loads |
| `packages/codeatlas` readOwnership tests | unit | Ties, bulk exclusion, no history, read-only |
| `server/test/atlas-layout.test.ts` | unit | Determinism, no overlap, containment, stable insert and remove, growth, radius order, concurrent reconcile |
| `server/test/atlas-starmap.test.ts` | integration | Atlas-missing 409; positions removed with the map; orphan sweep |
| `dashboard/src/atlas/__tests__/*` | unit | Lenses (set-based), scene lanes, hit-test priority, labels never overlap, search, camera fit and focus |
| `views.registry`, `designGuard`, `App.demoMode.smoke`, `ac-10-maps-panel`, `MapsPanel` | unit / component | The dashboard stays whole and Night Glass; Maps unchanged |
| CodeAtlas 1 AC-1…AC-10 | integration | Engine and atlas format unchanged |

## Security Checklist

- [ ] `/api/atlas/:id/starmap` sits behind `fleetAuth()` with the rest of `/api/atlas` (`server/src/index.ts:102,132`).
- [ ] The atlas path comes from the map row (`atlasFileFor` → `safeId`), never from the request; no query parameters are honoured.
- [ ] Atlas reads are `{ readonly: true, fileMustExist: true }` (`readAtlas`, `readOwnership`). The only write is NeonCore's own `atlas_positions`.
- [ ] The endpoint makes no git calls, no fingerprint check, no re-map, and never touches the repo. AC-2 checks the atlas bytes and mtime, and the repo snapshot.
- [ ] The payload carries no source text: paths, symbol names (source-free since CodeAtlas 1), metrics, and author emails (already visible on the Maps cards).
- [ ] Repo text is rendered only via canvas `fillText` and React text nodes. No `dangerouslySetInnerHTML`, no HTML or SVG strings built from names, no repo text in shader source or URLs. AC-6 checks this.
- [ ] Realm art URLs come only from the theme pack, never from the payload.
- [ ] Nothing new reaches other machines: a map from another machine opens from the atlas the server already holds.

## Rollback Plan

The feature is additive and adds no migration that alters an existing table.
- **Everything:** revert the feature's commits (`git revert` of the T2…T14 range). `atlas_positions` can stay; it is unused and harmless. To drop it: `DROP TABLE atlas_positions` (positions rebuild deterministically on the next open).
- **Only the UI:** revert T11, so the Atlas nav item and route go away and the Maps screen is unchanged. The endpoint stays harmless.
- **The live server is never restarted by the build.** Shipping needs `npm run build -w dashboard` plus a restart at a time the person picks. Not doing that is itself the rollback.
- **The atlas files and mapped repos are never written,** so there is no data to restore.

## Open Decisions

- **The realm-atlas art sheet.** The person supplies it with its path and cell layout; it is not in `designs/fantasy/` yet. T14 waits for it.
- **When to make it live.** The person picks when to rebuild the dashboard and restart the server.
- **Fallback for AC-1 and AC-9.** If headless WebGL proves unreliable during the build, which the prototype says is unlikely (ANGLE Metal on the real GPU), the person may switch those two to checklist items.
