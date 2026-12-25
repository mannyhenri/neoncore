/**
 * WHAT AN AGENT IS DOING, from the tool it just used — so the work it is drawn at is the work it does.
 *
 * Most calls are shell commands, so a command is read too: `grep`, `cat`, `git log` are reading; `sed -i`, `cp`,
 * `git commit`, a file written with `>` are changing; everything else that is run is running.
 */
import type { Activity } from '../types';
import type { WorkKind } from './anim';

/** Older than this, the last call says nothing about now. */
export const DOING_WINDOW_MS = 3 * 60_000;

const READ_TOOLS = /^(Read|Grep|Glob|LS|NotebookRead|WebFetch|WebSearch|ToolSearch)$/;
const CHANGE_TOOLS = /^(Edit|MultiEdit|Write|NotebookEdit|apply_patch)$/;
const RUN_TOOLS = /^(Bash|BashOutput|Monitor|KillShell|shell|exec_command)$/;
const READ_CMD = /^(grep|rg|egrep|cat|head|tail|less|ls|find|fd|tree|wc|stat|file|sed|awk|diff|cmp|jq|which|pwd|du|ps|sort|uniq|cut)$/;
const CHANGE_CMD = /^(cp|mv|rm|mkdir|touch|tee|patch|chmod|ln|apply_patch)$/;
const GIT_READ = /^(log|diff|show|status|blame|grep|ls-files|rev-parse|branch|remote|describe|cat-file|worktree)$/;

export function commandKind(command: string): WorkKind {
  if (/\bsed\s+(-\w*\s+)*-i|\bperl\s+-\w*i/.test(command) || /<<\s*-?\s*['"]?\w+/.test(command) && /(^|[^0-9&>])>{1,2}\s*[^&\s|]/.test(command)) return 'changing';
  // What the line is about is its first real command: past `cd …`, settings and wrappers.
  for (const part of command.split(/&&|\|\||;|\n/)) {
    const words = part.trim().replace(/^(\w+=("[^"]*"|'[^']*'|\S*)\s+)+/, '').split(/\s+/).filter(Boolean);
    while (/^(sudo|time|nice|env|timeout|command|then|do|else)$/.test(words[0] ?? '') || /^\d+[smh]?$/.test(words[0] ?? '')) words.shift();
    const cmd = (words[0] ?? '').split('/').pop()!;
    if (!cmd || /^(cd|export|set|source|\.|echo|printf|true|for|while|if|sleep|\w+=.*)$/.test(cmd)) continue;
    if (cmd === 'git') { const sub = words.slice(1).filter((w, i, all) => !w.startsWith('-') && all[i - 1] !== '-C' && all[i - 1] !== '-c')[0] ?? ''; return GIT_READ.test(sub) ? 'reading' : 'changing'; }
    if (READ_CMD.test(cmd)) return 'reading';
    if (CHANGE_CMD.test(cmd)) return 'changing';
    return 'running';
  }
  return 'running';
}

export function kindOf(call: Pick<Activity, 'toolName' | 'toolInput'>): WorkKind {
  const tool = call.toolName;
  if (READ_TOOLS.test(tool)) return 'reading';
  if (CHANGE_TOOLS.test(tool)) return 'changing';
  if (RUN_TOOLS.test(tool)) {
    let command = call.toolInput || '';
    try { const v = JSON.parse(command) as { command?: unknown; cmd?: unknown }; const c = v.command ?? v.cmd; command = Array.isArray(c) ? c.join(' ') : typeof c === 'string' ? c : ''; } catch { /* already the command, or cut short */ }
    return commandKind(command);
  }
  return 'other';
}

/** What these agents (one figure) are doing now; null when nothing recent says. */
export function doingNow(calls: readonly Activity[], now: number): WorkKind | null {
  let last: Activity | null = null;
  for (const a of calls) if (a.toolName && (last === null || a.timestamp > last.timestamp)) last = a;
  return last && now - new Date(last.timestamp).getTime() < DOING_WINDOW_MS ? kindOf(last) : null;
}
