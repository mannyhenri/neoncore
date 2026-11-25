/**
 * HOW EACH KIND OF SOURCE IS MAPPED — one handler per AtlasSource kind:
 *   prepare      what the job maps (a folder, a fresh clone, a runner's records), run INSIDE the job
 *   fingerprint  the source's current state key, to compare with the row on open; null = cannot tell
 *                (then the map is answered from its row)
 *   remove       what Remove deletes besides the atlas file and the row
 */
import type { JobInput } from './jobs.js';
import { repoFingerprint } from './jobs.js';
import type { AtlasMap, AtlasSource } from './store.js';

export type Why = 'map' | 'refresh' | 'open';
export interface SourceHandler {
  prepare(map: AtlasMap, why: Why): Promise<JobInput>;
  fingerprint(map: AtlasMap): Promise<string | null>;
  remove(map: AtlasMap): Promise<void>;
}

const pathOf = (map: AtlasMap) => (map.source as Extract<AtlasSource, { kind: 'path' }>).path;

const notYet = (what: string): SourceHandler => ({
  prepare: async () => { throw new Error(`mapping ${what} is not available yet`); },
  fingerprint: async () => null,
  remove: async () => {},
});

export const SOURCE_HANDLERS: Record<AtlasSource['kind'], SourceHandler> = {
  path: {
    prepare: async (map) => ({ repoPath: pathOf(map) }),
    fingerprint: (map) => repoFingerprint(pathOf(map)),
    remove: async () => {}, // the folder is the person's: never touched
  },
  git: notYet('a git URL'),
  machine: notYet("another machine's repo"),
};
