# CodeAtlas 2: the starmap — CE Plan research

Companion to `eng-review.md`; both feed `plan.md`. Repo facts cite `file:line`. External sources are listed at the end, numbered [n].

## CE Plan Research

### Existing Codebase Patterns

**Server**
- **Routes:** handlers are wrapped in `asyncRoute` (`server/src/lib/async-route.ts:9`). A convention test fails any bare async handler, as CodeAtlas 1 found.
  - `/api/atlas` is mounted after `fleetAuth()` (`server/src/index.ts:102,132`).
  - `routes/atlas.ts` already has a router-level `AtlasError → 400` handler; reuse it.
- **Database:** tables are created in `server/src/db.ts` with `CREATE TABLE IF NOT EXISTS` (`atlas_maps` at `db.ts:2040`).
  - Seeding and multi-step writes use `db.transaction(fn).immediate()` (`db.ts:1434`, `lib/workflow-report.ts:253`). The memory note "server suite seed race" says a plain transaction plus `busy_timeout` was not enough.
  - Use `.immediate()` when reconciling positions.
- **Map rows:** `server/src/lib/atlas/store.ts` owns the rows (`createMap`, `getMap`, `deleteMapRow`, `sweepInterruptedMaps`).
  - Every change emits `atlas_map_updated`.
  - Positions must be deleted in `deleteMapRow`, so there is one removal path.
- **Reading the atlas:** `packages/codeatlas/src/store.ts:75` opens it with `{ readonly: true, fileMustExist: true }`; `readAtlas` returns camelCase records (`records.ts:13-18`).
  - History excludes **bulk** commits from per-file stats (`history.ts:111-118`). `main_author_share` is computed over non-bulk commits by author **email** (`%ae`, `history.ts:47`).
  - The main author must use the same rule, which the locked AC-2 enforces.
- **Server tests:** `node --import tsx --test`, with `test/helpers/isolated-db.ts` and `stub-io.ts`. Set-based tests with a red run first (`docs/WORK-STANDARD.md`).

**Client and dashboard**
- **Client:** `packages/client/src/client.ts:994-997` holds the atlas calls (`listMaps`, `createMap`, `getMap`); add `getStarmap` beside them.
- **Views:** `lib/views.ts` holds `VIEWS`. The unlocked `src/__tests__/views.registry.test.ts:31-36` pins the list and the `<main>` surface per view; update it with `atlas: /<AtlasPanel/`.
  - Hash routing lives in `App.tsx:127-140` (`mapIdFromHash`); mirror it with `atlasIdFromHash` in `lib/mapLink.ts`.
- **Theme:** read once at load (`world/theme.ts`: `THEME`, `packFor`). Settings sync can reload the page (`lib/activeTheme.ts`).
- **Design guard** (`src/__tests__/designGuard.test.ts`). Its rules affect naming and file placement, and every source file is scanned:
  - The identifiers `drawSprite`, `SPRITES` and the string `lib/sprites` are banned everywhere. Do not name renderer functions that way.
  - A reference matching `/world/<name>.png|jpg`, `world/(Avatar|WorldScene|sites)` or `crispEdges` may appear **only** in `src/world/` or `App.tsx`. So the realm-atlas sheet must be resolved inside the fantasy pack (`world/theme.ts`), and the Atlas must take an already resolved URL from a pack accessor, never a literal path.
  - `docs/DESIGN.md` must keep `## The World view`. The Atlas gets its own section saying what it may draw (a canvas starmap; in fantasy, the realm sheet through the pack) and that everything over it is Night Glass.
- **Night Glass tokens** (`docs/DESIGN.md:14-42`):
  - page `#04060C` (`bg-ink`); panels `.glass-light` / `bg-gl-surface`;
  - accent `neon-500 #5AAEFF` glows on what is live or selected;
  - `ember-500 #FF8A3D` means "needs you", so do not reuse it for a metric;
  - fonts: Inter for UI, Space Grotesk for titles, JetBrains Mono for paths and commits.
  - The starmap's ground is `#04060C`, the selection and hyperlanes are neon, and the Inspector, legend, ranked list and search are glass panels.
- **Animation:** `world/WorldScene.tsx` and `components/LogsPage.tsx` use `requestAnimationFrame`. There is no WebGL anywhere yet, so the renderer is a new module under `dashboard/src/atlas/`.
- **Per-browser preferences** (`lib/demoMode.ts:34`, `lib/servers.ts:38`): localStorage wrapped in try/catch. Use the same for "last map opened".
- **Demo mode:** routes every API call to a demo transport (`App.demoMode.smoke.test.tsx`). Give the Atlas a demo answer or an empty list so the demo never breaks.

### Framework Guidance

