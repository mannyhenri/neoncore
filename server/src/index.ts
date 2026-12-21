import themesRouter from './routes/themes.js';
import { themeMiddleware, setPublicDir } from './lib/custom-themes.js';
import mobileRouter from './routes/mobile.js';
import logsRouter from './routes/logs.js';
import { installConsoleCapture } from './lib/log-stream.js';
// THE LOGS: NeonCore's own console goes into the Logs section too (lib/log-stream.ts). Not under test.
if (process.env.NODE_ENV !== 'test') installConsoleCapture();
import express from 'express';
import { redispatchOrphanedSteps } from './lib/step-session-guard.js';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer } from 'http';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
import { initWebSocket } from './ws.js';
import agentsRouter from './routes/agents.js';
import activityRouter from './routes/activity.js';
import permissionsRouter from './routes/permissions.js';
import trustRouter from './routes/trust.js';
import commandsRouter from './routes/commands.js';
import memoryRouter from './routes/memory.js';
import settingsRouter from './routes/settings.js';
import reposRouter from './routes/repos.js';
import githubRouter from './routes/github.js';
import conferRouter from './routes/confer.js';
import { startConferConductor } from './lib/confer-conductor.js';
import queueRouter from './routes/queue.js';
import { startQueueRunner } from './lib/queue-runner.js';
import gitRouter from './routes/git.js';
import workflowsRouter from './routes/workflows.js';
import journalRouter from './routes/journal.js';
import commandTemplatesRouter from './routes/command-templates.js';
import virtualCartridgesRouter from './routes/virtual-cartridges.js';
import toolsRouter from './routes/tools.js';
import goalsRouter from './routes/goals.js';
import goalPilotsRouter from './routes/goal-pilots.js';
import needsYouRouter from './routes/needs-you.js';
import testBuildsRouter from './routes/test-builds.js';
import ledgerRouter from './routes/ledger.js';
import { startGoalPilotRunner } from './lib/goal-pilot-runner.js';
import { startPlanSync } from './lib/plan-sync.js';
import projectsRouter from './routes/projects.js';
import roadmapRouter from './routes/roadmap.js';
import qaRouter, { recorderRouter as qaRecorderRouter } from './routes/qa.js';
import { startQaEngine } from './lib/qa/engine.js';
import triageRouter, { triageWebhook } from './routes/triage.js';
import { startTriageEngine } from './lib/triage/engine.js';
import { startSilentRequestSweep } from './lib/request-silence.js';
import mailRouter from './routes/mail.js';
import { startMailIntake } from './lib/mail/intake.js';
import testerRouter, { testerPublicRouter } from './routes/tester.js';
import { startTesterEngine } from './lib/tester/engine.js';
import { resumeTunnel, stopTunnelOnExit } from './lib/tester/tunnel.js';
import { releasePreviewProcesses } from './lib/tester/previews.js';
import { stopAllInstances } from './lib/qa/instances.js';
import { setPreviewServerPort } from './lib/tester/preview-gate.js';
import { openBackgroundTasks, sweepBackgroundDeadlines, sweepQuietWorking } from './lib/background-tasks.js';
import designSystemRouter from './routes/design-system.js';
import rewardsRouter from './routes/rewards.js';
import projectImportsRouter from './routes/project-imports.js';
import briefingsRouter from './routes/briefings.js';
import objectivesRouter from './routes/objectives.js';
import projectReadinessRouter from './routes/project-readiness.js';
import mockupsRouter from './routes/mockups.js';
import designAssetsRouter from './routes/design-assets.js';
import heartbeatsRouter from './routes/heartbeats.js';
import tasksRouter from './routes/tasks.js';
import pushRouter from './routes/push.js';
import machinesRouter from './routes/machines.js';
import peersRouter from './routes/peers.js';
import { fleetAuth, ensureFleetToken, getAuthMode, writeTokenFile, TOKEN_FILE } from './lib/auth.js';
import { findZombies } from './lib/zombie-reaper.js';
import { findDeadInboxes, markUnreachable } from './lib/dead-inbox.js';
import { startStuckDetector } from './stuck-detector.js';
import { startMemoryAnalyzer } from './memory-analyzer.js';
import { startWorkflowExecutorV2 } from './lib/workflow-executor-v2.js';
import { startHeartbeatScheduler, stopHeartbeatScheduler } from './lib/heartbeat-scheduler.js';
import { endSession } from './lib/session-manager.js';
import { reconcileInterruptedSteps } from './lib/recovery.js';
import { startCleanupScheduler } from './lib/cleanup-scheduler.js';
import { runFirstLaunchSetup } from './lib/first-launch.js';
import { apiErrorHandler } from './lib/async-route.js';
import { markAgentSessionInterrupted } from './lib/agent-session-state.js';
import { getServerBaseUrl } from './lib/server-url.js';

