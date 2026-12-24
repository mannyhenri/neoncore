/**
 * STAGE 3 — TESTER BUILDS: the records, and what testers and installed apps get from them.
 * The HUB builds them itself (lib/tester/builds.ts) — no CI, nothing billed. Each release is one
 * feature's branch built for every platform the project has turned on:
 *
 *   platform          file role         testers get
 *   darwin-aarch64 ┐  installer+update  "Mac" download (.dmg); installed apps update themselves
 *   darwin-universal┘
 *   windows-x86_64    installer+update  "Windows" download (-setup.exe); updates itself
 *   android           installer         "Android" download (.apk); the emulator runs it too
 *   ios               testflight        uploaded to TestFlight; "iPhone" = the TestFlight link
 *   ios-sim           simulator         the iPhone simulator runs it (lib/tester/sims.ts)
 *
 * The Tauri updater asks /api/t/<key>/updates/{{target}}/{{arch}}/{{current_version}}: 200 + JSON
 * (its dynamic-server format) when there is something newer, else 204.
 */
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import db from '../../db.js';
import { TesterError, nowIso, getTesterProject, type TesterProject } from './store.js';
import { detectBuilds } from './build-detect.js';

export type ReleaseStatus = 'queued' | 'building' | 'ready' | 'failed';
export type TargetName = 'mac' | 'windows' | 'android' | 'ios' | 'ios-sim';
export interface TargetRun {
  target: TargetName;
  status: 'queued' | 'building' | 'done' | 'failed';
  error: string; log: string; startedAt: string; finishedAt: string;
}
export interface ReleaseFile {
  platform: string;
  role: 'update' | 'installer' | 'simulator' | 'testflight';
  name: string; bytes: number; sha256: string;
  /** role update: the contents of its .sig (checked against the app's public key). */
  signature: string;
}
export interface Release {
  id: string; projectId: string; seq: number; version: string; featureName: string; featureGoalId: string;
  /** Set when it is the build of a finished epic (epic-delivery.ts). */
  epicId: string;
  branch: string; commitSha: string; repoPath: string; notes: string;
  status: ReleaseStatus; error: string; files: ReleaseFile[]; targets: TargetRun[];
  createdAt: string; updatedAt: string;
}

const parse = <T>(s: unknown, d: T): T => { try { return s ? JSON.parse(String(s)) as T : d; } catch { return d; } };
function toRelease(r: Record<string, unknown>): Release {
  return {
    id: String(r.id), projectId: String(r.project_id), seq: Number(r.seq), version: String(r.version), featureName: String(r.feature_name ?? ''),
    featureGoalId: String(r.feature_goal_id ?? ''), epicId: String(r.epic_id ?? ''), branch: String(r.branch ?? ''), commitSha: String(r.commit_sha ?? ''), repoPath: String(r.repo_path ?? ''),
    notes: String(r.notes ?? ''), status: String(r.status) as ReleaseStatus, error: String(r.error ?? ''),
    files: parse<ReleaseFile[]>(r.files, []), targets: parse<TargetRun[]>(r.targets, []),
    createdAt: String(r.created_at), updatedAt: String(r.updated_at),
  };
}
export function getRelease(id: string): Release | null {
  const r = db.prepare('SELECT * FROM tester_releases WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return r ? toRelease(r) : null;
}
export function listReleases(projectId: string, limit = 50): Release[] {
  return (db.prepare('SELECT * FROM tester_releases WHERE project_id = ? ORDER BY seq DESC LIMIT ?').all(projectId, limit) as Record<string, unknown>[]).map(toRelease);
}
export function setRelease(id: string, patch: Partial<Pick<Release, 'status' | 'error' | 'files' | 'targets' | 'commitSha' | 'repoPath'>>): Release {
  const next = { ...getRelease(id)!, ...patch };
  db.prepare('UPDATE tester_releases SET status = ?, error = ?, files = ?, targets = ?, commit_sha = ?, repo_path = ?, updated_at = ? WHERE id = ?')
    .run(next.status, next.error, JSON.stringify(next.files), JSON.stringify(next.targets), next.commitSha, next.repoPath, nowIso(), id);
  return getRelease(id)!;
}

/** Where releases' files live on the hub. */
export function releasesRoot(): string {
  const dir = process.env.NEONCORE_RELEASES_DIR?.trim() || path.join(os.homedir(), '.neoncore', 'tester', 'releases');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
export function releaseDir(id: string): string { return path.join(releasesRoot(), id); }

// ── versions ────────────────────────────────────────────────────────────────────────────

/**
 * SemVer order, prerelease included: 1.4.0-tester.2 < 1.4.0-tester.10 < 1.4.0 < 1.4.1-tester.1.
 * Returns <0, 0, >0. Anything unparsable sorts lowest, so it is always offered an update.
 */
export function compareVersions(a: string, b: string): number {
  const parseV = (v: string) => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(v.trim());
    return m ? { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] } : null;
  };
  const x = parseV(a); const y = parseV(b);
  if (!x || !y) return x ? 1 : y ? -1 : 0;
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i];
  if (!x.pre.length || !y.pre.length) return (x.pre.length ? -1 : 0) - (y.pre.length ? -1 : 0);
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i]; const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p); const qn = /^\d+$/.test(q);
    if (pn && qn) { if (Number(p) !== Number(q)) return Number(p) - Number(q); continue; }
    if (pn !== qn) return pn ? -1 : 1;
    if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}

