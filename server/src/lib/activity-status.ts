/**
 * What an incoming activity event says about whether a cartridge can take new work.
 *
 * `routes/activity.ts` set `status = 'working'` for every event type, which threw away the one
 * signal that means "blocked on a human". Claude Code fires a `notification` hook whose payload
 * is literally "Claude is waiting for your input"; that was recorded as working, and the agent
 * then aged to `idle`. A cartridge waiting on you was indistinguishable from one with nothing
 * to do — which is why a CE decision step sat for hours unnoticed, and why the staleness sweep
 * eventually declared a healthy agent dead for producing no tool events while it waited.
 *
 * ── WHY THE PAYLOAD AND NOT THE EVENT TYPE ────────────────────────────────────────────
 * `notification` is not one thing. The live table holds 719 of them, and most are reports the
 * fleet sends about ITSELF — "FAILED: … went offline", "New confer queued … will NOT run",
 * "Confer … FAILED at Draft 3/3". Mapping the type to `waiting` would mark a cartridge blocked
 * every time it filed a status report, and since the queue counts `waiting` as busy, that would
 * halt its lane. Worse than the bug it fixes. So the classifier reads what the notification
 * actually says.
 *
 * ── NULL MEANS "DON'T KNOW", NOT "IDLE" ───────────────────────────────────────────────
 * Returning null leaves the existing status alone. New hook types appear over time, and
 * defaulting them to `working` is exactly how the original defect happened — it assumed every
 * signal meant work. An unrecognised event updates `last_seen` (proof of life) and nothing else.
 */

export type ActivityStatus = 'working' | 'waiting';

/**
 * Agent statuses under which the cartridge is doing work and must not be handed more.
 * `background`: its turn ended, but work it started is still running (lib/background-tasks.ts).
 */
export const BUSY_STATUSES: ReadonlySet<string> = new Set(['working', 'background']);

/** The "waiting for your input" texts — Claude Code's idle_prompt — as opposed to a permission prompt. */
export const IDLE_PROMPT_PATTERNS = [/\bwaiting\s+for\s+your\s+input\b/i];

/**
 * Events that are unambiguous evidence the cartridge is executing.
 *
 * EXPORTED because it is a registry, not an implementation detail. `closeQuestionsAnsweredElsewhere`
 * (routes/permissions.ts) keys off `statusFromActivity(...) === 'working'` — a cartridge that is
 * executing is not blocked on a question — and its test iterates these three sets rather than a
 * copy of them, so a working event added here is covered the day it is added.
 */
export const WORKING_EVENTS = new Set([
  'PostToolUse',
  'PostToolUseFailure', // a call that failed is still the agent acting
  'PreToolUse',
  'tool_use',
  'user_prompt',
  'user_command',
  // A Stop EVENT is still the agent acting: the hooks post it BEFORE the completion check, and
  // that check — not this event — decides whether the turn is really over (a blocked stop keeps
  // going). The turn's end flips the status to idle there: routes/agents.ts `turnEnded`.
  'Stop',
  // NOT SubagentStop: it reports a subagent ending — see FINISHED_EVENTS.
]);

/**
 * Events that report something ENDING, never something starting: they prove the cartridge is alive
 * (last_seen) and say nothing about whether it can take work.
 *
 * SubagentStop was in WORKING_EVENTS. A background subagent can finish after the main turn ended
 * (Stop → completion check → idle), and its SubagentStop then set the cartridge back to `working`
 * with nothing running. No main Stop follows a subagent's, so nothing flipped it back: queued work
 * and pipeline stages waited on "busy" until the 2-minute staleness sweep (index.ts) released it.
 * Mid-turn it adds nothing — the prompt and tool events already said `working`.
 */
export const FINISHED_EVENTS = new Set(['SubagentStop']);

/** Events that ARE the question, regardless of payload. */
export const ASKING_EVENTS = new Set(['ask_user']);

/**
 * The canonical Claude Code notification texts that mean the turn has stopped and a person
 * must act. Anchored on the agent as the subject ("Claude is waiting", "Claude needs") so a
 * report merely mentioning waiting — "Confer is waiting on baseback to report" — does not
 * block the cartridge that sent it.
 */
export const BLOCKED_PATTERNS = [
  /\bclaude\s+is\s+waiting\s+for\s+your\s+input\b/i,
  /\bclaude\s+needs\s+your\s+permission\b/i,
  /\bwaiting\s+for\s+your\s+input\b/i,
  /\bneeds\s+your\s+permission\b/i,
];

/**
 * The availability this event implies, or null to leave the current status untouched.
 */
export function statusFromActivity(eventType: string, payload?: string): ActivityStatus | null {
  const event = (eventType || '').trim();
  if (!event) return null;

  if (ASKING_EVENTS.has(event)) return 'waiting';

  if (event === 'notification') {
    const text = payload || '';
    return BLOCKED_PATTERNS.some((p) => p.test(text)) ? 'waiting' : null;
  }

  return WORKING_EVENTS.has(event) ? 'working' : null;
}
