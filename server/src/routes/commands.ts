import { Router } from 'express';
import db from '../db.js';
import { sendCommandToAgent } from '../lib/send-command.js';
import { guardBusy } from '../lib/queue-if-busy.js';
import { publicQueueItem } from '../lib/queue-runner.js';
import { resolveSender, composePeerMessage } from '../lib/peer-message.js';
import { resolvePeerTarget, sessionOfSender, notePeerLink, findSession, liveSessions, listSessions, describeSessions } from '../lib/cartridge-sessions.js';
import type { Command, CommandAttachmentInput } from '../types.js';
import { asyncRoute } from '../lib/async-route.js';

const router = Router();

// Send a command to an agent (from dashboard)
router.post('/send', asyncRoute(async (req, res) => {
  const { agentId, text, includeMemory, attachments, queueIfBusy, deliverNow} = req.body;
  // WHICH SESSION of the cartridge this is for, when the caller says (the dashboard's picker,
  // neoncore_message_agent targetSessionId). lib/cartridge-sessions.ts.
  const namedSession = typeof req.body.sessionId === 'string' ? req.body.sessionId.trim() : '';

  if (!agentId || !text) {
    return res.status(400).json({ error: 'agentId and text required' });
  }

  if (attachments !== undefined && !Array.isArray(attachments)) {
    return res.status(400).json({ error: 'attachments must be an array' });
  }
  const validAttachments = (attachments || []) as CommandAttachmentInput[];
  for (const attachment of validAttachments) {
    if (
      !attachment ||
      typeof attachment.name !== 'string' ||
      typeof attachment.dataBase64 !== 'string' ||
      typeof attachment.size !== 'number'
    ) {
      return res.status(400).json({ error: 'Each attachment needs name, size, and dataBase64' });
    }
  }

  // QUEUE INSTEAD OF INTERRUPT. A cartridge works one thing at a time, so a prompt typed while
  // it is busy used to land on top of work in progress. Now it lines up behind it.
  //
  // OPT-IN, and that is load-bearing rather than cautious: this same route carries agent-to-agent
  // messages (neoncore_message_agent) between confer participants. If queueing were the default,
  // a participant's message would be parked behind the very confer it belongs to and the session
  // would never advance. User surfaces ask for it; system delivery does not.
  if (queueIfBusy === true) {
    const guard = guardBusy({
      // Everything sendCommandToAgent takes, not just the text: the item dispatches later, and
      // an attachment that was validated here and not stored is simply gone — a picture sent to
      // a busy cartridge used to arrive as text alone.
      kind: 'prompt', targets: [agentId],
      payload: { text, attachments: validAttachments, includeMemory: includeMemory !== false, ...(namedSession ? { sessionKey: namedSession } : {}) },
      /*
       * ADX-007 — the operator asked for "now". guardBusy honours it only where
       * every busy target has a REACHABLE inbox, so this cannot become "drop the
       * work"; a cartridge with no mid-turn road still queues.
       */
      deliverNow: deliverNow === true,
    });
    if ('error' in guard) return res.status(400).json({ error: guard.error });
    if (guard.queued) return res.status(202).json({
      queued: true,
      item: publicQueueItem(guard.item),
      // The caller must be able to tell "it ran" from "it is next", or the UI reports a
      // dispatch that has not happened yet.
      note: 'the cartridge is busy — this was added to its queue',
    });
  }

  // ANOTHER AGENT is the author (neoncore_message_agent passes who it is): deliver a peer message
  // — header, no goal brief or work standard, the recipient's objective untouched — not a task.
  // See lib/peer-message.ts, which also re-opens a confer milestone a late comment lands in.
  const sender = resolveSender(req.body || {});
  const isPeer = Boolean(sender && sender.id !== agentId);

  /*
   * WHICH SESSION. A cartridge can have several live sessions (two Claude Code terminals in one
   * repo), and a peer's message is for one of them:
   *   - the one it names; else the only one; else the one pinned to a confer the two share; else
   *     the one that last wrote to this sender (a reply);
   *   - otherwise it is REFUSED with the list to choose from. A peer message is never guessed —
   *     that is how a confer partner's comment landed in a session that was not in the confer.
   * A person's prompt with no session named goes to the cartridge's primary session
   * (sendCommandToAgent does that); a named session that does not exist is refused either way.
   */
  let sessionKey: string | undefined;
  let senderSession: ReturnType<typeof sessionOfSender>;
  let recipientSession: ReturnType<typeof findSession>;
  if (isPeer && sender) {
    senderSession = sessionOfSender(sender.id, { session: req.body.fromSession, enginePid: req.body.fromEnginePid });
    const target = resolvePeerTarget(sender.id, senderSession, agentId, namedSession || undefined);
    if (!target.ok) {
      return res.status(409).json({
        error: `${target.error}${target.sessions.length ? `\nLive sessions of that cartridge:\n${describeSessions(target.sessions)}` : ''}`,
        code: 'session-required',
        sessions: target.sessions,
      });
    }
    sessionKey = target.sessionRef;
    recipientSession = target.session;
  } else if (namedSession) {
    const named = findSession(agentId, namedSession);
    if (!named || named.ended_at) {
      const sessions = listSessions(agentId);
      return res.status(409).json({
        error: `${named ? `Session ${named.id} of that cartridge has ended.` : `That cartridge has no session "${namedSession}".`}${sessions.length ? `\nLive sessions:\n${describeSessions(sessions)}` : ''}`,
        code: 'session-required',
        sessions,
      });
    }
    sessionKey = named.id;
  }

  // The reply address names the sender's SESSION only when its cartridge has more than one —
  // with one, the cartridge is the address, as it always was.
  const replySession = isPeer && sender && senderSession && liveSessions(sender.id).length > 1 ? senderSession.id : undefined;
  const outgoing = isPeer && sender ? composePeerMessage(sender, agentId, text, replySession) : text;

  let command: Command | null;
  try {
    command = isPeer
      ? sendCommandToAgent(agentId, outgoing, false, validAttachments, { standard: false, trackObjective: false, deliverNow: deliverNow === true, sessionKey })
      : sendCommandToAgent(agentId, text, includeMemory !== false, validAttachments, { deliverNow: deliverNow === true, sessionKey });
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
  // Not registered with this server: nothing to deliver to. (Servers are not linked — a
  // cartridge registered with another server is not reachable from here.)
  if (!command) return res.status(404).json({ error: 'Agent not found' });

  // Remember who wrote to whom, so the answer goes back to the session that asked.
  if (isPeer && sender && senderSession) {
    try { notePeerLink(agentId, recipientSession, senderSession); } catch (err) { console.warn(`[cmd] peer link not recorded: ${err instanceof Error ? err.message : err}`); }
  }

  res.status(201).json(command);
}));

// Mark command as delivered (called by VS Code extension)
router.post('/delivered/:id', (req, res) => {
  const now = new Date().toISOString();
  db.prepare('UPDATE commands SET status = ?, delivered_at = ? WHERE id = ?')
    .run('delivered', now, req.params.id);
  res.json({ status: 'delivered' });
});

// Get pending commands for an agent
//
// A command addressed to ONE session (target_session) is drained only by that session's relay,
// which says who it is with ?relayId=. Everything else — every command a lone-session cartridge
// ever gets — has target_session '' and drains for whoever asks, as before.
router.get('/pending/:agentId', (req, res) => {
  const relayId = typeof req.query.relayId === 'string' ? req.query.relayId : '';
  const mine = relayId ? findSession(req.params.agentId, relayId) : undefined;
  const commands = db
    .prepare("SELECT * FROM commands WHERE agent_id = ? AND status = ? AND (target_session = '' OR target_session = ?) ORDER BY created_at ASC")
    .all(req.params.agentId, 'pending', mine?.id ?? '\u0000none') as Command[];
  res.json(commands);
});

export default router;
