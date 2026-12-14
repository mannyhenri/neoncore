/**
 * THE PAYLOAD CHANNEL — testers install the app once, and a published test build reaches them the
 * next time they open it. For apps with a stable shell and a changing payload (a web bundle inside a
 * desktop or mobile shell, a game's data, a plugin). It is the only channel that takes the installer
 * out of the loop; the other two (lib/delivery-profile.ts) hand the tester a link or a folder.
 *
 * What NeonCore does, and what it does not:
 *
 *   cut test build ──► files collected in NeonCore's own folder      (lib/test-builds.ts — unchanged)
 *        │
 *   "Publish to testers"  — the owner's action, never a side effect of cutting
 *        │
 *        ├─ copy      <folder>/payloads/build-<n>-<commit>/<target>/<file>  + the test sheet
 *        ├─ manifest  <folder>/manifest.json, written last and in one rename: it never names a
 *        │            payload that is not completely there
 *        ├─ command   the owner's upload (rsync, a bucket sync …), when the folder is not itself
 *        │            what is served. It fails → the manifest goes back to the build testers had
 *        └─ retain    the last KEEP_PAYLOADS payloads NeonCore made are kept; nothing else is touched
 *
 * NeonCore does NOT host the folder and does NOT ship the code that reads it: the app's shell fetches
 * `<baseUrl>/manifest.json` at launch, compares `build.id`, downloads `files[]`, checks each
 * `sha256`, and swaps. That contract is docs/payload-channel.md. The manifest is not signed: its
 * integrity is the HTTPS connection to a host the project controls.
 *
 * Going back is publishing the older build again.
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import db from '../db.js';
import { deliveryProfile } from './delivery-profile.js';
import { projectRepos } from './design-system-publish.js';
import { repoAccessFor } from './repo-access.js';
import { getTestBuild, buildLabel, testSheetHtml, markTestBuildPublished, SHEET_FILE, TestBuildError, type TestBuild } from './test-builds.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS payload_publications (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    build_id TEXT NOT NULL,
    number INTEGER NOT NULL,
    label TEXT NOT NULL,
    folder TEXT NOT NULL,
    dir TEXT NOT NULL,                      -- the payload's folder name under <folder>/payloads
    base_url TEXT NOT NULL,
    manifest TEXT NOT NULL DEFAULT 'null',
    ok INTEGER NOT NULL,
    error TEXT NOT NULL DEFAULT '',
    at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_payload_publications_project ON payload_publications(project_id, at);
`);

export const MANIFEST_FILE = 'manifest.json';
export const PAYLOADS_DIR = 'payloads';
export const MANIFEST_SCHEMA = 1;
export const KEEP_PAYLOADS = 5;
export const PUBLISH_STEPS = ['copy', 'manifest', 'command', 'retain'] as const;
export type PublishStep = (typeof PUBLISH_STEPS)[number];
const PUBLISH_COMMAND_TIMEOUT_MS = 10 * 60_000;
const HISTORY = 20;

/** Why a publish is refused before anything is written. */
export const PUBLISH_REFUSALS = {
  'no-channel': 'this project does not deliver by payload — choose "Payload" as its channel in the delivery profile first',
  'not-ready': 'only a build whose checks are green and whose targets are built can be published — and not one a tester failed',
  'busy': 'a build is being published for this project right now',
  'nothing-built': 'this build has no files to publish — the project has no build target that produces any',
  'files-missing': 'the files of this build are no longer where they were collected — cut the build again',
  'remote-repo': "the publish command runs on the machine NeonCore runs on, and this project's repo is on another machine",
} as const;
export type PublishRefusal = keyof typeof PUBLISH_REFUSALS;

export class PublishRefused extends TestBuildError {
  constructor(public reason: PublishRefusal, detail = '') { super(detail ? `${PUBLISH_REFUSALS[reason]} (${detail})` : PUBLISH_REFUSALS[reason], 409); }
}

export interface ManifestFile { target: string; name: string; path: string; url: string; sha256: string; bytes: number }
export interface PayloadManifest {
  schema: number;
  project: { id: string; name: string };
  build: { id: string; number: number; label: string; release: string; commit: string };
  publishedAt: string;
  baseUrl: string;
  sheet: { path: string; url: string };
  files: ManifestFile[];
  /** The build this one replaced for testers (null: the first one published). */
  previous: { buildId: string; number: number; label: string; publishedAt: string } | null;
}
export interface Publication { id: string; buildId: string; number: number; label: string; at: string; ok: boolean; error: string; manifestUrl: string }

const publishing = new Set<string>();
const slug = (s: string): string => s.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 40);
const urlOf = (baseUrl: string, rel: string): string => `${baseUrl}/${rel.split('/').map(encodeURIComponent).join('/')}`;
const tail = (s: string, max = 2000): string => (s.length > max ? `…${s.slice(-max)}` : s);

function hashFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('error', reject).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex')));
  });
}

function toPublication(r: Record<string, unknown>): Publication {
  return {
    id: r.id as string, buildId: r.build_id as string, number: r.number as number, label: r.label as string, at: r.at as string,
    ok: r.ok === 1, error: r.error as string, manifestUrl: `${r.base_url as string}/${MANIFEST_FILE}`,
  };
}

/** The project's channel, the build testers get now (the last publish that went out), and what was tried. */
export function channelState(projectId: string): { channel: ReturnType<typeof deliveryProfile>['channel']; current: Publication | null; history: Publication[] } {
  const rows = db.prepare('SELECT * FROM payload_publications WHERE project_id = ? ORDER BY at DESC, rowid DESC LIMIT ?').all(projectId, HISTORY) as Record<string, unknown>[];
  const live = db.prepare('SELECT * FROM payload_publications WHERE project_id = ? AND ok = 1 ORDER BY at DESC, rowid DESC LIMIT 1').get(projectId) as Record<string, unknown> | undefined;
  return { channel: deliveryProfile(projectId).channel, current: live ? toPublication(live) : null, history: rows.map(toPublication) };
}

/** The payload folders NeonCore made in this channel folder that are past keeping. Only names it recorded, only its own shape. */
function retain(projectId: string, folder: string): void {
  const rows = db.prepare('SELECT dir, ok FROM payload_publications WHERE project_id = ? AND folder = ? ORDER BY at DESC, rowid DESC').all(projectId, folder) as { dir: string; ok: number }[];
  const keep = new Set<string>();
  for (const r of rows) { if (r.ok === 1 && keep.size < KEEP_PAYLOADS) keep.add(r.dir); }
  const root = path.join(folder, PAYLOADS_DIR);
  for (const dir of new Set(rows.map((r) => r.dir))) {
    if (keep.has(dir) || !/^build-\d+-[0-9a-f]{1,12}$/.test(dir)) continue;
    const target = path.join(root, dir);
    if (path.dirname(target) !== root) continue;
    try { fs.rmSync(target, { recursive: true, force: true }); } catch { /* left for the next publish */ }
  }
}

export interface PublishResult { build: TestBuild; manifest: PayloadManifest; steps: PublishStep[]; output: string }

