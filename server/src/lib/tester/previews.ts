/**
 * STAGE 2 — PREVIEW LINKS. A finished feature becomes something a tester can open, without anyone
 * making a build.
 *
 * ONE HUB PER PROJECT. You build on several Macs, each with its own NeonCore. The project's testers,
 * feedback and previews live on ONE of them — the hub (normally the always-on Mac Pro). Any Mac that
 * finishes a feature tells the hub ("feature X is on branch Y"); the hub FETCHES the pushed branch
 * into its own clone and runs it. So it does not matter which Mac built it, and the hub can move
 * (export → import, and the same named-tunnel hostname, keeps every link working).
 *
 * A PREVIEW is:
 *   · a detached git worktree of the branch's commit, in ~/.neoncore/previews;
 *   · its OWN DATA: a fresh folder ($NEONCORE_PREVIEW_DATA) seeded by the recipe's setup command on
 *     every build — testers on two previews never trample each other (section 1's QA clash);
 *   · the app, started by the recipe's command on a port NeonCore assigns ($PORT), with
 *     $BACKEND_URL when the project's backend is hosted;
 *   · a GATE in front of it (preview-gate.ts): only a tester link opens it, and every HTML page gets
 *     the build/feature tags and the Feedback button;
 *   · an address: the LAN (http://<this Mac>:<port>), a quick tunnel of its own when the tester
 *     tunnel is on, or <slug>.<preview domain> on a named tunnel.
 *
 * It lives until the next build of the same feature replaces it, 7 days pass, or someone stops it.
 * After a NeonCore restart, live previews are started again from their commit (their data kept).
 */
import { spawn, spawnSync, execFileSync, type ChildProcess } from 'child_process';
import { createHmac, randomUUID } from 'crypto';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import db from '../../db.js';
import { checkEnv } from '../repo-access.js';
import { firstFreePort } from '../free-port.js';
import { createDetachedWorktree } from '../worktree.js';
import { installCommand, installIfMissing } from '../qa/checkout.js';
import { slugify } from '../goal-pilot.js';
import { getServerBaseUrl } from '../server-url.js';
import { TesterError, nowIso, getTesterProject, same, type TesterProject } from './store.js';
import { tunnelStatus, waitReachable } from './tunnel.js';

export const PREVIEW_DAYS = 7;
/** Read when used, so a test (or a restart with new settings) can move it. */
export const portStart = () => Number(process.env.NEONCORE_PREVIEW_PORT_START) || 4100;

export type PreviewStatus = 'starting' | 'live' | 'failed' | 'stopped';

/** The steps of a build, in order. A preview's `stage` is the one it is on — or, failed, the one it failed at. */
export const PREVIEW_STAGES = ['code', 'install', 'seed', 'start', 'address', 'live'] as const;
export type PreviewStage = typeof PREVIEW_STAGES[number];

export interface Preview {
  id: string; projectId: string; slug: string; featureName: string; featureGoalId: string; repoPath: string; branch: string;
  commitSha: string; sourceMachine: string; changes: string; worktree: string; dataDir: string; port: number; gatewayPort: number;
  pid: number; status: PreviewStatus; error: string; publicUrl: string; log: string; createdAt: string; updatedAt: string; expiresAt: string;
  stage: PreviewStage | ''; stageAt: string;
}

const toPreview = (r: Record<string, unknown>): Preview => ({
  id: String(r.id), projectId: String(r.project_id), slug: String(r.slug), featureName: String(r.feature_name ?? ''),
  featureGoalId: String(r.feature_goal_id ?? ''), repoPath: String(r.repo_path), branch: String(r.branch ?? ''), commitSha: String(r.commit_sha ?? ''),
  sourceMachine: String(r.source_machine ?? ''), changes: String(r.changes ?? ''), worktree: String(r.worktree ?? ''), dataDir: String(r.data_dir ?? ''),
  port: Number(r.port) || 0, gatewayPort: Number(r.gateway_port) || 0, pid: Number(r.pid) || 0, status: String(r.status) as PreviewStatus,
  error: String(r.error ?? ''), publicUrl: String(r.public_url ?? ''), log: String(r.log ?? ''), createdAt: String(r.created_at),
  updatedAt: String(r.updated_at), expiresAt: String(r.expires_at),
  // A preview that went live before stages were recorded is at the last one.
  stage: (String(r.stage ?? '') || (r.status === 'live' ? 'live' : '')) as PreviewStage | '', stageAt: String(r.stage_at ?? ''),
});

