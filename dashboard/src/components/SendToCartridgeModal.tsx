import { useState, useEffect, useRef } from 'react';
import { agentLabel } from '../lib/terminalAgents';
import { createPortal } from 'react-dom';
import { api } from '../lib/api';
import type { Agent } from '../types';

interface Props {
  /** Pre-filled text content to send */
  initialText: string;
  /** Label shown in the header (e.g. "Activity Log", "Session Summary") */
  sourceLabel?: string;
  /** Agent ID to exclude from the target dropdown (the source cartridge) */
  excludeAgentId?: string;
  /** All agents for the dropdown */
  agents: Agent[];
  onClose: () => void;
}

/**
 * What to tell the operator, from what the server actually reported.
 *
 * Three outcomes that used to look identical:
 *   · a live transport took it            → say which one
 *   · the inbox took it, answer pending   → say pending, NOT delivered; ADX-001
 *     measured a session that accepts the bytes and does nothing, so the socket
 *     cannot prove receipt
 *   · nothing was listening               → say so, and do not call it Sent
 *
 * An absent transport still renders — an older server, or a forwarded dispatch,
 * must not print "undefined".
 */
export function outcomeLabel(o: { delivered?: boolean; transport?: string } | null): string {
  if (!o) return 'Sent!';
  if (o.transport === 'no-channel' || (o.delivered === false && !o.transport)) {
    return 'Not delivered — nothing was listening';
  }
  if (o.transport === 'inbox-socket') return 'Handed to the inbox socket — delivery pending';
  if (!o.transport) return 'Sent!';
  return `Sent via ${o.transport}`;
}

export function outcomeTone(o: { delivered?: boolean; transport?: string } | null): string {
  if (o && (o.transport === 'no-channel' || (o.delivered === false && !o.transport))) {
    return 'text-red-400';
  }
  if (o && o.transport === 'inbox-socket') return 'text-amber-400';
  return 'text-emerald-400';
}

export default function SendToCartridgeModal({
  initialText,
  sourceLabel,
  excludeAgentId,
  agents,
  onClose,
}: Props) {
  const [text, setText] = useState(initialText);
  const [targetAgentId, setTargetAgentId] = useState('');
  const [includeMemory, setIncludeMemory] = useState(true);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  /*
   * ADX-006 — WHAT the send actually did. This modal used to `await
   * api.sendCommand(...)` with nothing on the left and then setSent(true)
   * unconditionally, so a prompt aimed at a cartridge with nothing listening
   * reported "Sent!" in green and the operator found out only when the work
   * never happened.
   */
  const [outcome, setOutcome] = useState<{ delivered?: boolean; transport?: string } | null>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const onlineAgents = agents.filter(
    (a) => a.status !== 'offline' && a.id !== excludeAgentId,
  );

  // Auto-select first available agent
  useEffect(() => {
    if (!targetAgentId && onlineAgents.length > 0) {
      setTargetAgentId(onlineAgents[0].id);
    }
  }, [onlineAgents, targetAgentId]);

  // ESC to close
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  const handleSend = async () => {
    if (!targetAgentId || !text.trim()) return;
    setSending(true);
    try {
      const result = await api.sendCommand(targetAgentId, text.trim(), includeMemory);
      setOutcome({ delivered: result?.delivered, transport: result?.transport });
      setSent(true);
      /*
       * A dispatch that went nowhere is left on screen. Auto-closing on success
       * is fine; auto-closing on "nothing was listening" hides the one outcome
       * the operator has to act on.
       */
      if (result?.delivered !== false) setTimeout(onClose, 1200);
      else setSending(false);
    } catch {
      setSending(false);
    }
  };

  const selectedAgent = agents.find((a) => a.id === targetAgentId);

  return createPortal(
    <div
      ref={backdropRef}
      className="fixed inset-0 z-overlay flex items-center justify-center bg-black/70"
      onMouseDown={(e) => { if (e.target === backdropRef.current) onClose(); }}
    >
      <div className="glass-dark rounded-[22px] shadow-[0_30px_80px_rgba(0,0,0,0.6)] w-[560px] max-h-[80vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-6 pt-6 pb-4 border-b border-white/[0.08]">
          <div>
            <h2 className="font-display text-xl font-semibold text-gray-100">Send to Cartridge</h2>
            {sourceLabel && (
              <p className="text-[13px] text-gray-500 mt-0.5">From: {sourceLabel}</p>
            )}
          </div>
          <button onClick={onClose} aria-label="Close" className="w-10 h-10 rounded-[10px] border border-white/[0.16] text-gray-300 hover:text-white text-lg leading-none">&times;</button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* Target cartridge */}
          <div className="space-y-1.5">
            <label className="text-[13px] text-gray-500 uppercase tracking-wider">Target Cartridge</label>
            {onlineAgents.length === 0 ? (
              <p className="text-xs text-gray-500">No other cartridges online</p>
            ) : (
              <select
                value={targetAgentId}
                onChange={(e) => setTargetAgentId(e.target.value)}
                className="w-full text-sm glass-input text-gray-100 rounded-[10px] px-3 py-2.5 focus:outline-none"
              >
                {onlineAgents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {agentLabel(a)}
                    {a.agentType === 'codex' ? ' (Codex)' : ' (Claude CC)'}
                    {a.branch ? ` — ${a.branch}` : ''}
                  </option>
                ))}
              </select>
            )}
            {selectedAgent && (
              <div className="flex items-center gap-2 text-[13px]">
                <span className={`px-1.5 py-0.5 rounded font-medium ${
                  selectedAgent.agentType === 'codex'
                    ? 'bg-teal-900/60 text-teal-300'
                    : 'bg-blue-900/60 text-blue-300'
                }`}>
                  {selectedAgent.agentType === 'codex' ? 'CX' : 'CC'}
                </span>
                <span className="text-gray-500">{selectedAgent.machine?.replace(/\.local$/, '')}</span>
              </div>
            )}
          </div>

          {/* Editable content */}
          <div className="space-y-1.5">
            <label className="text-[13px] text-gray-500 uppercase tracking-wider">Content</label>
            <textarea
              ref={textareaRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={10}
              className="w-full text-sm glass-input text-gray-100 rounded-[10px] px-3 py-2.5 focus:outline-none resize-y font-mono"
              placeholder="Enter content to send..."
            />
            <p className="text-[13px] text-gray-500">{text.length} chars — edit to add extra context before sending</p>
          </div>

          {/* Include memory toggle */}
          <label className="flex items-center gap-2 text-xs text-gray-400 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeMemory}
              onChange={() => setIncludeMemory(!includeMemory)}
              className="accent-[#5AAEFF] w-3 h-3"
            />
            Include agent memory
          </label>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-white/[0.08] flex items-center gap-3">
          {sent ? (
            <span className={`text-sm font-medium ${outcomeTone(outcome)}`}>{outcomeLabel(outcome)}</span>
          ) : (
            <button
              onClick={handleSend}
              disabled={sending || !targetAgentId || !text.trim()}
              className="text-sm px-4 py-2 btn-primary font-semibold rounded-[10px] disabled:opacity-30 transition-colors"
            >
              {sending ? 'Sending...' : 'Send'}
            </button>
          )}
          <button onClick={onClose} className="text-sm px-3 py-2 text-gray-500 hover:text-white transition-colors">
            Cancel
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