/** Publish a test build to the project's payload channel. Refusals are PublishRefused (409); a failed publish command is 502. */
export async function publishTestBuild(buildId: string): Promise<PublishResult> {
  const b = getTestBuild(buildId);
  if (!b) throw new TestBuildError('no such test build', 404);
  const channel = deliveryProfile(b.projectId).channel;
  if (channel.kind !== 'payload') throw new PublishRefused('no-channel');
  if (b.work || !['ready', 'sent', 'passed'].includes(b.status)) throw new PublishRefused('not-ready', `this one is ${b.work ? 'still being cut' : b.status}`);
  if (publishing.has(b.projectId)) throw new PublishRefused('busy');
  const sources = b.targets.flatMap((t) => t.delivered.map((file) => ({ target: t.name, file })));
  if (sources.length === 0) throw new PublishRefused('nothing-built');
  const gone = sources.filter((s) => !fs.existsSync(s.file));
  if (gone.length) throw new PublishRefused('files-missing', gone.map((s) => path.basename(s.file)).slice(0, 5).join(', '));
  const repo = projectRepos(b.projectId)[0] ?? '';
  const access = channel.publishCommand ? (() => { try { return repoAccessFor(repo); } catch { return null; } })() : null;
  if (channel.publishCommand && (!access || access.where !== 'local')) throw new PublishRefused('remote-repo');

  publishing.add(b.projectId);
  try {
    const project = db.prepare('SELECT name FROM projects WHERE id = ?').get(b.projectId) as { name?: string } | undefined;
    const at = new Date().toISOString();
    const steps: PublishStep[] = [];
    const dirName = `build-${b.number}-${b.commit.slice(0, 12) || '0'}`;
    const root = path.join(channel.folder, PAYLOADS_DIR);
    const dest = path.join(root, dirName);
    const record = (ok: boolean, manifest: PayloadManifest | null, error = '') => db.prepare(
      `INSERT INTO payload_publications (id, project_id, build_id, number, label, folder, dir, base_url, manifest, ok, error, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(crypto.randomUUID(), b.projectId, b.id, b.number, buildLabel(b), channel.folder, dirName, channel.baseUrl, JSON.stringify(manifest), ok ? 1 : 0, error, at);

    // ── copy: into a folder of its own, moved into place whole ──
    const files: ManifestFile[] = [];
    const taken = new Set<string>();
    for (const s of sources) {
      let rel = `${slug(s.target) || 'target'}/${path.basename(s.file)}`;
      if (taken.has(rel)) rel = `${slug(s.target) || 'target'}/${files.length}-${path.basename(s.file)}`;
      taken.add(rel);
      const full = `${PAYLOADS_DIR}/${dirName}/${rel}`;
      files.push({ target: s.target, name: path.basename(s.file), path: full, url: urlOf(channel.baseUrl, full), sha256: await hashFile(s.file), bytes: fs.statSync(s.file).size });
    }
    const there = async (): Promise<boolean> => {
      for (const f of files) {
        const p = path.join(channel.folder, ...f.path.split('/'));
        try { if (fs.statSync(p).size !== f.bytes || await hashFile(p) !== f.sha256) return false; } catch { return false; }
      }
      return true;
    };
    const sheetRel = `${PAYLOADS_DIR}/${dirName}/${SHEET_FILE}`;
    const sheet = testSheetHtml({ ...b, publishedAt: at });
    // The payload already there and whole (the same build published again): it is left alone — testers may be downloading it.
    if (!(await there())) {
      fs.mkdirSync(root, { recursive: true });
      const staging = path.join(root, `.staging-${crypto.randomBytes(6).toString('hex')}`);
      try {
        for (let i = 0; i < sources.length; i++) {
          const to = path.join(staging, ...files[i].path.split('/').slice(2));
          fs.mkdirSync(path.dirname(to), { recursive: true });
          fs.copyFileSync(sources[i].file, to);
        }
        fs.rmSync(dest, { recursive: true, force: true });
        fs.renameSync(staging, dest);
      } finally {
        fs.rmSync(staging, { recursive: true, force: true });
      }
    }
    fs.writeFileSync(path.join(dest, SHEET_FILE), sheet);
    steps.push('copy');

    // ── manifest: written last, in one rename ──
    const manifestPath = path.join(channel.folder, MANIFEST_FILE);
    const before = fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath) : null;
    const live = db.prepare('SELECT build_id, number, label, at, manifest FROM payload_publications WHERE project_id = ? AND ok = 1 ORDER BY at DESC, rowid DESC LIMIT 1')
      .get(b.projectId) as { build_id: string; number: number; label: string; at: string; manifest: string } | undefined;
    let previous: PayloadManifest['previous'] = null;
    if (live && live.build_id !== b.id) previous = { buildId: live.build_id, number: live.number, label: live.label, publishedAt: live.at };
    else if (live) { try { previous = (JSON.parse(live.manifest) as PayloadManifest).previous ?? null; } catch { previous = null; } }
    const manifest: PayloadManifest = {
      schema: MANIFEST_SCHEMA,
      project: { id: b.projectId, name: project?.name ?? 'Project' },
      build: { id: b.id, number: b.number, label: buildLabel(b), release: b.release, commit: b.commit },
      publishedAt: at,
      baseUrl: channel.baseUrl,
      sheet: { path: sheetRel, url: urlOf(channel.baseUrl, sheetRel) },
      files,
      previous,
    };
    const body = `${JSON.stringify(manifest, null, 2)}\n`;
    fs.writeFileSync(path.join(dest, MANIFEST_FILE), body);
    const tmp = `${manifestPath}.tmp-${crypto.randomBytes(6).toString('hex')}`;
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, manifestPath);
    steps.push('manifest');

    // ── command: the owner's upload ──
    let output = '';
    if (channel.publishCommand && access) {
      const r = await access.run(channel.publishCommand, PUBLISH_COMMAND_TIMEOUT_MS);
      output = tail(r.output);
      if (r.exitCode !== 0 || r.timedOut) {
        // Testers keep the build they had: the manifest goes back, here. What the command already uploaded is the owner's to check.
        if (before) { fs.writeFileSync(tmp, before); fs.renameSync(tmp, manifestPath); } else fs.rmSync(manifestPath, { force: true });
        const why = `${r.timedOut ? `timed out after ${Math.round(PUBLISH_COMMAND_TIMEOUT_MS / 60_000)} min` : `exit ${r.exitCode ?? 'none'}`}`;
        record(false, manifest, `publish command ${why}\n${output}`);
        throw new TestBuildError(`The publish command failed (${why}) — the manifest here is back to the build testers had. Check what the command uploaded.\n${output}`, 502);
      }
      steps.push('command');
    }

    record(true, manifest);
    const build = markTestBuildPublished(b.id, at);
    retain(b.projectId, channel.folder);
    steps.push('retain');
    return { build, manifest, steps, output };
  } finally {
    publishing.delete(b.projectId);
  }
}
