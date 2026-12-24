/**
 * Workflow V2 Executor — Canvas step-based workflows
 *
 * Polls running V2 workflows and executes steps based on dependency resolution.
 * Steps at the same level run in parallel; sequential steps wait for dependencies.
 * Every step dispatches a natural language command to a Claude Code agent.
 */
import { attentionKind } from './notification-kind.js';
import { emitRunFinished, emitRunHeld } from './run-events.js';
import { effectiveAutonomy, recommendationOf, featureTakesDecisions } from './autonomy.js';
import { parseCoverage, recordCoverage, recordDispatch, noteProgressDoc, type Coverage } from './run-progress.js';
import { coverageConfigOf, decideCoverage, holdDetail, loopBackFeedback, MAX_COVERAGE_PASSES } from './coverage-loop.js';
import { resolveBuildRounds, leftoverOwners, LEFTOVER_MAX_TASKS } from './confer-sizing.js';
import { noteTurnEnded, turnIsOver } from './turn-state.js';
import db from '../db.js';
import { buildStepSummary } from './step-summary.js';
import { getIO } from '../ws.js';
import { sendCommandToAgent, noChannel, inboxPending, whenInboxSettles, clearAgentSession } from './send-command.js';
import type { WorkflowStep, StepLogType, WorkflowStatus } from '../types.js';
import { notifyWorkflowFinished } from './notices.js';
import { notifyAll } from './channels.js';
import { DEP_RESULT_MAX_CHARS, DEP_TOTAL_MAX_CHARS } from './context-budget.js';
import { getServerBaseUrl, AUTH_CURL_HEADER } from './server-url.js';
import { createWorktree } from './worktree.js';
import { recordJournal } from './workflow-journal.js';
import { blockForRepo, parseAttachmentBlocks } from './attachments.js';
import { startConfer, getConfer } from './confer-conductor.js';
import { busyRepoSiblings, isCartridgeBusyExcept, queueItemsForRun } from './queue-runner.js';
import type { ConferSession } from '../types.js';
import {
  explainLoopCount, shouldStopLooping, shouldExtendLoop, remainingFrom, configForNextLoop, MAX_LOOP_EXTENSIONS, MAX_LOOP_CEILING, type LoopConfig, loopDispatchHeader, loopResultSummary, isRepeatedClaim, madeNoProgress, personAskFrom, NO_PROGRESS_LIMIT,
} from './workflow-loop.js';
import { normalizeStep } from './workflow-normalize.js';
import { buildRunReportContext, isReportStep, reportSpecForRun } from './workflow-report.js';
import { buildLaunchContext } from './workflow-context.js';
import { markStepPrompt } from './step-session-guard.js';
import { isPassingGateVerdict } from './gate-verdict.js';
import { trackInFlight, registerPending, whenQuiet } from './inflight.js';
import {
  sessionLedger, alreadySent, noteSent, noteStepDispatched, producedInSession, runDispatchesIn,
  noteSessionCleared, LEDGER_REFRESH_DISPATCHES, type SessionLedger,
} from './session-ledger.js';
import { agentReportOf } from './workflow-loop.js';
import { suitePlan, runSuite, mergeBase, type SuiteResult } from './suite-step.js';
import { SECURITY_CHECKS, SECURITY_CHECK_LABEL } from './project-checks.js';
import { suiteWordingForAgent } from './suite-wording.js';
import { isServerRunConfig } from './server-run.js';
import { repoAccessFor, NO_FINGERPRINT, type RepoAccess } from './repo-access.js';
// Re-exported for the modules that already import it from here. The DEFINITION lives in
// lib/workflow-normalize.ts — a serializer is not the executor's to own, and it having been
// owned by two modules at once is what let the copies drift.
export { normalizeStep } from './workflow-normalize.js';

const POLL_INTERVAL_MS = 12_000;

/**
 * A step completes ONLY when its agent explicitly says so.
 *
 * This used to infer completion from agent status === 'idle'. That was wrong and it
 * corrupted results: 'idle' means "no hook has fired for IDLE_THRESHOLD_MS" (see
 * index.ts), and hooks only fire *after a tool returns*. An agent running one long
 * operation — a test suite, a build, a big grep, or parked on a permission prompt —
 * emits nothing and gets marked idle *while it is still working*. The executor then
 * completed the step and harvested the last assistant message, so a review gate would
 * parse PASS/FAIL out of mid-work chatter like "Let me check the files...".
 *
 * Every dispatched prompt now carries a completion instruction, and the step stays
 * `running` until the agent calls it. Silence is never a completion signal.
 */
/**
 * The completion instruction appended to every dispatched step.
 *
 * `structured` steps (real work) must report scope + verify under the work standard, and
 * the webhook REJECTS them if either is missing — an unverified claim leaves the step
 * running instead of advancing the workflow. Gates pass `structured: false`: they answer
 * PASS/FAIL as a verdict on someone else's work, so a scope/verify pair is meaningless
 * there and demanding one would break every existing gate.
 */
function buildCompletionSuffix(stepId: string, structured = true, ledger: SessionLedger | null = null): string {
  const full = fullCompletionSuffix(stepId, structured);
  // The session already has the full contract from an earlier step: restate only what changes —
  // the step id — and the one fact an agent needs if it has lost the rest (where to post).
  const kind = structured ? 'contract:work' : 'contract:gate';
  const normalized = full.split(stepId).join('<step>');
  if (alreadySent(ledger, kind, normalized)) {
    return structured
      ? `\n\n[Completion] As before: call \`neoncore_report_step_done\` with stepId: "${stepId}" and every field `
        + `(result, next, scope, verify, deferred) — scope and verify are checked. ${BLOCKED_LINE} No MCP? POST the same JSON to `
        + `/api/workflows/webhook/${stepId}/complete.`
      : `\n\n[Completion] As before: \`neoncore_report_step_done\`(stepId: "${stepId}", result: "<verdict>"). `
        + `No MCP? POST {"result":"…"} to /api/workflows/webhook/${stepId}/complete.`;
  }
  noteSent(ledger, kind, normalized);
  return full;
}

function fullCompletionSuffix(stepId: string, structured: boolean): string {
  const fallback = curlFallback(`/api/workflows/webhook/${stepId}/complete`,
    structured ? '{"result":"…","scope":"…","verify":"…"}' : '{"result":"…"}');

  if (!structured) {
    return `\n\n[Completion] When done, call MCP tool \`neoncore_report_step_done\`(stepId: "${stepId}", result: "<your verdict>"). `
      + `The step stays running until you do.\n${fallback}`;
  }

  // ~1,000 chars of this used to repeat what the work-standard block also demanded. It is now
  // the step's ONLY contract (the dispatch carries the standard silently, and an accepted report
  // disarms the stop gate), and the rule for each field lives in the tool's own schema, which the
  // engine loads once per session — test/step-completion-instruction.test.ts holds both halves.
  return `\n\n[Completion] When done, call MCP tool \`neoncore_report_step_done\` with stepId: "${stepId}" and fill `
    + `every field its schema describes (result, next, scope, verify, deferred). scope and verify are checked: `
    + `an unverified one is rejected and the step stays running. ${BLOCKED_LINE}\n${fallback}`;
}

/**
 * The pointer to `blocked` (holdStepBlocked) on a WORK step. A pointer only: the field's schema in
 * mcp-server.ts carries the rule (sudo, credentials, a locked-test change; never to skip work), and
 * this text rides on every dispatch (test/step-completion-instruction.test.ts budgets it). Gates
 * don't carry it — a verdict on someone else's work is not blocked on a person.
 */
const BLOCKED_LINE = 'Only a person can unblock you? Use `blocked`.';

/**
 * The curl that works when the agent has no MCP server. Authenticated: once the fleet runs with
 * NEONCORE_AUTH_MODE=strict an unauthenticated webhook is refused, and this line is the agent's
 * only way out. Same token file the hooks read (agent/hooks/_fleet.py).
 */
function curlFallback(route: string, body: string): string {
  const url = `"\${NEONCORE_URL:-${getServerBaseUrl()}}${route}"`;
  return `Fallback ONLY if that tool is unavailable: curl -s -X POST ${url} `
    + `${AUTH_CURL_HEADER} -H 'Content-Type: application/json' -d '${body}'`;
}

/**
 * The command that fetches a piece of this run's context back — for an agent that was given a
 * reference instead of the text (the session already held it) and has since lost it.
 */
function fetchHint(route: string): string {
  return `curl -s "\${NEONCORE_URL:-${getServerBaseUrl()}}${route}" ${AUTH_CURL_HEADER}`;
}

/**
 * A dependency's result, as a REFERENCE: the session receiving this prompt wrote that result
 * itself, earlier in the same session, and still has it (see lib/session-ledger.ts). The hand-off
 * and the report's first line travel anyway — they are what the next step acts on — and the rest
 * is one fetch away.
 */
function resultReference(stepId: string, name: string, result: string, how: 'reported' | 'given' = 'reported'): string {
  const lines = (result || '').split(/\r?\n/).map((l) => l.trim());
  const handoff = lines.find((l) => /^NEXT: /.test(l)) ?? '';
  const first = agentReportOf(result).split(/\r?\n/).map((l) => l.trim())
    .find((l) => l && !/^NEXT: /.test(l) && l !== '---') ?? '';
  const out = [`[Output from previous step: "${name}" — ${how === 'reported' ? 'you reported this' : 'given to you'} earlier in this session]`];
  if (handoff) out.push(handoff);
  if (first && first !== handoff) out.push(first.length > 240 ? `${first.slice(0, 237)}...` : first);
  out.push(`(Full report no longer in your context? ${fetchHint(`/api/workflows/steps/${stepId}/result`)})`);
  return out.join('\n');
}

/** A step's instructions as a reference, when this session already received them (loops, retries). */
function instructionsReference(step: WorkflowStep): string {
  return `[Instructions for "${step.name}": unchanged — the same as your earlier dispatch of this step in this session. `
    + `Follow them again. If they are no longer in your context: ${fetchHint(`/api/workflows/steps/${step.id}/instructions`)}]`;
}

/**
 * Panel members in a deliberation each report against the SAME step, so they need a
 * per-agent channel — otherwise the first one to answer would complete the step for
 * everyone. Their verdicts land in executor_config.panelResults[agentId].
 */
function buildPanelCompletionSuffix(stepId: string, agentId: string): string {
  // panelAgentId is what keeps members apart: they all report against the SAME step, so
  // without it the first responder would complete the step for everyone.
  return `\n\n[Completion] You are one member of a panel. When done, call MCP tool \`neoncore_report_step_done\` `
    + `with stepId: "${stepId}", panelAgentId: "${agentId}", result: <your full response>. The panel cannot advance until you do.\n`
    + curlFallback(`/api/workflows/webhook/${stepId}/panel/${agentId}/complete`, '{"result":"…"}');
}

/** Test seams — the instruction text is the product here, so it is asserted directly. */
export const __buildCompletionSuffixForTests = buildCompletionSuffix;
export const __buildPanelCompletionSuffixForTests = buildPanelCompletionSuffix;

/** A gate verdict passes only when its first non-empty line is a bare PASS — see lib/gate-verdict.ts. */
export { isPassingGateVerdict } from './gate-verdict.js';

/**
 * Dispatch a step's command and FAIL THE STEP if it went nowhere.
 *
 * Previously a command sent to a cartridge with no relay/extension socket was queued as
 * 'pending' into the void, and the step sat `running` forever with no error — the workflow
 * cheerfully reported itself as in-progress while nothing was listening. A step whose
 * command was never delivered is a failed step, and it says so.
 *
 * Returns false if delivery failed (the step has already been marked failed).
 */
/**
 * Files attached when the run was launched, as the block to append for `agentId`.
 *
 * Every agent-facing dispatch funnels through dispatchStepCommand, so hanging this here
 * covers standard steps, review gates, quality gates and deliberation panels in one place
 * — and every step of a run sees the attachment, not just the dependency-free first ones
 * (initial_context already covers those).
 */
function attachmentBlockForStep(workflowId: string, agentId: string): string {
  const wf = db.prepare('SELECT attachments FROM workflows WHERE id = ?')
    .get(workflowId) as { attachments?: string } | undefined;
  const blocks = parseAttachmentBlocks(wf?.attachments);
  if (Object.keys(blocks).length === 0) return '';
  const agent = db.prepare('SELECT repo_path FROM agents WHERE id = ?')
    .get(agentId) as { repo_path?: string } | undefined;
  return blockForRepo(blocks, agent?.repo_path || '');
}

/**
 * The feature (goal) a run works toward: the one it was launched for (workflows.goal_id), else —
 * for an old-style run — its project's goal. Null for a run attached to nothing, which keeps the
 * old repo-based resolution. See the `goalId` option of sendCommandToAgent.
 *
 * The run's own tag comes first because a project now has many features: "the project's goal" no
 * longer exists for it, and guessing one would hand a run another feature's brief and contract.
 */
function runGoalId(workflowId: string): string | null {
  const row = db.prepare(
    `SELECT w.goal_id AS own, p.goal_id AS legacy FROM workflows w LEFT JOIN projects p ON p.id = w.project_id WHERE w.id = ?`,
  ).get(workflowId) as { own?: string | null; legacy?: string | null } | undefined;
  return row?.own || row?.legacy || null;
}

function dispatchStepCommand(step: WorkflowStep, agentId: string, text: string, includeMemory: boolean): boolean {
  // Branch-per-step: if a worktree was created for this step, tell the agent to work
  // there so parallel steps on one repo don't clobber each other's files.
  const wt = step.executorConfig?._worktreePath;
  const branch = step.executorConfig?.branch;
  const withWorktree = typeof wt === 'string' && wt
    ? `A dedicated git worktree was created for this step at:\n  ${wt}\n`
      + `Run \`cd "${wt}"\` first and make ALL changes there`
      + (typeof branch === 'string' && branch ? ` (branch \`${branch}\`)` : '')
      + `.\n\n${text}`
    : text;

  const finalText = withWorktree + attachmentBlockForStep(step.workflowId, agentId);

  // Silent standard: the step's completion instruction IS its contract (report_step_done with
  // scope + verify, enforced by the webhook), and an accepted report disarms the stop gate.
  // Injecting the NEONCORE-DONE block as well asked for the same thing twice.
  const command = sendCommandToAgent(agentId, finalText, includeMemory, undefined, { standard: 'silent', goalId: runGoalId(step.workflowId) });

  if (noChannel(command)) {
    failUndelivered(step, !command
      ? `agent ${agentId} not found`
      : `no command channel for "${getAgentName(agentId)}" — nothing is listening (start a relay for that cartridge)`);
    return false;
  }

  // Handed to the cartridge's inbox: the step is in flight, not failed (run 81 failed here in 4ms
  // while the inbox was still delivering). Fail it only if the inbox turns the hand-off down, and
  // only if the step is still waiting on THIS dispatch. A re-dispatch since then owns the step.
  if (inboxPending(command)) {
    const startedAt = (db.prepare('SELECT started_at FROM workflow_steps WHERE id = ?')
      .get(step.id) as { started_at?: string } | undefined)?.started_at ?? null;
    emitStepLog(step.workflowId, step.id, step.name,
      `No relay for "${getAgentName(agentId)}" — handed to its inbox; waiting for the inbox to confirm`, 'info');
    void whenInboxSettles(command!.id)?.then((out) => {
      if (out.ok) return;
      const now = db.prepare('SELECT status, started_at FROM workflow_steps WHERE id = ?')
        .get(step.id) as { status?: string; started_at?: string } | undefined;
      if (now?.status !== 'running' || (now.started_at ?? null) !== startedAt) return;
      failUndelivered(step, `the inbox of "${getAgentName(agentId)}" refused it (${out.detail}) and no relay is connected`);
    });
  }
  return true;
}

function failUndelivered(step: WorkflowStep, reason: string): void {
  const now = new Date().toISOString();
  db.prepare('UPDATE workflow_steps SET status = ?, error = ?, completed_at = ? WHERE id = ?')
    .run('failed', `Command not delivered: ${reason}`, now, step.id);
  emitStepUpdate(step.id);
  emitStepLog(step.workflowId, step.id, step.name, `Command not delivered: ${reason}`, 'error');
  console.error(`[workflow-v2] Step "${step.name}" failed — ${reason}`);
}

/** Expert role prompt prefixes — keyed by role ID */
export const ROLE_PROMPTS: Record<string, string> = {
  // One clause each. The step's own prompt says what to do; a preamble that also says it
  // contradicts the step ("create a plan" on the step that opens a PR, "up to 5" on a scan for
  // every finding), and is paid again on every dispatch.
  general: '',
  architect: 'Act as a senior software architect.\n\n',
  backend: 'Act as a backend engineer; follow the codebase\'s existing patterns.\n\n',
  frontend: 'Act as a frontend engineer; match the existing UI patterns.\n\n',
  reviewer: 'Act as a senior code reviewer; cite file:line for every finding.\n\n',
  security: 'Act as a security engineer.\n\n',
  tester: 'Act as a QA engineer.\n\n',
  performance: 'Act as a performance engineer.\n\n',
  researcher: 'Act as a research analyst; cite your sources.\n\n',
  planner: 'Act as a technical planner.\n\n',
};

/**
 * executor_config is written as JSON by every code path, but a truncated write (the repo
 * has already been bitten by power-loss truncating settings.json) or a hand-edited row
 * would make this throw — inside a setInterval callback, which kills the process. A bad
 * config should degrade one step, not crash the orchestrator.
 */

function emitWorkflowUpdate(workflowId: string) {
  const row = db.prepare('SELECT * FROM workflows WHERE id = ?').get(workflowId) as Record<string, unknown> | undefined;
  if (!row) return;
  // The run's step summary — the same one the HTTP routes serve (lib/step-summary.ts).
  const stepSummary = buildStepSummary(workflowId) ?? {
    total: 0, completed: 0, running: 0, failed: 0, pending: 0, stepNames: [], projects: [], runningAgentIds: [],
  };
  getIO().emit('workflow_updated', {
    id: row.id as string,
    name: (row.name ?? '') as string,
    jiraTaskId: (row.jira_task_id ?? '') as string,
    description: (row.description ?? '') as string,
    players: JSON.parse((row.players ?? '[]') as string),
    phases: JSON.parse((row.phases ?? '[]') as string),
    status: (row.status ?? 'pending') as WorkflowStatus,
    currentPhase: (row.current_phase ?? 0) as number,
    iteration: (row.iteration ?? 1) as number,
    maxIterations: (row.max_iterations ?? 3) as number,
    sharedContext: (row.shared_context ?? '') as string,
    initialContext: (row.initial_context ?? '') as string,
    // The executor has its OWN normalizer; a field added to only one of the two makes the same
    // run read differently depending on which surface asked. TypeScript caught this one.
    contextLabel: (row.context_label ?? '') as string,
    createdAt: (row.created_at ?? '') as string,
    startedAt: (row.started_at ?? '') as string,
    completedAt: (row.completed_at as string) || null,
    error: (row.error ?? '') as string,
    templateId: (row.template_id as string) || null,
    runNumber: (row.run_number as number) || 0,
    stepSummary,
  });
}

function emitStepUpdate(stepId: string) {
  const row = db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(stepId) as Record<string, unknown> | undefined;
  if (row) getIO().emit('workflow_step_updated', normalizeStep(row));
  // A finished step's agent-active / waiting split is stored now, while the activity behind it
  // still exists (lib/step-time.ts). Never allowed to disturb the step itself.
  if (row && ['completed', 'failed', 'skipped'].includes(String(row.status))) {
    // Loaded on use: step-time reads the roadmap, whose imports lead back here through goal-pilot.
    void import('./step-time.js').then((m) => m.recordStepTime(stepId)).catch(() => { /* the split is a measurement, not a dependency */ });
  }
}

function emitStepLog(
  workflowId: string,
  stepId: string,
  stepName: string,
  message: string,
  type: StepLogType = 'info',
) {
  recordJournal({
    workflowId,
    stepId,
    stepName,
    eventType: type,
    message,
  });
  getIO().emit('workflow_step_log', {
    workflowId, stepId, stepName, message, type,
    timestamp: new Date().toISOString(),
  });
}

function getAgentName(agentId: string): string {
  const row = db.prepare('SELECT repo_name, name FROM agents WHERE id = ?')
    .get(agentId) as { repo_name: string; name: string } | undefined;
  return row?.repo_name || row?.name || agentId.slice(0, 8);
}

function getWorkflowNotificationContext(workflowId: string): {
  workflowName: string;
  workflowLabel: string;
  projects: string[];
} {
  const wfRow = db.prepare('SELECT name, run_number FROM workflows WHERE id = ?')
    .get(workflowId) as { name: string; run_number: number } | undefined;
  const workflowName = wfRow?.name || workflowId.slice(0, 8);
  const workflowLabel = `${workflowName}${wfRow?.run_number ? ` #${wfRow.run_number}` : ''}`;
  const assignedAgents = db.prepare(
    `SELECT DISTINCT COALESCE(a.repo_name, a.name) AS label
     FROM workflow_steps ws
     JOIN agents a ON a.id = ws.executor_id
     WHERE ws.workflow_id = ? AND ws.executor_id != '' AND ws.executor_id != '__deferred__'`
  ).all(workflowId) as { label: string }[];
  return {
    workflowName,
    workflowLabel,
    projects: assignedAgents.map((row) => row.label).filter(Boolean),
  };
}

/**
 * One notifier for every "this run needs a person" event.
 *
 * The dashboard bell listens for `workflow_notification`, which previously fired only for
 * manual-advance and the `system-notify` connector. A decision gate sent a phone push and
 * nothing to the bell; failed and interrupted steps sent neither. So a run could stall on a
 * human with no in-app trace at all — which is exactly how a decision gate spent half an hour
 * looking like work in progress.
 */
export function notifyNeedsAttention(
  step: { id: string; name: string; workflowId: string },
  headline: string,
  body: string,
  pushType: string,
): void {
  const { workflowName, workflowLabel, projects } = getWorkflowNotificationContext(step.workflowId);
  const title = `${workflowLabel} — ${headline}`;
  getIO().emit('workflow_notification' as any, {
    id: crypto.randomUUID(),
    workflowId: step.workflowId,
    workflowName,
    title,
    body,
    projects,
    timestamp: new Date().toISOString(),
    kind: attentionKind(pushType),
  });
  notifyAll({
    title, body,
    data: { type: pushType, workflowId: step.workflowId, stepId: step.id },
  }).catch(() => {});
}

function notifyManualAdvanceNeeded(step: WorkflowStep): void {
  const { workflowName, workflowLabel, projects } = getWorkflowNotificationContext(step.workflowId);
  const title = `${workflowLabel} — Ready to advance`;
  const body = `"${step.name}" completed and is waiting for you.`;
  const timestamp = new Date().toISOString();

  getIO().emit('workflow_notification' as any, {
    id: crypto.randomUUID(),
    workflowId: step.workflowId,
    workflowName,
    title,
    body,
    projects,
    timestamp,
    kind: 'needs-you',
  });

  notifyAll({
    title, body,
    data: { type: 'workflow_manual_advance', workflowId: step.workflowId, stepId: step.id },
  }).catch(() => {});
}

/** Compose a structured intent into a formatted prompt */
function composeIntentPrompt(config: Record<string, unknown>): string {
  const intent = config.intent as {
    objective?: string;
    acceptanceCriteria?: string[];
    constraints?: string[];
    context?: string;
  } | undefined;
  if (!intent?.objective) return '';

  const parts: string[] = [`## Objective\n${intent.objective}`];
  if (intent.acceptanceCriteria?.length) {
    parts.push(`## Acceptance Criteria\n${intent.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join('\n')}`);
  }
  if (intent.constraints?.length) {
    parts.push(`## Constraints\n${intent.constraints.map((c) => `- ${c}`).join('\n')}`);
  }
  if (intent.context) {
    parts.push(`## Context\n${intent.context}`);
  }
  return parts.join('\n\n');
}

