/**
 * Send a request prompt to a cartridge the way every NeonCore request goes: through the busy guard
 * (a busy cartridge gets it after its current work), with no Work Standard wrapping (a request is
 * answered through a submit tool, not by editing the repo), and with a late failure reported when the
 * cartridge's inbox refuses it after the fact.
 */
import { guardBusy } from './queue-if-busy.js';
import { sendCommandToAgent, noChannel, inboxPending, whenInboxSettles } from './send-command.js';

export type Dispatched = { ok: true; queued: boolean } | { ok: false; status: number; error: string };

export type RequestSender = (agentId: string, prompt: string, onLateFailure: (error: string) => void) => Dispatched;

export const dispatchRequest: RequestSender = (agentId, prompt, onLateFailure) => {
  const guard = guardBusy({ kind: 'prompt', targets: [agentId], payload: { agentId, text: prompt, includeMemory: false } });
  if ('error' in guard) return { ok: false, status: 409, error: guard.error };
  if (guard.queued) return { ok: true, queued: true };
  const cmd = sendCommandToAgent(agentId, prompt, false, undefined, { standard: false });
  if (noChannel(cmd)) return { ok: false, status: 502, error: 'the cartridge did not receive the request — is it connected?' };
  if (inboxPending(cmd)) {
    void whenInboxSettles(cmd!.id)?.then((out) => { if (!out.ok) onLateFailure(`the cartridge's inbox refused the request (${out.detail})`); });
  }
  return { ok: true, queued: false };
};
