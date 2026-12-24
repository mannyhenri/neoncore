import type { Agent } from '../types';

/**
 * The session a prompt should name, or undefined to let the server use the cartridge's primary
 * session. A choice only counts while that session is still live and the cartridge still has
 * more than one: a lone session is sent to exactly as it always was.
 */
export function liveSessionChoice(agent: Pick<Agent, 'sessions'>, choice: string | undefined): string | undefined {
  const sessions = agent.sessions ?? [];
  if (!choice || sessions.length < 2) return undefined;
  return sessions.some((s) => s.id === choice) ? choice : undefined;
}

function clock(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

function ago(iso: string, now: number): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ago`;
}

/**
 * The live sessions of one cartridge, and which of them the next prompt goes to.
 *
 * A cartridge is one per machine + repo + engine, so two terminals of one engine in one repo are
 * two sessions of the same cartridge. Renders nothing unless there is more than one: then each
 * is a row (short id, what it is working on, when it started, when it was last seen) and the
 * selected row is where Send goes. With nothing picked, the row marked "default" is selected —
 * that is the session the server uses when no session is named.
 */
export function SessionPicker({ agent, engineLabel, value, onChange, onMakePrimary, now = Date.now() }: {
  agent: Pick<Agent, 'id' | 'sessions'>;
  engineLabel: string;
  /** The picked session id, or '' for the default one. */
  value: string;
  onChange: (sessionId: string) => void;
  onMakePrimary?: (sessionId: string) => void;
  now?: number;
}) {
  const sessions = agent.sessions ?? [];
  if (sessions.length < 2) return null;
  const picked = liveSessionChoice(agent, value);
  const selectedId = picked ?? sessions.find((s) => s.primary)?.id ?? '';
  const selected = sessions.find((s) => s.id === selectedId);

  return (
    <div data-session-picker={agent.id} className="mb-1.5 flex flex-col gap-1.5">
      <div className="text-[12px] text-gray-500">
        {engineLabel} has {sessions.length} live sessions here — pick the one this prompt is for
      </div>
      <div role="group" aria-label={`${engineLabel} sessions`} className="p-1 rounded-xl bg-gl-surface/70 border border-white/[0.08] flex flex-col gap-1">
        {sessions.map((s) => {
          const isSelected = s.id === selectedId;
          return (
            <button
              key={s.id}
              type="button"
              aria-pressed={isSelected}
              data-session={s.id}
              onClick={() => onChange(s.id)}
              title={s.label || 'No prompt yet'}
              className={`min-h-[40px] w-full px-2.5 py-1.5 rounded-[10px] text-left text-[12px] flex items-center gap-2 min-w-0 transition-colors ${
                isSelected
                  ? 'bg-neon-500/20 text-neon-50 shadow-[inset_0_0_0_1px_rgba(90,174,255,0.6)]'
                  : 'text-gray-300 hover:bg-white/[0.06]'
              }`}
            >
              <span className="font-mono shrink-0">{s.shortId}</span>
              <span className="truncate flex-1 min-w-0">
                {s.labelSource === 'confer' ? 'Confer: ' : ''}{s.label || 'No prompt yet'}
              </span>
              {s.primary && (
                <span className="shrink-0 rounded-full px-2 py-px text-[11px] font-semibold bg-white/[0.07] text-gray-300">default</span>
              )}
              <span className="shrink-0 font-mono text-[11px] text-gray-500">
                {clock(s.startedAt)} · {ago(s.lastSeen, now)}
              </span>
            </button>
          );
        })}
      </div>
      {selected && !selected.primary && onMakePrimary && (
        <button
          type="button"
          onClick={() => onMakePrimary(selected.id)}
          className="self-start text-[12px] text-gray-400 hover:text-gray-200 font-semibold"
        >
          Make {selected.shortId} the default session
        </button>
      )}
      {selected && selected.channel === 'shared' && (
        <div className="text-[12px] text-ember-300">
          {selected.shortId} has no channel of its own yet — restart it under the relay to send to it alone.
        </div>
      )}
    </div>
  );
}
