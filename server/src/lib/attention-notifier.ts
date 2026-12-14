/**
 * Attention events → notices — N3 of docs/plans/build-order.md.
 *
 * "This is the phase that ends work stalling while you are away", and it is written once
 * against `Notice`. Nothing here knows which apps exist; a run blocked on a decision reaches
 * every configured channel, and a second app is a registration, not an edit to this file.
 *
 * ── THE HARD PART IS NOT SENDING, IT IS NOT RE-SENDING ─────────────────────────────────
 * `workflowNeedsAttention` is DERIVED — computed from the rows every time it is asked, which
 * is what makes "is this waiting on me right now?" answerable at any moment. A notice is the
 * opposite: one shot, at a moment. Sweeping derived state and notifying on every pass would
 * send the same "waiting for your choice" every minute until you answered it, which trains you
 * to ignore the channel and defeats the phase.
 *
 * So this notifies on TRANSITION. The key is reason+step, not just the workflow: a run that
 * fails while you were deciding something is a genuinely new thing to tell you, and a run that
 * moves from one held step to the next is too. Resolution clears the key, so the same gate
 * reached twice in one run notifies twice — correctly.
 *
 * The map is in memory. A restart re-announces anything still blocked, which is the right
 * failure direction: being told twice about a stalled run costs you a glance, being told zero
 * times costs you the afternoon.
 */
import db from '../db.js';
import { loopResultSummary } from './workflow-loop.js';
import { onRunHeld } from './run-events.js';
import { hasActiveSocket } from '../ws.js';
import { notifyAll, type Notice } from './channels.js';
import {
  workflowNeedsAttention, observeChannels, ATTENTION_REASONS, PERSON_REASONS,
  type Attention, type AttentionReason,
} from './workflow-attention.js';
import {
  decisionOptions, decideStep, advanceStep, workflowIdOfStep,
  unadvanceStep, undecideStep, executorConfigOf,
} from './workflow-resolve.js';
import { recoverStep } from './recovery.js';
import { continueCoverageWork, acceptCoverage, continueBlocked, suiteHoldOf, rerunSuite, runSuiteOnBase } from './workflow-executor-v2.js';
import { sendCommandToAgent } from './send-command.js';
// The single decision path, reused rather than reimplemented. It lives under routes/ because
// that is where a decision has always been recorded; a second copy is how the dashboard and a
// channel start disagreeing about what an answered request looks like.
import { applyDecision } from '../routes/permissions.js';
import { answerPayloadFor, parseQuestions } from './permission-notice.js';
import { registerAction } from './commands-registry.js';
import { parseExecutorConfig } from './workflow-normalize.js';
import {
  effectiveAutonomy, canAutoResolve, recordAutoResolution, recommendationOf,
  getAutoResolution, isOverridable, markOverridden, OVERRIDE_WINDOW_MS,
  nudgeAllowed, NUDGE_POLICY, featureTakesDecisions, type AutonomyLevel,
} from './autonomy.js';
import { serverRunSql } from './server-run.js';

/**
 * Action id prefixes. SHORT on purpose: button ids are capped at 100 characters and a
 * step id alone is a 36-character uuid, so `wfdecide:<workflowId>:<stepId>:<optionId>` would
 * overflow before the option was even named. Ids carry the STEP only and the run is looked up.
 */
export const ACTION_PREFIX = {
  decide: 'wfdecide',
  advance: 'wfadvance',
  recover: 'wfrecover',
  /** Reverse an auto-resolution. Payload is the audit row's id, not the step's. */
  undo: 'wfundo',
  /** Tasks still open: `wfcover:<stepId>:continue` (keep working) or `:accept` (accept as is). */
  coverage: 'wfcover',
  /** Blocked on a person: `wfunblock:<stepId>` — "I did it, run the step again". */
  unblock: 'wfunblock',
  /** A red suite waiting for you: `wfsuite:<stepId>:anyway` (run it anyway) or `:base` (run it on the base commit). */
  suite: 'wfsuite',
} as const;

/** The action-id cap. Asserted in the test rather than discovered in production. */
export const MAX_ACTION_ID = 100;

