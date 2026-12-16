/**
 * REACHING TESTERS FROM OUTSIDE — a Cloudflare Tunnel that carries ONLY /api/t/*.
 *
 * The filter is ours, not Cloudflare's: a small GATEWAY on 127.0.0.1:<port> forwards a request to
 * NeonCore only when its path starts with /api/t/, strips any Authorization and Cookie header on
 * the way, and answers 404 to everything else. cloudflared points at the gateway, never at 4040.
 * So the dashboard and the rest of the API never leave the machine, whether the tunnel is
 *   · quick — `cloudflared tunnel --url …`: no account, a random https://*.trycloudflare.com that
 *     changes on every start (fine for a round of testing);
 *   · named — `cloudflared tunnel run <name>` with the owner's hostname, set up once with
 *     `cloudflared tunnel login / create / route dns` (a stable link).
 *
 * Turning it on REFUSES while the fleet token is a placeholder (dev-token, short or guessable):
 * the tunnel never exposes the token-gated API, but a guessable token is the one secret that
 * guards everything else on this machine, and opening a door to the internet is the moment to fix it.
 */
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import { Resolver } from 'dns/promises';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import db from '../../db.js';
import { getFleetToken } from '../auth.js';

export const GATEWAY_PORT_DEFAULT = 4041;
const SETTING = 'tester_tunnel';
const PLACEHOLDERS = new Set(['dev-token', 'devtoken', 'token', 'test', 'test-token', 'changeme', 'change-me', 'secret', 'password', 'neoncore', 'placeholder']);

/** Is this fleet token one a stranger could guess? */
export function isPlaceholderToken(token: string | null | undefined): boolean {
  const t = (token ?? '').trim();
  return !t || t.length < 24 || PLACEHOLDERS.has(t.toLowerCase());
}

/**
 * previewDomain (named tunnels only): previews are served at <feature>.<previewDomain> — route it once
 * with `cloudflared tunnel route dns <name> '*.<previewDomain>'`. Without it, a named tunnel's
 * previews are on the LAN only; a quick tunnel gives each preview its own random address.
 */
export interface TunnelConfig { mode: 'quick' | 'named'; tunnelName: string; hostname: string; previewDomain: string; enabled: boolean; gatewayPort: number }
export interface TunnelStatus extends TunnelConfig {
  running: boolean; publicUrl: string; cloudflaredInstalled: boolean; tokenIsPlaceholder: boolean; error: string; log: string[];
}

function readConfig(): TunnelConfig {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(SETTING) as { value?: string } | undefined;
  let v: Partial<TunnelConfig> = {};
  try { v = row?.value ? JSON.parse(row.value) : {}; } catch { /* corrupt → defaults */ }
  return {
    mode: v.mode === 'named' ? 'named' : 'quick', tunnelName: String(v.tunnelName ?? ''), hostname: String(v.hostname ?? ''), previewDomain: String(v.previewDomain ?? ''),
    enabled: v.enabled === true, gatewayPort: Number(v.gatewayPort) || Number(process.env.NEONCORE_TESTER_GATEWAY_PORT) || GATEWAY_PORT_DEFAULT,
  };
}
function writeConfig(c: TunnelConfig): void {
  db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .run(SETTING, JSON.stringify(c), new Date().toISOString());
}

// ── the gateway ──────────────────────────────────────────────────────────────────────────

export const TESTER_PATH = /^\/api\/t\/[^/]+(\/|$)/;

/** A gateway that forwards only tester paths to `target` (http://127.0.0.1:4040). */
export function createGateway(target: string): http.Server {
  const t = new URL(target);
  return http.createServer((req, res) => {
    const url = req.url || '/';
    const pathOnly = url.split('?')[0];
    const dotted = pathOnly.split('/').some((seg) => { try { return decodeURIComponent(seg).replace(/\\/g, '/').split('/').some((p) => p === '..' || p === '.'); } catch { return true; } });
    if (!TESTER_PATH.test(pathOnly) || dotted) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return;
    }
    const headers = { ...req.headers };
    delete headers.authorization; delete headers.cookie; delete headers['proxy-authorization'];
    headers['x-forwarded-host'] = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '');
    headers['x-forwarded-proto'] = String(req.headers['x-forwarded-proto'] ?? 'https');
    headers['x-neoncore-gateway'] = '1';
    headers.host = t.host;
    const up = http.request({ hostname: t.hostname, port: t.port, path: url, method: req.method, headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res);
    });
    up.on('error', () => { if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('NeonCore is not answering'); });
    req.pipe(up);
  });
}

// ── is the address online? ───────────────────────────────────────────────────────────────

/**
 * Does the internet know this hostname yet? Asked of public resolvers directly — never through
 * this Mac's own resolver, which would remember an early "no such site" for minutes.
 */
