/**
 * STAGE 3 — THE TESTER INSTALL CHANNEL (desktop apps). Testers install the app ONCE; every feature
 * built after that arrives as an update, with the same Feedback button inside (the UI is the same web
 * code). Nobody makes a DMG or an exe by hand and nobody sends one.
 *
 *   a feature is delivered ─► the hub asks GitHub Actions to build it  (gh workflow run, the
 *                             workflow NeonCore added to the repo: neoncore-tester-build.yml)
 *        version <base>-tester.<n>, n counting up per project — so every build is an update
 *   CI builds and signs it   (the owner's certificates live in the repo's GitHub secrets, never here)
 *        and tells the hub   POST /api/t/<key>/releases  (publish key) — a few bytes, not the files
 *   the hub DOWNLOADS them   gh run download — no 100 MB upload through the tunnel
 *        and serves them     installers  /api/t/<key>/downloads/<release>/<file>  (tester page)
 *                            updates     /api/t/<key>/updates/{{target}}/{{arch}}/{{current_version}}
 *                                        — the Tauri updater's dynamic-server format: 200 + JSON, or 204
 *
 * Each platform's files come in one CI artifact named tester-<target>-<arch> (darwin-aarch64,
 * windows-x86_64, …). In it, the UPDATE is the file that has a `.sig` beside it (.app.tar.gz,
 * -setup.exe, .msi, .AppImage); the INSTALLER is what a person double-clicks (.dmg, -setup.exe,
 * .msi, .AppImage).
 *
 * Only Tauri for now: its updater reads exactly this. Electron (electron-updater's latest.yml) is next.
 */