/** Collect result text from all dependency steps (capped by budget) */
/** Dependency results keyed by step NAME, for loopCountFrom. */
function dependencyResultsByName(step: WorkflowStep): Record<string, string> {
  const out: Record<string, string> = {};
  for (const depId of step.dependsOn) {
    const row = db.prepare('SELECT name, result FROM workflow_steps WHERE id = ?')
      .get(depId) as { name?: string; result?: string } | undefined;
    if (row?.name) out[row.name] = row.result || '';
  }
  return out;
}

function gatherDependencyContext(step: WorkflowStep, ledger: SessionLedger | null = null): string {
  if (step.dependsOn.length === 0) return '';

  const parts: string[] = [];
  for (const depId of step.dependsOn) {
    const depRow = db.prepare('SELECT name, result FROM workflow_steps WHERE id = ?').get(depId) as { name: string; result: string } | undefined;
    if (!depRow?.result) continue;
    // A reference only when it is actually SHORTER than what it stands for — a connector's
    // one-line result is cheaper to repeat than to point at.
    const reported = producedInSession(ledger, depId);
    const given = !reported && alreadySent(ledger, `result:${depId}`, depRow.result);
    const reference = reported || given ? resultReference(depId, depRow.name, depRow.result, reported ? 'reported' : 'given') : '';
    if (reference && reference.length < depRow.result.length) {
      // Reported by this session, or sent to it in full already (an earlier loop iteration,
      // before a ledger refresh) — without the second, a loop re-sent its upstream result in full
      // on EVERY iteration after a refresh, or whenever another cartridge produced it.
      parts.push(reference);
    } else {
      noteSent(ledger, `result:${depId}`, depRow.result);
      // A gate audits the scope/verify block the webhook appended (the Work Standard Check exists
      // to); a work step does not need the previous step's verification evidence.
      const text = GATE_STEP_TYPES.has(step.executorType) ? depRow.result : withoutVerificationBlock(depRow.result);
      parts.push(`[Output from previous step: "${depRow.name}"]\n${fitHeadAndTail(text, DEP_RESULT_MAX_CHARS, depId)}`);
    }
  }
  if (parts.length === 0) return '';
  let result = parts.join('\n\n---\n\n') + '\n\n';
  if (result.length > DEP_TOTAL_MAX_CHARS) {
    result = result.slice(0, DEP_TOTAL_MAX_CHARS) + '...truncated\n\n';
  }
  return result;
}

/**
 * The scope / verify / deferred block the webhook appends to every work step's stored result
 * (`\n\n---\nscope: …`), removed. The agent's report is what the next step works from.
 */
function withoutVerificationBlock(result: string): string {
  return result.replace(/\n\n---\nscope: [^\n]*\nverify: [^\n]*\ndeferred: [^\n]*\s*$/, '');
}

/**
 * A result cut to `max` chars KEEPING ITS END. The cut used to take the first 1,500 chars, and the
 * webhook had added ~150 (hand-off, verification block) — so even a 1,500-char answer lost its
 * tail, which is where an agent states its conclusion. Head and tail are kept now, the middle is
 * marked with what was dropped and where the whole text is.
 */
function fitHeadAndTail(text: string, max: number, stepId: string): string {
  if (text.length <= max) return text;
  const note = `\n…[${text.length - max} chars omitted — full text: ${fetchHint(`/api/workflows/steps/${stepId}/result`)}]…\n`;
  const budget = Math.max(200, max - note.length);
  const head = Math.ceil(budget * 0.6);
  const tail = budget - head;
  return text.slice(0, head) + note + text.slice(text.length - tail);
}

/** Memory is always included when entries exist — managed via the memory modal */
function isMemoryEnabled(_agentId: string): boolean {
  return true;
}

/** Typed output format instructions, keyed by executorConfig.outputSchema. */
const OUTPUT_FORMAT_INSTRUCTIONS: Record<string, string> = {
  test_results: `\n\nOUTPUT FORMAT: After completing all work, end your response with a structured test results block (copy this format exactly):\n\n---TEST RESULTS---\nSTATUS: PASS\nPASSED: N\nFAILED: N\nFAILED_TESTS:\n- test name: error message\n---END TEST RESULTS---\n\nReplace N with actual counts. List each failed test on its own "- name: error" line. If all pass, omit FAILED_TESTS.`,
  code_review: `\n\nOUTPUT FORMAT: After completing your review, end your response with a structured code review block (copy this format exactly):\n\n---CODE REVIEW---\nSTATUS: PASS\nCRITICAL: N\nHIGH: N\nMEDIUM: N\nLOW: N\nISSUES:\n- [SEVERITY] file:line — description\n---END CODE REVIEW---\n\nSTATUS is PASS if no critical/high issues, FAIL otherwise. List each issue on its own line.`,
  design_doc: `\n\nOUTPUT FORMAT: Structure your response as a markdown design document with clear sections (## headings). Include: Overview, Problem, Solution, Architecture, Trade-offs, and Next Steps.`,
};

/** Standard step execution — dispatches prompt to agent with role prefix, memory, webhook */
async function executeStandardStep(step: WorkflowStep): Promise<void> {
  // What this session has already been told (lib/session-ledger.ts). Null = send everything.
  const ledger = sessionLedger(step.executorId);
  const context = step.executorConfig.includeDepOutput ? gatherDependencyContext(step, ledger) : '';
  const storedPrompt = step.executorConfig.useIntent
    ? composeIntentPrompt(step.executorConfig)
    : (step.executorConfig.prompt as string) || step.description || step.name;
  // The completion report's spec scales with the run (a small run gets the compact one).
  const fullPrompt = isReportStep(step.executorConfig) ? reportSpecForRun(db, step.workflowId, storedPrompt) : storedPrompt;

  // Resolve expert role from config, default to general
  const role = (step.executorConfig.role as string) || 'general';

  // The persona is restated only when the role CHANGES within the session: two reviewer steps in a
  // row do not need to be told twice that they are a senior code reviewer.
  const rolePrefix = ledger && ledger.lastRole === role ? '' : (ROLE_PROMPTS[role] ?? '');
  if (ledger) ledger.lastRole = role;

  // If workflowContext: true, prepend the workflow name + description so the agent
  // knows what feature/task it is validating (set on first steps with no deps).
  let workflowCtx = '';
  // buildLaunchContext (below) already gives a first step the description; saying it again here
  // put the same paragraph in the prompt twice. Only a step with dependencies still needs this.
  if (step.executorConfig.workflowContext && step.dependsOn.length > 0) {
    const wf = db.prepare('SELECT name, description FROM workflows WHERE id = ?')
      .get(step.workflowId) as { name: string; description: string } | undefined;
    if (wf?.description) {
      workflowCtx = `## Feature Under Validation\n**${wf.name}**\n\n${wf.description}\n\n`;
    }
  }

  // For first steps, what the run is about. SHARED with every other executor — this used to be
  // a private copy here and five other executors had none, which is how a confer was dispatched
  // with "the task is in the workflow description above" and nothing above it.
  const initialCtxPrefix = buildLaunchContext(db, step);

  // The completion-report step is TERMINAL, so gatherDependencyContext above gives it only
  // the last step or two. Reporting on a twenty-step run from the tail of it produces an
  // authoritative-looking account of work the agent never saw — worse than no report, since
  // the reader has no way to tell. reportContext swaps in the whole run.
  let runReportCtx = '';
  if (step.executorConfig.reportContext) {
    // Steps THIS session ran are in its context already: the record lists them with their status
    // and hand-off, and points at the full text, instead of pasting every result back.
    runReportCtx = buildRunReportContext(db, step.workflowId, step.id, getServerBaseUrl(), {
      referenceFor: (s) => {
        if (!producedInSession(ledger, s.id)) return null;
        const ref = resultReference(s.id, s.name, s.result).split('\n').slice(1).join('\n');
        return ref.length < s.result.length ? ref : null;
      },
    });
  }

  const outputSchema = step.executorConfig.outputSchema as string | undefined;
  const formatSuffix = outputSchema ? (OUTPUT_FORMAT_INSTRUCTIONS[outputSchema] || '') : '';

  // A loop's next iteration, or a re-run with identical instructions, goes to the session that has
  // them: say so and where to fetch them, rather than re-sending the same 3–6k chars every time.
  const instructionsKind = `instructions:${step.id}`;
  const instructions = fullPrompt + formatSuffix;
  const reference = alreadySent(ledger, instructionsKind, instructions) ? instructionsReference(step) : '';
  const prompt = reference && reference.length < instructions.length ? reference : instructions;
  noteSent(ledger, instructionsKind, instructions);

  // Always append completion instructions so the agent signals when done. There is no
  // idle-detection backstop any more — see buildCompletionSuffix.
  const webhookSuffix = buildCompletionSuffix(step.id, true, ledger);

  // A looped step's second and later dispatches must not be byte-identical to the first —
  // see loopDispatchHeader in lib/workflow-loop.ts (LOOP-003). Without this the cartridge
  // received the exact message it had just answered and treated it as a duplicate delivery.
  const loopCfg = step.executorConfig as LoopConfig & Record<string, unknown>;
  const loopHeader = loopDispatchHeader({
    stepName: step.name,
    currentLoop: Number(loopCfg._currentLoop) || 1,
    loopCount: Number(loopCfg._resolvedLoopCount) || Number(loopCfg.loopCount) || 1,
    previousResult: typeof loopCfg._lastLoopResult === 'string' ? loopCfg._lastLoopResult : undefined,
    loopUntil: loopCfg.loopUntil,
  });

  // A routing rule sent the run back here: say why, right before the instructions, so the redo
  // addresses what the later step objected to instead of repeating the first attempt.
  const routed = typeof step.executorConfig._routingFeedback === 'string' && step.executorConfig._routingFeedback
    ? `${step.executorConfig._routingFeedback as string}\n\n` : '';

  const finalPrompt = initialCtxPrefix + workflowCtx + loopHeader + runReportCtx + context + routed + rolePrefix + prompt + webhookSuffix;

  const agentName = getAgentName(step.executorId);
  const roleLabel = role === 'general' ? 'general' : role;
  emitStepLog(step.workflowId, step.id, step.name, `Dispatching [${roleLabel}] command to agent "${agentName}" (${step.executorId.slice(0, 8)})`, 'info');

  const parts: string[] = [];
  if (loopHeader) parts.push(`loop header (dispatch ${loopCfg._currentLoop})`);
  if (routed) parts.push('routing feedback');
  if (runReportCtx) parts.push('full run record');
  if (context) parts.push('dependency context');
  if (rolePrefix) parts.push(`${roleLabel} role prefix`);
  parts.push(step.executorConfig.useIntent ? 'structured intent' : 'prompt');
  if (webhookSuffix) parts.push('webhook callback');

  const includeMemory = isMemoryEnabled(step.executorId);
  if (includeMemory) parts.push('agent memory');

  emitStepLog(step.workflowId, step.id, step.name, `Prompt composed: ${parts.join(' + ')} (${finalPrompt.length} chars)`, 'info');
  console.log(`[workflow-v2] Step "${step.name}" prompt (${finalPrompt.length} chars): role=${role}, webhook=true, memory=${includeMemory}, deps=${step.dependsOn.length}`);

  // Line 1 marks this dispatch so the session guard can see the engine received it.
  const markedFinalPrompt = markStepPrompt(step.id, suiteWordingForAgent(finalPrompt, step.executorId, runGoalId(step.workflowId)));
  db.prepare(
    // The session is recorded WITH the prompt: a dispatch the guard cannot attribute to a
    // session is a dispatch it can never judge (see lib/step-session-guard.ts).
    `UPDATE workflow_steps
        SET dispatched_prompt = ?,
            dispatch_session_id = COALESCE((SELECT session_id FROM agents WHERE id = ?), ''),
            dispatch_agent_id = ?
      WHERE id = ?`,
  ).run(markedFinalPrompt, step.executorId, step.executorId, step.id);
  if (!dispatchStepCommand(step, step.executorId, markedFinalPrompt, includeMemory)) return;
  noteStepDispatched(ledger, step.id, step.workflowId);

  emitStepLog(step.workflowId, step.id, step.name, `Waiting for webhook callback to complete this step (POST /workflows/webhook/${step.id}/complete)`, 'warn');
}

/**
 * A step's instructions as dispatched the first time — served to an agent that was sent a
 * reference to them (GET /api/workflows/steps/:id/instructions) and no longer has them.
 */
export function stepInstructionsText(step: WorkflowStep): string {
  return suiteWordingForAgent(rawStepInstructions(step), step.executorId, runGoalId(step.workflowId));
}

function rawStepInstructions(step: WorkflowStep): string {
  const cfg = step.executorConfig as Record<string, unknown>;
  if (step.executorType === 'quality-gate' || step.executorType === 'suite') {
    // A suite step only ever has instructions when it ran as the agent gate it stands in for.
    const preset = QUALITY_GATE_PRESETS[agentGateOf(step).gateType];
    return (cfg.customPrompt as string) || (preset?.prompt ?? QUALITY_GATE_PRESETS.test.prompt);
  }
  if (step.executorType === 'review-gate') {
    return `Evaluate the work against these criteria: ${(cfg.criteria as string) || 'general code quality and correctness'}. `
      + 'First line of your result: exactly PASS or FAIL, then your reasoning.';
  }
  const role = (cfg.role as string) || 'general';
  const stored = cfg.useIntent ? composeIntentPrompt(cfg) : (cfg.prompt as string) || step.description || step.name;
  const prompt = isReportStep(cfg) ? reportSpecForRun(db, step.workflowId, stored) : stored;
  const format = cfg.outputSchema ? (OUTPUT_FORMAT_INSTRUCTIONS[cfg.outputSchema as string] || '') : '';
  return (ROLE_PROMPTS[role] ?? '') + prompt + format;
}

/**
 * A stored prompt with its SESSION REFERENCES expanded back into text — for re-sending it into a
 * session that never saw the originals (a transcript replay after a crash). References name the
 * step they stand for by its fetch path, so each is replaced from the database: instructions by
 * the step's instructions, a result by the result (head and tail, as a dependency is forwarded).
 */
export function expandSessionReferences(prompt: string): string {
  let out = prompt.replace(
    /\[Instructions for "[^"]+": unchanged[^\]]*?\/api\/workflows\/steps\/([^/\s"]+)\/instructions[^\]]*\]/g,
    (whole, stepId: string) => {
      const row = db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(stepId) as Record<string, unknown> | undefined;
      return row ? stepInstructionsText(normalizeStep(row)) : whole;
    },
  );
  out = out.replace(
    /\[Output from previous step: "([^"]+)" — (?:you reported this|given to you) earlier in this session\]\n[\s\S]*?\(Full report no longer in your context\? [^)]*?\/api\/workflows\/steps\/([^/\s"]+)\/result[^)]*\)/g,
    (whole, name: string, stepId: string) => {
      const row = db.prepare('SELECT result FROM workflow_steps WHERE id = ?').get(stepId) as { result?: string } | undefined;
      return row?.result ? `[Output from previous step: "${name}"]\n${fitHeadAndTail(row.result, DEP_RESULT_MAX_CHARS, stepId)}` : whole;
    },
  );
  return out;
}

/** Command template step — looks up a saved command template and sends its content */
async function executeCommandStep(step: WorkflowStep): Promise<void> {
  const templateId = step.executorConfig.commandTemplateId as string;
  if (!templateId) throw new Error('Command step requires a commandTemplateId in executorConfig');
  if (!step.executorId) throw new Error('Command step requires an agent ID');

  const template = db.prepare('SELECT * FROM command_templates WHERE id = ?')
    .get(templateId) as { id: string; name: string; content: string } | undefined;
  if (!template) throw new Error(`Command template "${templateId}" not found`);

  const ledger = sessionLedger(step.executorId);
  const context = step.executorConfig.includeDepOutput ? gatherDependencyContext(step, ledger) : '';

  // Was an inline copy of the completion instruction. It has to come from
  // buildCompletionSuffix: a `command` step is a WORK step, so its webhook now requires
  // scope + verify — a prompt that forgot to ask for them would have its completions
  // rejected forever, with the step wedged in `running` and no clue why.
  const webhookSuffix = buildCompletionSuffix(step.id, true, ledger);

  const finalPrompt = buildLaunchContext(db, step) + context + template.content + webhookSuffix;

  const agentName = getAgentName(step.executorId);
  emitStepLog(step.workflowId, step.id, step.name,
    `Dispatching command template "${template.name}" to cartridge "${agentName}"`, 'info');

  const includeMemory = isMemoryEnabled(step.executorId);
  if (!dispatchStepCommand(step, step.executorId, finalPrompt, includeMemory)) return;
  noteStepDispatched(ledger, step.id, step.workflowId);

  emitStepLog(step.workflowId, step.id, step.name, `Waiting for webhook callback to complete this step`, 'warn');
}

/** Review gate step — dispatches a critic prompt to evaluate dependency outputs */
async function executeReviewGate(step: WorkflowStep): Promise<void> {
  const reviewAgentId = (step.executorConfig.reviewAgentId as string) || step.executorId;
  if (!reviewAgentId) throw new Error('Review gate requires a review agent ID');

  const ledger = sessionLedger(reviewAgentId);
  const depContext = gatherDependencyContext(step, ledger);
  if (!depContext) {
    emitStepLog(step.workflowId, step.id, step.name, 'Warning: No dependency results to review', 'warn');
  }

  const criteria = (step.executorConfig.criteria as string) || 'general code quality and correctness';
  const currentRetry = (step.executorConfig.currentRetry as number) || 0;
  const maxRetries = (step.executorConfig.maxRetries as number) || 3;

  const reviewPrompt = buildLaunchContext(db, step) + `You are a code review critic. Evaluate the following work against these criteria:\n\n**Criteria:** ${criteria}\n\n---\n${depContext || 'No dependency output available.'}\n---\n\nYou MUST respond with exactly **PASS** or **FAIL** on the FIRST line of your response.\nThen provide your detailed reasoning.\nIf FAIL, provide specific actionable feedback for improvement.\n\nRetry ${currentRetry + 1} of ${maxRetries + 1}.`
    + buildCompletionSuffix(step.id, false, ledger)
    + `\n\nThe \`result\` you report MUST begin with PASS or FAIL on its first line — the gate verdict is read from it.`;

  const agentName = getAgentName(reviewAgentId);
  emitStepLog(step.workflowId, step.id, step.name, `Dispatching critic review to "${agentName}" (retry ${currentRetry}/${maxRetries})`, 'info');

  // Line 1 marks this dispatch so the session guard can see the engine received it.
  const markedReviewPrompt = markStepPrompt(step.id, suiteWordingForAgent(reviewPrompt, reviewAgentId, runGoalId(step.workflowId)));
  db.prepare(
    // The session is recorded WITH the prompt: a dispatch the guard cannot attribute to a
    // session is a dispatch it can never judge (see lib/step-session-guard.ts).
    `UPDATE workflow_steps
        SET dispatched_prompt = ?,
            dispatch_session_id = COALESCE((SELECT session_id FROM agents WHERE id = ?), ''),
            dispatch_agent_id = ?
      WHERE id = ?`,
  ).run(markedReviewPrompt, reviewAgentId, reviewAgentId, step.id);
  const includeMemory = isMemoryEnabled(reviewAgentId);
  if (dispatchStepCommand(step, reviewAgentId, markedReviewPrompt, includeMemory)) noteStepDispatched(ledger, step.id, step.workflowId);
}

/** Find online agents matching a repo path */
function findOnlineAgentsForRepo(repoPath: string): string[] {
  const rows = db.prepare(
    "SELECT id FROM agents WHERE repo_path = ? AND status != 'offline'"
  ).all(repoPath) as { id: string }[];
  return rows.map((r) => r.id);
}

/** Launch VS Code windows for a repo path */
async function launchVSCodeWindows(repoPath: string, count: number, stepName: string): Promise<void> {
  // openInVsCode passes the path as an argument, never inside a shell string.
  const { openInVsCode } = await import('./open-directory.js');
  for (let i = 0; i < count; i++) {
    if (!openInVsCode(repoPath, { newWindow: true })) {
      console.error(`[workflow-v2] Failed to launch VS Code window ${i + 1} for "${stepName}"`);
    }
  }
}

/** Fail a confer step with a stated reason, so the run stops instead of waiting forever. */
function failConferStep(step: WorkflowStep, reason: string): void {
  const now = new Date().toISOString();
  db.prepare('UPDATE workflow_steps SET status = ?, error = ?, completed_at = ? WHERE id = ?')
    .run('failed', reason, now, step.id);
  emitStepUpdate(step.id);
  emitStepLog(step.workflowId, step.id, step.name, reason, 'error');
}

/**
 * What the confer produced, for the steps downstream.
 *
 * Names the participants and their repos because a later step's whole reason for existing is
 * often to check both sides landed — "who did this" is not recoverable from prose.
 */
function conferSummary(session: ConferSession): string {
  const names = session.participantIds
    .map((id) => {
      const r = db.prepare('SELECT name, repo_name FROM agents WHERE id = ?').get(id) as
        { name?: string; repo_name?: string } | undefined;
      return r?.repo_name || r?.name || id.slice(0, 8);
    });
  const repos = [...new Set(names)];
  // WHAT THEY REPORTED, not what they were asked. This used to end with `session.task` — the
  // prompt — so every step after a confer received its predecessor's INSTRUCTIONS as that
  // step's result. Run 86's Load Epic handed on the placeholder "TASKS: [count of tasks not
  // yet done]" while the participants' "TASKS 14" sat unread in the milestones, and the work
  // loop ran once for a 14-task epic. The prompt is also actively harmful here: it contains
  // the loop's own stop phrase. The last finished milestone holds each participant's answer.
  const last = db.prepare(
    `SELECT name, results FROM confer_milestones WHERE session_id = ? AND status = 'done' ORDER BY idx DESC LIMIT 1`,
  ).get(session.id) as { name: string; results: string } | undefined;
  let reports: Record<string, string> = {};
  try { reports = JSON.parse(last?.results || '{}') as Record<string, string>; } catch { reports = {}; }
  const reportLines = Object.entries(reports).map(([agentId, text]) => {
    const r = db.prepare('SELECT name, repo_name FROM agents WHERE id = ?').get(agentId) as
      { name?: string; repo_name?: string } | undefined;
    return `### ${r?.repo_name || r?.name || agentId.slice(0, 8)}\n${String(text).trim()}`;
  });
  return [
    `CONFER: ${session.id}`,
    `MODE: ${session.mode}`,
    `PARTICIPANTS: ${session.participantIds.length} across ${repos.length} repo(s) — ${repos.join(', ')}`,
    `MILESTONES: completed through ${session.currentMilestone}`,
    '',
    reportLines.length > 0
      ? `## What the participants reported (${last?.name ?? 'final milestone'})\n\n${reportLines.join('\n\n')}`
      : '## No participant report was recorded for the final milestone',
  ].join('\n');
}

/**
 * Confer step — several cartridges working ONE objective together, across repos.
 *
 * REPORTED: "it should [be] them working together like the confer process but in a workflow."
 *
 * This does not reimplement collaboration. It starts a real confer and waits for it, so a
 * workflow gets the conductor's milestones, rounds, worktrees and — the part that matters —
 * its align milestone, which makes the participants "converge on ONE plan and split the work
 * by area/files so you will not collide (state who owns what)". Two mechanisms for the same
 * relationship would be two things to keep correct.
 *
 * CROSS-REPO IS THE POINT AND ALREADY WORKS. Confer participants each carry their own
 * repoPath, validated per participant, so `conferAgentIds` may name cartridges in different
 * repositories. `repoPath` here is only the session's home for the shared record; the work
 * happens wherever each participant lives.
 *
 * `mode` defaults to `divide` — each participant owns a slice — because that is the shape
 * asked for. `collaborate` produces one shared solution and is the right choice when the
 * step is a single artefact rather than split work.
 */
/** Human names for cartridges in a log line: repo name, else name, else a short id. */
function cartridgeLabels(ids: string[]): string {
  return [...new Set(ids)].map((id) => {
    const r = db.prepare('SELECT name, repo_name FROM agents WHERE id = ?').get(id) as
      { name?: string; repo_name?: string } | undefined;
    return r?.repo_name ? `${r.repo_name} (${r.name || id.slice(0, 8)})` : (r?.name || id.slice(0, 8));
  }).join(', ');
}

