/**
 * THE PLAN, IN THE REPO (NeonCore 2.0) — a project's planning and artifacts live in its repo, under
 * `neoncore/`, so they are committed with the code: start planning on one computer, pull on another,
 * and carry on there.
 *
 *   neoncore/project.json                 the project: name, description, QA command, settings
 *   neoncore/vision.md                    its vision
 *   neoncore/architecture.md / .html      its architecture notes, and the architecture page
 *   neoncore/epics/<id>.json              the roadmap's epics
 *   neoncore/features/<id>.json           each feature: its spec, acceptance criteria, lane, dates
 *   neoncore/mockups/<id>.json + .html    Blueprint Bay's mockups, the page itself beside it
 *   neoncore/briefings/<id>.json + .vision.md  Mission Briefing: the idea, the rounds, the vision
 *   neoncore/design-system.json           the design system
 *   neoncore/changelog/<id>.json          the changelog's entries
 *   neoncore/files/<id>.json + <id>/<name> each feature's files, as they were added
 *
 * Not in it: what only this machine knows — the repo's path, which cartridge runs what, runs in
 * progress, prompts, errors, QA runs. (The readable spec and roadmap are docs/product/ — lib/project-docs.ts.)
 *
 * THE MERGE, like a commit: every record is compared with what this machine last synced (the base,
 * plan_sync_base). A change on one side wins. The same field changed on both sides goes to the newer
 * edit (and is reported). Added on one side → added on the other; removed on one side, untouched on
 * the other → removed. With no base (the first sync, a new machine), an empty field takes the other
 * side's value. A file that cannot be read (a merge conflict left in it) is left alone, and so is
 * the record here, until it is fixed.
 *
 * Automatic: a tick syncs every project whose switch is on (projects.plan_sync, on by default) and
 * that has a repo, when either side changed since the last sync.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import db from '../db.js';
import { repoAccessFor, resolveInRepo, type RepoAccess } from './repo-access.js';
import { featureFilesDir } from './feature-files.js';
import { safeFilename } from './attachments.js';
import './roadmap.js';
import './mockups.js';
import './briefing.js';
import './design-system.js';
import './project-changelog.js';
import './epic-run.js';   // its migrations add epics.run_agent

export const PLAN_DIR = 'neoncore';
export const PLAN_TICK_MS = 15_000;

for (const [column, type] of [
  ['plan_sync', 'INTEGER NOT NULL DEFAULT 1'],
  ['plan_synced_at', "TEXT NOT NULL DEFAULT ''"],
  ['plan_sync_error', "TEXT NOT NULL DEFAULT ''"],
  // The plan's own id, when this project adopted a plan another machine started (its id there).
  ['plan_remote_id', "TEXT NOT NULL DEFAULT ''"],
] as const) {
  const has = (db.prepare('PRAGMA table_info(projects)').all() as { name: string }[]).some((c) => c.name === column);
  if (!has) db.exec(`ALTER TABLE projects ADD COLUMN ${column} ${type}`);
}
db.exec(`CREATE TABLE IF NOT EXISTS plan_sync_base (
  project_id TEXT NOT NULL, key TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY (project_id, key)
)`);

type Rec = Record<string, unknown>;
interface Sidecar { field: string; path: (id: string) => string }
export interface PlanKind {
  kind: string;
  table: string;
  /** One record per project (no folder of records). */
  single?: string;
  dir?: string;
  key: string;
  /** SQL picking this project's rows (one `?`: the project id). */
  where: string;
  /** The columns that are the plan's (every other column is this machine's). */
  keep?: string[];
  drop?: string[];
  /** Columns holding JSON text, written as JSON. */
  json?: string[];
  sidecars?: Sidecar[];
  stamp: string[];
  label: string[];
}

