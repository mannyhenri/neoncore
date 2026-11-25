# CodeAtlas 2: the starmap — engineering review

Input to `docs/codeatlas-starmap/plan.md`. The locked contract is `acceptance/codeatlas-starmap/contract.ts`.

## Evidence (prototypes, run 2026-11-25, code discarded)

| Question | Prototype | Result |
|---|---|---|
| Does headless Chromium on this Mac give real WebGL, fast enough for AC-1? | `@playwright/test@1.49.1`, Chromium headless shell 131 (build 1148), the locked config's flags. Raw WebGL2: 5,000 instanced glow quads in one draw call, 200 labels on a 2D overlay canvas, wheel zoom and drag pan, redraw only when dirty. The AC-1 drive loop, run twice. | Renderer: `ANGLE Metal Renderer: AMD Radeon Pro Vega II`, so the real GPU is used, not SwiftShader. 303 frames in 5 s: **p95 16.7 / 16.8 ms, max 16.8 ms**, 228 redraws. About 2× headroom on the 33 ms budget. |
| Can a deterministic hierarchical layout serve 5,000 files and take insertions without moving anything? | `d3-hierarchy@3.1.2` `pack()`. Children sorted by name; star radius `2 + 0.6·√loc`; packed at 1.25× that radius for headroom; padding 3. Insertion searches rings × 64 angles inside the folder's system for a spot that overlaps nothing. | 200 folders × 25 files laid out in **47 ms**. Two runs gave byte-identical output. **0 overlaps**. 3 new files inserted into **every** folder: **600/600 placed**, none without room. |

Conclusion: **raw WebGL2** in the dashboard needs no graphics library (the bundle is already ~1.45 MB). Packing runs **server-side** with `d3-hierarchy`, a small ISC library that never reaches the bundle. Pin `@playwright/test@1.49.1`; it has `routeWebSocket`, which ui.ts uses.

## 1. Data flow

```
Person picks a map (Atlas nav / #atlas/<id> / Maps card "Open in Atlas" / remembered last map)
  │
  ▼
AtlasPanel ──GET /api/atlas──────────────▶ routes/atlas.ts → store.listMaps()           → ready maps → Map picker
  │
  └──GET /api/atlas/:id/starmap──────────▶ routes/atlas.ts  (behind fleetAuth)
                                             │ getMap(id): none → 404 · status ≠ ready → 409
                                             ▼
                                           lib/atlas/starmap.ts
                                             ├─ readAtlas(atlasFile)            (codeatlas store, SQLite readonly)
                                             ├─ readOwnership(atlasFile)        (commits ⋈ changes, bulk = 0, readonly) → mainAuthor
                                             └─ lib/atlas/layout.ts
                                                  ├─ load atlas_positions(map_id)            (NeonCore DB)
                                                  ├─ none stored → pack(all files) → store
                                                  ├─ new files/folders → place in free space of their system → store
                                                  └─ gone files/folders → delete rows (nothing else moves)
                                                    (one IMMEDIATE transaction)
                                             ▼
                                           StarmapPayload JSON (files+x,y,r, systems, symbols, resolved edges,
                                           unresolvedEdges, cycles, hotspots, coupling+hidden)
  ◀──────────────────────────────────────────┘
  │
  ▼
AtlasPanel state: payload (loaded once per open) ─▶ scene model (atlas/scene.ts: stars, systems, planets by file,
  │                                                  file-level lanes, cycle set, hidden arcs)
  ├─ lens change ─▶ lens.colour(file) → rewrite the colour/brightness attribute buffer (positions untouched)
  ├─ camera (wheel/drag/fit/focus) ─▶ uniform update → redraw (dirty flag)
  ├─ click ─▶ hit-test (planet > star > system) → selected → Inspector + lanes buffer
  ├─ search box ─▶ filter files by path / symbols by name → results → focus + select
  └─ Cycles checkbox ─▶ highlighted set + cycle lanes
  ▼
WebGL2 canvas (instanced stars/planets, line lanes, arc strips) + 2D overlay canvas (labels, LOD-culled)
window.__neoncoreAtlas probe ← reads the same scene/frame state the renderer drew
```

## 2. Affected files