/**
 * A waiting step says so ON THE STEP. The executor parks a confer back to `pending` while a
 * participant is busy — the same state as a step never dispatched — so without this a waiting
 * run and a dead run look identical on the canvas (runs 75, 78 and 84 were cancelled that way).
 * `routing_note` is what the canvas prints under a step. The wait owns ONE line, starting
 * "Waiting since"; every other note on the step is left alone.
 */
function setWaitNote(stepId: string, line: string | null): void {
  const row = db.prepare('SELECT routing_note FROM workflow_steps WHERE id = ?').get(stepId) as
    { routing_note: string } | undefined;
  const kept = (row?.routing_note || '').split('\n').filter((l) => l && !l.startsWith('Waiting since'));
  const next = (line ? [line, ...kept] : kept).join('\n');
  if (next !== (row?.routing_note || '')) {
    db.prepare('UPDATE workflow_steps SET routing_note = ? WHERE id = ?').run(next, stepId);
  }
}

/** Who is blocking and what each is doing — the part a person needs to decide whether to wait. */
function blockerSummary(ids: string[]): string {
  return [...new Set(ids)].map((id) => {
    const r = db.prepare('SELECT name, repo_name, status, current_task, pending_question FROM agents WHERE id = ?').get(id) as
      { name?: string; repo_name?: string; status?: string; current_task?: string; pending_question?: string } | undefined;
    const who = r?.repo_name || r?.name || id.slice(0, 8);
    const doing = r?.pending_question ? 'waiting on your answer'
      : r?.current_task ? `${r.status || 'busy'}: ${r.current_task.replace(/\s+/g, ' ').slice(0, 80)}`
      : (r?.status || 'busy');
    return `${who} (${doing})`;
  }).join('; ');
}

async function executeConfer(step: WorkflowStep): Promise<void> {
  const cfg = step.executorConfig as Record<string, unknown>;
  const participantIds = (cfg.conferAgentIds as string[] | undefined)?.filter(Boolean) ?? [];

  // Refuse at the door rather than starting a one-person confer. A confer with a single
  // participant is a normal dispatch wearing a costume, and it would look like it worked.
  if (participantIds.length < 2) {
    throw new Error(
      `Confer step "${step.name}" needs at least 2 participants; got ${participantIds.length}. `
      + 'Assign them at launch — this is the step type for cartridges working together.',
    );
  }

  const rows = db.prepare(
    `SELECT id, repo_name, repo_path FROM agents WHERE id IN (${participantIds.map(() => '?').join(',')})`,
  ).all(...participantIds) as { id: string; repo_name: string; repo_path: string }[];

  const unknown = participantIds.filter((id) => !rows.some((r) => r.id === id));
  if (unknown.length > 0) {
    throw new Error(`Confer step "${step.name}": no such cartridge(s): ${unknown.join(', ')}`);
  }

  // THE LAUNCH GUARD IS NOT ENOUGH. It checked these cartridges when the run started, which
  // may have been hours and several steps ago; anything sent to them since (a prompt from the
  // dashboard, another run) is running now. So the confer re-applies the confer rule here —
  // participants AND their repos — and, if anything is busy, the step goes back to pending and
  // is retried next tick instead of starting on top of live work. The run's OWN queue stamp
  // is not "busy": a queued run stamps its cartridges for its whole duration.
  const own = queueItemsForRun(step.workflowId);
  const busy = [
    ...participantIds.filter((id) => isCartridgeBusyExcept(id, own)),
    ...busyRepoSiblings(participantIds, own),
  ];
  if (busy.length > 0) {
    db.prepare("UPDATE workflow_steps SET status = 'pending', started_at = NULL WHERE id = ?").run(step.id);
    // Log once per change in who is blocking, not every tick.
    const waitingOn = [...new Set(busy)].sort().join(',');
    const since = (cfg.conferWaitingSince as string) || new Date().toISOString();
    if (cfg.conferWaitingOn !== waitingOn || !cfg.conferWaitingSince) {
      db.prepare('UPDATE workflow_steps SET executor_config = ? WHERE id = ?')
        .run(JSON.stringify({ ...cfg, conferWaitingOn: waitingOn, conferWaitingSince: since }), step.id);
      emitStepLog(step.workflowId, step.id, step.name,
        `Confer waiting — busy in its repos: ${cartridgeLabels(busy)}. It starts when they are free.`, 'info');
      setWaitNote(step.id, `Waiting since ${since.slice(11, 16)} UTC for: ${blockerSummary(busy)}. `
        + 'It starts when they are free.');
    }
    emitStepUpdate(step.id);
    return;
  }
  // Not waiting (any more): the note and the clock go, so a started confer never reads as stuck.
  if (cfg.conferWaitingSince || cfg.conferWaitingOn) {
    const { conferWaitingOn: _on, conferWaitingSince: _since, ...rest } = cfg;
    db.prepare('UPDATE workflow_steps SET executor_config = ? WHERE id = ?').run(JSON.stringify(rest), step.id);
  }
  setWaitNote(step.id, null);

  // The session's home repo. Participants keep their own; this only names where the shared
  // record lives, so the first participant's repo is as good an answer as any and better
  // than inventing one.
  const home = rows.find((r) => r.repo_path) ?? rows[0];

  // THE REPORTED BUG. This was `context + prompt`, so a confer as the FIRST step of a run had
  // no dependency output AND no launch context — the participants were told "the task is in
  // the workflow description above" with nothing above it.
  const context = gatherDependencyContext(step);
  // A routing rule sent the run back to this confer (Confer's Verify Coverage does, with the
  // tasks still outstanding). A work step is told why it runs again; a confer was not, so the
  // next session re-read the original brief and had no way to know what was left.
  const routed = typeof cfg._routingFeedback === 'string' && cfg._routingFeedback
    ? `${cfg._routingFeedback}\n\n` : '';
  const task = buildLaunchContext(db, step) + context + routed
    + ((cfg.prompt as string) || step.description || step.name);

  // A confer step must carry the RUN'S attachments, which are already materialized into every
  // participant's checkout at launch and stored on the workflow as repoPath → prompt block.
  // Omitting them here was invisible in the worst way: the bytes DID land on disk, so the files
  // were there and nothing errored — but no participant was ever told they existed, and an
  // agent reads files, not intentions. Reported as "the attached pictures don't get to
  // harbour"; run #26 held the block on its workflow row while the confer it spawned stored {}.
  const wfRow = db.prepare('SELECT attachments FROM workflows WHERE id = ?')
    .get(step.workflowId) as { attachments?: string } | undefined;

  // Sized from the work (lib/confer-sizing.ts): the task count upstream, or what is still open
  // when a coverage pass sent the run back here.
  const sizing = resolveBuildRounds(cfg, participantIds.length, dependencyResultsByName(step));

  // ONE OR TWO TASKS LEFT are not worth a confer (lib/confer-sizing.ts LEFTOVER_MAX_TASKS): they go,
  // as a single milestone, to the cartridge(s) whose repo the coverage check named.
  const left = Number(cfg._coverageRemaining);
  const leftover = Number.isFinite(left) && left > 0 && left <= LEFTOVER_MAX_TASKS;
  const sessionIds = leftover
    ? leftoverOwners(String(cfg._routingFeedback || ''), rows.map((r) => ({ id: r.id, repoName: r.repo_name || '' })))
    : participantIds;
  emitStepLog(step.workflowId, step.id, step.name, leftover
    ? `${left} task(s) still open — not a full confer: sent straight to ${cartridgeLabels(sessionIds)} as one step.`
    : sizing.note, 'info');

  const session = startConfer({
    repoName: home.repo_name || '',
    repoPath: home.repo_path || '',
    participantIds: sessionIds,
    leftover,
    // A QA / review stage later in the pipeline does the reviewing (lib/stage-steps.ts laterStageReviews).
    peerReview: cfg.conferPeerReview !== false,
    task,
    attachmentBlocks: parseAttachmentBlocks(wfRow?.attachments),
    mode: (cfg.conferMode as 'divide' | 'collaborate') === 'collaborate' ? 'collaborate' : 'divide',
    isolation: (cfg.conferIsolation as 'worktree' | 'shared') === 'worktree' ? 'worktree' : 'shared',
    buildRounds: sizing.rounds,
  });

  const repos = [...new Set(rows.map((r) => r.repo_name).filter(Boolean))];
  emitStepLog(step.workflowId, step.id, step.name,
    `Confer ${session.id.slice(0, 8)} started — ${sessionIds.length} cartridge(s) across `
    + `${repos.length} repo(s): ${repos.join(', ') || 'unnamed'}`, 'info');

  db.prepare('UPDATE workflow_steps SET executor_config = ? WHERE id = ?')
    .run(JSON.stringify({ ...cfg, conferSessionId: session.id }), step.id);
}

/**
 * Advance a confer step when its session ends.
 *
 * Polled on the same tick as deliberation rather than pushed from the conductor: the
 * conductor already owns session state and a callback into the executor would make the two
 * mutually dependent. A step that dispatches but never notices its work finished is the
 * failure that looks exactly like health — "1 running", forever.
 */
function processConferStep(workflowId: string, step: WorkflowStep): void {
  const sessionId = step.executorConfig.conferSessionId as string | undefined;
  if (!sessionId) return;

  const session = getConfer(sessionId);
  if (!session) {
    // The session vanished — cancelled and swept, or a database restored underneath us.
    // Fail the step rather than wait for something that no longer exists.
    failConferStep(step, `Confer ${sessionId.slice(0, 8)} no longer exists`);
    return;
  }
  if (session.status !== 'completed' && session.status !== 'cancelled') return;

  if (session.status === 'cancelled') {
    failConferStep(step, `Confer ${sessionId.slice(0, 8)} was cancelled`);
    return;
  }

  // Hand the confer's own record downstream. Later steps read dependency results, and a
  // summary written here would be a second, drifting account of what happened.
  const summary = conferSummary(session);
  emitStepLog(workflowId, step.id, step.name,
    `Confer ${sessionId.slice(0, 8)} completed — advancing`, 'success');
  completeStepFromSignal(step.id, summary);
}

/** Deliberation step — dispatch prompt to panel agents in parallel */
async function executeDeliberation(step: WorkflowStep): Promise<void> {
  const autoLaunch = !!step.executorConfig.autoLaunch;
  const repoPath = (step.executorConfig.repoPath as string) || '';
  const panelSize = (step.executorConfig.panelSize as number) || 2;

  if (autoLaunch) {
    // Auto-launch mode: find or spawn agents for the repo
    if (!repoPath) throw new Error('Auto-launch deliberation requires a repo path');

    const onlineAgents = findOnlineAgentsForRepo(repoPath);
    const needed = Math.max(0, panelSize - onlineAgents.length);

    if (needed > 0) {
      emitStepLog(step.workflowId, step.id, step.name,
        `Found ${onlineAgents.length}/${panelSize} agents for "${repoPath}" — launching ${needed} VS Code window(s)`, 'info');
      await launchVSCodeWindows(repoPath, needed, step.name);

      // Set phase to launching — poll loop will check for agents
      const updatedConfig = JSON.stringify({
        ...step.executorConfig,
        deliberationPhase: 'launching',
        launchedAt: new Date().toISOString(),
        panelResults: {},
      });
      db.prepare('UPDATE workflow_steps SET executor_config = ? WHERE id = ?')
        .run(updatedConfig, step.id);
      return;
    }

    // All agents available — pick the first N and dispatch immediately
    const panelAgentIds = onlineAgents.slice(0, panelSize);
    emitStepLog(step.workflowId, step.id, step.name,
      `All ${panelSize} agents online — dispatching deliberation`, 'info');
    dispatchDeliberationPrompts(step, panelAgentIds);
    return;
  }

  // Manual mode: use pre-selected panel agent IDs
  const panelAgentIds = (step.executorConfig.panelAgentIds as string[]) || [];
  if (panelAgentIds.length < 2) throw new Error('Deliberation requires at least 2 panel agents');
  dispatchDeliberationPrompts(step, panelAgentIds);
}

/** Dispatch the deliberation prompt to panel agents and set phase to collecting */
function dispatchDeliberationPrompts(step: WorkflowStep, panelAgentIds: string[]): void {
  const context = gatherDependencyContext(step);
  const prompt = (step.executorConfig.prompt as string) || step.description || step.name;
  // A panel deliberating as the FIRST step needs the same grounding a confer does.
  const fullPrompt = buildLaunchContext(db, step) + context + prompt;

  emitStepLog(step.workflowId, step.id, step.name, `Dispatching to ${panelAgentIds.length} panel agents for deliberation`, 'info');

  for (const agentId of panelAgentIds) {
    if (!agentId) continue;
    const agentName = getAgentName(agentId);
    const includeMemory = isMemoryEnabled(agentId);
    emitStepLog(step.workflowId, step.id, step.name, `Panel dispatch → "${agentName}"`, 'info');
    // Each panel member reports on its own channel — see buildPanelCompletionSuffix.
    dispatchStepCommand(step, agentId, fullPrompt + buildPanelCompletionSuffix(step.id, agentId), includeMemory);
  }

  // Set phase to collecting — processWorkflow will monitor panel agents
  const updatedConfig = JSON.stringify({
    ...step.executorConfig,
    panelAgentIds,
    deliberationPhase: 'collecting',
    panelResults: {},
  });
  db.prepare('UPDATE workflow_steps SET executor_config = ? WHERE id = ?')
    .run(updatedConfig, step.id);
}

// ── Quality Gate Presets ──────────────────────────────────────────
// Derived from .claude/commands/ skills — these get sent as prompts to agents.
// Each preset instructs the agent to perform a quality check and respond with a verdict.

const QUALITY_GATE_PRESETS: Record<string, { label: string; prompt: string }> = {
  /**
   * The work-standard gate (docs/WORK-STANDARD.md). Appended to new workflows by default.
   *
   * Distinct from the `test` gate, which asks "does the suite pass?" — a suite passes
   * happily when the fix only covered three of twelve cases and the tests only covered
   * those three. This gate asks the question that catches that: was the COMPLETE set
   * enumerated, and does a test exist that fails on a partial fix?
   */
  standard: {
    label: 'Work Standard',
    prompt: `You are auditing the preceding work against the NeonCore work standard (docs/WORK-STANDARD.md). You are NOT re-doing the work; you are checking whether it is genuinely finished.

## Step 1: Recover the scope
From the dependency output above, identify what was asked. Then go to the CODE and establish the complete set it should have touched — the registry, schema, enum, or call sites involved. State the count you find.

Do not take the reported scope on trust. The failure this gate exists to catch is work that handled the cases it happened to notice and reported success.

## Step 2: Check coverage
Compare what was changed against the set from Step 1. Name any member of the set that was missed.

## Step 3: Check the test
Find the test covering this work and read it. Ask specifically:
- Is it SET-BASED (iterates the registry / asserts the count), or example-based?
- Would it still pass if only SOME members of the set were handled?

An example-based test that passes on a partial fix is a FAIL even when the suite is green — that is the exact hole this standard closes.

## Step 4: Run it
Run the relevant tests and the type check. Record the real output.

## Step 5: Verdict
Respond on the FIRST LINE with exactly **PASS** or **FAIL**.
- PASS: every member of the set is handled, a set-based test covers it, and it passes.
- FAIL: members missed, no test, an example-based test that a partial fix would satisfy, or a failing check.

If FAIL, list precisely what is missing so the next attempt can finish it — name the specific unhandled members, not "incomplete coverage".`,
  },

  test: {
    label: 'Test Suite',
    prompt: `You are a QA engineer. Run the full test suite for this project.

## Step 1: Detect Test Framework
Check for package.json (vitest/jest/mocha), Cargo.toml (cargo test), pyproject.toml (pytest), go.mod (go test).

## Step 2: Run Tests
Execute the appropriate test command:
- Node (vitest): npx vitest run
- Node (jest): npx jest --verbose
- Rust: cargo test
- Python: pytest -v
- Go: go test ./... -v

## Step 3: Analyze Results
Review the output for failures, errors, and coverage.

If tests fail:
1. Determine if it's a test bug or a code bug
2. Fix the issue (prefer fixing the code if it's a real bug)
3. Re-run to verify

## Step 4: Verdict
After running tests, respond on the FIRST LINE with exactly **PASS** or **FAIL**.
- PASS: All tests pass (or failures are known/pre-existing and not related to recent changes)
- FAIL: New test failures found

Then provide a summary: how many tests ran, passed, failed, and what failed.`,
  },

  lint: {
    label: 'Lint & Type Check',
    prompt: `You are a code quality engineer. Run linting, formatting, and type checks for this project.

## Step 1: Detect Project Type
Check for package.json, Cargo.toml, pyproject.toml, go.mod.

## Step 2: Run Checks
**JavaScript/TypeScript** (if package.json):
- npx prettier --check . 2>/dev/null
- npm run lint 2>/dev/null || npx eslint . 2>/dev/null
- npx tsc --noEmit 2>/dev/null

**Rust** (if Cargo.toml):
- cargo fmt --check
- cargo clippy -- -D warnings

**Python** (if pyproject.toml):
- ruff check . 2>/dev/null || flake8 . 2>/dev/null
- ruff format --check . 2>/dev/null || black --check . 2>/dev/null
- mypy . 2>/dev/null

**Go** (if go.mod):
- go vet ./...
- gofmt -l .

## Step 3: Auto-Fix (if issues found)
Attempt auto-fix for formatting/lint issues, then re-run checks.

## Step 4: Verdict
Respond on the FIRST LINE with exactly **PASS** or **FAIL**.
- PASS: All checks pass clean (auto-fixes are OK)
- FAIL: Errors remain that couldn't be auto-fixed (type errors, unfixable lint errors)

Then list what passed, what was auto-fixed, and what still fails.`,
  },

  security: {
    label: 'Security Scan',
    prompt: `You are a security auditor. Perform a security review of the recent changes in this project.

## Step 1: Determine Scope
Check files changed since last commit:
git diff --name-only HEAD
git diff --name-only --cached
git status --porcelain

## Step 2: Secrets Scan
Search changed files for potential secrets: API keys, passwords, tokens, private keys, .env files staged for commit.

## Step 3: OWASP Vulnerability Check
Review changed files for:
- Injection (SQL, command, XSS)
- Broken auth/access control
- Data exposure (logging PII, unencrypted sensitive data)
- Path traversal
- Insecure deserialization

## Step 4: Dependency Audit
- npm audit --audit-level=high 2>/dev/null
- cargo audit 2>/dev/null
- pip-audit 2>/dev/null

## Step 5: Verdict
Respond on the FIRST LINE with exactly **PASS** or **FAIL**.
- PASS: No HIGH severity issues found
- FAIL: HIGH severity security issues found that must be addressed

Then list all findings with severity (CRITICAL/HIGH/MEDIUM/LOW).`,
  },

  'full-review': {
    label: 'Full Code Review',
    prompt: `You are a senior code reviewer. Perform a comprehensive code review of the recent changes.

## Step 1: Determine Scope
Check files changed on this branch:
git diff --name-only main...HEAD 2>/dev/null || git diff --name-only HEAD~5..HEAD

## Step 2: Lint & Format
Run appropriate linters for the project type. Auto-fix what you can.

## Step 3: Security Scan
Check for secrets, injection risks, auth issues, OWASP vulnerabilities.

## Step 4: Code Quality Review
- Identify up to 5 concrete improvements ranked by impact
- Focus on: race conditions, edge cases, architectural concerns, maintainability
- Check for missing error handling, resource leaks, performance issues

## Step 5: Test Coverage
Check if changed files have corresponding tests. Note any coverage gaps.

## Step 6: Verdict
Respond on the FIRST LINE with exactly **PASS** or **FAIL**.
- PASS: Code is production-ready (minor suggestions OK, no blocking issues)
- FAIL: Critical issues found that must be addressed before shipping

Then provide:
- Summary of issues found (blocking and non-blocking)
- Specific file:line references for each issue
- Recommended fixes`,
  },

  build: {
    label: 'Build Check',
    prompt: `You are a build engineer. Verify that this project builds successfully.

## Step 1: Detect Build System
Check for package.json (npm/yarn build), Cargo.toml (cargo build), pyproject.toml (python -m build), go.mod (go build), Makefile.

## Step 2: Run Build
Execute the appropriate build command:
- Node: npm run build
- Rust: cargo build --release
- Python: python -m build 2>/dev/null || pip install -e . 2>/dev/null
- Go: go build ./...

## Step 3: Verify
Check the build output for errors and warnings.

## Step 4: Verdict
Respond on the FIRST LINE with exactly **PASS** or **FAIL**.
- PASS: Build completes without errors
- FAIL: Build fails with errors

Then provide the build output summary.`,
  },
};

/** Quality gate step — dispatches a quality check skill to an agent, expects PASS/FAIL */
async function executeQualityGate(step: WorkflowStep): Promise<void> {
  const agentId = step.executorId;
  if (!agentId) throw new Error('Quality gate requires an agent ID');

  const { gateType, maxRetries } = agentGateOf(step);
  const customPrompt = (step.executorConfig.customPrompt as string) || '';
  const currentRetry = (step.executorConfig.currentRetry as number) || 0;

  const ledger = sessionLedger(agentId);

  // Use custom prompt or preset
  const preset = QUALITY_GATE_PRESETS[gateType];
  // On a retry the judging session already has the gate's instructions (the preset is 0.9–1.6k
  // chars): refer to them rather than re-sending them with every attempt.
  const gateInstructions = customPrompt || (preset?.prompt ?? QUALITY_GATE_PRESETS.test.prompt);
  const instructionsKind = `instructions:${step.id}`;
  const gateRef = alreadySent(ledger, instructionsKind, gateInstructions) ? instructionsReference(step) : '';
  const gateBody = gateRef && gateRef.length < gateInstructions.length ? gateRef : gateInstructions;
  noteSent(ledger, instructionsKind, gateInstructions);
  // A gate judging the FIRST step of a run has nothing upstream to read, so without this it
  // is asked to assess work it was never told the purpose of.
  const basePrompt = buildLaunchContext(db, step) + gateBody;

  // If this is a retry, prepend feedback from the previous failure
  const lastFeedback = (step.executorConfig.lastFeedback as string) || '';
  const routedBack = (step.executorConfig._routingFeedback as string) || '';
  const feedbackBlock = (lastFeedback
    ? `\n\n[FEEDBACK FROM PREVIOUS ATTEMPT — address these issues]\n${lastFeedback}\n\n---\n\n`
    : '') + (routedBack ? `${routedBack}\n\n---\n\n` : '');
  // A suite step whose other half is the Work Standard Check: the server already ran the suite on
  // this code and it passed — the auditor is told so, and told not to run it again.
  const suiteGreen = (step.executorConfig._suiteGreen as string) || '';
  // A repo with security commands and no test command: the server ran those, the tests are still the gate's.
  const securityGreen = (step.executorConfig._securityGreen as string) || '';
  const suiteBlock = suiteGreen
    ? `[THE FULL SUITE ALREADY PASSED on exactly this code — the NeonCore server ran it. Do not run it again; audit the work.]\n${suiteGreen}\n\n---\n\n`
    : securityGreen
      ? `[THE SECURITY CHECKS ALREADY PASSED on exactly this code — the NeonCore server ran them. Do not run them again. The project has no test command set, so the tests are still yours to run.]\n${securityGreen}\n\n---\n\n`
      : '';

  const depContext = gatherDependencyContext(step, ledger);
  // Name where a FAIL sends the work. A retry otherwise resets only the gate's direct
  // dependencies — for the auto-appended Work Standard gate that is Notify, so run 86's retry
  // re-sent a notification and re-audited unchanged work. See retryTargets().
  const upstream = upstreamStepNames(step);
  const retryHint = upstream.length > 0
    ? `\n\nIf FAIL: add a line \`RETRY FROM: <step name>\` naming the step in this run that must redo the work — `
      + `it and every step after it re-run with your feedback. Choose from: ${upstream.map((s) => `"${s}"`).join(', ')}.`
    : '';
  const finalPrompt = depContext + suiteBlock + feedbackBlock + basePrompt + retryHint
    + buildCompletionSuffix(step.id, false, ledger)
    + `\n\nThe \`result\` you report MUST begin with PASS or FAIL on its first line — the gate verdict is read from it.`;

  const agentName = getAgentName(agentId);
  const gateLabel = preset?.label ?? gateType;
  emitStepLog(step.workflowId, step.id, step.name, `Dispatching quality gate [${gateLabel}] to "${agentName}" (attempt ${currentRetry + 1}/${maxRetries + 1})`, 'info');

  // Line 1 marks this dispatch so the session guard can see the engine received it.
  const markedFinalPrompt = markStepPrompt(step.id, suiteWordingForAgent(finalPrompt, agentId, runGoalId(step.workflowId)));
  db.prepare(
    // The session is recorded WITH the prompt: a dispatch the guard cannot attribute to a
    // session is a dispatch it can never judge (see lib/step-session-guard.ts).
    `UPDATE workflow_steps
        SET dispatched_prompt = ?,
            dispatch_session_id = COALESCE((SELECT session_id FROM agents WHERE id = ?), ''),
            dispatch_agent_id = ?
      WHERE id = ?`,
  ).run(markedFinalPrompt, agentId, agentId, step.id);
  const includeMemory = isMemoryEnabled(agentId);
  if (dispatchStepCommand(step, agentId, markedFinalPrompt, includeMemory)) noteStepDispatched(ledger, step.id, step.workflowId);
}