- **WebGL2**
  - Draw each layer as one instanced call: `drawArraysInstanced` with `vertexAttribDivisor(loc, 1)` for per-star attributes [1][2]. The prototype in `eng-review.md` holds the frame budget with 5,000 instances in one call.
  - Keep position and size in one static buffer, and colour and brightness in a separate `DYNAMIC_DRAW` buffer updated with `bufferSubData` on a lens switch [3]. Never rebuild the vertex array object per frame.
  - Handle `webglcontextlost` (call `preventDefault`, stop the loop) and `webglcontextrestored` (recreate programs and buffers) [4].
  - Use `devicePixelRatio` for the backing store, and cap it at 2 to bound fill-rate.
  - Use additive blending (`blendFunc(SRC_ALPHA, ONE)`) for glow.
- **Text:** WebGL has no text. A 2D overlay canvas with `fillText` is the standard approach for a few hundred labels, and it renders text as text, never markup [5]. Measure with `measureText` for the non-overlap boxes the probe reports.
- **d3-hierarchy 3.1.2:** `pack()` lays out circles from `.radius(fn)` and `.padding(fn)`; `hierarchy().sum().sort()` fixes the order, so equal input gives equal output [6]. It is ESM-only (d3 v7 family), which the server handles because its tsx/tsc build is ESM. Types come from `@types/d3-hierarchy`.
- **Playwright 1.49.1**
  - `page.routeWebSocket` (added in 1.48) [7] is used by the locked `ui.ts`.
  - The `webServer` config starts Vite and waits for its URL [8].
  - Since 1.49, headless runs use the "chromium-headless-shell" build, installed with `npx playwright install chromium` [9]. On this Mac it reports ANGLE Metal on the real GPU (`eng-review.md`).
  - Pin an exact version: the browser build is tied to it.
- **better-sqlite3 11:** `db.transaction(fn).immediate()` takes the write lock up front [10]. The atlas is read with `readonly: true` [10].
- **React 19 / Vite:** keep the WebGL loop outside React state. Use a ref-held renderer with imperative `setLens` / `setSelection` / `setCamera` calls, so a pan doesn't re-render React 60 times a second. React state holds only what the DOM panels show [11].

### Industry Best Practices

- **Stable layouts:** treat positions as persisted state, not a pure function of today's tree.
  - The "mental map" rule in graph drawing is that incremental updates move existing nodes as little as possible [12]. Recomputing a pack from scratch after a change shifts siblings, because packing is order- and size-sensitive.
  - Insert into free space, and only grow a container around its fixed centre.
- **Colour:** for ordered metrics use perceptually uniform, colour-blind-safe scales: viridis [13] and cividis [14], the latter optimised for colour-vision deficiency. Use Okabe–Ito [15] or Paul Tol's sets [16] for categories (authors).
  - Don't encode only in red and green.
  - Keep red for the single "hot" meaning, and back it with luminance (the hotspot scale falls in lightness as well as hue).
  - Luminance uses the WCAG relative-luminance formula [17], which is what the locked AC-5 computes.
- **Level of detail:** cap what is drawn per zoom band.
  - Labels: greedy placement ordered by importance (system size, then star size), and skip any label whose box intersects one already placed.
  - Planets only above a zoom threshold, and only for stars in view.
  - Hyperlanes only for the selection or cycles, never the whole edge set (tens of thousands of edges make a "hairball").
- **Picking:** hit-test on the CPU against a uniform grid or quadtree of star circles, rebuilt only when positions change. The order is planet, then star, then system. For 5,000 items a grid query is microseconds. GPU colour picking adds a render pass and read-back stalls.
- **Common mistakes:**
  - React state per frame;
  - one DOM node per star;
  - re-uploading all buffers on a lens switch;
  - forgetting context loss;
  - unbounded DPR on 5K displays;
  - layouts that depend on `Object.keys` order or locale-dependent `localeCompare`. Sort with a plain `<` comparison on code units, as in the prototype.
  - measuring frame rate only in a real window: headless can differ, so check the renderer string (`eng-review.md`).
- **Security:** canvas text and React text nodes are injection-proof. Risks come from `dangerouslySetInnerHTML`, from building SVG or HTML strings from repo names, and from putting repo text into URLs or shader source. Server side: never take a file path from the request (the `atlasFileFor` → `safeId` row lookup), and open SQLite read-only.

### Implementation Recommendations

