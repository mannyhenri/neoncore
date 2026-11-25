/**
 * THE MAPS SCREEN (CodeAtlas 1, docs/codeatlas-map/plan.md) — map a codebase on demand and read what
 * the map says, as plain lists (the starmap is CodeAtlas 2).
 *   Add     a Folder on this Mac, a Machine's exposed repo (online machines only), or a Git URL
 *   Each    status, counts (files · symbols · connections), the commit it was built from, import
 *           cycles, top hotspots in order, hidden-coupling pairs, single-author files; Refresh, Remove
 *
 * Opening this screen opens its ready maps: the server re-maps any whose repo moved on (a new commit
 * or an uncommitted change) and answers the rest from their rows. Listing alone never maps, and
 * nothing maps in the background — a map that is mapping is polled until it is ready or failed.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AtlasMap, Machine } from '@neoncore/client';
import { api } from '../lib/api';
import { useSocket } from '../hooks/useSocket';
import { atlasHash, mapIdFromHash } from '../lib/mapLink';
import { SectionTitle, Eyebrow } from './SectionTitle';
import { BTN_GHOST, BTN_PRIMARY, CARD, ErrorNote, INPUT } from './qa/ui';

/** The ways to add a map, in order. Labels are what the screen shows. */
export const MAP_SOURCES = [
  { key: 'path', label: 'Folder' },
  { key: 'machine', label: 'Machine' },
  { key: 'git', label: 'Git URL' },
] as const;
type SourceKey = (typeof MAP_SOURCES)[number]['key'];

const BUSY = new Set(['queued', 'mapping']);
const TOP_HOTSPOTS = 10;

const STATUS: Record<string, { label: string; cls: string; dot: string }> = {
  queued: { label: 'Queued', cls: 'bg-white/[0.06] text-gray-300', dot: 'bg-gray-400' },
  mapping: { label: 'Mapping', cls: 'bg-neon-500/15 text-neon-200', dot: 'bg-neon-400 shadow-[0_0_8px_rgba(90,174,255,0.9)] animate-pulse' },
  ready: { label: 'Ready', cls: 'bg-emerald-500/15 text-emerald-200', dot: 'bg-emerald-400' },
  failed: { label: 'Failed', cls: 'bg-red-500/15 text-red-200', dot: 'bg-red-400' },
};

