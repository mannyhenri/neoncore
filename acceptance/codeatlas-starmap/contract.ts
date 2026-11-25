/**
 * CODEATLAS 2 — THE STARMAP: ACCEPTANCE CONTRACT (docs/codeatlas-starmap). Locked: the build must
 * meet it as written. CodeAtlas 1's contract (acceptance/codeatlas-map/helpers.ts) still holds.
 *
 * ── The server: GET /api/atlas/:id/starmap (server/src/routes/atlas.ts) ───────────────────────
 *   200 → StarmapPayload (below) for a map whose status is 'ready'.
 *   404 for an unknown id; 409 for a map whose status is 'queued', 'mapping' or 'failed'.
 *   It reads the map's atlas file read-only and never touches the mapped repo; it never re-maps.
 *   Positions (x, y, r) are the server's: the same map gives the same positions on every request
 *   and after a server restart; a re-map (refresh) keeps every existing file's (x, y), places a new
 *   file inside its folder's system without overlapping another star, and drops a deleted file
 *   without moving any other star.
 *
 * ── The dashboard ────────────────────────────────────────────────────────────────────────────
 *   dashboard/src/components/AtlasPanel.tsx exports AtlasPanel (no required props): the Atlas view.
 *   'atlas' is in VIEWS (lib/views.ts), its switch sits next to Maps' in the view bar, App.tsx
 *   renders <AtlasPanel in <main>. lib/mapLink.ts exports atlasIdFromHash(hash): '#atlas/<id>' → id,
 *   anything else → null; App.tsx routes that hash to the Atlas.
 *   Each card on the Maps screen has a link "Open in Atlas" whose href ends with '#atlas/<id>'.
 *
 *   The Atlas view's controls (accessible names):
 *     <canvas data-testid="atlas-canvas">  the map, drawn with WebGL
 *     <select aria-label="Map">      the ready maps, option value = map id (an empty placeholder allowed)
 *     <select aria-label="Lens">     option value = lens id: structure, complexity, churn, hotspots,
 *                                    ownership, age, coupling (later features may add more)
 *     input type=search, accessible name containing "Search"; results in [data-testid=atlas-search-results],
 *                                    one clickable element per match carrying data-id = file path or symbol id
 *     checkbox labelled "Cycles"
 *     [data-testid=atlas-legend]     the current lens's legend (contains the lens label)
 *     [data-testid=atlas-ranked]     the ranked list: <li data-id="<file path>">, highest value first, at most 10
 *     <aside aria-label="Inspector"> the selected item, as <dt>label</dt><dd>value</dd> pairs:
 *        a file:   Path, Language, Lines, Complexity, Commits, Authors, Main author,
 *                  Last changed (contains the UTC date YYYY-MM-DD)
 *        a symbol: Name, Kind, Line, Complexity
 *        [data-testid=inspector-depends-on] / [data-testid=inspector-used-by]: one clickable element per
 *        file, carrying data-id = file path; clicking it selects that file. Escape closes the inspector.
 *     Text from the mapped repo is rendered as text, never as markup.
 *   Hit-testing a click on the canvas: a drawn planet first, then a star, then a system.
 *
 *   The probe: while the Atlas shows a map, window.__neoncoreAtlas is an AtlasProbe (below). It
 *   reports what the renderer actually draws; tests drive the camera through it and click at the
 *   page positions it reports.
 *
 * ── Lens values (what "highest" means; the ranked list and the colour scale's ends follow it) ──
 *   complexity → file.complexity · churn → file.commits · hotspots → payload.hotspots score (0 if
 *   none) · age → older is higher (−lastChanged) · coupling → number of hidden-coupled pairs the file
 *   is in (arcs are drawn between exactly the hidden pairs) · ownership → categorical by mainAuthor
 *   (one colour per author), brightness and ranking by mainAuthorShare.
 *   Ordered scales: ≥ 3 stops with strictly monotonic relative luminance (readable without hue);
 *   the hotspot scale ends in red. Author colours come from Okabe–Ito or Paul Tol's bright/muted sets.
 */

export interface StarmapFile {
  path: string; language: string; loc: number; complexity: number;
  commits: number; authors: number; mainAuthor: string | null; mainAuthorShare: number;
  /** Unix seconds, as CodeAtlas 1 stores them. */
  firstSeen: number | null; lastChanged: number | null;
  fanIn: number; fanOut: number;
  x: number; y: number; r: number;
}
/** A folder. path = the folder's repo-relative path ('src/util'); parent = the enclosing folder's path, null at the top. */
export interface StarmapSystem { path: string; parent: string | null; x: number; y: number; r: number }
export interface StarmapSymbol { id: string; file: string; name: string; kind: string; line: number; loc: number; complexity: number }
export interface StarmapEdge { from: string; to: string; kind: 'import' | 'call' | 'inheritance' | 'reference'; certainty: 'resolved' }
export interface StarmapPayload {
  mapId: string;
  builtFrom: { commit: string | null };
  files: StarmapFile[];
  systems: StarmapSystem[];
  symbols: StarmapSymbol[];
  /** Resolved edges only. */
  edges: StarmapEdge[];
  /** How many unresolved edges the atlas holds. */
  unresolvedEdges: number;
  cycles: string[][];
  hotspots: { file: string; score: number }[];
  coupling: { a: string; b: string; together: number; support: number; hidden: boolean }[];
}

export interface ProbeStar { id: string; x: number; y: number; r: number; color: string; brightness: number }
export interface ProbeScene {
  /** Every star of the map, world coordinates, its current colour (#rrggbb, lower case) and brightness (0..1). */
  stars: ProbeStar[];
  systems: { id: string; parent: string | null; x: number; y: number; r: number; label: string }[];
  /** Drawn in the last frame: */
  planets: { id: string; file: string; name: string }[];
  lanes: { from: string; to: string }[];      // file-level hyperlanes (file paths)
  arcs: { a: string; b: string }[];           // hidden-coupling arcs (file paths)
  highlighted: string[];                      // file paths highlighted (cycles)
  labels: { text: string; x: number; y: number; w: number; h: number }[]; // CSS px boxes, relative to the canvas
}
export interface AtlasProbe {
  mapId: string;
  /** 'starmap' in the sci-fi theme, 'realm' in the fantasy theme. */
  style: 'starmap' | 'realm';
  gl: 'webgl' | 'webgl2';
  /** Frames drawn since the map's payload loaded (0 = nothing drawn yet). */
  frames: number;
  lens: string;
  zoom: number;
  /** At and above this zoom, a visible file's planets are drawn. */
  planetZoom: number;
  selected: string | null;
  scene(): ProbeScene;
  /** Where a star, planet or system centre is on the page (CSS px, viewport), at the current camera; null for a planet not drawn. */
  screenOf(id: string): { x: number; y: number } | null;
  lenses(): { id: string; label: string; kind: 'ordered' | 'categorical' | 'none'; scale: string[] }[];
  /** URLs of the images the current style draws with (the realm style draws with the person's realm-atlas sheet). */
  art(): string[];
  fit(): void;
  /** Centre the camera on an item; zoom when given. Never moves a star. */
  focus(id: string, zoom?: number): void;
}

declare global { interface Window { __neoncoreAtlas?: AtlasProbe } }
