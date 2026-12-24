/**
 * STAGE 3 — THE HUB BUILDS TESTER VERSIONS ITSELF. No CI, nothing billed: when a feature is delivered
 * (on the hub, or on a linked Mac that tells the hub), the hub fetches the pushed branch into a
 * throwaway worktree and builds every platform the project turned on, ONE BUILD AT A TIME (they are
 * heavy), then serves the results (lib/tester/releases.ts).
 *
 *   mac       npx tauri build --target universal-apple-darwin|aarch64-apple-darwin --bundles app,dmg
 *   windows   npx tauri build --target x86_64-pc-windows-msvc --runner cargo-xwin --bundles nsis
 *             (Tauri's cross-compile from macOS: experimental; needs cargo-xwin, nsis, llvm)
 *   android   the owner's command → an .apk in $NEONCORE_OUT
 *   ios       the owner's command → an .ipa in $NEONCORE_OUT → xcrun altool --upload-app (TestFlight)
 *   ios-sim   the owner's command → a simulator .app in $NEONCORE_OUT
 *
 * Tauri gets its tester settings with --config (a JSON merged over tauri.conf.json — nothing in the
 * repo is changed): the version, createUpdaterArtifacts, and the updater pointed at this hub.
 * Signing stays on the hub: the Tauri key is READ from the path in the settings, its password and
 * Apple notarization come from NeonCore's own environment, the certificate from the keychain.
 *
 * Owner commands get: NEONCORE_VERSION (1.4.0-tester.3), NEONCORE_BASE_VERSION (1.4.0),
 * NEONCORE_BUILD_NUMBER (3, always increasing — Android versionCode, iOS CFBundleVersion), NEONCORE_OUT.
 */
import { installCommand } from '../qa/checkout.js';
import { spawn, execFileSync } from 'child_process';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { checkEnv } from '../repo-access.js';
import { createDetachedWorktree } from '../worktree.js';
import { getServerBaseUrl } from '../server-url.js';
import { getTesterProject, TesterError, type TesterProject } from './store.js';
import { publicTesterBase } from './tunnel.js';
import { hubRepoFor } from './previews.js';
import { buildsAnything, type BuildSettings } from './build-settings.js';
import { detectBuilds, appleIdentityHere } from './build-detect.js';
import {
  createRelease, getRelease, setRelease, releaseDir, releasesRoot, type Release, type ReleaseFile, type TargetName, type TargetRun,
} from './releases.js';

// ── running commands (injectable for tests) ─────────────────────────────────────────────

export type BuildShell = (command: string, opts: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; onOutput: (s: string) => void }) => Promise<number | null>;
const realShell: BuildShell = (command, opts) => new Promise((resolve) => {
  const child = spawn(command, { cwd: opts.cwd, env: opts.env, shell: '/bin/zsh', detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const timer = setTimeout(() => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* gone */ } }, opts.timeoutMs);
  child.stdout?.on('data', (b: Buffer) => opts.onOutput(b.toString()));
  child.stderr?.on('data', (b: Buffer) => opts.onOutput(b.toString()));
  child.on('error', (err) => { opts.onOutput(`${err.message}\n`); });
  child.on('close', (code) => { clearTimeout(timer); resolve(code); });
});
let shell: BuildShell = realShell;
export function setBuildShellForTests(s: BuildShell | null): void { shell = s ?? realShell; }

const BUILD_TIMEOUT_MS = Number(process.env.NEONCORE_BUILD_TIMEOUT_MIN || 60) * 60_000;
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const home = (p: string) => p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p;

// ── what to build ───────────────────────────────────────────────────────────────────────

export function targetsOf(b: BuildSettings): TargetName[] {
  const t: TargetName[] = [];
  if (b.desktop.enabled && b.desktop.mac) t.push('mac');
  if (b.desktop.enabled && b.desktop.windows) t.push('windows');
  if (b.android.enabled && b.android.command) t.push('android');
  if (b.ios.enabled && b.ios.command) t.push('ios');
  if (b.sims.ios && b.sims.iosCommand) t.push('ios-sim');
  return t;
}

