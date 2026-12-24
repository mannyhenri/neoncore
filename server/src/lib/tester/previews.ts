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
 *
 * THE STANDING PREVIEW ("Use the app") is the one that is not a feature's: the app as it is today —
 * the main branch, or for a project built in place its folder as last delivered. A project that
 * turns it on has exactly one; it does not expire, it is built again when the code moves, and it is
 * started again when its app stops (`ensureStanding`). A feature whose own preview is gone is
 * tested in it (deliveries.ts whereToTest), so a tester can come back at any time.
 *
 * A PREVIEW TESTERS ARE USING IS NOT TAKEN AWAY:
 *   · a new build of a feature is a NEW preview, in a folder of its own; the one testers have keeps
 *     serving until the new one is live, and stays the live one when the new build fails;
 *   · the app and a quick tunnel are separate processes that outlive NeonCore (detached.ts). After
 *     a NeonCore restart a preview whose app still runs is ADOPTED — its gate listens again on the
 *     same port, so the same address and the same tester cookie keep working. Only one whose app is
 *     gone is started again from its commit (its data kept).
 */
import { spawn, execFile, execFileSync, type ChildProcess } from 'child_process';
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
import { tunnelStatus, waitReachable, cloudflaredBin } from './tunnel.js';
import { pidAlive, commandOf, isQuickTunnelTo, follow, sizeOf } from './detached.js';
import { heldForEpic, epicOfGoal } from './epic-gate.js';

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
  pid: number; tunnelPid: number; status: PreviewStatus; error: string; publicUrl: string; log: string; createdAt: string; updatedAt: string; expiresAt: string;
  stage: PreviewStage | ''; stageAt: string;
  /** The project's standing preview — the app as it is today, not one feature's. */
  standing: boolean;
  /** Set when it is the one version of a finished epic (epic-delivery.ts): every feature of the epic is tested on it. */
  epicId: string;
}