| File | Change type | Why |
|---|---|---|
| `server/src/routes/atlas.ts` | modify | `GET /:id/starmap` (404 / 409 / 200), via `asyncRoute` |
| `server/src/lib/atlas/starmap.ts` | new | Assembles the payload from `readAtlas` + ownership + positions |
| `server/src/lib/atlas/layout.ts` | new | Deterministic pack, reconcile (insert/remove), radius function |
| `server/src/db.ts` | modify | `atlas_positions` table (map_id, kind, path, x, y, r_sys) + index |
| `server/src/lib/atlas/store.ts` | modify | `deleteMapRow` also deletes the map's positions |
| `packages/codeatlas/src/store.ts` (+ `index.ts` export) | modify | `readOwnership(atlasPath)`: readonly query of commits ⋈ changes, bulk = 0 |
| `server/package.json` | modify | `d3-hierarchy@3.1.2` (+ `@types/d3-hierarchy`) |
| `packages/client/src` | modify | `getStarmap(id)` + `StarmapPayload` type |
| `dashboard/src/atlas/scene.ts` | new | Payload → scene model (pure; vitest) |
| `dashboard/src/atlas/camera.ts` | new | World↔screen, fit, focus, wheel/drag (pure) |
| `dashboard/src/atlas/renderer.ts` | new | WebGL2 programs: stars, planets, lanes, arcs; context-loss handling |
| `dashboard/src/atlas/labels.ts` | new | LOD label picking + greedy non-overlap on the 2D overlay |
| `dashboard/src/atlas/hitTest.ts` | new | Planet > star > system picking (pure) |
| `dashboard/src/atlas/probe.ts` | new | `window.__neoncoreAtlas` (contract.ts) |
| `dashboard/src/atlas/lenses/{index,structure,complexity,churn,hotspots,ownership,age,coupling,palettes}.ts` | new | Lens registry, one file per lens, colour-blind-safe scales |
| `dashboard/src/atlas/search.ts` | new | Path/name match, case-insensitive (pure) |
| `dashboard/src/atlas/style.ts` | new | `starmap` / `realm` style per `THEME`; realm art comes from `world/theme.ts` |
| `dashboard/src/components/AtlasPanel.tsx` | new | Picker, lens select, legend, ranked list, search, Cycles, Inspector, canvases |
| `dashboard/src/components/AtlasInspector.tsx` | new | dt/dd details, depends-on / used-by lists |
| `dashboard/src/lib/views.ts`, `App.tsx` | modify | `atlas` view next to `maps`, `<AtlasPanel`, `#atlas/<id>` routing |
| `dashboard/src/lib/mapLink.ts` | modify | `atlasIdFromHash` |
| `dashboard/src/components/MapsPanel.tsx` | modify | "Open in Atlas" link only |
| `dashboard/src/__tests__/views.registry.test.ts` | modify (unlocked) | Pins the old VIEWS list; add `atlas: /<AtlasPanel/` |
| `dashboard/package.json` | modify | devDependency `@playwright/test@1.49.1`; then `npx playwright install chromium` |
| `dashboard/src/world/theme.ts` | modify (last task) | Realm-atlas sheet in the fantasy pack |
| `docs/DESIGN.md`, `docs/progress/codeatlas-starmap.md` | modify / new | Atlas section (both themes), progress |

## 3. Key interfaces

- `StarmapPayload`, `StarmapFile`, `StarmapSystem`, `StarmapSymbol`, `StarmapEdge`: exactly as in `contract.ts`. They live in the server as `lib/atlas/starmap.ts` types, are mirrored in `packages/client`, and are camelCase like `readAtlas`.
- **Server layout**
  - `layoutMap(files: {path; loc}[], stored: Stored | null): { files: Map<path, {x, y, r}>; systems: Map<path, {parent, x, y, r}>; changed: { upsert: Row[]; remove: string[] } }`
  - `starRadius(loc) = 2 + 0.6·√loc`: monotone, and strictly larger at 2× lines for loc ≥ 1.
  - The pack uses 1.25× radius headroom.
- **Positions table:** `atlas_positions(map_id TEXT, kind TEXT CHECK(kind IN ('file','system')), path TEXT, x REAL, y REAL, r REAL, PRIMARY KEY(map_id, kind, path))`.
  - A file row's `r` is not stored as truth: radius is always recomputed from loc. A system row stores its `r`.
- **Lens**: `interface Lens { id; label; kind: 'ordered'|'categorical'|'none'; scale: string[]; value(f, ctx): number|null; colour(f, ctx): {color, brightness}; ranked(ctx): string[]; arcs?(ctx): {a,b}[] }`.
  - Ordered lenses map the min…max range onto `scale`: the minimum gets `scale[0]` and the maximum `scale.at(-1)`, exactly.
