import db from './db.js';
import { getIO } from './ws.js';
import { notifyAll } from './lib/channels.js';

export interface StuckAlert {
  agentId: string;
  pattern: string;
  severity: 'high' | 'medium';
  suggestion: string;
  detectedAt: string;
}

// Track which agents have active alerts to avoid spamming
const activeAlerts = new Map<string, string>(); // agentId → pattern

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

/** The line to show for a failed step. */
function failureLine(toolResult: string): string {
  let text = toolResult;
  try {
    const o = JSON.parse(toolResult) as Record<string, unknown>;
    text = typeof o.error === 'string' ? o.error : typeof o.content === 'string' ? o.content : typeof o.result === 'string' ? o.result : toolResult;
  } catch { /* plain text */ }
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  return (lines.find((l) => TEXT_FAILURE.some((p) => p.test(l))) ?? lines[0] ?? 'Unknown error').slice(0, 150);
}

export function analyzeAgent(agentId: string): StuckAlert | null {
  const activities = db
    .prepare('SELECT tool_name, tool_input, tool_result, timestamp FROM activity WHERE agent_id = ? ORDER BY timestamp DESC LIMIT 15')
    .all(agentId) as { tool_name: string; tool_input: string; tool_result: string; timestamp: string }[];

  if (activities.length < 3) return null;

  // Pattern 1: Error loop — 3+ consecutive errors
  let consecutiveErrors = 0;
  let lastError = '';
  for (const act of activities) {
    if (stepFailed(act.tool_result)) {
      consecutiveErrors++;
      if (!lastError) lastError = failureLine(act.tool_result);
    } else {
      break;
    }
  }
  if (consecutiveErrors >= 3) {
    return {
      agentId,
      pattern: `Error loop: ${consecutiveErrors} consecutive errors. Last: "${lastError}"`,
      severity: 'high',
      suggestion: `The agent is hitting repeated errors. Consider: check if a dependency is missing, verify file paths, or try a different approach.`,
      detectedAt: new Date().toISOString(),
    };
  }

  // Pattern 3: Long silence — working status but no activity for 3+ minutes
  if (activities.length > 0) {
    const lastActivity = new Date(activities[0].timestamp).getTime();
    const silenceMs = Date.now() - lastActivity;
    if (silenceMs > 60 * 60 * 1000) {
      const agent = db.prepare("SELECT status FROM agents WHERE id = ?").get(agentId) as { status: string } | undefined;
      if (agent?.status === 'working') {
        return {
          agentId,
          pattern: `Long silence: no activity for ${Math.floor(silenceMs / 60000)} minutes while status is "working"`,
          severity: 'medium',
          suggestion: `The agent appears stalled. It may be waiting for input or processing a large task. Check if it needs a response.`,
          detectedAt: new Date().toISOString(),
        };
      }
    }
  }

  // Pattern 5: Permission stall — pending permission older than 5 minutes
  const stalePerms = db.prepare(
    "SELECT id, tool_name FROM permissions WHERE agent_id = ? AND status = 'pending' AND created_at < ?"
  ).all(agentId, new Date(Date.now() - 5 * 60 * 1000).toISOString()) as { id: string; tool_name: string }[];

  if (stalePerms.length > 0) {
    return {
      agentId,
      pattern: `Permission stall: ${stalePerms.length} pending permission(s) waiting 5+ minutes (${stalePerms[0].tool_name})`,
      severity: 'high',
      suggestion: `Approve or deny the pending permission request to unblock the agent.`,
      detectedAt: new Date().toISOString(),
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
        const prev = activeAlerts.get(id);
        // Only emit if pattern changed (avoid spamming same alert)
        if (prev !== alert.pattern) {
          activeAlerts.set(id, alert.pattern);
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