/** A new queued release with the next version (<base>-tester.<n>, n counting up per project). */
export function createRelease(projectId: string, input: { featureName?: string; featureGoalId?: string; epicId?: string; branch?: string; repoPath?: string; notes?: string; targets: TargetName[] }): Release {
  const p = getTesterProject(projectId);
  if (!p) throw new TesterError('testing is not turned on for this project', 404);
  const seq = ((db.prepare('SELECT MAX(seq) AS n FROM tester_releases WHERE project_id = ?').get(projectId) as { n: number | null }).n ?? 0) + 1;
  const id = randomUUID(); const now = nowIso();
  const targets: TargetRun[] = input.targets.map((target) => ({ target, status: 'queued', error: '', log: '', startedAt: '', finishedAt: '' }));
  db.prepare(`INSERT INTO tester_releases (id, project_id, seq, version, feature_name, feature_goal_id, branch, repo_path, notes, status, targets, created_at, updated_at, epic_id)
              VALUES (?,?,?,?,?,?,?,?,?, 'queued', ?, ?, ?, ?)`)
    .run(id, projectId, seq, `${p.builds.baseVersion || detectBuilds(String(input.repoPath ?? '')).version}-tester.${seq}`, String(input.featureName ?? '').slice(0, 200), String(input.featureGoalId ?? ''),
      String(input.branch ?? '').slice(0, 200), String(input.repoPath ?? ''), String(input.notes ?? '').slice(0, 4000), JSON.stringify(targets), now, now, String(input.epicId ?? ''));
  return getRelease(id)!;
}

// ── what testers and installed apps get ─────────────────────────────────────────────────

/** The newest ready release with a file for one of `platforms` in `role`. */
function newestWith(projectId: string, platforms: string[], role: ReleaseFile['role']): { rel: Release; file: ReleaseFile } | null {
  for (const rel of listReleases(projectId).filter((r) => r.status === 'ready').sort((a, b) => compareVersions(b.version, a.version))) {
    for (const platform of platforms) {
      const file = rel.files.find((f) => f.platform === platform && f.role === role);
      if (file) return { rel, file };
    }
  }
  return null;
}

const downloadUrl = (base: string, rel: Release, f: ReleaseFile) => `${base}/downloads/${rel.id}/${encodeURIComponent(f.name)}`;
const notesOf = (rel: Release) => [rel.featureName, rel.notes].filter(Boolean).join(' — ').slice(0, 2000);