/**
 * The ONLY non-question permissions `full` autonomy may settle for you.
 *
 * An allow-list rather than a deny-list on purpose: a tool added to the product later is
 * refused by default and waits for a person, instead of being approved by an else-branch
 * nobody re-reads. Everything absent from this set is trust mode's business, per cartridge.
 *
 * ExitPlanMode is here because reviewing a plan IS the decision autonomy exists to make, and
 * the plan itself is in the notice you were sent — you can see what was approved.
 */
export const AUTO_APPROVABLE_TOOLS: ReadonlySet<string> = new Set(['ExitPlanMode']);

export interface WorkflowRow { id: string; name: string; run_number: number }

function runLabel(wf: WorkflowRow): string {
  return `${wf.name}${wf.run_number ? ` #${wf.run_number}` : ''}`;
}

/**
 * What can resolve each reason, as buttons.
 *
 * TWO REASONS DELIBERATELY CARRY NONE, and that is a decision rather than an omission:
 *
 *  - `failed` is breakage, not a gate. The plan is explicit that it "is never auto-resolved at
 *    any level"; the honest remote affordance is being TOLD, not a one-tap button that skips a
 *    step or cancels a run from a lock screen.
 *  - `agent-waiting` needs an ANSWER, and an answer is free text. A button cannot carry it, so
 *    the notice names the exact `!prompt` line to reply with instead of offering a control that
 *    could not do the job.
 */
export function actionsFor(attention: Attention): Notice['actions'] {
  switch (attention.reason) {
    case 'decision':
      return decisionOptions(attention.stepId).map((o) => ({
        id: `${ACTION_PREFIX.decide}:${attention.stepId}:${o.id}`,
        label: o.label,
        style: 'primary',
      }));
    case 'manual-advance':
      return [{ id: `${ACTION_PREFIX.advance}:${attention.stepId}`, label: 'Advance', style: 'success' }];
    case 'tasks-outstanding':
      return [
        { id: `${ACTION_PREFIX.coverage}:${attention.stepId}:continue`, label: 'Keep working', style: 'primary' },
        { id: `${ACTION_PREFIX.coverage}:${attention.stepId}:accept`, label: 'Accept as is', style: 'danger' },
      ];
    case 'blocked-on-person':
      // Stopping the run stays on the dashboard: cancelling is not a one-tap from a phone.
      // A red suite the server ran: "continue" re-runs it only if the code changed, so the two
      // things only a person can ask for sit next to it.
      if (!('error' in suiteHoldOf(attention.stepId))) {
        return [
          { id: `${ACTION_PREFIX.unblock}:${attention.stepId}`, label: 'Fixed — run again', style: 'primary' },
          { id: `${ACTION_PREFIX.suite}:${attention.stepId}:base`, label: 'Run on base', style: 'primary' },
          { id: `${ACTION_PREFIX.suite}:${attention.stepId}:anyway`, label: 'Run anyway', style: 'danger' },
        ];
      }
      return [{ id: `${ACTION_PREFIX.unblock}:${attention.stepId}`, label: 'Done — continue', style: 'primary' }];
    case 'interrupted':
      return [{ id: `${ACTION_PREFIX.recover}:${attention.stepId}`, label: 'Recover', style: 'primary' }];
    // Breakage, an answer in free text, and the watchdog reasons (a quiet or silent cartridge,
    // a lost channel, a budget or a grant running out) have no one-tap resolution.
    default:
      return [];
  }
}

