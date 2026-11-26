/**
 * HOW EACH KIND OF SOURCE IS MAPPED — one handler per AtlasSource kind:
 *   prepare      what the job maps (a folder, a fresh clone, a runner's records), run INSIDE the job
 *   fingerprint  the source's current state key, to compare with the row on open; null = cannot tell
 *                (then the map is answered from its row)
 *   remove       what Remove deletes besides the atlas file and the row
 */
import fs from 'fs';
import path from 'path';
import type { JobInput } from './jobs.js';
import { repoFingerprint } from './jobs.js';
import { ensureClone, removeClone } from './clone.js';
import { collectFromMachine, machineFingerprint } from './machine.js';
import { cloneDirFor } from './paths.js';
import { updateMap, type AtlasMap, type AtlasSource } from './store.js';

export interface SourceHandler {
  prepare(map: AtlasMap): Promise<JobInput>;
  fingerprint(map: AtlasMap): Promise<string | null>;
  remove(map: AtlasMap): Promise<void>;
}

const pathOf = (map: AtlasMap) => (map.source as Extract<AtlasSource, { kind: 'path' }>).path;
const urlOf = (map: AtlasMap) => (map.source as Extract<AtlasSource, { kind: 'git' }>).gitUrl;
const cloneOf = (map: AtlasMap) => map.clonePath || cloneDirFor(map.id);
const onMachine = (map: AtlasMap) => map.source as Extract<AtlasSource, { kind: 'machine' }>;

/** Where a map's code is on THIS machine — a folder, or a git URL's clone; null for another machine's repo. */
export function localRepoOf(map: AtlasMap): string | null {
  if (map.source.kind === 'path') return pathOf(map);
  if (map.source.kind === 'git') return cloneOf(map);
  return null;
}

export const SOURCE_HANDLERS: Record<AtlasSource['kind'], SourceHandler> = {
  path: {
    prepare: async (map) => ({ repoPath: pathOf(map) }),
    fingerprint: (map) => repoFingerprint(pathOf(map)),
    remove: async () => {}, // the folder is the person's: never touched
  },
  // A git URL is mapped from its scratch clone. Map and Refresh fetch (ensureClone); opening compares
  // the clone's own state and never goes to the network — a remote's new commits arrive with Refresh.
  git: {
    prepare: async (map) => {
      const dir = cloneOf(map);
      await ensureClone(urlOf(map), dir);
      updateMap(map.id, { clonePath: dir });
      return { repoPath: dir };
    },
    fingerprint: async (map) => (fs.existsSync(path.join(cloneOf(map), '.git')) ? repoFingerprint(cloneOf(map)) : ''),
    remove: async (map) => removeClone(cloneOf(map)),
  },
  // Another machine's repo is mapped by that machine's runner; only records come back (machine.ts).
  machine: {
    prepare: (map) => collectFromMachine(onMachine(map).machineId, onMachine(map).path),
    fingerprint: (map) => machineFingerprint(onMachine(map).machineId, onMachine(map).path),
    remove: async () => {}, // nothing is kept on the other machine
  },
};