async function resolvesPublicly(host: string): Promise<boolean> {
  const r = new Resolver({ timeout: 3000, tries: 1 });
  r.setServers(['1.1.1.1', '8.8.8.8']);
  try { return (await r.resolve4(host)).length > 0; } catch { return false; }
}

/**
 * Wait until a new public address exists. cloudflared prints a quick tunnel's address when it is
 * created, "it may take some time to be reachable" — a link given out before then opens
 * "This site can't be reached". False when it never comes online, or its tunnel (`alive`) is gone.
 */
export async function waitReachable(url: string, opts: { probe?: (host: string) => Promise<boolean>; timeoutMs?: number; everyMs?: number; alive?: () => boolean } = {}): Promise<boolean> {
  let host: string;
  try { host = new URL(url).hostname; } catch { return false; }
  const probe = opts.probe ?? resolvesPublicly;
  const until = Date.now() + (opts.timeoutMs ?? ONLINE_WAIT_MS);
  for (;;) {
    if (opts.alive && !opts.alive()) return false;
    if (await probe(host)) return true;
    if (Date.now() >= until) return false;
    await new Promise((r) => setTimeout(r, opts.everyMs ?? 3000));
  }
}
/** How long a quick tunnel's address gets to come online before it is given up on. */
export const ONLINE_WAIT_MS = 150_000;

/**
 * Quick tunnels NeonCore started that nobody owns any more: a server that was killed leaves its
 * cloudflared children behind (parent 1), each still holding an address open. From `ps -axo pid=,ppid=,command=`.
 */
export function orphanTunnels(ps: string): number[] {
  const out: number[] = [];
  for (const line of ps.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+cloudflared tunnel --no-autoupdate --url http:\/\/127\.0\.0\.1:\d+\s*$/.exec(line);
    if (m && m[2] === '1') out.push(Number(m[1]));
  }
  return out;
}

function reapOrphanTunnels(): void {
  if (process.platform === 'win32') return;
  try {
    const ps = spawnSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).stdout ?? '';
    for (const pid of orphanTunnels(ps)) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
  } catch { /* no ps: nothing to reap */ }
}

// ── the tunnel process ───────────────────────────────────────────────────────────────────

let gateway: http.Server | null = null;
let proc: ChildProcess | null = null;
let publicUrl = '';
/** The address cloudflared printed, until it is online (then it is publicUrl). */
let announced = '';
let lastError = '';
const log: string[] = [];
const keepLog = (s: string) => { for (const l of s.split('\n').map((x) => x.trim()).filter(Boolean)) { log.push(l.slice(0, 300)); if (log.length > 40) log.shift(); } };

export function cloudflaredInstalled(): boolean {
  try { return spawnSync('cloudflared', ['--version'], { stdio: 'ignore' }).status === 0; } catch { return false; }
}

export function tunnelStatus(): TunnelStatus {
  const c = readConfig();
  return {
    ...c, running: !!proc && proc.exitCode === null, publicUrl, cloudflaredInstalled: cloudflaredInstalled(),
    tokenIsPlaceholder: isPlaceholderToken(getFleetToken()), error: lastError, log: [...log],
  };
}

/** The address testers use: the tunnel's when it runs, else '' (the caller falls back to the LAN address). */
export function publicTesterBase(): string { return proc && proc.exitCode === null ? publicUrl : ''; }

export class TunnelError extends Error { constructor(message: string, public status = 409) { super(message); } }

async function startGateway(port: number, serverPort: number): Promise<void> {
  if (gateway) return;
  const g = createGateway(`http://127.0.0.1:${serverPort}`);
  await new Promise<void>((resolve, reject) => { g.once('error', reject); g.listen(port, '127.0.0.1', () => resolve()); });
  gateway = g;
}

function stopProcesses(): void {
  if (proc && proc.exitCode === null) { try { proc.kill('SIGTERM'); } catch { /* gone */ } }
  proc = null; publicUrl = ''; announced = '';
  if (gateway) { gateway.close(); gateway = null; }
  void import('./preview-gate.js').then((m) => m.stopPreviewRouter()).catch(() => {});
}