import { execFileSync } from 'child_process';
import { createHash, randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import db from '../../db.js';
import { TesterError, nowIso, getTesterProject, type TesterProject } from './store.js';

export type ReleaseStatus = 'building' | 'fetching' | 'ready' | 'failed';
export interface ReleaseFile {
  /** <target>-<arch>, e.g. darwin-aarch64 — the Tauri updater's names. */
  platform: string;
  role: 'update' | 'installer';
  name: string; bytes: number; sha256: string;
  /** role update: the contents of its .sig (the updater checks it against the app's public key). */
  signature: string;
}
export interface Release {
  id: string; projectId: string; seq: number; version: string; featureName: string; branch: string;
  repo: string; runId: string; notes: string; status: ReleaseStatus; error: string; files: ReleaseFile[];
  createdAt: string; updatedAt: string;
}

const WORKFLOW_FILE = 'neoncore-tester-build.yml';
export const WORKFLOW_PATH = `.github/workflows/${WORKFLOW_FILE}`;

function toRelease(r: Record<string, unknown>): Release {
  let files: ReleaseFile[] = [];
  try { files = JSON.parse(String(r.files ?? '[]')) as ReleaseFile[]; } catch { /* none */ }
  return {
    id: String(r.id), projectId: String(r.project_id), seq: Number(r.seq), version: String(r.version), featureName: String(r.feature_name ?? ''),
    branch: String(r.branch ?? ''), repo: String(r.repo ?? ''), runId: String(r.run_id ?? ''), notes: String(r.notes ?? ''),
    status: String(r.status) as ReleaseStatus, error: String(r.error ?? ''), files, createdAt: String(r.created_at), updatedAt: String(r.updated_at),
  };
}
export function getRelease(id: string): Release | null {
  const r = db.prepare('SELECT * FROM tester_releases WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return r ? toRelease(r) : null;
}
export function listReleases(projectId: string, limit = 50): Release[] {
  return (db.prepare('SELECT * FROM tester_releases WHERE project_id = ? ORDER BY seq DESC LIMIT ?').all(projectId, limit) as Record<string, unknown>[]).map(toRelease);
}
function setRelease(id: string, patch: Partial<Pick<Release, 'status' | 'error' | 'files' | 'runId' | 'repo'>>): Release {
  const cur = getRelease(id)!;
  const next = { ...cur, ...patch };
  db.prepare('UPDATE tester_releases SET status = ?, error = ?, files = ?, run_id = ?, repo = ?, updated_at = ? WHERE id = ?')
    .run(next.status, next.error, JSON.stringify(next.files), next.runId, next.repo, nowIso(), id);
  return getRelease(id)!;
}

/** Where a release's files live on the hub. */
export function releasesRoot(): string {
  const dir = process.env.NEONCORE_RELEASES_DIR?.trim() || path.join(os.homedir(), '.neoncore', 'tester', 'releases');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ── versions ────────────────────────────────────────────────────────────────────────────

/**
 * SemVer order, prerelease included: 1.4.0-tester.2 < 1.4.0-tester.10 < 1.4.0 < 1.4.1-tester.1.
 * Returns <0, 0, >0. Anything unparsable sorts lowest, so it is always offered an update.
 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(v.trim());
    return m ? { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] } : null;
  };
  const x = parse(a); const y = parse(b);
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

/** A new release row with the next version. */
export function createRelease(projectId: string, input: { featureName?: string; branch?: string; repo?: string; notes?: string }): Release {
  const p = desktopProject(projectId);
  const seq = ((db.prepare('SELECT MAX(seq) AS n FROM tester_releases WHERE project_id = ?').get(projectId) as { n: number | null }).n ?? 0) + 1;
  const id = randomUUID();
  const now = nowIso();
  db.prepare(`INSERT INTO tester_releases (id, project_id, seq, version, feature_name, branch, repo, notes, status, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?,?, 'building', ?, ?)`)
    .run(id, projectId, seq, `${p.desktop.baseVersion}-tester.${seq}`, String(input.featureName ?? '').slice(0, 200), String(input.branch ?? '').slice(0, 200),
      String(input.repo ?? ''), String(input.notes ?? '').slice(0, 4000), now, now);
  return getRelease(id)!;
}

function desktopProject(projectId: string): TesterProject {
  const p = getTesterProject(projectId);
  if (!p) throw new TesterError('testing is not turned on for this project', 404);
  if (!p.desktop.kind) throw new TesterError('desktop installs are off for this project — turn them on in Testers → Desktop installs', 409);
  return p;
}

// ── GitHub: triggering a build, fetching what it made (injectable for tests) ─────────────

export interface ReleaseGitHub {
  /** gh workflow run <file> -R <repo> --ref <branch> -f k=v … */
  trigger(repo: string, branch: string, inputs: Record<string, string>): void;
  /** gh run download <runId> -R <repo> -D <dir> — one sub-folder per artifact. */
  download(repo: string, runId: string, dir: string): Promise<void>;
}
const realGitHub: ReleaseGitHub = {
  trigger(repo, branch, inputs) {
    execFileSync('gh', ['workflow', 'run', WORKFLOW_FILE, '-R', repo, '--ref', branch, ...Object.entries(inputs).flatMap(([k, v]) => ['-f', `${k}=${v}`])],
      { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
  },
  download(repo, runId, dir) {
    return new Promise((resolve, reject) => {
      try {
        execFileSync('gh', ['run', 'download', runId, '-R', repo, '-D', dir], { encoding: 'utf8', timeout: 30 * 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
        resolve();
      } catch (err) { reject(err); }
    });
  },
};
let gh: ReleaseGitHub = realGitHub;
export function setReleaseGitHubForTests(g: ReleaseGitHub | null): void { gh = g ?? realGitHub; }

/** owner/name from a GitHub remote (https or ssh); '' when it is not GitHub. */
export function githubSlug(remote: string): string {
  const m = /github\.com[:/]+([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(remote.trim());
  return m ? `${m[1]}/${m[2]}` : '';
}

/**
 * A feature was delivered: ask CI for a tester build of its branch. Returns the release, or null when
 * desktop installs are off. A remote that is not GitHub, or gh failing, is recorded on the release.
 */
export function requestDesktopBuild(projectId: string, input: { remote: string; branch: string; featureName?: string; changes?: string }): Release | null {
  const p = getTesterProject(projectId);
  if (!p || p.revokedAt || !p.desktop.kind) return null;
  const repo = githubSlug(input.remote);
  const rel = createRelease(projectId, { featureName: input.featureName, branch: input.branch, repo, notes: input.changes });
  if (!repo) return setRelease(rel.id, { status: 'failed', error: `the repo is not on GitHub (${input.remote || 'no remote'}) — tester builds run in GitHub Actions` });
  if (!input.branch) return setRelease(rel.id, { status: 'failed', error: 'no branch to build' });
  try {
    gh.trigger(repo, input.branch, { release_id: rel.id, version: rel.version, feature: (input.featureName ?? '').slice(0, 100) });
    return getRelease(rel.id);
  } catch (err) {
    const msg = err instanceof Error ? (err as Error & { stderr?: string }).stderr || err.message : String(err);
    return setRelease(rel.id, {
      status: 'failed',
      error: /could not find any workflows|workflow .* not found|HTTP 404/i.test(msg)
        ? `${WORKFLOW_PATH} is not on ${input.branch} — add it (Testers → Desktop installs → Add the build workflow) and commit it`
        : `GitHub did not start the build: ${String(msg).trim().slice(-500)}`,
    });
  }
}

// ── CI reports back: fetch and sort the files ────────────────────────────────────────────

const fetching = new Map<string, Promise<void>>();
export function releaseSettled(id: string): Promise<void> { return fetching.get(id) ?? Promise.resolve(); }

/**
 * CI finished (POST /api/t/<key>/releases). `releaseId` names the row NeonCore made when it asked
 * for the build; a build somebody started by hand has none, and gets a new row. `failed` records it.
 */
export function reportBuild(projectId: string, body: Record<string, unknown>): Release {
  desktopProject(projectId);
  const runId = String(body.runId ?? '').trim();
  const repo = String(body.repo ?? '').trim();
  const known = typeof body.releaseId === 'string' && body.releaseId ? getRelease(body.releaseId) : null;
  if (known && known.projectId !== projectId) throw new TesterError('that release belongs to another project', 403);
  const rel = known ?? createRelease(projectId, { featureName: String(body.feature ?? ''), branch: String(body.branch ?? ''), repo });
  if (body.failed === true) return setRelease(rel.id, { status: 'failed', runId, error: `the CI build failed — see https://github.com/${repo || rel.repo}/actions/runs/${runId}` });
  if (!/^\d+$/.test(runId)) throw new TesterError('runId must be the GitHub Actions run id (digits)');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo || rel.repo)) throw new TesterError('repo must be owner/name');
  const r = setRelease(rel.id, { status: 'fetching', runId, repo: repo || rel.repo, error: '' });
  const job = fetchFiles(r).finally(() => fetching.delete(r.id));
  fetching.set(r.id, job);
  return r;
}

const UPDATE_EXT = ['.app.tar.gz', '-setup.exe', '.msi', '.AppImage'];
const INSTALLER_EXT = ['.dmg', '-setup.exe', '.msi', '.AppImage'];
const ends = (name: string, exts: string[]) => exts.find((e) => name.toLowerCase().endsWith(e.toLowerCase()));

async function fetchFiles(rel: Release): Promise<void> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-release-'));
  const dest = path.join(releasesRoot(), rel.id);
  try {
    await gh.download(rel.repo, rel.runId, tmp);
    fs.mkdirSync(dest, { recursive: true });
    const files: ReleaseFile[] = [];
    for (const art of fs.readdirSync(tmp, { withFileTypes: true })) {
      if (!art.isDirectory() || !art.name.startsWith('tester-')) continue;
      const platform = art.name.slice('tester-'.length);
      if (!/^(darwin|windows|linux)-(x86_64|aarch64|i686|armv7)$/.test(platform)) continue;
      const all = walk(path.join(tmp, art.name));
      const names = new Set(all.map((f) => path.basename(f)));
      const keep = (src: string, role: ReleaseFile['role'], signature = '') => {
        const name = `${platform}-${path.basename(src)}`;
        fs.copyFileSync(src, path.join(dest, name));
        const buf = fs.readFileSync(src);
        files.push({ platform, role, name, bytes: buf.length, sha256: createHash('sha256').update(buf).digest('hex'), signature });
      };
      const update = UPDATE_EXT.map((e) => all.find((f) => ends(path.basename(f), [e]) && names.has(`${path.basename(f)}.sig`))).find(Boolean);
      if (update) keep(update, 'update', fs.readFileSync(`${update}.sig`, 'utf8').trim());
      const installer = INSTALLER_EXT.map((e) => all.find((f) => ends(path.basename(f), [e]))).find(Boolean);
      if (installer) keep(installer, 'installer');
    }
    if (!files.length) {
      setRelease(rel.id, { status: 'failed', error: 'the CI run had no tester-<platform> artifacts with an installer or a signed update in them' });
      return;
    }
    setRelease(rel.id, { status: 'ready', files, error: '' });
  } catch (err) {
    const msg = err instanceof Error ? (err as Error & { stderr?: string }).stderr || err.message : String(err);
    setRelease(rel.id, { status: 'failed', error: `could not download the build from GitHub: ${String(msg).trim().slice(-500)}` });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : e.isFile() ? [p] : [];
  });
}

// ── what testers and the updater get ─────────────────────────────────────────────────────

/** The newest ready release that has a file for `platform` in `role`. */
function newestWith(projectId: string, platform: string, role: ReleaseFile['role']): { rel: Release; file: ReleaseFile } | null {
  for (const rel of listReleases(projectId).filter((r) => r.status === 'ready').sort((a, b) => compareVersions(b.version, a.version))) {
    const file = rel.files.find((f) => f.platform === platform && f.role === role);
    if (file) return { rel, file };
  }
  return null;
}

/**
 * THE TAURI UPDATER'S QUESTION: is there something newer than `current` for this platform? The
 * answer is its dynamic-server JSON, or null (→ 204 No Content).
 */
export function updateFor(project: TesterProject, base: string, target: string, arch: string, current: string): Record<string, string> | null {
  if (project.revokedAt || !project.desktop.kind) return null;
  const hit = newestWith(project.projectId, `${target}-${arch}`, 'update');
  if (!hit || compareVersions(hit.rel.version, current) <= 0) return null;
  return {
    version: hit.rel.version, pub_date: hit.rel.updatedAt,
    url: `${base}/downloads/${hit.rel.id}/${encodeURIComponent(hit.file.name)}`,
    signature: hit.file.signature,
    notes: [hit.rel.featureName, hit.rel.notes].filter(Boolean).join(' — ').slice(0, 2000),
  };
}

/** For the tester page: the newest installer per platform. */
export function latestInstallers(project: TesterProject, base: string): { platform: string; label: string; version: string; feature: string; url: string; bytes: number }[] {
  if (project.revokedAt || !project.desktop.kind) return [];
  const platforms = new Set(listReleases(project.projectId).filter((r) => r.status === 'ready').flatMap((r) => r.files.filter((f) => f.role === 'installer').map((f) => f.platform)));
  return [...platforms].sort().flatMap((platform) => {
    const hit = newestWith(project.projectId, platform, 'installer');
    return hit ? [{
      platform, label: platformLabel(platform), version: hit.rel.version, feature: hit.rel.featureName,
      url: `${base}/downloads/${hit.rel.id}/${encodeURIComponent(hit.file.name)}`, bytes: hit.file.bytes,
    }] : [];
  });
}

export function platformLabel(platform: string): string {
  const [t, a] = platform.split('-');
  const os = t === 'darwin' ? 'Mac' : t === 'windows' ? 'Windows' : 'Linux';
  return t === 'darwin' ? `${os} (${a === 'aarch64' ? 'Apple silicon' : 'Intel'})` : `${os} (${a})`;
}

/** A release's file on disk — only a name the release lists, never a path someone made up. */
export function releaseFilePath(projectId: string, releaseId: string, name: string): string | null {
  const rel = getRelease(releaseId);
  if (!rel || rel.projectId !== projectId || rel.status !== 'ready') return null;
  if (!rel.files.some((f) => f.name === name)) return null;
  const p = path.join(releasesRoot(), rel.id, name);
  return fs.existsSync(p) ? p : null;
}

// ── the CI workflow NeonCore adds to the repo ────────────────────────────────────────────

/**
 * neoncore-tester-build.yml for a Tauri v2 app. NeonCore starts it (workflow_dispatch) with the
 * release id and version; it builds and signs on macOS (Apple silicon + Intel) and Windows, uploads
 * one artifact per platform, and tells the hub. Secrets it reads (the owner adds them to the repo):
 *   NEONCORE_HUB_URL, NEONCORE_PUBLISH_KEY                     — where to report (from Testers)
 *   TAURI_SIGNING_PRIVATE_KEY(_PASSWORD), TAURI_UPDATER_PUBKEY  — update signatures
 *   APPLE_CERTIFICATE(_PASSWORD), APPLE_SIGNING_IDENTITY, APPLE_ID, APPLE_PASSWORD, APPLE_TEAM_ID — macOS
 *   WINDOWS_CERTIFICATE, WINDOWS_CERTIFICATE_PASSWORD          — optional Windows signing
 */
export function workflowYaml(appDir: string): string {
  const dir = appDir || '.';
  return `# Added by NeonCore (Testers → Desktop installs). Builds a TESTER version of the desktop app for
# each delivered feature and hands it to NeonCore, which serves it to testers as an install and as an
# update. Started by NeonCore with workflow_dispatch; you can also run it by hand from the Actions tab.
name: NeonCore tester build

on:
  workflow_dispatch:
    inputs:
      release_id: { description: 'NeonCore release id (blank when run by hand)', required: false, default: '' }
      version: { description: 'Version, e.g. 1.4.0-tester.7', required: true }
      feature: { description: 'What changed', required: false, default: '' }

concurrency:
  group: neoncore-tester-\${{ github.ref }}
  cancel-in-progress: false

jobs:
  build:
    strategy:
      fail-fast: false
      matrix:
        include:
          - { os: macos-latest, target: aarch64-apple-darwin, platform: darwin-aarch64 }
          - { os: macos-13, target: x86_64-apple-darwin, platform: darwin-x86_64 }
          - { os: windows-latest, target: x86_64-pc-windows-msvc, platform: windows-x86_64 }
    runs-on: \${{ matrix.os }}
    defaults: { run: { working-directory: ${dir} } }
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20 }
      - uses: dtolnay/rust-toolchain@stable
        with:
          targets: \${{ matrix.target }}
      - run: npm ci
      # The tester version, and the updater pointed at NeonCore (the app must use tauri-plugin-updater).
      - name: Set the tester version and update address
        shell: bash
        env:
          VERSION: \${{ inputs.version }}
          HUB: \${{ secrets.NEONCORE_HUB_URL }}
          PUBKEY: \${{ secrets.TAURI_UPDATER_PUBKEY }}
        run: |
          node -e '
            const fs = require("fs"); const f = "src-tauri/tauri.conf.json";
            const c = JSON.parse(fs.readFileSync(f, "utf8"));
            c.version = process.env.VERSION;
            c.bundle = { ...(c.bundle || {}), createUpdaterArtifacts: true };
            c.plugins = { ...(c.plugins || {}), updater: { ...((c.plugins || {}).updater || {}),
              pubkey: process.env.PUBKEY, endpoints: [process.env.HUB + "/updates/{{target}}/{{arch}}/{{current_version}}"] } };
            fs.writeFileSync(f, JSON.stringify(c, null, 2));'
      - id: tauri
        uses: tauri-apps/tauri-action@v0
        env:
          TAURI_SIGNING_PRIVATE_KEY: \${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}
          TAURI_SIGNING_PRIVATE_KEY_PASSWORD: \${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}
          APPLE_CERTIFICATE: \${{ secrets.APPLE_CERTIFICATE }}
          APPLE_CERTIFICATE_PASSWORD: \${{ secrets.APPLE_CERTIFICATE_PASSWORD }}
          APPLE_SIGNING_IDENTITY: \${{ secrets.APPLE_SIGNING_IDENTITY }}
          APPLE_ID: \${{ secrets.APPLE_ID }}
          APPLE_PASSWORD: \${{ secrets.APPLE_PASSWORD }}
          APPLE_TEAM_ID: \${{ secrets.APPLE_TEAM_ID }}
        with:
          projectPath: ${dir}
          args: --target \${{ matrix.target }}
      - name: Collect the installer and the signed update
        shell: bash
        env:
          PATHS: \${{ steps.tauri.outputs.artifactPaths }}
        run: |
          mkdir -p "$GITHUB_WORKSPACE/tester-out"
          node -e 'for (const p of JSON.parse(process.env.PATHS)) require("fs").cpSync(p, process.env.GITHUB_WORKSPACE + "/tester-out/" + require("path").basename(p), { recursive: true })'
      - uses: actions/upload-artifact@v4
        with:
          name: tester-\${{ matrix.platform }}
          path: tester-out
          retention-days: 14

  report:
    needs: build
    if: always()
    runs-on: ubuntu-latest
    steps:
      - name: Tell NeonCore
        env:
          HUB: \${{ secrets.NEONCORE_HUB_URL }}
          KEY: \${{ secrets.NEONCORE_PUBLISH_KEY }}
          BODY: >-
            {"releaseId":"\${{ inputs.release_id }}","version":"\${{ inputs.version }}","feature":\${{ toJSON(inputs.feature) }},
            "branch":"\${{ github.ref_name }}","repo":"\${{ github.repository }}","runId":"\${{ github.run_id }}",
            "failed":\${{ needs.build.result != 'success' }}}
        run: |
          curl -fsS -X POST "$HUB/releases" -H 'Content-Type: application/json' -H "X-NeonCore-Publish: $KEY" -d "$BODY"
`;
}

/** Put the workflow in the project's repo (the person commits it). Refuses to overwrite one that is there unless asked. */
export function installWorkflow(projectId: string, opts: { overwrite?: boolean } = {}): { path: string; written: boolean } {
  const p = desktopProject(projectId);
  const repo = (db.prepare('SELECT primary_repo FROM projects WHERE id = ?').get(projectId) as { primary_repo?: string } | undefined)?.primary_repo ?? '';
  if (!repo || !fs.existsSync(repo)) throw new TesterError('the project has no repo on this Mac to add the workflow to', 409);
  const file = path.join(repo, WORKFLOW_PATH);
  if (fs.existsSync(file) && !opts.overwrite) throw new TesterError(`${WORKFLOW_PATH} is already in the repo — replace it only if you have not changed it yourself`, 409);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, workflowYaml(p.desktop.appDir));
  return { path: file, written: true };
}
