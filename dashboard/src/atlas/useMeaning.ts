/**
 * The open map's meaning in the Atlas (docs/codeatlas-meaning/plan.md; review P2: out of AtlasPanel):
 * its summaries, concepts and stale count; the Explain estimate on show and its cancel / confirm;
 * the run in progress, followed until it ends — by the socket push (onMeaningUpdated) with a poll
 * as backstop, and picked up after a reload from GET /meaning's `run`.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MeaningEstimate, MeaningRun, MeaningState } from '@neoncore/client';
import { api } from '../lib/api';

/** How often a run in progress is re-read when no socket push arrives (ms). */
export const RUN_POLL_MS = 3000;

/**
 * A meaning reply only when it has the shape the Atlas reads; anything else (an older server, a proxy
 * page, a stub) means "no meaning to show" — never a crash of the whole Atlas.
 */
export const asMeaning = (m: unknown): MeaningState | null => {
  const x = m as Partial<MeaningState> | null;
  return x && typeof x === 'object' && Array.isArray(x.summaries) && Array.isArray(x.concepts) && typeof x.stale === 'number' ? (x as MeaningState) : null;
};

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function useMeaning(loadId: string | null, setError: (e: string | null) => void) {
  const [meaning, setMeaning] = useState<MeaningState | null>(null);
  const [estimate, setEstimate] = useState<MeaningEstimate | null>(null);
  const [explainBusy, setExplainBusy] = useState(false);
  const [run, setRun] = useState<MeaningRun | null>(null);
  const loadIdRef = useRef<string | null>(loadId);
  loadIdRef.current = loadId;
  const estimateRef = useRef<MeaningEstimate | null>(null);
  estimateRef.current = estimate;

  const reload = useCallback((id: string) => {
    api.getMeaning(id).then((m) => {
      if (loadIdRef.current !== id) return;
      const ok = asMeaning(m);
      setMeaning(ok);
      // A run already going (after a reload, or started elsewhere): show its progress.
      if (ok?.run?.status === 'running') setRun((cur) => cur ?? ok.run!);
    }, () => { /* the map has no meaning to show */ });
  }, []);

  useEffect(() => {
    // An estimate still on show belongs to the map being left: cancel it, so it can never run.
    const shown = estimateRef.current;
    if (shown) api.cancelMeaningEstimate(shown.mapId, shown.id).catch(() => { /* harmless */ });
    setMeaning(null); setEstimate(null); setRun(null);
    if (loadId) reload(loadId);
  }, [loadId, reload]);

  // A run in progress: follow it until it ends (the socket push is the fast path; this is the backstop).
  useEffect(() => {
    if (!loadId || !run || run.status !== 'running') return;
    const t = setInterval(() => {
      api.getMeaningRun(loadId, run.id).then((r) => { setRun(r); if (r.status !== 'running') reload(loadId); }, () => { /* keep the last state */ });
    }, RUN_POLL_MS);
    return () => clearInterval(t);
  }, [loadId, run, reload]);

  /** atlas_meaning_updated: a run ended, or the map was re-mapped — its summaries and stale count may have changed. */
  const onMeaningUpdated = useCallback((d: { mapId: string } & Record<string, unknown>) => {
    if (d.mapId !== loadIdRef.current) return;
    if (d.run) setRun(d.run as MeaningRun);
    reload(d.mapId);
  }, [reload]);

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

  return { meaning, estimate, explainBusy, run, explain, cancelExplain, confirmExplain, onMeaningUpdated };
}
