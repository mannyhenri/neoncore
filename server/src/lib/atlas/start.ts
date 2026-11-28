/**
 * Start mapping (or re-mapping) a map — or join the job already running for it. One place, so the
 * routes and the impact service (lib/atlas/impact.ts) never map the same repo twice at once. A new map
 * may change which summaries are stale: the Atlas hears the new count. Nothing else runs.
 */
import { jobFor, startMapJob } from './jobs.js';
import { SOURCE_HANDLERS } from './sources.js';
import { announceMeaning } from './meaning.js';
import type { AtlasMap } from './store.js';

export function startMap(map: AtlasMap): Promise<AtlasMap> {
  const running = jobFor(map.id);
  if (running) return running;
  return startMapJob(map.id, () => SOURCE_HANDLERS[map.source.kind].prepare(map))
    .then((m) => { void announceMeaning(m.id).catch(() => undefined); return m; });
}