const D = PLAN_DIR;
export const PLAN_KINDS: PlanKind[] = [
  { kind: 'project', table: 'projects', single: `${D}/project.json`, key: 'id', where: 'id = ?',
    keep: ['name', 'description', 'color', 'vision', 'architecture', 'architecture_html', 'architecture_html_notes', 'feature_areas', 'plan_context', 'qa_command', 'epic_qa_gate', 'default_autonomy', 'created_at', 'updated_at'],
    json: ['feature_areas', 'plan_context'],
    sidecars: [{ field: 'vision', path: () => `${D}/vision.md` }, { field: 'architecture', path: () => `${D}/architecture.md` }, { field: 'architecture_html', path: () => `${D}/architecture.html` }],
    stamp: ['updated_at'], label: ['name'] },
  { kind: 'epic', table: 'epics', dir: `${D}/epics`, key: 'id', where: 'project_id = ?',
    drop: ['project_id', 'run_agent', 'running', 'run_note'], json: ['depends_on'], stamp: ['updated_at'], label: ['name'] },
  { kind: 'feature', table: 'goals', dir: `${D}/features`, key: 'id', where: 'project_id = ?',
    drop: ['project_id', 'budget_alert_state'], json: ['key_results', 'documented_scope', 'depends_on'], stamp: ['updated_at'], label: ['name'] },
  { kind: 'mockup', table: 'mockups', dir: `${D}/mockups`, key: 'id', where: 'project_id = ?',
    drop: ['project_id', 'agent_id', 'prompt', 'error'], sidecars: [{ field: 'html', path: (id) => `${D}/mockups/${id}.html` }],
    stamp: ['decided_at', 'completed_at', 'created_at'], label: ['notes', 'id'] },
  { kind: 'briefing', table: 'briefings', dir: `${D}/briefings`, key: 'id', where: 'project_id = ?',
    drop: ['project_id', 'agent_id', 'prompt', 'error', 'import_id'], json: ['rounds', 'mvp'],
    sidecars: [{ field: 'vision_doc', path: (id) => `${D}/briefings/${id}.vision.md` }], stamp: ['updated_at'], label: ['idea'] },
  { kind: 'design-system', table: 'design_systems', single: `${D}/design-system.json`, key: 'project_id', where: 'project_id = ?',
    keep: ['data', 'updated_at'], json: ['data'], stamp: ['updated_at'], label: [] },
  { kind: 'changelog', table: 'project_changelog', dir: `${D}/changelog`, key: 'id', where: 'project_id = ?',
    drop: ['project_id'], stamp: ['updated_at'], label: ['title'] },
  { kind: 'file', table: 'goal_files', dir: `${D}/files`, key: 'id', where: 'goal_id IN (SELECT id FROM goals WHERE project_id = ?)',
    drop: ['stored_name'], stamp: ['created_at'], label: ['name'] },
];

// ── reading and writing the repo ──────────────────────────────────────────────

interface PlanIO {
  local: boolean;
  listJson(dir: string): Promise<string[]>;
  read(rel: string): Promise<string | null>;
  write(rel: string, content: string): Promise<void>;
  remove(rel: string): Promise<void>;
  readBytes(rel: string): Promise<Buffer | null>;
  writeBytes(rel: string, data: Buffer): Promise<void>;
  fingerprint(): Promise<string>;
}
const SAFE = /^[A-Za-z0-9._/-]+$/;
const q = (rel: string) => { if (!SAFE.test(rel) || rel.includes('..')) throw new Error(`unsafe path ${rel}`); return `'${rel}'`; };