const PORT = parseInt(process.env.PORT || '4040');
const app = express();
const server = createServer(app);

// Middleware
//
// CORS MUST STAY OPEN. Federation is cross-origin by definition: the web app served by
// the desktop server talks directly to the studio server, and a browser will block that
// the moment an origin allowlist appears here. The bearer token is the gate, not the
// origin — an allowlist adds no security over a shared secret and silently breaks the
// merged grid. Do not "harden" this without replacing the auth model first.
// The ONE exception: the tester routes (/api/t/*, routes/tester.ts) answer CORS themselves, for the
// project's registered app origins only — they are the part reachable from outside, through the tunnel.
const openCors = cors();
app.use((req, res, next) => (req.path.startsWith('/api/t/') ? next() : openCors(req, res, next)));
// Bug Triage's Jira webhook (routes/triage.ts): the RAW body, for its HMAC signature — so before the
// JSON parser — and before fleet auth, since Jira cannot hold the fleet token (the signature is its credential).
app.post('/api/triage/webhook/:sourceId', express.raw({ type: '*/*', limit: '2mb' }), (req, res) => { void triageWebhook(req, res); });
// THEMES: a replaced picture or sound is sent whole (up to 20 MB, base64) — its own, larger limit, ahead of the general one.
app.use('/api/themes', express.json({ limit: '30mb' }), themesRouter);
app.use(express.json({ limit: '25mb' }));

// Request logging
app.use((req, _res, next) => {
  if (req.method !== 'GET') {
    console.log(`[api] ${req.method} ${req.path}`);
  }
  next();
});

// Fleet auth. Mounted before the routes and after the body parser, so a rejected request
// costs nothing downstream. Permissive by default — see lib/auth.ts for why flipping
// straight to strict is a fleet-wide outage.
app.use(fleetAuth());

// Routes
app.use('/api/agents', agentsRouter);
app.use('/api/activity', activityRouter);
app.use('/api/permissions', permissionsRouter);
app.use('/api/trust', trustRouter);
app.use('/api/commands', commandsRouter);
app.use('/api/agents', memoryRouter);
app.use('/api/settings', settingsRouter);
app.use('/api/repos', reposRouter);
app.use('/api/github', githubRouter);
app.use('/api/confer', conferRouter);
app.use('/api/queue', queueRouter);
app.use('/api/git', gitRouter);
app.use('/api/workflows', workflowsRouter);
app.use('/api/journal', journalRouter);
app.use('/api/command-templates', commandTemplatesRouter);
app.use('/api/virtual-cartridges', virtualCartridgesRouter);
app.use('/api/tools', toolsRouter);
app.use('/api/goals', goalsRouter);
// Project → features: a feature is a goal row filed under a project. Same router, the new name.
app.use('/api/features', goalsRouter);
app.use('/api/goal-pilots', goalPilotsRouter);
// Everything waiting on the person, from state (lib/needs-you.ts) — the bell is events and can be missed.
app.use('/api/needs-you', needsYouRouter);
// Delivery profile, test builds and their test sheets (lib/test-builds.ts).
app.use('/api/test-builds', testBuildsRouter);
// The verification ledger and where the time went (lib/verification-ledger.ts, lib/step-time.ts) — read-only.
app.use('/api/ledger', ledgerRouter);
app.use('/api/projects', projectsRouter);
app.use('/api/roadmap', roadmapRouter);
// The QA section (docs/plans/qa-section.md): tests, runs, findings, repairs, the recorder.
app.use('/api/qa', qaRouter);
app.use('/qa', qaRecorderRouter);
// Bug Triage (docs/plans/bug-triage.md): Jira bugs worked through triage → fix → PR.
app.use('/api/triage', triageRouter);
// Email intake (docs/plans/email-intake.md): a mailbox whose mail becomes bugs and features.
app.use('/api/mail', mailRouter);
// The tester loop (lib/tester/*): /api/t is the testers' side (key-checked, auth-exempt), /api/tester the owner's.
app.use('/api/t', testerPublicRouter);
app.use('/api/tester', testerRouter);
app.use('/api/design-system', designSystemRouter);
app.use('/api/rewards', rewardsRouter);
app.use('/api/logs', logsRouter);
// The phone app's over-the-air updates (lib/mobile-updates.ts).
app.use('/api/mobile', mobileRouter);
app.use('/api/project-imports', projectImportsRouter);
app.use('/api/briefings', briefingsRouter);
app.use('/api/objectives', objectivesRouter);
app.use('/api/project-readiness', projectReadinessRouter);
app.use('/api/mockups', mockupsRouter);
app.use('/api/design-assets', designAssetsRouter);
app.use('/api/heartbeats', heartbeatsRouter);
app.use('/api/tasks', tasksRouter);
app.use('/api/push', pushRouter);
app.use('/api/machines', machinesRouter);
app.use('/api/peers', peersRouter);

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Serve built dashboard (production mode)
// After `npm run build --workspace=dashboard`, static files land in server/public/
const publicDir = path.join(__dirname, '..', 'public');
// Hashed assets get long cache; index.html must always be fresh
// A theme of your own in use: its replaced pictures and sounds at the originals' addresses (lib/custom-themes.ts).
setPublicDir(publicDir);
app.use(themeMiddleware());
app.use(express.static(publicDir, {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    }
  },
}));
app.get('*', (_req, res, next) => {
  // Only serve index.html for non-API routes (SPA fallback)
  if (_req.path.startsWith('/api') || _req.path.startsWith('/socket.io')) {
    return next();
  }
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.sendFile(path.join(publicDir, 'index.html'));
});

