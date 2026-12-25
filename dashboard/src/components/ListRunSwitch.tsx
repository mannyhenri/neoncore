/**
 * RUN THE LIST — one switch for the project's whole feature list (server: lib/list-run.ts).
 *
 * On: NeonCore builds the features in list order, one at a time, across epics; each is marked done when
 * its checks and QA pass and the next starts. It stops and says why only when it needs the person.
 * The same run is shown in two places — the top of the project's feature list and the top of the
 * Roadmap above the epic cards. Turning it on asks for the cartridge once, like Start epic.
 *
 * Given `run` (the Roadmap already has the chart), it shows that; without it, it reads the chart itself.
 */
import { agentLabel } from '../lib/terminalAgents';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import type { Agent, ListRun } from '../types';
import { projectCandidates } from '../lib/goalPilot';

const btn = 'h-9 px-3 rounded-[9px] border text-[12px] font-semibold whitespace-nowrap disabled:opacity-40';

export function ListRunSwitch({ projectId, run: given, projectRepos: givenRepos, onChanged }: { projectId: string; run?: ListRun | null; projectRepos?: readonly string[]; onChanged?: () => void }) {
  const [fetched, setFetched] = useState<ListRun | null>(null);
  const [fetchedRepos, setFetchedRepos] = useState<readonly string[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [agentId, setAgentId] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const run = given ?? fetched;

  const load = useCallback(() => {
    if (given !== undefined && givenRepos !== undefined) return;
    api.getRoadmap(projectId).then((c) => { setFetched(c.listRun ?? null); setFetchedRepos(c.projectRepos ?? []); }).catch(() => setFetched(null));
  }, [projectId, given, givenRepos]);
  const repos = givenRepos ?? fetchedRepos;
  useEffect(() => { load(); }, [load]);
  useEffect(() => { let live = true; Promise.resolve().then(() => api.getAgents()).then((a) => live && setAgents(a)).catch(() => {}); return () => { live = false; }; }, []);
  // Only the project's own cartridges — the server refuses any other (lib/project-agents.ts).
  const candidates = useMemo(() => projectCandidates(agents, repos), [agents, repos]);
  useEffect(() => {
    const keep = run?.agentId && candidates.some((a) => a.id === run.agentId) ? run.agentId : '';
    if (!candidates.some((a) => a.id === agentId)) setAgentId(keep || candidates[0]?.id || '');
  }, [candidates, agentId, run?.agentId]);

  const on = !!run?.running;
  const act = async (fn: () => Promise<{ listRun?: ListRun }>) => {
    setBusy(true); setErr('');
    try { const c = await fn(); if (given === undefined) setFetched(c.listRun ?? null); onChanged?.(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  return (
    <div data-list-run={projectId} data-running={on || undefined}
      className="flex items-center gap-2 flex-wrap rounded-[14px] border border-white/[0.09] bg-[rgba(8,14,30,0.82)] px-4 py-2.5">
      <span className="font-display text-[12px] font-bold tracking-[0.16em] uppercase text-gray-400 mr-1">Run the list</span>
      {!on && (
        <select value={agentId} onChange={(e) => setAgentId(e.target.value)} aria-label="Cartridge that plans each feature"
          className="glass-input h-9 rounded-[9px] px-2 text-[12px] text-gray-300 max-w-[200px]">
          {candidates.length === 0 && <option value="">No cartridge of this project online</option>}
          {candidates.map((a) => <option key={a.id} value={a.id}>{agentLabel(a)}</option>)}
        </select>
      )}
      {on
        ? <button data-list-run-stop className={`${btn} border-amber-300/50 text-amber-100`} disabled={busy}
            title="Nothing more starts; the feature under way finishes"
            onClick={() => act(() => api.stopListRun(projectId))}>■ Switch off</button>
        : <button data-list-run-start className={`${btn} border-emerald-400/50 bg-emerald-500/10 text-emerald-200`} disabled={busy || !agentId}
            title="Every feature, one after another in list order, across epics; each is marked done when its checks and QA pass. It stops only when it needs you. A running epic of this project stops."
            onClick={() => act(() => api.startListRun(projectId, agentId))}>▶ Switch on</button>}
      {run?.note && <span data-list-run-note className={`text-[12px] min-w-0 ${on ? (run.note.startsWith('Paused') ? 'text-amber-200' : 'text-emerald-300') : 'text-gray-400'}`}>{run.note}</span>}
      {err && <span className="text-[12px] text-ember-300 basis-full">{err}</span>}
    </div>
  );
}