const toPreview = (r: Record<string, unknown>): Preview => ({
  id: String(r.id), projectId: String(r.project_id), slug: String(r.slug), featureName: String(r.feature_name ?? ''),
  featureGoalId: String(r.feature_goal_id ?? ''), epicId: String(r.epic_id ?? ''), repoPath: String(r.repo_path), branch: String(r.branch ?? ''), commitSha: String(r.commit_sha ?? ''),
  sourceMachine: String(r.source_machine ?? ''), changes: String(r.changes ?? ''), worktree: String(r.worktree ?? ''), dataDir: String(r.data_dir ?? ''),
  port: Number(r.port) || 0, gatewayPort: Number(r.gateway_port) || 0, pid: Number(r.pid) || 0, tunnelPid: Number(r.tunnel_pid) || 0, status: String(r.status) as PreviewStatus,
  error: String(r.error ?? ''), publicUrl: String(r.public_url ?? ''), log: String(r.log ?? ''), createdAt: String(r.created_at),
  updatedAt: String(r.updated_at), expiresAt: String(r.expires_at),
  // A preview that went live before stages were recorded is at the last one.
  stage: (String(r.stage ?? '') || (r.status === 'live' ? 'live' : '')) as PreviewStage | '', stageAt: String(r.stage_at ?? ''),
  standing: Number(r.standing) === 1,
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
function setPreview(id: string, fields: Partial<Record<'status' | 'error' | 'public_url' | 'log' | 'commit_sha' | 'worktree' | 'data_dir' | 'port' | 'gateway_port' | 'pid' | 'tunnel_pid' | 'expires_at' | 'stage' | 'stage_at', unknown>>): void {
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

// ── processes ─────────────────────────────────────────────────────────────────────────
// What NeonCore holds of a preview. After a restart `app` and `tunnel` are null (they are not this
// process's children any more) and the row's pid / tunnel_pid say which processes they are.

interface Running { app: ChildProcess | null; gate: http.Server | null; tunnel: ChildProcess | null; log: string; unfollow: (() => void)[] }
const running = new Map<string, Running>();
const tail = (s: string, n = 3000) => s.slice(-n);
const appLogOf = (p: Preview) => `${p.worktree}.app.log`;
const tunnelLogOf = (p: Preview) => `${p.worktree}.tunnel.log`;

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

// A port is free when it is picked and taken when the app listens — seconds later, after its build.
// So picks happen one at a time, and a pick is held for a while: two builds never get the same one.
let picking: Promise<unknown> = Promise.resolve();
const held = new Map<number, number>();
function claimPort(start: number, avoid: ReadonlySet<number> = new Set()): Promise<number> {
  const job = picking.then(async () => {
    const now = Date.now();
    for (const [port, until] of held) if (until < now) held.delete(port);
    const port = await freePort(start, new Set([...portsInUse(), ...held.keys(), ...avoid]));
    held.set(port, now + 120_000);
    return port;
  });
  picking = job.catch(() => {});
  return job;
}

/** Does anything answer at `url`? Any HTTP response counts. */
async function answers(url: string): Promise<boolean> {
  try { const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(1500) }); await r.body?.cancel().catch(() => {}); return true; } catch { return false; }
}

function killTree(child: ChildProcess | null): void {
  if (!child?.pid || child.exitCode !== null) return;
  // The app and a quick tunnel each lead a process group of their own (detached); a child that does
  // not is signalled directly — a group signal to it reaches nobody and leaves it running.
  const signal = (sig: NodeJS.Signals) => {
    try { if (process.platform === 'win32') child.kill(sig); else process.kill(-pid, sig); }
    catch { try { child.kill(sig); } catch { /* gone */ } }
  };
  const pid = child.pid;
  signal('SIGTERM');
  setTimeout(() => { if (child.exitCode === null) signal('SIGKILL'); }, 3000).unref?.();
}

/** The same for a process known only by its pid (it was started before a NeonCore restart). */
function killGroup(pid: number): void {
  const signal = (sig: NodeJS.Signals) => { try { process.kill(-pid, sig); } catch { try { process.kill(pid, sig); } catch { /* gone */ } } };
  signal('SIGTERM');
  setTimeout(() => { if (pidAlive(pid)) signal('SIGKILL'); }, 3000).unref?.();
}

/** Is the row's pid still this preview's app? Only if what runs under it runs in the preview's worktree. */
function appIsOurs(p: Preview): boolean {
  if (!p.pid || !p.worktree || process.platform === 'win32' || !pidAlive(p.pid)) return false;
  if (commandOf(p.pid, true).includes(p.worktree)) return true;
  try { return execFileSync('lsof', ['-a', '-p', String(p.pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).includes(p.worktree); } catch { return false; }
}

/** Stop a preview's tunnel, gate and app — whether this process started them or an earlier one did. */
async function stopProcesses(p: Preview, r: Running | undefined): Promise<void> {
  for (const stop of r?.unfollow ?? []) stop();
  if (r?.tunnel) killTree(r.tunnel);
  else if (isQuickTunnelTo(p.tunnelPid, p.gatewayPort)) killGroup(p.tunnelPid);
  r?.gate?.close(); r?.gate?.closeAllConnections?.();
  if (r?.app) {
    const app = r.app;
    killTree(app);
    if (app.exitCode === null) await new Promise((res) => { const t = setTimeout(res, 3500); app.once('exit', () => { clearTimeout(t); res(null); }); });
  } else if (appIsOurs(p)) {
    killGroup(p.pid);
    for (const until = Date.now() + 3500; pidAlive(p.pid) && Date.now() < until;) await new Promise((res) => setTimeout(res, 50));
  }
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
  /** The finished epic this is the version of ('' = a feature's own, or by hand). */
  epicId?: string;
  /** The project's standing preview (ensureStanding starts it; nothing else should). */
  standing?: boolean;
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
  const standing = input.standing === true;
  const featureName = standing ? STANDING_NAME : String(input.featureName ?? '').trim().slice(0, 160) || branch.split('/').pop() || commit.slice(0, 8);
  let slug = standing ? standingSlug(input.projectId) : (slugify(featureName, 30) || 'preview').replace(/[^a-z0-9-]/g, '');
  // A preview is found by its slug (its address on a named tunnel; which build replaces which): a
  // feature that happens to be called "App" does not get the standing app's.
  if (!standing && (slug === 'app' || db.prepare('SELECT 1 FROM tester_previews WHERE slug = ? AND standing = 1 LIMIT 1').get(slug))) slug = `${slug}-feature`;

  // The same feature built again: earlier attempts that are not serving go now. The one testers are
  // using stays up until this build is live (build → retire), and stays for good if it fails.
  for (const old of listPreviews(input.projectId).filter((p) => p.slug === slug && p.status !== 'live')) await stopPreview(old.id);

  const id = randomUUID(); const t = nowIso();
  // A folder of its own per build: the build before it is still running out of its own.
  const base = path.join(previewsRoot(), input.projectId.slice(0, 8), `${slug}.${id.slice(0, 8)}`);
  db.prepare(`INSERT INTO tester_previews (id, project_id, slug, feature_name, feature_goal_id, repo_path, branch, commit_sha, source_machine, changes, worktree, data_dir, status, created_at, updated_at, expires_at, standing, epic_id)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'starting', ?, ?, ?, ?, ?)`)
    .run(id, input.projectId, slug, featureName, standing ? '' : input.featureGoalId ?? '', repoPath, branch, commit, String(input.sourceMachine ?? os.hostname()).slice(0, 80),
      String(input.changes ?? '').slice(0, 2000), base, `${base}.data`, t, t, new Date(Date.now() + PREVIEW_DAYS * 86_400_000).toISOString(), standing ? 1 : 0, standing ? '' : String(input.epicId ?? ''));
  atStage(id, 'code');
  launch(id, true);
  return getPreview(id)!;
}

/** Run a build in the background. One that fails leaves nothing running; one that was replaced or stopped says nothing. */
function launch(id: string, fresh: boolean): void {
  const job = build(id, { fresh }).catch(async (err) => {
    const r = running.get(id); const p = getPreview(id);
    if (err instanceof Replaced || !p || p.status === 'stopped') return;
    running.delete(id);
    await stopProcesses(p, r);
    setPreview(id, { status: 'failed', pid: 0, tunnel_pid: 0, error: err instanceof Error ? err.message : String(err) });
    console.warn(`[tester] preview ${p.slug} failed:`, err instanceof Error ? err.message : err);
  }).finally(() => builds.delete(id));
  builds.set(id, job);
}

/** This build is no longer the preview's: it was stopped, or started again, while it ran. */
class Replaced extends Error {}

/** Wait for a preview's build to settle (tests, and the route that starts one and wants the result). */
export function previewSettled(id: string): Promise<void> { return builds.get(id) ?? Promise.resolve(); }

function logTo(id: string, r: Running, s: string): void {
  r.log = tail(r.log + s);
  setPreview(id, { log: r.log });
}

async function build(id: string, opts: { fresh: boolean }): Promise<void> {
  let p = getPreview(id)!;
  const project = getTesterProject(p.projectId)!;
  const r: Running = { app: null, gate: null, tunnel: null, log: '', unfollow: [] };
  running.set(id, r);
  // Stopped or started again while it built: what this build started goes with it.
  const still = () => {
    if (running.get(id) === r) return;
    for (const stop of r.unfollow) stop();
    killTree(r.tunnel); killTree(r.app); r.gate?.close(); r.gate?.closeAllConnections?.();
    throw new Replaced();
  };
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

  let port = await claimPort(portStart());
  still();
  setPreview(id, { port });
  const cwd = project.recipe.dir ? path.join(p.worktree, project.recipe.dir) : p.worktree;
  const envFor = (appPort: number) => ({ ...checkEnv(), PORT: String(appPort), NEONCORE_PREVIEW: '1', NEONCORE_PREVIEW_DATA: p.dataDir, ...(project.recipe.backendUrl ? { BACKEND_URL: project.recipe.backendUrl } : {}) });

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
  still();

  // 3. Seed its data (once per build).
  if (opts.fresh && project.recipe.setup) {
    atStage(id, 'seed');
    logTo(id, r, `$ ${project.recipe.setup}\n`);
    const out = await new Promise<{ status: number | null; text: string }>((resolve) => {
      const child = spawn(project.recipe.setup, { cwd, shell: true, env: envFor(port), stdio: ['ignore', 'pipe', 'pipe'] });
      let text = ''; const take = (b: Buffer) => { text = tail(text + b.toString(), 20_000); };
      child.stdout?.on('data', take); child.stderr?.on('data', take);
      const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 10 * 60_000);
      child.on('error', (err) => { clearTimeout(timer); resolve({ status: null, text: text + String(err) }); });
      child.on('close', (code) => { clearTimeout(timer); resolve({ status: code, text }); });
    });
    logTo(id, r, out.text);
    if (out.status !== 0) throw new TesterError(`the setup command failed (exit ${out.status ?? 'timeout'}) — see the preview's log`);
    still();
  }

  // 4. The app — a process of its own, its output in a file, so it outlives a NeonCore restart.
  atStage(id, 'start');
  const appLog = appLogOf(p);
  const tried = new Set<number>();
  for (let attempt = 1; ; attempt++) {
    const from = sizeOf(appLog);
    logTo(id, r, `$ ${project.recipe.command}   (PORT=${port})\n`);
    const out = fs.openSync(appLog, 'a');
    const app = spawn(project.recipe.command, { cwd, shell: true, env: envFor(port), detached: process.platform !== 'win32', stdio: ['ignore', out, out] });
    fs.closeSync(out);
    r.app = app;
    setPreview(id, { pid: app.pid ?? 0 });
    const unfollow = follow(appLog, (s) => logTo(id, r, s), from);
    r.unfollow.push(unfollow);
    app.on('exit', (code) => {
      if (running.get(id)?.app !== app) return;
      const now = getPreview(id);
      if (now && now.status === 'live') setPreview(id, { status: 'failed', error: `the app stopped (exit ${code ?? 'signal'}) — see the log` });
    });
    const landing = `http://127.0.0.1:${port}${project.recipe.path}`;
    const deadline = Date.now() + project.recipe.waitSec * 1000;
    let exited = false;
    while (!(await answers(landing)) || app.exitCode !== null) {
      still();
      // Something answering while OUR app has exited is another program on the port — not the preview.
      if (app.exitCode !== null) { exited = true; break; }
      if (Date.now() > deadline) { killTree(app); throw new TesterError(`the app did not answer on ${landing} within ${project.recipe.waitSec}s`); }
      await new Promise((res) => setTimeout(res, 300));
    }
    still();
    if (!exited) break;
    unfollow();
    // The port was free when it was picked; another program took it while the app was getting ready.
    let said = '';
    try { said = fs.readFileSync(appLog, 'utf8').slice(from); } catch { /* no output */ }
    if (attempt >= 3 || !/EADDRINUSE|address already in use/i.test(said)) throw new TesterError(`the app exited (code ${app.exitCode}) before it answered on ${landing}`);
    tried.add(port);
    const next = await claimPort(portStart(), tried);
    logTo(id, r, `port ${port} was taken by another program before the app could use it — starting it on ${next}\n`);
    port = next;
    setPreview(id, { port });
  }

  // 5. The gate, and an address.
  atStage(id, 'address');
  const { createGate } = await import('./preview-gate.js');
  const gatewayPort = await claimPort(port + 1);
  still();
  const gate = createGate(id);
  await new Promise<void>((resolve, reject) => { gate.once('error', reject); gate.listen(gatewayPort, '0.0.0.0', () => resolve()); });
  r.gate = gate;
  setPreview(id, { gateway_port: gatewayPort });
  p = getPreview(id)!;
  const url = await exposeUrl(p, r);
  still();
  setPreview(id, { status: 'live', error: '', public_url: url, stage: 'live', stage_at: nowIso() });
  logTo(id, r, `live at ${url}\n`);
  // Now — and only now — the build it replaces is retired.
  for (const old of listPreviews(p.projectId).filter((o) => o.slug === p.slug && o.id !== id && o.status !== 'starting')) {
    await stopPreview(old.id);
    logTo(id, r, `replaced the build of ${old.createdAt}\n`);
  }
  // A feature built in place is now what the project's folder holds: the standing app follows it.
  if (!p.standing) void ensureStanding(p.projectId);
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
      // Its own process, its output in a file: the address outlives a NeonCore restart (detached.ts).
      const file = tunnelLogOf(p);
      fs.writeFileSync(file, '');
      const out = fs.openSync(file, 'a');
      const child = spawn(cloudflaredBin(), ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${p.gatewayPort}`], { detached: process.platform !== 'win32', stdio: ['ignore', out, out] });
      fs.closeSync(out);
      child.on('error', () => { /* cloudflared is not installed: it "exits" below */ });
      r.tunnel = child;
      setPreview(p.id, { tunnel_pid: child.pid ?? 0 });
      const url = await new Promise<string>((resolve) => {
        let said = '';
        const finish = (u: string) => { clearTimeout(done); stop(); resolve(u); };
        const done = setTimeout(() => finish(''), 25_000);
        const stop = follow(file, (s) => { said = tail(said + s, 8000); const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(said); if (m) finish(m[0]); }, 0, 150);
        child.on('exit', () => finish(''));
        child.on('error', () => finish(''));
      });
      if (!url) { logTo(p.id, r, 'the quick tunnel did not print an address\n'); killTree(child); continue; }
      logTo(p.id, r, `address ${url} — waiting for it to come online\n`);
      if (await waitReachable(url, { alive: () => child.exitCode === null && running.get(p.id) === r })) { logTo(p.id, r, 'the address is online\n'); return url; }
      logTo(p.id, r, `${url} never came online${attempt < 2 ? ' — asking for another address' : ''}\n`);
      killTree(child);
    }
    r.tunnel = null;
    setPreview(p.id, { tunnel_pid: 0 });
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
  await stopProcesses(p, r);
  setPreview(id, { status: 'stopped', pid: 0, tunnel_pid: 0 });
  if (!opts.keepFiles) {
    removeWorktree(p); fs.rmSync(p.dataDir, { recursive: true, force: true });
    for (const f of [appLogOf(p), tunnelLogOf(p)]) fs.rmSync(f, { force: true });
  }
  return getPreview(id);
}

/** Is this preview answering testers right now? */
function serving(p: Preview): boolean {
  const r = running.get(p.id);
  return p.status === 'live' && !!r?.gate && (r.app ? r.app.exitCode === null : appIsOurs(p));
}

/**
 * Start it again from its commit (by hand, or after a restart found its app gone); `fresh` re-seeds
 * its data. Fresh data for a preview that is SERVING is a new build beside it — testers keep the one
 * they have until the new one is live. Without `fresh` the app is stopped first: the same data cannot
 * be run by two copies of the app.
 */
export async function restartPreview(id: string, fresh = false): Promise<Preview> {
  const p = getPreview(id);
  if (!p) throw new TesterError('preview not found', 404);
  const held = heldNote(p);
  if (held) throw new TesterError(held, 409);
  if (fresh && serving(p)) {
    return startPreview({ projectId: p.projectId, repoPath: p.repoPath, branch: p.branch, commit: p.commitSha, featureName: p.featureName,
      featureGoalId: p.featureGoalId, epicId: p.epicId, changes: p.changes, sourceMachine: p.sourceMachine, standing: p.standing });
  }
  const r = running.get(id);
  running.delete(id);
  await stopProcesses(p, r);
  setPreview(id, { status: 'starting', error: '', public_url: '', pid: 0, tunnel_pid: 0, expires_at: new Date(Date.now() + PREVIEW_DAYS * 86_400_000).toISOString() });
  launch(id, fresh);
  return getPreview(id)!;
}

/**
 * After a NeonCore restart: take a live preview back as it is. Its app never stopped; the gate (part
 * of NeonCore) listens again on the port it had, so the address and every tester's cookie still work.
 * A quick tunnel that also survived keeps its address; one that did not is replaced, the app untouched.
 * False when the app is gone or is not ours any more — then it has to be started again.
 */
/**
 * A feature's own preview while its epic is still open (epic-gate.ts): testers get the epic whole, so
 * this one has nobody to serve. The sentence the owner reads, or '' when the preview may run.
 */
function heldNote(p: Preview): string {
  if (p.standing || !p.featureGoalId || !heldForEpic(p.featureGoalId)) return '';
  return `Testers get the epic "${epicOfGoal(p.featureGoalId)?.name ?? ''}" whole, once every feature in it is done — this feature has no preview of its own until then.`;
}

async function adopt(p: Preview): Promise<boolean> {
  const project = getTesterProject(p.projectId);
  if (!project || p.status !== 'live' || !p.port || !p.gatewayPort || !appIsOurs(p)) return false;
  if (!(await answers(`http://127.0.0.1:${p.port}${project.recipe.path}`))) return false;
  const { createGate } = await import('./preview-gate.js');
  const gate = createGate(p.id);
  try { await new Promise<void>((resolve, reject) => { gate.once('error', reject); gate.listen(p.gatewayPort, '0.0.0.0', () => resolve()); }); }
  catch { return false; }   // something else has the gate's port now
  const r: Running = { app: null, gate, tunnel: null, log: p.log, unfollow: [] };
  running.set(p.id, r);
  r.unfollow.push(follow(appLogOf(p), (s) => logTo(p.id, r, s), sizeOf(appLogOf(p))));
  logTo(p.id, r, 'NeonCore restarted — this preview kept running\n');
  const quick = /\.trycloudflare\.com$/.test((() => { try { return new URL(p.publicUrl).hostname; } catch { return ''; } })());
  if (quick && !isQuickTunnelTo(p.tunnelPid, p.gatewayPort)) {
    // Its tunnel did not survive: a new address is the only way back, and only the address changes.
    setPreview(p.id, { tunnel_pid: 0 });
    const job = exposeUrl(p, r).then((url) => { if (running.get(p.id) === r) { setPreview(p.id, { public_url: url }); logTo(p.id, r, `its tunnel was gone — now at ${url}\n`); } })
      .catch(() => {}).finally(() => builds.delete(p.id));
    builds.set(p.id, job);
  }
  return true;
}

/**
 * Expired previews go (the standing one does not expire). After a NeonCore restart, live ones are
 * adopted — or, their app gone, started again. Then each project's standing preview is brought up
 * to date.
 */
export async function sweepPreviews(now = Date.now()): Promise<void> {
  const rows = (db.prepare(`SELECT * FROM tester_previews WHERE status IN ('starting', 'live')`).all() as Record<string, unknown>[]).map(toPreview);
  for (const p of rows) {
    if (!p.standing && Date.parse(p.expiresAt) < now) { await stopPreview(p.id); continue; }
    // Held for its epic: taken down, whether this process started it or a NeonCore before it did.
    const held = heldNote(p);
    if (held && !builds.has(p.id)) { await stopPreview(p.id); setPreview(p.id, { error: held }); continue; }
    const r = running.get(p.id);
    if (r || builds.has(p.id)) {
      // An adopted app is not this process's child: nobody tells us when it stops.
      if (r && !r.app && p.status === 'live' && !builds.has(p.id) && !pidAlive(p.pid)) setPreview(p.id, { status: 'failed', error: 'the app stopped — see the log' });
      continue;
    }
    const project = getTesterProject(p.projectId);
    if (!project || project.revokedAt) { await stopPreview(p.id); continue; }
    if (await adopt(p)) continue;
    await restartPreview(p.id, false);
  }
  const keeping = db.prepare(`SELECT project_id AS id FROM tester_projects WHERE preview_standing = 1
                              UNION SELECT project_id FROM tester_previews WHERE standing = 1 AND status != 'stopped'`).all() as { id: string }[];
  for (const k of keeping) await ensureStanding(k.id, now);
}

// ── the standing preview: the app as it is today ─────────────────────────────────────────

export const STANDING_NAME = 'The app today';

/**
 * Its address: "app". A preview is found by its slug alone on a named tunnel (preview-gate.ts), so
 * a second project keeping one gets "<its name>-app" — and each keeps the one it first had.
 */
function standingSlug(projectId: string): string {
  const mine = db.prepare('SELECT slug FROM tester_previews WHERE project_id = ? AND standing = 1 ORDER BY created_at DESC LIMIT 1').get(projectId) as { slug: string } | undefined;
  if (mine) return mine.slug;
  if (!db.prepare(`SELECT 1 FROM tester_previews WHERE slug = 'app' AND project_id != ? LIMIT 1`).get(projectId)) return 'app';
  const name = (db.prepare('SELECT name FROM projects WHERE id = ?').get(projectId) as { name?: string } | undefined)?.name ?? '';
  return `${(slugify(name, 24) || projectId.slice(0, 8)).replace(/[^a-z0-9-]/g, '')}-app`;
}

/** The branch the app is released from: origin's default, else main / master, else the one checked out. */
function mainBranch(repo: string): string {
  try { const h = git(repo, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], 10_000); if (h.startsWith('origin/')) return h.slice(7); } catch { /* origin names none */ }
  for (const b of ['main', 'master']) if (refExists(repo, `refs/remotes/origin/${b}`) || refExists(repo, `refs/heads/${b}`)) return b;
  try { return git(repo, ['branch', '--show-current'], 10_000); } catch { return ''; }
}

function isAncestor(repo: string, older: string, newer: string): boolean {
  try { git(repo, ['merge-base', '--is-ancestor', older, newer], 10_000); return true; } catch { return false; }
}

/**
 * The commit the standing preview should be running:
 *   · the main branch — origin's, or this folder's when it is ahead (committed here, not pushed);
 *   · or the newest delivery made from that branch that has it all and more: a feature built in
 *     place is a snapshot of the folder (hub.ts folderCommit), with every change not committed yet.
 */
function standingCommit(projectId: string, repo: string, branch: string): string {
  const rev = (ref: string) => { try { return git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], 10_000); } catch { return ''; } };
  const remote = rev(`refs/remotes/origin/${branch}`); const local = rev(`refs/heads/${branch}`);
  const head = remote && local ? (isAncestor(repo, remote, local) ? local : remote) : remote || local;
  if (!head) return '';
  const trim = (s: string) => s.replace(/\/+$/, '');
  // Only a build that went live counts: one that failed is not what the standing app should become.
  const last = (db.prepare(`SELECT commit_sha, repo_path FROM tester_previews WHERE project_id = ? AND standing = 0 AND branch = ? AND commit_sha != ''
                            AND (status = 'live' OR (status = 'stopped' AND stage = 'live')) ORDER BY created_at DESC`).all(projectId, branch) as { commit_sha: string; repo_path: string }[])
    .find((r) => trim(r.repo_path) === trim(repo));
  return last && last.commit_sha !== head && isAncestor(repo, head, last.commit_sha) ? last.commit_sha : head;
}