/**
 * A gate's type and retry budget as an AGENT judges it. A `suite` step is one only when no repo of
 * the run has a test command (see executeSuiteStep): then it is the gate it replaced —
 * `fallbackGate: 'test'` for a former test gate, `'standard'` for the Work Standard Check a run
 * without any gate would have been given (one retry, as that gate has).
 */
function agentGateOf(step: WorkflowStep): { gateType: string; maxRetries: number; label: string } {
  const cfg = step.executorConfig;
  const gateType = step.executorType === 'suite'
    ? ((cfg.fallbackGate as string) || 'test')
    : ((cfg.gateType as string) || 'test');
  // Zero is meaningful for terminal evidence gates: one failed evaluation must stop rather
  // than resetting its dependency and manufacturing a second report from unchanged evidence.
  const maxRetries = step.executorType === 'suite'
    ? (gateType === 'standard' ? 1 : 2)
    : ((cfg.maxRetries as number | undefined) ?? 2);
  return { gateType, maxRetries, label: QUALITY_GATE_PRESETS[gateType]?.label ?? gateType };
}

/** Is this step being run by the server right now (or about to be), rather than judged by an agent? */
function runsOnServer(step: WorkflowStep, what: 'serverRun' | 'testRun' = 'serverRun'): boolean {
  if (step.executorType === 'suite') return suitePlan(step.id)[what];
  // A plain test gate in a project that has a test command: asking an agent to run the suite is
  // exactly the instruction the project's settings retire.
  if (step.executorType !== 'quality-gate') return false;
  const cfg = step.executorConfig;
  if (((cfg.gateType as string) || 'test') !== 'test' || (cfg.customPrompt as string)) return false;
  return suitePlan(step.id)[what];
}

/** Suite steps whose command is executing in THIS process. A `running` one not in here was cut off by a restart. */
const runningSuites = new Set<string>();

const SUITE_DEFAULT_CYCLES = 3;

/** A red server suite's retry budget: its own `maxRetries`, else its loop's `maxCycles`. */
function suiteBudget(step: WorkflowStep): { maxRetries: number; label: string } {
  const cfg = step.executorConfig;
  if (step.executorType === 'quality-gate') return { maxRetries: (cfg.maxRetries as number | undefined) ?? 2, label: 'Suite' };
  const n = Number(cfg.maxRetries ?? cfg.maxCycles ?? SUITE_DEFAULT_CYCLES);
  return { maxRetries: Number.isFinite(n) && n >= 0 ? n : SUITE_DEFAULT_CYCLES, label: 'Suite' };
}

function writeConfig(stepId: string, change: (cfg: Record<string, unknown>) => Record<string, unknown>): Record<string, unknown> {
  const row = db.prepare('SELECT executor_config FROM workflow_steps WHERE id = ?').get(stepId) as { executor_config?: string } | undefined;
  let cfg: Record<string, unknown> = {};
  try { cfg = JSON.parse(row?.executor_config || '{}') as Record<string, unknown>; } catch { /* start clean */ }
  const next = change(cfg);
  db.prepare('UPDATE workflow_steps SET executor_config = ? WHERE id = ?').run(JSON.stringify(next), stepId);
  return next;
}

/** What a suite run leaves on its step for the dashboard and the ledger: ran or reused, and how long. */
function suiteRecord(res: SuiteResult): Record<string, unknown> {
  return {
    passed: res.passed, durationMs: res.durationMs, at: new Date().toISOString(),
    repos: res.repos.map((r) => ({
      home: r.home, checkout: r.checkout, command: r.command, mode: r.mode, base: r.base, outcome: r.outcome,
      ...(r.reusedAt ? { reusedAt: r.reusedAt } : {}),
      passed: r.passed, timedOut: r.timedOut, exitCode: r.exitCode, durationMs: r.durationMs,
      changedFiles: r.changedFiles, changedPaths: r.changedPaths.slice(0, 20),
      security: r.security.map((c) => ({
        check: c.check, label: SECURITY_CHECK_LABEL[c.check], command: c.command, outcome: c.outcome, ...(c.reusedAt ? { reusedAt: c.reusedAt } : {}),
        passed: c.passed, timedOut: c.timedOut, exitCode: c.exitCode, durationMs: c.durationMs,
      })),
    })),
  };
}

/**
 * A suite step. Where a repo of the run has a test command, the SERVER runs it — no prompt, no
 * cartridge — and the result is read as a gate verdict: green completes, red goes back to the work
 * with the output. Where none has, the step is the agent gate it replaced, dispatched as before.
 * A repo's security commands run here too, with or without a test command: red goes back to the
 * work like a red suite; green with no test command hands the tests to the agent gate.
 */
async function executeSuiteStep(step: WorkflowStep): Promise<void> {
  const plan = suitePlan(step.id);
  const noCartridge = !step.executorId || step.executorId === '__deferred__';
  if (!plan.serverRun || !plan.settings || (!plan.testRun && noCartridge)) {
    if (noCartridge) {
      throw new Error(`Step "${step.name}" has no cartridge assigned and the project has no test command for the server to run. Set one in the project's check settings, or pick a cartridge.`);
    }
    step.executorConfig = writeConfig(step.id, (cfg) => { const { _serverSuite, ...rest } = cfg; void _serverSuite; return { ...rest, _asAgentGate: true }; });
    await executeQualityGate(step);
    return;
  }

  runningSuites.add(step.id);
  try {
    const force = step.executorConfig._force === true;
    step.executorConfig = writeConfig(step.id, (cfg) => { const { _asAgentGate, _suiteGreen, _securityGreen, ...rest } = cfg; void _asAgentGate; void _suiteGreen; void _securityGreen; return { ...rest, _serverSuite: true }; });
    // Nothing is dispatched: no prompt for the session guard to chase, no cartridge that owes a report.
    db.prepare("UPDATE workflow_steps SET dispatched_prompt = '', dispatch_agent_id = '', dispatch_session_id = '' WHERE id = ?").run(step.id);
    const startedAt = (db.prepare('SELECT started_at FROM workflow_steps WHERE id = ?').get(step.id) as { started_at?: string } | undefined)?.started_at ?? null;
    const named = plan.targets.filter((t) => t.commands || SECURITY_CHECKS.some((c) => t.security?.[c]));
    emitStepLog(step.workflowId, step.id, step.name,
      `Running the ${plan.testRun ? 'suite' : 'security checks'} on the server in ${named.length} repo${named.length === 1 ? '' : 's'}${force ? ' (run anyway)' : ''} — no cartridge is asked`, 'info');

    const res = await runSuite(plan.targets, { projectId: plan.projectId, pilotId: plan.pilotId, settings: plan.settings, force });

    // The step was cancelled, skipped or restarted while the command ran: this result is not its verdict.
    const row = db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(step.id) as Record<string, unknown> | undefined;
    if (!row || row.status !== 'running' || ((row.started_at as string | null) ?? null) !== startedAt) return;
    writeConfig(step.id, (cfg) => { const { _force, ...rest } = cfg; void _force; return { ...rest, _suite: suiteRecord(res) }; });
    for (const r of res.repos) {
      if (r.outcome !== 'skipped') {
        emitStepLog(step.workflowId, step.id, step.name,
          `${r.home}: ${r.outcome === 'reused' ? 'passed earlier on exactly this code — not run again'
            : r.outcome === 'unchanged' ? 'failed, and nothing changed since — not run again'
            : `${r.passed ? 'passed' : r.timedOut ? 'timed out' : 'failed'} in ${(r.durationMs / 1000).toFixed(1)}s (${r.mode})`}`,
          r.passed ? 'success' : 'warn');
      }
      for (const c of r.security) {
        emitStepLog(step.workflowId, step.id, step.name,
          `${r.home} · ${SECURITY_CHECK_LABEL[c.check]}: ${c.outcome === 'reused' ? 'passed earlier on exactly this code — not run again'
            : c.outcome === 'unchanged' ? 'failed, and nothing changed since — not run again'
            : `${c.passed ? 'passed' : c.timedOut ? 'timed out' : 'failed'} in ${(c.durationMs / 1000).toFixed(1)}s`}`,
          c.passed ? 'success' : 'warn');
      }
    }
    const fresh = normalizeStep(db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(step.id) as Record<string, unknown>);
    const allSteps = (db.prepare('SELECT * FROM workflow_steps WHERE workflow_id = ?').all(step.workflowId) as Record<string, unknown>[]).map(normalizeStep);
    // Out of trips back to the work: the run does not fail and nothing after the suite starts — it
    // waits for a person (Needs You), who can change the code and continue, run the suite on the
    // base commit to see whether it was red before this work, or run it anyway.
    const budget = suiteBudget(fresh);
    if (!res.passed && ((fresh.executorConfig.currentRetry as number) || 0) >= budget.maxRetries) {
      const unchanged = res.repos.some((r) => r.outcome === 'unchanged');
      holdStepBlocked(step.id,
        `The suite is still red after ${budget.maxRetries} trip${budget.maxRetries === 1 ? '' : 's'} back to the work`
        + `${unchanged ? ' — and nothing has changed since it last failed, so it was not run again' : ''}. `
        + 'Fix it and continue, run it on the base commit to see whether it was already red, or run it anyway.',
        res.text, 'server');
      return;
    }
    // Green, and this suite stands where the Work Standard Check goes: the suite proves the tests
    // pass, not that the work covered the whole set — so the audit still runs, on a cartridge, told
    // the suite is green. (A suite that replaced a plain test gate has nothing more to ask.)
    if (res.passed && fresh.executorConfig.fallbackGate === 'standard' && fresh.executorId && fresh.executorId !== '__deferred__') {
      fresh.executorConfig = writeConfig(step.id, (cfg) => {
        const { _serverSuite, ...rest } = cfg; void _serverSuite;
        return { ...rest, _asAgentGate: true, _suiteGreen: res.text.slice(0, 1500) };
      });
      emitStepLog(step.workflowId, step.id, step.name, 'The suite is green — now the Work Standard Check on the work itself', 'info');
      await executeQualityGate(fresh);
      return;
    }
    // Green security checks in a project with no test command: that is not a green suite. The
    // tests are the agent gate's, as they were before — it is told what the server already ran.
    if (res.passed && !plan.testRun) {
      fresh.executorConfig = writeConfig(step.id, (cfg) => {
        const { _serverSuite, ...rest } = cfg; void _serverSuite;
        return { ...rest, _asAgentGate: true, _securityGreen: res.text.slice(0, 1500) };
      });
      emitStepLog(step.workflowId, step.id, step.name, 'The security checks are green — no test command is set, so a cartridge runs the tests', 'info');
      await executeQualityGate(fresh);
      return;
    }
    processQualityGateResult(step.workflowId, fresh, res.text, allSteps, budget);
  } finally {
    runningSuites.delete(step.id);
    advanceWorkflowsSoon();
  }
}

/** Is this a suite the server ran, now waiting for a person because it stayed red? */
export function suiteHoldOf(stepId: string): { step: WorkflowStep } | { error: string } {
  const row = db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(stepId) as Record<string, unknown> | undefined;
  if (!row) return { error: 'Step not found' };
  const step = normalizeStep(row);
  if (!blockedHoldOf(step.executorConfig) || !isServerRunConfig(step.executorConfig)) return { error: 'This step is not a red suite waiting for you' };
  return { step };
}

/**
 * "Run anyway" on a red suite that is waiting for you: the command executes even though nothing
 * changed since it failed. (Plain "continue" is continueBlocked — it runs only if the code changed.)
 */
export function rerunSuite(stepId: string, opts: { force?: boolean; backToWork?: boolean } = {}): CoverageActionResult {
  const held = suiteHoldOf(stepId);
  if ('error' in held) return { ok: false, error: held.error };
  const r = continueBlocked(stepId, opts.force ? 'Run the suite anyway.' : '');
  if (!r.ok) return r;
  // "Back to the work": the trips are given again, so a red result goes to the work step with the
  // output instead of straight back to you.
  if (opts.force || opts.backToWork) {
    writeConfig(stepId, (cfg) => ({ ...cfg, ...(opts.force ? { _force: true } : {}), ...(opts.backToWork ? { currentRetry: 0 } : {}) }));
  }
  return { ok: true };
}

const baseRuns = new Set<string>();
const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * "Run suite on base": the full command, in a throwaway checkout of the commit the work started
 * from — was it red before this work? Changes nothing about the step except a `_baseRun` note.
 *
 * The throwaway checkout has only what git tracks: a project whose suite needs installed
 * dependencies or build output (node_modules, a venv) fails there for that reason, and the note
 * says so rather than calling the base red.
 */
export function runSuiteOnBase(stepId: string): CoverageActionResult {
  const row = db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(stepId) as Record<string, unknown> | undefined;
  if (!row) return { ok: false, error: 'Step not found' };
  const step = normalizeStep(row);
  const plan = suitePlan(stepId);
  if (!plan.testRun || !plan.settings) return { ok: false, error: 'No repo of this run has a test command for the server to run' };
  if (baseRuns.has(stepId)) return { ok: false, error: 'The suite is already running on the base commit' };
  baseRuns.add(stepId);
  const settings = plan.settings;
  writeConfig(stepId, (cfg) => ({ ...cfg, _baseRun: { running: true, at: new Date().toISOString() } }));
  emitStepUpdate(stepId);
  emitStepLog(step.workflowId, stepId, step.name, 'Running the suite on the base commit (a throwaway checkout — the work is not touched)', 'info');

  const work = (async () => {
    const lines: string[] = [];
    let ran = 0, red = 0;
    for (const t of plan.targets) {
      if (!t.commands) continue;
      let access: RepoAccess;
      try { access = repoAccessFor(t.checkout); } catch (err) { lines.push(`${t.home}: cannot be reached — ${err instanceof Error ? err.message : String(err)}`); continue; }
      const base = await mergeBase(access);
      const head = (await access.run('git rev-parse HEAD', 20_000).catch(() => null))?.output.trim() ?? '';
      if (!base) { lines.push(`${t.home}: no base commit can be told (no default branch to compare with) — not run.`); continue; }
      if (base === head) { lines.push(`${t.home}: this checkout is on the default branch's own commit — there is no earlier base to run on.`); continue; }
      const made = await access.run('mktemp -d', 20_000).catch(() => null);
      const tmp = made && made.exitCode === 0 ? made.output.trim().split('\n').pop()!.trim() : '';
      if (!tmp) { lines.push(`${t.home}: could not create a throwaway folder — not run.`); continue; }
      try {
        const add = await access.run(`git worktree add --detach ${shq(tmp)} ${base}`, 60_000);
        if (add.exitCode !== 0) { lines.push(`${t.home}: could not check out ${base.slice(0, 12)} — ${add.output.trim().slice(-300)}`); continue; }
        // Same machine, same repo — the command simply starts in the throwaway checkout. No
        // fingerprint: a base run is never reused and never stands in for the work's own result.
        const there: RepoAccess = { ...access, run: (command, ms) => access.run(`cd ${shq(tmp)} && ${command}`, ms), fingerprint: async () => NO_FINGERPRINT };
        const res = await runSuite([{ checkout: tmp, home: t.home, commands: t.commands }],
          { projectId: plan.projectId, settings, force: true, fullOnly: true, accessFor: () => there });
        const r = res.repos[0];
        ran++; if (!r.passed) red++;
        lines.push(`${t.home} at ${base.slice(0, 12)}: ${r.passed ? 'PASSED' : r.timedOut ? 'TIMED OUT' : `FAILED (exit ${r.exitCode ?? 'none'})`} — $ ${r.command}`);
        if (!r.passed && r.output) lines.push(r.output.trim().slice(-1500));
      } finally {
        await access.run(`git worktree remove --force ${shq(tmp)}`, 60_000).catch(() => null);
      }
    }
    const verdict = ran === 0 ? 'not-run' : red === 0 ? 'green' : 'red';
    const summary = verdict === 'green' ? 'The suite PASSES on the base commit: this work turned it red.'
      : verdict === 'red' ? 'The suite FAILS on the base commit too. Either it was already red before this work, or it needs something a clean checkout does not have (installed dependencies, build output) — the output below says which.'
      : 'The suite could not be run on a base commit.';
    writeConfig(stepId, (cfg) => ({ ...cfg, _baseRun: { running: false, at: new Date().toISOString(), verdict, summary, text: lines.join('\n').slice(-6000) } }));
    emitStepLog(step.workflowId, stepId, step.name, `Base run: ${summary}`, verdict === 'green' ? 'success' : 'warn');
  })().catch((err) => {
    writeConfig(stepId, (cfg) => ({ ...cfg, _baseRun: { running: false, at: new Date().toISOString(), verdict: 'not-run', summary: `The base run failed to start: ${err instanceof Error ? err.message : String(err)}`, text: '' } }));
  }).finally(() => { baseRuns.delete(stepId); emitStepUpdate(stepId); });
  trackInFlight(work).catch(() => { /* recorded on the step */ });
  return { ok: true };
}

/** Steps the work cannot be redone in: they only report or notify. */
const PASS_THROUGH_TYPES = new Set(['connector']);

/** Every step upstream of `step`, in run order. What a gate may name in RETRY FROM. */
function upstreamStepNames(step: WorkflowStep): string[] {
  const rows = db.prepare('SELECT id, name, depends_on, position_y FROM workflow_steps WHERE workflow_id = ?')
    .all(step.workflowId) as { id: string; name: string; depends_on: string; position_y: number }[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const seen = new Set<string>();
  const walk = (ids: string[]) => {
    for (const id of ids) {
      if (seen.has(id) || !byId.has(id)) continue;
      seen.add(id);
      walk(JSON.parse(byId.get(id)!.depends_on || '[]') as string[]);
    }
  };
  walk(step.dependsOn);
  return rows.filter((r) => seen.has(r.id)).sort((a, b) => a.position_y - b.position_y).map((r) => r.name);
}

/**
 * Which steps a failed gate resets, and which of them receive its feedback.
 *
 * Always at least the old behaviour — the gate's direct dependencies — so a template that loops
 * through its gate (the performance template resets its approval step this way) is never
 * narrowed. Two additions:
 *  - a dependency that only notifies (a connector) is passed through to ITS dependencies, so the
 *    retry reaches a step that does work (run 86's gate reset only Notify);
 *  - `RETRY FROM: <name>` in the verdict, if that step is upstream of the gate, resets it and
 *    every step between it and the gate, feedback on the named step. A name that is not
 *    upstream is ignored: the gate may choose where to go back to, not invent a step.
 */
function retryTargets(gate: WorkflowStep, verdict: string, allSteps: WorkflowStep[], routedTargetId?: string):
  { reset: string[]; feedbackOn: Set<string>; named: string | null } {
  const byId = new Map(allSteps.map((s) => [s.id, s]));
  const reset = new Set<string>();
  const feedbackOn = new Set<string>();

  const climb = (ids: string[]) => {
    for (const id of ids) {
      const s = byId.get(id);
      if (!s || reset.has(id)) continue;
      reset.add(id);
      if (PASS_THROUGH_TYPES.has(s.executorType)) climb(s.dependsOn);
      else feedbackOn.add(id);
    }
  };
  climb(gate.dependsOn);

  let named: string | null = null;
  const m = verdict.match(/^\s*RETRY FROM:\s*"?([^"\n]+?)"?\s*$/im);
  const upstream = new Set<string>();
  const walk = (ids: string[]) => {
    for (const id of ids) {
      if (upstream.has(id) || !byId.has(id)) continue;
      upstream.add(id);
      walk(byId.get(id)!.dependsOn);
    }
  };
  walk(gate.dependsOn);
  // The agent's own RETRY FROM wins — it has seen the failure. A routing rule on the gate that
  // matched the verdict is the template author's answer, used when the agent named nothing.
  const want = m ? m[1].trim().toLowerCase() : '';
  const target = (want && allSteps.find((s) => upstream.has(s.id) && s.name.trim().toLowerCase() === want))
    || (routedTargetId && upstream.has(routedTargetId) ? byId.get(routedTargetId) : undefined);
  if (target) {
    named = target.name;
    // target + every upstream step that depends (transitively) on it: the path to the gate.
    const onPath = (id: string, seen = new Set<string>()): boolean => {
      if (id === target.id) return true;
      if (seen.has(id)) return false;
      seen.add(id);
      return (byId.get(id)?.dependsOn ?? []).some((d) => onPath(d, seen));
    };
    for (const id of upstream) if (onPath(id)) reset.add(id);
    feedbackOn.add(target.id);
  }
  return { reset: [...reset], feedbackOn, named };
}

/**
 * A reset step starts over, not from where its last run stopped: the loop re-reads its count,
 * a confer starts a new session (the old, completed one would otherwise complete the step on
 * the next tick), and a confer wait note is cleared.
 */
function freshRunConfig(cfg: Record<string, unknown>): Record<string, unknown> {
  const {
    _resolvedLoopCount, _currentLoop, _loopExtensions, _lastLoopResult,
    conferSessionId, conferWaitingOn, conferWaitingSince, ...rest
  } = cfg;
  void _resolvedLoopCount; void _currentLoop; void _loopExtensions; void _lastLoopResult;
  void conferSessionId; void conferWaitingOn; void conferWaitingSince;
  return rest;
}

