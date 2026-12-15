/**
 * WHEN A CARTRIDGE IS CALLED STUCK.
 *
 * An alert is raised on EVIDENCE that the agent is not getting anywhere, never on what its output
 * says. The first detector matched words ("error", "failed", "Cannot ") against the output of tool
 * calls that had SUCCEEDED, so an agent reading source code, a passing test run or a grep for the
 * word was "3 consecutive errors" — two busy cartridges were flagged 23 times in one afternoon
 * (2026-12-09). Whether a call failed is something Claude Code tells us, not something to guess:
 *
 *   PostToolUse         the call completed            ─┐
 *   PostToolUseFailure  the call failed (FAILURE_EVENTS)┤─► the run of calls, newest first
 *   PostToolUse whose RESULT says it failed (stepFailed)┘   (Codex and older reporters have no
 *                                                           failure event: their result carries it)
 *                                                      ▼
 *   error-loop  the SAME call failed SAME_FAILURE_LIMIT times running (retrying without changing anything)
 *   failing     ANY_FAILURE_LIMIT calls running failed, whatever they were (nothing works)
 *   silence     status "working", and no event of any kind for SILENCE_LIMIT_MS
 *   permission  a permission request nobody answered for PERMISSION_LIMIT_MS
 *
 * One success ends a run of failures: fail · edit · fail · edit is a person working on a failing
 * test. An interrupted call (the user pressed Esc) is neither a success nor a failure.
 *
 * One alert per KIND per cartridge. The wording carries counts and minutes that move on every tick;
 * announcing each rewording sent "no activity for 61 minutes", "62 minutes", … to the phone.
 */
import db from './db.js';
import { getIO } from './ws.js';
import { notifyAll } from './lib/channels.js';

export const STUCK_KINDS = ['error-loop', 'failing', 'silence', 'permission'] as const;
export type StuckKind = (typeof STUCK_KINDS)[number];

export interface StuckAlert {
  agentId: string;
  kind: StuckKind;
  pattern: string;
  severity: 'high' | 'medium';
  suggestion: string;
  detectedAt: string;
}

/** The activity events that say a tool call FAILED. Its output mentioning failure does not. */
export const FAILURE_EVENTS = ['PostToolUseFailure'] as const;
/** The events that are the outcome of a tool call; everything else (prompts, stops, notices) is not part of a run. */
const OUTCOME_EVENTS = ['PostToolUse', ...FAILURE_EVENTS];

export const SAME_FAILURE_LIMIT = 3;
export const ANY_FAILURE_LIMIT = 8;
export const SILENCE_LIMIT_MS = 60 * 60 * 1000;
export const PERMISSION_LIMIT_MS = 5 * 60 * 1000;

// Which kind of alert each agent has been told about: agentId → kind.
const activeAlerts = new Map<string, StuckKind>();

/** True the first time this kind is seen for the agent, and records it. */
export function alertIsNew(agentId: string, alert: Pick<StuckAlert, 'kind'>): boolean {
  if (activeAlerts.get(agentId) === alert.kind) return false;
  activeAlerts.set(agentId, alert.kind);
  return true;
}

interface Outcome { event_type: string; tool_name: string; tool_input: string; tool_result: string }