function StatusPill({ status }: { status: string }) {
  const s = STATUS[status] ?? { label: status, cls: 'bg-white/[0.06] text-gray-300', dot: 'bg-gray-400' };
  return (
    <span data-map-status={status} className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${s.cls}`}>
      <span className={`w-[7px] h-[7px] rounded-full ${s.dot}`} aria-hidden="true" />
      {s.label}
    </span>
  );
}

function sourceLabel(map: AtlasMap, machines: Machine[]): string {
  const s = map.source;
  if (s.kind === 'git') return s.gitUrl;
  if (s.kind === 'machine') return `${machines.find((m) => m.id === s.machineId)?.hostname ?? s.machineId} · ${s.path}`;
  return s.path;
}

const pct = (support: number) => (support <= 1 ? `${Math.round(support * 100)}%` : String(support));

function FileList({ title, empty, children, count }: { title: string; empty: string; count: number; children: React.ReactNode }) {
  return (
    <div className="min-w-0 space-y-2">
      <Eyebrow>{title}{count ? ` · ${count}` : ''}</Eyebrow>
      {count ? <ul className="space-y-1 text-[13px] font-mono text-gray-300 break-all">{children}</ul> : <p className="text-[13px] text-gray-500">{empty}</p>}
    </div>
  );
}

function MapCard({ map, machines, focused, removing, onRefresh, onRemove }: {
  map: AtlasMap; machines: Machine[]; focused: boolean; removing: boolean; onRefresh: () => void; onRemove: () => void;
}) {
  const busy = BUSY.has(map.status);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => { if (focused) ref.current?.scrollIntoView?.({ block: 'nearest' }); }, [focused]);
  return (
    <article ref={ref} data-map-id={map.id} data-focused={focused ? 'true' : 'false'} className={`${CARD} space-y-4 ${busy || focused ? 'panel-live' : ''}`}>
      <header className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="font-mono text-[14px] text-gray-100 break-all">{sourceLabel(map, machines)}</div>
          {map.builtFrom?.commit && <div className="font-mono text-[12px] text-gray-500">built from {map.builtFrom.commit.slice(0, 10)}</div>}
        </div>
        <StatusPill status={map.status} />
        {map.status === 'ready' && <a href={atlasHash(map.id)} className={`${BTN_GHOST} inline-flex items-center`}>Open in Atlas</a>}
        <button type="button" className={BTN_GHOST} onClick={onRefresh} disabled={busy}>Refresh</button>
        <button type="button" className="h-10 px-3.5 rounded-[10px] text-[13px] font-semibold border border-red-400/45 text-red-200 hover:bg-red-500/10 disabled:opacity-50" onClick={onRemove} disabled={removing}>{removing ? 'Removing…' : 'Remove'}</button>
      </header>

      {map.status === 'failed' && map.error && <p className="text-[13px] text-red-200 break-words">{map.error}</p>}
      {(map.warnings?.length ?? 0) > 0 && (
        <ul data-map-warnings className="space-y-1 rounded-[12px] border border-ember-500/40 bg-ember-500/[0.08] px-3 py-2 text-[13px] text-ember-300">
          {map.warnings!.map((w) => <li key={w} className="break-words">{w}</li>)}
        </ul>
      )}
      {busy && <p className="text-[13px] text-gray-400">Mapping — only what changed since the last map is read again.</p>}

      {map.summary && (
        <div className="grid grid-cols-3 gap-3">
          {([['files', map.summary.files], ['symbols', map.summary.symbols], ['connections', map.summary.connections]] as const).map(([label, n]) => (
            <div key={label} className="rounded-[12px] bg-gl-code border border-white/[0.06] px-3 py-2">
              <div className="font-display text-2xl text-gray-100">{n}</div>
              <div className="text-[12px] text-gray-400">{label}</div>
            </div>
          ))}
        </div>
      )}

      {map.summary && (
        <div className="grid gap-4 sm:grid-cols-2">
          <FileList title="Import cycles" empty="No cycles." count={map.cycles?.length ?? 0}>
            {(map.cycles ?? []).map((c) => <li key={c.join('|')}>{c.join(' ↔ ')}</li>)}
          </FileList>
          <FileList title="Hotspots" empty="No hotspots." count={Math.min(TOP_HOTSPOTS, map.hotspots?.length ?? 0)}>
            {(map.hotspots ?? []).slice(0, TOP_HOTSPOTS).map((h) => (
              <li key={h.file} className="flex justify-between gap-3"><span>{h.file}</span><span className="text-gray-500 shrink-0">{Math.round(h.score * 10) / 10}</span></li>
            ))}
          </FileList>
          <FileList title="Hidden coupling" empty="No hidden coupling." count={map.hiddenCoupling?.length ?? 0}>
            {(map.hiddenCoupling ?? []).map((p) => (
              <li key={`${p.a}|${p.b}`} className="flex justify-between gap-3"><span>{p.a} ↔ {p.b}</span><span className="text-gray-500 shrink-0">{pct(p.support)}</span></li>
            ))}
          </FileList>
          <FileList title="Single-author files" empty="No single-author files." count={map.singleAuthor?.length ?? 0}>
            {(map.singleAuthor ?? []).map((f) => <li key={f}>{f}</li>)}
          </FileList>
        </div>
      )}
    </article>
  );
}

function AddMap({ machines, onAdded }: { machines: Machine[]; onAdded: (m: AtlasMap) => void }) {
  const [kind, setKind] = useState<SourceKey>('path');
  const [folder, setFolder] = useState('');
  const [gitUrl, setGitUrl] = useState('');
  const online = useMemo(() => machines.filter((m) => m.status === 'online'), [machines]);
  const [machineId, setMachineId] = useState('');
  const machine = online.find((m) => m.id === machineId) ?? online[0];
  const [repo, setRepo] = useState('');
  const repoPath = machine?.repos.some((r) => r.path === repo) ? repo : machine?.repos[0]?.path ?? '';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const source = kind === 'path' ? { path: folder.trim() } : kind === 'git' ? { gitUrl: gitUrl.trim() } : { machineId: machine?.id ?? '', path: repoPath };
      onAdded(await api.createMap(source));
      if (kind === 'path') setFolder(''); else if (kind === 'git') setGitUrl('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className={`${CARD} space-y-3`}>
      <div role="group" aria-label="What to map" className="inline-flex p-1 rounded-xl bg-gl-surface/70 border border-white/[0.08]">
        {MAP_SOURCES.map((s) => (
          <button
            key={s.key}
            type="button"
            onClick={() => setKind(s.key)}
            aria-pressed={kind === s.key}
            className={`h-9 px-3.5 rounded-[10px] text-[13px] font-semibold ${kind === s.key ? 'bg-neon-500/20 text-neon-50 shadow-[inset_0_0_0_1px_rgba(90,174,255,0.6)]' : 'text-gray-400 hover:text-gray-100'}`}
          >
            {s.label}
          </button>
        ))}
      </div>

      {kind === 'path' && (
        <label className="block space-y-1">
          <span className="text-[12px] text-gray-400">Folder path</span>
          <input className={`${INPUT} font-mono`} value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="/Users/you/code/project" />
        </label>
      )}
      {kind === 'git' && (
        <label className="block space-y-1">
          <span className="text-[12px] text-gray-400">Git URL</span>
          <input className={`${INPUT} font-mono`} value={gitUrl} onChange={(e) => setGitUrl(e.target.value)} placeholder="git@github.com:you/project.git" />
        </label>
      )}
      {kind === 'machine' && (online.length ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1">
            <span className="text-[12px] text-gray-400">On machine</span>
            <select className={INPUT} value={machine?.id ?? ''} onChange={(e) => { setMachineId(e.target.value); setRepo(''); }}>
              {online.map((m) => <option key={m.id} value={m.id}>{m.hostname}</option>)}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-[12px] text-gray-400">Repo</span>
            <select className={`${INPUT} font-mono`} value={repoPath} onChange={(e) => setRepo(e.target.value)}>
              {(machine?.repos ?? []).map((r) => <option key={r.path} value={r.path}>{r.name || r.path}</option>)}
            </select>
          </label>
        </div>
      ) : <p className="text-[13px] text-gray-400">No machine is online. Start the NeonCore runner on one to map its exposed repos.</p>)}

      <div className="flex items-center gap-3">
        <button type="submit" className={BTN_PRIMARY} disabled={busy || (kind === 'machine' && !repoPath)}>Map it</button>
        <span className="text-[12px] text-gray-500">Mapping reads the code and its git history. It never changes the repo.</span>
      </div>
      <ErrorNote error={error} />
    </form>
  );
}

export function MapsPanel({ openId, pollMs = 15_000 }: { openId?: string; pollMs?: number } = {}) {
  const [maps, setMaps] = useState<AtlasMap[] | undefined>(undefined);
  // The map a #map/<id> link names ("Map this repo"), followed while the screen is open too.
  const [linked, setLinked] = useState(() => (typeof window !== 'undefined' ? mapIdFromHash(window.location.hash) : null));
  useEffect(() => {
    const onHash = () => setLinked(mapIdFromHash(window.location.hash));
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const focusId = openId ?? linked;
  const [machines, setMachines] = useState<Machine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Set<string>>(new Set());

  const put = useCallback((m: AtlasMap) => setMaps((all) => {
    const list = all ?? [];
    return list.some((x) => x.id === m.id) ? list.map((x) => (x.id === m.id ? m : x)) : [m, ...list];
  }), []);

  // Map changes are pushed (atlas_map_updated), like the QA and Triage sections; polling below is only
  // the fallback for a dropped socket.
  useSocket({
    onAtlasMapUpdated: useCallback((d: { id: string; removed?: boolean } & Record<string, unknown>) => {
      if (d.removed) setMaps((all) => (all ?? []).filter((x) => x.id !== d.id));
      else put(d as unknown as AtlasMap);
    }, [put]),
  });

  // Load, then open every ready map (the server re-maps those whose repo moved on).
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const listed = await api.listMaps();
        if (!live) return;
        setMaps(listed);
        for (const m of listed.filter((x) => x.status === 'ready')) {
          api.getMap(m.id).then((opened) => { if (live) put(opened); }, () => { /* keep the listed row */ });
        }
      } catch (err) {
        if (live) { setMaps([]); setError((err as Error).message); }
      }
    })();
    api.getMachines().then((ms) => { if (live) setMachines(ms); }, () => { /* machines are optional */ });
    return () => { live = false; };
  }, [put]);

  // Fallback: while any map is queued or mapping, ask again now and then until it is ready or failed.
  const busyIds = (maps ?? []).filter((m) => BUSY.has(m.status)).map((m) => m.id).join(',');
  useEffect(() => {
    if (!busyIds) return;
    const t = setTimeout(() => {
      for (const id of busyIds.split(',')) api.getMap(id).then(put, () => { /* try again next round */ });
    }, pollMs);
    return () => clearTimeout(t);
  }, [busyIds, maps, pollMs, put]);

  const refresh = async (m: AtlasMap) => {
    setError(null);
    try { put(await api.refreshMap(m.id)); } catch (err) { setError((err as Error).message); }
  };
  const remove = async (m: AtlasMap) => {
    const extra = m.source.kind === 'git' ? ' and its scratch clone' : '';
    if (!confirm(`Remove the map of ${sourceLabel(m, machines)}? Its atlas${extra} will be deleted. The repo itself is not touched.`)) return;
    setError(null);
    setRemoving((ids) => new Set(ids).add(m.id));
    try {
      await api.removeMap(m.id);
      setMaps((all) => (all ?? []).filter((x) => x.id !== m.id));
    } catch (err) { setError((err as Error).message); } finally {
      setRemoving((ids) => { const next = new Set(ids); next.delete(m.id); return next; });
    }
  };

  return (
    <div className="space-y-4 max-w-5xl">
      <SectionTitle count={maps?.length}>Maps</SectionTitle>
      <AddMap machines={machines} onAdded={put} />
      <ErrorNote error={error} />
      {maps === undefined ? (
        <p className="text-[13px] text-gray-400">Loading maps…</p>
      ) : maps.length === 0 ? (
        <div className={`${CARD} text-[14px] text-gray-400`}>No maps yet. Map a folder, a machine's repo or a git URL above.</div>
      ) : (
        maps.map((m) => <MapCard key={m.id} map={m} machines={machines} focused={m.id === focusId} removing={removing.has(m.id)} onRefresh={() => void refresh(m)} onRemove={() => void remove(m)} />)
      )}
    </div>
  );
}