function localIO(repo: string): PlanIO {
  const abs = (rel: string) => { const a = resolveInRepo(repo, rel); if (!a) throw new Error(`"${rel}" is not inside the repo`); return a; };
  const walk = (dir: string, out: string[]) => {
    if (!fs.existsSync(dir)) return out;
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, out); else out.push(p);
    }
    return out;
  };
  return {
    local: true,
    async listJson(dir) { const a = abs(dir); return fs.existsSync(a) ? fs.readdirSync(a).filter((f) => f.endsWith('.json') && fs.statSync(path.join(a, f)).isFile()).sort().map((f) => `${dir}/${f}`) : []; },
    async read(rel) { const a = abs(rel); return fs.existsSync(a) ? fs.readFileSync(a, 'utf-8') : null; },
    async write(rel, content) { const a = abs(rel); fs.mkdirSync(path.dirname(a), { recursive: true }); fs.writeFileSync(a, content); },
    async remove(rel) { fs.rmSync(abs(rel), { recursive: true, force: true }); },
    async readBytes(rel) { const a = abs(rel); return fs.existsSync(a) ? fs.readFileSync(a) : null; },
    async writeBytes(rel, data) { const a = abs(rel); fs.mkdirSync(path.dirname(a), { recursive: true }); fs.writeFileSync(a, data); },
    async fingerprint() {
      const h = createHash('sha256');
      for (const f of walk(abs(D), [])) { const s = fs.statSync(f); h.update(`${f}:${s.size}:${s.mtimeMs}\n`); }
      return h.digest('hex');
    },
  };
}

/** A repo on another machine: through its runner (text only; a command lists and removes). */
function remoteIO(a: RepoAccess): PlanIO {
  const sh = async (cmd: string) => { const r = await a.run(cmd, 60_000); if (r.exitCode !== 0) throw new Error(`${cmd}: ${r.output.slice(-300)}`); return r.output; };
  return {
    local: false,
    async listJson(dir) {
      const out: string[] = [];
      for (let from = 1; ; from += 150) {
        const page = (await sh(`find ${q(dir)} -maxdepth 1 -type f -name '*.json' 2>/dev/null | LC_ALL=C sort | sed -n '${from},${from + 149}p'`)).split('\n').map((s) => s.trim()).filter(Boolean);
        out.push(...page);
        if (page.length < 150) return out;
      }
    },
    async read(rel) {
      const [f] = await a.readFiles([rel]);
      if (f?.error) throw new Error(`${rel}: ${f.error}`);
      return f?.exists ? f.content : null;
    },
    async write(rel, content) { await a.writeFile(rel, content); },
    async remove(rel) { await sh(`rm -rf -- ${q(rel)}`); },
    async readBytes() { throw new Error("a feature's files sync only for a repo on this machine"); },
    async writeBytes() { throw new Error("a feature's files sync only for a repo on this machine"); },
    async fingerprint() { return (await sh(`find ${D} -type f 2>/dev/null | LC_ALL=C sort | xargs cat 2>/dev/null | cksum`)).trim(); },
  };
}

function ioFor(repo: string): PlanIO {
  const a = repoAccessFor(repo);
  if (a.where === 'local') {
    if (!fs.existsSync(repo) || !fs.statSync(repo).isDirectory()) throw new Error(`the repo folder ${repo} is not on this machine`);
    return localIO(repo);
  }
  return remoteIO(a);
}

// ── records ───────────────────────────────────────────────────────────────────

const cols = (table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || v === 0 || (Array.isArray(v) && v.length === 0) || (typeof v === 'object' && v !== null && Object.keys(v).length === 0);
const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon((v as Rec)[k])])) : v;
/** The same value, whatever order its keys are in. */
const same = (a: unknown, b: unknown) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const stampOf = (k: PlanKind, r: Rec) => k.stamp.map((c) => String(r[c] ?? '')).filter(Boolean).sort().pop() ?? '';
const labelOf = (k: PlanKind, r: Rec, id: string) => String(k.label.map((c) => r[c]).find((v) => typeof v === 'string' && v) ?? id).slice(0, 60);

function planCols(k: PlanKind): string[] {
  const all = cols(k.table);
  return (k.keep ?? all.filter((c) => !(k.drop ?? []).includes(c))).filter((c) => all.includes(c) && c !== (k.single ? k.key : ''));
}