/** How to resolve a reason that has no button, in the words you would type. */
function hint(attention: Attention, cartridge: string | null): string | null {
  if (attention.reason === 'agent-waiting') {
    return cartridge
      ? `Reply: \`!prompt ${cartridge} <your answer>\``
      : 'Answer it from the dashboard.';
  }
  if (attention.reason === 'failed') return 'Open the run to skip the step or cancel.';
  if (attention.reason === 'agent-idle') {
    return cartridge
      ? `The cartridge went quiet without reporting. Nudge it: \`!prompt ${cartridge} finish the step and report\``
      : 'The cartridge went quiet without reporting. Re-dispatch the step from the dashboard.';
  }
  if (attention.reason === 'autonomy-expiring') {
    // The one repair is a grant extension, and it is a decision only a person may make — a
    // level that extends its own time-box makes the time-box decorative.
    return 'Extend the run\'s autonomy grant from the run view, or let it fall back to manual '
      + 'and hold at the next gate.';
  }
  if (attention.reason === 'budget-exhaustion') {
    // No button: the repair is a template edit, a bound lifted, or an agent chased for a count,
    // and which one depends on the cause the detail already names.
    return 'The loop will end with work outstanding. Raise the step\'s loop count, or check why '
      + 'the last dispatch reported no remaining count.';
  }
  if (attention.reason === 'channel-lost') {
    // The fix is a relaunch, not a message — and a message is exactly what cannot be delivered.
    // Naming the resume form matters: relaunching WITHOUT it starts a cold session and loses
    // the context the run has been building.
    return cartridge
      ? `No command channel — a dispatch would bounce. Relaunch its relay: \`cd <repo> && `
        + 'NEONCORE_RESUME_SESSION_ID=<session> node ~/.neoncore/relay/launch.js`'
      : 'No command channel. Relaunch that cartridge\'s relay before the next dispatch.';
  }
  if (attention.reason === 'agent-silent') {
    // The step id is the payload here, not decoration: a compaction drops the completion
    // contract, and the id is the one thing the cartridge can no longer recover on its own.
    return cartridge
      ? `Still working but not reporting — it has likely lost the step id. `
        + `Remind it: \`!prompt ${cartridge} report step ${attention.stepId} done with result, scope and verify\``
      : 'Still working but not reporting — remind it of the step id from the dashboard.';
  }
  return null;
}

function cartridgeForStep(stepId: string): string | null {
  const row = db.prepare(`
    SELECT a.repo_name AS repo, a.name AS name FROM workflow_steps s
    JOIN agents a ON a.id = s.executor_id WHERE s.id = ?
  `).get(stepId) as { repo: string; name: string } | undefined;
  return row?.repo || row?.name || null;
}

export function attentionNotice(wf: WorkflowRow, attention: Attention): Notice {
  const cartridge = cartridgeForStep(attention.stepId);
  const tip = hint(attention, cartridge);

  const detail: Record<string, string> = {
    Run: runLabel(wf),
    Step: attention.stepName,
    Reason: attention.reason,
  };
  if (cartridge) detail.Cartridge = cartridge;
  if (tip) detail.Resolve = tip;

  // Only what a person must clear interrupts, and only that is called "needs you". The rest —
  // a quiet cartridge NeonCore is nudging, a budget or grant running low — is information.
  const person = PERSON_REASONS.includes(attention.reason);
  return {
    title: person ? `${runLabel(wf)} needs you` : `${runLabel(wf)} — ${attention.reason.replace(/-/g, ' ')}`,
    body: attention.detail,
    detail,
    actions: actionsFor(attention),
    urgency: person ? 'action' : 'info',
    data: {
      type: 'workflow_attention',
      reason: attention.reason,
      workflowId: wf.id,
      stepId: attention.stepId,
    },
  };
}

/** reason+step, so a run moving to a different blocker is a new thing to say. */
const lastNotified = new Map<string, string>();
const keyOf = (a: Attention) => `${a.reason}:${a.stepId}`;

export function __resetAttentionStateForTest(): void {
  lastNotified.clear();
}

/**
 * One pass over the running workflows. Exported so the test can drive it deterministically
 * rather than waiting on the interval.
 */
