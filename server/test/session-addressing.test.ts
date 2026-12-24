import './helpers/isolated-db.ts';
/**
 * THE SESSION IS THE ADDRESS — two sessions of ONE cartridge, and a message for A reaches A.
 *
 * A cartridge is one row per machine + repo + engine. Two Claude Code terminals in one checkout
 * both register into that row, and every delivery path picked "the cartridge": the relay socket
 * that joined last, the inbox pid reported last, the whole agent room, every pending command. A
 * Codex peer in a confer with one Claude session wrote into the other.
 *
 * SET-BASED: the same assertion — "A got it, B did not" — over EVERY road a message can take to
 * a cartridge, with B always the session that registered last and ran a tool last (the one every
 * old rule picked). One row of PATHS per road; a road added later belongs in this table.
 *
 * Nothing here reaches a real cartridge: sockets are recording stubs, and the two inboxes are
 * listeners this test binds at the paths of pids it owns (itself and a child `sleep`).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import type { Server } from 'node:http';
import db from '../src/db.ts';
import * as ws from '../src/ws.ts';
import agentsRouter from '../src/routes/agents.ts';
import commandsRouter from '../src/routes/commands.ts';
import activityRouter from '../src/routes/activity.ts';
import { sendCommandToAgent, whenInboxSettles } from '../src/lib/send-command.ts';
import { startConfer, dispatchMilestone } from '../src/lib/confer-conductor.ts';
import { whenQuiet } from '../src/lib/inflight.ts';
import { inboxPathFor } from '../src/lib/inbox-client.ts';
import { installStubIO, type Emission } from './helpers/stub-io.ts';

const io = installStubIO();
const MACHINE = os.hostname();
let base = '';
let server: Server;
let child: ChildProcess;
const listeners: net.Server[] = [];
const socks: string[] = [];
/** What each inbox pid received, as message text. */
const inboxText = new Map<number, string[]>();

function listen(pid: number): Promise<void> {
  const p = inboxPathFor(pid);
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  try { fs.unlinkSync(p); } catch { /* not there */ }
  inboxText.set(pid, []);
  const srv = net.createServer((sock) => {
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      for (;;) {
        const nl = buf.indexOf('\n');
        if (nl < 0) break;
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        try { const m = JSON.parse(line); if (m.type === 'user') inboxText.get(pid)!.push(String(m.message?.content ?? '')); } catch { /* not ours */ }
      }
    });
    sock.on('error', () => {});
  });
  listeners.push(srv); socks.push(p);
  return new Promise((r) => srv.listen(p, () => r()));
}

