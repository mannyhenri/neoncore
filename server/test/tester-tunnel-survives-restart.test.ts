/**
 * A NEONCORE RESTART DOES NOT CHANGE THE ADDRESS TESTERS WERE GIVEN.
 *
 * A quick tunnel's address is made up by Cloudflare each time cloudflared starts. NeonCore used to
 * stop cloudflared when it stopped and start it again when it started: every restart, every link
 * already sent to a tester was dead — the tester page's and each preview's.
 *
 * SCOPE — the quick tunnels NeonCore runs (2: the tester page's, a preview's) × what a restart finds:
 *   the tester page's tunnel × 4   still running → adopted, same address · died meanwhile → a new one ·
 *                                  turned off meanwhile → the leftover is stopped · turned off by hand → stopped
 *   a preview's tunnel × 2         still running → same address · died meanwhile → a new address, the app untouched
 *   the orphan reaper × 2          a tunnel kept on purpose is spared · any other orphan still goes
 * TEST — a stand-in cloudflared that prints an address made from its own pid: the same address after
 * the restart means the same process; a different one means a new one.
 */
import './helpers/isolated-db.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-tunnel-'));
const FAKE = path.join(import.meta.dirname, 'helpers', 'fake-cloudflared');
process.env.NEONCORE_CLOUDFLARED_BIN = FAKE;
process.env.NEONCORE_TUNNEL_DIR = path.join(TMP, 'tunnel');
process.env.NEONCORE_FLEET_TOKEN = 'a-long-fleet-token-for-this-test-0123456789';
process.env.NEONCORE_TESTER_GATEWAY_PORT = String(5600 + Math.floor(Math.random() * 200));
process.env.NEONCORE_TESTER_DIR = path.join(TMP, 'shots');
process.env.NEONCORE_PREVIEW_DIR = path.join(TMP, 'previews');
process.env.NEONCORE_PREVIEW_PORT_START = String(5900 + Math.floor(Math.random() * 300));

import db from '../src/db.ts';
import { enableTunnel, disableTunnel, resumeTunnel, stopTunnelOnExit, tunnelStatus, publicTesterBase, orphanTunnels, previewTunnelsToKeep, setReachableProbeForTests } from '../src/lib/tester/tunnel.ts';
import { pidAlive, isQuickTunnelTo } from '../src/lib/tester/detached.ts';
import { enableTesting, updateTesterProject } from '../src/lib/tester/store.ts';
import { getPreview, previewSettled, startPreview, stopPreview, sweepPreviews, releasePreviewProcesses, stopAllPreviewProcesses } from '../src/lib/tester/previews.ts';
import { setPreviewServerPort } from '../src/lib/tester/preview-gate.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();
const GATEWAY = Number(process.env.NEONCORE_TESTER_GATEWAY_PORT);
const pidOf = (url: string) => Number(/fake-(\d+)\./.exec(url)?.[1] ?? 0);
const gone = async (pid: number) => { for (let i = 0; i < 60 && pidAlive(pid); i++) await sleep(50); return !pidAlive(pid); };
const gatewayAnswers = () => fetch(`http://127.0.0.1:${GATEWAY}/`).then((r) => r.status, () => 0);

before(() => { setReachableProbeForTests(async () => true); setPreviewServerPort(1); });
after(() => { stopAllPreviewProcesses(); disableTunnel(); setReachableProbeForTests(null); });

/** The tester page's tunnel, on and online. */
async function tunnelOn(): Promise<{ url: string; pid: number }> {
  const s = await enableTunnel({ mode: 'quick' }, 1);
  assert.equal(s.running, true, s.error);
  assert.match(s.publicUrl, /^https:\/\/fake-\d+\.trycloudflare\.com$/, s.log.join('\n'));
  const pid = pidOf(s.publicUrl);
  assert.ok(isQuickTunnelTo(pid, GATEWAY), 'the address names the process that holds it');
  return { url: s.publicUrl, pid };
}

test('the tester page\'s tunnel, still running after a restart: adopted — same address, same process', async () => {
  const t = await tunnelOn();
  stopTunnelOnExit();                                   // NeonCore goes down …
  assert.ok(pidAlive(t.pid), 'the tunnel is left running');
  assert.equal(await gatewayAnswers(), 0, 'the gateway is part of NeonCore: down with it');
  assert.equal(publicTesterBase(), '');
  await resumeTunnel(1);                                // … and comes back
  const s = tunnelStatus();
  assert.deepEqual([s.running, s.publicUrl, s.error], [true, t.url, '']);
  assert.equal(publicTesterBase(), t.url, 'links are made with the address testers already have');
  assert.equal(await gatewayAnswers(), 404, 'and the gateway behind it answers again');
  assert.ok(pidAlive(t.pid));

  // Still NeonCore's to stop.
  disableTunnel();
  assert.ok(await gone(t.pid), 'turning it off stops the adopted tunnel');
  assert.equal(tunnelStatus().running, false);
});

