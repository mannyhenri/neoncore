import { finalAnswerOf } from '../lib/final-answer.js';
import { Router } from 'express';
import { startsTrusted } from '../lib/worktree.js';
import { v4 as uuid } from 'uuid';
import db from '../db.js';
import { closeQuestionsAnsweredElsewhere } from './permissions.js';
import { getIO, upgradeSocketsToAgentRoom, hasActiveSocket } from '../ws.js';
import type { Agent, AgentType, Activity } from '../types.js';
import { SUPPORTED_ENGINES } from '../types.js';
import { startSession, endSession } from '../lib/session-manager.js';
import { injectProjectContext, buildSelectiveContext } from '../lib/context-injector.js';
import { sendCommandToAgent, noChannel, inboxPending, whenInboxSettles } from '../lib/send-command.js';
import { resolveAgentId } from '../lib/resolve-agent.js';
import { deleteAgentCascade } from '../lib/agent-cleanup.js';
import { handleAgentInterrupted } from '../lib/recovery.js';
import { markAgentSessionInterrupted } from '../lib/agent-session-state.js';
import { noteSessionCleared } from '../lib/session-ledger.js';
import { onSessionCleared, onTurnEnded } from '../lib/workflow-executor-v2.js';
import { noteTurnEndedForSilence, sweepPilots } from '../lib/goal-pilot-runner.js';
import { tickQueue } from '../lib/queue-runner.js';
import { currentFleetDelta } from '../lib/fleet-reconcile.js';
import { renderReplayContext, type MessageRow } from '../lib/recovery-core.js';
import { evaluateStop } from '../lib/work-standard.js';
import { detectTrailingQuestion } from '../lib/trailing-question.js';
import { recordQueueCompletion } from '../lib/queue-kinds.js';
import type { TranscriptEvent, TranscriptEngine, TranscriptRole, TurnUsage } from '../types.js';
import { clearInterruptOnLife } from '../lib/recovery.js';
import { relaunchSessionNatively } from '../lib/native-relaunch.js';
import { KNOWLEDGE_FILES } from '../lib/knowledge-files.js';
import { openBackgroundTasks, hasOpenBackground } from '../lib/background-tasks.js';
import { touchSession, endSessionRecord, liveSessions, listSessions, markPrimary } from '../lib/cartridge-sessions.js';
import { syncSeats, seatReport, seatForEngineSession } from '../lib/session-agents.js';

const router = Router();

/** Engines whose session binds an addressed inbox at /tmp/cc-socks/<pid>.sock. */
const INBOX_ENGINES = new Set(['claude']);

// Relay fast-path: the agent's relay caught a SIGTERM (parent quit / kill) and
// reports it is dying BEFORE the PTY is torn down. We immediately flag any of
// this agent's running workflow steps as interrupted, instead of waiting for the
// 5-minute offline sweep. Best-effort: the reconciler backstops a missed POST.
router.post('/interrupted', (req, res) => {
  const { agentId, machine, repoPath, sessionId } = req.body || {};
  const resolved = resolveAgentId({ agentId, machine, repoPath, sessionId });
  if (!resolved) return res.status(404).json({ error: 'agent not found' });
  markAgentSessionInterrupted(resolved, 'disconnect');
  const count = handleAgentInterrupted(resolved);
  res.json({ agentId: resolved, interruptedSteps: count });
});

/**
 * Dismiss / restore — "I'm done with this one for now, put it away."
 *
 * This is a VIEW preference, not a lifecycle event: it does not touch `status`, does not
 * end the session, and does not stop the agent. A dismissed cartridge is very often still
 * running. It is hidden from the grid until either the user restores it, or the session
 * does literally anything — see the `dismissed_at = NULL` in register() above.
 *
 * Keeping this out of `status` is deliberate. `status` conflating "quiet" with "hide it"
 * is exactly what made live cartridges disappear from the grid mid-session.
 */