/** This project's records of a kind, as the plan holds them (JSON columns parsed). */
function dbRecords(k: PlanKind, projectId: string): Map<string, Rec> {
  const keep = planCols(k);
  const out = new Map<string, Rec>();
  for (const row of db.prepare(`SELECT * FROM ${k.table} WHERE ${k.where}`).all(projectId) as Rec[]) {
    const r: Rec = {};
    for (const c of keep) {
      let v = row[c];
      if (k.json?.includes(c) && typeof v === 'string') { try { v = JSON.parse(v); } catch { /* kept as text */ } }
      r[c] = v;
    }
    out.set(k.single ? 'single' : String(row[k.key]), r);
  }
  return out;
}

function toDb(k: PlanKind, c: string, v: unknown): unknown {
  if (k.json?.includes(c) && typeof v !== 'string') return JSON.stringify(v ?? null);
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v !== null && typeof v === 'object') return JSON.stringify(v);
  return v;
}

/** Field by field, against the base. */
function merge(k: PlanKind, base: Rec | null, here: Rec, there: Rec, name: string, conflicts: string[]): Rec {
  const out: Rec = {};
  const hereNewer = stampOf(k, here) >= stampOf(k, there);
  for (const c of new Set([...Object.keys(here), ...Object.keys(there)])) {
    const h = here[c], t = there[c];
    if (!(c in there)) { out[c] = h; continue; }
    if (!(c in here)) { out[c] = t; continue; }
    if (same(h, t)) { out[c] = h; continue; }
    if (base) {
      if (same(h, base[c])) { out[c] = t; continue; }
      if (same(t, base[c])) { out[c] = h; continue; }
    } else {
      if (isEmpty(h)) { out[c] = t; continue; }
      if (isEmpty(t)) { out[c] = h; continue; }
    }
    if (!k.stamp.includes(c)) conflicts.push(`${k.kind} "${name}": ${c} changed on both sides — kept the newer edit (${hereNewer ? 'this computer' : 'the pulled one'})`);
    out[c] = hereNewer ? h : t;
  }
  for (const s of k.stamp) {
    const v = [here[s], there[s]].map((x) => String(x ?? '')).sort().pop();
    if (s in out && v) out[s] = v;
  }
  return out;
}

// ── one sync ──────────────────────────────────────────────────────────────────

export interface PlanSyncResult { written: string[]; loaded: string[]; removed: string[]; conflicts: string[]; errors: string[]; at: string }

interface ProjectRow { id: string; name: string; primary_repo: string; plan_remote_id: string }

const running = new Map<string, Promise<PlanSyncResult>>();
/** Sync one project's plan with its repo, now. One at a time per project. */
export function syncPlan(projectId: string): Promise<PlanSyncResult> {
  const prev = running.get(projectId);
  if (prev) return prev;
  const p = doSync(projectId).finally(() => running.delete(projectId));
  running.set(projectId, p);
  return p;
}