/** Handle quality-gate result: PASS completes, FAIL triggers retry or fails */
function processQualityGateResult(
  workflowId: string,
  step: WorkflowStep,
  result: string,
  allSteps: WorkflowStep[],
  // A server-run suite brings its own budget and name; an agent-judged gate is read off its config.
  as: { maxRetries: number; label: string } = agentGateOf(step),
) {
  const now = new Date().toISOString();
  const passed = isPassingGateVerdict(result);
  const currentRetry = (step.executorConfig.currentRetry as number) || 0;
  const maxRetries = as.maxRetries;
  const gateLabel = as.label;

  if (passed) {
    db.prepare('UPDATE workflow_steps SET status = ?, result = ?, completed_at = ? WHERE id = ?')
      .run('completed', result, now, step.id);
    emitStepUpdate(step.id);
    emitStepLog(workflowId, step.id, step.name, `Quality gate [${gateLabel}] PASSED`, 'success');
    console.log(`[workflow-v2] Quality gate "${step.name}" PASSED`);
  } else if (currentRetry < maxRetries) {
    const nextRetry = currentRetry + 1;
    emitStepLog(workflowId, step.id, step.name, `Quality gate [${gateLabel}] FAILED (retry ${nextRetry}/${maxRetries}) — re-running`, 'warn');

    // A routing rule on the gate is read against its FAIL verdict: it names where the retry goes
    // back to. (It is never read against a PASS — a gate that passed must not loop.)
    const routed = matchingRoutingRule(step, result, allSteps);
    const { reset, feedbackOn, named } = retryTargets(step, result, allSteps, routed?.target.id);
    const usedRule = !!routed && named === routed.target.name && !/^\s*RETRY FROM:/im.test(result);

    const updatedConfig = JSON.stringify({
      ...step.executorConfig,
      currentRetry: nextRetry,
      lastFeedback: result,
      ...(usedRule ? { cycleCount: routed!.cycle } : {}),
    });
    db.prepare('UPDATE workflow_steps SET status = ?, result = ?, executor_config = ?, started_at = NULL, completed_at = NULL WHERE id = ?')
      .run('pending', '', updatedConfig, step.id);
    emitStepUpdate(step.id);

    // Reset the work the gate is judging, so the retry can actually redo it — see retryTargets.
    if (usedRule) {
      emitStepLog(workflowId, step.id, step.name,
        `Routing: condition "${routed!.rule.condition} '${routed!.rule.value}'" matched the FAIL — retrying from "${named}" (cycle ${routed!.cycle}/${routed!.maxCycles})`, 'warn');
    } else if (named) {
      emitStepLog(workflowId, step.id, step.name, `Retrying from "${named}", as the gate asked`, 'warn');
    }
    for (const depId of reset) {
      const dep = allSteps.find((s) => s.id === depId);
      if (!dep) continue;
      const gets = feedbackOn.has(depId);
      const updatedDepConfig = JSON.stringify(freshRunConfig({
        ...dep.executorConfig,
        ...(gets ? {
          retryFeedback: `[Quality gate "${gateLabel}" feedback from attempt ${nextRetry}]\n${result}`,
          prompt: dep.executorConfig.prompt
            ? `${dep.executorConfig.prompt}\n\n[QUALITY GATE FEEDBACK — please address these issues]\n${result}`
            : dep.executorConfig.prompt,
        } : {}),
      }));

      db.prepare('UPDATE workflow_steps SET status = ?, result = ?, error = ?, started_at = NULL, completed_at = NULL, executor_config = ? WHERE id = ?')
        .run('pending', '', '', updatedDepConfig, depId);
      emitStepUpdate(depId);
      emitStepLog(workflowId, depId, dep.name,
        gets ? `Reset for quality gate retry ${nextRetry} with feedback` : `Reset for quality gate retry ${nextRetry}`, 'warn');
    }
  } else {
    const failure = `Quality gate [${gateLabel}] failed after ${maxRetries} retries`;
    db.prepare('UPDATE workflow_steps SET status = ?, result = ?, error = ?, completed_at = ? WHERE id = ?')
      .run('failed', result, failure, now, step.id);
    emitStepUpdate(step.id);
    emitStepLog(workflowId, step.id, step.name, `Quality gate [${gateLabel}] FAILED — retries exhausted (${maxRetries})`, 'error');

    // Some gates are explicit stop points rather than repair loops. End the run and mark
    // downstream work skipped so the dashboard cannot leave a failed workflow "running".
    if (step.executorConfig.terminalOnFail === true) {
      const pending = db.prepare(
        `SELECT id FROM workflow_steps WHERE workflow_id = ? AND status = 'pending'`,
      ).all(workflowId) as Array<{ id: string }>;
      db.prepare(
        `UPDATE workflow_steps
            SET status = 'skipped', error = ?, completed_at = ?
          WHERE workflow_id = ? AND status = 'pending'`,
      ).run(`Skipped after terminal failure: ${step.name}`, now, workflowId);
      for (const pendingStep of pending) emitStepUpdate(pendingStep.id);
      db.prepare(
        `UPDATE workflows SET status = 'failed', error = ?, completed_at = ? WHERE id = ?`,
      ).run(failure, now, workflowId);
      emitWorkflowUpdate(workflowId);
    }
    console.log(`[workflow-v2] Quality gate "${step.name}" FAILED — retries exhausted`);
  }
}

/** Main step dispatcher — routes to the appropriate execution function */
// ─── Conditional Routing ─────────────────────────────────────────────────────

/** Evaluate a single routing condition against the step result */
function evaluateRoutingCondition(condition: string, value: string, result: string): boolean {
  switch (condition) {
    case 'contains': return result.includes(value);
    case 'not_contains': return !result.includes(value);
    case 'starts_with': return result.trimStart().startsWith(value);
    case 'matches_regex': {
      try { return new RegExp(value, 'i').test(result); } catch { return false; }
    }
    default: return false;
  }
}

type RoutingRule = { id: string; condition: string; value: string; nextStepId: string };

const GATE_STEP_TYPES = new Set(['quality-gate', 'review-gate', 'suite']);

/**
 * Every step on a dependency path from `targetId` up to `sourceId`, both included — what has to
 * run again for the source to be re-evaluated on the target's new output. Empty when the target
 * is not upstream of the source (a sideways or forward jump).
 */
function pathBetween(targetId: string, sourceId: string, allSteps: WorkflowStep[]): string[] {
  const byId = new Map(allSteps.map((s) => [s.id, s]));
  const ancestors = new Set<string>();
  const walk = (id: string) => {
    if (ancestors.has(id) || !byId.has(id)) return;
    ancestors.add(id);
    for (const d of byId.get(id)!.dependsOn) walk(d);
  };
  walk(sourceId);
  if (!ancestors.has(targetId)) return [];
  const reaches = new Map<string, boolean>();
  const reachesTarget = (id: string): boolean => {
    if (id === targetId) return true;
    if (reaches.has(id)) return reaches.get(id)!;
    reaches.set(id, false); // cycle guard
    const r = (byId.get(id)?.dependsOn ?? []).some(reachesTarget);
    reaches.set(id, r);
    return r;
  };
  return [...ancestors].filter(reachesTarget);
}

/**
 * The first rule on `step` whose condition matches `result` and whose target is a step of this
 * run, or null. A matching rule whose target is NOT in the run is reported rather than skipped in
 * silence: that is how every rule in every run failed for as long as routing targets were left
 * behind when step ids were regenerated (see lib/step-refs.ts).
 */
function matchingRoutingRule(step: WorkflowStep, result: string, allSteps: WorkflowStep[]):
  { rule: RoutingRule; target: WorkflowStep; cycle: number; maxCycles: number } | null {
  const rules = (step.executorConfig.routingRules as RoutingRule[] | undefined) || [];
  if (rules.length === 0) return null;
  const maxCycles = (step.executorConfig.maxCycles as number) || 5;
  const cycleCount = (step.executorConfig.cycleCount as number) || 0;

  for (const rule of rules) {
    if (!evaluateRoutingCondition(rule.condition, rule.value, result)) continue;
    const target = allSteps.find((s) => s.id === rule.nextStepId);
    if (!target) {
      emitStepLog(step.workflowId, step.id, step.name,
        `Routing rule "${rule.condition} '${rule.value}'" matched, but its target ${String(rule.nextStepId).slice(0, 8)} is not a step in this run — rule skipped`, 'warn');
      continue;
    }
    if (cycleCount >= maxCycles) {
      emitStepLog(step.workflowId, step.id, step.name,
        `Routing rule "${rule.condition} '${rule.value}'" matched, but its cycles are used up (${maxCycles}/${maxCycles}) — normal flow proceeds`, 'warn');
      return null;
    }
    return { rule, target, cycle: cycleCount + 1, maxCycles };
  }
  return null;
}

/** What the routed-back target is told about why it is running again. */
function routingFeedback(source: WorkflowStep, rule: RoutingRule, result: string, cycle: number, maxCycles: number): string {
  const body = result.length > DEP_RESULT_MAX_CHARS ? result.slice(0, DEP_RESULT_MAX_CHARS) + '...truncated' : result;
  return `[ROUTED BACK — "${source.name}" matched ${rule.condition.replace('_', ' ')} "${rule.value}" `
    + `(cycle ${cycle}/${maxCycles}). Address this, then report again. Its result:]\n${body}`;
}

/**
 * Apply routing rules for a just-completed WORK step. Returns the target that fired, or null.
 *
 * A rule that fires is a LOOP: the target and every step between it and this one run again, this
 * one included, so the condition is re-checked against the new output. This used to reset only
 * the target — the firing step stayed `completed`, so everything downstream of it went ahead
 * while the target re-ran, and the condition was never evaluated again.
 *
 * Gates are not routed here: a gate only completes on PASS, and a PASS must never loop back. A
 * gate's rules are read against its FAIL verdict instead (see processQualityGateResult).
 */
function applyRoutingRules(step: WorkflowStep, allSteps: WorkflowStep[]): string | null {
  if (GATE_STEP_TYPES.has(step.executorType)) return null;
  const match = matchingRoutingRule(step, step.result, allSteps);
  if (!match) return null;
  const { rule, target, cycle, maxCycles } = match;
  const config = step.executorConfig;

  const path = pathBetween(target.id, step.id, allSteps);
  const reset = path.length > 0 ? path : [target.id];
  const feedback = routingFeedback(step, rule, step.result, cycle, maxCycles);

  for (const id of reset) {
    const s = allSteps.find((x) => x.id === id);
    if (!s) continue;
    let cfg: Record<string, unknown>;
    if (id === step.id) {
      // The firing step keeps its rule state — the cycle count is what bounds the loop.
      cfg = { ...config, cycleCount: cycle, _routingAppliedAt: step.completedAt };
    } else {
      cfg = freshRunConfig({ ...s.executorConfig });
      for (const key of Object.keys(cfg)) if (key.startsWith('_')) delete cfg[key];
      if (id === target.id) cfg._routingFeedback = feedback;
    }
    db.prepare(
      "UPDATE workflow_steps SET status = 'pending', result = '', error = '', started_at = NULL, completed_at = NULL, executor_config = ? WHERE id = ?",
    ).run(JSON.stringify(cfg), id);
    emitStepUpdate(id);
  }
  if (!reset.includes(step.id)) {
    db.prepare('UPDATE workflow_steps SET executor_config = ? WHERE id = ?')
      .run(JSON.stringify({ ...config, cycleCount: cycle, _routingAppliedAt: step.completedAt }), step.id);
    emitStepUpdate(step.id);
  }

  const others = reset.filter((id) => id !== target.id && id !== step.id).length;
  emitStepLog(
    step.workflowId, step.id, step.name,
    `Routing: condition "${rule.condition} '${rule.value}'" matched — re-running "${target.name}"`
      + (reset.includes(step.id) ? `${others ? ` and ${others} step(s) after it` : ''}, then this step again` : '')
      + ` (cycle ${cycle}/${maxCycles})`,
    'info',
  );
  console.log(`[workflow-v2] Routing fired on "${step.name}" → target "${target.name}" (cycle ${cycle}/${maxCycles})`);
  return target.id;
}

// ─── Coverage: every task, or a person decides ────────────────────────────────
//
// See lib/coverage-loop.ts for the rule. These are the parts that move the run.

interface CoverageHold { done: number | null; total: number | null; outstanding: string[]; why: string; detail: string; at: string }

/** Read a just-completed coverage step and act on it. */
function evaluateCoverage(step: WorkflowStep, allSteps: WorkflowStep[]): void {
  const cfg = step.executorConfig;
  const covCfg = coverageConfigOf(cfg)!;
  const coverage = parseCoverage(step.result || '');
  const history = Array.isArray(cfg._coveragePasses) ? (cfg._coveragePasses as number[]) : [];
  const passes = Number(cfg._coverageLoops) || 0;
  const decision = decideCoverage(coverage, history[history.length - 1], passes, covCfg);

  if (decision.action === 'complete') {
    db.prepare('UPDATE workflow_steps SET executor_config = ? WHERE id = ?').run(JSON.stringify({
      ...cfg, _coverageAppliedAt: step.completedAt, _coveragePasses: [...history, coverage!.done],
    }), step.id);
    recordCoverage(step, 'complete', coverage);
    emitStepLog(step.workflowId, step.id, step.name,
      `Coverage: ${coverage!.done}/${coverage!.total} — every task is done.`, 'success');
    return;
  }
  if (decision.action === 'loop-back') {
    const ok = loopBackForCoverage(step, allSteps, coverage!, false);
    if (ok) return;
    holdForCoverage(step, coverage, `its work step (${covCfg.retryFrom.join(', ')}) is not in this run`);
    return;
  }
  holdForCoverage(step, coverage, decision.why);
}

function holdForCoverage(step: WorkflowStep, coverage: Coverage | null, why: string): void {
  const cfg = step.executorConfig;
  const history = Array.isArray(cfg._coveragePasses) ? (cfg._coveragePasses as number[]) : [];
  const detail = holdDetail(step.name, coverage, why);
  const hold: CoverageHold = {
    done: coverage?.done ?? null, total: coverage?.total ?? null,
    outstanding: coverage?.outstanding ?? [], why, detail, at: new Date().toISOString(),
  };
  db.prepare('UPDATE workflow_steps SET executor_config = ? WHERE id = ?').run(JSON.stringify({
    ...cfg, _coverageAppliedAt: step.completedAt, _coverageHold: hold,
    _coveragePasses: coverage ? [...history, coverage.done] : history,
  }), step.id);
  recordCoverage(step, 'held', coverage, why);
  emitStepUpdate(step.id);
  emitStepLog(step.workflowId, step.id, step.name, `Holding: ${detail}`, 'warn');
  notifyNeedsAttention(step, 'Tasks still open', detail, 'workflow_tasks_outstanding');
  emitRunHeld(step.workflowId);
}

/**
 * Send the run back to the work: the retryFrom step(s) and everything between them and the
 * coverage step run again. The work step is told what is open and given a budget sized to it.
 * False when no retryFrom step exists in this run.
 */
function loopBackForCoverage(step: WorkflowStep, allSteps: WorkflowStep[], coverage: Coverage, forced: boolean): boolean {
  const covCfg = coverageConfigOf(step.executorConfig)!;
  const targets = covCfg.retryFrom
    .map((name) => allSteps.find((s) => s.name === name))
    .filter((s): s is WorkflowStep => !!s);
  if (targets.length === 0) return false;

  const cfg = step.executorConfig;
  const history = Array.isArray(cfg._coveragePasses) ? (cfg._coveragePasses as number[]) : [];
  const pass = (Number(cfg._coverageLoops) || 0) + 1;
  const max = covCfg.maxPasses ?? MAX_COVERAGE_PASSES;
  const remaining = Math.max(1, coverage.total - coverage.done);
  const feedback = loopBackFeedback(coverage, pass, max, forced);

  const reset = new Set<string>([step.id]);
  for (const t of targets) for (const id of pathBetween(t.id, step.id, allSteps)) reset.add(id);
  for (const t of targets) reset.add(t.id);

  for (const id of reset) {
    const s = allSteps.find((x) => x.id === id);
    if (!s) continue;
    let next: Record<string, unknown>;
    if (id === step.id) {
      const { _coverageHold: _h, ...rest } = s.executorConfig;
      void _h;
      next = { ...rest, _coverageAppliedAt: step.completedAt, _coverageLoops: pass, _coveragePasses: [...history, coverage.done] };
    } else {
      const wasDeferred = s.executorConfig._wasDeferred;
      next = freshRunConfig({ ...s.executorConfig });
      for (const key of Object.keys(next)) if (key.startsWith('_')) delete next[key];
      if (wasDeferred) next._wasDeferred = wasDeferred;
      if (targets.some((t) => t.id === id)) {
        next._routingFeedback = feedback;
        // A looped work step runs once per task that is LEFT, not once per task in the epic.
        const lc = next as LoopConfig;
        if (lc.loopCountFrom || Number(lc.loopCount) > 1) next._resolvedLoopCount = Math.min(remaining, MAX_LOOP_CEILING);
        // A confer sizes its build rounds from what is left (see executeConfer).
        if (s.executorType === 'confer') next._coverageRemaining = remaining;
      }
    }
    db.prepare(
      "UPDATE workflow_steps SET status = 'pending', result = '', error = '', started_at = NULL, completed_at = NULL, executor_config = ? WHERE id = ?",
    ).run(JSON.stringify(next), id);
    emitStepUpdate(id);
  }

  recordCoverage(step, forced ? 'continued' : 'loop-back', coverage);
  emitStepLog(step.workflowId, step.id, step.name,
    `Coverage: ${coverage.done}/${coverage.total} — ${coverage.total - coverage.done} task(s) still open. `
      + `${forced ? 'You chose to keep working: ' : ''}sending the run back to ${targets.map((t) => `"${t.name}"`).join(' and ')} `
      + `(pass ${pass}${forced ? '' : ` of at most ${max}`}), then this check again.`, 'warn');
  return true;
}

export interface CoverageActionResult { ok: boolean; error?: string }

function heldCoverageStep(stepId: string): { step: WorkflowStep; hold: CoverageHold; all: WorkflowStep[] } | { error: string } {
  const row = db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(stepId) as Record<string, unknown> | undefined;
  if (!row) return { error: 'Step not found' };
  const step = normalizeStep(row);
  const hold = step.executorConfig._coverageHold as CoverageHold | undefined;
  if (!hold) return { error: 'This step is not holding for open tasks' };
  const wf = db.prepare('SELECT status FROM workflows WHERE id = ?').get(step.workflowId) as { status?: string } | undefined;
  if (wf?.status !== 'running') return { error: `The run is ${wf?.status ?? 'gone'}` };
  const all = (db.prepare('SELECT * FROM workflow_steps WHERE workflow_id = ?').all(step.workflowId) as Record<string, unknown>[])
    .map(normalizeStep);
  return { step, hold, all };
}

/** "Keep working": back to the work, whatever the progress rule said. */
export function continueCoverageWork(stepId: string): CoverageActionResult {
  const got = heldCoverageStep(stepId);
  if ('error' in got) return { ok: false, error: got.error };
  const coverage: Coverage = {
    done: got.hold.done ?? 0,
    total: got.hold.total ?? Math.max(1, (got.hold.done ?? 0) + 1),
    outstanding: got.hold.outstanding,
  };
  if (!loopBackForCoverage(got.step, got.all, coverage, true)) {
    return { ok: false, error: 'The work step this check sends the run back to is not in this run' };
  }
  advanceWorkflowsSoon();
  return { ok: true };
}

/** "Accept as it is": the run goes on with the tasks still open, and says so. */
export function acceptCoverage(stepId: string): CoverageActionResult {
  const got = heldCoverageStep(stepId);
  if ('error' in got) return { ok: false, error: got.error };
  const { _coverageHold: _h, ...rest } = got.step.executorConfig;
  void _h;
  db.prepare('UPDATE workflow_steps SET executor_config = ? WHERE id = ?').run(JSON.stringify({
    ...rest, _coverageAccepted: { done: got.hold.done, total: got.hold.total, at: new Date().toISOString() },
  }), stepId);
  recordCoverage(got.step, 'accepted',
    got.hold.total === null ? null : { done: got.hold.done ?? 0, total: got.hold.total, outstanding: got.hold.outstanding },
    'Accepted by you with tasks still open.');
  emitStepUpdate(stepId);
  emitStepLog(got.step.workflowId, stepId, got.step.name,
    `Accepted with ${got.hold.total !== null ? `${(got.hold.total ?? 0) - (got.hold.done ?? 0)} task(s)` : 'tasks'} still open — the run goes on.`, 'warn');
  advanceWorkflowsSoon();
  return { ok: true };
}

// ─── Blocked on a person ─────────────────────────────────────────────────────
//
// A step whose agent cannot go on without a person — run a gate that needs sudo, supply a
// credential, amend a locked test — used to be able to say only "done". So it did, with
// "NEXT: Person: …" in its text: every step after it was dispatched and finished having done
// nothing, the gate failed and retried twice with nothing changed, and the run was marked failed
// (runs #14, #17). The report now says `blocked`, and the step HOLDS, like a coverage hold:
//
//   running ──report {blocked}──▶ completed + _blockedHold ──continue──▶ pending (note in
//                                   │  nothing after it starts,           _routingFeedback;
//                                   │  no gate, no retry, run not failed  currentRetry kept)
//                                   └──stop──▶ run cancelled
//
// test/step-blocked.test.ts covers every executor type that reports through a webhook.

export interface BlockedHold { ask: string; by: string; at: string }

export const MAX_BLOCKED_ASK_CHARS = 600;

export function holdStepBlocked(stepId: string, ask: string, result: string, by = ''): boolean {
  const row = db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(stepId) as Record<string, unknown> | undefined;
  if (!row) return false;
  const step = normalizeStep(row);
  if (step.status !== 'running') return false;
  const now = new Date().toISOString();
  const hold: BlockedHold = { ask: ask.trim().slice(0, MAX_BLOCKED_ASK_CHARS), by: by || step.executorId || '', at: now };
  const stored = `BLOCKED: ${hold.ask}${result.trim() ? `\n\n${result.trim()}` : ''}`;
  db.prepare("UPDATE workflow_steps SET status = 'completed', completed_at = ?, result = ?, error = '', executor_config = ? WHERE id = ? AND status = 'running'")
    .run(now, stored, JSON.stringify({ ...step.executorConfig, _blockedHold: hold }), stepId);
  emitStepUpdate(stepId);
  emitStepLog(step.workflowId, stepId, step.name, `Blocked — waiting for you: ${hold.ask}`, 'warn');
  notifyNeedsAttention(step, 'Blocked — needs you', hold.ask, 'workflow_blocked');
  emitRunHeld(step.workflowId);
  emitWorkflowUpdate(step.workflowId);
  advanceWorkflowsSoon();
  return true;
}

export const blockedHoldOf = (cfg: Record<string, unknown>): BlockedHold | null =>
  (cfg._blockedHold && typeof cfg._blockedHold === 'object' ? cfg._blockedHold as BlockedHold : null);

function heldBlockedStep(stepId: string): { step: WorkflowStep; hold: BlockedHold } | { error: string } {
  const row = db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(stepId) as Record<string, unknown> | undefined;
  if (!row) return { error: 'Step not found' };
  const step = normalizeStep(row);
  const hold = blockedHoldOf(step.executorConfig);
  if (!hold) return { error: 'This step is not blocked on you' };
  const wf = db.prepare('SELECT status FROM workflows WHERE id = ?').get(step.workflowId) as { status?: string } | undefined;
  if (wf?.status !== 'running') return { error: `The run is ${wf?.status ?? 'gone'}` };
  return { step, hold };
}

/**
 * A step held blocked whose own agent may still report: the person answered in the cartridge's chat
 * instead of pressing "Done — continue", so the agent went on and now has a result (or a new block).
 * Not a red suite the server runs: that hold is the suite's, and nothing an agent says settles it.
 */
export function reportableWhileBlocked(stepId: string): boolean {
  const got = heldBlockedStep(stepId);
  return !('error' in got) && !isServerRunConfig(got.step.executorConfig);
}

/**
 * Take a held step back to running so its report lands through the one completion path. Called
 * only once the report has passed its checks: a refused report leaves the hold as it was.
 */
export function resumeBlockedForReport(stepId: string): boolean {
  if (!reportableWhileBlocked(stepId)) return false;
  const got = heldBlockedStep(stepId) as { step: WorkflowStep; hold: BlockedHold };
  const next = { ...got.step.executorConfig };
  delete next._blockedHold;
  db.prepare("UPDATE workflow_steps SET status = 'running', completed_at = NULL, result = '', executor_config = ? WHERE id = ? AND status = 'completed'")
    .run(JSON.stringify(next), stepId);
  emitStepLog(got.step.workflowId, stepId, got.step.name, 'Unblocked in the cartridge\'s own chat — its report is taken.', 'info');
  return true;
}

/** "Done — continue": the blocked step runs again, told what it was blocked on and what you did. */
export function continueBlocked(stepId: string, note = ''): CoverageActionResult {
  const got = heldBlockedStep(stepId);
  if ('error' in got) return { ok: false, error: got.error };
  const wasDeferred = got.step.executorConfig._wasDeferred;
  // The same reset a coverage loop-back gives a step it re-runs — minus the retry count, which a
  // person unblocking it did not spend.
  const next = freshRunConfig({ ...got.step.executorConfig });
  for (const key of Object.keys(next)) if (key.startsWith('_')) delete next[key];
  if (wasDeferred) next._wasDeferred = wasDeferred;
  if (got.step.executorType === 'deliberation') {
    delete next.panelResults;
    next.deliberationPhase = 'collecting';
  }
  next._routingFeedback = `[UNBLOCKED BY THE PERSON] You stopped this step as blocked on: ${got.hold.ask}\n`
    + `${note.trim() ? `They say: ${note.trim()}` : 'They have marked it done.'}\n`
    + 'Check that it holds, then do the step. If you are still blocked, report blocked again with what is missing.';
  db.prepare("UPDATE workflow_steps SET status = 'pending', result = '', error = '', started_at = NULL, completed_at = NULL, executor_config = ? WHERE id = ?")
    .run(JSON.stringify(next), stepId);
  emitStepUpdate(stepId);
  emitStepLog(got.step.workflowId, stepId, got.step.name, `Unblocked by you — running "${got.step.name}" again.`, 'info');
  emitWorkflowUpdate(got.step.workflowId);
  advanceWorkflowsSoon();
  return { ok: true };
}

