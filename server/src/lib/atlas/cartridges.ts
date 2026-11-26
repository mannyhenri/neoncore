/**
 * THE ATLAS CARTRIDGES — every model call CodeAtlas makes goes through here (docs/codeatlas-meaning
 * plan.md D3). A meaning run or an Ask starts ONE dedicated cartridge, sends it prompts and stops it;
 * nothing here ever reuses a cartridge that is doing someone else's work, and nothing calls the
 * Claude API directly.
 *
 *   seam       setAtlasCartridges(c | null): tests install a fake, null restores the real launcher
 *              (the same pattern as setQaRunner / setWorkspaceLauncher)
 *   lifetime   withCartridge(spec, body): start → body(send) → stop, exactly once, in a finally —
 *              whether the body returns, throws or times out (the caller's timer rejects the body)
 *   read-only  the spec lists exactly the read tools and the two atlas submit tools; the real
 *              launcher starts claude with:
 *                --tools Read,Grep,Glob,LS  the ONLY built-in tools it has (nothing that writes)
 *                --restricted               no command-running tools, file tools confined to the
 *                                           repo (cwd), user/project/local settings ignored — so a
 *                                           mapped repo's own .claude hooks never load
 *                --permission-mode dontAsk  anything not allowed is denied, never prompted
 *                --strict-mcp-config        only the NeonCore MCP server below
 *                --allowedTools / --disallowedTools   the two lists here
 *
 *   relay      spawn ── node <relay>/index.js -- <claude args>   (cwd = repo, folder pre-trusted)
 *                │      the relay registers as session "relay-<its pid>" and binds its inbox
 *                ├── poll agents for that session → agent id; wait for the inbox (inbox_pid > 0)
 *                ├── send = sendCommandToAgent(agent id, prompt)
 *                └── stop = SIGTERM (then SIGKILL) the relay and WAIT for its exit, agent offline, MCP config removed
 *              Atlas relays are launched WITHOUT NEONCORE_RELAY_PROTECT, so SIGTERM ends them and their claude.
 *              A relay that exits, never registers or never binds its inbox in time fails the
 *              start and is killed.
 */