const standingJobs = new Map<string, Promise<void>>();

/**
 * Bring a project's standing preview to what its settings say: none when it is off; when it is on,
 * one running the commit of `standingCommit`. A new commit is a new build beside the one testers
 * are in, which is retired when the new one is live (and kept when it fails — a failed build is not
 * tried again until the code moves). One whose app stopped is started again, at most every 5 minutes.
 * Called when the setting changes, when a feature's preview goes live, and by every sweep.
 */
export function ensureStanding(projectId: string, now = Date.now()): Promise<void> {
  // One at a time per project: two callers must not start two builds.
  const job = (standingJobs.get(projectId) ?? Promise.resolve()).then(() => standingNow(projectId, now))
    .catch((err) => console.warn('[tester] standing preview:', err instanceof Error ? err.message : err));
  standingJobs.set(projectId, job);
  void job.finally(() => { if (standingJobs.get(projectId) === job) standingJobs.delete(projectId); });
  return job;
}

async function standingNow(projectId: string, now: number): Promise<void> {
  const project = getTesterProject(projectId);
  const have = listPreviews(projectId).filter((p) => p.standing);   // newest first
  if (!project || project.revokedAt || !project.standing) { for (const p of have) await stopPreview(p.id); return; }
  if (!project.recipe.command) return;
  const repo = projectRepoPaths(projectId).find((r) => fs.existsSync(r));
  if (!repo) return;
  const branch = mainBranch(repo);
  if (!branch) return;
  // Not execFileSync: a slow remote must not hold up the server.
  await new Promise<void>((resolve) => { execFile('git', ['fetch', '--quiet', 'origin', branch], { cwd: repo, timeout: 60_000 }, () => resolve()); });
  const target = standingCommit(projectId, repo, branch);
  if (!target) return;
  const top = have[0];
  if (top?.commitSha === target) {
    const stoppedAfterLive = top.status === 'failed' && top.stage === 'live';
    if (stoppedAfterLive && now - Date.parse(top.updatedAt) > 5 * 60_000) await restartPreview(top.id, false);
    return;
  }
  await startPreview({ projectId, repoPath: repo, branch, commit: target, standing: true });
}

/** NeonCore is going down: let go of the previews WITHOUT stopping them — the next start adopts them. */
export function releasePreviewProcesses(): void {
  for (const [, r] of running) { for (const stop of r.unfollow) stop(); r.gate?.close(); r.gate?.closeAllConnections?.(); }
  running.clear(); builds.clear();
}

/** Stop every preview's processes (tests). */
export function stopAllPreviewProcesses(): void {
  for (const [id, r] of running) {
    for (const stop of r.unfollow) stop();
    killTree(r.tunnel); r.gate?.close(); r.gate?.closeAllConnections?.();
    if (r.app) killTree(r.app); else { const p = getPreview(id); if (p && appIsOurs(p)) killGroup(p.pid); if (p && isQuickTunnelTo(p.tunnelPid, p.gatewayPort)) killGroup(p.tunnelPid); }
  }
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
