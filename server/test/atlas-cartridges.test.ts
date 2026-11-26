/**
 * The atlas cartridges (docs/codeatlas-meaning/plan.md D3) — every meaning run and every Ask goes
 * through setAtlasCartridges: start ONE dedicated cartridge, send it prompts, stop it.
 *   exit paths   withCartridge stops the cartridge exactly once whatever the body does — returns,
 *                throws, fails to send, or the stop itself fails — and never stops one that did not
 *                start (start failed)
 *   read-only    the spec lists exactly the read tools and the two atlas submit tools; the claude
 *                args are --restricted, dontAsk, a strict NeonCore-only MCP config, that allow-list
 *                and a deny-list of every tool that writes, runs commands or reaches the network
 *   launcher     the relay is spawned in the repo with those args after `--` and the folder trusted;
 *                it is the cartridge once its relay registered and its inbox is up; a relay that
 *                dies or never registers fails the start and is killed; stop kills it, marks the
 *                agent offline and removes the MCP config — twice is harmless
 *   real child   a real spawned process is gone after stop
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ATLAS_READ_TOOLS, ATLAS_SUBMIT_TOOLS, ATLAS_DENIED_TOOLS, atlasCartridges, atlasSpec, claudeArgs, relayLauncher,
  setAtlasCartridges, withCartridge, type AtlasCartridges,
} from '../src/lib/atlas/cartridges.ts';

function recorder(opts: { failStart?: boolean; failSend?: boolean; failStop?: boolean } = {}) {
  const log: string[] = [];
  const c: AtlasCartridges = {
    async start(spec) { log.push(`start ${spec.purpose}`); if (opts.failStart) throw new Error('no cartridge'); return 'c1'; },
    async send(id, prompt) { log.push(`send ${id} ${prompt}`); if (opts.failSend) throw new Error('not delivered'); },
    async stop(id) { log.push(`stop ${id}`); if (opts.failStop) throw new Error('stop failed'); },
  };
  return { c, log };
}
const spec = atlasSpec('meaning', 'map-1', '/repos/r');

test('withCartridge stops exactly once on every exit, and never one that did not start', async () => {
  const cases: { name: string; opts?: Parameters<typeof recorder>[0]; body: (send: (p: string) => Promise<void>) => Promise<string>; result?: string; error?: RegExp; log: string[] }[] = [
    { name: 'returns', body: async (send) => { await send('p1'); return 'ok'; }, result: 'ok', log: ['start meaning', 'send c1 p1', 'stop c1'] },
    { name: 'throws', body: async (send) => { await send('p1'); throw new Error('boom'); }, error: /boom/, log: ['start meaning', 'send c1 p1', 'stop c1'] },
    { name: 'send fails', opts: { failSend: true }, body: async (send) => { await send('p1'); return 'never'; }, error: /not delivered/, log: ['start meaning', 'send c1 p1', 'stop c1'] },
    { name: 'stop fails after a result', opts: { failStop: true }, body: async () => 'kept', result: 'kept', log: ['start meaning', 'stop c1'] },
    { name: 'stop fails after an error', opts: { failStop: true }, body: async () => { throw new Error('first'); }, error: /first/, log: ['start meaning', 'stop c1'] },
    { name: 'start fails', opts: { failStart: true }, body: async () => 'never', error: /no cartridge/, log: ['start meaning'] },
  ];
  for (const k of cases) {
    const { c, log } = recorder(k.opts);
    setAtlasCartridges(c);
    try {
      const r = await withCartridge(spec, k.body);
      assert.equal(k.error, undefined, `${k.name}: resolved but should have failed`);
      assert.equal(r, k.result, k.name);
    } catch (err) {
      assert.ok(k.error, `${k.name}: ${err}`);
      assert.match(String(err), k.error, k.name);
    }
    assert.deepEqual(log, k.log, k.name);
  }
  setAtlasCartridges(null);
  assert.notEqual(atlasCartridges(), null);
});

test('the spec and the claude args are read-only', () => {
  assert.deepEqual(ATLAS_READ_TOOLS, ['Read', 'Grep', 'Glob', 'LS']);
  assert.deepEqual(ATLAS_SUBMIT_TOOLS, ['mcp__neoncore__neoncore_submit_atlas_meaning', 'mcp__neoncore__neoncore_submit_atlas_answer']);
  for (const purpose of ['meaning', 'ask'] as const) {
    const s = atlasSpec(purpose, 'map-1', '/repos/r');
    assert.deepEqual(s, { purpose, mapId: 'map-1', repoPath: '/repos/r', allowedTools: [...ATLAS_READ_TOOLS, ...ATLAS_SUBMIT_TOOLS] });
    const args = claudeArgs(s, '/tmp/mcp.json');
    const after = (flag: string) => { const i = args.indexOf(flag); assert.ok(i >= 0, `${flag} missing`); const out: string[] = []; for (let j = i + 1; j < args.length && !args[j].startsWith('--'); j++) out.push(args[j]); return out; };
    assert.ok(args.includes('--restricted'));
    assert.deepEqual(after('--tools'), ['Read,Grep,Glob,LS']);
    assert.deepEqual(after('--permission-mode'), ['dontAsk']);
    assert.ok(args.includes('--strict-mcp-config'));
    assert.deepEqual(after('--mcp-config'), ['/tmp/mcp.json']);
    assert.deepEqual(after('--allowedTools'), s.allowedTools);
    for (const t of ['Write', 'Edit', 'NotebookEdit', 'Bash', 'WebFetch', 'WebSearch', 'SendMessage', 'EnterWorktree']) assert.ok(after('--disallowedTools').includes(t), `${t} not denied`);
    assert.deepEqual(after('--disallowedTools'), ATLAS_DENIED_TOOLS);
    assert.equal(args.some((a) => /dangerously|bypassPermissions/.test(a)), false);
  }
});

/** A stand-in child process. `ignoresTerm`: like the real relay under NEONCORE_RELAY_PROTECT, only SIGKILL ends it. */
class FakeChild extends EventEmitter {
  pid = 4242; killed: string[] = []; stdin = { end() {} }; ignoresTerm = false; exited = false;
  kill(sig = 'SIGTERM') {
    this.killed.push(sig);
    if (sig === 'SIGKILL' || !this.ignoresTerm) setTimeout(() => { if (!this.exited) { this.exited = true; this.emit('exit', null, sig); } }, 1);
    return true;
  }
}