// Last: anything a route threw (or an async route rejected) answers as JSON, not a hang or an HTML stack page.
app.use(apiErrorHandler);

// Initialize WebSocket
initWebSocket(server);

// Import db to ensure schema is created
import db from './db.js';
import { getIO as getSocketIO, hasActiveSocket } from './ws.js';

// working → idle after 2min of no tool activity — the BACKSTOP. A turn's end normally flips
// the status at once (routes/agents.ts `turnEnded`, from the Stop hooks); this catches an engine
// or a crash that never says so. A *display* state, not a death sentence — an idle agent stays
// visible in the grid.

// Zombie reaping policy lives in lib/zombie-reaper.ts — the threshold now depends on
// whether the agent type can report its own death at all.

function emitAgentUpdate(row: Record<string, unknown>) {
  const mode = ((row.agent_mode as string) ?? 'manual') as import('./types.js').AgentMode;
  getSocketIO().emit('agent_updated', {
    id: row.id as string,
    name: row.name as string,
    machine: row.machine as string,
    repoPath: (row.repo_path as string) ?? '',
    repoName: (row.repo_name as string) ?? '',
    branch: (row.branch as string) ?? '',
    currentTask: (row.current_task as string) ?? '',
    status: (row.status as string ?? 'idle') as import('./types.js').Agent['status'],
    trustMode: mode === 'trust',
    plansIncluded: Boolean((row as Record<string,unknown>).plans_included),
    mode,
    agentType: ((row.agent_type as string) ?? 'claude') as import('./types.js').AgentType,
    lastSeen: (row.last_seen as string) ?? '',
    sessionId: (row.session_id as string) ?? '',
    lastMessage: (row.last_message as string) ?? '',
    pendingQuestion: (row.pending_question as string) ?? '',
    dismissedAt: (row.dismissed_at as string) ?? '',
    recoveryStatus: ((row.recovery_status as string) ?? '') as import('./types.js').Agent['recoveryStatus'],
    interruptedAt: (row.interrupted_at as string) ?? '',
    activeObjective: (row.active_objective as string) ?? '',
    standardState: ((row.standard_state as string) ?? '') as '' | 'needs_review',
    background: openBackgroundTasks(row.id as string),
  });
}