- **Probe:** `AtlasProbe` as in `contract.ts`.
- **Palettes** (luminance checked with the locked test's formula):
  - viridis-5 `#440154 #3b528b #21918c #5ec962 #fde725` (0.019 → 0.782, rising) for complexity and churn;
  - cividis-5 `#00204d #414d6b #7c7b78 #bcaf6f #ffea46` (0.016 → 0.805, rising) for age and coupling;
  - hotspots `#fff5cc #fdae61 #f46d43 #d73027 #a50026` (0.909 → 0.081, falling; the top is red: r 165, g 0, b 38);
  - ownership: Okabe–Ito, in its listed order, skipping black on the dark ground.

## 4. Edge cases

| Case | Input | Expected behaviour | Failure mode |
|---|---|---|---|
| A folder fills up after many re-maps | Many files added to one folder | Search the free space first; if there's no room, grow that system's `r` around its fixed centre (nothing moves, the system may overlap a sibling visually); never repack existing stars | Repacking on insert moves stars: breaks AC-3 and the mental map |
| A file grows a lot | `loc` 10 → 2000 after edits | Radius recomputed from loc at the same (x, y); may overlap neighbours | Storing `r` as truth: the AC-4 size order fails |
| Two first opens race | Two tabs open a never-laid-out map | IMMEDIATE transaction: the second reader sees the first layout | Two different layouts stored, so positions flip between visits |
| Ready row but the atlas file is gone | Someone deleted `~/.neoncore/atlas/<id>.db` | 409 with "atlas missing — Refresh to map it again"; no positions are written | 500, or a layout of nothing that wipes stored positions |
| Renamed file | `git mv a.ts b.ts` then re-map | Treated as removed plus added; the new star is placed in free space (rename tracking is not CodeAtlas 2's job) | Treating it as moved repacks the folder |
| Files at the repo root | `index.ts` at top level | They sit in the open space at the map's centre, outside every system; `systems` lists folders only (as AC-2/AC-4 build them), and hit-testing falls through star → nothing | Inventing a `''` system breaks the locked systems = folders rule |
| WebGL context lost / unavailable | GPU reset, or jsdom | `webglcontextlost` → keep state, rebuild buffers on restore; no context → a text notice, while picker, search and Inspector still work (AC-8 runs in jsdom) | A blank screen, or AtlasPanel crashing the app |

## 5. Test matrix

| Test | Type | What it verifies |
|---|---|---|
| Locked AC-2, AC-3 (`acceptance/codeatlas-starmap/*.test.ts`) | integration (node:test) | Payload fields vs `readAtlas` + DB; 404/409; read-only; positions stable across requests, a process restart, add, edit and delete |
| Locked AC-1, AC-4–7, AC-9 (Playwright) | e2e | Frame budget, drawing, lenses, Inspector, search/cycles, themes |
| Locked AC-8 (vitest) | component | View registry, routing, picker, empty/not-found, Maps link |
| `server/test/atlas-layout.test.ts` | unit | Determinism; no overlap; containment; insertion never moves; removal never moves; full-folder growth keeps centres; radius monotone |
| `server/test/atlas-starmap.test.ts` | unit / integration | Main-author ties and bulk exclusion; positions deleted with the map; missing atlas → 409; IMMEDIATE transaction under two concurrent requests |
| `dashboard/src/atlas/__tests__/lenses.test.ts` | unit, set-based over `LENSES` | Every lens: endpoints map to scale ends; ordered scales luminance-monotone; ranked ≤ 10, highest first; categorical from the safe set |
| `dashboard/src/atlas/__tests__/scene.test.ts`, `hitTest.test.ts`, `labels.test.ts`, `search.test.ts`, `camera.test.ts` | unit | Lanes = file-level import+call both ways; hit priority; labels never overlap; search set; fit contains every star |
| `views.registry.test.ts` (update) | unit | `atlas` in VIEWS with a surface |

## 6. Failure modes in production

- **The payload grows with repo size** (≈200 B per file + symbols): 50k files is about 15 MB of JSON. Mitigation: numbers and ids only, no source text; measure on NeonCore itself. Gzip is not set up on the server today, so note it as a follow-up rather than adding it here.
- **Layout on first open of a huge map** (pack is O(n log n), 47 ms per 5k) blocks the event loop for about 0.5 s at 50k files. Acceptable for v0.1; record the time in the progress doc.
- **An `atlas_positions` row leaks** if a map is removed by a path other than `deleteMapRow`. Only `deleteMapRow` deletes rows, so the delete lives there (and in a boot sweep for orphans).
- **GPU blocklisted, or the dashboard opened on a machine without WebGL2:** fall back to a text notice; the Maps screen still works. A WebGL1 fallback is not planned (the probe allows `webgl`, so it can be added).
- **A dashboard bundle not rebuilt or a server not restarted:** the Atlas isn't live. The person decides when (memory: never restart without OK).

## 7. Security concerns

- **Auth:** the route is mounted after `fleetAuth()` (`server/src/index.ts:102,132`), like every `/api/atlas` call.
- **Input:** `:id` is looked up in `atlas_maps` and must match a row; the atlas path comes from the row (`atlasFileFor` → `safeId`), never from the request. No query parameters are honoured.
- **Read-only:** `readAtlas` already opens with `{ readonly: true, fileMustExist: true }` (`packages/codeatlas/src/store.ts:75`). `readOwnership` must do the same. The only write is to NeonCore's own `atlas_positions`. The repo is never opened: no git calls, no `fingerprint`, no re-map.
- **Data exposure:** author **emails** and paths go to the dashboard, the same people who can already see the Maps cards. No source text is in the payload (symbol names only, which CodeAtlas 1 already made source-free).
- **Rendering untrusted text:** labels via `fillText` on the 2D overlay (not HTML); DOM via React text nodes only, with no `dangerouslySetInnerHTML`; no repo text in shader source; locked AC-6 checks this. The probe exposes the same data the page already holds.
- **Art URLs (realm):** only paths from the theme pack, never from the payload.