export interface BuildInput {
  projectId: string; branch: string;
  /** The exact commit to build (a feature built in the project's own folder); else the branch's newest. */
  commit?: string;
  /** The clone on this Mac; else found by remote / repo name (a build sent from another Mac). */
  repoPath?: string; remote?: string; repoName?: string;
  featureName?: string; featureGoalId?: string; changes?: string;
  /** The finished epic this is the build of (epic-delivery.ts). */
  epicId?: string;
}

let queue: Promise<void> = Promise.resolve();
const jobs = new Map<string, Promise<void>>();
/** Wait for a release's build to finish (tests, and anything that wants the result). */
export function buildSettled(id: string): Promise<void> { return jobs.get(id) ?? Promise.resolve(); }

/**
 * A feature was delivered (or the owner pressed Build): queue a release. null when this project
 * builds nothing. A branch this Mac cannot find is recorded on the release, not thrown away.
 */
export function requestBuild(input: BuildInput): Release | null {
  const p = getTesterProject(input.projectId);
  if (!p || p.revokedAt || !buildsAnything(p.builds)) return null;
  const branch = String(input.branch ?? '').trim();
  if (!branch || !/^[\w./-]+$/.test(branch)) throw new TesterError('name the pushed branch to build', 400);
  let repoPath = input.repoPath ?? '';
  let findError = '';
  if (!repoPath) { try { repoPath = hubRepoFor(input.projectId, input.remote ?? '', input.repoName ?? ''); } catch (err) { findError = err instanceof Error ? err.message : String(err); } }
  const rel = createRelease(input.projectId, {
    featureName: input.featureName || branch.split('/').pop(), featureGoalId: input.featureGoalId, epicId: input.epicId, branch, repoPath, notes: input.changes, targets: targetsOf(p.builds),
  });
  const commit = String(input.commit ?? '').trim();
  if (commit && !/^[0-9a-f]{7,40}$/i.test(commit)) throw new TesterError('that is not a commit', 400);
  if (commit) setRelease(rel.id, { commitSha: commit });
  if (findError) return setRelease(rel.id, { status: 'failed', error: findError });
  const job = queue.then(() => runRelease(rel.id)).catch((err) => {
    setRelease(rel.id, { status: 'failed', error: err instanceof Error ? err.message : String(err) });
  }).finally(() => jobs.delete(rel.id));
  queue = job;
  jobs.set(rel.id, job);
  return getRelease(rel.id);
}

// ── one release ─────────────────────────────────────────────────────────────────────────

function git(cwd: string, args: string[], timeout = 120_000): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function runRelease(id: string): Promise<void> {
  let rel = getRelease(id)!;
  const project = getTesterProject(rel.projectId);
  if (!project || project.revokedAt) { setRelease(id, { status: 'failed', error: 'testing was turned off before the build started' }); return; }
  setRelease(id, { status: 'building' });

  // The code: the pushed branch (or the local one, when it was built right here and not pushed yet).
  try { git(rel.repoPath, ['fetch', '--quiet', 'origin', rel.branch]); } catch { /* not pushed, or offline: the local branch */ }
  let sha = '';
  for (const ref of rel.commitSha ? [rel.commitSha] : [`origin/${rel.branch}`, rel.branch]) { try { sha = git(rel.repoPath, ['rev-parse', '--verify', `${ref}^{commit}`]); break; } catch { /* next */ } }
  if (!sha) { setRelease(id, { status: 'failed', error: `${rel.branch} is not on this Mac — was it pushed? (git push -u origin ${rel.branch})` }); return; }
  const wt = path.join(releasesRoot(), 'work', id);
  fs.rmSync(wt, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(wt), { recursive: true });
  createDetachedWorktree(rel.repoPath, wt, sha);
  rel = setRelease(id, { commitSha: sha });

  const files: ReleaseFile[] = [];
  try {
    for (const t of rel.targets) {
      const out = await runTarget(rel, project, t.target, wt);
      files.push(...out);
    }
  } finally {
    try { git(rel.repoPath, ['worktree', 'remove', '--force', wt], 120_000); } catch { /* gone */ }
    fs.rmSync(wt, { recursive: true, force: true });
    try { git(rel.repoPath, ['worktree', 'prune'], 30_000); } catch { /* nothing */ }
    fs.rmSync(path.join(releasesRoot(), 'out', id), { recursive: true, force: true });
  }
  const after = getRelease(id)!;
  const failed = after.targets.filter((t) => t.status === 'failed');
  setRelease(id, {
    files,
    status: files.length ? 'ready' : 'failed',
    error: failed.length ? failed.map((t) => `${t.target}: ${t.error}`).join(' · ') : files.length ? '' : 'nothing was built',
  });
}