function launcherWith(o: { agentAfter?: number; ready?: boolean; dies?: boolean; spawnThrows?: boolean; startTimeoutMs?: number } = {}) {
  const child = new FakeChild();
  const calls: { spawn?: { cmd: string; args: string[]; cwd: string; env: Record<string, string | undefined> }; trusted: string[]; restored: string[]; offline: string[]; sent: [string, string][] } = { trusted: [], restored: [], offline: [], sent: [] };
  let polls = 0;
  const l = relayLauncher({
    relayEntry: '/neoncore/agent/relay/index.js',
    spawn: (cmd, args, options) => { calls.spawn = { cmd, args, cwd: options.cwd, env: options.env }; if (o.spawnThrows) throw new Error('spawn EACCES'); if (o.dies) setTimeout(() => child.emit('exit', 1), 5); return child; },
    findAgent: (pid) => (pid === child.pid && ++polls >= (o.agentAfter ?? 1) ? 'agent-9' : null),
    isReady: () => o.ready ?? true,
    trust: (dir) => { calls.trusted.push(dir); return () => { calls.restored.push(dir); }; },
    send: async (id, prompt) => { calls.sent.push([id, prompt]); },
    markOffline: (id) => { calls.offline.push(id); },
    pollMs: 1,
    startTimeoutMs: o.startTimeoutMs ?? 2000,
    killGraceMs: 1,
  });
  return { l, child, calls };
}