export function getPreview(id: string): Preview | null {
  const r = db.prepare('SELECT * FROM tester_previews WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return r ? toPreview(r) : null;
}
export function listPreviews(projectId: string): Preview[] {
  return (db.prepare(`SELECT * FROM tester_previews WHERE project_id = ? AND status != 'stopped' ORDER BY created_at DESC`).all(projectId) as Record<string, unknown>[]).map(toPreview);
}
export function livePreviews(projectId: string): Preview[] {
  return listPreviews(projectId).filter((p) => p.status === 'live');
}
function setPreview(id: string, fields: Partial<Record<'status' | 'error' | 'public_url' | 'log' | 'commit_sha' | 'worktree' | 'data_dir' | 'port' | 'gateway_port' | 'pid' | 'expires_at' | 'stage' | 'stage_at', unknown>>): void {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  db.prepare(`UPDATE tester_previews SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...Object.values(fields), nowIso(), id);
}

const atStage = (id: string, stage: PreviewStage) => setPreview(id, { stage, stage_at: nowIso() });

export function previewsRoot(): string {
  const dir = process.env.NEONCORE_PREVIEW_DIR?.trim() || path.join(os.homedir(), '.neoncore', 'previews');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** The hub's publish key for a project, made the first time it is needed (a project turned on before Stage 2 has none). */
export function publishKeyOf(projectId: string): string {
  const p = getTesterProject(projectId);
  if (!p) throw new TesterError('testing is not turned on for this project', 404);
  if (p.publishKey) return p.publishKey;
  const key = createHmac('sha256', randomUUID()).update(projectId).digest('base64url').slice(0, 24);
  db.prepare('UPDATE tester_projects SET publish_key = ? WHERE project_id = ?').run(key, projectId);
  return key;
}

// ── processes (in memory; a restart re-creates them from the rows) ────────────────────────

interface Running { app: ChildProcess | null; gate: http.Server | null; tunnel: ChildProcess | null; log: string }
const running = new Map<string, Running>();
const tail = (s: string, n = 3000) => s.slice(-n);

function git(cwd: string, args: string[], timeout = 120_000): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** A free TCP port, from `start` up. */
export async function freePort(start = portStart(), taken: ReadonlySet<number> = new Set()): Promise<number> {
  const p = await firstFreePort(start, taken, 400);
  if (p === null) throw new TesterError('no free port for a preview', 503);
  return p;
}

function portsInUse(): Set<number> {
  const rows = db.prepare(`SELECT port, gateway_port FROM tester_previews WHERE status IN ('starting', 'live')`).all() as { port: number; gateway_port: number }[];
  return new Set(rows.flatMap((r) => [r.port, r.gateway_port]).filter(Boolean));
}

/** Does anything answer at `url`? Any HTTP response counts. */
async function answers(url: string): Promise<boolean> {
  try { const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(1500) }); await r.body?.cancel().catch(() => {}); return true; } catch { return false; }
}

function killTree(child: ChildProcess | null): void {
  if (!child?.pid || child.exitCode !== null) return;
  // The app leads a process group of its own (detached); a tunnel does not, and is signalled directly —
  // a group signal to it reaches nobody and leaves it holding its address open.
  const signal = (sig: NodeJS.Signals) => {
    try { if (process.platform === 'win32') child.kill(sig); else process.kill(-pid, sig); }
    catch { try { child.kill(sig); } catch { /* gone */ } }
  };
  const pid = child.pid;
  signal('SIGTERM');
  setTimeout(() => { if (child.exitCode === null) signal('SIGKILL'); }, 3000).unref?.();
}

// ── the repos: which clone on THIS Mac a branch is fetched into ─────────────────────────

/** A remote URL reduced to host/owner/name, so git@github.com:a/b.git and https://github.com/a/b match. */
export function remoteKey(url: string): string {
  const s = url.trim().replace(/\.git$/, '').replace(/\/+$/, '');
  const ssh = /^[\w.-]+@([^:]+):(.+)$/.exec(s);
  if (ssh) return `${ssh[1]}/${ssh[2]}`.toLowerCase();
  try { const u = new URL(s); return `${u.host}${u.pathname}`.toLowerCase(); } catch { return s.toLowerCase(); }
}

export function originOf(repoPath: string): string {
  try { return git(repoPath, ['remote', 'get-url', 'origin'], 10_000); } catch { return ''; }
}

function projectRepoPaths(projectId: string): string[] {
  const primary = (db.prepare('SELECT primary_repo FROM projects WHERE id = ?').get(projectId) as { primary_repo?: string } | undefined)?.primary_repo ?? '';
  const owned = (db.prepare('SELECT repo_path FROM project_cartridges WHERE project_id = ?').all(projectId) as { repo_path: string }[]).map((r) => r.repo_path);
  return [...new Set([primary, ...owned].map((p) => p.replace(/\/+$/, '')).filter(Boolean))];
}

/** The hub's own clone of a repo another Mac named: by its remote, else by its folder name. */
export function hubRepoFor(projectId: string, remote: string, repoName: string): string {
  const repos = projectRepoPaths(projectId).filter((p) => fs.existsSync(p));
  if (remote) { const want = remoteKey(remote); const hit = repos.find((r) => remoteKey(originOf(r)) === want); if (hit) return hit; }
  if (repoName) { const hit = repos.find((r) => path.basename(r) === repoName); if (hit) return hit; }
  if (!remote && !repoName && repos.length) return repos[0];
  throw new TesterError(`this Mac has no clone of ${remote || repoName} in the project — add the repo to the project here first`, 404);
}

// ── starting a preview ───────────────────────────────────────────────────────────────────

export interface PreviewInput {
  projectId: string; repoPath?: string; remote?: string; repoName?: string; branch?: string; commit?: string;
  featureName?: string; featureGoalId?: string; changes?: string; sourceMachine?: string;
}

const builds = new Map<string, Promise<void>>();

/** Start (or replace) the preview of a feature. Answers at once with the row; the build follows. */
export async function startPreview(input: PreviewInput): Promise<Preview> {
  const project = getTesterProject(input.projectId);
  if (!project || project.revokedAt) throw new TesterError('testing is not turned on for this project on this Mac — is this the hub?', 409);
  if (!project.recipe.command) throw new TesterError('set the preview command first (Testers → Previews): how to start the app on $PORT', 409);
  const repoPath = input.repoPath || hubRepoFor(input.projectId, input.remote ?? '', input.repoName ?? '');
  const branch = String(input.branch ?? '').trim();
  const commit = String(input.commit ?? '').trim();
  if (!branch && !commit) throw new TesterError('name the branch (or commit) to preview', 400);
  if (branch && !/^[\w./-]+$/.test(branch)) throw new TesterError('that is not a branch name', 400);
  if (commit && !/^[0-9a-f]{7,40}$/i.test(commit)) throw new TesterError('that is not a commit', 400);
  const featureName = String(input.featureName ?? '').trim().slice(0, 160) || branch.split('/').pop() || commit.slice(0, 8);
  const slug = (slugify(featureName, 30) || 'preview').replace(/[^a-z0-9-]/g, '');

  // The same feature built again replaces its preview (and its data).
  for (const old of listPreviews(input.projectId).filter((p) => p.slug === slug)) await stopPreview(old.id);

  const id = randomUUID(); const t = nowIso();
  const base = path.join(previewsRoot(), input.projectId.slice(0, 8), slug);
  db.prepare(`INSERT INTO tester_previews (id, project_id, slug, feature_name, feature_goal_id, repo_path, branch, commit_sha, source_machine, changes, worktree, data_dir, status, created_at, updated_at, expires_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'starting', ?, ?, ?)`)
    .run(id, input.projectId, slug, featureName, input.featureGoalId ?? '', repoPath, branch, commit, String(input.sourceMachine ?? os.hostname()).slice(0, 80),
      String(input.changes ?? '').slice(0, 2000), base, `${base}.data`, t, t, new Date(Date.now() + PREVIEW_DAYS * 86_400_000).toISOString());
  atStage(id, 'code');
  const job = build(id, { fresh: true }).catch((err) => {
    setPreview(id, { status: 'failed', error: err instanceof Error ? err.message : String(err) });
    console.warn(`[tester] preview ${slug} failed:`, err instanceof Error ? err.message : err);
  }).finally(() => builds.delete(id));
  builds.set(id, job);
  return getPreview(id)!;
}

/** Wait for a preview's build to settle (tests, and the route that starts one and wants the result). */
export function previewSettled(id: string): Promise<void> { return builds.get(id) ?? Promise.resolve(); }

function logTo(id: string, r: Running, s: string): void {
  r.log = tail(r.log + s);
  setPreview(id, { log: r.log });
}

async function build(id: string, opts: { fresh: boolean }): Promise<void> {
  let p = getPreview(id)!;
  const project = getTesterProject(p.projectId)!;
  const r: Running = { app: null, gate: null, tunnel: null, log: '' };
  running.set(id, r);
  atStage(id, 'code');

  // 1. The code: fetch the branch into the hub's clone, then a detached worktree of its commit.
  let sha = p.commitSha;
  if (opts.fresh) {
    if (p.branch) {
      try { git(p.repoPath, ['fetch', '--quiet', 'origin', p.branch]); logTo(id, r, `fetched origin/${p.branch}\n`); }
      catch (err) { logTo(id, r, `fetch of origin/${p.branch} failed (${err instanceof Error ? err.message.split('\n')[0] : err}) — using the local branch\n`); }
    }
    const ref = sha || (refExists(p.repoPath, `refs/remotes/origin/${p.branch}`) ? `origin/${p.branch}` : p.branch);
    try { sha = git(p.repoPath, ['rev-parse', '--verify', `${ref}^{commit}`]); }
    catch { throw new TesterError(`${p.branch || ref} is not on this Mac — was it pushed? (git push -u origin ${p.branch || ref})`); }
    removeWorktree(p);
    createDetachedWorktree(p.repoPath, p.worktree, sha);
    // 2. Its own data, fresh on every build.
    fs.rmSync(p.dataDir, { recursive: true, force: true });
    fs.mkdirSync(p.dataDir, { recursive: true });
    setPreview(id, { commit_sha: sha });
  } else if (!fs.existsSync(p.worktree)) {
    createDetachedWorktree(p.repoPath, p.worktree, sha);
    fs.mkdirSync(p.dataDir, { recursive: true });
  }

  const port = await freePort(portStart(), portsInUse());
  setPreview(id, { port });
  const cwd = project.recipe.dir ? path.join(p.worktree, project.recipe.dir) : p.worktree;
  const env = { ...checkEnv(), PORT: String(port), NEONCORE_PREVIEW: '1', NEONCORE_PREVIEW_DATA: p.dataDir, ...(project.recipe.backendUrl ? { BACKEND_URL: project.recipe.backendUrl } : {}) };

  // A worktree has only what git tracks: its dependencies, by the lockfile's own install command.
  atStage(id, 'install');
  try {
    const cmd = installCommand(cwd);
    const ran = await installIfMissing(cwd);
    if (ran) logTo(id, r, `$ ${cmd}\n`);
  } catch (err) {
    logTo(id, r, `${err instanceof Error ? err.message : String(err)}\n`);
    throw new TesterError('installing the dependencies failed — see the preview\'s log');
  }

  // 3. Seed its data (once per build).
  if (opts.fresh && project.recipe.setup) {
    atStage(id, 'seed');
    logTo(id, r, `$ ${project.recipe.setup}\n`);
    const out = spawnSync(project.recipe.setup, { cwd, shell: true, env, encoding: 'utf8', timeout: 10 * 60_000 });
    logTo(id, r, `${out.stdout ?? ''}${out.stderr ?? ''}`);
    if (out.status !== 0) throw new TesterError(`the setup command failed (exit ${out.status ?? 'timeout'}) — see the preview's log`);
  }

  // 4. The app.
  atStage(id, 'start');
  logTo(id, r, `$ ${project.recipe.command}   (PORT=${port})\n`);
  const app = spawn(project.recipe.command, { cwd, shell: true, env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
  r.app = app;
  setPreview(id, { pid: app.pid ?? 0 });
  app.stdout?.on('data', (b: Buffer) => logTo(id, r, b.toString()));
  app.stderr?.on('data', (b: Buffer) => logTo(id, r, b.toString()));
  app.on('exit', (code) => {
    if (running.get(id)?.app !== app) return;
    const now = getPreview(id);
    if (now && (now.status === 'live' || now.status === 'starting')) setPreview(id, { status: 'failed', error: `the app stopped (exit ${code ?? 'signal'}) — see the log` });
  });
  const landing = `http://127.0.0.1:${port}${project.recipe.path}`;
  const deadline = Date.now() + project.recipe.waitSec * 1000;
  while (!(await answers(landing)) || app.exitCode !== null) {
    // Something answering while OUR app has exited is another program on the port — not the preview.
    if (app.exitCode !== null) throw new TesterError(`the app exited (code ${app.exitCode}) before it answered on ${landing}`);
    if (Date.now() > deadline) { killTree(app); throw new TesterError(`the app did not answer on ${landing} within ${project.recipe.waitSec}s`); }
    await new Promise((res) => setTimeout(res, 300));
  }

  // 5. The gate, and an address.
  atStage(id, 'address');
  const { createGate } = await import('./preview-gate.js');
  const gatewayPort = await freePort(port + 1, portsInUse());
  const gate = createGate(id);
  await new Promise<void>((resolve, reject) => { gate.once('error', reject); gate.listen(gatewayPort, '0.0.0.0', () => resolve()); });
  r.gate = gate;
  setPreview(id, { gateway_port: gatewayPort });
  p = getPreview(id)!;
  const url = await exposeUrl(p, r);
  setPreview(id, { status: 'live', error: '', public_url: url, stage: 'live', stage_at: nowIso() });
  logTo(id, r, `live at ${url}\n`);
}

function refExists(repo: string, ref: string): boolean {
  try { git(repo, ['show-ref', '--verify', '--quiet', ref], 10_000); return true; } catch { return false; }
}

function removeWorktree(p: Preview): void {
  if (!p.worktree) return;
  try { git(p.repoPath, ['worktree', 'remove', '--force', p.worktree], 60_000); } catch { /* not a worktree any more */ }
  fs.rmSync(p.worktree, { recursive: true, force: true });
  try { git(p.repoPath, ['worktree', 'prune'], 30_000); } catch { /* nothing to prune */ }
}

/** The address testers use: the named tunnel's subdomain, a quick tunnel of its own, or this Mac on the LAN. */
async function exposeUrl(p: Preview, r: Running): Promise<string> {
  const t = tunnelStatus();
  if (t.running && t.mode === 'named' && t.previewDomain) return `https://${p.slug}.${t.previewDomain}`;
  if (t.mode === 'quick' && (t.running || t.enabled)) {
    // The address is printed before it exists: the preview is not live, and nobody gets its link,
    // until it is online. One that never comes online is dropped for a fresh one, once.
    for (let attempt = 1; attempt <= 2; attempt++) {
      const child = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${p.gatewayPort}`], { stdio: ['ignore', 'pipe', 'pipe'] });
      r.tunnel = child;
      const url = await new Promise<string>((resolve) => {
        const done = setTimeout(() => resolve(''), 25_000);
        const read = (b: Buffer) => { const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(b.toString()); if (m) { clearTimeout(done); resolve(m[0]); } };
        child.stdout?.on('data', read); child.stderr?.on('data', read);
        child.on('exit', () => { clearTimeout(done); resolve(''); });
      });
      if (!url) { logTo(p.id, r, 'the quick tunnel did not print an address\n'); killTree(child); continue; }
      logTo(p.id, r, `address ${url} — waiting for it to come online\n`);
      if (await waitReachable(url, { alive: () => child.exitCode === null && running.get(p.id) === r })) { logTo(p.id, r, 'the address is online\n'); return url; }
      logTo(p.id, r, `${url} never came online${attempt < 2 ? ' — asking for another address' : ''}\n`);
      killTree(child);
    }
    r.tunnel = null;
    logTo(p.id, r, 'Cloudflare did not bring an address online — the preview is on this network only. Start it again to retry.\n');
  }
  const host = new URL(getServerBaseUrl()).hostname;
  return `http://${host}:${p.gatewayPort}`;
}

/** Stop a preview: its tunnel, gate and app; its worktree and data go too. */
export async function stopPreview(id: string, opts: { keepFiles?: boolean } = {}): Promise<Preview | null> {
  const p = getPreview(id);
  if (!p) return null;
  const r = running.get(id);
  running.delete(id);
  if (r) {
    killTree(r.tunnel);
    r.gate?.close(); r.gate?.closeAllConnections?.();
    killTree(r.app);
    if (r.app && r.app.exitCode === null) await new Promise((res) => { const t = setTimeout(res, 3500); r.app!.once('exit', () => { clearTimeout(t); res(null); }); });
  } else if (p.pid) killStale(p);
  setPreview(id, { status: 'stopped', pid: 0 });
  if (!opts.keepFiles) { removeWorktree(p); fs.rmSync(p.dataDir, { recursive: true, force: true }); }
  return getPreview(id);
}

/** A process left from before a restart — only if it is still ours (its command runs in the preview's worktree). */
function killStale(p: Preview): void {
  if (!p.pid || process.platform === 'win32') return;
  try {
    const cmd = execFileSync('ps', ['-o', 'command=', '-g', String(p.pid)], { encoding: 'utf8', timeout: 5000 });
    const cwd = execFileSync('lsof', ['-a', '-p', String(p.pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8', timeout: 5000 });
    if (cmd.includes(p.worktree) || cwd.includes(p.worktree)) process.kill(-p.pid, 'SIGTERM');
  } catch { /* not running, or not ours */ }
}

/** Start it again from its commit (after a restart, or by hand); `fresh` re-seeds its data. */
export async function restartPreview(id: string, fresh = false): Promise<Preview> {
  const p = getPreview(id);
  if (!p) throw new TesterError('preview not found', 404);
  const r = running.get(id);
  if (r) { running.delete(id); killTree(r.tunnel); r.gate?.close(); killTree(r.app); }
  else killStale(p);
  setPreview(id, { status: 'starting', error: '', public_url: '', expires_at: new Date(Date.now() + PREVIEW_DAYS * 86_400_000).toISOString() });
  const job = build(id, { fresh }).catch((err) => setPreview(id, { status: 'failed', error: err instanceof Error ? err.message : String(err) })).finally(() => builds.delete(id));
  builds.set(id, job);
  return getPreview(id)!;
}

/** Expired previews go; live ones whose process is gone (a NeonCore restart) come back. */
export async function sweepPreviews(now = Date.now()): Promise<void> {
  const rows = (db.prepare(`SELECT * FROM tester_previews WHERE status IN ('starting', 'live')`).all() as Record<string, unknown>[]).map(toPreview);
  for (const p of rows) {
    if (Date.parse(p.expiresAt) < now) { await stopPreview(p.id); continue; }
    if (!running.has(p.id) && !builds.has(p.id)) {
      const project = getTesterProject(p.projectId);
      if (!project || project.revokedAt) { await stopPreview(p.id); continue; }
      await restartPreview(p.id, false);
    }
  }
}

export function stopAllPreviewProcesses(): void {
  for (const [, r] of running) { killTree(r.tunnel); r.gate?.close(); killTree(r.app); }
  running.clear();
}

// ── what the gate and the tester page need ───────────────────────────────────────────────

/** The cookie that says "this browser came in through a tester link" — bound to the preview and the current project key. */
export function gateToken(previewId: string, projectKey: string): string {
  return createHmac('sha256', projectKey).update(`preview:${previewId}`).digest('base64url').slice(0, 32);
}
export function gateTokenOk(previewId: string, project: TesterProject, token: string): boolean {
  return !!token && !project.revokedAt && same(token, gateToken(previewId, project.key));
}

/** Origins of a project's live previews — they may post feedback (routes/tester.ts CORS). */
export function previewOrigins(projectId: string): string[] {
  return livePreviews(projectId).flatMap((p) => { try { return [new URL(p.publicUrl).origin]; } catch { return []; } });
}

/** The link a tester opens: the preview's address with the project key (and their token) for the gate. */
export function previewLink(p: Preview, project: TesterProject, testerToken = ''): string {
  if (!p.publicUrl) return '';
  const u = new URL(project.recipe.path || '/', p.publicUrl);
  u.searchParams.set('nc_key', project.key);
  if (testerToken) u.searchParams.set('nc_tester', testerToken);
  return u.toString();
}

/** The preview of a feature on this Mac, if one is live — "Fixed — try it". */
export function previewForGoal(goalId: string): Preview | null {
  if (!goalId) return null;
  const r = db.prepare(`SELECT * FROM tester_previews WHERE feature_goal_id = ? AND status = 'live' ORDER BY created_at DESC LIMIT 1`).get(goalId) as Record<string, unknown> | undefined;
  return r ? toPreview(r) : null;
}
export const killTreeForTests = killTree;