/** Update one target's row; its log is kept to the last 20 KB and written at most every 2 s. */
function targetUpdater(id: string, name: TargetName) {
  let log = ''; let last = 0;
  const write = (patch: Partial<TargetRun>, force = false) => {
    if (!force && Date.now() - last < 2000) return;
    last = Date.now();
    const rel = getRelease(id)!;
    setRelease(id, { targets: rel.targets.map((t) => t.target === name ? { ...t, ...patch, log } : t) });
  };
  return {
    out(s: string) { log = (log + s).slice(-20_000); write({}); },
    set(patch: Partial<TargetRun>) { write(patch, true); },
    get log() { return log; },
  };
}

async function runTarget(rel: Release, project: TesterProject, target: TargetName, wt: string): Promise<ReleaseFile[]> {
  const u = targetUpdater(rel.id, target);
  u.set({ status: 'building', startedAt: new Date().toISOString(), error: '' });
  try {
    const files = await (target === 'mac' || target === 'windows' ? buildTauri(rel, project, target, wt, u.out)
      : target === 'android' ? buildAndroid(rel, project, wt, u.out)
        : target === 'ios' ? buildIos(rel, project, wt, u.out)
          : buildIosSim(rel, project, wt, u.out));
    u.set({ status: 'done', finishedAt: new Date().toISOString() });
    return files;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    u.out(`\n✗ ${msg}\n`);
    u.set({ status: 'failed', error: msg, finishedAt: new Date().toISOString() });
    return [];
  }
}

async function run(command: string, cwd: string, env: NodeJS.ProcessEnv, out: (s: string) => void, what: string): Promise<void> {
  out(`$ ${command}\n`);
  const code = await shell(command, { cwd, env, timeoutMs: BUILD_TIMEOUT_MS, onOutput: out });
  if (code !== 0) throw new TesterError(`${what} failed (${code === null ? `stopped after ${BUILD_TIMEOUT_MS / 60_000} min` : `exit ${code}`}) — see its log`);
}

function walk(dir: string, opts: { into?: (name: string) => boolean } = {}): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return opts.into && !opts.into(e.name) ? [p + path.sep] : walk(p, opts);
    return e.isFile() ? [p] : [];
  });
}

function sizeOf(p: string): number {
  const st = fs.statSync(p);
  return st.isDirectory() ? fs.readdirSync(p).reduce((n, f) => n + sizeOf(path.join(p, f)), 0) : st.size;
}

/** Copy a built file (or .app folder) into the release, named <platform>-<file>. */
function keep(rel: Release, src: string, platform: string, role: ReleaseFile['role'], signature = ''): ReleaseFile {
  const clean = src.replace(/[\\/]+$/, '');
  const name = `${platform}-${path.basename(clean)}`;
  const dest = path.join(releaseDir(rel.id), name);
  fs.mkdirSync(releaseDir(rel.id), { recursive: true });
  const isDir = fs.statSync(clean).isDirectory();
  if (isDir) fs.cpSync(clean, dest, { recursive: true }); else fs.copyFileSync(clean, dest);
  const sha256 = isDir ? '' : createHash('sha256').update(fs.readFileSync(dest)).digest('hex');
  return { platform, role, name, bytes: sizeOf(dest), sha256, signature };
}

/** The hub's tester address for a project — where installed apps ask for updates. */
export function hubBase(p: TesterProject): string { return `${publicTesterBase() || getServerBaseUrl()}/api/t/${p.key}`; }