test('the relay launcher: spawn, register, send, stop', async () => {
  const { l, child, calls } = launcherWith({ agentAfter: 3 });
  const s = atlasSpec('ask', 'map-1', '/repos/r');
  const id = await l.start(s);
  assert.equal(id, 'agent-9');
  assert.deepEqual(calls.trusted, ['/repos/r']);
  assert.equal(calls.spawn!.cmd, process.execPath);
  assert.equal(calls.spawn!.args[0], '/neoncore/agent/relay/index.js');
  assert.equal(calls.spawn!.args[1], '--');
  const mcp = calls.spawn!.args[calls.spawn!.args.indexOf('--mcp-config') + 1];
  assert.deepEqual(calls.spawn!.args.slice(2), claudeArgs(s, mcp));
  assert.equal(calls.spawn!.cwd, '/repos/r');
  assert.equal(calls.spawn!.env.NEONCORE_AGENT_TYPE, 'claude');
  const config = JSON.parse(fs.readFileSync(mcp, 'utf8'));
  assert.deepEqual(Object.keys(config.mcpServers), ['neoncore']);

  await l.send(id, 'hello');
  assert.deepEqual(calls.sent, [['agent-9', 'hello']]);
  await l.stop(id);
  await l.stop(id);
  assert.deepEqual(child.killed.slice(0, 1), ['SIGTERM']);
  assert.deepEqual(calls.offline, ['agent-9']);
  assert.equal(fs.existsSync(mcp), false, 'the MCP config was left behind');
});

test('a relay that dies, never registers or never gets an inbox fails the start and is killed', async () => {
  for (const [name, o] of [['dies', { dies: true, agentAfter: 1e9 }], ['never registers', { agentAfter: 1e9, startTimeoutMs: 30 }], ['no inbox', { ready: false, startTimeoutMs: 30 }]] as const) {
    const { l, child, calls } = launcherWith(o);
    await assert.rejects(l.start(spec), /relay|register|start/i, name);
    assert.ok(child.killed.length >= 1 || name === 'dies', `${name}: the relay was not killed`);
    const mcp = calls.spawn!.args[calls.spawn!.args.indexOf('--mcp-config') + 1];
    assert.equal(fs.existsSync(mcp), false, `${name}: the MCP config was left behind`);
  }
});

test('a real spawned relay process is gone after stop', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-cart-'));
  const fakeRelay = path.join(dir, 'relay.mjs');
  fs.writeFileSync(fakeRelay, 'process.stdin.resume(); setInterval(() => {}, 1000);\n');
  let pid = 0;
  const l = relayLauncher({
    relayEntry: fakeRelay,
    spawn: (cmd, args, options) => { const c = spawn(cmd, args, { cwd: options.cwd, env: options.env, stdio: ['pipe', 'ignore', 'ignore'] }); pid = c.pid!; return c; },
    findAgent: (p) => (p === pid ? 'agent-real' : null),
    isReady: () => true, trust: () => () => {}, send: async () => {}, markOffline: () => {},
    pollMs: 5, startTimeoutMs: 5000, killGraceMs: 200,
  });
  const id = await l.start(atlasSpec('meaning', 'm', dir));
  assert.ok(pid > 0);
  assert.doesNotThrow(() => process.kill(pid, 0), 'the relay is not running');
  await l.stop(id);
  await new Promise((r) => setTimeout(r, 300));
  assert.throws(() => process.kill(pid, 0), 'the relay is still running after stop');
});


test('review P1: stop() returns only once the relay has exited — SIGTERM, then SIGKILL — and atlas relays are not SIGTERM-protected', async () => {
  for (const ignoresTerm of [false, true]) {
    const { l, child, calls } = launcherWith({});
    child.ignoresTerm = ignoresTerm;
    const id = await l.start(atlasSpec('meaning', 'm', '/repos/r'));
    assert.notEqual(calls.spawn!.env.NEONCORE_RELAY_PROTECT, '1', 'an atlas relay must obey SIGTERM');
    await l.stop(id);
    assert.equal(child.exited, true, `ignoresTerm=${ignoresTerm}: stop() returned while the relay was alive`);
    assert.deepEqual(child.killed, ignoresTerm ? ['SIGTERM', 'SIGKILL'] : ['SIGTERM']);
  }
});

test('review P1: a real relay that ignores SIGTERM is gone when stop() returns', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-cart-stubborn-'));
  const relay = path.join(dir, 'relay.mjs');
  fs.writeFileSync(relay, "process.on('SIGTERM', () => {}); process.stdin.resume(); setInterval(() => {}, 1000);\n");
  let pid = 0;
  const l = relayLauncher({
    relayEntry: relay,
    spawn: (cmd, args, options) => { const c = spawn(cmd, args, { cwd: options.cwd, env: options.env, stdio: ['pipe', 'ignore', 'ignore'] }); pid = c.pid!; return c; },
    findAgent: (p) => (p === pid ? 'agent-stubborn' : null),
    isReady: () => true, trust: () => () => {}, send: async () => {}, markOffline: () => {},
    pollMs: 5, startTimeoutMs: 5000, killGraceMs: 150,
  });
  const id = await l.start(atlasSpec('meaning', 'm', dir));
  await new Promise((r) => setTimeout(r, 100)); // let it install its SIGTERM handler
  await l.stop(id);
  assert.throws(() => process.kill(pid, 0), 'the relay outlived stop()');
});