async function doSync(projectId: string): Promise<PlanSyncResult> {
  const res: PlanSyncResult = { written: [], loaded: [], removed: [], conflicts: [], errors: [], at: new Date().toISOString() };
  const finish = () => {
    db.prepare('UPDATE projects SET plan_synced_at = ?, plan_sync_error = ? WHERE id = ?').run(res.at, res.errors.join(' · ').slice(0, 1000), projectId);
    lastPrint.set(projectId, '');   // looked at again next tick
    return res;
  };
  const proj = db.prepare('SELECT id, name, primary_repo, plan_remote_id FROM projects WHERE id = ?').get(projectId) as ProjectRow | undefined;
  if (!proj) throw new Error('project not found');
  if (!proj.primary_repo) { res.errors.push('the project has no repo yet — add one to keep its plan in it'); return finish(); }
  let io: PlanIO;
  try { io = ioFor(proj.primary_repo); } catch (err) { res.errors.push(err instanceof Error ? err.message : String(err)); return finish(); }

  // Whose plan the folder holds.
  const projectKind = PLAN_KINDS[0];
  let planId = proj.plan_remote_id || proj.id;
  let fileProject: Rec | null = null;
  try {
    const raw = await io.read(projectKind.single!);
    if (raw !== null) fileProject = JSON.parse(raw) as Rec;
  } catch (err) {
    res.errors.push(`${projectKind.single} could not be read (a merge conflict?) — fix it, and the plan syncs again: ${err instanceof Error ? err.message : err}`);
    return finish();
  }
  const fileId = typeof fileProject?.id === 'string' ? fileProject.id : '';
  if (fileId && fileId !== proj.id && fileId !== proj.plan_remote_id) {
    const owner = db.prepare("SELECT name FROM projects WHERE id != ? AND (id = ? OR plan_remote_id = ?) AND COALESCE(archived_at, '') = ''").get(proj.id, fileId, fileId) as { name: string } | undefined;
    if (owner) { res.errors.push(`this repo's ${D}/ already holds the plan of "${owner.name}" — one project's plan per repo`); return finish(); }
    db.prepare('UPDATE projects SET plan_remote_id = ? WHERE id = ?').run(fileId, proj.id);
    planId = fileId;
  }

  const baseOf = new Map((db.prepare('SELECT key, record FROM plan_sync_base WHERE project_id = ?').all(projectId) as { key: string; record: string }[])
    .map((r) => [r.key, JSON.parse(r.record) as Rec]));
  const setBase = db.prepare('INSERT INTO plan_sync_base (project_id, key, record) VALUES (?, ?, ?) ON CONFLICT(project_id, key) DO UPDATE SET record = excluded.record');
  const dropBase = db.prepare('DELETE FROM plan_sync_base WHERE project_id = ? AND key = ?');

  for (const k of PLAN_KINDS) {
    try { await syncKind(k, proj, planId, io, fileProject, baseOf, res, setBase, dropBase); }
    catch (err) { res.errors.push(`${k.kind}: ${err instanceof Error ? err.message : String(err)}`); }
  }
  return finish();
}

async function syncKind(
  k: PlanKind, proj: ProjectRow, planId: string, io: PlanIO, fileProject: Rec | null, baseOf: Map<string, Rec>, res: PlanSyncResult,
  setBase: { run: (...a: unknown[]) => unknown }, dropBase: { run: (...a: unknown[]) => unknown },
): Promise<void> {
  const here = dbRecords(k, proj.id);
  const there = new Map<string, Rec>();
  const unreadable = new Set<string>();
  const jsonPath = (id: string) => k.single ?? `${k.dir}/${id}.json`;

  const paths = k.single ? [k.single] : await io.listJson(k.dir!);
  for (const p of paths) {
    const id = k.single ? 'single' : path.basename(p, '.json');
    try {
      const raw = k.single === PLAN_KINDS[0].single ? (fileProject ? JSON.stringify(fileProject) : null) : await io.read(p);
      if (raw === null) continue;
      const r = JSON.parse(raw) as Rec;
      if (k.single) delete r.id; else r.id = id;
      for (const s of k.sidecars ?? []) r[s.field] = (await io.read(s.path(id))) ?? '';   // no file: empty
      there.set(id, r);
    } catch {
      unreadable.add(id);
      res.errors.push(`${p} could not be read (a merge conflict?) — left as it is`);
    }
  }

  const keyOf = (id: string) => `${k.kind}:${id}`;
  const known = new Set(planCols(k));
  const ids = new Set([...here.keys(), ...there.keys(), ...[...baseOf.keys()].filter((x) => x.startsWith(`${k.kind}:`)).map((x) => x.slice(k.kind.length + 1))]);
  for (const id of ids) {
    if (unreadable.has(id)) continue;
    const h = here.get(id), t = there.get(id), b = baseOf.get(keyOf(id)) ?? null;
    if (t) for (const c of Object.keys(t)) if (!known.has(c)) delete t[c];   // a field this version does not know
    let merged: Rec | null;
    if (h && t) merged = merge(k, b, h, t, labelOf(k, h, id), res.conflicts);
    else if (h) merged = b && same(h, b) ? null : h;                         // removed there, untouched here → removed
    else if (t) merged = b && same(t, b) ? null : t;                         // removed here, untouched there → removed
    else merged = null;

    if (!merged) {
      if (h) { await removeHere(k, id, proj.id); res.loaded.push(`${k.kind}:${id} removed`); }
      if (t) { await removeThere(k, id, io); res.removed.push(jsonPath(id)); }
      dropBase.run(proj.id, keyOf(id));
      continue;
    }
    if (!h || !same(merged, h)) { await saveHere(k, id, merged, proj.id, io, !h); res.loaded.push(`${k.kind}:${id}`); }
    if (!t || !same(merged, t)) { await saveThere(k, id, merged, io, planId, !t); res.written.push(jsonPath(id)); }
    setBase.run(proj.id, keyOf(id), JSON.stringify(merged));
  }
}