function parsed(json: string): Record<string, unknown> {
  try {
    const v = JSON.parse(json);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** What the failed call was, short enough for a notification: the command, the file, or the tool. */
function callLabel(o: Outcome): string {
  const input = parsed(o.tool_input);
  const what = [input.command, input.file_path, input.url, input.pattern].find((v) => typeof v === 'string' && v) as string | undefined;
  return what ? `${o.tool_name}: ${what.replace(/\s+/g, ' ').slice(0, 80)}` : o.tool_name || 'tool call';
}

function errorLine(o: Outcome): string {
  const result = parsed(o.tool_result);
  const text = typeof result.error === 'string' ? result.error : o.tool_result;
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  // "Exit code 1" alone says little; the line after it is usually the reason.
  const line = lines.find((l) => !/^exit code \d+$/i.test(l)) ?? lines[0] ?? 'no error text';
  return line.slice(0, 150);
}

/**
 * A failure a plain-text result reports about ITSELF — not a mention of errors in what was printed
 * (reading code, a grep, a test run's names all mention errors; none of them failed).
 */
const TEXT_FAILURE = [
  /\bexit code:? *[1-9]/i, /^Traceback \(most recent call last\)/m, /command not found/,
  /^(error|fatal)(\[\w+\])?: /im, /^npm ERR!/m, /^\w*Error: /m,
];

/**
 * Did this step fail? Asked of the tool, not of the words in its output ("it constantly complains
 * it's stuck when it isn't": any output containing "error" used to count).
 *   a structured result (Claude Code's { stdout, stderr, … }, a file read…) → only its own failure
 *   fields: is_error, error, a non-zero exit code, success: false. A result the reporter truncated
 *   (`{ result: "{…" }`) was structured: it did not fail.
 *   plain text (Codex, older reporters) → only a failure the text reports about itself.
 */
export function stepFailed(toolResult: string): boolean {
  let r: unknown;
  try { r = JSON.parse(toolResult); } catch { r = toolResult; }
  if (r && typeof r === 'object' && !Array.isArray(r)) {
    const o = r as Record<string, unknown>;
    if (o.is_error === true || o.isError === true || o.success === false) return true;
    if (typeof o.error === 'string' && o.error.trim()) return true;
    for (const k of ['exitCode', 'exit_code', 'returncode']) if (typeof o[k] === 'number' && o[k] !== 0) return true;
    if (Object.keys(o).length === 1 && typeof o.result === 'string' && !o.result.trimStart().startsWith('{')) return TEXT_FAILURE.some((p) => p.test(o.result as string));
    return false;
  }
  return typeof r === 'string' && TEXT_FAILURE.some((p) => p.test(r as string));
}

/** The failures at the head of the agent's tool calls, newest first, up to the last one that worked. */
function failureRun(agentId: string): Outcome[] {
  const rows = db
    .prepare(`SELECT event_type, tool_name, tool_input, tool_result FROM activity
              WHERE agent_id = ? AND event_type IN (${OUTCOME_EVENTS.map(() => '?').join(',')})
              ORDER BY timestamp DESC, rowid DESC LIMIT 40`)
    .all(agentId, ...OUTCOME_EVENTS) as Outcome[];
  const run: Outcome[] = [];
  for (const row of rows) {
    if (!(FAILURE_EVENTS as readonly string[]).includes(row.event_type) && !stepFailed(row.tool_result)) break;
    if (parsed(row.tool_result).interrupted === true) continue;
    run.push(row);
  }
  return run;
}

export function analyzeAgent(agentId: string): StuckAlert | null {
  const detectedAt = new Date().toISOString();
  const run = failureRun(agentId);

  if (run.length > 0) {
    const same = run.findIndex((o) => o.tool_name !== run[0].tool_name || o.tool_input !== run[0].tool_input);
    const repeats = same === -1 ? run.length : same;
    if (repeats >= SAME_FAILURE_LIMIT) {
      return {
        agentId,
        kind: 'error-loop',
        pattern: `Error loop: the same call failed ${repeats} times in a row (${callLabel(run[0])}). Last: "${errorLine(run[0])}"`,
        severity: 'high',
        suggestion: 'The agent is retrying a call that keeps failing without changing anything. Tell it what is wrong, or to try another approach.',
        detectedAt,
      };
    }
    if (run.length >= ANY_FAILURE_LIMIT) {
      return {
        agentId,
        kind: 'failing',
        pattern: `Failing: ${run.length} tool calls in a row failed. Last: "${errorLine(run[0])}" (${callLabel(run[0])})`,
        severity: 'medium',
        suggestion: 'Nothing the agent tries is working. Check for a missing dependency, a wrong directory or a broken environment.',
        detectedAt,
      };
    }
  }

  // Silence: "working" with no event of any kind. A cartridge waiting on its own background work
  // has status `background` (lib/background-tasks.ts), and one waiting on a person has `waiting`.
  const agent = db.prepare('SELECT status FROM agents WHERE id = ?').get(agentId) as { status: string } | undefined;
  if (agent?.status === 'working') {
    const last = db.prepare('SELECT MAX(timestamp) AS t FROM activity WHERE agent_id = ?').get(agentId) as { t: string | null };
    const silenceMs = last.t ? Date.now() - new Date(last.t).getTime() : 0;
    if (silenceMs > SILENCE_LIMIT_MS) {
      return {
        agentId,
        kind: 'silence',
        pattern: `Long silence: no activity for ${Math.floor(silenceMs / 60000)} minutes while status is "working"`,
        severity: 'medium',
        suggestion: 'The agent appears stalled. It may be waiting for input or running one very long command. Check if it needs a response.',
        detectedAt,
      };
    }
  }

  const stalePerms = db.prepare(
    "SELECT id, tool_name FROM permissions WHERE agent_id = ? AND status = 'pending' AND created_at < ?"
  ).all(agentId, new Date(Date.now() - PERMISSION_LIMIT_MS).toISOString()) as { id: string; tool_name: string }[];

  if (stalePerms.length > 0) {
    return {
      agentId,
      kind: 'permission',
      pattern: `Permission stall: ${stalePerms.length} pending permission(s) waiting 5+ minutes (${stalePerms[0].tool_name})`,
      severity: 'high',
      suggestion: `Approve or deny the pending permission request to unblock the agent.`,
      detectedAt,
    };
  }

  return null;
}

export function startStuckDetector() {
  setInterval(() => {
    // Check all working/waiting agents
    const agents = db.prepare(
      "SELECT id FROM agents WHERE status IN ('working', 'waiting')"
    ).all() as { id: string }[];

    for (const { id } of agents) {
      const alert = analyzeAgent(id);

      if (alert) {
        if (alertIsNew(id, alert)) {
          getIO().emit('agent_stuck' as any, alert);
          console.log(`[stuck] Agent ${id}: ${alert.pattern}`);
          // Fire mobile push so user knows even when away from dashboard
          const agentRow = db.prepare('SELECT repo_name, name, repo_path FROM agents WHERE id = ?')
            .get(id) as { repo_name: string; name: string; repo_path: string } | undefined;
          const label = agentRow?.repo_name || agentRow?.name || id;
          // Every configured channel, not just the phone. notifyAll never throws.
          notifyAll({
            title: `${label} — Agent Stuck`,
            body: alert.pattern,
            detail: { Cartridge: label, Pattern: alert.pattern },
            data: { type: 'agent_stuck', agentId: id },
          }).catch(() => {});
        }
      } else if (activeAlerts.has(id)) {
        // Agent unstuck — clear alert
        activeAlerts.delete(id);
        getIO().emit('agent_unstuck' as any, { agentId: id });
        console.log(`[stuck] Agent ${id}: unstuck`);
      }
    }

    // Sweep orphaned alerts: an agent that raised an alert while working can
    // drop to idle/offline, leaving the loop above (which only scans
    // working/waiting agents) unable to ever clear it. The alert would then
    // linger in the dashboard bell forever. Clear any active alert whose agent
    // is no longer in the working/waiting set.
    for (const agentId of [...activeAlerts.keys()]) {
      const row = db.prepare('SELECT status FROM agents WHERE id = ?')
        .get(agentId) as { status: string } | undefined;
      if (!row || (row.status !== 'working' && row.status !== 'waiting')) {
        activeAlerts.delete(agentId);
        getIO().emit('agent_unstuck' as any, { agentId });
        console.log(`[stuck] Agent ${agentId}: alert cleared (no longer active)`);
      }
    }
  }, 30_000); // Check every 30 seconds

  console.log('[stuck] Stuck detector started (30s interval)');
}
