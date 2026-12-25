import './helpers/isolated-db.ts';
/**
 * EVERY TERMINAL IS ITS OWN AGENT (lib/session-agents.ts).
 *
 * REQUESTED: two Claude terminals and one Codex in gridlight-work showed as one Claude and one Codex,
 * so the two Claude terminals could never be given different work. Now: three agents, each one
 * assignable, each one reached at exactly its terminal.
 *
 * The cartridge and its terminals are registered the way the relay and the hooks do it (as in
 * session-addressing.test.ts); sockets are recording stubs.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import db from '../src/db.ts';
import * as ws from '../src/ws.ts';
import agentsRouter from '../src/routes/agents.ts';
import commandsRouter from '../src/routes/commands.ts';
import permissionsRouter from '../src/routes/permissions.ts';
import { sendCommandToAgent } from '../src/lib/send-command.ts';
import { startConfer } from '../src/lib/confer-conductor.ts';
import { whenQuiet } from '../src/lib/inflight.ts';
import { seatIdFor } from '../src/lib/session-agents.ts';
import { installStubIO, type Emission } from './helpers/stub-io.ts';

const io = installStubIO();
const MACHINE = os.hostname();
let base = '';
let server: Server;

before(async () => {
  const app = express(); app.use(express.json());
  app.use('/api/agents', agentsRouter); app.use('/api/commands', commandsRouter); app.use('/api/permissions', permissionsRouter);
  base = await new Promise<string>((r) => { server = app.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(server.address() as { port: number }).port}`)); });
});
after(() => server?.close());

const post = (url: string, body: Record<string, unknown>) =>
  fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
interface ListedAgent { id: string; name: string; agentType: string; status: string; pendingQuestion: string; parentAgentId: string; seatSession: string; sessions: { id: string }[] }
const agents = async (): Promise<ListedAgent[]> => (await fetch(`${base}/api/agents`)).json() as Promise<ListedAgent[]>;

interface Term { sid: string; relayId: string; relayPid: number; sock: string }
let n = 0;
const bind = ws as unknown as { bindRelaySocket?: (sock: string, agentId: string, relayId: string) => void };

/** A terminal starting in the repo: the relay registers, its socket joins, its first hook fires. */
async function terminal(repo: string, engine: 'claude' | 'codex'): Promise<{ agentId: string; t: Term }> {
  const i = ++n;
  const t: Term = { sid: `${String(i).padStart(8, '0')}-1111-4222-8333-000000000000`, relayId: `relay-${70000 + i}`, relayPid: 70000 + i, sock: `sock-term-${i}` };
  const who = { machine: MACHINE, repoPath: repo, repoName: path.basename(repo), agentType: engine };
  const reg = await (await post('/api/agents/register', { ...who, sessionId: t.relayId, relayId: t.relayId })).json() as { id: string };
  io.addPathSocket(t.sock, `ext:${MACHINE}:${repo}:${engine}`);
  bind.bindRelaySocket?.(t.sock, reg.id, t.relayId);
  await post('/api/agents/register', { ...who, sessionId: t.sid, status: 'idle', proc: { relayPid: t.relayPid } });
  return { agentId: reg.id, t };
}
const hook = (repo: string, t: Term, body: Record<string, unknown>) =>
  post('/api/agents/register', { machine: MACHINE, repoPath: repo, repoName: path.basename(repo), agentType: 'claude', sessionId: t.sid, proc: { relayPid: t.relayPid }, ...body });

const sentTo = (mark: number, sock: string, needle: string) =>
  io.emissions.slice(mark).some((e: Emission) => e.room === sock && e.event === 'command_send' && String((e.payload as { text?: string }).text || '').includes(needle));

async function gridlightWork() {
  const repo = `/tmp/nc-seats/gridlight-work-${++n}`;
  const one = await terminal(repo, 'claude');
  const two = await terminal(repo, 'claude');
  const codex = await terminal(repo, 'codex');
  assert.equal(one.agentId, two.agentId, 'two Claude terminals are one cartridge underneath');
  return { repo, claude: one.agentId, A: one.t, B: two.t, codex: codex.agentId };
}