/** The run's id when this step is blocked on you and its run can still be stopped. */
export function blockedRunOf(stepId: string): { runId: string } | { error: string } {
  const got = heldBlockedStep(stepId);
  return 'error' in got ? got : { runId: got.step.workflowId };
}

// ─── External Connector Step ─────────────────────────────────────────────────

/** Substitute {{variable}} placeholders in a template string */
function substituteVars(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? '');
}

/** Decision step — presents a structured choice to the human and waits.
 *  Completion happens via POST /api/workflows/v2/:id/steps/:stepId/decide. */
async function executeDecisionStep(step: WorkflowStep): Promise<void> {
  const config = step.executorConfig;
  if (!config.question) throw new Error('Decision step requires a question in executorConfig');

  emitStepLog(
    step.workflowId, step.id, step.name,
    `Decision required: "${config.question}" — waiting for human choice`,
    'info',
  );

  // Native app push — a decision gate blocks the run on a human, same as an approval.
  // Deep-links into the run so the choice can be made from the phone. Fire-and-forget.
  // Bell AND push. The push alone meant the run looked like ordinary work on the desktop,
  // which is where people actually watch it.
  // A feature's run settles a gate that names its default — the attention sweep takes it now and
  // says so quietly. Telling the person "Decision needed" for a choice nobody asks them to make is
  // the noise that hides the real asks (Beam's triage gate after 0 P1 / 0 P2, 2026-11-23).
  if (recommendationOf(JSON.stringify(config)) && effectiveAutonomy(step.workflowId).level !== 'manual' && featureTakesDecisions(step.workflowId)) {
    emitRunHeld(step.workflowId);
  } else {
    notifyNeedsAttention(
      step,
      'Decision needed',
      String(config.question).slice(0, 300),
      'decision_gate',
    );
  }

  // Step stays in `running` state; the /decide endpoint completes it.
}

/**
 * fetch() for a connector, plus one step-log line when the response says it was SIMULATED — the
 * offline sandbox answers outside requests itself (sandbox/sim/offline-net.mjs) and marks them
 * with `x-sandbox-simulated`, so the run shows that nothing was actually posted.
 */
async function connectorFetch(step: WorkflowStep, url: string, init: RequestInit): Promise<Response> {
  const res = await fetch(url, init);
  const simulated = res.headers.get('x-sandbox-simulated');
  if (simulated) emitStepLog(step.workflowId, step.id, step.name, `Sandbox: simulated ${simulated}`, 'info');
  return res;
}