import { spawn as spawnChild, type ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import db from '../../db.js';
import { sendCommandToAgent, noChannel } from '../send-command.js';
import { relayEntryPath, relayLaunchEnv } from '../open-directory.js';
import { getServerBaseUrl } from '../server-url.js';
// @ts-expect-error — untyped ESM shared with the agent side (as open-directory.ts imports it).
import { ensureFolderTrusted, withdrawFolderTrust } from '../../../../agent/lib/folder-trust.mjs';
import { REPO_ROOT } from './jobs.js';

export interface AtlasCartridgeSpec { purpose: 'meaning' | 'ask'; mapId: string; repoPath: string; allowedTools: string[] }
export interface AtlasCartridges {
  start(spec: AtlasCartridgeSpec): Promise<string>;
  send(cartridgeId: string, prompt: string): Promise<void>;
  stop(cartridgeId: string): Promise<void>;
}

export const ATLAS_READ_TOOLS = ['Read', 'Grep', 'Glob', 'LS'];
export const ATLAS_SUBMIT_TOOLS = ['mcp__neoncore__neoncore_submit_atlas_meaning', 'mcp__neoncore__neoncore_submit_atlas_answer'];
/**
 * Denied as a second guard — `--tools` already leaves only the read tools. The list names the tools
 * that write, run commands, reach the network, or reach another session or worktree (a live check
 * with Claude Code 2.1.296 showed SendMessage / EnterWorktree as loadable without `--tools`).
 */
export const ATLAS_DENIED_TOOLS = ['Write', 'Edit', 'NotebookEdit', 'Bash', 'WebFetch', 'WebSearch', 'Task', 'SendMessage', 'EnterWorktree', 'ExitWorktree', 'DesignSync'];

export function atlasSpec(purpose: AtlasCartridgeSpec['purpose'], mapId: string, repoPath: string): AtlasCartridgeSpec {
  return { purpose, mapId, repoPath, allowedTools: [...ATLAS_READ_TOOLS, ...ATLAS_SUBMIT_TOOLS] };
}

/** The claude CLI args for an atlas cartridge (flags as Claude Code 2.1.x documents them). */
export function claudeArgs(spec: AtlasCartridgeSpec, mcpConfigFile: string): string[] {
  return [
    '--restricted',
    '--tools', ATLAS_READ_TOOLS.join(','),
    '--permission-mode', 'dontAsk',
    '--strict-mcp-config', '--mcp-config', mcpConfigFile,
    '--allowedTools', ...spec.allowedTools,
    '--disallowedTools', ...ATLAS_DENIED_TOOLS,
  ];
}

/** The NeonCore MCP server alone: from source under tsx, from the build under plain node. */
function mcpConfig(): unknown {
  const fromSource = fileURLToPath(import.meta.url).endsWith('.ts');
  const args = fromSource
    ? ['--import', import.meta.resolve('tsx'), path.join(REPO_ROOT, 'server', 'src', 'mcp-server.ts')]
    : [path.join(REPO_ROOT, 'server', 'dist', 'mcp-server.js')];
  return { mcpServers: { neoncore: { command: process.execPath, args, env: { NEONCORE_URL: getServerBaseUrl(), NEONCORE_AGENT_TYPE: 'claude' } } } };
}

// ── the relay launcher ───────────────────────────────────────────────────────────────────────
interface Spawned { pid?: number; kill(signal?: NodeJS.Signals | number): boolean; once(event: 'exit', fn: () => void): unknown; stdin?: { end(): void } | null }
export interface RelayDeps {
  relayEntry: string;
  spawn(cmd: string, args: string[], options: { cwd: string; env: Record<string, string | undefined> }): Spawned;
  /** The agent the relay with this pid registered as, once it has. */
  findAgent(pid: number): string | null;
  /** Its inbox is up: a prompt sent now is delivered. */
  isReady(agentId: string): boolean;
  /** Pre-trust the folder for this launch; returns the undo (a no-op when it was already trusted). */
  trust(dir: string): () => void;
  send(agentId: string, prompt: string): Promise<void>;
  markOffline(agentId: string): void;
  pollMs: number;
  startTimeoutMs: number;
  killGraceMs: number;
}

const realDeps = (): RelayDeps => ({
  relayEntry: relayEntryPath(),
  spawn: (cmd, args, options) => spawnChild(cmd, args, { cwd: options.cwd, env: options.env, stdio: ['pipe', 'ignore', 'ignore'] }) as ChildProcess,
  findAgent: (pid) => (db.prepare('SELECT id FROM agents WHERE session_id = ? ORDER BY rowid DESC LIMIT 1').get(`relay-${pid}`) as { id: string } | undefined)?.id ?? null,
  isReady: (id) => Number((db.prepare('SELECT inbox_pid FROM agents WHERE id = ?').get(id) as { inbox_pid?: number } | undefined)?.inbox_pid ?? 0) > 0,
  trust: (dir) => (ensureFolderTrusted(dir) ? () => withdrawFolderTrust(dir) : () => {}),
  send: async (id, prompt) => {
    const cmd = sendCommandToAgent(id, prompt, false, undefined, { standard: false });
    if (!cmd) throw new Error('the atlas cartridge no longer exists');
    if (noChannel(cmd)) throw new Error('the atlas cartridge did not receive the prompt');
  },
  markOffline: (id) => { db.prepare("UPDATE agents SET status = 'offline' WHERE id = ?").run(id); },
  pollMs: 250,
  startTimeoutMs: 90_000,
  killGraceMs: 5_000,
});

export function relayLauncher(overrides: Partial<RelayDeps> = {}): AtlasCartridges {
  const deps = { ...realDeps(), ...overrides };
  const live = new Map<string, { child: Spawned; exit: Promise<void>; mcpFile: string; untrust: () => void }>();
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /**
   * End the relay and wait until it HAS exited (review P1): SIGTERM — the unprotected relay then ends
   * its claude child and exits — and SIGKILL after killGraceMs if it is still there. Settles only once
   * the process is gone, or after a second grace period if even SIGKILL is not reported.
   */
  const kill = async (child: Spawned, exit: Promise<void>) => {
    let gone = false;
    void exit.then(() => { gone = true; });
    try { child.stdin?.end(); } catch { /* gone */ }
    try { child.kill('SIGTERM'); } catch { /* gone */ }
    const within = (ms: number) => Promise.race([exit, sleep(ms)]);
    await within(deps.killGraceMs);
    if (gone) return;
    try { child.kill('SIGKILL'); } catch { /* gone */ }
    await within(deps.killGraceMs);
    if (!gone) console.error(`[atlas] cartridge relay ${child.pid ?? '?'} did not report its exit after SIGKILL`);
  };

  return {
    async start(spec) {
      // Trusted for this launch only (review P1): the trust it grants is withdrawn when it ends.
      const untrust = deps.trust(spec.repoPath);
      const mcpFile = path.join(os.tmpdir(), `neoncore-atlas-mcp-${randomUUID()}.json`);
      fs.writeFileSync(mcpFile, JSON.stringify(mcpConfig()), { mode: 0o600 });
      let exited = false;
      let child: Spawned;
      try {
        // NOT protected against SIGTERM (review P1): stop() must be able to end this relay and its claude.
        const env: Record<string, string | undefined> = { ...process.env, ...relayLaunchEnv('claude'), NEONCORE_URL: getServerBaseUrl() };
        delete env.NEONCORE_RELAY_PROTECT;
        child = deps.spawn(process.execPath, [deps.relayEntry, '--', ...claudeArgs(spec, mcpFile)], { cwd: spec.repoPath, env });
      } catch (err) {
        fs.rmSync(mcpFile, { force: true });
        untrust();
        throw new Error(`could not start the atlas cartridge's relay: ${err instanceof Error ? err.message : err}`);
      }
      const exit = new Promise<void>((r) => child.once('exit', () => { exited = true; r(); }));
      const deadline = Date.now() + deps.startTimeoutMs;
      let agentId: string | null = null;
      while (Date.now() < deadline && !exited) {
        agentId ??= child.pid ? deps.findAgent(child.pid) : null;
        if (agentId && deps.isReady(agentId)) { live.set(agentId, { child, exit, mcpFile, untrust }); return agentId; }
        await sleep(deps.pollMs);
      }
      await kill(child, exit);
      fs.rmSync(mcpFile, { force: true });
      untrust();
      if (agentId) deps.markOffline(agentId);
      throw new Error(exited
        ? 'the atlas cartridge\'s relay exited before it could start'
        : `the atlas cartridge did not ${agentId ? 'open its inbox' : 'register'} within ${Math.round(deps.startTimeoutMs / 1000)} s — its start failed`);
    },
    async send(id, prompt) {
      if (!live.has(id)) throw new Error('the atlas cartridge is not running');
      await deps.send(id, prompt);
    },
    async stop(id) {
      const c = live.get(id);
      if (!c) return;
      live.delete(id);
      await kill(c.child, c.exit);
      fs.rmSync(c.mcpFile, { force: true });
      c.untrust();
      deps.markOffline(id);
    },
  };
}

// ── the seam ─────────────────────────────────────────────────────────────────────────────────
let real: AtlasCartridges | null = null;
let current: AtlasCartridges | null = null;
export function setAtlasCartridges(c: AtlasCartridges | null): void { current = c; }
export function atlasCartridges(): AtlasCartridges { return current ?? (real ??= relayLauncher()); }

/**
 * Start a cartridge for `spec`, hand the body a `send`, and stop the cartridge exactly once when the
 * body settles — returned, thrown or rejected by the caller's timeout. A cartridge that failed to
 * start is never stopped (there is none). A failing stop never hides the body's own outcome.
 */
export async function withCartridge<T>(spec: AtlasCartridgeSpec, body: (send: (prompt: string) => Promise<void>) => Promise<T>): Promise<T> {
  const c = atlasCartridges();
  const id = await c.start(spec);
  try {
    return await body((prompt) => c.send(id, prompt));
  } finally {
    try { await c.stop(id); } catch (err) { console.error(`[atlas] stopping cartridge ${id} failed: ${err instanceof Error ? err.message : err}`); }
  }
}