test('two Claude terminals and one Codex → three agents to assign: terminal 1, terminal 2 and the Codex', async () => {
  const g = await gridlightWork();
  const list = await agents();
  const seats = list.filter((a) => a.parentAgentId === g.claude);
  assert.deepEqual(seats.map((s) => s.id).sort(), [seatIdFor(g.claude, seats[0].seatSession), seatIdFor(g.claude, seats[1].seatSession)].sort());
  assert.equal(seats.length, 2, 'each Claude terminal has its own agent');
  assert.deepEqual(seats.map((s) => s.name.replace(/^.*· /, '')).sort(), ['terminal 1', 'terminal 2']);
  assert.ok(seats.every((s) => s.agentType === 'claude'));
  assert.equal(new Set(seats.map((s) => s.seatSession)).size, 2, 'the two agents are two different terminals');
  assert.equal(list.filter((a) => a.parentAgentId === g.codex).length, 0, 'one Codex terminal stays one agent');
  // What the map draws: the seats instead of their cartridge, plus the Codex.
  const onMap = list.filter((a) => a.id !== g.claude && (a.parentAgentId === g.claude || a.id === g.codex));
  assert.equal(onMap.length, 3);
});

test("each terminal's agent is reached at exactly that terminal", async () => {
  const g = await gridlightWork();
  const seats = (await agents()).filter((a) => a.parentAgentId === g.claude);
  const seatOf = (t: Term) => {
    const s = db.prepare('SELECT id FROM cartridge_sessions WHERE agent_id = ? AND relay_id = ?').get(g.claude, t.relayId) as { id: string };
    return seats.find((x) => x.seatSession === s.id)!.id;
  };
  let mark = io.emissions.length;
  assert.ok(sendCommandToAgent(seatOf(g.A), 'task for terminal A: export invoices'));
  await whenQuiet();
  assert.ok(sentTo(mark, g.A.sock, 'terminal A'), 'terminal A did not get its task');
  assert.ok(!sentTo(mark, g.B.sock, 'terminal A'), 'terminal B got terminal A\'s task');

  mark = io.emissions.length;
  assert.ok(sendCommandToAgent(seatOf(g.B), 'task for terminal B: fix the login flake'));
  await whenQuiet();
  assert.ok(sentTo(mark, g.B.sock, 'terminal B'));
  assert.ok(!sentTo(mark, g.A.sock, 'terminal B'));
});

test("a terminal's hook sets its own agent's status and question, not the other terminal's", async () => {
  const g = await gridlightWork();
  await hook(g.repo, g.A, { status: 'waiting', pendingQuestion: 'Merge the export branch?' });
  await hook(g.repo, g.B, { status: 'working' });
  const sessionOf = (t: Term) => (db.prepare('SELECT id FROM cartridge_sessions WHERE agent_id = ? AND relay_id = ?').get(g.claude, t.relayId) as { id: string }).id;
  const seats = (await agents()).filter((a) => a.parentAgentId === g.claude);
  const a = seats.find((s) => s.seatSession === sessionOf(g.A))!;
  const b = seats.find((s) => s.seatSession === sessionOf(g.B))!;
  assert.equal(a.status, 'waiting');
  assert.equal(a.pendingQuestion, 'Merge the export branch?');
  assert.equal(b.status, 'working');
  assert.equal(b.pendingQuestion, '');
});

test('a hook never registers into a terminal\'s agent: the cartridge stays the agent of the repo', async () => {
  const g = await gridlightWork();
  const r = await (await hook(g.repo, g.A, { status: 'working' })).json() as { id: string };
  assert.equal(r.id, g.claude);
});