/** Execute an external connector step (Slack, GitHub, Linear, or generic HTTP) */
async function executeConnectorStep(step: WorkflowStep): Promise<void> {
  const config = step.executorConfig;
  const connectorType = config.connectorType as string;
  if (!connectorType) throw new Error('Connector step requires connectorType in executorConfig');

  const depContext = config.includeDepOutput ? gatherDependencyContext(step) : '';
  const agentName = step.executorId ? getAgentName(step.executorId) : 'NeonCore';
  const wfRow = db.prepare('SELECT name FROM workflows WHERE id = ?').get(step.workflowId) as { name: string } | undefined;
  const workflowName = wfRow?.name || step.workflowId.slice(0, 8);

  // Collect project/cartridge names from assigned steps in this workflow
  const assignedAgents = db.prepare(
    `SELECT DISTINCT COALESCE(a.repo_name, a.name) AS label
     FROM workflow_steps ws
     JOIN agents a ON a.id = ws.executor_id
     WHERE ws.workflow_id = ? AND ws.executor_id != '' AND ws.executor_id != '__deferred__'`
  ).all(step.workflowId) as { label: string }[];
  const projects = assignedAgents.map((r) => r.label).filter(Boolean);
  const projectName = projects.join(', ');

  const vars: Record<string, string> = {
    result: depContext,
    stepName: step.name,
    workflowName,
    agentName,
    projectName,
    timestamp: new Date().toISOString(),
  };

  emitStepLog(step.workflowId, step.id, step.name, `Executing connector: ${connectorType}`, 'info');

  // What the step records as its result. Most connectors only report that they ran.
  let resultText = `Connector "${connectorType}" executed successfully`;

  switch (connectorType) {
    case 'slack': {
      const webhookUrl = config.webhookUrl as string;
      if (!webhookUrl) throw new Error(`${connectorType} connector requires webhookUrl`);
      const text = substituteVars(
        (config.messageTemplate as string) || '{{workflowName}} — {{stepName}} completed:\n{{result}}',
        vars,
      );
      const res = await connectorFetch(step, webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      if (!res.ok) throw new Error(`${connectorType} webhook returned ${res.status}: ${res.statusText}`);
      break;
    }

    case 'github': {
      const token = config.githubToken as string;
      const repo = config.githubRepo as string;
      const action = (config.githubAction as string) || 'create_issue';
      if (!token) throw new Error('GitHub connector requires githubToken');
      if (!repo) throw new Error('GitHub connector requires githubRepo');
      const headers = {
        'Authorization': `token ${token}`,
        'Accept': 'application/vnd.github.v3+json',
        'Content-Type': 'application/json',
      };
      if (action === 'create_issue') {
        const res = await connectorFetch(step, `https://api.github.com/repos/${repo}/issues`, {
          method: 'POST', headers,
          body: JSON.stringify({
            title: substituteVars((config.githubTitle as string) || '{{workflowName}}: {{stepName}}', vars),
            body: substituteVars((config.githubBody as string) || '{{result}}', vars),
          }),
        });
        if (!res.ok) throw new Error(`GitHub create_issue returned ${res.status}`);
      } else if (action === 'comment_pr') {
        const prNumber = config.githubPrNumber as string;
        if (!prNumber) throw new Error('GitHub comment_pr requires githubPrNumber');
        const res = await connectorFetch(step, `https://api.github.com/repos/${repo}/issues/${prNumber}/comments`, {
          method: 'POST', headers,
          body: JSON.stringify({ body: substituteVars((config.githubBody as string) || '{{result}}', vars) }),
        });
        if (!res.ok) throw new Error(`GitHub comment_pr returned ${res.status}`);
      } else if (action === 'trigger_workflow') {
        const workflowId = config.githubWorkflowId as string;
        if (!workflowId) throw new Error('GitHub trigger_workflow requires githubWorkflowId');
        const res = await connectorFetch(step, `https://api.github.com/repos/${repo}/actions/workflows/${workflowId}/dispatches`, {
          method: 'POST', headers,
          body: JSON.stringify({ ref: 'main' }),
        });
        if (!res.ok) throw new Error(`GitHub trigger_workflow returned ${res.status}`);
      } else {
        throw new Error(`Unknown GitHub action: ${action}`);
      }
      break;
    }

    case 'linear': {
      const apiKey = config.linearApiKey as string;
      const teamId = config.linearTeamId as string;
      const action = (config.linearAction as string) || 'create_issue';
      if (!apiKey) throw new Error('Linear connector requires linearApiKey');
      if (!teamId) throw new Error('Linear connector requires linearTeamId');
      const headers = { 'Authorization': apiKey, 'Content-Type': 'application/json' };
      if (action === 'create_issue') {
        const res = await connectorFetch(step, 'https://api.linear.app/graphql', {
          method: 'POST', headers,
          body: JSON.stringify({
            query: `mutation CreateIssue($title: String!, $description: String, $teamId: String!) {
              issueCreate(input: { title: $title, description: $description, teamId: $teamId }) {
                success issue { id identifier url }
              }
            }`,
            variables: {
              title: substituteVars((config.linearTitle as string) || '{{workflowName}}: {{stepName}}', vars),
              description: substituteVars((config.linearDescription as string) || '{{result}}', vars),
              teamId,
            },
          }),
        });
        if (!res.ok) throw new Error(`Linear create_issue returned ${res.status}`);
      } else if (action === 'update_issue') {
        const issueId = config.linearIssueId as string;
        if (!issueId) throw new Error('Linear update_issue requires linearIssueId');
        const res = await connectorFetch(step, 'https://api.linear.app/graphql', {
          method: 'POST', headers,
          body: JSON.stringify({
            query: `mutation UpdateIssue($id: String!, $description: String) {
              issueUpdate(id: $id, input: { description: $description }) { success }
            }`,
            variables: {
              id: issueId,
              description: substituteVars((config.linearDescription as string) || '{{result}}', vars),
            },
          }),
        });
        if (!res.ok) throw new Error(`Linear update_issue returned ${res.status}`);
      } else {
        throw new Error(`Unknown Linear action: ${action}`);
      }
      break;
    }

    case 'http': {
      const url = config.httpUrl as string;
      if (!url) throw new Error('HTTP connector requires httpUrl');
      const method = (config.httpMethod as string) || 'POST';
      const customHeaders = (config.httpHeaders as Record<string, string>) || {};
      const bodyTemplate = (config.httpBodyTemplate as string) || '{"message": "{{result}}"}';
      const res = await connectorFetch(step, substituteVars(url, vars), {
        method,
        headers: { 'Content-Type': 'application/json', ...customHeaders },
        body: method !== 'GET' ? substituteVars(bodyTemplate, vars) : undefined,
      });
      if (!res.ok) throw new Error(`HTTP connector returned ${res.status}: ${res.statusText}`);
      break;
    }

    case 'system-notify': {
      // Build title — include project name if not already in the custom title
      const defaultTitle = projectName
        ? `{{workflowName}} — Done · {{projectName}}`
        : `{{workflowName}} — Done`;
      const title = substituteVars((config.title as string) || defaultTitle, vars);
      const body = substituteVars((config.message as string) || '{{workflowName}} completed.', vars);

      // In-app bell notification
      getIO().emit('workflow_notification' as any, {
        id: crypto.randomUUID(),
        workflowId: step.workflowId,
        workflowName,
        title,
        body,
        projects,
        timestamp: new Date().toISOString(),
        kind: 'finished',
      });

      await notifyAll({
        title, body,
        data: {
          type: 'workflow_connector_notification',
          workflowId: step.workflowId,
          stepId: step.id,
        },
      }).catch(() => {});
      break;
    }

    case 'capture-learnings': {
      // Collect all completed step results from this workflow run
      const completedSteps = db.prepare(
        `SELECT name, result FROM workflow_steps WHERE workflow_id = ? AND status = 'completed' AND result != '' ORDER BY completed_at ASC`
      ).all(step.workflowId) as { name: string; result: string }[];

      // Get the project_id for this workflow
      const wfProjectRow = db.prepare('SELECT project_id FROM workflows WHERE id = ?').get(step.workflowId) as { project_id: string | null } | undefined;
      const projectId = wfProjectRow?.project_id || null;

      const contentTemplate = (config.content as string) || '';
      let content: string;
      if (contentTemplate) {
        content = substituteVars(contentTemplate, vars);
      } else {
        // Auto-synthesize from step results
        // ONE LINE PER STEP — the agent's own first line (its headline), not the first 500 chars
        // of its output. Later runs of this workflow are given the first 600 chars of this; as
        // 500-char excerpts that was the header and the opening of step one, cut mid-sentence.
        const stepSummaries = completedSteps
          .filter((s) => s.name !== step.name)
          .map((s) => {
            const headline = agentReportOf(s.result).split(/\r?\n/).map((l) => l.trim())
              .find((l) => l && !/^NEXT: /.test(l) && l !== '---') ?? '';
            return `- ${s.name}: ${headline.length > 160 ? `${headline.slice(0, 157)}...` : headline}`;
          })
          .join('\n');
        content = `## Workflow: ${workflowName} — ran on ${new Date().toISOString().slice(0, 10)}\n${stepSummaries || 'No step results captured.'}`;
      }

      const tagsRaw = config.tags as string | undefined;
      const tags = tagsRaw ? JSON.parse(tagsRaw) : [];

      const { randomUUID } = await import('crypto');
      db.prepare(
        `INSERT INTO project_learnings (id, project_id, workflow_id, workflow_name, content, tags, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(randomUUID(), projectId, step.workflowId, workflowName, content, JSON.stringify(tags), new Date().toISOString());

      emitStepLog(step.workflowId, step.id, step.name,
        `Learnings captured for workflow "${workflowName}"${projectId ? ' and stored to project' : ' (no project assigned)'}`, 'success');
      break;
    }

    case 'save-to-project': {
      // Write workflow output as an MD file to {primary_repo}/.neoncore/docs/
      const wfProjRow = db.prepare('SELECT project_id FROM workflows WHERE id = ?').get(step.workflowId) as { project_id: string | null } | undefined;
      const saveProjectId = wfProjRow?.project_id || null;

      if (!saveProjectId) {
        emitStepLog(step.workflowId, step.id, step.name, 'No project linked to this workflow — skipping save-to-project', 'warn');
        break;
      }

      const projRow = db.prepare('SELECT primary_repo FROM projects WHERE id = ?').get(saveProjectId) as { primary_repo: string } | undefined;
      if (!projRow?.primary_repo) {
        emitStepLog(step.workflowId, step.id, step.name, 'Project has no primary_repo path — skipping save-to-project', 'warn');
        break;
      }

      const { promises: fsPromises } = await import('fs');
      const pathMod = await import('path');

      const docsDir = pathMod.join(projRow.primary_repo, '.neoncore', 'docs');
      await fsPromises.mkdir(docsDir, { recursive: true });

      const dateStr = new Date().toISOString().slice(0, 10);
      const safeName = workflowName.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
      const filePath = pathMod.join(docsDir, `${safeName}-${dateStr}.md`);

      // Collect completed step results to build the doc
      const docSteps = db.prepare(
        `SELECT name, result FROM workflow_steps WHERE workflow_id = ? AND status = 'completed' AND result != '' ORDER BY completed_at ASC`
      ).all(step.workflowId) as { name: string; result: string }[];

      const docContent = [
        `# ${workflowName}`,
        `*Generated by NeonCore — ${new Date().toLocaleString()}*`,
        '',
        ...docSteps
          .filter((s) => s.name !== step.name)
          .map((s) => `## ${s.name}\n\n${s.result}`),
      ].join('\n\n');

      await fsPromises.writeFile(filePath, docContent, 'utf8');

      emitStepLog(step.workflowId, step.id, step.name,
        `Saved workflow output to ${filePath}`, 'success');
      break;
    }

    case 'launch-workflow': {
      // Start the next workflow of a chain (CE: Phase 3 → Phase 4). See lib/workflow-continue.ts.
      const { continueIntoWorkflow } = await import('./workflow-continue.js');
      const outcome = continueIntoWorkflow(step);
      if (outcome.kind === 'skipped') {
        resultText = `Not continued: ${outcome.reason}.`;
        emitStepLog(step.workflowId, step.id, step.name, resultText, 'warn');
      } else {
        resultText = `Continued into "${outcome.templateName}" — run ${outcome.runId}`;
        emitStepLog(step.workflowId, step.id, step.name,
          outcome.alreadyLaunched ? `${resultText} (started earlier)` : resultText, 'success');
        emitWorkflowUpdate(outcome.runId);
      }
      break;
    }

    default:
      throw new Error(`Unknown connector type: ${connectorType}`);
  }

  const now = new Date().toISOString();
  db.prepare('UPDATE workflow_steps SET status = ?, result = ?, completed_at = ? WHERE id = ?')
    .run('completed', resultText, now, step.id);
  emitStepUpdate(step.id);
  emitStepLog(step.workflowId, step.id, step.name, resultText, 'success');
  // A connector takes milliseconds; its successor should not wait a full poll for it.
  advanceWorkflowsSoon();
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * If a step declares a `branch` in its config, create a git worktree on the target
 * agent's repo and remember its path (config._worktreePath). dispatchStepCommand then
 * tells the agent to `cd` there — so "step A → Claude, step B → Codex, each on its own
 * branch" produces isolated, independently-mergeable work. Idempotent (createWorktree
 * reuses an existing dir), so looped/re-run steps don't refail. Failure is logged, not
 * fatal — the step still runs in the main checkout.
 */
// ─── A fresh session per phase ─────────────────────────────────────────────────────
//
// Every step of a run is typed into the same live session, and nothing ever empties it: CE: Full
// Delivery put ~38 prompts, and every reply and tool output they produced, into one conversation,
// re-read on every model call after them — a cost that grows with the SQUARE of the run's length,
// and ends in a compaction that keeps only a summary of the early steps. The session ledger stops
// NeonCore re-sending what the session holds; this stops the session holding a whole run.
//
// At a phase boundary the cartridge's session is cleared (/clear) and the step is sent into the
// new one. Nothing the step needs is lost: the ledger starts over with the clear, so that prompt
// carries everything in full — the goal brief, the previous phase's hand-off (dependency results),
// the contract — which is what a phase boundary hands over anyway. The code is on disk.
//
// WHEN: a step marked `freshSession: true` (a template can mark a phase-opening step so; CE: Full Delivery did until it was removed), or any
// step once this run has typed FRESH_SESSION_AFTER_RUN_DISPATCHES prompts into the session. Applies
// to every step that types one prompt into one cartridge: work steps, command steps, and gates.
// NEVER: for an engine whose session NeonCore cannot see (no ledger: Codex); for a step
// the run has not yet put anything into the session for (what is there is the user's own
// conversation, not ours to clear); for a redo — a gate retry or routed re-run builds on the attempt
// it is correcting; with `freshSession: false`.
//
// HOW, event-driven, in three waits — each with a backstop, none able to strand the step:
//  1. The TURN must be over. A step's completion arrives mid-turn (report_step_done is a tool call;
//     the agent still writes its closing message after it), and input typed into a busy Claude Code
//     is queued and later submitted as a plain message — a queued "/clear" would be sent to the
//     model as text, not run. So /clear waits for the Stop hook's completion check to ALLOW the stop
//     (routes/agents.ts → onTurnEnded), or goes at once if the turn already ended. No turn end
//     within idleWaitMs: no fresh session — the step is sent into the current one, as before.
//  2. The CLEAR must be confirmed: Claude reports SessionEnd with reason "clear" (routes/agents.ts
//     → onSessionCleared); the step is then sent after a short settle. No confirmation within
//     fallbackMs: the step is sent anyway, with the ledger forgotten, so it still carries
//     everything in full.
//  3. Exactly once: whichever path sends it claims the step first (dispatchIntoFreshSession).
// The step is marked running throughout, so it holds the cartridge (cartridgeHold) and nothing else
// is typed into it in between.

/**
 * A run that has typed this many prompts into one session gets a fresh one at its next step. The
 * same number as the ledger's refresh backstop, deliberately: at that point the ledger would re-send
 * the full context into the OLD session anyway, so clearing first costs no extra prompt text and
 * drops everything the session was carrying. Measured at 20 tasks (sandbox/workflow-test --profile):
 * prompt chars unchanged; context re-read −61% (Epic: Task by Task), −77% (Epic: Two Repos), −60%
 * (CE Develop and Optimize). At 15 the re-read cut was smaller and Two Repos paid +5% chars.
 */
export const FRESH_SESSION_AFTER_RUN_DISPATCHES = LEDGER_REFRESH_DISPATCHES;

const freshTiming = { settleMs: 1_500, fallbackMs: 20_000, idleWaitMs: 60_000 };
let freshTimers = 0;
registerPending(() => freshTimers > 0);

/** Test seam: the settle after a clear, the confirmation window, and the wait for the turn to end. */
export function __setFreshSessionTimingForTests(t: Partial<typeof freshTiming>): void {
  Object.assign(freshTiming, t);
}

interface FreshSessionMark {
  at: string; reason: string; agentId: string;
  clearSentAt?: string; confirmedAt?: string; dispatchedAt?: string;
}

/** Step types that type one prompt into one cartridge — the only ones a fresh session applies to. */
const FRESH_SESSION_TYPES = new Set(['claude-code', '', 'command', 'quality-gate', 'review-gate', 'suite']);

/** The step's fresh-session mark when it is still waiting to be dispatched into the new session. */
function pendingFreshSession(step: WorkflowStep): FreshSessionMark | null {
  const mark = step.executorConfig._freshSession as FreshSessionMark | undefined;
  return mark && typeof mark === 'object' && mark.at && !mark.dispatchedAt ? mark : null;
}

function saveMark(step: WorkflowStep, mark: FreshSessionMark): void {
  step.executorConfig = { ...step.executorConfig, _freshSession: mark };
  db.prepare('UPDATE workflow_steps SET executor_config = ? WHERE id = ?').run(JSON.stringify(step.executorConfig), step.id);
}

/** Why this dispatch should go into a fresh session, or null to use the current one. */
function freshSessionReason(step: WorkflowStep): string | null {
  if (!FRESH_SESSION_TYPES.has(step.executorType || '')) return null;
  // The server runs it: there is no session to clear.
  if ((step.executorType === 'suite' || step.executorType === 'quality-gate') && runsOnServer(step, 'testRun')) return null;
  const agentId = dispatchTargets(step)[0];
  const ledger = agentId ? sessionLedger(agentId) : null;
  if (!ledger) return null;
  const cfg = step.executorConfig;
  if (cfg.freshSession === false) return null;
  // A redo builds on the attempt it is correcting: a gate's retry, a reset step given the gate's
  // feedback, a step a routing rule sent the run back to.
  if (Number(cfg.currentRetry) > 0 || cfg.retryFeedback || cfg._routingFeedback) return null;
  const sent = runDispatchesIn(ledger, step.workflowId);
  if (sent === 0) return null;
  if (cfg.freshSession === true && (Number(cfg._currentLoop) || 1) === 1) return 'it opens a new phase';
  if (sent >= FRESH_SESSION_AFTER_RUN_DISPATCHES) return `this run has typed ${sent} prompts into the current one`;
  return null;
}

// When a turn ended, and whether it is still over: lib/turn-state.ts (shared with the queue).

/** Park the step for a fresh session. It is always parked; /clear goes now only if the turn is over. */
function beginFreshSession(step: WorkflowStep, why: string): boolean {
  const agentId = dispatchTargets(step)[0];
  if (!agentId) return false;
  // The previous dispatch's prompt (a loop's last iteration, an earlier attempt) is not what this
  // step is waiting on — the session guard must not re-send it into the new session. The target is
  // recorded now, so the step holds THAT cartridge (a review gate's reviewer, not its executor).
  db.prepare(`UPDATE workflow_steps SET dispatched_prompt = '', dispatch_session_id = '', dispatch_agent_id = ? WHERE id = ?`)
    .run(agentId, step.id);
  saveMark(step, { at: new Date().toISOString(), reason: why, agentId });
  emitStepLog(step.workflowId, step.id, step.name,
    `Starting a fresh session for this step (${why}): "${getAgentName(agentId)}" is cleared once its current turn ends, `
    + 'and the step is sent into the new session with its full context', 'info');
  if (turnIsOver(agentId)) sendClear(step);
  return true;
}

/** Type /clear for a parked step. If it cannot be typed, the step goes into the current session. */
function sendClear(step: WorkflowStep): void {
  const mark = pendingFreshSession(step);
  if (!mark || mark.clearSentAt) return;
  // The turn ended on a question to a person: clearing would throw the question away. Leave it;
  // the idle backstop sends the step into the current session if nobody clears the way.
  const agent = db.prepare('SELECT pending_question FROM agents WHERE id = ?').get(mark.agentId) as { pending_question?: string } | undefined;
  if ((agent?.pending_question || '').trim()) return;
  if (noChannel(clearAgentSession(mark.agentId))) {
    dispatchIntoFreshSession(step.id, 'uncleared');
    return;
  }
  mark.clearSentAt = new Date().toISOString();
  saveMark(step, mark);
}

/** Parked steps (in running workflows), optionally only those waiting on `agentId`. */
function parkedSteps(agentId?: string): Array<{ step: WorkflowStep; mark: FreshSessionMark }> {
  const rows = db.prepare(
    `SELECT s.* FROM workflow_steps s JOIN workflows w ON w.id = s.workflow_id
      WHERE w.status = 'running' AND s.status = 'running' AND INSTR(s.executor_config, '"_freshSession"') > 0`,
  ).all() as Record<string, unknown>[];
  const out: Array<{ step: WorkflowStep; mark: FreshSessionMark }> = [];
  for (const row of rows) {
    const step = normalizeStep(row);
    const mark = pendingFreshSession(step);
    if (mark && (!agentId || mark.agentId === agentId)) out.push({ step, mark });
  }
  return out;
}

/** The Stop hook's completion check allowed `agentId` to stop: its turn is over. Type any /clear owed. */
export function onTurnEnded(agentId: string): void {
  noteTurnEnded(agentId);
  for (const { step, mark } of parkedSteps(agentId)) if (!mark.clearSentAt) sendClear(step);
}

/** Claude reported that `agentId`'s session was cleared: send the step(s) waiting for that. */
export function onSessionCleared(agentId: string): void {
  for (const { step, mark } of parkedSteps(agentId)) {
    if (mark.confirmedAt) continue;
    mark.confirmedAt = new Date().toISOString();
    saveMark(step, mark);
    freshTimers += 1;
    setTimeout(() => {
      freshTimers -= 1;
      dispatchIntoFreshSession(step.id, 'cleared');
    }, freshTiming.settleMs);
  }
}

/**
 * Send a parked step. Claims it first, so it goes exactly once.
 *  - cleared:    the new session is confirmed — the ledger already started over with it;
 *  - unconfirmed: /clear was typed but never confirmed — forget the ledger (full context), and do
 *                 not adopt whatever session id comes next as if it were the cleared one;
 *  - uncleared:  no /clear was typed (the turn never ended, or it could not be) — the step goes
 *                 into the current session like any other step.
 */
function dispatchIntoFreshSession(stepId: string, how: 'cleared' | 'unconfirmed' | 'uncleared'): void {
  const row = db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(stepId) as Record<string, unknown> | undefined;
  if (!row) return;
  const step = normalizeStep(row);
  const mark = pendingFreshSession(step);
  if (step.status !== 'running' || !mark) return;
  mark.dispatchedAt = new Date().toISOString();
  saveMark(step, mark);
  if (how === 'cleared') {
    emitStepLog(step.workflowId, step.id, step.name, 'Session cleared — sending the step into the new session', 'info');
  } else if (how === 'unconfirmed') {
    noteSessionCleared(mark.agentId, { adopt: false });
    emitStepLog(step.workflowId, step.id, step.name,
      `No confirmation that the session was cleared after ${Math.round(freshTiming.fallbackMs / 1000)}s — sending the step anyway, with its full context`, 'warn');
  } else {
    emitStepLog(step.workflowId, step.id, step.name,
      `"${getAgentName(mark.agentId)}" did not finish its turn within ${Math.round(freshTiming.idleWaitMs / 1000)}s — no fresh session; sending the step into the current one`, 'warn');
  }
  trackInFlight(executeStep(step, true)).catch((err) => {
    console.error(`[workflow-v2] Dispatch after clear failed for "${step.name}": ${err}`);
  });
}

/** The poll's backstops (see the header): no turn end, no confirmation, or a settle timer lost to a restart. */
function checkFreshSessionWait(step: WorkflowStep): void {
  const mark = pendingFreshSession(step);
  if (!mark) return;
  const age = (iso?: string) => Date.now() - (Date.parse(iso || '') || 0);
  if (!mark.clearSentAt) {
    if (turnIsOver(mark.agentId)) sendClear(step);
    else if (age(mark.at) >= freshTiming.idleWaitMs) dispatchIntoFreshSession(step.id, 'uncleared');
  } else if (!mark.confirmedAt) {
    if (age(mark.clearSentAt) >= freshTiming.fallbackMs) dispatchIntoFreshSession(step.id, 'unconfirmed');
  } else if (age(mark.confirmedAt) >= freshTiming.settleMs + freshTiming.fallbackMs) {
    dispatchIntoFreshSession(step.id, 'cleared');
  }
}

function ensureStepWorktree(step: WorkflowStep): void {
  const cfg = step.executorConfig || {};
  const branch = typeof cfg.branch === 'string' ? cfg.branch.trim() : '';
  if (!branch || cfg._worktreePath) return;
  const agent = db.prepare('SELECT repo_path FROM agents WHERE id = ?').get(step.executorId) as { repo_path: string } | undefined;
  if (!agent?.repo_path) return;
  try {
    const { path: wtPath } = createWorktree(agent.repo_path, branch);
    cfg._worktreePath = wtPath;
    db.prepare('UPDATE workflow_steps SET executor_config = ? WHERE id = ?').run(JSON.stringify(cfg), step.id);
    step.executorConfig = cfg;
    emitStepLog(step.workflowId, step.id, step.name, `Worktree ready: ${wtPath} (branch ${branch})`, 'info');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    emitStepLog(step.workflowId, step.id, step.name, `Worktree create failed for branch ${branch}: ${msg}`, 'error');
  }
}

async function executeStep(step: WorkflowStep, afterClear = false): Promise<void> {
  // afterClear: the step is already running — it was waiting for its fresh session (see below).
  if (!afterClear) {
    const now = new Date().toISOString();
    db.prepare('UPDATE workflow_steps SET status = ?, started_at = ? WHERE id = ?')
      .run('running', now, step.id);
    emitStepUpdate(step.id);
    emitStepLog(step.workflowId, step.id, step.name, 'Step execution started', 'info');
  }

  try {
    // A long run's next phase starts in a fresh session: clear it first, dispatch once it is clear.
    if (!afterClear) {
      const why = freshSessionReason(step);
      if (why && beginFreshSession(step, why)) return;
    }
    if (step.executorType === 'suite' || (step.executorType === 'quality-gate' && runsOnServer(step))) {
      await executeSuiteStep(step);
    } else if (step.executorType === 'review-gate') {
      await executeReviewGate(step);
    } else if (step.executorType === 'deliberation') {
      await executeDeliberation(step);
    } else if (step.executorType === 'confer') {
      await executeConfer(step);
    } else if (step.executorType === 'quality-gate') {
      // Judged by an agent this time (the project's test command was removed since a server run):
      // a leftover server-run mark would make the agent's verdict be ignored.
      if (isServerRunConfig(step.executorConfig)) {
        step.executorConfig = writeConfig(step.id, (cfg) => { const { _serverSuite, ...rest } = cfg; void _serverSuite; return rest; });
      }
      await executeQualityGate(step);
    } else if (step.executorType === 'command') {
      await executeCommandStep(step);
    } else if (step.executorType === 'connector') {
      await executeConnectorStep(step);
    } else if (step.executorType === 'decision') {
      await executeDecisionStep(step);
    } else {
      // '__deferred__' means "the user picks the cartridge at launch". It is a TRUTHY string,
      // so it used to sail past a bare `!step.executorId` check, get handed to
      // sendCommandToAgent('__deferred__'), which finds no such agent and returns null
      // SILENTLY — leaving the step marked `running` forever. Recovery skips deferred steps by
      // design, so nothing ever reaped it: the run just hung at step 1 with no error anywhere.
      // That is what happened to every workflow launched without an agent (e.g. from mobile).
      // Treat it as unset and fail loudly; the catch below marks the step failed.
      if (!step.executorId || step.executorId === '__deferred__') {
        throw new Error(
          `Step "${step.name}" has no cartridge assigned. Pick one when you start the workflow.`,
        );
      }
      ensureStepWorktree(step);
      await executeStandardStep(step);
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const failedAt = new Date().toISOString();
    db.prepare('UPDATE workflow_steps SET status = ?, error = ?, completed_at = ? WHERE id = ?')
      .run('failed', errMsg, failedAt, step.id);
    emitStepUpdate(step.id);
    emitStepLog(step.workflowId, step.id, step.name, `Failed: ${errMsg}`, 'error');
    // A failed step halts the run and needs a person. It previously emitted a log line and a
    // console error — neither of which is a notification anyone sees.
    notifyNeedsAttention(step, 'Step failed', `"${step.name}" failed: ${errMsg.slice(0, 200)}`, 'workflow_step_failed');
    console.error(`[workflow-v2] Step "${step.name}" failed: ${errMsg}`);
    advanceWorkflowsSoon();
  }
}

/** Handle review-gate result: PASS completes, FAIL triggers retry or fails */
/**
 * The single completion path for a running step: the agent has explicitly reported.
 *
 * Gates must keep their PASS/FAIL + retry semantics, and looped steps must still
 * re-dispatch — that logic used to hang off idle-detection, so it lives here now.
 * Returns false if the step doesn't exist or isn't running (already completed, etc).
 */
export function completeStepFromSignal(stepId: string, result: string): boolean {
  const handled = completeStepFromSignalNow(stepId, result);
  // Whatever the completion unblocked — successors, a gate's retry, a held step on this cartridge
  // — starts now rather than on the next poll.
  if (handled) advanceWorkflowsSoon();
  return handled;
}

function completeStepFromSignalNow(stepId: string, result: string): boolean {
  const row = db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(stepId) as Record<string, unknown> | undefined;
  if (!row) return false;

  const step = normalizeStep(row);
  if (step.status !== 'running') return false;

  const workflowId = step.workflowId;
  const allSteps = (db.prepare('SELECT * FROM workflow_steps WHERE workflow_id = ?').all(workflowId) as Record<string, unknown>[])
    .map(normalizeStep);

  // ── Gates: the reported result carries the verdict ──
  if (step.executorType === 'review-gate') {
    processReviewGateResult(workflowId, step, result, allSteps);
    return true;
  }
  if (step.executorType === 'quality-gate' || step.executorType === 'suite') {
    // The server is running this one: its verdict is the command's exit code, not anything reported.
    if (isServerRunConfig(step.executorConfig)) return false;
    processQualityGateResult(workflowId, step, result, allSteps);
    return true;
  }

  const now = new Date().toISOString();

  // ── Progress: the run's living document, and the engine's own record (lib/run-progress.ts) ──
  noteProgressDoc(workflowId, step.executorId || '', result);
  {
    const lc = step.executorConfig as LoopConfig & Record<string, unknown>;
    if (lc.loopCountFrom || lc.loopUntil || Number(lc.loopCount) > 1) recordDispatch(step, result);
  }

  // ── Looped steps: re-dispatch until the loop count is exhausted ──
  //
  // The count may come from DATA rather than the template. A template author cannot know how
  // many tasks are in an epic they have never seen, so `loopCountFrom` reads it out of an
  // earlier step's output — see lib/workflow-loop.ts for why a missing count falls back to the
  // static one instead of guessing.
  //
  // Resolved ONCE and persisted: re-reading it every loop would let a later dispatch's output
  // change how many dispatches remain, which is a loop whose length depends on its own results.
  const cfg = step.executorConfig as LoopConfig & Record<string, unknown>;
  let loopCount: number;
  if (typeof cfg._resolvedLoopCount === 'number') {
    loopCount = cfg._resolvedLoopCount;
  } else {
    // The BASIS is logged every time, not only when the number is surprising. Logging only a
    // difference hid the worst case: a regex miss on a twelve-task epic falls back to the static
    // 1, matches it, and says nothing — indistinguishable from a deliberate single dispatch.
    const resolved = explainLoopCount(cfg, dependencyResultsByName(step));
    loopCount = resolved.count;
    emitStepLog(workflowId, step.id, step.name, resolved.note,
      resolved.basis === 'fallback' || resolved.basis === 'clamped' ? 'warn' : 'info');
    db.prepare('UPDATE workflow_steps SET executor_config = ? WHERE id = ?')
      .run(JSON.stringify({ ...cfg, _resolvedLoopCount: loopCount }), step.id);
    step.executorConfig = { ...cfg, _resolvedLoopCount: loopCount };
  }

  const currentLoop = (step.executorConfig._currentLoop as number) || 1;
  const extensions = (step.executorConfig._loopExtensions as number) || 0;

  // ── A dispatch that repeats the previous dispatch's report ends the loop (LOOP-003) ──
  //
  // Same verdict, same task, same remaining count is a cartridge that did nothing new — it
  // took the re-dispatch for a duplicate, or it is stuck on a task it cannot move. Another
  // identical dispatch cannot help, and because the text carries `[k] remaining` it would
  // EXTEND the budget rather than spend it: run 42a34028 re-reported `BLOCKED LFC-001 · 29
  // remaining` every ten seconds for 100 extensions. Checked BEFORE the extension below for
  // exactly that reason. The step completes with this result, so the coverage sweep runs and
  // reports what is still outstanding instead of the run pretending to progress.
  const previousResult = typeof step.executorConfig._lastLoopResult === 'string'
    ? (step.executorConfig._lastLoopResult as string) : undefined;
  const repeatedClaim = loopCount > 1 && isRepeatedClaim(previousResult, result);
  // ── …and so does one that moved nothing (LOOP-004, lib/workflow-loop.ts madeNoProgress) ──
  // Judged on substance — no task finished, the count did not drop — so a report written in
  // prose cannot slip past the way run 26cf47f8's did 288 times. One that says nothing can be
  // worked ends it at once; otherwise NO_PROGRESS_LIMIT in a row. The person is asked, with the
  // agent's own ask, because a loop that is not moving is waiting on someone.
  // Before the first report, the baseline is the count read from data: a first dispatch that
  // still reports every task remaining finished nothing either.
  const prevRemaining = typeof step.executorConfig._lastRemaining === 'number' ? step.executorConfig._lastRemaining as number
    : cfg.loopCountFrom?.step && currentLoop === 1 ? loopCount : null;
  const progress = madeNoProgress(prevRemaining, result);
  const noProgress = progress.stalled ? ((step.executorConfig._noProgress as number) || 0) + 1 : 0;
  step.executorConfig = { ...step.executorConfig, _lastRemaining: progress.remaining ?? prevRemaining, _noProgress: noProgress };
  const stalled = !repeatedClaim && (progress.explicit || noProgress >= NO_PROGRESS_LIMIT);
  if (stalled) {
    const ask = personAskFrom(result);
    emitStepLog(workflowId, step.id, step.name,
      `Stopped at loop ${currentLoop}/${loopCount} — ${progress.explicit ? 'the cartridge says no task can be worked' : `${noProgress} dispatches in a row finished nothing and left the count at ${progress.remaining}`}`
      + ` ("${loopResultSummary(result)}"). Not re-dispatching: another pass would repeat it.${ask ? ` The agent asks: ${ask}` : ''}`, 'warn');
    notifyNeedsAttention(step, 'not moving — waiting on you',
      `"${step.name}" stopped: ${progress.explicit ? 'no task can be worked right now' : 'it finished nothing in its last passes'}`
      + `${progress.remaining != null ? ` (${progress.remaining} remaining)` : ''}. `
      + (ask ? `The agent asks: ${ask}` : `Its last report: ${loopResultSummary(result).slice(0, 160)}`),
      'workflow_loop_waiting');
  }
  const repeated = repeatedClaim || stalled;
  if (repeatedClaim) {
    emitStepLog(workflowId, step.id, step.name,
      `Stopped at loop ${currentLoop}/${loopCount} — dispatch ${currentLoop} repeated dispatch ${currentLoop - 1}'s report `
      + `("${loopResultSummary(result)}"), so the cartridge is not advancing and further dispatches would only repeat it. `
      + 'Ending the loop so the coverage sweep can report what is outstanding.', 'warn');
    notifyNeedsAttention(step, 'Epic loop stalled',
      `"${step.name}" reported the same thing twice in a row (${loopResultSummary(result).slice(0, 120)}). `
      + `The loop ended at ${currentLoop}/${loopCount}; the coverage sweep will list what is still outstanding.`,
      'workflow_loop_stalled');
  }

  // The budget was spent and the last dispatch said work is still outstanding. See
  // lib/workflow-loop.ts: an epic that GREW after it was counted (its own first step found an
  // eleventh task) spent ten dispatches on eleven tasks and dropped the last one, reporting a
  // clean finish. The count stays frozen; the budget may be extended one dispatch at a time,
  // bounded, and only on a positive statement that work remains.
  if (!repeated && shouldExtendLoop({ result, config: cfg, currentLoop, loopCount, extensions })) {
    loopCount += 1;
    const nextExtensions = extensions + 1;
    step.executorConfig = { ...step.executorConfig, _resolvedLoopCount: loopCount, _loopExtensions: nextExtensions };
    emitStepLog(workflowId, step.id, step.name,
      `Budget spent at ${currentLoop} but "${step.name}" reports ${remainingFrom(result)} task(s) remaining — `
      + `extending to ${loopCount} (extension ${nextExtensions}/${MAX_LOOP_EXTENSIONS})`, 'warn');
  }

  // Stop early when the work ran out. A guaranteed count guarantees coverage, not that there is
  // that much work — dispatching an agent to do nothing is worse than stopping short.
  if (repeated) {
    // Logged above; fall through to completion.
  } else if (shouldStopLooping(result, cfg) && loopCount > 1 && currentLoop < loopCount) {
    emitStepLog(workflowId, step.id, step.name,
      `Stopped at loop ${currentLoop}/${loopCount} — the work is done`, 'info');
  } else if (loopCount > 1 && currentLoop < loopCount) {
    const nextLoop = currentLoop + 1;
    // `configForNextLoop` clears the per-dispatch keys — see lib/workflow-loop.ts. The nudge
    // counter lives on the step, so without this the six nudges `full` autonomy allows are a
    // budget for the whole epic rather than for one task, and a 63-task run dies silently at
    // task six with every surface still reporting health. It also carries THIS dispatch's
    // report into the next one, which is what lets the next prompt differ from this one.
    db.prepare('UPDATE workflow_steps SET executor_config = ?, started_at = ? WHERE id = ?')
      .run(JSON.stringify(configForNextLoop(step.executorConfig, nextLoop, result)), now, step.id);
    emitStepLog(workflowId, step.id, step.name, `Loop ${nextLoop}/${loopCount} — re-dispatching`, 'info');

    const freshStep = normalizeStep(
      db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(step.id) as Record<string, unknown>
    );
    trackInFlight(executeStep(freshStep)).catch((err) => {
      console.error(`[workflow-v2] Loop re-dispatch failed for "${step.name}": ${err}`);
    });
    return true;
  }

  // ── Deliberation synthesis finishing ──
  const extraConfig = step.executorType === 'deliberation'
    ? JSON.stringify({ ...step.executorConfig, deliberationPhase: 'done' })
    : null;

  if (extraConfig) {
    db.prepare('UPDATE workflow_steps SET status = ?, result = ?, completed_at = ?, executor_config = ? WHERE id = ?')
      .run('completed', result, now, extraConfig, step.id);
  } else {
    db.prepare('UPDATE workflow_steps SET status = ?, result = ?, completed_at = ? WHERE id = ?')
      .run('completed', result, now, step.id);
  }

  emitStepUpdate(step.id);
  if (step.autoAdvance) {
    emitStepLog(workflowId, step.id, step.name, 'Completed', 'success');
  } else {
    emitStepLog(workflowId, step.id, step.name, 'Step completed — waiting for manual advance before continuing', 'warn');
    notifyManualAdvanceNeeded(step);
    emitRunHeld(workflowId);
  }
  console.log(`[workflow-v2] Step "${step.name}" completed (agent reported)`);
  return true;
}

function processReviewGateResult(
  workflowId: string,
  step: WorkflowStep,
  result: string,
  allSteps: WorkflowStep[],
) {
  const now = new Date().toISOString();
  const passed = isPassingGateVerdict(result);
  const currentRetry = (step.executorConfig.currentRetry as number) || 0;
  const maxRetries = (step.executorConfig.maxRetries as number) || 3;

  if (passed) {
    // PASS — mark review gate as completed
    db.prepare('UPDATE workflow_steps SET status = ?, result = ?, completed_at = ? WHERE id = ?')
      .run('completed', result, now, step.id);
    emitStepUpdate(step.id);
    emitStepLog(workflowId, step.id, step.name, `Review PASSED`, 'success');
    console.log(`[workflow-v2] Review gate "${step.name}" PASSED`);
  } else if (currentRetry < maxRetries) {
    // FAIL with retries remaining — reset dependency steps and re-run
    const nextRetry = currentRetry + 1;
    emitStepLog(workflowId, step.id, step.name, `Review FAILED (retry ${nextRetry}/${maxRetries}) — resetting dependency steps`, 'warn');
    console.log(`[workflow-v2] Review gate "${step.name}" FAILED, retry ${nextRetry}/${maxRetries}`);

    // A routing rule on the gate that matches the FAIL names where the work goes back to — the
    // same rule as quality gates (see processQualityGateResult). Without one, the direct
    // dependencies are redone, as before.
    const routed = matchingRoutingRule(step, result, allSteps);
    const routedPath = routed ? pathBetween(routed.target.id, step.id, allSteps).filter((id) => id !== step.id) : [];
    const resetIds = routedPath.length > 0 ? routedPath : step.dependsOn;
    const feedbackIds = routedPath.length > 0 ? new Set([routed!.target.id]) : new Set(step.dependsOn);

    // Update the review gate's config with incremented retry count and reset to pending
    const updatedConfig = JSON.stringify({
      ...step.executorConfig,
      currentRetry: nextRetry,
      lastFeedback: result,
      ...(routedPath.length > 0 ? { cycleCount: routed!.cycle } : {}),
    });
    db.prepare('UPDATE workflow_steps SET status = ?, result = ?, executor_config = ?, started_at = NULL, completed_at = NULL WHERE id = ?')
      .run('pending', '', updatedConfig, step.id);
    emitStepUpdate(step.id);
    if (routedPath.length > 0) {
      emitStepLog(workflowId, step.id, step.name,
        `Routing: condition "${routed!.rule.condition} '${routed!.rule.value}'" matched the FAIL — retrying from "${routed!.target.name}" (cycle ${routed!.cycle}/${routed!.maxCycles})`, 'warn');
    }

    // Reset the work being judged; the step(s) that must address the critique get it appended
    for (const depId of resetIds) {
      const dep = allSteps.find((s) => s.id === depId);
      if (!dep) continue;

      // Prepend feedback to the next prompt
      const gets = feedbackIds.has(depId);
      const feedbackPrompt = gets && dep.executorConfig.prompt
        ? `${dep.executorConfig.prompt}\n\n[FEEDBACK FROM REVIEW — please address these issues]\n${result}`
        : '';

      const updatedDepConfig = JSON.stringify({
        ...freshRunConfig(dep.executorConfig),
        prompt: feedbackPrompt || dep.executorConfig.prompt,
        ...(gets ? { retryFeedback: result } : {}),
      });

      db.prepare('UPDATE workflow_steps SET status = ?, result = ?, error = ?, started_at = NULL, completed_at = NULL, executor_config = ? WHERE id = ?')
        .run('pending', '', '', updatedDepConfig, depId);
      emitStepUpdate(depId);
      emitStepLog(workflowId, depId, dep.name, `Reset for retry ${nextRetry}${gets ? ' with critic feedback' : ''}`, 'warn');
    }
  } else {
    // FAIL with retries exhausted — mark as failed
    db.prepare('UPDATE workflow_steps SET status = ?, result = ?, error = ?, completed_at = ? WHERE id = ?')
      .run('failed', result, `Review failed after ${maxRetries} retries`, now, step.id);
    emitStepUpdate(step.id);
    emitStepLog(workflowId, step.id, step.name, `Review FAILED — retries exhausted (${maxRetries})`, 'error');
    console.log(`[workflow-v2] Review gate "${step.name}" FAILED — retries exhausted`);
  }
}

/**
 * Deliberation phases: launching → collecting → synthesis → done.
 *
 * Only `launching` is polled — it waits for the panel's agents to come online. `collecting`
 * and `synthesis` are event-driven: panel members report via recordPanelResult() and the
 * synthesis agent via the normal step webhook. Nothing here infers progress from idleness.
 */
function processDeliberationStep(workflowId: string, step: WorkflowStep) {
  const config = step.executorConfig;
  const phase = (config.deliberationPhase as string) || 'dispatch';

  if (phase === 'launching') {
    // Auto-launch mode: waiting for agents to come online
    const repoPath = (config.repoPath as string) || '';
    const panelSize = (config.panelSize as number) || 2;
    const launchedAt = new Date((config.launchedAt as string) || Date.now()).getTime();
    const LAUNCH_TIMEOUT_MS = 120_000; // 2 minutes to wait for agents

    if (Date.now() - launchedAt > LAUNCH_TIMEOUT_MS) {
      const now = new Date().toISOString();
      db.prepare('UPDATE workflow_steps SET status = ?, error = ?, completed_at = ? WHERE id = ?')
        .run('failed', 'Timed out waiting for agents to come online', now, step.id);
      emitStepUpdate(step.id);
      emitStepLog(workflowId, step.id, step.name, 'Timed out waiting for agents to launch (2 min)', 'error');
      return;
    }

    const onlineAgents = findOnlineAgentsForRepo(repoPath);
    if (onlineAgents.length >= panelSize) {
      const selectedAgents = onlineAgents.slice(0, panelSize);
      emitStepLog(workflowId, step.id, step.name,
        `${selectedAgents.length} agents now online — dispatching deliberation`, 'success');
      dispatchDeliberationPrompts(step, selectedAgents);
    }
    // else: keep waiting, next poll will check again
    return;
  }

  // 'collecting' and 'synthesis' are event-driven, not polled: panel members report via
  // recordPanelResult() (the /panel/:agentId/complete webhook) and the synthesis agent
  // reports via the normal step webhook. Nothing to poll — we wait for those signals.
}

/**
 * Record one panel member's response. When the last member reports, dispatch synthesis
 * (or, with no synthesis agent, combine and complete). Called by the panel webhook.
 *
 * Returns false if the step isn't an active deliberation or the agent isn't on the panel.
 */
export function recordPanelResult(stepId: string, agentId: string, result: string): boolean {
  const handled = recordPanelResultNow(stepId, agentId, result);
  if (handled) advanceWorkflowsSoon();
  return handled;
}

function recordPanelResultNow(stepId: string, agentId: string, result: string): boolean {
  const row = db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(stepId) as Record<string, unknown> | undefined;
  if (!row) return false;

  const step = normalizeStep(row);
  if (step.status !== 'running') return false;

  const config = step.executorConfig;
  if ((config.deliberationPhase as string) !== 'collecting') return false;

  const panelAgentIds = (config.panelAgentIds as string[]) || [];
  if (!panelAgentIds.includes(agentId)) return false;

  const panelResults = { ...((config.panelResults as Record<string, string>) || {}) };
  panelResults[agentId] = result;

  const workflowId = step.workflowId;
  emitStepLog(workflowId, step.id, step.name,
    `Collected response from "${getAgentName(agentId)}" (${Object.keys(panelResults).length}/${panelAgentIds.length})`, 'info');

  const allCollected = panelAgentIds.filter(Boolean).every((id) => panelResults[id]);

  if (!allCollected) {
    db.prepare('UPDATE workflow_steps SET executor_config = ? WHERE id = ?')
      .run(JSON.stringify({ ...config, panelResults }), step.id);
    return true;
  }

  const synthesisAgentId = (config.synthesisAgentId as string) || '';

  if (!synthesisAgentId) {
    // No synthesis agent — combine the panel responses and complete.
    const combined = Object.entries(panelResults)
      .map(([id, r]) => `[${getAgentName(id)}]\n${r}`)
      .join('\n\n---\n\n');
    const now = new Date().toISOString();
    db.prepare('UPDATE workflow_steps SET status = ?, result = ?, completed_at = ?, executor_config = ? WHERE id = ?')
      .run('completed', combined, now, JSON.stringify({ ...config, panelResults, deliberationPhase: 'done' }), step.id);
    emitStepUpdate(step.id);
    emitStepLog(workflowId, step.id, step.name,
      `All ${panelAgentIds.length} responses collected — no synthesis agent, combining directly`, 'success');
    return true;
  }

  const responsesBlock = Object.entries(panelResults)
    .map(([id, r]) => `### ${getAgentName(id)}\n${r}`)
    .join('\n\n---\n\n');

  const synthesisPrompt = `You are synthesizing multiple expert perspectives into a unified consensus.\n\nHere are the independent responses:\n\n${responsesBlock}\n\nProvide a unified recommendation that:\n1. Identifies areas of agreement\n2. Resolves conflicting viewpoints with reasoning\n3. Combines the best elements from each perspective\n4. Provides a clear, actionable conclusion`
    + buildCompletionSuffix(step.id, false);

  emitStepLog(workflowId, step.id, step.name, `Dispatching synthesis to "${getAgentName(synthesisAgentId)}"`, 'info');
  db.prepare('UPDATE workflow_steps SET executor_config = ? WHERE id = ?')
    .run(JSON.stringify({ ...config, panelResults, deliberationPhase: 'synthesis' }), step.id);
  dispatchStepCommand(step, synthesisAgentId, synthesisPrompt, isMemoryEnabled(synthesisAgentId));
  return true;
}

// ─── One step per cartridge ────────────────────────────────────────────────────
//
// A cartridge is ONE terminal session. The relay types each command in as a bracketed paste
// followed by a delayed Enter, so two commands sent together both land in the input box before the
// first Enter and reach the agent as ONE message. The executor used to dispatch every ready step of
// a stage at once; on the default one-cartridge run, a "parallel" stage became a single merged
// prompt (verified in the sandbox: three CE plan reviews, 6,984 chars, one answered, two left
// running). A step typed into a cartridge that is waiting on a question is consumed as the ANSWER.
// So a step waits while its cartridge is occupied, and starts as soon as it is free.

/** Step types that type a prompt into a single cartridge. Confers check their own participants. */
// A suite is here too: nothing is typed into its cartridge, but the suite runs in that cartridge's
// checkout — it waits while work is still going on there, and work waits while it runs.
const SINGLE_CARTRIDGE_TYPES = new Set(['claude-code', 'command', 'quality-gate', 'review-gate', 'suite', '']);

/** The cartridge(s) a step would type its prompt into. */
function dispatchTargets(step: WorkflowStep): string[] {
  if (!SINGLE_CARTRIDGE_TYPES.has(step.executorType)) return [];
  const id = step.executorType === 'review-gate'
    ? String(step.executorConfig.reviewAgentId || step.executorId || '')
    : String(step.executorId || '');
  return id && id !== '__deferred__' ? [id] : [];
}

/** Why `step` cannot be dispatched right now, or null when its cartridge is free. */
function cartridgeHold(step: WorkflowStep, claimedThisPass: Set<string>): string | null {
  for (const agentId of dispatchTargets(step)) {
    const name = getAgentName(agentId);
    if (claimedThisPass.has(agentId)) return `"${name}" is taking another step of this stage first`;
    const agent = db.prepare('SELECT status, pending_question FROM agents WHERE id = ?')
      .get(agentId) as { status?: string; pending_question?: string } | undefined;
    if (agent?.status === 'waiting' && (agent.pending_question || '').trim()) {
      return `"${name}" is waiting for an answer to a question`;
    }
    // A permission prompt is open in its terminal: a pasted prompt would land in it. Judged by the
    // permission itself, not the `waiting` status, which can outlive it — an open permission has a
    // hard lifetime (the hook abandons it; the server sweeps it), so this hold cannot strand a step.
    if (db.prepare("SELECT 1 FROM permissions WHERE agent_id = ? AND status = 'pending' LIMIT 1").get(agentId)) {
      return `"${name}" is waiting on a permission prompt`;
    }
    // Another step — in ANY running workflow — already typed into this cartridge and not done yet.
    const busy = db.prepare(
      `SELECT s.name, s.workflow_id FROM workflow_steps s JOIN workflows w ON w.id = s.workflow_id
        WHERE w.status IN ('running', 'paused') AND s.status = 'running' AND s.id != ?
          AND s.executor_type IN ('claude-code', 'command', 'quality-gate', 'review-gate', 'suite', '')
          AND (s.dispatch_agent_id = ? OR (COALESCE(s.dispatch_agent_id, '') = '' AND s.executor_id = ?))
        LIMIT 1`,
    ).get(step.id, agentId, agentId) as { name: string; workflow_id: string } | undefined;
    if (busy) {
      return `"${name}" is running "${busy.name}"${busy.workflow_id === step.workflowId ? '' : ' in another workflow'}`;
    }
  }
  return null;
}

/** Hold reasons already logged, so a waiting step says why once rather than every tick. */
const heldSteps = new Map<string, string>();

function noteHold(step: WorkflowStep, reason: string): void {
  if (heldSteps.get(step.id) === reason) return;
  heldSteps.set(step.id, reason);
  emitStepLog(step.workflowId, step.id, step.name, `Ready — waiting for ${reason}; it starts when that cartridge is free`, 'info');
}

function processWorkflow(workflowId: string) {
  const steps = (db.prepare('SELECT * FROM workflow_steps WHERE workflow_id = ?').all(workflowId) as Record<string, unknown>[])
    .map(normalizeStep);

  if (steps.length === 0) return;

  // Steps are NEVER completed by inferring it from agent idleness — see buildCompletionSuffix.
  // A running step completes only when its agent explicitly reports (report_step_done / the
  // webhook), which routes through completeStepFromSignal(). The only thing still polled here
  // is a deliberation waiting for its panel agents to come online.
  for (const step of steps) {
    if (step.status !== 'running') continue;
    // A suite the server was running when it stopped: nobody else can finish it. Run it again —
    // the record answers at once if it had in fact passed on this code.
    if (isServerRunConfig(step.executorConfig) && !runningSuites.has(step.id)) {
      runningSuites.add(step.id);
      emitStepLog(workflowId, step.id, step.name, 'The suite was interrupted (the server restarted while it ran) — running it again', 'warn');
      trackInFlight(executeStep(step, true)).catch((err) => {
        console.error(`[workflow-v2] Unhandled error re-running suite "${step.name}": ${err}`);
      });
      continue;
    }
    checkFreshSessionWait(step);
    if (step.executorType === 'deliberation') {
      processDeliberationStep(workflowId, step);
    }
    if (step.executorType === 'confer') {
      processConferStep(workflowId, step);
    }
  }

  // Re-read steps after possible completions
  let currentSteps = (db.prepare('SELECT * FROM workflow_steps WHERE workflow_id = ?').all(workflowId) as Record<string, unknown>[])
    .map(normalizeStep);

  // ── Evaluate routing rules on completed steps ──
  // For each completed step that hasn't had routing applied for this completion,
  // check if any routing rule fires. If one does, reset the target step to pending
  // and block normal dependent activation for this source step.
  const routingFiredFor = new Set<string>(); // source step IDs where a routing rule fired
  for (const step of currentSteps) {
    if (step.status !== 'completed' || !step.completedAt) continue;
    // A step blocked on a person has no verdict to route on — it waits for "continue" or "stop".
    if (blockedHoldOf(step.executorConfig)) continue;
    // Skip if routing was already applied for this exact completion
    if ((step.executorConfig._routingAppliedAt as string) === step.completedAt) continue;

    const firedTarget = applyRoutingRules(step, currentSteps);

    if (firedTarget !== null) {
      routingFiredFor.add(step.id);
    } else {
      // No rule fired — mark as applied so we don't re-check on next poll
      const updatedConfig = { ...step.executorConfig, _routingAppliedAt: step.completedAt };
      db.prepare('UPDATE workflow_steps SET executor_config = ? WHERE id = ?')
        .run(JSON.stringify(updatedConfig), step.id);
    }
  }

  // If routing fired on any step, re-read to get fresh statuses
  if (routingFiredFor.size > 0) {
    currentSteps = (db.prepare('SELECT * FROM workflow_steps WHERE workflow_id = ?').all(workflowId) as Record<string, unknown>[])
      .map(normalizeStep);
  }

  // ── Coverage: a task-list run is not finished until every task is (lib/coverage-loop.ts) ──
  // Read once per completion, like routing. It either lets the run go on, sends it back to the
  // work, or holds it for a person — and until it has been read, nothing after it may start.
  let coverageActed = false;
  for (const step of currentSteps) {
    if (step.status !== 'completed' || !step.completedAt) continue;
    if (!coverageConfigOf(step.executorConfig)) continue;
    if (blockedHoldOf(step.executorConfig)) continue;
    if ((step.executorConfig._coverageAppliedAt as string) === step.completedAt) continue;
    evaluateCoverage(step, currentSteps);
    coverageActed = true;
  }
  if (coverageActed) {
    currentSteps = (db.prepare('SELECT * FROM workflow_steps WHERE workflow_id = ?').all(workflowId) as Record<string, unknown>[])
      .map(normalizeStep);
  }

  // Check for ready steps: all dependencies completed + auto-advanced + step is pending
  const readySteps = currentSteps.filter((step) => {
    if (step.status !== 'pending') return false;

    if (step.dependsOn.length === 0) return true; // No deps → always ready

    for (const depId of step.dependsOn) {
      const dep = currentSteps.find((s) => s.id === depId);
      if (!dep) {
        console.log(`[workflow-v2] Step "${step.name}" blocked: dependency ${depId.slice(0, 8)} not found in step list`);
        emitStepLog(workflowId, step.id, step.name, `Blocked: dependency ID ${depId.slice(0, 8)}... not found`, 'warn');
        return false;
      }

      if (dep.status !== 'completed' && dep.status !== 'skipped') {
        return false; // Normal — dep still in progress
      }

      // If routing just fired on this dependency, block normal activation
      // (wait for the routing cycle to complete first)
      if (routingFiredFor.has(depId)) return false;

      // A step blocked on a person lets nothing after it start (see holdStepBlocked).
      if (blockedHoldOf(dep.executorConfig)) return false;

      // A coverage step that has not been read yet, or that is holding for a person, lets
      // nothing after it start — see lib/coverage-loop.ts.
      if (dep.status === 'completed' && coverageConfigOf(dep.executorConfig)
        && ((dep.executorConfig._coverageAppliedAt as string) !== dep.completedAt || dep.executorConfig._coverageHold)) {
        return false;
      }

      // If the dependency has autoAdvance off, block until manually advanced
      // (skipped steps always allow advancement)
      if (dep.status !== 'skipped' && !dep.autoAdvance) return false;
    }
    return true;
  });

  // Execute the ready steps — at most one at a time per cartridge (see cartridgeHold). Steps on
  // different cartridges still start together; a held step starts when its cartridge frees up.
  const claimed = new Set<string>();
  for (const step of readySteps) {
    const hold = cartridgeHold(step, claimed);
    if (hold) {
      noteHold(step, hold);
      continue;
    }
    heldSteps.delete(step.id);
    for (const agent of dispatchTargets(step)) claimed.add(agent);
    emitStepLog(workflowId, step.id, step.name, `Dependencies satisfied — dispatching step`, 'info');
    trackInFlight(executeStep(step)).catch((err) => {
      console.error(`[workflow-v2] Unhandled error in step "${step.name}": ${err}`);
    });
  }

  // STRANDED STEPS. A step whose dependency FAILED can never become ready, and a run only
  // finishes when every step is terminal — so without this a failure anywhere but the last
  // step left the run `running` forever (run 86: Work Standard Check failed at 04:50, the run
  // still "running" hours later with its completion report pending, and no one told). Only
  // judged when nothing is running and nothing is about to start, so a retry loop, a waiting
  // confer or an independent branch still working can never be cut short.
  if (readySteps.length === 0 && !currentSteps.some((s) => s.status === 'running')) {
    const byId = new Map(currentSteps.map((s) => [s.id, s]));
    const strandedBy = new Map<string, string>(); // stepId -> name of the failed step behind it
    let changed = true;
    while (changed) {
      changed = false;
      for (const s of currentSteps) {
        if (s.status !== 'pending' || strandedBy.has(s.id)) continue;
        for (const depId of s.dependsOn) {
          const dep = byId.get(depId);
          const cause = dep?.status === 'failed' ? dep.name : strandedBy.get(depId);
          if (cause) { strandedBy.set(s.id, cause); changed = true; break; }
        }
      }
    }
    if (strandedBy.size > 0) {
      const now = new Date().toISOString();
      for (const [stepId, cause] of strandedBy) {
        db.prepare("UPDATE workflow_steps SET status = 'skipped', error = ?, completed_at = ? WHERE id = ? AND status = 'pending'")
          .run(`Skipped: it depends on "${cause}", which failed`, now, stepId);
        emitStepUpdate(stepId);
        const s = byId.get(stepId)!;
        s.status = 'skipped';
      }
      const failedStep = currentSteps.find((s) => s.status === 'failed');
      if (failedStep) {
        emitStepLog(workflowId, failedStep.id, failedStep.name,
          `Run ended: ${strandedBy.size} step(s) depended on this failure and cannot run`, 'error');
        try {
          notifyNeedsAttention(failedStep, `${failedStep.name} failed`,
            failedStep.error || 'The run stopped here; the steps after it were skipped.', 'workflow_failed');
        } catch { /* notification is best-effort; ending the run is not */ }
      }
    }
  }

  // Check if all steps are done (completed, failed, or skipped)
  const terminalStatuses = ['completed', 'failed', 'skipped'];
  // …and a step blocked on a person is not done, even as the run's last step.
  const allDone = currentSteps.every((s) => terminalStatuses.includes(s.status))
    && !currentSteps.some((s) => blockedHoldOf(s.executorConfig));
  if (allDone) {
    const hasFailed = currentSteps.some((s) => s.status === 'failed');
    const finalStatus = hasFailed ? 'failed' : 'completed';
    const now = new Date().toISOString();
    db.prepare('UPDATE workflows SET status = ?, completed_at = ? WHERE id = ?')
      .run(finalStatus, now, workflowId);

    // Restore deferred values on template workflows only (not on runs — runs are
    // disposable clones and the template already has the originals intact)
    const wfRow = db.prepare('SELECT template_id FROM workflows WHERE id = ?').get(workflowId) as { template_id: string | null } | undefined;
    const isRun = !!wfRow?.template_id;
    for (const step of currentSteps) {
      if (isRun) continue; // Skip restoration for runs — preserve resolved values for history
      const config = { ...step.executorConfig };
      let needsUpdate = false;
      let executorId = step.executorId;
      let clearDescription = false;

      // Restore __deferred__ agent
      if (config._wasDeferred) {
        delete config._wasDeferred;
        executorId = '__deferred__';
        needsUpdate = true;
      }

      // Restore empty prompts that were filled at runtime
      if (Array.isArray(config._deferredPrompts)) {
        for (const field of config._deferredPrompts as string[]) {
          if (field === 'intent.objective') {
            if (config.intent) (config.intent as Record<string, unknown>).objective = '';
          } else if (field === 'prompt') {
            config.prompt = '';
            clearDescription = true;
          } else {
            config[field] = '';
          }
        }
        delete config._deferredPrompts;
        needsUpdate = true;
      }

      if (needsUpdate) {
        if (clearDescription) {
          db.prepare('UPDATE workflow_steps SET executor_id = ?, executor_config = ?, description = \'\' WHERE id = ?')
            .run(executorId, JSON.stringify(config), step.id);
        } else {
          db.prepare('UPDATE workflow_steps SET executor_id = ?, executor_config = ? WHERE id = ?')
            .run(executorId, JSON.stringify(config), step.id);
        }
      }
    }

    // Emit workflow update so the dashboard reflects the final status
    emitWorkflowUpdate(workflowId);
    emitStepLog(workflowId, '', 'Workflow', `Workflow ${finalStatus}`, finalStatus === 'completed' ? 'success' : 'error');
    console.log(`[workflow-v2] Workflow ${workflowId} ${finalStatus}`);
    // Whoever chains work after a run (the Goal Pilot's next stage) hears it now, not on a sweep.
    emitRunFinished(workflowId, finalStatus);

    // Push to the mobile app so you learn a run finished without keeping it open.
    // Only for runs (not template dry-runs), and fire-and-forget — never block completion.
    if (isRun) {
      notifyWorkflowFinished(workflowId, finalStatus).catch(() => {});
    }

    // Finished runs are RETAINED. They used to be hard-deleted 30s after finishing, which
    // destroyed every step result — the entire output of a review/analysis workflow was gone
    // half a minute after it produced it, and neither UI had anything left to show. Old runs
    // are now pruned on a retention window by cleanup-scheduler.ts instead.
    if (isRun) {
      console.log(`[workflow-v2] Run ${workflowId.slice(0, 8)} ${finalStatus} — results retained`);
    }
  } else {
    // Log pending steps summary for debugging
    const pending = currentSteps.filter((s) => s.status === 'pending');
    const running = currentSteps.filter((s) => s.status === 'running');
    if (pending.length > 0 || running.length > 0) {
      console.log(`[workflow-v2] Workflow ${workflowId.slice(0, 8)}: ${running.length} running, ${pending.length} pending`);
    }
  }
}

function tick() {
  // Find running V2 workflows (those with steps in workflow_steps table)
  const runningWorkflows = db.prepare(
    "SELECT DISTINCT w.id FROM workflows w INNER JOIN workflow_steps ws ON ws.workflow_id = w.id WHERE w.status = 'running'"
  ).all() as { id: string }[];

  for (const { id } of runningWorkflows) {
    // Isolate each workflow. This runs inside a setInterval callback, so an unhandled
    // synchronous throw here is an uncaught exception that kills the whole server — and
    // on restart the tick would hit the same bad row again, crash-looping. One poisoned
    // workflow must not take down the executor, the other workflows, or the process.
    try {
      processWorkflow(id);
    } catch (err) {
      console.error(`[workflow-v2] processWorkflow(${id.slice(0, 8)}) threw — skipping this tick:`, err);
    }
  }
}

/**
 * One executor pass, on demand.
 *
 * Exported so an integration test can drive a whole run deterministically instead of sleeping
 * on a 15-second interval — the same reason lib/queue-runner.ts exports tickQueue. A loop that
 * is only ever exercised by watching a real epic for an hour is one nobody exercises.
 */
export function tickWorkflowsOnce(): void {
  tick();
}

// ─── Advancing immediately ──────────────────────────────────────────────────────
//
// The executor polls every POLL_INTERVAL_MS, and everything used to wait for that poll: a step's
// successors started up to 12s after it reported, each connector in a chain cost a full poll for a
// millisecond operation, a launched run's first step waited for the next tick. Measured over the
// seeded catalogue: 242 polls, ~24 minutes of average idle per pass. Now anything that can unblock
// a run — an accepted completion, a decision, a manual advance, a launch, a finished connector —
// schedules an executor pass right away. The poll remains as the backstop.
//
// ON in production (startWorkflowExecutorV2) and in the workflow-test harness; off by default so
// the unit tests that drive the executor by hand with tickWorkflowsOnce() stay deterministic.

let immediateAdvance = false;
let advanceScheduled = false;
registerPending(() => advanceScheduled);

/** Resolves when the engine has finished everything it will do without the poll (tests, harness). */
export const executorSettled = whenQuiet;

export function setImmediateAdvance(on: boolean): void {
  immediateAdvance = on;
}

/** Run an executor pass as soon as the current call stack unwinds. Coalesced: one pass per burst. */
export function advanceWorkflowsSoon(): void {
  if (!immediateAdvance || advanceScheduled) return;
  advanceScheduled = true;
  setImmediate(() => {
    advanceScheduled = false;
    tick();
  });
}

export function startWorkflowExecutorV2() {
  setImmediateAdvance(true);
  setInterval(tick, POLL_INTERVAL_MS);
  console.log(`[workflow-v2] Executor started (polling every ${POLL_INTERVAL_MS / 1000}s)`);
}

/** Every value that changes a dispatch's fixed text — test/prompt-overhead-budget.test.ts measures each. */
export function __promptVariantsForTests(): {
  roles: string[]; formats: string[]; gatePresets: string[]; gatePrompt(type: string): string;
} {
  return {
    roles: Object.keys(ROLE_PROMPTS),
    formats: Object.keys(OUTPUT_FORMAT_INSTRUCTIONS),
    gatePresets: Object.keys(QUALITY_GATE_PRESETS),
    gatePrompt: (type) => QUALITY_GATE_PRESETS[type].prompt,
  };
}