/** THE TAURI UPDATER'S QUESTION: is there something newer than `current` for this platform? null → 204. */
export function updateFor(project: TesterProject, base: string, target: string, arch: string, current: string): Record<string, string> | null {
  if (project.revokedAt) return null;
  const platforms = target === 'darwin' ? [`darwin-${arch}`, 'darwin-universal'] : [`${target}-${arch}`];
  const hit = newestWith(project.projectId, platforms, 'update');
  if (!hit || compareVersions(hit.rel.version, current) <= 0) return null;
  return { version: hit.rel.version, pub_date: hit.rel.updatedAt, url: downloadUrl(base, hit.rel, hit.file), signature: hit.file.signature, notes: notesOf(hit.rel) };
}

export interface Install { platform: string; label: string; version: string; feature: string; url: string; bytes: number; how: string }

/** For the tester page: what to install, per platform — the newest of each. */
export function latestInstallers(project: TesterProject, base: string): Install[] {
  if (project.revokedAt) return [];
  const out: Install[] = [];
  const add = (platforms: string[], label: string, how: string) => {
    const hit = newestWith(project.projectId, platforms, 'installer');
    if (hit) out.push({ platform: hit.file.platform, label, version: hit.rel.version, feature: hit.rel.featureName, url: downloadUrl(base, hit.rel, hit.file), bytes: hit.file.bytes, how });
  };
  add(['darwin-universal', 'darwin-aarch64'], 'Mac', 'Open the .dmg and drag the app to Applications. It updates itself after that.');
  add(['windows-x86_64'], 'Windows', 'Run the installer. If Windows warns about an unknown publisher, choose More info → Run anyway. It updates itself after that.');
  add(['android'], 'Android', 'Open the .apk on the phone and allow installing from this source. Install each new build the same way.');
  const ios = newestWith(project.projectId, ['ios'], 'testflight');
  if (ios && project.builds.ios.testflightLink) {
    out.push({ platform: 'ios', label: 'iPhone (TestFlight)', version: ios.rel.version, feature: ios.rel.featureName, url: project.builds.ios.testflightLink, bytes: 0,
      how: 'Install TestFlight from the App Store, then open this link. New builds show up in TestFlight.' });
  }
  return out;
}

/** What can be tried in the browser on a simulator: the newest release per platform. */
export function simulatable(project: TesterProject): { platform: 'ios' | 'android'; release: Release }[] {
  if (project.revokedAt) return [];
  const out: { platform: 'ios' | 'android'; release: Release }[] = [];
  if (project.builds.sims.ios) { const h = newestWith(project.projectId, ['ios-sim'], 'simulator'); if (h) out.push({ platform: 'ios', release: h.rel }); }
  if (project.builds.sims.android) { const h = newestWith(project.projectId, ['android'], 'installer'); if (h) out.push({ platform: 'android', release: h.rel }); }
  return out;
}

/** A release's downloadable file — only an installer or update it lists, never a path someone made up. */
export function releaseFilePath(projectId: string, releaseId: string, name: string): string | null {
  const rel = getRelease(releaseId);
  if (!rel || rel.projectId !== projectId || rel.status !== 'ready') return null;
  const f = rel.files.find((x) => x.name === name);
  if (!f || (f.role !== 'installer' && f.role !== 'update')) return null;
  const p = path.join(releaseDir(rel.id), name);
  return fs.existsSync(p) && fs.statSync(p).isFile() ? p : null;
}

/** The simulator build or .apk a session installs. */
export function simFileOf(rel: Release, platform: 'ios' | 'android'): string | null {
  const f = rel.files.find((x) => platform === 'ios' ? x.platform === 'ios-sim' && x.role === 'simulator' : x.platform === 'android' && x.role === 'installer');
  if (!f) return null;
  const p = path.join(releaseDir(rel.id), f.name);
  return fs.existsSync(p) ? p : null;
}

export function platformLabel(platform: string): string {
  return ({
    'darwin-aarch64': 'Mac (Apple silicon)', 'darwin-universal': 'Mac', 'windows-x86_64': 'Windows', android: 'Android', ios: 'iPhone (TestFlight)', 'ios-sim': 'iPhone simulator',
  } as Record<string, string>)[platform] ?? platform;
}
