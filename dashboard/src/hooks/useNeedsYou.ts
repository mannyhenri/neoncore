import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import type { NeedsYouItem } from '../types';

/**
 * Everything waiting on the person, read from the server's STATE (GET /needs-you) — so it is here
 * after a reload, when the dashboard was closed while it happened, and however many routine
 * notices came after it. Re-read every 15 s and whenever a notification arrives (`bump`).
 * dismiss(key) clears one item: gone at once here, and on the server while the same thing waits.
 */
export function useNeedsYou(bump: unknown, intervalMs = 15_000): { items: NeedsYouItem[]; dismiss: (key: string) => void } {
  const [items, setItems] = useState<NeedsYouItem[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => { api.getNeedsYou().then((list) => { if (alive) setItems(list); }).catch(() => { /* keep the last list */ }); };
    load();
    const t = setInterval(load, intervalMs);
    return () => { alive = false; clearInterval(t); };
  }, [bump, intervalMs]);
  const dismiss = useCallback((key: string) => {
    setItems((list) => list.filter((i) => i.key !== key));
    // Already gone on the server (it was resolved meanwhile) is fine: the next read agrees.
    api.dismissNeedsYou(key).catch(() => { /* the next read restores it if the server kept it */ });
  }, []);
  return { items, dismiss };
}