setInterval(() => {
  // working → idle (or → background, with background work open) after IDLE_THRESHOLD_MS of no
  // activity — lib/background-tasks.ts sweepQuietWorking. It never touches last_seen.
  for (const id of sweepQuietWorking()) {
    const row = db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as Record<string, unknown>;
    if (row) emitAgentUpdate(row);
  }

  // Background work past its time limit: closed as overran, the cartridge back to idle (where the
  // reaper and recovery rules apply again), an alert raised. Until then a `background` cartridge
  // is left alone by every sweep here — it is quiet because its work is running, not because it
  // died (lib/background-tasks.ts).
  try {
    for (const id of sweepBackgroundDeadlines()) {
      const row = db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as Record<string, unknown>;
      if (row) emitAgentUpdate(row);
    }
  } catch (err) { console.error('[background] deadline sweep failed:', err); }

  // Zombie reaper. Sessions that died without firing any of the real death signals would
  // otherwise sit in the grid until the threshold expires — for hooks-only agents that
  // cannot report death at all, that used to mean a full day of ghosts.
  // Proof rather than a timer: a cartridge whose inbox process is gone and that holds no relay
  // socket cannot receive work, however recently it was seen. See lib/dead-inbox.ts.
  for (const id of findDeadInboxes(db, { hasActiveSocket })) markUnreachable(id, 'dead-inbox');

  for (const zombie of findZombies(db, { hasActiveSocket })) {
    markAgentSessionInterrupted(zombie.id, 'zombie');
    endSession(zombie.id);
    db.prepare("UPDATE agents SET status = 'offline' WHERE id = ?").run(zombie.id);
    const row = db.prepare('SELECT * FROM agents WHERE id = ?').get(zombie.id) as Record<string, unknown>;
    if (row) emitAgentUpdate(row);
    console.log(
      `[zombie] Agent ${zombie.id} (${zombie.agentType}) reaped — quiet for ` +
        `${Math.round(zombie.ageMs / 60000)}min, threshold ${Math.round(zombie.thresholdMs / 60000)}min, no socket`,
    );
  }

  // Recovery backstop: now that offline agents are marked, flag any running
  // steps stranded by a dead agent as interrupted (the relay's SIGTERM POST is
  // the fast path; this catches crashes where that POST never landed).
  try { reconcileInterruptedSteps(); } catch (err) { console.error('[recovery] reconcile failed:', err); }
}, 30_000); // Check every 30 seconds

// Expire pending permissions that no agent is waiting on any more.
//
// This MUST outlive the agent's own wait. Claude Code kills the permission hook at the timeout
// agent/install.py registers (PERMISSION_HOOK_TIMEOUT_SECONDS, 3600s); the hook gives up a little
// before that and POSTs /api/permissions/:id/abandon, which closes the question at once. This
// sweep is the backstop for a hook that died without saying so. It used to be 15 minutes over a
// 10-minute hook: a question swept while a hook still waits is unanswerable from the app.
const PERMISSION_TTL_MS = 65 * 60 * 1000;

/**
 * `agents.pending_question` is set by the hook when AskUserQuestion fires. Nothing used
 * to clear it, so cartridges showed "❓ <already-answered question>" forever, and the
 * detail screen pointed at an approvals inbox that had nothing in it. The invariant is
 * simple: a question banner is only meaningful while a permission is actually open to
 * answer. Enforce it rather than trusting every write path to clean up after itself.
 */
function clearOrphanedQuestions(): number {
  return db.prepare(
    `UPDATE agents SET pending_question = ''
      WHERE pending_question != ''
        AND id NOT IN (SELECT agent_id FROM permissions WHERE status = 'pending')`
  ).run().changes;
}

/**
 * The session race: a step whose prompt went into a cartridge session that has since been
 * replaced. Neither `delivered` nor `last_seen` can see it — the first means only that a socket
 * accepted the emit, the second is a relay heartbeat that stays fresh with no engine attached.
 * Every 60s, re-send those steps to the live session. See lib/step-session-guard.ts.
 */
setInterval(() => {
  try {
    const resent = redispatchOrphanedSteps();
    if (resent.length) console.log(`[session-guard] re-sent ${resent.length} orphaned step(s)`);
  } catch (err) {
    console.error('[session-guard] sweep failed:', err);
  }
}, 60_000);

