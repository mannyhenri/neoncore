/**
 * AC-6 — a repo on another machine is mapped by THAT machine's runner, which sends back only map
 * records. The test plays the other machine: the server's machine call (setMachineCall) is wired
 * straight to the runner's own handleRepoOp (agent/runner/repo-ops.js) with an allowlist, and every
 * answer the runner gives is recorded.
 *   · allowlisted repo → the same map as mapping that folder locally, and no runner answer carries
 *     source text (two marker strings planted in a function body and a comment never appear);
 *   · a path outside the allowlist → refused, nothing indexed;
 *   · a machine whose runner is not connected → map 'failed', "machine offline".
 */
import './setup-env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { call, comparable, exitWhenDone, generateFixtures, mapVia, startAtlasServer, tmp, trackedSources } from './helpers.ts';

exitWhenDone();
const { base, io } = await startAtlasServer();
const db = (await import('../../server/src/db.ts')).default;
const { setMachineCall } = await import('../../server/src/lib/repo-access.ts');
const { claimMachineSocket } = await import('../../server/src/lib/machine-sockets.ts');
const runnerOps = await import('../../agent/runner/repo-ops.js');

const { ts } = generateFixtures(tmp('fixtures'));
const BODY_MARKER = 'ACC_BODY_MARKER_5d1e0c';
const COMMENT_MARKER = 'ACC_COMMENT_MARKER_93ab7f';
const target = trackedSources(ts, 'ts').find((f) => f.endsWith('.ts'))!;
fs.appendFileSync(path.join(ts, target), `\n// ${COMMENT_MARKER}\nexport function accMarked(): string { return '${BODY_MARKER}'; }\n`);
const outside = generateFixtures(tmp('outside')).ts;

const now = new Date().toISOString();
for (const [id, host] of [['m1', 'studio'], ['m2', 'laptop']]) {
  db.prepare('INSERT INTO machines (id, hostname, platform, arch, repos, status, last_seen, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, host, 'darwin', 'arm64', JSON.stringify([{ path: ts, name: 'ts' }]), id === 'm1' ? 'online' : 'offline', now, now);
}
io.connectSocket('sock-m1');
claimMachineSocket('sock-m1', 'm1');

const answers: unknown[] = [];
const requests: { machineId: string; request: any }[] = [];
setMachineCall(async (machineId, request) => {
  requests.push({ machineId, request });
  if (machineId !== 'm1') return { ok: false, error: 'its runner is not connected' };
  const res = await runnerOps.handleRepoOp({ ...(request as object), machineId }, { repos: [{ path: ts, name: 'ts' }] });
  answers.push(res);
  return res;
});

test('AC-6: an allowlisted repo on another machine is mapped there, the same as locally, with no source text sent', async () => {
  const local = await mapVia(base, { path: ts });
  assert.equal(local.map.status, 'ready', `local map failed: ${local.map.error ?? ''}`);

  const remote = await mapVia(base, { machineId: 'm1', path: ts });
  assert.equal(remote.map.status, 'ready', `remote map failed: ${remote.map.error ?? ''}`);
  assert.equal(remote.map.source.kind, 'machine');
  assert.equal(remote.map.source.machineId, 'm1');
  assert.ok(requests.some((r) => r.machineId === 'm1'), 'the runner was never asked');
  assert.ok(requests.filter((r) => r.machineId === 'm1').every((r) => r.request.op !== 'read' && r.request.op !== 'run'), 'the server read files or ran commands on the runner instead of having it map');
  assert.ok(answers.length > 0 && answers.every((a) => (a as { ok: boolean }).ok), 'the runner refused or failed');

  assert.deepEqual(comparable(remote.map), comparable(local.map), 'remote map differs from the local map');
  const sent = JSON.stringify(answers);
  assert.equal(sent.includes(BODY_MARKER), false, 'a function body left the machine');
  assert.equal(sent.includes(COMMENT_MARKER), false, 'a comment left the machine');
});

test('AC-6: a path outside the runner\'s allowlist is refused and nothing is indexed', async () => {
  const before = answers.length;
  const r = await call(base, 'POST', '/api/atlas?wait=1', { machineId: 'm1', path: outside });
  const refusedOutright = r.status >= 400 && r.status < 500;
  const failedMap = r.status < 300 && r.json?.status === 'failed';
  assert.ok(refusedOutright || failedMap, `expected a refusal, got ${r.status} ${JSON.stringify(r.json)}`);
  assert.match(JSON.stringify(r.json), /allow|exposed|not one of/i, 'the refusal does not say why');
  if (failedMap) assert.ok(!r.json.summary || r.json.summary.files === 0, 'something was indexed');
  assert.ok(answers.slice(before).every((a) => !(a as { ok: boolean }).ok), 'the runner indexed a path outside its allowlist');
});

test('AC-6: a machine whose runner is offline gives a failed map: machine offline', async () => {
  const r = await call(base, 'POST', '/api/atlas?wait=1', { machineId: 'm2', path: ts });
  assert.ok(r.status < 300, `status ${r.status}`);
  assert.equal(r.json.status, 'failed');
  assert.match(String(r.json.error), /machine offline/i);
});