function ownerEnv(rel: Release, outDir: string): NodeJS.ProcessEnv {
  return { ...checkEnv(), NEONCORE_VERSION: rel.version, NEONCORE_BASE_VERSION: rel.version.replace(/-tester\.\d+$/, ''), NEONCORE_BUILD_NUMBER: String(rel.seq), NEONCORE_OUT: outDir };
}
function freshOut(rel: Release, target: string): string {
  const d = path.join(releasesRoot(), 'out', rel.id, target);
  fs.rmSync(d, { recursive: true, force: true });
  fs.mkdirSync(d, { recursive: true });
  return d;
}

// ── desktop: Tauri ──────────────────────────────────────────────────────────────────────

async function buildTauri(rel: Release, project: TesterProject, target: 'mac' | 'windows', wt: string, out: (s: string) => void): Promise<ReleaseFile[]> {
  const d = project.builds.desktop;
  // The owner's folder when one is set; else wherever this checkout keeps src-tauri.
  const appDir = d.appDir || detectBuilds(wt).tauriDir || '';
  const appRoot = path.join(wt, appDir);
  const tauriDir = path.join(appRoot, 'src-tauri');
  if (!['tauri.conf.json', 'tauri.conf.json5', 'Tauri.toml'].some((f) => fs.existsSync(path.join(tauriDir, f)))) {
    throw new TesterError(d.appDir ? `no src-tauri/tauri.conf.json in ${d.appDir} — set the app folder (Testers → Builds)` : 'this branch has no Tauri app (no src-tauri/tauri.conf.json) — turn the desktop build off (Testers → Builds)');
  }
  // Updates need the Tauri signing key; without it, testers still get installers.
  const keyPath = d.signingKeyPath ? home(d.signingKeyPath) : '';
  if (keyPath && !fs.existsSync(keyPath)) throw new TesterError(`the signing key is not at ${d.signingKeyPath} on this Mac`);
  const updates = !!(keyPath && d.updaterPubkey);
  if (!updates) out('note: no updater key set — testers get installers, but installed apps will not update themselves\n');
  const cfg = {
    version: rel.version,
    bundle: { createUpdaterArtifacts: updates },
    ...(updates ? { plugins: { updater: { pubkey: d.updaterPubkey, endpoints: [`${hubBase(project)}/updates/{{target}}/{{arch}}/{{current_version}}`] } } } : {}),
  };
  fs.mkdirSync(releaseDir(rel.id), { recursive: true });
  const cfgPath = path.join(releaseDir(rel.id), `tauri.${target}.json`);
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));

  const triple = target === 'windows' ? 'x86_64-pc-windows-msvc' : d.mac === 'universal' ? 'universal-apple-darwin' : 'aarch64-apple-darwin';
  const platform = target === 'windows' ? 'windows-x86_64' : d.mac === 'universal' ? 'darwin-universal' : 'darwin-aarch64';
  // One cargo cache per project, kept between builds: a rebuild is minutes, not a cold compile.
  const cargoTarget = path.join(releasesRoot(), 'cache', rel.projectId.slice(0, 12), 'cargo');
  const bundleDir = path.join(cargoTarget, triple, 'release', 'bundle');
  fs.rmSync(bundleDir, { recursive: true, force: true });
  const env: NodeJS.ProcessEnv = { ...checkEnv(), CARGO_TARGET_DIR: cargoTarget };
  if (updates) env.TAURI_SIGNING_PRIVATE_KEY = fs.readFileSync(keyPath, 'utf8').trim();
  if (target === 'mac') {
    const identity = d.appleIdentity || appleIdentityHere();
    env.APPLE_SIGNING_IDENTITY = identity || '-';
    out(identity ? `signing with ${identity}\n` : 'note: no Developer ID Application identity in this Mac\'s keychain — the app is ad-hoc signed; testers must right-click → Open the first time\n');
  }
  const install = installCommand(appRoot);
  const cmd = [
    install,
    `npx tauri build --ci --target ${triple} --config ${q(cfgPath)} --bundles ${target === 'mac' ? 'app,dmg' : 'nsis'}${target === 'windows' ? ' --runner cargo-xwin' : ''}`,
  ].filter(Boolean).join(' && ');
  await run(cmd, appRoot, env, out, `the ${target === 'mac' ? 'Mac' : 'Windows'} build`);

  const files: ReleaseFile[] = [];
  const all = walk(bundleDir, { into: (n) => !n.endsWith('.app') });
  const find = (re: RegExp) => all.find((f) => re.test(path.basename(f.replace(/[\\/]+$/, ''))));
  if (target === 'mac') {
    const dmg = find(/\.dmg$/);
    if (dmg) files.push(keep(rel, dmg, platform, 'installer'));
    const upd = find(/\.app\.tar\.gz$/);
    if (upd && updates && fs.existsSync(`${upd}.sig`)) files.push(keep(rel, upd, platform, 'update', fs.readFileSync(`${upd}.sig`, 'utf8').trim()));
  } else {
    const exe = find(/-setup\.exe$/);
    if (exe) {
      files.push(keep(rel, exe, platform, 'installer'));
      if (updates && fs.existsSync(`${exe}.sig`)) files.push({ ...files[files.length - 1], role: 'update', signature: fs.readFileSync(`${exe}.sig`, 'utf8').trim() });
    }
  }
  if (!files.some((f) => f.role === 'installer')) throw new TesterError(`the build finished but left no ${target === 'mac' ? '.dmg' : '-setup.exe'} in ${path.relative(releasesRoot(), bundleDir)}`);
  return files;
}