setInterval(() => {
  const cutoff = new Date(Date.now() - PERMISSION_TTL_MS).toISOString();
  const expired = db.prepare(
    `UPDATE permissions SET status = 'expired', decided_at = ? WHERE status = 'pending' AND created_at < ?`
  ).run(new Date().toISOString(), cutoff);
  if (expired.changes > 0) {
    console.log(`[cleanup] Expired ${expired.changes} stale pending permission(s)`);
    getSocketIO().emit('permissions_expired', { count: expired.changes });
  }
  const cleared = clearOrphanedQuestions();
  if (cleared > 0) console.log(`[cleanup] Cleared ${cleared} orphaned question banner(s)`);
}, 120_000);

// Also on boot — a crash mid-question would otherwise leave the banner stuck forever.
{
  const cleared = clearOrphanedQuestions();
  if (cleared > 0) console.log(`[startup] Cleared ${cleared} orphaned question banner(s)`);
}

// Last-resort backstops. Several schedulers run inside setInterval callbacks, where an
// unhandled synchronous throw is an uncaught exception that takes the whole process down —
// and since the offending row is still there on restart, it crash-loops. NeonCore is the
// thing that watches everything else; it must not be the first thing to die. Log loudly
// and keep serving rather than exiting.
process.on('uncaughtException', (err) => {
  console.error('[fatal] Uncaught exception — server staying up:', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[fatal] Unhandled promise rejection — server staying up:', reason);
});

// ── Channels ────────────────────────────────────────────────────────────────
//
// Registered BEFORE any service that can raise a notice. startStuckDetector() below can fire
// within its first tick, and a notice raised before its channels exist fans out to nobody —
// which looks exactly like a channel that is misconfigured, and is the harder bug of the two.
//
// Registering an unconfigured channel is correct and deliberate: `isConfigured()` is checked
// per send, so configuring it and restarting is all it takes to light one up.
registerChannel(apnsChannel);
// The OS notification centre of the machine running NeonCore — works with no dashboard open.
registerChannel(desktopChannel);

// Commands and actions register against the shared, driver-agnostic registry.
registerRemoteCommands();
registerAttentionActions();
registerPermissionActions();   // answer a question or approve a plan from any channel

console.log(`[channels] registered: ${listChannels().map((c) => `${c.name}${c.isConfigured() ? '' : ' (not configured)'}`).join(', ')}`);

// Start stuck detector and memory analyzer
startStuckDetector();
startMemoryAnalyzer();
startCleanupScheduler();
startQaEngine();
startTriageEngine();
startSilentRequestSweep();
startMailIntake();
startTesterEngine();
setPreviewServerPort(PORT);
void resumeTunnel(PORT);
process.on('exit', stopTunnelOnExit);
// Previews are NOT stopped with NeonCore: their apps keep serving and the next start adopts them.
process.on('exit', releasePreviewProcesses);
process.on('exit', stopAllInstances);   // QA's per-test app instances (lib/qa/instances.ts)
startWorkflowExecutorV2();
// Reports written before delivery existed are on the cartridge's disk, complete, and were
// never asked for. One scan on boot brings them into the journal. Idempotent: a report already
// stored is skipped, so this costs nothing on every subsequent start.
try {
  const recovered = backfillReportsFromDisk();
  if (recovered > 0) console.log(`[reports] Recovered ${recovered} report(s) from cartridge disks`);
} catch (err) {
  console.error('[reports] disk backfill failed:', err);
}
// Features imported before goals.area existed carry their area only as "Area: …" in the
// description; lift it into the field so the spec can group them. Idempotent.
try {
  const lifted = backfillFeatureAreas();
  if (lifted > 0) console.log(`[spec] Gave ${lifted} imported feature(s) their area`);
} catch (err) {
  console.error('[spec] area backfill failed:', err);
}
// Runs created BEFORE the report step was exempted from confer conversion are still holding the
// broken shape, and a pending one will reproduce the bug the moment its run advances — on fixed
// code. Repairing at boot is the other half of that fix. Idempotent; see the module note.
try {
  repairConferredReportSteps(db);
} catch (err) {
  console.error('[reports] un-confer repair failed:', err);
}

startHeartbeatScheduler();
startGoalPilotRunner();
startPlanSync();   // each project's plan, kept in its repo's neoncore/ folder
startConferConductor();
  startQueueRunner();

// N3: fan attention events out as notices. Started AFTER the channels are registered — a
// sweep that runs before them would compute the right answer and have
// nowhere to send it, and its dedupe key would then swallow the repeat.
startAttentionNotifier();

// Graceful shutdown — stop the schedulers that own intervals.
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => stopAttentionNotifier());
  process.on(sig, () => {
    console.log(`[shutdown] ${sig} received — stopping schedulers`);
    stopHeartbeatScheduler();
    process.exit(0);
  });
}