test('the tester page\'s tunnel died while NeonCore was down: a new one is started', async () => {
  const t = await tunnelOn();
  stopTunnelOnExit();
  process.kill(t.pid, 'SIGKILL');
  assert.ok(await gone(t.pid));
  await resumeTunnel(1);
  const s = tunnelStatus();
  assert.equal(s.running, true, s.error);
  assert.notEqual(s.publicUrl, t.url);
  assert.ok(pidAlive(pidOf(s.publicUrl)));
  disableTunnel();
  assert.ok(await gone(pidOf(s.publicUrl)));
});

test('the tunnel was turned off while NeonCore was down: the one left running is stopped, none is started', async () => {
  const t = await tunnelOn();
  stopTunnelOnExit();
  const row = db.prepare(`SELECT value FROM settings WHERE key = 'tester_tunnel'`).get() as { value: string };
  db.prepare(`UPDATE settings SET value = ? WHERE key = 'tester_tunnel'`).run(JSON.stringify({ ...JSON.parse(row.value), enabled: false }));
  await resumeTunnel(1);
  assert.ok(await gone(t.pid), 'nothing is left holding an address open');
  assert.equal(tunnelStatus().running, false);
});

test('turning the tunnel off by hand stops it — nothing is kept for a restart', async () => {
  const t = await tunnelOn();
  disableTunnel();
  assert.ok(await gone(t.pid));
  await resumeTunnel(1);
  assert.equal(tunnelStatus().running, false);
});

test('the orphan reaper spares a tunnel kept on purpose, and only that one', () => {
  const PS = [
    '  101     1 cloudflared tunnel --no-autoupdate --url http://127.0.0.1:4041',
    '  102     1 cloudflared tunnel --no-autoupdate --url http://127.0.0.1:4101',
    '  103     1 cloudflared tunnel --no-autoupdate --url http://127.0.0.1:4103',
  ].join('\n');
  assert.deepEqual(orphanTunnels(PS), [101, 102, 103]);
  assert.deepEqual(orphanTunnels(PS, [101, 103]), [102]);
});

// ── a preview's own quick tunnel ──

const REPO = path.join(TMP, 'app');
const PROJECT = 'proj-tunnel';
const git = (...args: string[]) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const appAnswer = (port: number) => fetch(`http://127.0.0.1:${port}/`).then((r) => r.text());

test('a preview\'s tunnel across a restart: still running → the same address; died → a new address, the app untouched', async () => {
  fs.mkdirSync(REPO, { recursive: true });
  git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  fs.writeFileSync(path.join(REPO, 'server.js'), `const boot = process.pid + '-' + Date.now();
require('http').createServer((q, s) => s.end('BOOT ' + boot)).listen(process.env.PORT, '127.0.0.1');\n`);
  git('add', '-A'); git('commit', '-q', '-m', 'v1');
  db.prepare(`INSERT INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, 'App', ?, ?, ?)`).run(PROJECT, REPO, now(), now());
  enableTesting(PROJECT, ['http://localhost:3000']);
  updateTesterProject(PROJECT, { recipe: { command: 'node server.js', setup: '', path: '/', waitSec: 5 } });
  await tunnelOn();                                     // previews get a quick tunnel of their own when the tunnel is on

  const started = await startPreview({ projectId: PROJECT, repoPath: REPO, commit: git('rev-parse', 'HEAD'), featureName: 'Address' });
  await previewSettled(started.id);
  const pv = getPreview(started.id)!;
  assert.equal(pv.status, 'live', `${pv.error}\n${pv.log}`);
  assert.match(pv.publicUrl, /^https:\/\/fake-\d+\.trycloudflare\.com$/);
  assert.equal(pv.tunnelPid, pidOf(pv.publicUrl), 'the row says which process holds the address');
  const boot = await appAnswer(pv.port);
  assert.deepEqual(previewTunnelsToKeep(), [pv.tunnelPid], 'and the orphan reaper is told to spare it');

  // 1. Restart, tunnel still running.
  releasePreviewProcesses();
  await sweepPreviews(); await previewSettled(pv.id);
  const kept = getPreview(pv.id)!;
  assert.deepEqual([kept.status, kept.publicUrl, kept.tunnelPid], ['live', pv.publicUrl, pv.tunnelPid]);
  assert.ok(pidAlive(pv.tunnelPid));
  assert.equal(await appAnswer(pv.port), boot);

  // 2. Restart, its tunnel died meanwhile.
  releasePreviewProcesses();
  process.kill(pv.tunnelPid, 'SIGKILL');
  assert.ok(await gone(pv.tunnelPid));
  await sweepPreviews(); await previewSettled(pv.id);
  const moved = getPreview(pv.id)!;
  assert.equal(moved.status, 'live', moved.error);
  assert.match(moved.publicUrl, /^https:\/\/fake-\d+\.trycloudflare\.com$/);
  assert.notEqual(moved.publicUrl, pv.publicUrl, 'a new address — the only way back');
  assert.ok(pidAlive(moved.tunnelPid) && moved.tunnelPid === pidOf(moved.publicUrl));
  assert.equal(await appAnswer(pv.port), boot, 'the app was never restarted for it');

  await stopPreview(pv.id);
  assert.ok(await gone(moved.tunnelPid), 'stopping the preview stops its tunnel');
  disableTunnel();
});