test('review P1: an atlas launch never leaves a folder trusted that was not trusted before', async () => {
  // @ts-expect-error — untyped ESM shared with the agent side.
  const { ensureFolderTrusted, withdrawFolderTrust } = await import('../../agent/lib/folder-trust.mjs');
  const repo = '/repos/third-party-clone';
  const trusted = (file: string) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')).projects?.[repo]?.hasTrustDialogAccepted === true; } catch { return false; } };
  const starts: [string, unknown][] = [
    ['no claude.json', undefined],
    ['no entry for the repo', { projects: { '/other': { hasTrustDialogAccepted: true } }, keep: 1 }],
    ['entry not trusted', { projects: { [repo]: { hasTrustDialogAccepted: false, history: ['x'] } } }],
    ['already trusted', { projects: { [repo]: { hasTrustDialogAccepted: true, history: ['y'] } } }],
  ];
  for (const [name, start] of starts) {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'trust-')), 'claude.json');
    if (start !== undefined) fs.writeFileSync(file, JSON.stringify(start));
    const before = trusted(file);
    const granted = ensureFolderTrusted(repo, file);
    assert.equal(trusted(file), true, `${name}: not trusted during the launch`);
    assert.equal(granted, !before, `${name}: granted`);
    if (granted) withdrawFolderTrust(repo, file);
    assert.equal(trusted(file), before, `${name}: trust after the stop differs from before`);
    if (start && typeof start === 'object') {
      const after = JSON.parse(fs.readFileSync(file, 'utf8'));
      if ((start as { keep?: number }).keep) assert.equal(after.keep, 1, `${name}: other keys lost`);
      if ((start as { projects: Record<string, { history?: string[] }> }).projects[repo]?.history) assert.ok(Array.isArray(after.projects[repo].history), `${name}: the project's own state was lost`);
    }
  }
});

test('review P1: the launcher withdraws the trust it granted, on stop and on a failed start', async () => {
  const { l, calls } = launcherWith({});
  const id = await l.start(atlasSpec('ask', 'm', '/repos/r'));
  assert.deepEqual(calls.restored, []);
  await l.stop(id);
  assert.deepEqual(calls.restored, ['/repos/r'], 'stop did not withdraw the trust');
  const failed = launcherWith({ agentAfter: 1e9, startTimeoutMs: 20 });
  await assert.rejects(failed.l.start(atlasSpec('meaning', 'm', '/repos/f')));
  assert.deepEqual(failed.calls.restored, ['/repos/f'], 'a failed start did not withdraw the trust');
});


test('review P1 (gate): the trust a launch granted is withdrawn exactly once on EVERY way the launch ends', async () => {
  const exits: [string, Parameters<typeof launcherWith>[0], boolean][] = [
    ['spawn throws', { spawnThrows: true }, false],
    ['the relay exits before registering', { dies: true, agentAfter: 1e9 }, false],
    ['it never registers', { agentAfter: 1e9, startTimeoutMs: 20 }, false],
    ['it never opens its inbox', { ready: false, startTimeoutMs: 20 }, false],
    ['it starts and is stopped', {}, true],
  ];
  for (const [name, o, starts] of exits) {
    const { l, calls } = launcherWith(o);
    const dir = `/repos/${name.replace(/\W+/g, '-')}`;
    if (starts) {
      const id = await l.start(atlasSpec('meaning', 'm', dir));
      assert.deepEqual(calls.restored, [], `${name}: trust withdrawn while running`);
      await l.stop(id);
      await l.stop(id);
    } else {
      await assert.rejects(l.start(atlasSpec('meaning', 'm', dir)), undefined, name);
    }
    assert.deepEqual(calls.trusted, [dir], `${name}: trusted`);
    assert.deepEqual(calls.restored, [dir], `${name}: the trust it granted was not withdrawn exactly once`);
  }
});