test('two terminals of one cartridge can be the two sides of a Confer, each turn at its own terminal', async () => {
  const g = await gridlightWork();
  const seats = (await agents()).filter((a) => a.parentAgentId === g.claude);
  const mark = io.emissions.length;
  const confer = startConfer({ repoName: path.basename(g.repo), repoPath: g.repo, participantIds: seats.map((s) => s.id), task: 'pair on the export' } as Parameters<typeof startConfer>[0]);
  await whenQuiet();
  const confers = io.emissions.slice(mark).filter((e) => e.event === 'command_send');
  assert.ok(confers.some((e) => e.room === g.A.sock), 'terminal A was not given its confer turn');
  assert.ok(confers.some((e) => e.room === g.B.sock), 'terminal B was not given its confer turn');
  db.prepare("UPDATE confer_sessions SET status = 'cancelled' WHERE id = ?").run(confer.id);
});

test('when one terminal closes, its agent goes, and so does the other once only one terminal is left', async () => {
  const g = await gridlightWork();
  assert.equal((await agents()).filter((a) => a.parentAgentId === g.claude).length, 2);
  await post('/api/agents/session-end', { machine: MACHINE, repoPath: g.repo, agentType: 'claude', sessionId: g.B.sid, reason: 'exit', proc: { relayPid: g.B.relayPid } });
  assert.equal((await agents()).filter((a) => a.parentAgentId === g.claude).length, 0, 'a lone terminal is the cartridge itself');
  assert.ok((await agents()).some((a) => a.id === g.claude), 'the cartridge stays');
});

test("in a Confer of terminal 1 and the Codex, the Codex writing to the Claude cartridge as a whole reaches terminal 1", async () => {
  // What happened live: the Codex replied to "gridlight-work (claude)", not to the terminal, and was
  // refused — "That cartridge has 2 live sessions" — though only one of them is in its confer.
  const g = await gridlightWork();
  const seats = (await agents()).filter((a) => a.parentAgentId === g.claude);
  const sessionOf = (t: Term) => (db.prepare('SELECT id FROM cartridge_sessions WHERE agent_id = ? AND relay_id = ?').get(g.claude, t.relayId) as { id: string }).id;
  const seatA = seats.find((s) => s.seatSession === sessionOf(g.A))!;
  const confer = startConfer({ repoName: path.basename(g.repo), repoPath: g.repo, participantIds: [seatA.id, g.codex], task: 'split T2 to T4' } as Parameters<typeof startConfer>[0]);
  await whenQuiet();
  const mark = io.emissions.length;
  const r = await post('/api/commands/send', { agentId: g.claude, text: 'Agreed. You drive the first draft of T2.', includeMemory: false, from: g.codex });
  assert.equal(r.status, 201, await r.text());
  await whenQuiet();
  assert.ok(sentTo(mark, g.A.sock, 'You drive the first draft'), "terminal 1 did not get the Codex's reply");
  assert.ok(!sentTo(mark, g.B.sock, 'You drive the first draft'), 'terminal 2, not in the confer, got it');
  db.prepare("UPDATE confer_sessions SET status = 'cancelled' WHERE id = ?").run(confer.id);
});

test("a terminal's question is filed under that terminal's own agent, so the map shows it there", async () => {
  // What happened live: terminal 1 asked, the question was filed under the cartridge, and the map —
  // which draws the cartridge as its terminals — showed it nowhere.
  const g = await gridlightWork();
  const r = await post('/api/permissions/request', {
    machine: MACHINE, repoPath: g.repo, agentType: 'claude', sessionId: g.A.sid,
    toolName: 'AskUserQuestion', toolInput: { questions: [{ question: 'Which Google project?' }] }, description: 'Which Google project?',
  });
  assert.equal(r.status, 201, await r.text());
  const sessionA = (db.prepare('SELECT id FROM cartridge_sessions WHERE agent_id = ? AND relay_id = ?').get(g.claude, g.A.relayId) as { id: string }).id;
  const perm = db.prepare("SELECT agent_id FROM permissions WHERE tool_name = 'AskUserQuestion' ORDER BY created_at DESC LIMIT 1").get() as { agent_id: string };
  assert.equal(perm.agent_id, seatIdFor(g.claude, sessionA), 'the question was not filed under terminal 1');
  const seat = (await agents()).find((a) => a.id === perm.agent_id)!;
  assert.equal(seat.status, 'waiting');
  assert.match(seat.pendingQuestion, /Which Google project\?/);
});