// ── phones: the owner's commands ─────────────────────────────────────────────────────────

function findIn(dir: string, re: RegExp, opts: { dirs?: boolean } = {}): string | null {
  const all = walk(dir, { into: (n) => !(opts.dirs && re.test(n)) });
  return all.find((f) => re.test(path.basename(f.replace(/[\\/]+$/, '')))) ?? null;
}

async function buildAndroid(rel: Release, project: TesterProject, wt: string, out: (s: string) => void): Promise<ReleaseFile[]> {
  const a = project.builds.android;
  const outDir = freshOut(rel, 'android');
  await run(a.command, path.join(wt, a.dir || detectBuilds(wt).androidDir || ''), ownerEnv(rel, outDir), out, 'the Android build');
  const apk = findIn(outDir, /\.apk$/i);
  if (!apk) throw new TesterError('the Android build finished but put no .apk in $NEONCORE_OUT');
  return [keep(rel, apk, 'android', 'installer')];
}

async function buildIos(rel: Release, project: TesterProject, wt: string, out: (s: string) => void): Promise<ReleaseFile[]> {
  const i = project.builds.ios;
  if (!i.apiKeyId || !i.apiIssuer) throw new TesterError('set the App Store Connect key id and issuer to upload to TestFlight');
  const outDir = freshOut(rel, 'ios');
  await run(i.command, path.join(wt, i.dir || detectBuilds(wt).iosDir || ''), ownerEnv(rel, outDir), out, 'the iOS build');
  const ipa = findIn(outDir, /\.ipa$/i);
  if (!ipa) throw new TesterError('the iOS build finished but put no .ipa in $NEONCORE_OUT');
  // The .p8 key is read by altool from ~/.appstoreconnect/private_keys (or ~/private_keys) on this Mac.
  await run(`xcrun altool --upload-app -f ${q(ipa)} -t ios --apiKey ${q(i.apiKeyId)} --apiIssuer ${q(i.apiIssuer)}`, outDir, checkEnv(), out, 'the TestFlight upload');
  const st = fs.statSync(ipa);
  return [{ platform: 'ios', role: 'testflight', name: path.basename(ipa), bytes: st.size, sha256: '', signature: '' }];
}

async function buildIosSim(rel: Release, project: TesterProject, wt: string, out: (s: string) => void): Promise<ReleaseFile[]> {
  const s = project.builds.sims;
  const outDir = freshOut(rel, 'ios-sim');
  await run(s.iosCommand, path.join(wt, s.iosDir || detectBuilds(wt).iosDir || ''), ownerEnv(rel, outDir), out, 'the simulator build');
  const app = findIn(outDir, /\.app$/i, { dirs: true });
  if (!app) throw new TesterError('the simulator build finished but put no .app in $NEONCORE_OUT');
  return [keep(rel, app, 'ios-sim', 'simulator')];
}