async function saveThere(k: PlanKind, id: string, r: Rec, io: PlanIO, planId: string, fresh: boolean): Promise<void> {
  const body: Rec = k.single === PLAN_KINDS[0].single ? { id: planId } : {};
  for (const [c, v] of Object.entries(r)) if (!(k.sidecars ?? []).some((s) => s.field === c)) body[c] = v;
  if (!k.single) body.id = id;
  for (const s of k.sidecars ?? []) {
    const v = String(r[s.field] ?? '');
    const cur = await io.read(s.path(id));
    if (v ? cur !== v : cur !== null) { if (v) await io.write(s.path(id), v); else await io.remove(s.path(id)); }
  }
  if (k.kind === 'file' && fresh) {
    const blob = fs.existsSync(path.join(featureFilesDir(String(r.goal_id)), id)) ? fs.readFileSync(path.join(featureFilesDir(String(r.goal_id)), id)) : null;
    if (blob) await io.writeBytes(`${k.dir}/${id}/${safeFilename(String(r.name), 'file')}`, blob);
  }
  await io.write(k.single ?? `${k.dir}/${id}.json`, `${JSON.stringify(body, null, 2)}\n`);
}

async function removeThere(k: PlanKind, id: string, io: PlanIO): Promise<void> {
  await io.remove(k.single ?? `${k.dir}/${id}.json`);
  for (const s of k.sidecars ?? []) await io.remove(s.path(id));
  if (k.kind === 'file') await io.remove(`${k.dir}/${id}`);
}