let PID_A = 0, PID_B = 0;
before(async () => {
  child = spawn('sleep', ['600'], { stdio: 'ignore' });
  PID_A = process.pid; PID_B = child.pid!;
  await listen(PID_A); await listen(PID_B);
  const app = express(); app.use(express.json({ limit: '2mb' }));
  app.use('/api/agents', agentsRouter); app.use('/api/commands', commandsRouter); app.use('/api/activity', activityRouter);
  base = await new Promise<string>((r) => { server = app.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(server.address() as { port: number }).port}`)); });
});
after(() => {
  server?.close();
  for (const s of listeners) { try { s.close(); } catch { /* closed */ } }
  for (const p of socks) { try { fs.unlinkSync(p); } catch { /* gone */ } }
  try { child.kill('SIGKILL'); } catch { /* gone */ }
});

const post = (url: string, body: Record<string, unknown>) =>
  fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const get = async (url: string) => (await fetch(`${base}${url}`)).json();

// ── Fixtures: one cartridge, two sessions, registered the way the relay and the hooks do it ──

interface Sess { sid: string; relayId: string; relayPid: number; sock: string; pid: number }
interface Pair { agentId: string; repo: string; A: Sess; B: Sess; hook(s: Sess, prompt?: string): Promise<void> }
let seq = 0;

/** What the relay does at start, then what the session's first hook does. Returns the cartridge id. */
async function startSession(repo: string, engine: string, s: Sess, ch: { socket: boolean; inbox: boolean }): Promise<string> {
  const who = { machine: MACHINE, repoPath: repo, repoName: path.basename(repo), agentType: engine };
  // 1. relay registers before it spawns the engine (placeholder session id = its own id)
  const reg = await (await post('/api/agents/register', { ...who, sessionId: s.relayId, relayId: s.relayId })).json() as { id: string };
  // 2. its socket joins, saying which relay it is
  if (ch.socket) {
    io.addPathSocket(s.sock, `ext:${MACHINE}:${repo}:${engine}`);
    (ws as unknown as { bindRelaySocket?: (sock: string, agentId: string, relayId: string) => void }).bindRelaySocket?.(s.sock, reg.id, s.relayId);
  }
  // 3. after the spawn it reports the engine process (and, for Claude, the inbox)
  await post('/api/agents/register', { ...who, relayId: s.relayId, enginePid: s.pid, ...(ch.inbox ? { inboxPid: s.pid, inboxToken: `tok-${s.sid}` } : {}) });
  return reg.id;
}
/** Any hook of that session firing: register with the engine's session id + where it runs. */
async function hookFires(repo: string, engine: string, s: Sess, ch: { inbox: boolean }, prompt?: string): Promise<void> {
  const who = { machine: MACHINE, repoPath: repo, repoName: path.basename(repo), agentType: engine };
  await post('/api/agents/register', {
    ...who, sessionId: s.sid, status: 'working',
    proc: { relayPid: s.relayPid, enginePid: s.pid, ...(ch.inbox ? { inboxPid: s.pid, inboxToken: `tok-${s.sid}` } : {}) },
  });
  if (prompt) await post('/api/activity', { ...who, sessionId: s.sid, eventType: 'user_prompt', toolInput: prompt });
}

/** A Claude cartridge with sessions A and B. B registers last and acts last — the one the old rules pick. */
async function twoSessions(ch: { sockets: boolean; inboxes: boolean; socketA?: boolean }): Promise<Pair> {
  const n = ++seq;
  const repo = `/tmp/nc-sess/repo-${n}`;
  const mk = (tag: string, pid: number, i: number): Sess =>
    ({ sid: `${tag}${n}aaaa-1111-4222-8333-${String(n).padStart(12, '0')}`, relayId: `relay-${90000 + n * 10 + i}`, relayPid: 90000 + n * 10 + i, sock: `sock-${n}-${tag}`, pid });
  const A = mk('aaaa', PID_A, 1), B = mk('bbbb', PID_B, 2);
  const agentId = await startSession(repo, 'claude', A, { socket: ch.socketA ?? ch.sockets, inbox: ch.inboxes });
  await hookFires(repo, 'claude', A, { inbox: ch.inboxes }, `Session A of repo ${n}: refactor the billing export`);
  await startSession(repo, 'claude', B, { socket: ch.sockets, inbox: ch.inboxes });
  await hookFires(repo, 'claude', B, { inbox: ch.inboxes }, `Session B of repo ${n}: fix the login flake`);
  return { agentId, repo, A, B, hook: (s, prompt) => hookFires(repo, 'claude', s, { inbox: ch.inboxes }, prompt) };
}

/** A Codex cartridge in the same repo with one session — the peer. */
async function codexPeer(repo: string): Promise<{ agentId: string; sock: string }> {
  const n = ++seq;
  const s: Sess = { sid: `cccc${n}ccc-1111-4222-8333-000000000000`, relayId: `relay-${80000 + n}`, relayPid: 80000 + n, sock: `sock-${n}-codex`, pid: 0 };
  const who = { machine: MACHINE, repoPath: repo, repoName: path.basename(repo), agentType: 'codex' };
  const reg = await (await post('/api/agents/register', { ...who, sessionId: s.relayId, relayId: s.relayId })).json() as { id: string };
  io.addPathSocket(s.sock, `ext:${MACHINE}:${repo}:codex`);
  (ws as unknown as { bindRelaySocket?: (sock: string, agentId: string, relayId: string) => void }).bindRelaySocket?.(s.sock, reg.id, s.relayId);
  await post('/api/agents/register', { ...who, sessionId: s.sid, status: 'idle', proc: { relayPid: s.relayPid } });
  return { agentId: reg.id, sock: s.sock };
}

// ── Who received it ──

const sentTo = (mark: number, room: string, needle: string): boolean =>
  io.emissions.slice(mark).some((e: Emission) => e.room === room && e.event === 'command_send' && String((e.payload as { text?: string }).text || '').includes(needle));
const inboxGot = (pid: number, needle: string): boolean => (inboxText.get(pid) || []).some((t) => t.includes(needle));
async function settle(): Promise<void> {
  const pending = db.prepare("SELECT id FROM commands WHERE transport = 'inbox-socket' AND status = 'pending'").all() as Array<{ id: string }>;
  await Promise.all(pending.map((c) => whenInboxSettles(c.id)));
  await new Promise((r) => setTimeout(r, 30));
}
/** Did session `s` of the pair receive `needle`, by any road? And did anything go to the whole room? */
async function received(p: Pair, mark: number, needle: string): Promise<{ A: boolean; B: boolean; room: boolean }> {
  await settle();
  return {
    A: sentTo(mark, p.A.sock, needle) || inboxGot(p.A.pid, needle),
    B: sentTo(mark, p.B.sock, needle) || inboxGot(p.B.pid, needle),
    room: sentTo(mark, `agent:${p.agentId}`, needle),
  };
}
let msgN = 0;
const unique = (what: string) => `${what} #${++msgN}-${Date.now()}`;

// ── THE SET: every road a message takes to a cartridge. Each sends ONE message meant for A. ──

interface Road {
  name: string;
  channels: { sockets: boolean; inboxes: boolean; socketA?: boolean };
  /** Send `text` meant for session A of the pair. May do setup first. */
  send(p: Pair, text: string): Promise<void>;
  /** Extra check after the common "A and not B". */
  also?(p: Pair, text: string): Promise<void>;
}

const ROADS: Road[] = [
  {
    name: 'relay socket (a named session, both relays connected)',
    channels: { sockets: true, inboxes: false },
    async send(p, text) { sendCommandToAgent(p.agentId, text, false, undefined, { sessionKey: p.A.sid }); },
  },
  {
    name: 'relay socket, after the OTHER session\'s hook re-elected the "primary" socket',
    channels: { sockets: true, inboxes: false },
    async send(p, text) { await p.hook(p.B); await p.hook(p.B); sendCommandToAgent(p.agentId, text, false, undefined, { sessionKey: p.A.sid }); },
  },
  {
    name: 'addressed inbox (no relay socket connected)',
    channels: { sockets: false, inboxes: true },
    async send(p, text) { sendCommandToAgent(p.agentId, text, false, undefined, { sessionKey: p.A.sid }); },
  },
  {
    name: 'deliverNow (mid-turn, over the inbox, relays connected)',
    channels: { sockets: true, inboxes: true },
    async send(p, text) { sendCommandToAgent(p.agentId, text, false, undefined, { sessionKey: p.A.sid, deliverNow: true }); },
    async also(p, text) { assert.ok(inboxGot(p.A.pid, text), 'deliverNow did not use A\'s inbox'); },
  },
  {
    name: 'pending drain (A\'s relay is reconnecting; B\'s relay drains the cartridge\'s queue)',
    channels: { sockets: true, inboxes: false, socketA: false },
    async send(p, text) { sendCommandToAgent(p.agentId, text, false, undefined, { sessionKey: p.A.sid }); },
    async also(p, text) {
      const has = (rows: Array<{ text: string }>) => rows.some((r) => r.text.includes(text));
      assert.equal(has(await get(`/api/commands/pending/${p.agentId}?relayId=${p.B.relayId}`)), false, 'B\'s relay drained a command addressed to A');
      assert.equal(has(await get(`/api/commands/pending/${p.agentId}`)), false, 'a relay that does not say who it is drained a command addressed to A');
      assert.equal(has(await get(`/api/commands/pending/${p.agentId}?relayId=${p.A.relayId}`)), true, 'A\'s own relay cannot drain its command');
    },
  },
  {
    name: 'POST /api/commands/send with sessionId (the dashboard\'s session picker)',
    channels: { sockets: true, inboxes: false },
    async send(p, text) { const r = await post('/api/commands/send', { agentId: p.agentId, text, includeMemory: false, sessionId: p.A.sid }); assert.equal(r.status, 201, await r.text()); },
  },
  {
    name: 'peer message naming the session (neoncore_message_agent targetSessionId)',
    channels: { sockets: true, inboxes: false },
    async send(p, text) {
      const x = await codexPeer(p.repo);
      const r = await post('/api/commands/send', { agentId: p.agentId, text, includeMemory: false, from: x.agentId, sessionId: p.A.sid });
      assert.equal(r.status, 201, await r.text());
    },
  },
  {
    name: 'peer REPLY with no session named (A wrote to Codex; Codex answers the cartridge)',
    channels: { sockets: true, inboxes: false },
    async send(p, text) {
      const x = await codexPeer(p.repo);
      // A writes first. Its MCP server knows which engine process it belongs to.
      const first = await post('/api/commands/send', { agentId: x.agentId, text: 'Can you review my export change?', includeMemory: false, from: p.agentId, fromEnginePid: p.A.pid });
      assert.equal(first.status, 201, await first.text());
      await p.hook(p.B);   // B is the most recently active session again
      const r = await post('/api/commands/send', { agentId: p.agentId, text, includeMemory: false, from: x.agentId });
      assert.equal(r.status, 201, await r.text());
    },
  },
  {
    name: 'confer turn (the confer pinned session A at launch)',
    channels: { sockets: true, inboxes: false },
    async send(p, text) {
      const x = await codexPeer(p.repo);
      const confer = startConfer({ repoName: path.basename(p.repo), repoPath: p.repo, participantIds: [p.agentId, x.agentId], task: text, participantSessions: { [p.agentId]: p.A.sid } } as Parameters<typeof startConfer>[0]);
      await whenQuiet();
      await p.hook(p.B); await p.hook(p.B);          // B keeps working beside the confer
      await dispatchMilestone(confer.id, 0);          // a later turn of the same confer
      db.prepare("UPDATE confer_sessions SET status = 'cancelled' WHERE id = ?").run(confer.id);
    },
  },
  {
    name: 'peer message inside a confer, no session named (Codex writes to its confer partner)',
    channels: { sockets: true, inboxes: false },
    async send(p, text) {
      const x = await codexPeer(p.repo);
      const confer = startConfer({ repoName: path.basename(p.repo), repoPath: p.repo, participantIds: [p.agentId, x.agentId], task: 'pair on the export', participantSessions: { [p.agentId]: p.A.sid } } as Parameters<typeof startConfer>[0]);
      await whenQuiet();
      await p.hook(p.B);
      const r = await post('/api/commands/send', { agentId: p.agentId, text, includeMemory: false, from: x.agentId });
      assert.equal(r.status, 201, await r.text());
      db.prepare("UPDATE confer_sessions SET status = 'cancelled' WHERE id = ?").run(confer.id);
    },
  },
  {
    name: 'no session named, not a peer (workflow step / dashboard prompt): the session marked primary',
    channels: { sockets: true, inboxes: false },
    async send(p, text) {
      const mark = await post(`/api/agents/${p.agentId}/sessions/${p.A.sid}/primary`, {});
      assert.equal(mark.status, 200, await mark.text());
      await p.hook(p.B); await p.hook(p.B);          // B acting must not take the mark
      sendCommandToAgent(p.agentId, text, false);
    },
  },
];

for (const road of ROADS) {
  test(`a message for session A reaches A and not B — ${road.name}`, async () => {
    const p = await twoSessions(road.channels);
    for (const pid of [PID_A, PID_B]) inboxText.set(pid, []);
    const mark = io.emissions.length;
    const text = unique('for session A');
    await road.send(p, text);
    const got = await received(p, mark, text);
    if (road.channels.socketA !== false) assert.equal(got.A, true, 'session A did not receive its message');
    assert.equal(got.B, false, 'session B received a message meant for session A');
    assert.equal(got.room, false, 'the message was broadcast to every relay of the cartridge');
    await road.also?.(p, text);
  });
}

// ── Several sessions, none named ──

test('a PEER message to a cartridge with several live sessions and none named is refused, with the sessions to choose from', async () => {
  const p = await twoSessions({ sockets: true, inboxes: false });
  const x = await codexPeer(p.repo);
  const mark = io.emissions.length;
  const text = unique('whose is this');
  const r = await post('/api/commands/send', { agentId: p.agentId, text, includeMemory: false, from: x.agentId });
  assert.equal(r.status, 409, 'a peer message with no session named was delivered to a guessed session');
  const body = await r.json() as { error: string; sessions: Array<{ id: string; engineSessionId: string; label: string }> };
  assert.deepEqual(body.sessions.map((s) => s.engineSessionId).sort(), [p.A.sid, p.B.sid].sort());
  assert.ok(body.sessions.every((s) => s.label.startsWith('Session ')), 'a refusal must say what each session is working on');
  const got = await received(p, mark, text);
  assert.deepEqual(got, { A: false, B: false, room: false }, 'a refused message was delivered anyway');
  // Naming one of the listed sessions is then accepted.
  const again = await post('/api/commands/send', { agentId: p.agentId, text, includeMemory: false, from: x.agentId, sessionId: body.sessions.find((s) => s.engineSessionId === p.A.sid)!.id });
  assert.equal(again.status, 201, await again.text());
  assert.deepEqual(await received(p, mark, text), { A: true, B: false, room: false });
});

test('a named session that has ended is not replaced by another one', async () => {
  const p = await twoSessions({ sockets: true, inboxes: false });
  await post('/api/agents/session-end', { machine: MACHINE, repoPath: p.repo, agentType: 'claude', sessionId: p.A.sid, reason: 'logout' });
  await p.hook(p.B);
  const mark = io.emissions.length;
  const text = unique('for the session that left');
  const cmd = sendCommandToAgent(p.agentId, text, false, undefined, { sessionKey: p.A.sid });
  assert.equal(cmd?.transport, 'no-channel');
  assert.equal(cmd?.delivered, false);
  assert.deepEqual(await received(p, mark, text), { A: false, B: false, room: false });
});

// ── The agent list shows the sessions ──

test('the agent list shows each live session of a cartridge with a readable label, and drops one that ended', async () => {
  const p = await twoSessions({ sockets: true, inboxes: true });
  type S = { id: string; engine: string; engineSessionId: string; shortId: string; label: string; startedAt: string; lastSeen: string; primary: boolean; channel: string };
  const mine = async () => ((await get('/api/agents')) as Array<{ id: string; sessions?: S[] }>).find((a) => a.id === p.agentId)!;
  const listed = (await mine()).sessions ?? [];
  assert.equal(listed.length, 2, 'two live sessions, one cartridge row');
  assert.equal(((await get('/api/agents')) as Array<{ id: string }>).filter((a) => a.id === p.agentId).length, 1);
  const a = listed.find((s) => s.engineSessionId === p.A.sid)!, b = listed.find((s) => s.engineSessionId === p.B.sid)!;
  assert.ok(a && b);
  assert.equal(a.engine, 'claude');
  assert.equal(a.shortId, p.A.sid.slice(0, 8));
  assert.match(a.label, /^Session A of repo \d+: refactor the billing export/);
  assert.match(b.label, /^Session B of repo/);
  assert.ok(a.startedAt && a.lastSeen);
  assert.equal(listed.filter((s) => s.primary).length, 1, 'exactly one session is primary');
  assert.ok(!JSON.stringify(listed).includes('tok-'), 'the inbox token must never leave the server');
  assert.deepEqual((await get(`/api/agents/${p.agentId}/sessions`) as S[]).map((s) => s.id).sort(), listed.map((s) => s.id).sort());

  await post('/api/agents/session-end', { machine: MACHINE, repoPath: p.repo, agentType: 'claude', sessionId: p.B.sid, reason: 'logout' });
  await p.hook(p.A);
  assert.deepEqual(((await mine()).sessions ?? []).map((s) => s.engineSessionId), [p.A.sid]);
});

// ── One session: exactly as before ──

test('a cartridge with ONE session is delivered to exactly as before, named or not', async () => {
  const n = ++seq;
  const repo = `/tmp/nc-sess/repo-${n}`;
  const A: Sess = { sid: `aaaa${n}lone-1111-4222-8333-000000000000`, relayId: `relay-${70000 + n}`, relayPid: 70000 + n, sock: `sock-${n}-lone`, pid: 0 };
  const agentId = await startSession(repo, 'claude', A, { socket: true, inbox: false });
  await hookFires(repo, 'claude', A, { inbox: false }, 'the only session');
  const x = await codexPeer(repo);

  const mark = io.emissions.length;
  const plain = sendCommandToAgent(agentId, unique('plain'), false);
  assert.equal(plain?.transport, 'primary-socket');
  assert.equal(plain?.delivered, true);
  const named = sendCommandToAgent(agentId, unique('named'), false, undefined, { sessionKey: A.sid });
  assert.equal(named?.transport, 'primary-socket');
  const peer = await post('/api/commands/send', { agentId, text: unique('peer'), includeMemory: false, from: x.agentId });
  assert.equal(peer.status, 201, await peer.text());
  assert.equal(io.emissions.slice(mark).filter((e) => e.room === A.sock && e.event === 'command_send').length, 3);
  // The reply address of a lone-session sender is the cartridge, as it always was.
  const text = (db.prepare('SELECT text FROM commands WHERE agent_id = ? ORDER BY rowid DESC LIMIT 1').get(agentId) as { text: string }).text;
  assert.match(text, new RegExp(`Reply with neoncore_message_agent targetAgentId: "${x.agentId}"\\.\\]`));
  // And its relay drains everything, whether or not it says who it is.
  db.prepare("INSERT INTO commands (id, agent_id, text, source, status, created_at) VALUES ('lone-pending', ?, 'queued earlier', 'dashboard', 'pending', ?)").run(agentId, new Date().toISOString());
  assert.ok((await get(`/api/commands/pending/${agentId}`) as Array<{ id: string }>).some((c) => c.id === 'lone-pending'));
  assert.ok((await get(`/api/commands/pending/${agentId}?relayId=${A.relayId}`) as Array<{ id: string }>).some((c) => c.id === 'lone-pending'));
});

test('a session that started before session records existed (no record at all) still receives messages', async () => {
  const id = 'pre-change-cartridge';
  db.prepare(`INSERT INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, session_id, agent_type)
              VALUES (?, 'old', ?, '/tmp/nc-sess/old', 'old', 'idle', ?, 'old-session', 'codex')`).run(id, MACHINE, new Date().toISOString());
  io.connect(id);
  const mark = io.emissions.length;
  const cmd = sendCommandToAgent(id, unique('to the old one'), false);
  assert.equal(cmd?.transport, 'agent-room');
  assert.equal(cmd?.delivered, true);
  assert.equal(io.emissions.slice(mark).filter((e) => e.room === `agent:${id}` && e.event === 'command_send').length, 1);
});

test('an engine running INSIDE a session, or a hook that cannot say where it runs, does not become a second session', async () => {
  const n = ++seq;
  const repo = `/tmp/nc-sess/repo-${n}`;
  const A: Sess = { sid: `aaaa${n}nest-1111-4222-8333-000000000000`, relayId: `relay-${60000 + n}`, relayPid: 60000 + n, sock: `sock-${n}-nest`, pid: 0 };
  const agentId = await startSession(repo, 'claude', A, { socket: true, inbox: false });
  await hookFires(repo, 'claude', A, { inbox: false }, 'the only real session');
  const who = { machine: MACHINE, repoPath: repo, repoName: path.basename(repo), agentType: 'claude' };
  // A `claude -p` a tool started inside the session: its hooks say so.
  await post('/api/agents/register', { ...who, sessionId: `nested-${n}`, status: 'working', proc: { nested: true } });
  // A headless run in the repo: an engine session id and nothing about its process.
  await post('/api/agents/register', { ...who, sessionId: `headless-${n}`, status: 'working' });
  const sessions = await get(`/api/agents/${agentId}/sessions`) as Array<{ engineSessionId: string }>;
  assert.deepEqual(sessions.map((s) => s.engineSessionId), [A.sid]);
  const mark = io.emissions.length;
  const cmd = sendCommandToAgent(agentId, unique('still the lone road'), false);
  assert.equal(cmd?.delivered, true);
  assert.equal(io.emissions.slice(mark).filter((e) => e.room === A.sock && e.event === 'command_send').length, 1);
});