router.post('/:id/dismiss', (req, res) => {
  const row = db.prepare('SELECT * FROM agents WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
  if (!row) return res.status(404).json({ error: 'agent not found' });

  db.prepare('UPDATE agents SET dismissed_at = ? WHERE id = ?').run(new Date().toISOString(), req.params.id);
  const updated = db.prepare('SELECT * FROM agents WHERE id = ?').get(req.params.id) as Record<string, unknown>;
  getIO().emit('agent_updated', normalizeAgent(updated));
  res.json(normalizeAgent(updated));
});

router.post('/:id/restore', (req, res) => {
  const row = db.prepare('SELECT * FROM agents WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
  if (!row) return res.status(404).json({ error: 'agent not found' });

  db.prepare('UPDATE agents SET dismissed_at = NULL WHERE id = ?').run(req.params.id);
  const updated = db.prepare('SELECT * FROM agents WHERE id = ?').get(req.params.id) as Record<string, unknown>;
  getIO().emit('agent_updated', normalizeAgent(updated));
  res.json(normalizeAgent(updated));
});

/**
 * Claude Code's SessionEnd hook: the session is genuinely gone (quit, logout) — or, with
 * reason "clear", replaced by a new one in the same live terminal (handled first, below). This is the ONLY honest death signal a hooks-only agent has — `Stop`
 * fires at the end of every assistant turn, so it can never mean "dead".
 *
 * Having it is what lets us delete the old 5-minute idle→offline timer, which
 * was a crude proxy for death and made cartridges vanish out of the grid while
 * the session was still sitting right there, open.
 */
/**
 * THE TURN IS OVER — the cartridge is free, now, not after the idle timer.
 *
 * `status` used to stay `working` until the 2-minute idle sweep (index.ts) noticed no activity,
 * and every "is this cartridge free?" check in the fleet reads that status: the queue, workflow
 * launches, confers, Goal Pilot stages. So each piece of work queued behind a turn waited up to
 * two minutes after the cartridge had actually finished — and the grid showed it working.
 *
 * The precise signal exists: Claude's Stop hook asks the completion check LAST (after its
 * register / activity / transcript posts), and an ALLOWED stop means the turn is really over — a
 * blocked one keeps the agent working. Codex has no stop gate; its Stop hook posts
 * /turn-ended below as its last call. The idle sweep remains as
 * the backstop for anything that never says so.
 *
 * Only `working` moves: a cartridge the completion check just marked `waiting` (it ended its turn
 * on a question) is waiting on a person, and stays that way. The next prompt — from NeonCore or
 * typed by hand — fires the hooks that set it working again.
 */
function turnEnded(agentId: string): void {
  onTurnEnded(agentId);   // records the turn end; types any /clear a fresh-session step is owed
  noteTurnEndedForSilence(agentId);   // stored: a Goal Pilot request is judged by it (requestWentSilent)
  // A turn that ended with background work running is `background`, not idle (lib/background-tasks.ts).
  const changed = db.prepare(
    "UPDATE agents SET status = CASE WHEN ? THEN 'background' ELSE 'idle' END WHERE id = ? AND status = 'working'",
  ).run(hasOpenBackground(agentId) ? 1 : 0, agentId).changes;
  if (changed) {
    const row = db.prepare('SELECT * FROM agents WHERE id = ?').get(agentId) as Record<string, unknown> | undefined;
    if (row) getIO().emit('agent_updated', normalizeAgent(row));
  }
  // Whatever was queued behind this turn — a prompt, a workflow, a Goal Pilot request or stage —
  // can start now rather than on the next 15s/10s poll.
  setImmediate(() => {
    try { tickQueue(); } catch (err) { console.error('[turn] queue tick failed:', err); }
    try { sweepPilots(); } catch (err) { console.error('[turn] pilot sweep failed:', err); }
  });
}

/** An engine without a stop gate (Codex) reports the end of its turn here. See turnEnded. */
router.post('/turn-ended', (req, res) => {
  const { agentId, machine, repoPath, sessionId, agentType } = req.body || {};
  const resolved = resolveAgentId({ agentId, machine, repoPath, sessionId, agentType });
  if (!resolved) return res.status(404).json({ error: 'agent not found' });
  turnEnded(resolved);
  res.json({ agentId: resolved });
});

router.post('/session-end', (req, res) => {
  // agentType is load-bearing here, not decoration. One repo commonly has a claude AND a
  // codex cartridge; both reporters send agentType, and dropping it meant the resolver
  // had to fall back to session id or row order to decide whose death this was. Get it
  // wrong and quitting codex marks the CLAUDE session offline — silently, since ending
  // a session is a perfectly ordinary thing to do.
  const { agentId, machine, repoPath, sessionId, agentType, reason } = req.body || {};
  const resolved = resolveAgentId({ agentId, machine, repoPath, sessionId, agentType });
  if (!resolved) return res.status(404).json({ error: 'agent not found' });

  // /clear ends the SESSION, not the cartridge: Claude starts a new session in the same terminal
  // a moment later. Treating it as a death marked a live cartridge offline and interrupted (and
  // offered to "resume" it) — and it is exactly what NeonCore itself types to start a long run's
  // next phase in a fresh session (workflow-executor-v2 onSessionCleared), so it must not.
  if (String(reason || '') === 'clear') {
    endSession(resolved);
    noteSessionCleared(resolved);
    onSessionCleared(resolved);
    console.log(`[session-end] Agent ${resolved} cleared its session (cartridge still live)`);
    return res.json({ agentId: resolved, reason: 'clear' });
  }

  // ONE session ended. If the cartridge has other live sessions (a second terminal in the same
  // repo), the cartridge is not gone: close this session's record and leave the rest alone —
  // marking it offline and interrupted here took a working session off the dashboard.
  const endProc = (req.body?.proc && typeof req.body.proc === 'object' ? req.body.proc : {}) as Record<string, unknown>;
  const endRelay = Number.isSafeInteger(endProc.relayPid) && (endProc.relayPid as number) > 0 ? `relay-${endProc.relayPid}` : undefined;
  if (sessionId || endRelay) endSessionRecord(resolved, { engineSessionId: sessionId ? String(sessionId) : undefined, relayId: endRelay }, String(reason || 'session-end'));
  // Its own agent goes with it (lib/session-agents.ts) — and every seat, when one terminal is left.
  try { syncSeats(resolved); } catch { /* the end is still recorded */ }
  const stillLive = liveSessions(resolved);
  if (stillLive.length > 0) {
    console.log(`[session-end] A session of agent ${resolved} ended (reason: ${reason || 'unspecified'}); ${stillLive.length} other session(s) still live`);
    return res.json({ agentId: resolved, reason: reason ?? '', sessionsLeft: stillLive.length });
  }

  markAgentSessionInterrupted(resolved, 'session-end');
  endSession(resolved);
  db.prepare("UPDATE agents SET status = 'offline' WHERE id = ?").run(resolved);
  // The session is gone, so nothing is waiting on an answer any more — whatever it had open
  // was either answered in that terminal or died with it. Either way it must not keep sitting
  // in the approvals inbox asking someone to decide for a cartridge that no longer exists.
  closeQuestionsAnsweredElsewhere(resolved, { before: new Date().toISOString(), reason: 'session ended' });
  const row = db.prepare('SELECT * FROM agents WHERE id = ?').get(resolved) as Record<string, unknown>;
  if (row) getIO().emit('agent_updated', normalizeAgent(row));

  console.log(`[session-end] Agent ${resolved} offline (reason: ${reason || 'unspecified'})`);
  res.json({ agentId: resolved, reason: reason ?? '' });
});

/**
 * Normalize a repo path for cross-platform matching.
 * Handles Windows backslashes vs POSIX forward slashes and drive-letter formats:
 *   c:\Users\Manny\repo  →  /c/users/manny/repo
 *   /c/Users/Manny/repo  →  /c/users/manny/repo
 */
function normalizeRepoPath(p: string): string {
  if (!p) return '';
  let n = p.replace(/\\/g, '/');
  // c:/ → /c/
  n = n.replace(/^([a-zA-Z]):\//, '/$1/');
  // Strip trailing slash
  n = n.replace(/\/+$/, '');
  return n.toLowerCase();
}

// Register or update an agent
// Deduplicates on machine + repoPath (with cross-platform path normalization)
router.post('/register', (req, res) => {
  const { name, machine, repoPath, repoName, branch, currentTask, sessionId, agentType, status: reqStatus, pendingQuestion, trustMode, model, inboxPid, inboxToken } = req.body;
  const resolvedType = agentType || 'claude';

  /*
   * WHICH SESSION of the cartridge is reporting (lib/cartridge-sessions.ts). The cartridge row
   * below is one per machine + repo + engine and keeps only the last reporter; this keeps one
   * record per session. A relay says `relayId` (+ `enginePid` once it has spawned the engine); a
   * hook says the engine's `sessionId` and, in `proc`, the processes it found above itself — so
   * a session that started before any of this gets its own record at its next hook event.
   * Never allowed to break a registration.
   */
  const proc = (req.body.proc && typeof req.body.proc === 'object' ? req.body.proc : {}) as Record<string, unknown>;
  const noteSession = (agentId: string) => {
    // An engine a tool started INSIDE a session (`claude -p`) is not a session of the cartridge.
    if (proc.nested === true) return;
    try {
      const row = touchSession(agentId, {
        engineSessionId: sessionId,
        relayId: typeof req.body.relayId === 'string' ? req.body.relayId
          : (Number.isSafeInteger(proc.relayPid) && (proc.relayPid as number) > 0 ? `relay-${proc.relayPid}` : undefined),
        enginePid: req.body.enginePid ?? proc.enginePid,
        inboxPid: inboxPid ?? proc.inboxPid,
        inboxToken: inboxToken ?? proc.inboxToken,
      });
      // EVERY TERMINAL IS ITS OWN AGENT (lib/session-agents.ts): the cartridge's seats follow its
      // live terminals, and this terminal's seat takes what its hook reported.
      // A seat added or gone shows on the dashboards' next agent list: a session change makes them refetch.
      syncSeats(agentId);
      const seat = row ? seatReport(agentId, row.id, {
        status: typeof reqStatus === 'string' ? reqStatus : undefined, pendingQuestion, currentTask, branch,
        model: typeof model === 'string' ? model : '',
      }) : null;
      if (seat) {
        const seatRow = db.prepare('SELECT * FROM agents WHERE id = ?').get(seat) as Record<string, unknown> | undefined;
        if (seatRow) getIO().emit('agent_updated', normalizeAgent(seatRow));
      }
    } catch (err) {
      console.warn(`[register] session record failed for ${agentId}: ${err instanceof Error ? err.message : err}`);
    }
  };
  if (!(SUPPORTED_ENGINES as readonly string[]).includes(resolvedType)) {
    return res.status(400).json({ error: `Unsupported agent type: ${String(resolvedType)}` });
  }
  // An engine that sends its model id gets it persisted; that is what lets the router find a profile.
  const reportedModel = typeof model === 'string' ? model : '';

  /*
   * ADX-002 — the addressed inbox (pid + messaging token).
   *
   * A pid NAMES A FILESYSTEM PATH (/tmp/cc-socks/<pid>.sock), so a bad one is not
   * a cosmetic problem: 0 or a negative resolves to a path that either does not
   * exist or belongs to somebody else. Refused here, where it is cheap and
   * unambiguous, rather than at delivery time where it reads as a dead cartridge.
   * Non-integers are refused for the same reason — `1.5` would build `1.5.sock`.
   *
   * NULL, NOT 0, when absent. Every hook fires register(), and those payloads
   * carry no inbox at all — they outnumber the relay's single report enormously,
   * so writing 0 would blank the inbox milliseconds after the relay set it and
   * delivery would fail for a reason nothing reports. COALESCE below preserves.
   */
  const reportedInboxPid = Number.isSafeInteger(inboxPid) && (inboxPid as number) > 0
    ? (inboxPid as number)
    : null;
  const reportedInboxToken = typeof inboxToken === 'string' && inboxToken !== '' ? inboxToken : null;
  /*
   * Only Claude Code binds that socket. Codex has no addressed inbox, so a pid
   * reported for them is refused and any recorded one cleared (0 / ''): a dispatch that found no
   * relay socket would otherwise try the "inbox", find nothing, and mark the live cartridge
   * offline — which happened to every Codex cartridge dispatched to while starting.
   */
  const inboxFor = (type: string) => INBOX_ENGINES.has(type)
    ? { pid: reportedInboxPid, token: reportedInboxToken }
    : { pid: 0, token: '' };

  const now = new Date().toISOString();

  // Find existing agent using cross-platform path normalization.
  // On Windows, hooks (Git Bash) send POSIX paths like /c/Users/... while the
  // extension sends Windows paths like c:\Users\... — both must match the same agent.
  let existing: Record<string, unknown> | undefined;
  if (machine && repoPath) {
    const normalizedIncoming = normalizeRepoPath(repoPath);
    // A terminal's own agent (a seat) is never "the agent of this repo".
    const candidates = db
      .prepare("SELECT * FROM agents WHERE machine = ? AND parent_agent_id = ''")
      .all(machine) as Record<string, unknown>[];

    // Exact match: same normalized path + same agentType
    existing = candidates.find(
      (a) => normalizeRepoPath(a.repo_path as string) === normalizedIncoming
        && (a.agent_type as string) === resolvedType
    );

    // No fuzzy match across agent types — each type (claude, codex) gets its
    // own DB record.  Hooks that omit agentType default to resolvedType='claude'
    // and will exact-match or create a new Claude agent, never hijack a Codex one.
  }

  // Fallback: find by sessionId (for backward compat)
  if (!existing && sessionId) {
    existing = db
      .prepare("SELECT * FROM agents WHERE session_id = ? AND parent_agent_id = ''")
      .get(sessionId) as Record<string, unknown> | undefined;
  }

  if (existing) {
    // When no status is explicitly provided, preserve the existing status & pendingQuestion.
    // This prevents reporter.sh (PostToolUse, background) from racing with
    // permission-proxy.sh (PreToolUse) and overwriting status='waiting'.
    // Exception: if the agent was offline, a re-registration means it's back online.
    const statusToSet = reqStatus
      || ((existing.status as string) === 'offline' ? 'idle' : (existing.status as string))
      || 'working';
    const questionToSet = reqStatus === 'waiting'
      ? (pendingQuestion || '')
      : reqStatus
        ? ''  // explicit non-waiting status clears the question
        : (existing.pending_question as string) || '';  // no status provided → preserve

    // Preserve existing agent_type when the caller didn't explicitly set one
    // (hooks default to 'claude' but shouldn't overwrite 'codex')
    const typeToSet = agentType ? resolvedType : (existing.agent_type as string) || resolvedType;

    // Auto-revive: any hook firing means this session is in use again, so a cartridge the
    // user put away comes straight back. Every tool call passes through register(), which
    // makes this the one choke point that reliably means "this agent is being used".
    // `dismissed_at = NULL` below is what does it.
    db.prepare(`
      UPDATE agents SET name = ?, machine = ?, repo_path = ?, repo_name = ?,
        branch = ?, current_task = ?, status = ?, pending_question = ?, last_seen = ?, session_id = ?,
        agent_type = ?, model = COALESCE(NULLIF(?, ''), model),
        inbox_pid = COALESCE(?, inbox_pid), inbox_token = COALESCE(?, inbox_token),
        dismissed_at = NULL
      WHERE id = ?
    `).run(
      name || existing.name, machine || existing.machine,
      repoPath || existing.repo_path, repoName || existing.repo_name,
      branch || existing.branch, currentTask || existing.current_task,
      statusToSet, questionToSet,
      now, sessionId || existing.session_id,
      typeToSet, reportedModel,
      inboxFor(typeToSet).pid, inboxFor(typeToSet).token,
      existing.id
    );

    // Detect session boundary: sessionId changed → end old session, start new one
    const oldSessionId = (existing.session_id as string) || '';
    if (sessionId && sessionId !== oldSessionId) {
      if (oldSessionId) {
        endSession(existing.id as string);
      }
      startSession(
        existing.id as string,
        sessionId,
        (repoName || existing.repo_name || '') as string,
        (repoPath || existing.repo_path || '') as string,
        (machine || existing.machine || '') as string,
        (branch || existing.branch || '') as string,
      );
    }

    noteSession(existing.id as string);
    const agent = db.prepare('SELECT * FROM agents WHERE id = ?').get(existing.id) as Record<string, unknown>;
    const normalized = normalizeAgent(agent);

    // Upgrade any extension sockets in the path room to the agent room (closes race condition)
    const agentMachine = (agent.machine as string) || '';
    const agentRepoPath = (agent.repo_path as string) || '';
    const agentTypeStr = (agent.agent_type as string) || 'claude';
    if (agentMachine && agentRepoPath) {
      upgradeSocketsToAgentRoom(agentMachine, agentRepoPath, existing.id as string, agentTypeStr);
    }

    getIO().emit('agent_updated', normalized);
    return res.json(normalized);
  }

  const id = uuid();
  const agentName = name || (repoName ? `${machine || 'unknown'}/${repoName}` : `Agent ${id.slice(0, 6)}`);

  const newStatus = reqStatus || 'working';
  const newQuestion = newStatus === 'waiting' ? (pendingQuestion || '') : '';

  // Per-machine opt-in: hooks installed with NEONCORE_TRUST=1 send trustMode:true,
  // so newly-discovered agents from that machine start in trust mode (auto-approve)
  // instead of the default 'manual'. Only applies on creation — once the agent exists,
  // the dashboard mode toggle is authoritative (the UPDATE path never touches it).
  // And a cartridge launched in a worktree NeonCore made (a feature's, a Triage issue's, …) starts in
  // trust: it exists to do NeonCore's work there (lib/worktree.ts). Creation only, as above.
  const initialTrust = trustMode || startsTrusted(String(repoPath || '')) ? 1 : 0;
  const initialMode = initialTrust ? 'trust' : 'manual';

  db.prepare(`
    INSERT INTO agents (id, name, machine, repo_path, repo_name, branch, current_task, status, pending_question, trust_mode, agent_mode, last_seen, session_id, agent_type, model, inbox_pid, inbox_token)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    agentName,
    machine || 'unknown',
    repoPath || '',
    repoName || '',
    branch || '',
    currentTask || '',
    newStatus,
    newQuestion,
    initialTrust,
    initialMode,
    now,
    sessionId || '',
    resolvedType,
    // First registration is the common case; omitting model here left every new cartridge
    // with model='' and therefore permanently UNMEASURED.
    reportedModel,
    inboxFor(resolvedType).pid ?? 0,
    inboxFor(resolvedType).token ?? ''
  );

  noteSession(id);
  const agent = db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as Record<string, unknown>;
  const normalized = normalizeAgent(agent);

  // Upgrade any extension sockets in the path room to the agent room (closes race condition)
  if (machine && repoPath) {
    upgradeSocketsToAgentRoom(machine, repoPath, id, resolvedType);
  }

  // Start initial session for the new agent
  if (sessionId) {
    startSession(id, sessionId, repoName || '', repoPath || '', machine || '', branch || '');
  }

  getIO().emit('agent_registered', normalized);
  res.status(201).json(normalized);
});

// List all agents
router.get('/', (_req, res) => {
  // Seats follow the live terminals (lib/session-agents.ts): a terminal that ended since its last
  // hook leaves the list here, not only at the cartridge's next report.
  const withSessions = db.prepare(
    "SELECT DISTINCT agent_id FROM cartridge_sessions WHERE ended_at IS NULL UNION SELECT DISTINCT parent_agent_id FROM agents WHERE parent_agent_id != ''",
  ).all() as { agent_id: string }[];
  for (const { agent_id } of withSessions) { try { syncSeats(agent_id); } catch { /* the list is still answered */ } }
  const agents = db.prepare('SELECT * FROM agents ORDER BY last_seen DESC').all() as Record<string, unknown>[];
  res.json(agents.map(normalizeAgent));
});

/**
 * ADX-009 — what this machine is running that NeonCore does NOT manage.
 *
 * MUST stay above `/:id`, or express matches "fleet-delta" as an agent id and this returns a
 * 404 for an agent nobody asked for. Same rule the usage-series route already follows.
 *
 * Shelling out to the CLI is not free, so this is its own endpoint rather than a field on the
 * agent list, which the dashboard polls continuously. The cost is paid when someone asks
 * "is this everything?", which is the only moment the answer matters.
 */
router.get('/fleet-delta', (_req, res) => {
  res.json(currentFleetDelta());
});

// Get a single agent
router.get('/:id', (req, res) => {
  const agent = db.prepare('SELECT * FROM agents WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  res.json(normalizeAgent(agent));
});

// Update agent status
router.patch('/:id', (req, res) => {
  const { status, currentTask, branch, lastMessage } = req.body;
  const now = new Date().toISOString();

  const updates: string[] = ['last_seen = ?'];
  const values: unknown[] = [now];

  if (status) { updates.push('status = ?'); values.push(status); }
  if (currentTask !== undefined) { updates.push('current_task = ?'); values.push(currentTask); }
  if (branch) { updates.push('branch = ?'); values.push(branch); }
  if (lastMessage !== undefined) { updates.push('last_message = ?'); values.push(lastMessage); }

  values.push(req.params.id);
  db.prepare(`UPDATE agents SET ${updates.join(', ')} WHERE id = ?`).run(...values);

  const agent = db.prepare('SELECT * FROM agents WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
  if (!agent) return res.status(404).json({ error: 'Agent not found' });

  const normalized = normalizeAgent(agent);
  getIO().emit('agent_updated', normalized);
  res.json(normalized);
});

// Post a message (agent's response) for an agent
router.post('/message', (req, res) => {
  const { sessionId, machine, repoPath, message, agentType } = req.body;

  let agent: Record<string, unknown> | undefined;
  if (machine && repoPath) {
    const normalizedIncoming = normalizeRepoPath(repoPath);
    const candidates = db.prepare("SELECT * FROM agents WHERE machine = ? AND parent_agent_id = ''")
      .all(machine) as Record<string, unknown>[];

    if (agentType) {
      agent = candidates.find(
        (a) => normalizeRepoPath(a.repo_path as string) === normalizedIncoming
          && (a.agent_type as string) === agentType
      );
    }
    if (!agent) {
      agent = candidates.find(
        (a) => normalizeRepoPath(a.repo_path as string) === normalizedIncoming
      );
    }
  }
  if (!agent && sessionId) {
    agent = db.prepare("SELECT * FROM agents WHERE session_id = ? AND parent_agent_id = ''")
      .get(sessionId) as Record<string, unknown> | undefined;
  }

  if (!agent) return res.status(404).json({ error: 'Agent not found' });

  const now = new Date().toISOString();
  const fullMessage = (message || '').slice(0, 4000);
  const shortMessage = fullMessage.slice(0, 500);
  // The terminal that spoke, when it has its own agent (lib/session-agents.ts): its seat says it too.
  const seatId = typeof sessionId === 'string' ? seatForEngineSession(agent.id as string, sessionId) : null;
  if (seatId) {
    db.prepare("UPDATE agents SET last_message = ?, last_seen = ?, status = 'working' WHERE id = ?").run(shortMessage, now, seatId);
    const seatRow = db.prepare('SELECT * FROM agents WHERE id = ?').get(seatId) as Record<string, unknown> | undefined;
    if (seatRow) getIO().emit('agent_updated', normalizeAgent(seatRow));
  }
  // Receiving a message from Claude is real activity — set working + last_seen.
  // The periodic timer in index.ts handles the working→idle transition after
  // the 2-minute grace period once all activity stops.
  clearInterruptOnLife(agent.id as string); // the agent spoke — it is not dead
  db.prepare('UPDATE agents SET last_message = ?, last_seen = ?, status = ? WHERE id = ?')
    .run(shortMessage, now, 'working', agent.id);

  // Also log as activity so it appears in the feed
  const activityId = uuid();
  db.prepare(`
    INSERT INTO activity (id, agent_id, event_type, tool_name, tool_input, tool_result, timestamp)
    VALUES (?, ?, ?, ?, ?, '{}', ?)
  `).run(activityId, agent.id as string, 'assistant_message', '', fullMessage, now);

  const activity: Activity = {
    id: activityId,
    agentId: agent.id as string,
    eventType: 'assistant_message',
    toolName: '',
    toolInput: fullMessage,
    toolResult: '{}',
    timestamp: now,
  };
  getIO().emit('activity_logged', activity);

  const updated = db.prepare('SELECT * FROM agents WHERE id = ?').get(agent.id) as Record<string, unknown>;
  const normalized = normalizeAgent(updated);
  getIO().emit('agent_updated', normalized);
  res.json(normalized);
});

// Ingest a batch of parsed transcript events (sent by the reporter hook on
// PostToolUse/Stop/SubagentStop, and by the Codex hooks for Codex sessions). Idempotent: INSERT OR IGNORE on the unique (session_id, seq) index
// means retries / overlapping byte ranges never create duplicates.
router.post('/transcript', (req, res) => {
  const { sessionId, machine, repoPath, engine, events: incoming, triggeredBy } = req.body as {
    sessionId?: string;
    machine?: string;
    repoPath?: string;
    engine?: TranscriptEngine;
    triggeredBy?: string; // hook event name, e.g. 'Stop'
    events?: Array<{
      seq: number;
      role: TranscriptRole;
      content: unknown; // array of blocks or string
      /** The session's context was compacted at this point (reporter.py). */
      compacted?: boolean;
      model?: string;
      usage?: {
        input_tokens?: number;
        output_tokens?: number;
        cache_read_input_tokens?: number;
        cache_creation_input_tokens?: number;
        /** 'fast' when the turn ran in fast mode; absent means standard (GAS-014). */
        speed?: string;
      };
    }>;
  };

  // `engine` doubles as the agentType hint so a Codex transcript resolves to the
  // Codex cartridge, not a Claude one sharing the same repo.
  const agentId = resolveAgentId({ sessionId, machine, repoPath, agentType: engine });
  if (!agentId) return res.status(404).json({ error: 'Agent not found' });
  let events = incoming;
  if (!Array.isArray(events) || events.length === 0) return res.json({ inserted: 0 });

  // A compaction: what this session was told earlier may be gone, so the next workflow dispatch
  // must send its full context again (lib/session-ledger.ts). The boundary itself is not a message.
  if (events.some((e) => e?.compacted)) {
    db.prepare('UPDATE agents SET context_compacted_at = ? WHERE id = ?').run(new Date().toISOString(), agentId);
  }
  events = events.filter((e) => e?.role !== 'system');
  if (events.length === 0) return res.json({ inserted: 0 });

  const KNOWN_ENGINES: TranscriptEngine[] = ['codex'];
  const resolvedEngine: TranscriptEngine = KNOWN_ENGINES.includes(engine as TranscriptEngine)
    ? (engine as TranscriptEngine)
    : 'claude';
  const now = new Date().toISOString();

  const insertMessage = db.prepare(`
    INSERT OR IGNORE INTO messages
      (id, agent_id, session_id, seq, role, content, model,
       input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, engine, ts)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertUsage = db.prepare(`
    INSERT INTO session_usage
      (id, session_id, agent_id, input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, model, recorded_at, speed)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const io = getIO();
  let inserted = 0;
  let lastAssistantText = '';
  const turnUsage: TurnUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, model: '' };

  const ingest = db.transaction(() => {
    for (const ev of events) {
      if (typeof ev.seq !== 'number' || !ev.role) continue;
      const contentStr = typeof ev.content === 'string' ? ev.content : JSON.stringify(ev.content ?? []);
      const u = ev.usage || {};
      const inTok = Number(u.input_tokens) || 0;
      const outTok = Number(u.output_tokens) || 0;
      const cacheRead = Number(u.cache_read_input_tokens) || 0;
      const cacheCreate = Number(u.cache_creation_input_tokens) || 0;
      const model = ev.model || '';
      // '' means standard — the value every row predating GAS-014 carries.
      const speed = (u.speed || '').trim();
      const id = uuid();

      const info = insertMessage.run(
        id, agentId, sessionId || '', ev.seq, ev.role, contentStr, model,
        inTok, outTok, cacheRead, cacheCreate, resolvedEngine, now,
      );

      if (info.changes === 0) continue; // duplicate seq — already ingested
      inserted++;

      // Mirror token usage into session_usage so existing cost endpoints keep working.
      // This is now the authoritative token source (the stdin-usage path was unreliable).
      if (inTok > 0 || outTok > 0 || cacheRead > 0 || cacheCreate > 0) {
        insertUsage.run(uuid(), sessionId || '', agentId, inTok, outTok, cacheRead, cacheCreate, model, now, speed);
        turnUsage.inputTokens += inTok;
        turnUsage.outputTokens += outTok;
        turnUsage.cacheReadTokens += cacheRead;
        turnUsage.cacheCreationTokens += cacheCreate;
        if (model) turnUsage.model = model;
      }

      // Track latest assistant text for the agent summary line.
      if (ev.role === 'assistant') {
        const text = extractTextFromContent(ev.content);
        if (text) lastAssistantText = text;
      }

      const event: TranscriptEvent = {
        id,
        agentId,
        sessionId: sessionId || '',
        seq: ev.seq,
        role: ev.role,
        content: contentStr,
        model,
        inputTokens: inTok,
        outputTokens: outTok,
        cacheReadTokens: cacheRead,
        cacheCreationTokens: cacheCreate,
        engine: resolvedEngine,
        ts: now,
      };
      io.emit('transcript_event', event);
    }
  });
  ingest();

  // Update the agent's summary line + activity heartbeat when we got new assistant text.
  if (lastAssistantText) {
    clearInterruptOnLife(agentId); // the agent spoke — it is not dead
    db.prepare('UPDATE agents SET last_message = ?, last_seen = ?, status = ? WHERE id = ?')
      .run(lastAssistantText.slice(0, 500), now, 'working', agentId);
    const updated = db.prepare('SELECT * FROM agents WHERE id = ?').get(agentId) as Record<string, unknown> | undefined;
    if (updated) io.emit('agent_updated', normalizeAgent(updated));
  }

  // A completed turn (Stop hook) gets a dedicated signal carrying turn usage —
  // this is what workflow step-gating / cost meters subscribe to.
  // Each engine signals turn-end differently: Claude/Codex fire `Stop`, Gemini
  // fires `AfterAgent`. All mean "a turn just finished" for cost/step-gating.
  if (inserted > 0 && (triggeredBy === 'Stop' || triggeredBy === 'AfterAgent')) {
    io.emit('turn_complete', { agentId, sessionId: sessionId || '', engine: resolvedEngine, usage: turnUsage });
  }

  res.status(201).json({ inserted });
});

/** Map a `messages` row to the TranscriptEvent shape clients already consume. */
function normalizeMessage(row: Record<string, unknown>): TranscriptEvent {
  return {
    id: row.id as string,
    agentId: row.agent_id as string,
    sessionId: (row.session_id as string) ?? '',
    seq: (row.seq as number) ?? 0,
    role: (row.role as TranscriptRole) ?? 'assistant',
    content: (row.content as string) ?? '[]',
    model: (row.model as string) ?? '',
    inputTokens: (row.input_tokens as number) ?? 0,
    outputTokens: (row.output_tokens as number) ?? 0,
    cacheReadTokens: (row.cache_read_tokens as number) ?? 0,
    cacheCreationTokens: (row.cache_creation_tokens as number) ?? 0,
    engine: ((row.engine as string) ?? 'claude') as TranscriptEngine,
    ts: (row.ts as string) ?? '',
  };
}

// Transcript history for an agent — the mobile/web client's "load messages on
// open" path (live updates still arrive via the `transcript_event` socket event).
// Returns the most recent `limit` messages in chronological order (oldest first).
// Pass `before` (an ISO ts cursor) to page further back for infinite scroll.
/** The agent's full final answer — the Agents screen's "Read the full answer" (lib/final-answer.ts). */
router.get('/:id/final-answer', (req, res) => {
  const answer = finalAnswerOf(req.params.id);
  if (!answer) return res.status(404).json({ error: 'no answer recorded for this cartridge yet' });
  res.json(answer);
});

router.get('/:id/messages', (req, res) => {
  const limit = Math.min(parseInt(req.query.limit as string) || 100, 500);
  const before = (req.query.before as string) || '';

  const rows = before
    ? db.prepare(
        'SELECT * FROM messages WHERE agent_id = ? AND ts < ? ORDER BY ts DESC, seq DESC LIMIT ?'
      ).all(req.params.id, before, limit) as Record<string, unknown>[]
    : db.prepare(
        'SELECT * FROM messages WHERE agent_id = ? ORDER BY ts DESC, seq DESC LIMIT ?'
      ).all(req.params.id, limit) as Record<string, unknown>[];

  // Reverse to chronological (oldest first) for direct rendering.
  res.json(rows.reverse().map(normalizeMessage));
});

/** Pull plain text out of a transcript content value (string or block array). */
function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content.trim().slice(0, 4000);
  if (Array.isArray(content)) {
    const texts = content
      .filter((b): b is { type: string; text?: string } => !!b && typeof b === 'object' && (b as { type?: string }).type === 'text')
      .map((b) => b.text || '');
    return texts.join('\n').trim().slice(0, 4000);
  }
  return '';
}

// Signal that ExitPlanMode has completed (sent by PostToolUse reporter hook).
// The extension uses this to time the auto-approve keystroke after Claude generates
// its follow-up plan prompt — much more reliable than guessing from permission grant time.
router.post('/plan-executed', (req, res) => {
  const { machine, repoPath } = req.body;
  if (!machine || !repoPath) return res.json({ ok: true });

  const normalizedIncoming = normalizeRepoPath(repoPath);
  const candidates = db
    .prepare("SELECT * FROM agents WHERE machine = ? AND parent_agent_id = ''")
    .all(machine) as Record<string, unknown>[];
  const agent = candidates.find(
    (a) => normalizeRepoPath(a.repo_path as string) === normalizedIncoming
  );

  if (!agent) return res.json({ ok: true });

  const agentId = agent.id as string;
  const io = getIO();
  const agentRoom = `agent:${agentId}`;
  const agentRoomSize = io.sockets.adapter.rooms.get(agentRoom)?.size ?? 0;
  const payload = { agentId };

  if (agentRoomSize > 0) {
    console.log(`[agents] plan_executed — emitting to ${agentRoom} (${agentRoomSize} socket(s))`);
    io.to(agentRoom).emit('plan_executed', payload);
  } else {
    const pathRoom = `ext:${machine}:${repoPath}`;
    const pathRoomSize = io.sockets.adapter.rooms.get(pathRoom)?.size ?? 0;
    if (pathRoomSize > 0) {
      console.log(`[agents] plan_executed — agent room empty, emitting to ${pathRoom} (${pathRoomSize} socket(s))`);
      io.to(pathRoom).emit('plan_executed', payload);
    } else {
      console.log(`[agents] plan_executed — no extension sockets found for agent ${agentId}`);
    }
  }

  res.json({ ok: true });
});

/**
 * The work-standard stop gate (docs/WORK-STANDARD.md).
 *
 * Called by the Stop hook on every end-of-turn. If the agent is mid-objective under the
 * standard and is stopping WITHOUT a completion report, we answer 'block' and the hook
 * feeds the reason back into the session — the agent keeps working instead of leaving a
 * half-finished task looking finished.
 *
 * Fails OPEN in every ambiguous case: unknown session, unarmed agent, no objective, or any
 * server-side error all answer 'allow'. A gate that accidentally traps agents when the
 * server hiccups would be far worse than one that occasionally misses a report.
 */
router.post('/completion-check', (req, res) => {
  const { sessionId, agentType, finalText, stopHookActive } = req.body || {};
  try {
    // Background work still running (the Stop activity, posted just before this, reconciled the
    // list — lib/background-tasks.ts): the turn paused, it did not end.
    const stopping = sessionId
      ? (agentType
          ? db.prepare('SELECT id FROM agents WHERE session_id = ? AND agent_type = ? LIMIT 1').get(sessionId, agentType)
          : db.prepare('SELECT id FROM agents WHERE session_id = ? LIMIT 1').get(sessionId)) as { id: string } | undefined
      : undefined;
    const backgroundOpen = stopping ? hasOpenBackground(stopping.id) : false;
    const decision = evaluateStop(db, {
      sessionId: sessionId || '',
      agentType: agentType || undefined,
      finalText: finalText || '',
      stopHookActive: Boolean(stopHookActive),
      backgroundOpen,
    });

    if (decision.decision === 'block') {
      console.log(`[standard] Blocking stop for session ${String(sessionId).slice(0, 8)} — no completion report filed`);
    }

    // A turn that ends by asking the human something must reach the phone. Only
    // AskUserQuestion ever set this, so an agent that simply wrote "which approach do you
    // prefer?" asked into the void — nothing surfaced, and the eventual reply was then
    // misread as a new task. Detect it here, where the final message already arrives.
    //
    // Never clobber an existing pending question: AskUserQuestion stores structured options
    // there, and overwriting them with prose would strip the tappable choices.
    // QUEUE BINDING. `cleared` is true ONLY for a valid completion block (work-standard.ts:334);
    // the cap-reached give-up and ordinary free conversation both return false. Binding to the
    // bare 'allow' would advance the queue on a give-up and on any chat in the cartridge.
    if (decision.decision === 'allow' && decision.cleared) {
      const who = db.prepare('SELECT id FROM agents WHERE session_id = ? LIMIT 1').get(sessionId) as { id: string } | undefined;
      if (who) recordQueueCompletion(who.id, true, 'work-standard completion report filed');
    }

    if (decision.decision === 'allow' && backgroundOpen && !decision.cleared) {
      // Paused on its own work: `background`, and NOT the end of the turn — no /clear typed for a
      // fresh-session step, no silence clock started, no queue advance. The next turn (when the
      // work reports back) ends the usual way. A trailing question is not surfaced either: the
      // agent is not waiting on you.
      if (stopping) db.prepare("UPDATE agents SET status = 'background' WHERE id = ? AND status IN ('working', 'idle')").run(stopping.id);
    } else if (decision.decision === 'allow') {
      const question = detectTrailingQuestion(finalText || '');
      if (question) {
        db.prepare(
          `UPDATE agents SET status = 'waiting', pending_question = ?
           WHERE session_id = ? AND TRIM(COALESCE(pending_question, '')) = ''`,
        ).run(question, sessionId);
      }
      // The turn is really over (a blocked stop keeps the agent working): anything that must only
      // be typed into an idle cartridge — the /clear that starts a run's next phase in a fresh
      // session — can go now (workflow-executor-v2 onTurnEnded).
      const ended = db.prepare('SELECT id FROM agents WHERE session_id = ? LIMIT 1').get(sessionId) as { id: string } | undefined;
      if (ended) turnEnded(ended.id);
    }

    // Any state change (cleared objective, needs_review flag, a surfaced question) must
    // reach the grid, or the dashboard keeps showing an objective the agent already closed.
    const row = db.prepare('SELECT * FROM agents WHERE session_id = ? LIMIT 1').get(sessionId) as Record<string, unknown> | undefined;
    if (row) getIO().emit('agent_updated', normalizeAgent(row));

    return res.json(decision);
  } catch (err) {
    console.error(`[standard] completion-check failed, allowing stop: ${err instanceof Error ? err.message : String(err)}`);
    return res.json({ decision: 'allow', cleared: false });
  }
});

/** Clear the needs_review flag once a human has looked at the cartridge. */
router.post('/:id/clear-review', (req, res) => {
  const agent = db.prepare('SELECT * FROM agents WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  db.prepare("UPDATE agents SET standard_state = '', standard_blocks = 0 WHERE id = ?").run(req.params.id);
  const updated = db.prepare('SELECT * FROM agents WHERE id = ?').get(req.params.id) as Record<string, unknown>;
  getIO().emit('agent_updated', normalizeAgent(updated));
  res.json({ ok: true });
});

// Get available context options for the Send Context popup
router.get('/:id/context-options', (req, res) => {
  const agent = db.prepare('SELECT * FROM agents WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
  if (!agent) return res.status(404).json({ error: 'Agent not found' });

  const project = (agent.repo_name as string) || '';
  if (!project) return res.json({ sessions: [], hasDetails: false });

  const sessions = db.prepare(
    "SELECT id, started_at, summary, branch FROM sessions WHERE project = ? AND status = 'summarized' AND summary != '' ORDER BY started_at DESC LIMIT 10"
  ).all(project) as { id: string; started_at: string; summary: string; branch: string }[];

  // From the registry, not a fourth hand-written list. Three of the four files it used to
  // name are retired — see lib/knowledge-files.ts.
  const hasContent: Record<string, boolean> = {};
  for (const f of KNOWLEDGE_FILES) {
    const row = db.prepare(
      'SELECT content FROM project_knowledge WHERE project = ? AND filename = ?'
    ).get(project, f) as { content: string } | undefined;
    hasContent[f] = !!(row?.content?.trim());
  }

  res.json({
    sessions: sessions.map((s) => ({
      id: s.id,
      startedAt: s.started_at,
      summary: s.summary.slice(0, 200),
      branch: s.branch,
    })),
    hasDetails: hasContent['details.md'],
  });
});

// Manually send selective project context to an agent
router.post('/:id/send-context', (req, res) => {
  const agent = db.prepare('SELECT * FROM agents WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
  if (!agent) return res.status(404).json({ error: 'Agent not found' });

  const project = (agent.repo_name as string) || '';
  if (!project) return res.status(400).json({ error: 'No project associated with agent' });

  const { sessionIds, includeDetails } = req.body || {};

  // If no selections provided, fall back to full context
  if (!sessionIds && !includeDetails) {
    injectProjectContext(req.params.id, project);
  } else {
    const context = buildSelectiveContext(project, { sessionIds, includeDetails });
    if (context) {
      sendCommandToAgent(req.params.id, context, false);
    }
  }
  res.json({ ok: true });
});

function renderAgentRecoveryPrompt(agent: Record<string, unknown>, rows: MessageRow[], sessionId: string): string {
  const activeObjective = ((agent.active_objective as string) || '').trim();
  const repoName = ((agent.repo_name as string) || '').trim();
  const repoPath = ((agent.repo_path as string) || '').trim();
  const lastMessage = ((agent.last_message as string) || '').trim();

  const header = [
    '--- recovered cartridge state ---',
    `Cartridge: ${repoName || agent.name || agent.id}`,
    repoPath ? `Repo path: ${repoPath}` : '',
    sessionId ? `Recovered session id: ${sessionId}` : '',
    activeObjective ? `Last active objective:\n${activeObjective}` : '',
    lastMessage ? `Last assistant summary:\n${lastMessage.slice(0, 1000)}` : '',
    '--- end recovered cartridge state ---',
  ].filter(Boolean).join('\n\n');

  return `${header}\n\n${renderReplayContext(rows, { verbatimTurns: 16, maxChars: 18_000 })}`;
}

// Resume an ordinary ad hoc cartridge session. Unlike workflow recovery, this
// has no workflow step/objective row, so it replays the latest captured session
// plus the last dashboard command tracked as active_objective.
router.post('/:id/recover-session', (req, res) => {
  const agent = db.prepare('SELECT * FROM agents WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  const requestedSessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : '';
  const sessionId = requestedSessionId
    || (agent.recovery_session_id as string)
    || (agent.session_id as string)
    || ((db.prepare(
      'SELECT session_id FROM messages WHERE agent_id = ? ORDER BY ts DESC LIMIT 1',
    ).get(req.params.id) as { session_id?: string } | undefined)?.session_id || '');

  if (!sessionId) {
    return res.status(400).json({ error: 'No captured transcript is available for this cartridge' });
  }

  // An OFFLINE cartridge used to end here with "relaunch it yourself, then come back". There is
  // nothing to inject a replay into when nothing is running — but the machine's runner can open
  // the terminal AND resume the real session in one step, which is strictly better than what a
  // replay could have offered even if a session had been running. Replay stays the fallback for
  // an engine with no native resume, and for when no runner can be reached.
  // LIVENESS, NOT THE STATUS COLUMN. `status` lags by design — the sweep walks
  // working → idle → offline over minutes — so a cartridge you exited seconds ago still reads
  // `idle`. Taking the online path then injects a replay into a session that no longer exists,
  // it fails with "no command channel", and the person is told to relaunch by hand: the exact
  // dead end this route was fixed to remove. The socket is the truth and it drops instantly.
  const isLive = hasActiveSocket(req.params.id);
  if (!isLive) {
    db.prepare(
      `UPDATE agents
       SET recovery_status = CASE WHEN recovery_status = '' THEN 'interrupted' ELSE recovery_status END,
           recovery_session_id = ?
       WHERE id = ?`,
    ).run(sessionId, req.params.id);

    const relaunch = relaunchSessionNatively(agent, sessionId);
    if (relaunch.ok) {
      db.prepare(
        `UPDATE agents SET recovery_status = 'recovering', interrupted_at = COALESCE(interrupted_at, ?) WHERE id = ?`,
      ).run(new Date().toISOString(), req.params.id);
      return res.json({
        ok: true,
        relaunched: true,
        sessionId,
        note: 'A terminal is opening on that machine, resuming the session natively. '
          + 'It will reconnect on its own — no replay needed.',
      });
    }
    return res.status(409).json({
      error: `Could not relaunch this cartridge automatically (${relaunch.reason}). `
        + 'Start it yourself, then retry Resume session.',
      delivered: false,
      relaunched: false,
    });
  }

  const rows = db.prepare(
    'SELECT role, content, seq FROM messages WHERE agent_id = ? AND session_id = ? ORDER BY seq ASC',
  ).all(req.params.id, sessionId) as MessageRow[];

  const prompt = renderAgentRecoveryPrompt(agent, rows, sessionId);
  const command = sendCommandToAgent(req.params.id, prompt, true, undefined, { trackObjective: false });
  if (!command) return res.status(404).json({ error: 'Agent not found' });
  if (noChannel(command)) {
    db.prepare(
      `UPDATE agents SET recovery_status = 'interrupted', recovery_session_id = ? WHERE id = ?`,
    ).run(sessionId, req.params.id);
    return res.status(409).json({
      error: 'No command channel is connected for this cartridge. Relaunch the terminal first, then retry Resume session.',
      delivered: false,
    });
  }

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE agents
     SET recovery_status = 'recovered',
         recovery_session_id = ?,
         interrupted_at = COALESCE(interrupted_at, ?)
     WHERE id = ?`,
  ).run(sessionId, now, req.params.id);

  const updated = db.prepare('SELECT * FROM agents WHERE id = ?').get(req.params.id) as Record<string, unknown>;
  const normalized = normalizeAgent(updated);
  getIO().emit('agent_updated', normalized);
  // Handed to the inbox: recovered unless the inbox turns it down, which puts the offer back.
  if (inboxPending(command)) {
    void whenInboxSettles(command.id)?.then((out) => {
      if (out.ok) return;
      db.prepare(`UPDATE agents SET recovery_status = 'interrupted' WHERE id = ? AND recovery_status = 'recovered'`)
        .run(req.params.id);
    });
  }
  res.json({ ok: true, reason: 'dispatched transcript replay', sessionId, promptChars: prompt.length });
});

// Dismiss the resume offer without replaying anything — "this interruption doesn't need
// resuming." Marks recovery_status = 'dismissed', which the dashboard reads as "hide the
// Resume banner". Deliberately does NOT clear active_objective or the recovery session id:
// dismissal is about the offer, not the history, and a genuinely NEW interruption
// (markAgentSessionInterrupted) still re-flags a dismissed agent back to 'interrupted'. Any
// new command (send-command) resets recovery_status to '' — so this never sticks past the
// next real use of the cartridge.
router.post('/:id/dismiss-recovery', (req, res) => {
  const agent = db.prepare('SELECT id FROM agents WHERE id = ?').get(req.params.id) as { id: string } | undefined;
  if (!agent) return res.status(404).json({ error: 'Agent not found' });

  db.prepare(
    `UPDATE agents SET recovery_status = 'dismissed', interrupted_at = NULL WHERE id = ?`,
  ).run(req.params.id);

  const updated = db.prepare('SELECT * FROM agents WHERE id = ?').get(req.params.id) as Record<string, unknown>;
  const normalized = normalizeAgent(updated);
  getIO().emit('agent_updated', normalized);
  res.json({ ok: true });
});

// Delete an agent (cascade related records)
router.delete('/:id', (req, res) => {
  deleteAgentCascade(req.params.id);
  res.status(204).send();
});

/**
 * The cartridge's live sessions (lib/cartridge-sessions.ts). Usually one. Each `id` is an
 * address: pass it as `sessionId` to POST /api/commands/send to reach exactly that session.
 */
router.get('/:id/sessions', (req, res) => {
  if (!db.prepare('SELECT 1 FROM agents WHERE id = ?').get(req.params.id)) return res.status(404).json({ error: 'Agent not found' });
  res.json(listSessions(req.params.id));
});

/** Mark the session that gets workflow steps and prompts when no session is named. */
router.post('/:id/sessions/:sessionId/primary', (req, res) => {
  if (!db.prepare('SELECT 1 FROM agents WHERE id = ?').get(req.params.id)) return res.status(404).json({ error: 'Agent not found' });
  if (!markPrimary(req.params.id, req.params.sessionId)) {
    return res.status(409).json({ error: 'That is not a live session of this cartridge', sessions: listSessions(req.params.id) });
  }
  res.json(listSessions(req.params.id));
});

function normalizeAgent(row: Record<string, unknown>): Agent {
  const mode = (row.agent_mode ?? 'manual') as Agent['mode'];
  return {
    id: row.id as string,
    name: row.name as string,
    machine: row.machine as string,
    repoPath: (row.repo_path ?? row.repoPath ?? '') as string,
    repoName: (row.repo_name ?? row.repoName ?? '') as string,
    branch: (row.branch ?? '') as string,
    currentTask: (row.current_task ?? row.currentTask ?? '') as string,
    status: (row.status ?? 'idle') as Agent['status'],
    trustMode: mode === 'trust',
    plansIncluded: Boolean(row.plans_included),
    mode,
    agentType: ((row.agent_type ?? row.agentType ?? 'claude') as AgentType),
    lastSeen: (row.last_seen ?? row.lastSeen ?? '') as string,
    sessionId: (row.session_id ?? row.sessionId ?? '') as string,
    lastMessage: (row.last_message ?? row.lastMessage ?? '') as string,
    pendingQuestion: (row.pending_question ?? '') as string,
    dismissedAt: (row.dismissed_at ?? '') as string,
    recoveryStatus: ((row.recovery_status ?? '') as string) as Agent['recoveryStatus'],
    interruptedAt: (row.interrupted_at ?? '') as string,
    activeObjective: (row.active_objective ?? '') as string,
    standardState: ((row.standard_state ?? '') as string) as Agent['standardState'],
    // Which model this cartridge runs. The capability router looks a profile up by
    // this id, so an agent whose model is unknown routes every function to frontier.
    model: (row.model ?? '') as string,
    // Work still running after the turn ended (status 'background') — lib/background-tasks.ts.
    background: row.id ? openBackgroundTasks(String(row.id)) : [],
    // Its live sessions — more than one when several terminals of this engine share the repo.
    sessions: row.id ? listSessions(String(row.id)) : [],
    // A terminal's own agent (lib/session-agents.ts): the cartridge it belongs to, and its session.
    parentAgentId: (row.parent_agent_id ?? '') as string,
    seatSession: (row.seat_session ?? '') as string,
    // What this terminal is on — its last prompt, else its first — so a picker can say which window it is.
    seatLabel: row.seat_session ? seatLabelOf(String(row.parent_agent_id ?? ''), String(row.seat_session)) : '',
  };
}

/**
 * Which window a terminal is, in words the person recognises: the confer it is in, else the last
 * prompt a PERSON gave it. What NeonCore or a peer sent it ("[NeonCore …]", "[Message from …]", a
 * pasted request) says nothing about which window it is, so it is never the label.
 */
function seatLabelOf(parentId: string, sessionId: string): string {
  const listed = listSessions(parentId).find((x) => x.id === sessionId);
  if (listed?.labelSource === 'confer') return listed.label;
  // A confer of terminals names the terminal's own agent as its participant.
  const seatId = `${parentId}~${sessionId}`;
  const confer = db.prepare("SELECT task FROM confer_sessions WHERE status = 'running' AND participant_ids LIKE ? ORDER BY created_at DESC LIMIT 1")
    .get(`%"${seatId}"%`) as { task?: string } | undefined;
  if (confer?.task) {
    const task = confer.task.replace(/^\[Output from previous step:[^\]]*\]\s*/, '').replace(/^NEXT:\s*(Confer:\s*)?/, '').replace(/\s+/g, ' ').trim();
    return `Confer: ${task.slice(0, 50)}`;
  }
  const r = db.prepare('SELECT last_prompt, first_prompt FROM cartridge_sessions WHERE id = ?').get(sessionId) as { last_prompt?: string; first_prompt?: string } | undefined;
  const byPerson = (t?: string) => {
    const v = String(t || '').trim();
    return v && !/^[[<]/.test(v) ? v.replace(/\s+/g, ' ').slice(0, 60) : '';
  };
  return byPerson(r?.last_prompt) || byPerson(r?.first_prompt);
}

export default router;
