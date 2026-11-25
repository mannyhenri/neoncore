/**
 * "Map this repo" — on each repo in the Projects workspace (CodeAtlas 1, docs/codeatlas-map). Opens
 * the repo's folder map when it has one, otherwise maps it first, then shows it on the Maps screen
 * (through its #map/<id> link). Mapping never changes the repo.
 */
import { useState } from 'react';
import type { AtlasMap } from '@neoncore/client';
import { api } from '../lib/api';
import { mapHash } from '../lib/mapLink';

const same = (a: string, b: string) => a.replace(/\\/g, '/').replace(/\/+$/, '') === b.replace(/\\/g, '/').replace(/\/+$/, '');

/** This folder's map: a path map of the same folder (a machine or git-URL map is another source). */
export function folderMapOf(maps: AtlasMap[], repoPath: string): AtlasMap | undefined {
  return maps.find((m) => m.source.kind === 'path' && same(m.source.path, repoPath));
}

export function MapThisRepoButton({ repoPath }: { repoPath: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = async (e: React.MouseEvent) => {
    e.stopPropagation(); // the repo row around it has its own click
    setBusy(true); setError(null);
    try {
      const map = folderMapOf(await api.listMaps(), repoPath) ?? await api.createMap({ path: repoPath });
      window.location.hash = mapHash(map.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        onClick={(e) => void open(e)}
        disabled={busy}
        title={`Map ${repoPath}: what it contains, how it connects, and what its git history says`}
        className="h-7 px-2.5 rounded-[10px] text-[12px] font-semibold text-neon-400 hover:text-neon-200 hover:bg-neon-500/10 border border-neon-500/30 disabled:opacity-50"
      >
        {busy ? 'Mapping…' : 'Map this repo'}
      </button>
      {error && <span role="alert" className="text-[12px] text-red-200">{error}</span>}
    </span>
  );
}
