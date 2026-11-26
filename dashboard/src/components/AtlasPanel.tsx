/**
 * THE ATLAS — a CodeAtlas map drawn as a starmap (docs/codeatlas-starmap/plan.md). Folders are star
 * systems, files are stars sized by lines, functions and classes are planets once zoomed in, imports
 * and calls are hyperlanes. Positions come from the server and never move here.
 *
 * The map is drawn by atlas/renderer.ts (WebGL2) held in a ref and driven imperatively; React only
 * holds what the panels around it show. Text from the mapped repo is rendered as text.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AtlasAsk, AtlasMap, MeaningConcept, MeaningEstimate, MeaningRun, MeaningState, StarmapPayload } from '@neoncore/client';
import { api } from '../lib/api';
import { useSocket } from '../hooks/useSocket';
import { atlasIdFromHash } from '../lib/mapLink';
import { buildScene, fileOf, type Scene } from '../atlas/scene';
import { AtlasRenderer } from '../atlas/renderer';
import { installProbe } from '../atlas/probe';
import { panBy, zoomAt } from '../atlas/camera';
import { pick } from '../atlas/hitTest';
import { searchMap, type SearchResult } from '../atlas/search';
import { DWELL_MS, FLIGHT_MS, flightPlan, flightTarget, flyThroughIds } from '../atlas/flight';
import { styleForTheme } from '../atlas/style';
import { LENSES, lensById, type Lens } from '../atlas/lenses';
import { SectionTitle } from './SectionTitle';
import { BTN_GHOST, ErrorNote } from './qa/ui';
import { AtlasInspector } from './AtlasInspector';
import { ExplainDialog } from './atlas/ExplainDialog';
import { AskBox } from './atlas/AskBox';
import { ConceptsTab } from './atlas/ConceptsTab';

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
/**
 * A meaning reply only when it has the shape the Atlas reads; anything else (an older server, a proxy
 * page, a stub) means "no meaning to show" — never a crash of the whole Atlas.
 */
const asMeaning = (m: unknown): MeaningState | null => {
  const x = m as Partial<MeaningState> | null;
  return x && typeof x === 'object' && Array.isArray(x.summaries) && Array.isArray(x.concepts) && typeof x.stale === 'number' ? (x as MeaningState) : null;
};

/** The map last opened in this browser — what the Atlas opens when no #atlas/<id> asks for one. */
const LAST_MAP_KEY = 'neoncore:atlas:lastMap';
const readLastMap = () => { try { return localStorage.getItem(LAST_MAP_KEY); } catch { return null; } };
const writeLastMap = (id: string) => { try { localStorage.setItem(LAST_MAP_KEY, id); } catch { /* storage blocked: nothing to remember */ } };