// Recover from a crash on boot: flag steps left mid-run by the previous process.
// (Most take effect once the sweep marks their dead agents offline; this call
// catches any agent already persisted as offline.)
try { reconcileInterruptedSteps(); } catch (err) { console.error('[recovery] startup reconcile failed:', err); }

// Get local IP for display
import os from 'os';
import { registerChannel, listChannels } from './lib/channels.js';
import { apnsChannel } from './lib/channels/apns.js';
import { desktopChannel } from './lib/channels/desktop.js';
import { registerRemoteCommands } from './lib/remote-commands.js';
import { registerAttentionActions, startAttentionNotifier, stopAttentionNotifier } from './lib/attention-notifier.js';
import { registerPermissionActions } from './routes/permissions.js';
import { backfillReportsFromDisk } from './routes/workflows.js';
import { backfillFeatureAreas } from './lib/project-import.js';
import { repairConferredReportSteps } from './lib/workflow-report-repair.js';
function getLocalIP(): string {
  const interfaces = os.networkInterfaces();
  for (const devName of Object.keys(interfaces)) {
    for (const iface of interfaces[devName] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return 'localhost';
}

// Graceful port-conflict handling
server.on('error', async (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    try {
      const res = await fetch(`http://localhost:${PORT}/api/health`);
      const data = await res.json() as { status?: string };
      if (data.status === 'ok') {
        console.log(`[startup] NeonCore already running on port ${PORT}, piggybacking`);
        process.exit(0);
      }
    } catch { /* not NeonCore */ }
    console.error(`[startup] Port ${PORT} is in use by another process`);
    process.exit(1);
  }
});

server.listen(PORT, '0.0.0.0', () => {
  const localIP = getLocalIP();
  // Advertise the mDNS name FIRST and label it "Reachable": it is what off-box
  // agents, confer callbacks and workflow webhooks should be given. The IP is a
  // DHCP lease that changes, silently breaking any config that pinned it, so it
  // is shown only as a fallback for clients that can't resolve .local names.
  // Generate the fleet token on first launch. A secret nobody ever saw is useless — the
  // whole point is that you can copy it onto the next machine — so a freshly generated
  // one is printed in full, once, right here in the startup box.
  const { token, generated, adopted } = ensureFleetToken();
  // Publish it where hooks and the relay can read it. They are spawned by Claude Code and
  // launchd, not by this process, so an env var set for `npm start` never reaches them —
  // and without this every machine is a manual copy step that fails silently at 401.
  const published = writeTokenFile(token);
  const lines = [
    'NeonCore Server',
    '',
    `Reachable: ${getServerBaseUrl()}`,
    `Local:     http://localhost:${PORT}`,
    `Fallback:  http://${localIP}:${PORT}`,
    '',
    'Give other machines the Reachable URL — the',
    'IP is a DHCP lease and will eventually change.',
    '',
    `Fleet auth: ${getAuthMode()}`,
    ...(published ? [`Token file: ${TOKEN_FILE}`] : []),
    ...(generated
      ? [
          '',
          'A fleet token was generated for this server:',
          '',
          `  ${token}`,
          '',
          'Give every other server, client and agent the SAME',
          'token. It is shown in full only this once — after',
          'this it is redacted from the settings API.',
        ]
      : adopted
        ? ['Fleet token: adopted from the environment and saved.', 'This server has joined your existing fleet.']
        : ['Fleet token: configured (redacted)']),
  ];
  const width = Math.max(...lines.map((l) => l.length)) + 6;
  const box = [
    `╔${'═'.repeat(width)}╗`,
    ...lines.map((l) => `║   ${l.padEnd(width - 3)}║`),
    `╚${'═'.repeat(width)}╝`,
  ].map((l) => `  ${l}`).join('\n');
  console.log(`\n${box}\n`);

  // Install Claude Code hooks on the local machine on first launch
  runFirstLaunchSetup(PORT);
});