- **Server**
  - Add `readOwnership(atlasPath)` to `packages/codeatlas/src/store.ts`: a read-only SQL query over `changes ⋈ commits WHERE bulk = 0`, grouped by email. Ties go to the lexicographically first email, so the result is deterministic and AC-2 accepts any tied author.
  - Build the payload in `server/src/lib/atlas/starmap.ts`, and return 409 with "atlas missing — Refresh" when the row is ready but the file is gone.
  - Put layout in `server/src/lib/atlas/layout.ts`:
    - d3 `pack` with `radius = 1.25 × (2 + 0.6√loc)` for headroom, children sorted by a plain `<` comparison on names;
    - persisted in `atlas_positions` and reconciled in one `.immediate()` transaction per request;
    - new files placed by a ring search inside their system; new folders placed the same way inside their parent;
    - a full system grows around a fixed centre;
    - stored rows for files that are gone are deleted.
  - File `r` is never stored as truth.
- **Dashboard modules:** under `dashboard/src/atlas/`, keep these pure and vitest-tested: `scene.ts`, `camera.ts`, `hitTest.ts`, `labels.ts`, `search.ts`, `lenses/*`. `renderer.ts` and `probe.ts` are tested through Playwright. Keep renderer names clear of the guard's banned words.
- **Lens registry:** `lenses/index.ts` exports `LENSES` in selector order: structure, complexity, churn, hotspots, ownership, age, coupling. Each lens is one file with the `Lens` interface from `eng-review.md`. Palettes live in `lenses/palettes.ts` and are already luminance-checked.
- **AtlasPanel:**
  - React state holds the map id, payload, lens, selection, search text and the Cycles flag.
  - The renderer lives in a ref and is driven imperatively.
  - With no WebGL2 it shows a notice, and the panels still work (AC-8 runs in jsdom).
  - The last map opened is kept in localStorage, inside try/catch.
- **Realm art:** expose a `realmAtlasArt()` accessor (resolved URL plus cell layout) from `world/theme.ts` in the fantasy pack, so no `/world/*.png` literal appears outside `src/world/` (design guard). Add `## The Atlas` to `docs/DESIGN.md`, covering both themes. This is the last task, and it waits for the person's sheet and layout.
- **Playwright:**
  - Add `@playwright/test@1.49.1` to the dashboard devDependencies. The root `npx playwright` must resolve: workspaces hoist it, so check with `ls node_modules/@playwright`.
  - Run `npx playwright install chromium` once (already cached at `~/Library/Caches/ms-playwright/chromium_headless_shell-1148`).
  - Measure the bundle with `ls -la server/public/assets/App-*.js` before and after a scratch build (about 1.45 MB today). Budget: about +60 KB for `src/atlas/`, no new runtime dependency in the dashboard.
- **Tests that move with the work:**
  - `views.registry.test.ts`: add atlas;
  - `designGuard.test.ts` keeps passing; it is not edited;
  - the demo-mode smoke test keeps passing.

### Sources
1. MDN, `WebGL2RenderingContext.drawArraysInstanced()`: https://developer.mozilla.org/en-US/docs/Web/API/WebGL2RenderingContext/drawArraysInstanced
2. MDN, `WebGL2RenderingContext.vertexAttribDivisor()`: https://developer.mozilla.org/en-US/docs/Web/API/WebGL2RenderingContext/vertexAttribDivisor
3. MDN, WebGL best practices (buffer usage, avoid per-frame allocation): https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API/WebGL_best_practices
4. MDN, `HTMLCanvasElement: webglcontextlost` event: https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/webglcontextlost_event
5. MDN, `CanvasRenderingContext2D.fillText()` / `measureText()`: https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/fillText
6. d3-hierarchy, Pack: https://d3js.org/d3-hierarchy/pack
7. Playwright, `page.routeWebSocket` (v1.48): https://playwright.dev/docs/api/class-page#page-route-web-socket
8. Playwright, Web server: https://playwright.dev/docs/test-webserver
9. Playwright release notes 1.49 (chromium-headless-shell): https://playwright.dev/docs/release-notes#version-149
10. better-sqlite3 API, `transaction` (`.immediate`) and `new Database(path, { readonly })`: https://github.com/WiseLibs/better-sqlite3/blob/master/docs/api.md
11. React, Referencing values with refs: https://react.dev/learn/referencing-values-with-refs
12. Misue, Eades, Lai, Sugiyama, "Layout adjustment and the mental map", J. Visual Languages & Computing 6(2), 1995.
13. van der Walt & Smith, "A better default colormap for Matplotlib" (viridis), SciPy 2015; https://bids.github.io/colormap/
14. Nuñez, Anderton, Renslow, "Optimizing colormaps with consideration for color vision deficiency" (cividis), PLOS ONE 13(7), 2018.
15. Okabe & Ito, "Color Universal Design": https://jfly.uni-koeln.de/color/
16. Paul Tol, "Colour Schemes" (SRON/EPS/TN/09-002): https://personal.sron.nl/~pault/
17. W3C, WCAG 2.1, relative luminance: https://www.w3.org/TR/WCAG21/#dfn-relative-luminance
