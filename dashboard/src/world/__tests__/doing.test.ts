/** What an agent is doing, from its last call — over the calls agents really make. */
import { describe, expect, it } from 'vitest';
import { commandKind, doingNow, kindOf, DOING_WINDOW_MS } from '../doing';
import { WORK_KINDS, WORK_LOOK } from '../anim';
import { WORK_CYCLES } from '../props';
import type { Activity } from '../../types';

const COMMANDS = {
  reading: ['grep -rn foo src', 'cd /a/b && rg foo | head', 'cat x.ts', 'ls -la', "sed -n '1,20p' x.ts", 'find . -name x', 'git log --oneline -5', 'git -C /a/b diff --stat', 'git --no-pager show HEAD', 'cd /x; git status', 'FOO=1 grep a b', 'timeout 20 tail -f log', 'jq .a x.json', '/usr/bin/grep x y', 'echo "--- a"; cat b', 'grep "a > b" x.ts', 'git worktree list'],
  changing: ['sed -i s/a/b/ x', "sed -i '' 's/a/b/' x", 'cp a b', 'mkdir -p x && cp a x', "cat > x.ts <<'EOF'\nhello\nEOF", 'git commit -m "x"', 'git add -A && git commit', 'cd /a && git checkout main', 'mv a b', 'touch x', "perl -pi -e 's/a/b/' x"],
  running: ['npm test', 'npx vitest run x', 'npx tsc -b 2>&1 | head', 'node x.mjs', "python3 - <<'E'\nprint(1)\nE", 'curl -s localhost:1', 'cd /x && npm run build', 'sqlite3 a.db "select 1"', 'pytest -q', './run.sh', 'sleep 5', ''],
} as const;
const call = (toolName: string, toolInput: unknown, timestamp = new Date().toISOString()) => ({ id: 'x', agentId: 'a', toolName, toolInput: typeof toolInput === 'string' ? toolInput : JSON.stringify(toolInput), timestamp }) as unknown as Activity;

describe('what an agent is doing', () => {
  it('every command is read for what it does', () => {
    const wrong = Object.entries(COMMANDS).flatMap(([want, all]) => all.filter((c) => commandKind(c) !== want).map((c) => `${c} → ${commandKind(c)}, not ${want}`));
    expect(wrong).toEqual([]);
  });

  it('every kind of tool, in the shapes both engines send', () => {
    const want: [string, unknown, string][] = [
      ['Read', {}, 'reading'], ['Grep', {}, 'reading'], ['WebSearch', {}, 'reading'], ['Edit', {}, 'changing'], ['Write', {}, 'changing'], ['apply_patch', '', 'changing'],
      ['Bash', { command: 'grep x y' }, 'reading'], ['shell', { command: ['git', 'commit'] }, 'changing'], ['exec_command', { cmd: 'npm test' }, 'running'], ['Bash', '{"command":"cut sh', 'running'],
      ['Task', {}, 'other'], ['mcp__claude-in-chrome__computer', {}, 'other'], ['TodoWrite', {}, 'other'],
    ];
    expect(want.filter(([t, i, k]) => kindOf(call(t, i)) !== k)).toEqual([]);
  });

  it('is the LAST call, and only while it is recent; every kind has its own look', () => {
    const now = Date.now(); const at = (ms: number) => new Date(now - ms).toISOString();
    expect(doingNow([call('Edit', {}, at(1000)), call('Read', {}, at(5000))], now)).toBe('changing');
    expect(doingNow([call('Edit', {}, at(DOING_WINDOW_MS + 1))], now)).toBeNull();
    expect(doingNow([], now)).toBeNull();
    expect(WORK_KINDS.map((k) => WORK_LOOK[k]).sort()).toEqual([...WORK_CYCLES].sort());
  });
});
