/**
 * THE GOALS DECK'S FURNITURE — what every Goals screen stands on: the captain at full size, the
 * bar across the top, the console, and the strip of gauges under it. The same parts as the
 * Projects bridge (App.tsx, index.css ".projects-stage"), so the two decks read as one ship.
 */
import { useState } from 'react';
import type { ReactNode } from 'react';
import type { Agent } from '../../types';
import { BRIDGE } from '../../world/bridge/art';
import { CAPTAIN_FPS } from '../../world/bridge/captainState';
import type { GoalsCaptainAnim } from './goalsModel';

export const primaryBtn = 'h-10 px-4 btn-primary rounded-[10px] text-[13px] font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
export const quietBtn = 'h-10 px-4 btn-ghost rounded-[10px] text-[13px] font-semibold text-gray-200 transition-colors disabled:opacity-40';
export const smallBtn = 'h-8 px-3 btn-ghost rounded-[10px] text-[12px] font-semibold text-gray-300 transition-colors disabled:opacity-40';
export const label = 'text-[11px] uppercase tracking-[0.14em] text-gray-400 font-mono';
export const card = 'rounded-[8px] border border-[rgba(124,196,255,0.24)] bg-[rgba(3,8,18,0.72)] p-4';

export const errText = (e: unknown): string => {
  const m = e instanceof Error ? e.message : 'That did not work';
  // A server from before Goals existed answers "Not Found": say what to do about it.
  return /not found|cannot (get|post|put)/i.test(m) ? 'This server does not have Goals yet. Rebuild and restart it, then reload this page.' : m;
};

/** The captain on the Goals deck: the drawn sheet of the Projects bridge, one cycle per state. */
export function GoalsCaptain({ anim, line, plate, height = 236 }: { anim: GoalsCaptainAnim; line: string; plate?: string; height?: number }) {
  const sheet = BRIDGE.captain;
  return (
    <div className="bridge-captain" data-captain-state={anim} data-alert={anim === 'worry' || undefined} data-goals-captain>
      {sheet && sheet.rows[anim] && (() => {
        const { row, frames } = sheet.rows[anim];
        const width = (height * sheet.frameW) / sheet.frameH;
        const cols = Math.max(...Object.values(sheet.rows).map((r) => r.frames));
        const rows = Object.keys(sheet.rows).length;
        return (
          <div aria-hidden="true" className="overflow-hidden mx-auto" style={{ width, height }}>
            <div key={anim} className="world-strip" style={{
              width: width * frames, height, backgroundImage: `url(${sheet.src})`, backgroundRepeat: 'no-repeat',
              backgroundSize: `${width * cols}px ${height * rows}px`, backgroundPosition: `0 ${-row * height}px`,
              animationDuration: `${frames / CAPTAIN_FPS[anim]}s`, animationTimingFunction: `steps(${frames})`,
            }} />
          </div>
        );
      })()}
      {plate && (
        <div data-goals-plate className="inline-flex items-center rounded-[9px] border border-[rgba(245,197,66,0.55)] bg-[rgba(24,16,4,0.88)] shadow-[0_0_12px_rgba(245,197,66,0.25)] px-3 py-1">
          <span className="font-display font-bold tracking-[0.14em] uppercase text-[#FFE39A] text-[12px]">{plate}</span>
        </div>
      )}
      <div className="bridge-readout" role="status">{line}</div>
    </div>
  );
}

export interface GaugeSpec { name: string; label: string; value: string; fill: number; tone?: 'amber' }

/** One gauge of the strip: the same bars as the Projects bridge. `fill` is a measured share, 0..1. */
export function GoalGauge({ name, label: text, value, fill, tone }: GaugeSpec) {
  const on = Math.round(Math.min(1, Math.max(0, Number.isFinite(fill) ? fill : 0)) * 8);
  return (
    <div data-gauge={name} data-tone={tone} className="bridge-gauge">
      <div className="min-w-0">
        <div className="bridge-gauge-label">{text}</div>
        <div className="bridge-gauge-value truncate" data-gauge-value>{value}</div>
      </div>
      <div className="bridge-bars" aria-hidden="true">
        {Array.from({ length: 8 }, (_, i) => <span key={i} data-on={i < on || undefined} style={{ height: `${30 + i * 10}%` }} />)}
      </div>
    </div>
  );
}