async function saveHere(k: PlanKind, id: string, r: Rec, projectId: string, io: PlanIO, fresh: boolean): Promise<void> {
  const known = new Set(cols(k.table));
  const entries = Object.entries(r).filter(([c]) => known.has(c) && c !== 'id' && c !== k.key);
  if (k.kind === 'project') {
    if (!entries.length) return;
    db.prepare(`UPDATE projects SET ${entries.map(([c]) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...entries.map(([c, v]) => toDb(k, c, v)), projectId);
    return;
  }
  if (k.kind === 'file') {
    if (!fresh) return;                                   // a feature's file does not change
    const goalId = String(r.goal_id);
    const blob = await io.readBytes(`${k.dir}/${id}/${safeFilename(String(r.name), 'file')}`);
    if (!blob) throw new Error(`${k.dir}/${id}/ has no file in it`);
    fs.mkdirSync(featureFilesDir(goalId), { recursive: true });
    fs.writeFileSync(path.join(featureFilesDir(goalId), id), blob);
  }
  const row: Rec = Object.fromEntries(entries.map(([c, v]) => [c, toDb(k, c, v)]));
  row[k.key] = k.single ? projectId : id;
  if (known.has('project_id')) row.project_id = projectId;
  if (k.kind === 'file') row.stored_name = id;
  const names = Object.keys(row);
  const update = names.filter((c) => c !== k.key);
  db.prepare(`INSERT INTO ${k.table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})
    ON CONFLICT(${k.key}) DO UPDATE SET ${update.map((c) => `${c} = excluded.${c}`).join(', ')}`).run(...names.map((c) => row[c]));
}

async function removeHere(k: PlanKind, id: string, projectId: string): Promise<void> {
  if (k.kind === 'project') return;
  if (k.kind === 'feature') { const { deleteFeatureCascade } = await import('../routes/goals.js'); deleteFeatureCascade(id); return; }
  if (k.kind === 'epic') { const { removeEpic } = await import('./roadmap.js'); removeEpic(id); return; }
  if (k.kind === 'changelog') { const { deleteEntry } = await import('./project-changelog.js'); deleteEntry(id); return; }
  if (k.kind === 'file') {
    const r = db.prepare('SELECT goal_id FROM goal_files WHERE id = ?').get(id) as { goal_id: string } | undefined;
    if (r) fs.rmSync(path.join(featureFilesDir(r.goal_id), id), { force: true });
  }
  db.prepare(`DELETE FROM ${k.table} WHERE ${k.key} = ?`).run(k.single ? projectId : id);
}

// ── kept in sync ──────────────────────────────────────────────────────────────

const lastPrint = new Map<string, string>();
function dbPrint(projectId: string): string {
  const h = createHash('sha256');
  for (const k of PLAN_KINDS) h.update(JSON.stringify([...dbRecords(k, projectId)]));
  return h.digest('hex');
}

/** Every project with the switch on and a repo: synced when its records or its folder changed. */
export async function planSyncTick(): Promise<void> {
  const rows = db.prepare("SELECT id, primary_repo FROM projects WHERE plan_sync = 1 AND primary_repo != '' AND COALESCE(archived_at, '') = ''").all() as { id: string; primary_repo: string }[];
  for (const r of rows) {
    try {
      let print = dbPrint(r.id);
      try { print += await ioFor(r.primary_repo).fingerprint(); } catch { /* the sync says why */ }
      if (lastPrint.get(r.id) === print) continue;
      const res = await syncPlan(r.id);
      if (res.written.length || res.loaded.length || res.removed.length) {
        console.log(`[plan-sync] ${r.id.slice(0, 8)}: ${res.written.length} written, ${res.loaded.length} loaded, ${res.removed.length} removed${res.conflicts.length ? `, ${res.conflicts.length} conflict(s)` : ''}`);
      }
      let after = dbPrint(r.id);
      try { after += await ioFor(r.primary_repo).fingerprint(); } catch { /* as above */ }
      lastPrint.set(r.id, after);
    } catch (err) {
      console.warn(`[plan-sync] ${r.id.slice(0, 8)}:`, err instanceof Error ? err.message : err);
    }
  }
}

let timer: ReturnType<typeof setInterval> | null = null;
let ticking = false;
export function startPlanSync(ms = PLAN_TICK_MS): void {
  if (timer) return;
  const run = () => { if (ticking) return; ticking = true; planSyncTick().finally(() => { ticking = false; }); };
  timer = setInterval(run, ms);
  timer.unref?.();
  setTimeout(run, 2000).unref?.();
}
export function stopPlanSync(): void { if (timer) clearInterval(timer); timer = null; }

export interface PlanSyncStatus { enabled: boolean; dir: string; syncedAt: string; error: string }
export function planSyncStatus(row: Rec): PlanSyncStatus {
  return { enabled: row.plan_sync === undefined ? true : !!row.plan_sync, dir: D, syncedAt: String(row.plan_synced_at ?? ''), error: String(row.plan_sync_error ?? '') };
}
