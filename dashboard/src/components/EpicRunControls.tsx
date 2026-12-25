/**
 * On each epic card (NeonCore 2.0 plan, §4):
 *   "Break into features" — a cartridge proposes the epic's features with criteria; the review waits
 *                           under "✦ Review the plan" on the Roadmap board.
 *   "Start epic" / "Stop" — its features run one after another, in roadmap order (server: lib/epic-run.ts).
 *   "Lightspeed"          — the same run with the person asked once: the criteria of the whole epic up
 *                           front, then every feature without stopping (server: lib/epic-lightspeed.ts).
 */
import { agentLabel } from '../lib/terminalAgents';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import type { Agent, RoadmapEpic } from '../types';
import { projectCandidates } from '../lib/goalPilot';

/** One fetch for every epic card on the chart (refreshed after 30 s); a failure is an empty list. */
let shared: { at: number; list: Promise<Agent[]> } | null = null;
function agentsOnce(): Promise<Agent[]> {
  if (!shared || Date.now() - shared.at > 30_000) {
    shared = { at: Date.now(), list: Promise.resolve().then(() => api.getAgents()).catch(() => { shared = null; return [] as Agent[]; }) };
  }
  return shared.list;
}

const btn = 'h-9 px-3 rounded-[9px] border text-[12px] font-semibold whitespace-nowrap disabled:opacity-40';

/** A feature's pipeline phase, in words, and the dot that marks it (Night Glass: emerald done, neon moving, amber waiting on you). */
const PHASE_WORD: Record<string, string> = {
  'not started': 'not started', scoping: 'scoping', clarifying: 'waiting for your answers', planning: 'planning',
  proposed: 'plan waiting for you', staffing: 'staffing', running: 'building', paused: 'stopped', completed: 'built', cancelled: 'cancelled',
};
const PHASE_DOT: Record<string, string> = {
  'not started': 'bg-gray-600', scoping: 'bg-neon-400', planning: 'bg-neon-400', staffing: 'bg-neon-400', running: 'bg-neon-400',
  clarifying: 'bg-amber-300', proposed: 'bg-amber-300', paused: 'bg-amber-300', completed: 'bg-emerald-400', cancelled: 'bg-gray-500',
};

export function EpicRunControls({ epic, onChanged, listRunning = false, projectRepos = [] }: { epic: RoadmapEpic; onChanged?: () => void; listRunning?: boolean; projectRepos?: readonly string[] }) {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [agentId, setAgentId] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  useEffect(() => { let live = true; agentsOnce().then((a) => live && setAgents(a)); return () => { live = false; }; }, []);
  // Only the project's own cartridges run its epics — the server refuses any other (lib/project-agents.ts).
  const candidates = useMemo(() => projectCandidates(agents, projectRepos), [agents, projectRepos]);
  useEffect(() => { if (!candidates.some((a) => a.id === agentId)) setAgentId(candidates[0]?.id ?? ''); }, [candidates, agentId]);
  const running = !!epic.run?.running;
  const left = epic.progress.total - epic.progress.done;

  const act = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true); setNote('');
    try { await fn(); setNote(done); onChanged?.(); } catch (e) { setNote(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return (
    <div data-epic-run={epic.id} className="flex items-center gap-1.5 flex-wrap">
      <select value={agentId} onChange={(e) => setAgentId(e.target.value)} aria-label={`Cartridge for ${epic.name}`}
        className="glass-input h-9 rounded-[9px] px-2 text-[12px] text-gray-300 max-w-[180px]">
        {candidates.length === 0 && <option value="">No cartridge of this project online</option>}
        {candidates.map((a) => <option key={a.id} value={a.id}>{agentLabel(a)}</option>)}
      </select>
      <button data-epic-breakdown className={`${btn} border-[#7C6CFF]/60 bg-[#7C6CFF]/15 text-violet-100`} disabled={busy || !agentId}
        title="A cartridge proposes this epic's features with acceptance criteria; you review them before anything is added"
        onClick={() => act(() => api.breakDownEpic(epic.id, agentId), 'Asked — the proposal waits under “✦ Review the plan” on the Roadmap board.')}>
        ✦ Break into features
      </button>
      {running
        ? <button data-epic-stop className={`${btn} border-amber-300/50 text-amber-100`} disabled={busy} onClick={() => act(() => api.stopEpic(epic.id), 'Stopped — the feature in progress finishes; no next one starts.')}>■ Stop epic</button>
        : <>
            <button data-epic-run-start className={`${btn} border-emerald-400/50 bg-emerald-500/10 text-emerald-200`} disabled={busy || !agentId || left === 0 || listRunning}
              title={listRunning ? "The list is running on this project — switch it off to start one epic" : "Its features run one after another, in roadmap order — each through its own pilot"}
              onClick={() => act(() => api.startEpic(epic.id, agentId), '')}>▶ Start epic</button>
            <button data-epic-lightspeed-start className={`${btn} border-[#7C6CFF]/60 bg-[#7C6CFF]/15 text-violet-100`} disabled={busy || !agentId || left === 0 || listRunning}
              title="The criteria for the whole epic are written and approved once; then every feature is built without stopping, and QA and the testers get the epic at the end"
              onClick={() => act(() => api.startEpicLightspeed(epic.id, agentId), '')}>» Lightspeed</button>
          </>}
      {(running || epic.run?.note) && <span data-epic-run-note className={`text-[12px] ${running ? 'text-emerald-300' : 'text-gray-400'}`}>{epic.run?.note}</span>}
      {note && <span className="text-[12px] text-gray-300 basis-full text-right">{note}</span>}
      {running && epic.runProgress && epic.runProgress.length > 0 && (
        <ol data-epic-run-progress className="basis-full mt-1 space-y-1">
          {epic.runProgress.map((f) => (
            <li key={f.id} data-epic-run-feature={f.id} className="flex items-baseline gap-2 text-[12px]">
              <span className={`shrink-0 w-2 h-2 rounded-full ${PHASE_DOT[f.phase] ?? 'bg-gray-500'}`} aria-hidden="true" />
              <span className="text-gray-200 truncate">{f.name}</span>
              <span className="text-gray-400 shrink-0">· {PHASE_WORD[f.phase] ?? f.phase}{f.stage ? ` — ${f.stage}` : ''}</span>
              {f.attention && <span className="text-amber-200 truncate">{f.attention}</span>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