/** A screen of the Goals deck: captain, bar, console, gauges. */
export function GoalsStage({ screen, captain, bar, gauges, children }: {
  screen: string; captain: { anim: GoalsCaptainAnim; line: string; plate?: string }; bar: ReactNode; gauges?: GaugeSpec[]; children: ReactNode;
}) {
  return (
    <>
      <div className="projects-stage" data-goals-stage={screen}>
        <div className="stage-captain"><GoalsCaptain {...captain} /></div>
        <div className="bridge-panel projects-bar flex items-center gap-3 flex-wrap" data-goals-bar>{bar}</div>
        <div className="bridge-panel bridge-console"><div data-stage-head="1" className="space-y-5">{children}</div></div>
      </div>
      {gauges && gauges.length > 0 && <div className="bridge-gauges" data-goals-gauges>{gauges.map((g) => <GoalGauge key={g.name} {...g} />)}</div>}
    </>
  );
}

/** A row of cells, lit from the left: `lit` of `cells`. Never lit for anything that was not measured or counted. */
export function Cells({ lit, cells = 12, tone = 'cyan', label: text }: { lit: number; cells?: number; tone?: 'cyan' | 'amber' | 'green'; label: string }) {
  const colour = tone === 'amber' ? '#F5A524' : tone === 'green' ? '#34D36B' : '#2EE6D6';
  return (
    <div role="img" aria-label={text} title={text} data-cells data-lit={lit} className="flex gap-[3px]">
      {Array.from({ length: cells }, (_, i) => (
        <span key={i} data-on={i < lit || undefined} className="h-[10px] flex-1 min-w-[5px] max-w-[18px] rounded-[1px]"
          style={i < lit ? { background: colour, boxShadow: `0 0 6px ${colour}99` } : { background: 'rgba(124,196,255,0.16)' }} />
      ))}
    </div>
  );
}

/** Which cartridge does the thinking: the captain for a briefing, the scout for research. */
/**
 * Which cartridge takes a request. Nobody is picked for the room: an empty `value` shows "Choose a
 * cartridge" and the caller sends nothing until one is chosen (it used to be the first on the list).
 */
export function CartridgePicker({ agents, value, onChange, role = 'Captain' }: { agents: Agent[]; value: string; onChange: (id: string) => void; role?: string }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={`${role} (cartridge)`}
      data-unpicked={agents.length > 0 && !value || undefined}
      className={`glass-input rounded-[10px] h-10 px-2 text-[13px] max-w-[240px] ${agents.length > 0 && !value ? 'text-[#FFE39A] border-[#FFC14D]/60' : 'text-gray-300'}`}>
      {agents.length === 0 && <option value="">No cartridge online</option>}
      {agents.length > 0 && !value && <option value="">Choose a cartridge…</option>}
      {agents.map((a) => <option key={a.id} value={a.id}>{a.repoName || a.name} · {a.agentType}{a.status === 'working' ? ' (busy, will queue)' : ''}</option>)}
    </select>
  );
}

/**
 * A request that is out with a cartridge: who has it, what that cartridge is doing, and a way to
 * hand the same request to another one. A cartridge that is busy, or that will not take the work,
 * no longer holds the request until somebody cancels it.
 */
export function SendElsewhere({ agents, current, role = 'Captain', busy, onSend, again = false }: {
  agents: Agent[]; current: string; role?: string; busy: boolean; onSend: (agentId: string) => void; again?: boolean;
}) {
  const holder = agents.find((a) => a.id === current);
  const [picked, setPicked] = useState('');
  const fallback = (again ? holder : agents.find((a) => a.id !== current && a.status !== 'working') ?? agents.find((a) => a.id !== current) ?? holder)?.id ?? agents[0]?.id ?? '';
  const value = picked && agents.some((a) => a.id === picked) ? picked : fallback;
  return (
    <div data-send-elsewhere className="flex items-center gap-2 flex-wrap text-[12px] text-gray-400">
      {!again && <span data-request-holder>With {holder ? `${holder.repoName || holder.name} (${holder.status === 'working' ? 'working' : holder.status})` : 'a cartridge that is no longer online'}.</span>}
      <CartridgePicker agents={agents} value={value} onChange={setPicked} role={role} />
      <button type="button" className={smallBtn} disabled={busy || !value} onClick={() => onSend(value)}>
        {value === current ? 'Send it again' : 'Send it to this cartridge instead'}
      </button>
    </div>
  );
}

/** A pill that waits on a person: ember, as everywhere else on the dashboard. */
export function NeedsPill({ children }: { children: ReactNode }) {
  return <span data-needs-you className="inline-flex items-center gap-1.5 rounded-[5px] border border-[rgba(245,165,36,0.7)] bg-[rgba(245,165,36,0.12)] px-2 py-1 text-[11px] font-mono uppercase tracking-[0.08em] text-[#FFC14D]"><span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-[#F5A524]" />{children}</span>;
}