export function AtlasPanel({ onOpenMaps }: { onOpenMaps?: () => void } = {}) {
  const [maps, setMaps] = useState<AtlasMap[] | null>(null);
  const [mapId, setMapId] = useState<string | null>(() => (typeof window === 'undefined' ? null : atlasIdFromHash(window.location.hash)));
  const [payload, setPayload] = useState<StarmapPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [noWebGl, setNoWebGl] = useState(false);
  const [lensId, setLensId] = useState('structure');
  const lensRef = useRef(lensId);
  lensRef.current = lensId;
  const [selected, setSelected] = useState<string | null>(null);
  const selectedRef = useRef(selected);
  const [query, setQuery] = useState('');
  const [cycles, setCycles] = useState(false);
  selectedRef.current = selected;
  // Meaning (docs/codeatlas-meaning): the open map's summaries and concepts, an estimate on show, the run.
  const [meaning, setMeaning] = useState<MeaningState | null>(null);
  const [estimate, setEstimate] = useState<MeaningEstimate | null>(null);
  const [explainBusy, setExplainBusy] = useState(false);
  const [run, setRun] = useState<MeaningRun | null>(null);
  const loadIdRef = useRef<string | null>(null);
  const estimateRef = useRef<MeaningEstimate | null>(null);
  estimateRef.current = estimate;
  // Stars lit by an Ask answer or a concept, and the camera's timed fly-through of them.
  const [lit, setLit] = useState<string[]>([]);
  const [sideTab, setSideTab] = useState<'ask' | 'concepts'>('ask');
  const flights = useRef<ReturnType<typeof setTimeout>[]>([]);
  const stopFlights = () => { for (const t of flights.current) clearTimeout(t); flights.current = []; };
  useEffect(() => stopFlights, []);
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<AtlasRenderer | null>(null);

  const ready = useMemo(() => (maps ?? []).filter((m) => m.status === 'ready'), [maps]);

  useEffect(() => {
    let live = true;
    api.listMaps().then((list) => { if (live) setMaps(list); }, (e) => { if (live) { setMaps([]); setError(errorText(e)); } });
    return () => { live = false; };
  }, []);

  // The list follows the server while the screen is open (the same push the Maps screen uses): a map
  // that finishes mapping opens without a reload, and a removed one leaves the picker.
  useSocket({
    onAtlasMapUpdated: useCallback((d: { id: string; removed?: boolean } & Record<string, unknown>) => {
      if (d.removed) { setMaps((all) => (all ?? []).filter((m) => m.id !== d.id)); return; }
      const m = d as unknown as AtlasMap;
      setMaps((all) => { const list = all ?? []; return list.some((x) => x.id === m.id) ? list.map((x) => (x.id === m.id ? m : x)) : [m, ...list]; });
    }, []),
    // A meaning run ended, or the map was re-mapped: its summaries and stale count may have changed.
    onAtlasMeaningUpdated: useCallback((d: { mapId: string } & Record<string, unknown>) => {
      if (d.mapId !== loadIdRef.current) return;
      if (d.run) setRun(d.run as MeaningRun);
      reloadMeaning(d.mapId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  });

  // Follow #atlas/<id> while the screen is open.
  useEffect(() => {
    const onHash = () => { const id = atlasIdFromHash(window.location.hash); if (id) setMapId(id); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // No map asked for: the one last opened here if it is still ready, else the first ready one.
  useEffect(() => {
    if (mapId || !ready.length) return;
    const last = readLastMap();
    setMapId(ready.some((m) => m.id === last) ? last : ready[0].id);
  }, [mapId, ready]);

  // What the chosen id is, once the list is in: ready (load it), listed but not ready, or unknown.
  const chosen = maps && mapId ? maps.find((m) => m.id === mapId) ?? null : null;
  const notFound = !!maps && !!mapId && !chosen;
  const loadId = chosen?.status === 'ready' ? chosen.id : null;
  loadIdRef.current = loadId;

  function reloadMeaning(id: string) {
    api.getMeaning(id).then((m) => {
      if (loadIdRef.current !== id) return;
      const ok = asMeaning(m);
      setMeaning(ok);
      // A run already going (after a reload, or started elsewhere): show its progress.
      if (ok?.run?.status === 'running') setRun((cur) => cur ?? ok.run!);
    }, () => { /* the map has no meaning to show */ });
  }
  useEffect(() => {
    // An estimate still on show belongs to the map being left: cancel it, so it can never run.
    const shown = estimateRef.current;
    if (shown) api.cancelMeaningEstimate(shown.mapId, shown.id).catch(() => { /* harmless */ });
    setMeaning(null); setEstimate(null); setRun(null); setLit([]); stopFlights();
    if (loadId) reloadMeaning(loadId);
  }, [loadId]);

  // A run in progress: follow it until it ends (the socket push is the fast path; this is the backstop).
  useEffect(() => {
    if (!loadId || !run || run.status !== 'running') return;
    const t = setInterval(() => {
      api.getMeaningRun(loadId, run.id).then((r) => { setRun(r); if (r.status !== 'running') reloadMeaning(loadId); }, () => { /* keep the last state */ });
    }, 3000);
    return () => clearInterval(t);
  }, [loadId, run]);

  const explain = () => {
    if (!loadId) return;
    setExplainBusy(true); setError(null);
    api.estimateMeaning(loadId).then((e) => setEstimate(e), (e) => setError(errorText(e))).finally(() => setExplainBusy(false));
  };
  const cancelExplain = () => {
    const e = estimate; setEstimate(null);
    if (e && loadId) api.cancelMeaningEstimate(loadId, e.id).catch(() => { /* an estimate nobody runs is harmless */ });
  };
  const confirmExplain = () => {
    const e = estimate;
    if (!e || !loadId) return;
    setExplainBusy(true);
    api.runMeaning(loadId, e.id).then((r) => { setRun(r); setEstimate(null); }, (err) => { setError(errorText(err)); setEstimate(null); }).finally(() => setExplainBusy(false));
  };

  // A different map (or none to load): the last starmap goes at once, whatever happens next.
  useEffect(() => {
    setPayload(null); setSelected(null);
    if (!loadId) return;
    let live = true;
    setError(null);
    api.getStarmap(loadId).then((p) => { if (live) { setPayload(p); writeLastMap(loadId); } }, (e) => { if (live) setError(errorText(e)); });
    return () => { live = false; };
  }, [loadId]);

  const scene: Scene | null = useMemo(() => (payload ? buildScene(payload) : null), [payload]);

  // The renderer lives as long as the canvas; a new scene is handed to it.
  useEffect(() => {
    if (!canvas.current || !box.current) return;
    let r: AtlasRenderer;
    try { r = new AtlasRenderer(canvas.current, overlay.current, styleForTheme()); } catch { setNoWebGl(true); return; }
    renderer.current = r;
    const size = () => { const b = box.current!.getBoundingClientRect(); r.setViewport({ width: Math.max(1, b.width), height: Math.max(1, b.height) }); };
    size();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(size);
    ro?.observe(box.current);

    const el = canvas.current;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const b = el.getBoundingClientRect();
      r.setCamera(zoomAt(r.camera, r.viewport, e.clientX - b.left, e.clientY - b.top, Math.exp(-e.deltaY * 0.0015)));
    };
    // A press that barely moves is a click (select what is under it); otherwise it drags the map.
    let drag: { x: number; y: number; moved: number } | null = null;
    const onDown = (e: PointerEvent) => { if (e.button === 0) drag = { x: e.clientX, y: e.clientY, moved: 0 }; };
    const onMove = (e: PointerEvent) => {
      if (!drag) return;
      const dx = e.clientX - drag.x; const dy = e.clientY - drag.y;
      r.setCamera(panBy(r.camera, dx, dy));
      drag = { x: e.clientX, y: e.clientY, moved: drag.moved + Math.hypot(dx, dy) };
    };
    const onUp = (e: PointerEvent) => {
      const was = drag; drag = null;
      if (!was || was.moved > 4 || !r.scene || e.target !== el) return;
      const b = el.getBoundingClientRect();
      const hit = pick(r.scene, r.camera, r.viewport, e.clientX - b.left, e.clientY - b.top, r.planetFiles);
      setSelected(hit ? hit.id : null);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSelected(null); };
    window.addEventListener('keydown', onKey);
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      ro?.disconnect();
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('keydown', onKey);
      r.destroy();
      renderer.current = null;
    };
  }, []);

  useEffect(() => {
    const r = renderer.current;
    if (!r) return;
    if (!scene || !payload) { r.clearScene(); return; }
    r.setScene(scene);
    setSelected(null);
    return installProbe({
      renderer: r, mapId: payload.mapId,
      lens: () => lensRef.current,
      lenses: () => LENSES.map((l) => ({ id: l.id, label: l.label, kind: l.kind, scale: [...l.scale] })),
      selected: () => selectedRef.current,
      select: (id) => setSelected(id),
    });
  }, [scene, payload]);

  const lens: Lens = lensById(lensId);
  // A lens recolours the stars and may draw arcs; it never moves anything.
  useEffect(() => {
    const r = renderer.current;
    if (!r || !scene || !payload) return;
    const { colours, brightness } = lens.colours(payload, r.style);
    r.setColours(colours, brightness);
  }, [lens, scene, payload]);

  // Hyperlanes of the selected star (or of the planet's star), the lens's arcs, the selection ring.
  useEffect(() => {
    const r = renderer.current;
    if (!r || !scene || !payload) return;
    const file = selected ? fileOf(selected) : null;
    const lanes = file && scene.starIndex.has(file) ? scene.lanesOf(file) : [];
    // The Cycles toggle adds the cycle's files (highlighted) and the lanes inside it.
    const seen = new Set(lanes.map((l) => `${l.from}\n${l.to}`));
    if (cycles) for (const l of scene.cycleLanes) if (!seen.has(`${l.from}\n${l.to}`)) lanes.push(l);
    const highlighted = [...new Set([...(cycles ? scene.cycleFiles : []), ...lit])];
    r.setLinks({ lanes, arcs: lens.arcs(payload), highlighted, selected });
  }, [lens, scene, payload, selected, cycles, lit]);

  /** Light the stars of these files / symbols and fly the camera to each in turn, in their order. */
  const lightAndFly = (ids: string[]) => {
    stopFlights();
    if (!scene) { setLit([]); return; }
    setLit(flyThroughIds(scene, ids));
    const r = renderer.current;
    if (!r) return;
    flightPlan(scene, r.viewport, r.camera, ids).forEach((stop, i) => {
      flights.current.push(setTimeout(() => r.flyTo(stop.camera), i * (FLIGHT_MS + DWELL_MS)));
    });
  };
  const onAnswer = (a: AtlasAsk) => { if (a.evidence === 'cited') lightAndFly(a.citations); else { stopFlights(); setLit([]); } };
  const onConcept = (c: MeaningConcept) => lightAndFly(c.links);

  const results = useMemo(() => (payload ? searchMap(payload, query) : []), [payload, query]);
  /** Select an item and fly the camera to it (a search result, a citation). */
  const goTo = (id: string) => {
    setSelected(id);
    const r = renderer.current;
    if (!r || !scene) return;
    stopFlights();
    const to = flightTarget(scene, r.viewport, r.camera, id);
    if (to) r.flyTo(to);
  };
  const choose = (res: SearchResult) => goTo(res.id);
  const ranked = useMemo(() => (payload ? lens.ranked(payload) : []), [lens, payload]);

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3 flex-wrap">
        <SectionTitle>Atlas</SectionTitle>
        <select
          aria-label="Map"
          className="glass-input rounded-[10px] bg-gl-code border border-white/[0.1] px-3 h-9 text-[13px] text-gray-100 font-mono max-w-[420px]"
          value={mapId ?? ''}
          onChange={(e) => { if (e.target.value) { setMapId(e.target.value); window.location.hash = `#atlas/${encodeURIComponent(e.target.value)}`; } }}
        >
          <option value="">Choose a map…</option>
          {ready.map((m) => (
            <option key={m.id} value={m.id}>{m.source.kind === 'git' ? m.source.gitUrl : m.source.path}</option>
          ))}
        </select>
        <select
          aria-label="Lens"
          className="glass-input rounded-[10px] bg-gl-code border border-white/[0.1] px-3 h-9 text-[13px] text-gray-100"
          value={lensId}
          onChange={(e) => setLensId(e.target.value)}
        >
          {LENSES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
        </select>
        <input
          type="search"
          aria-label="Search the map"
          placeholder="Search files and symbols…"
          className="glass-input rounded-[10px] bg-gl-code border border-white/[0.1] px-3 h-9 text-[13px] text-gray-100 placeholder:text-gray-500 w-64"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label className="flex items-center gap-2 text-[13px] text-gray-300 select-none">
          <input type="checkbox" checked={cycles} onChange={(e) => setCycles(e.target.checked)} className="accent-neon-500" />
          Cycles
        </label>
        {loadId && payload && (
          <button type="button" className={BTN_GHOST} onClick={explain} disabled={explainBusy || run?.status === 'running'} title="Estimate, then write plain-language summaries with a read-only cartridge">
            Explain…
          </button>
        )}
        {!!meaning?.stale && (
          <span data-testid="atlas-stale" className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-amber-200 bg-amber-400/10 border border-amber-300/30" title="Summaries whose code changed since they were written. Explain again to update them.">
            {meaning.stale} stale
          </span>
        )}
      </div>
      {run && (
        <div data-testid="atlas-run" className="text-[13px] text-gray-300">
          {run.status === 'running' ? `Explaining… ${run.itemsDone} of ${run.itemsTotal} items` : run.message}
        </div>
      )}
      {estimate && <ExplainDialog estimate={estimate} busy={explainBusy} onCancel={cancelExplain} onConfirm={confirmExplain} />}
      <ErrorNote error={error} />
      {maps && !ready.length && (
        <div className="rounded-[18px] bg-gl-surface border border-white/[0.08] p-4 flex flex-wrap items-center gap-3 text-[14px] text-gray-300">
          <span>No maps yet. Map a codebase on the Maps screen, then open it here.</span>
          <button type="button" onClick={onOpenMaps} className={BTN_GHOST}>Go to Maps</button>
        </div>
      )}
      {notFound && ready.length > 0 && (
        <div className="rounded-[18px] bg-gl-surface border border-white/[0.08] p-4 text-[14px] text-gray-300">
          Map not found. It may have been removed; choose another map above.
        </div>
      )}
      {chosen && chosen.status !== 'ready' && (
        <div className="rounded-[18px] bg-gl-surface border border-white/[0.08] p-4 text-[14px] text-gray-300">
          This map is not ready ({chosen.status}). Its starmap opens once mapping has finished.
        </div>
      )}
      {loadId && !payload && !error && (
        <div role="status" className="text-[13px] text-gray-400">Loading the starmap…</div>
      )}
      <div className="grid gap-4 grid-cols-1 lg:grid-cols-[minmax(0,1fr)_280px]">
      <div
        ref={box}
        className="relative rounded-[18px] overflow-hidden border border-white/[0.08] bg-ink"
        style={{ height: 'calc(100vh - 190px)', minHeight: 420 }}
      >
        <canvas ref={canvas} data-testid="atlas-canvas" className="absolute inset-0 w-full h-full touch-none" />
        <canvas ref={overlay} aria-hidden="true" className="absolute inset-0 w-full h-full pointer-events-none" />
        {noWebGl && (
          <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-[14px] text-gray-300">
            This browser cannot draw the starmap (WebGL2 is unavailable). The map list and search still work.
          </div>
        )}
      </div>
      <aside className="space-y-3 min-w-0" aria-label="Legend and ranking">
        {loadId && payload && (
          <div className="rounded-[18px] bg-gl-surface border border-white/[0.08] p-3 space-y-3">
            <div role="tablist" aria-label="Meaning" className="flex gap-1">
              {(['ask', 'concepts'] as const).map((t) => (
                <button
                  key={t} type="button" role="tab" aria-selected={sideTab === t} onClick={() => setSideTab(t)}
                  className={`px-3 h-8 rounded-[8px] text-[13px] font-semibold ${sideTab === t ? 'bg-white/[0.08] text-gray-100' : 'text-gray-400 hover:text-gray-200'}`}
                >
                  {t === 'ask' ? 'Ask' : `Concepts${meaning?.concepts.length ? ` · ${meaning.concepts.length}` : ''}`}
                </button>
              ))}
            </div>
            {/* Both stay mounted: switching tabs never loses the latest answer. */}
            <div role="tabpanel" aria-label="Ask" hidden={sideTab !== 'ask'}>
              <AskBox mapId={loadId} onAnswer={onAnswer} onCite={goTo} />
            </div>
            <div role="tabpanel" aria-label="Concepts" hidden={sideTab !== 'concepts'}>
              <ConceptsTab concepts={meaning?.concepts ?? []} onPick={onConcept} />
            </div>
          </div>
        )}
        {query.trim() && (
          <div className="rounded-[18px] bg-gl-surface border border-white/[0.08] p-3">
            <div className="text-[12px] uppercase tracking-wide text-gray-500 mb-1.5">{results.length} match{results.length === 1 ? '' : 'es'}</div>
            <ul data-testid="atlas-search-results" className="space-y-0.5 max-h-72 overflow-auto">
              {results.map((res) => (
                <li key={res.id}>
                  <button type="button" data-id={res.id} onClick={() => choose(res)} className="w-full text-left text-[13px] hover:text-neon-200 text-gray-200">
                    <span className="font-mono break-all">{res.label}</span>
                    {res.kind === 'symbol' && <span className="block text-[11px] font-mono text-gray-500 break-all">{res.file}</span>}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {scene && <AtlasInspector scene={scene} selected={selected} meaning={meaning} onSelect={setSelected} onClose={() => setSelected(null)} />}
        <Legend lens={lens} payload={payload} />
        {ranked.length > 0 && (
          <div className="rounded-[18px] bg-gl-surface border border-white/[0.08] p-4">
            <div className="text-[12px] uppercase tracking-wide text-gray-500 mb-2">Top {ranked.length}</div>
            <ol data-testid="atlas-ranked" className="space-y-1">
              {ranked.map((r) => (
                <li key={r.id} data-id={r.id} className="flex items-baseline justify-between gap-2 text-[13px]">
                  <span className="font-mono text-gray-200 truncate" title={r.id}>{r.id}</span>
                  <span className="font-mono text-gray-400 shrink-0">{lens.format(r.value)}</span>
                </li>
              ))}
            </ol>
          </div>
        )}
      </aside>
      </div>
    </div>
  );
}

/** What the current lens's colours mean: its scale (or its own entries) and one line of explanation. */
export function Legend({ lens, payload }: { lens: Lens; payload: StarmapPayload | null }) {
  const entries = useMemo(() => (payload && lens.legend ? lens.legend(payload) : []), [lens, payload]);
  return (
    <div data-testid="atlas-legend" className="rounded-[18px] bg-gl-surface border border-white/[0.08] p-4 space-y-2">
      <div className="font-display text-[15px] text-gray-100">{lens.label}</div>
      {lens.kind === 'ordered' && (
        <div>
          <div className="h-2.5 rounded-full" style={{ background: `linear-gradient(to right, ${lens.scale.join(', ')})` }} />
          <div className="flex justify-between text-[11px] text-gray-500 mt-1"><span>low</span><span>high</span></div>
        </div>
      )}
      {entries.length > 0 && (
        <ul className="space-y-1">
          {entries.map(({ label, colour }) => (
            <li key={label} className="flex items-center gap-2 text-[12px] text-gray-300">
              <span className="inline-block w-2.5 h-2.5 rounded-full shrink-0" style={{ background: colour }} />
              <span className="font-mono truncate">{label}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="text-[12px] text-gray-400">{lens.explain}</p>
    </div>
  );
}