/** Turn the tunnel on (and remember it, so a restart brings it back). Refuses on a placeholder token. */
export async function enableTunnel(input: { mode?: unknown; tunnelName?: unknown; hostname?: unknown; previewDomain?: unknown }, serverPort: number): Promise<TunnelStatus> {
  if (isPlaceholderToken(getFleetToken())) {
    throw new TunnelError('The fleet token is still a placeholder (like "dev-token"). Rotate it first (a project → Testers → Rotate fleet token), then turn the tunnel on.');
  }
  if (!cloudflaredInstalled()) throw new TunnelError('cloudflared is not installed on this Mac. Install it with: brew install cloudflared');
  const prev = readConfig();
  const mode = input.mode === 'named' ? 'named' : input.mode === 'quick' ? 'quick' : prev.mode;
  const tunnelName = String(input.tunnelName ?? prev.tunnelName).trim();
  const hostname = String(input.hostname ?? prev.hostname).trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (mode === 'named' && (!tunnelName || !hostname)) throw new TunnelError('A named tunnel needs its name and the hostname routed to it (cloudflared tunnel route dns <name> <hostname>).', 400);
  const previewDomain = String(input.previewDomain ?? prev.previewDomain).trim().replace(/^https?:\/\//, '').replace(/^\*\./, '').replace(/\/.*$/, '').toLowerCase();
  if (previewDomain && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(previewDomain)) throw new TunnelError('the preview domain must be a hostname like preview.example.com', 400);
  const cfg: TunnelConfig = { ...prev, mode, tunnelName, hostname, previewDomain, enabled: true };
  writeConfig(cfg);
  await startTunnel(cfg, serverPort);
  return tunnelStatus();
}

export function disableTunnel(): TunnelStatus {
  writeConfig({ ...readConfig(), enabled: false });
  stopProcesses();
  lastError = '';
  return tunnelStatus();
}

async function startTunnel(cfg: TunnelConfig, serverPort: number, attempt = 1): Promise<void> {
  stopProcesses();
  lastError = ''; log.length = 0;
  try { await startGateway(cfg.gatewayPort, serverPort); }
  catch (err) { lastError = `the gateway could not listen on 127.0.0.1:${cfg.gatewayPort}: ${err instanceof Error ? err.message : err}`; throw new TunnelError(lastError); }
  const local = `http://127.0.0.1:${cfg.gatewayPort}`;
  let args = cfg.mode === 'named'
    ? ['tunnel', '--no-autoupdate', 'run', '--url', local, cfg.tunnelName]
    : ['tunnel', '--no-autoupdate', '--url', local];
  if (cfg.mode === 'named' && cfg.previewDomain) {
    // Two doors on one tunnel: the tester hostname → the gateway, *.previewDomain → the preview router.
    const { startPreviewRouter } = await import('./preview-gate.js');
    const routerPort = await startPreviewRouter(cfg.gatewayPort + 1, cfg.previewDomain);
    const file = path.join(os.homedir(), '.neoncore', 'tester', 'cloudflared.yml');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, [
      'ingress:',
      `  - hostname: ${cfg.hostname}`, `    service: ${local}`,
      `  - hostname: "*.${cfg.previewDomain}"`, `    service: http://127.0.0.1:${routerPort}`,
      '  - service: http_status:404', '',
    ].join('\n'));
    args = ['tunnel', '--no-autoupdate', '--config', file, 'run', cfg.tunnelName];
  }
  if (cfg.mode === 'named') publicUrl = `https://${cfg.hostname}`;
  const child = spawn('cloudflared', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  proc = child;
  const onOut = (b: Buffer) => {
    const s = b.toString(); keepLog(s);
    const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(s);
    if (!m || cfg.mode !== 'quick' || announced) return;
    // Its address is printed before it exists: it becomes the testers' address once it is online.
    const url = announced = m[0];
    lastError = `the tunnel's address (${url}) is not online yet — links use this network until it is`;
    void waitReachable(url, { alive: () => proc === child }).then((ok) => {
      if (proc !== child) return;
      if (ok) { publicUrl = url; lastError = ''; return; }
      if (attempt < 2) { keepLog(`${url} never came online — asking Cloudflare for another address`); void startTunnel(cfg, serverPort, attempt + 1).catch(() => {}); return; }
      lastError = `Cloudflare gave the tunnel an address (${url}) that never came online. Turn the tunnel off and on again; a named tunnel avoids this.`;
    });
  };
  child.stdout?.on('data', onOut); child.stderr?.on('data', onOut);
  child.on('exit', (code) => { if (proc === child) { lastError = `cloudflared stopped (exit ${code}) — see the log`; proc = null; publicUrl = ''; announced = ''; } });
  // A quick tunnel is usually online within a few seconds; wait that long so the caller can show it.
  if (cfg.mode === 'quick') {
    const until = Date.now() + 20_000;
    while (!publicUrl && proc === child && Date.now() < until) await new Promise((r) => setTimeout(r, 250));
    if (!announced && proc === child) lastError = 'cloudflared is running but has not printed its address yet — check the log';
  }
}

/** At server start: bring back a tunnel that was on — unless the token became a placeholder. */
export async function resumeTunnel(serverPort: number): Promise<void> {
  const cfg = readConfig();
  if (process.env.NODE_ENV !== 'test') reapOrphanTunnels();
  if (!cfg.enabled) return;
  if (isPlaceholderToken(getFleetToken())) { lastError = 'not started: the fleet token is a placeholder'; return; }
  if (!cloudflaredInstalled()) { lastError = 'not started: cloudflared is not installed'; return; }
  try { await startTunnel(cfg, serverPort); } catch (err) { console.warn('[tester] tunnel:', err instanceof Error ? err.message : err); }
}

export function stopTunnelOnExit(): void { stopProcesses(); }