export async function sweepAttention(): Promise<number> {
  const runs = db.prepare(
    "SELECT id, name, run_number FROM workflows WHERE status = 'running'",
  ).all() as WorkflowRow[];

  // OBSERVE BEFORE ASKING. `channel-lost` needs to know how long a cartridge's socket has been
  // absent, and that clock cannot live inside `workflowNeedsAttention` — it is called from
  // routes/workflows.ts on every dashboard list request, and a GET must not advance a stall
  // timer. This sweep is the one place with the right cadence to own it.
  //
  // Executors of RUNNING steps only: an agent with nothing dispatched to it owes no channel.
  const executors = db.prepare(
    `SELECT DISTINCT s.executor_id AS id
       FROM workflow_steps s JOIN workflows w ON w.id = s.workflow_id
      WHERE w.status = 'running' AND s.status = 'running'
        AND s.executor_id != '' AND s.executor_id != '__deferred__'
        AND NOT (${serverRunSql('s.executor_config')})`,
  ).all() as { id: string }[];
  observeChannels(executors.map((e) => e.id), hasActiveSocket);

  const live = new Set(runs.map((r) => r.id));
  // A run that finished, or that is no longer blocked, must forget its key — otherwise
  // reaching the same gate again later would be silently swallowed as a duplicate.
  for (const id of [...lastNotified.keys()]) if (!live.has(id)) lastNotified.delete(id);

  let sent = 0;
  for (const wf of runs) {
    let attention: Attention | null = null;
    try {
      attention = workflowNeedsAttention(wf.id);
    } catch (err) {
      console.warn(`[attention] ${wf.id}: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }

    if (!attention) { lastNotified.delete(wf.id); continue; }

    // N4: may this run settle this for itself? Checked BEFORE the dedupe key, because an
    // auto-resolution is a different event from a request for attention and must not be
    // suppressed by a key set when the run was still asking.
    const resolved = tryAutoResolve(wf, attention);
    if (resolved) {
      lastNotified.delete(wf.id);   // it is no longer blocked on this; the next block is news
      await notifyAll(resolved);
      sent += 1;
      continue;
    }

    const key = keyOf(attention);
    if (lastNotified.get(wf.id) === key) continue;
    lastNotified.set(wf.id, key);

    await notifyAll(attentionNotice(wf, attention));
    sent += 1;
  }
  return sent;
}

/**
 * Settle a gate the run's autonomy level permits, and return the notice that SAYS SO.
 *
 * It still notifies. An autonomous action you are not told about is indistinguishable from a
 * run that never blocked, and the audit table only helps someone who already knows to look.
 * The difference from a normal attention notice is the tense: this reports what happened, and
 * carries no button, because there is nothing left to press.
 *
 * Returns null when the level does not permit it — including for every reason in NEVER_AUTO,
 * at every level.
 */
function tryAutoResolve(wf: WorkflowRow, attention: Attention): Notice | null {
  const { level, source, expiresAt } = effectiveAutonomy(wf.id);
  // A FEATURE's run decides its own template gates. The person's gates on a feature are its plan
  // and its "done" — a review template's "Triage complete. How do you want to proceed?" after a
  // triage that found nothing is not one of them (Beam, 2026-11-23). Unless they chose hands-on,
  // a gate's recommendation is taken; a gate with none still holds and asks.
  const featureDecides = attention.reason === 'decision' && level !== 'manual' && featureTakesDecisions(wf.id);
  if (!featureDecides && !canAutoResolve(level, attention.reason)) return null;

  // Only `manual-advance` is auto-resolvable today; the switch is exhaustive so a reason added
  // to AUTO_RESOLVABLE without an implementation here fails to compile rather than silently
  // doing nothing while the audit claims otherwise.
  let chose = '';
  let what = '';

  switch (attention.reason) {
    case 'manual-advance': {
      const r = advanceStep(attention.stepId);
      if (!r.ok) {
        console.warn(`[autonomy] ${wf.id}: advance failed: ${r.error}`);
        return null;   // fall through to asking a person, which is the safe direction
      }
      chose = 'advance';
      what = `"${attention.stepName}" finished and was released without you.`;
      break;
    }

    case 'decision': {
      // THE CONFIGURED DEFAULT, or nothing. A gate with no recommendation — or one naming an
      // option that no longer exists — HOLDS AND NOTIFIES. Inventing a branch is the one thing
      // a level must never do; it is the difference between taking your default and guessing.
      const rec = recommendationOf(executorConfigOf(attention.stepId));
      if (!rec) return null;

      const r = decideStep(attention.stepId, rec);
      if (!r.ok) {
        console.warn(`[autonomy] ${wf.id}: decide failed: ${r.error}`);
        return null;
      }
      const label = decisionOptions(attention.stepId).find((o) => o.id === rec)?.label || rec;
      chose = label;
      what = `Took the recommended option at "${attention.stepName}": ${label}.`;
      break;
    }

    case 'agent-waiting': {
      // ANSWER IT. `full` holding at every question made it a slower manual — see autonomy.ts.
      const perm = db.prepare(`
        SELECT p.id, p.tool_name, p.tool_input FROM permissions p
        JOIN workflow_steps s ON s.executor_id = p.agent_id
        WHERE s.id = ? AND p.status = 'pending' ORDER BY p.created_at DESC LIMIT 1
      `).get(attention.stepId) as { id: string; tool_name: string; tool_input: string } | undefined;
      if (!perm) return null;   // nothing pending to answer; ask a person rather than guess

      if (perm.tool_name === 'AskUserQuestion') {
        // The FIRST option — AskUserQuestion lists the recommended choice first by convention.
        const answer = answerPayloadFor(perm.tool_input, 0);
        if (answer) {
          applyDecision(perm.id, 'allowed', answer);
          chose = Object.values(answer.answers)[0];
        } else {
          // Free text, or several questions at once. Say "use your judgement" plainly rather
          // than fabricating a specific answer that reads like a decision someone made.
          const q = parseQuestions(perm.tool_input)[0];
          applyDecision(perm.id, 'allowed', {
            answers: { [q?.question || 'answer']: 'Proceed on your best judgement and record the choice you made.' },
          });
          chose = 'proceed on best judgement';
        }
      } else if (AUTO_APPROVABLE_TOOLS.has(perm.tool_name)) {
        applyDecision(perm.id, 'allowed');
        chose = `approved ${perm.tool_name}`;
      } else {
        // NOT approvable by autonomy. Hold and tell a person.
        //
        // This was an unconditional else, which meant `full` approved ANY tool a cartridge asked
        // for — including Bash. A cartridge not in trust mode inserts a pending permission for a
        // shell command and goes `waiting`; that branch then authorised it with nobody looking.
        // 603 Bash requests passed through this server in a day, so the shape was not theoretical.
        //
        // The codebase already draws this line: TRUST MODE is the feature for granting tool
        // calls, it is set per cartridge, and it deliberately excludes AskUserQuestion.
        // Autonomy resolves workflow GATES. Answering a question is not the same act as
        // authorising a command, and choosing one must not silently confer the other.
        return null;
      }
      what = `Answered a question from "${attention.stepName}" without you: ${chose}.`;
      break;
    }

    case 'agent-idle':
    case 'agent-silent': {
      // NUDGE, never re-run. The prompt was delivered and may be half-done, so re-sending it
      // would duplicate work; this asks the cartridge to finish and report what it owes.
      //
      // How many times and how far apart is the LEVEL's decision — see NUDGE_POLICY. `advance`
      // tries once and then asks a person; `full` keeps trying, because a level that gives up
      // after one attempt is not unsupervised.
      //
      // The counter lives in executor_config, NOT in recovery_attempts. That column belongs to
      // redispatchOrphanedSteps, which allows itself one re-send gated on `recovery_attempts < 1`
      // — so incrementing it here silently spent the crash-recovery budget of a step that had
      // never been orphaned. Two mechanisms, two jobs, two counters.
      const row = db.prepare(
        'SELECT executor_id, executor_config FROM workflow_steps WHERE id = ?',
      ).get(attention.stepId) as { executor_id: string; executor_config: string } | undefined;
      if (!row?.executor_id) return null;

      // Guarded parse: an unreadable config must not throw inside the sweep, and a step whose
      // config cannot be read has certainly never been nudged.
      const stepCfg = parseExecutorConfig(row.executor_config, attention.stepId);
      const sentSoFar = (stepCfg._nudges as number) || 0;
      const lastAt = (stepCfg._lastNudgeAt as string) || null;
      if (!nudgeAllowed(level, sentSoFar, lastAt)) return null;

      db.prepare('UPDATE workflow_steps SET executor_config = ? WHERE id = ?').run(
        JSON.stringify({ ...stepCfg, _nudges: sentSoFar + 1, _lastNudgeAt: new Date().toISOString() }),
        attention.stepId,
      );

      // TWO SYMPTOMS, TWO SENTENCES. Telling a cartridge that is visibly mid-task "you went
      // idle" is a message it can correctly dismiss as untrue, and a nudge that argues with the
      // agent's own view of itself gets ignored. The silent case also NAMES THE STEP ID,
      // because the likeliest cause of the silence is a context compaction that dropped the
      // completion contract — the id is the one thing it can no longer look up.
      const nudge = attention.reason === 'agent-silent'
        ? `You are still working, but workflow step "${attention.stepName}" (id ${attention.stepId}) `
          + 'has had nothing reported since it was dispatched, so the run is blocked behind you and '
          + 'every later step is waiting. If your context was compacted you have lost the completion '
          + 'contract: that step id is what you must report against. Finish or cleanly park what you '
          + 'are on, then report the step done with the result, scope and verification its prompt '
          + 'asked for. Do not ask anything — decide from what you already have and proceed.'
        : `You went idle without completing the workflow step "${attention.stepName}", so the run is `
          + 'stalled and nothing behind it can start. Finish it now: produce the output its prompt '
          + 'asked for and POST it to the completion webhook in that prompt. Do not ask anything — '
          + 'decide from what you already have and proceed.';

      // A looped step that was just re-dispatched: without this the nudge says "finish it and
      // report", and the cartridge obliges by re-reporting the task it ALREADY finished, which
      // advances the loop with no new work (run 0949fba6, eleven loops that way). Name the
      // dispatch and the previous report so "finish it" means the NEXT task.
      const currentLoop = Number(stepCfg._currentLoop) || 1;
      const loopNote = currentLoop > 1
        ? ` This is dispatch ${currentLoop} of ${Number(stepCfg._resolvedLoopCount) || currentLoop} of a looped step: dispatch `
          + `${currentLoop - 1} already reported "${loopResultSummary(String(stepCfg._lastLoopResult || '')).slice(0, 160)}" `
          + 'and is recorded — do not re-report it. Take the NEXT outstanding task and report that.'
        : '';

      const sent = sendCommandToAgent(row.executor_id, nudge + loopNote, false);
      if (!sent) return null;

      chose = `nudged (${sentSoFar + 1}/${NUDGE_POLICY[level].maxAttempts})`;
      what = attention.reason === 'agent-silent'
        ? `"${attention.stepName}" has been dispatched for a long time with nothing reported; the `
          + 'cartridge is still working and was asked to report against the step.'
        : `"${attention.stepName}" was dispatched and went quiet; the cartridge was asked to finish and report.`;
      break;
    }

    default:
      return null;
  }

  const resolutionId = recordAutoResolution({
    workflowId: wf.id, stepId: attention.stepId,
    reason: attention.reason, chose, autonomy: level,
  });

  return {
    title: `${runLabel(wf)} — resolved automatically`,
    body: what,
    detail: {
      Run: runLabel(wf),
      Step: attention.stepName,
      Chose: chose,
      Autonomy: `${level} (${source}${expiresAt ? `, until ${expiresAt}` : ''})`,
      Override: `available for ${Math.round(OVERRIDE_WINDOW_MS / 60_000)} minutes`,
    },
    // THE SOFT GATE. Work continued immediately; this is the window in which you can take it
    // back. An auto-resolution with no way to reverse it is automation you watch rather than
    // automation you trust — and the `overridden` audit column would have no writer.
    actions: [{ id: `${ACTION_PREFIX.undo}:${resolutionId}`, label: 'Override', style: 'danger' }],
    // Done without you: information, with the override at hand — not a request.
    urgency: 'info',
    data: {
      type: 'workflow_auto_resolved',
      reason: attention.reason,
      workflowId: wf.id,
      stepId: attention.stepId,
      autonomy: level as AutonomyLevel,
      chose,
      resolutionId,
    },
  };
}

let timer: NodeJS.Timeout | null = null;

let unsubscribeHeld: (() => void) | null = null;
let sweepSoonScheduled = false;

/**
 * Sweep now rather than on the next minute — a step was just held for a person. Coalesced: a burst
 * of held steps is one sweep. The sweep is the only path that auto-resolves, so calling it sooner
 * changes WHEN, never WHETHER: a run in `manual` still waits for a person, and is told at once.
 */
export function sweepAttentionSoon(): void {
  if (sweepSoonScheduled) return;
  sweepSoonScheduled = true;
  setImmediate(() => {
    sweepSoonScheduled = false;
    sweepAttention().catch((err) => {
      console.warn(`[attention] sweep failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  });
}

export function startAttentionNotifier(intervalMs = 60_000): void {
  if (!unsubscribeHeld) unsubscribeHeld = onRunHeld(() => sweepAttentionSoon());
  if (timer) return;
  timer = setInterval(() => {
    sweepAttention().catch((err) => {
      console.warn(`[attention] sweep failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  }, intervalMs);
  timer.unref?.();
}

export function stopAttentionNotifier(): void {
  if (unsubscribeHeld) { unsubscribeHeld(); unsubscribeHeld = null; }
  if (timer) { clearInterval(timer); timer = null; }
}

/**
 * Button handlers. Registered against the shared registry, so any driver dispatches them.
 * A reply is always sent: a button that silently does nothing is indistinguishable from a
 * server that has died.
 */
export function registerAttentionActions(): void {
  registerAction(ACTION_PREFIX.decide, async ({ payload, reply }) => {
    const [stepId, ...optionParts] = payload.split(':');
    const optionId = optionParts.join(':');
    if (!stepId || !optionId) return reply('Malformed decision action.');
    const r = decideStep(stepId, optionId);
    await reply(r.ok ? `Decided: ${optionId}.` : `Could not decide: ${r.error}`);
  });

  registerAction(ACTION_PREFIX.advance, async ({ payload, reply }) => {
    const stepId = payload.split(':')[0];
    if (!stepId) return reply('Malformed advance action.');
    const r = advanceStep(stepId);
    await reply(r.ok ? 'Advanced.' : `Could not advance: ${r.error}`);
  });

  registerAction(ACTION_PREFIX.undo, async ({ payload, reply }) => {
    const id = payload.split(':')[0];
    const row = id ? getAutoResolution(id) : null;
    if (!row) return reply('That auto-resolution is not on record.');

    if (row.overridden) return reply('Already overridden.');
    if (!isOverridable(row)) {
      const mins = Math.round(OVERRIDE_WINDOW_MS / 60_000);
      return reply(
        `The ${mins}-minute override window has closed. The run has built on this since — ` +
        'reverse it from the dashboard, with the rest of the run in front of you.',
      );
    }

    const r = row.reason === 'decision' ? undecideStep(row.stepId) : unadvanceStep(row.stepId);
    if (!r.ok) return reply(`Could not override: ${r.error}`);

    markOverridden(row.id);
    await reply(
      row.reason === 'decision'
        ? `Overridden. The gate is open again — choose with \`!cartridges\` or the dashboard.`
        : 'Overridden. The step is held again.',
    );
  });

  registerAction(ACTION_PREFIX.coverage, async ({ payload, reply }) => {
    const [stepId, choice] = payload.split(':');
    if (!stepId || (choice !== 'continue' && choice !== 'accept')) return reply('Malformed tasks-outstanding action.');
    const r = choice === 'continue' ? continueCoverageWork(stepId) : acceptCoverage(stepId);
    await reply(r.ok
      ? (choice === 'continue' ? 'Back to work on the open tasks.' : 'Accepted — the run goes on with those tasks open.')
      : `Could not do that: ${r.error}`);
  });

  registerAction(ACTION_PREFIX.unblock, async ({ payload, reply }) => {
    const stepId = payload.split(':')[0];
    if (!stepId) return reply('Malformed unblock action.');
    const r = continueBlocked(stepId);
    await reply(r.ok ? 'Unblocked — the step runs again.' : `Could not do that: ${r.error}`);
  });

  registerAction(ACTION_PREFIX.suite, async ({ payload, reply }) => {
    const [stepId, choice] = payload.split(':');
    if (!stepId || (choice !== 'anyway' && choice !== 'base')) return reply('Malformed suite action.');
    const r = choice === 'base' ? runSuiteOnBase(stepId) : rerunSuite(stepId, { force: true });
    await reply(r.ok
      ? (choice === 'base' ? 'Running the suite on the base commit — the result lands on the step.' : 'Running the suite anyway.')
      : `Could not do that: ${r.error}`);
  });

  registerAction(ACTION_PREFIX.recover, async ({ payload, reply }) => {
    const stepId = payload.split(':')[0];
    if (!stepId) return reply('Malformed recover action.');
    if (!workflowIdOfStep(stepId)) return reply('That step no longer exists.');
    const r = recoverStep(stepId);
    await reply(r.ok ? 'Recovery started.' : `Could not recover: ${'error' in r ? r.error : 'unknown'}`);
  });
}

export { ATTENTION_REASONS, type AttentionReason };
