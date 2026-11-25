/**
 * CODEATLAS 1 — ACCEPTANCE CONTRACT (docs/codeatlas-map). Locked: the build must meet it as written.
 *
 * ── The engine: packages/codeatlas/src/index.ts exports ───────────────────────────────────────
 *   indexRepo(repoPath, atlasPath): Promise<{ status: 'ready' | 'up-to-date'; parsed: string[] }>
 *       Builds or brings up to date the SQLite atlas at atlasPath. `parsed` = the repo-relative
 *       paths of the files (re)parsed by THIS call; 'up-to-date' (and parsed = []) when nothing
 *       changed since the atlas was built (commit and working tree).
 *   readAtlas(atlasPath): AtlasData (below).
 *
 * ── Ids and edges ────────────────────────────────────────────────────────────────────────────
 *   File ids are repo-relative paths with '/' ("src/a.ts", "pkg/util.py").
 *   Symbol ids are "<file>#<qualified name>": "src/a.ts#helper", "src/a.ts#Base.greet".
 *   Symbols are functions, classes, methods and EXPORTED (TS/JS) variables; locals are not symbols.
 *   An edge: { from, to, kind, certainty }.
 *     kind 'import'      from = importing file id, to = imported file id
 *     kind 'call' | 'inheritance' | 'reference'   from/to = symbol ids
 *     certainty 'resolved' (to is an id) | 'unresolved' (to === null — never a guessed target)
 *   Python imports: `from M import n` → edge to M/n.py (or M/n/__init__.py) when n is a module
 *   file there, else to M's own file (M.py or M/__init__.py); `import a.b` → a/b.py (or
 *   a/b/__init__.py); relative modules resolve from the importing file's package.
 *   TS/JS imports: relative specifiers only ('./x', '../y/z.js'), resolved to the tracked file.
 *   An edge's printed key: "<kind> <from> -> <to>", or "<kind> <from> -> ?" when unresolved.
 *
 * ── The practice repos: packages/codeatlas/fixtures/ ─────────────────────────────────────────
 *   `node packages/codeatlas/fixtures/generate.mjs <outDir>` creates two git repos, <outDir>/ts and
 *   <outDir>/py, identical on every run (same commit shas). fixtures/README.md holds, in ONE
 *   fenced block opened with ```json codeatlas-expected, an object { ts: Expected, py: Expected }.
 *
 * ── The server: server/src/routes/atlas.ts default-exports an express Router, mounted at /api/atlas
 *   GET    /api/atlas                     → AtlasMap[] (listing never maps anything)
 *   POST   /api/atlas                     body {path} | {machineId, path} | {gitUrl} → AtlasMap
 *   GET    /api/atlas/:id                 → AtlasMap; opening it re-maps first when the repo moved on
 *   POST   /api/atlas/:id/refresh         → AtlasMap
 *   DELETE /api/atlas/:id                 → 204; removes the atlas file and any git-URL clone
 *   `?wait=1` on POST, GET /:id and refresh answers only once the map is 'ready' or 'failed'.
 *   Atlases and clones live under process.env.NEONCORE_ATLAS_DIR (default ~/.neoncore/atlas);
 *   clones under <that>/clones/.
 *   Another machine is reached ONLY through the machine call registered with setMachineCall()
 *   (server/src/lib/repo-access.ts), and the runner side is handleRepoOp() in
 *   agent/runner/repo-ops.js — so its allowlist applies. A runner that is not connected answers
 *   { ok: false, error: 'its runner is not connected' }: the map is 'failed' with an error that
 *   says "machine offline".
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after } from 'node:test';
import { ACC_BASE } from './setup-env.ts';

export const ROOT = path.resolve(import.meta.dirname, '..', '..');
export const ATLAS_DIR = process.env.NEONCORE_ATLAS_DIR!;

export interface Expected {
  files: number; symbols: number; connections: number;
  symbolIds: string[]; resolvedEdges: string[]; unresolvedEdges: string[];
  cycle: string[]; hotspot: string; coupledPair: [string, string]; singleAuthor: string;
}
export interface AtlasEdge { from: string; to: string | null; kind: 'import' | 'call' | 'inheritance' | 'reference'; certainty: 'resolved' | 'unresolved' }
export interface AtlasData {
  summary: { files: number; symbols: number; connections: number };
  builtFrom: { commit: string };
  files: { path: string; commits: number }[];
  symbols: { id: string; file: string; name: string; kind: 'function' | 'class' | 'method' | 'variable' }[];
  edges: AtlasEdge[];
  cycles: string[][];
  hotspots: { file: string; score: number }[];
  hiddenCoupling: { a: string; b: string; support: number }[];
  singleAuthor: string[];
}
export interface AtlasMap {
  id: string;
  status: 'queued' | 'mapping' | 'ready' | 'failed';
  error?: string;
  source: { kind: 'path' | 'machine' | 'git'; path?: string; machineId?: string; gitUrl?: string };
  atlasFile: string;
  clonePath?: string;
  builtFrom?: { commit: string };
  summary?: { files: number; symbols: number; connections: number };
  cycles?: string[][];
  hotspots?: { file: string; score: number }[];
  hiddenCoupling?: { a: string; b: string; support: number }[];
  singleAuthor?: string[];
}

// ── the engine ─────────────────────────────────────────────────────────────────────────────
export async function engine(): Promise<{
  indexRepo: (repoPath: string, atlasPath: string) => Promise<{ status: 'ready' | 'up-to-date'; parsed: string[] }>;
  readAtlas: (atlasPath: string) => AtlasData | Promise<AtlasData>;
}> {
  return await import('../../packages/codeatlas/src/index.ts');
}

// ── temp dirs and git ──────────────────────────────────────────────────────────────────────
let n = 0;
export function tmp(label: string): string {
  const dir = path.join(ACC_BASE, `${label}-${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const ID = { GIT_AUTHOR_NAME: 'Acceptance', GIT_AUTHOR_EMAIL: 'acceptance@codeatlas.test', GIT_COMMITTER_NAME: 'Acceptance', GIT_COMMITTER_EMAIL: 'acceptance@codeatlas.test' };
export function git(cwd: string, args: string[], env: Record<string, string> = {}): string {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, ...ID, ...env }, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
  }).trim();
}

/** Commit everything, dated one day after the repo's last commit (so no time window drops it). */
export function commitAll(repo: string, message: string): string {
  const last = git(repo, ['log', '-1', '--format=%cI']);
  const date = new Date(Date.parse(last) + 86_400_000).toISOString();
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', message], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
  return git(repo, ['rev-parse', 'HEAD']);
}

/** A small git repo with exactly these files, one commit. */
export function writeRepo(dir: string, files: Record<string, string>): string {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  git(dir, ['-c', 'init.defaultBranch=main', 'init', '-q']);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'initial'], { GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' });
  return dir;
}

// ── the practice repos ─────────────────────────────────────────────────────────────────────
export function generateFixtures(outDir: string): { ts: string; py: string } {
  const script = path.join(ROOT, 'packages', 'codeatlas', 'fixtures', 'generate.mjs');
  execFileSync(process.execPath, [script, outDir], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  const ts = path.join(outDir, 'ts');
  const py = path.join(outDir, 'py');
  for (const r of [ts, py]) if (!fs.existsSync(path.join(r, '.git'))) throw new Error(`generate.mjs did not create the git repo ${r}`);
  return { ts, py };
}

export function readExpected(): { ts: Expected; py: Expected } {
  const readme = fs.readFileSync(path.join(ROOT, 'packages', 'codeatlas', 'fixtures', 'README.md'), 'utf8');
  const blocks = [...readme.matchAll(/```json codeatlas-expected\s*\n([\s\S]*?)\n```/g)];
  if (blocks.length !== 1) throw new Error(`fixtures/README.md must hold exactly one \`\`\`json codeatlas-expected block (found ${blocks.length})`);
  return JSON.parse(blocks[0][1]);
}

const TS_EXT = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
const PY_EXT = /\.py$/;
export function trackedSources(repo: string, lang: 'ts' | 'py'): string[] {
  const all = git(repo, ['ls-files']).split('\n').filter(Boolean);
  return all.filter((f) => (lang === 'ts' ? TS_EXT : PY_EXT).test(f)).sort();
}

// ── edges ──────────────────────────────────────────────────────────────────────────────────
export const edgeKey = (e: AtlasEdge) => `${e.kind} ${e.from} -> ${e.certainty === 'unresolved' ? '?' : e.to}`;
export const resolvedKeys = (edges: AtlasEdge[]) => new Set(edges.filter((e) => e.certainty === 'resolved').map(edgeKey));
export const unresolvedKeys = (edges: AtlasEdge[]) => edges.filter((e) => e.certainty === 'unresolved').map(edgeKey).sort();
export const fileOf = (id: string) => id.split('#')[0];
export const sorted = <T>(xs: Iterable<T>) => [...xs].sort();

/**
 * The import edges read straight from the source with plain text rules — an answer the indexer
 * cannot influence. TS/JS: relative specifiers of import/export-from statements. Python: the rules
 * in the header comment.
 */
export function importGraph(repo: string, lang: 'ts' | 'py'): Set<string> {
  const files = trackedSources(repo, lang);
  const have = new Set(files);
  const out = new Set<string>();
  for (const f of files) {
    const text = fs.readFileSync(path.join(repo, f), 'utf8');
    const dir = path.posix.dirname(f);
    if (lang === 'ts') {
      const specs = [...text.matchAll(/^\s*(?:import\s+(?:[^'";]*?\s*from\s*)?|export\s+[^'";]*?\s*from\s*)['"](\.{1,2}\/[^'"]+)['"]/gm)].map((m) => m[1]);
      for (const spec of specs) {
        const base = path.posix.normalize(path.posix.join(dir, spec));
        const cands = [base, base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'), `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.mjs`, `${base}/index.ts`, `${base}/index.js`];
        const hit = cands.find((c) => have.has(c));
        if (hit) out.add(`import ${f} -> ${hit}`);
      }
    } else {
      const modFile = (mod: string): string | null => {
        const p = mod.replace(/\./g, '/');
        return [`${p}.py`, `${p}/__init__.py`].find((c) => have.has(c)) ?? null;
      };
      const absolute = (mod: string): string => {
        const dots = mod.match(/^\.*/)![0].length;
        if (!dots) return mod;
        let pkg = dir === '.' ? '' : dir;
        for (let i = 1; i < dots; i++) pkg = path.posix.dirname(pkg) === '.' ? '' : path.posix.dirname(pkg);
        const rest = mod.slice(dots);
        return [pkg.replace(/\//g, '.'), rest].filter(Boolean).join('.');
      };
      for (const m of text.matchAll(/^\s*from\s+([.\w]+)\s+import\s+(\([\s\S]*?\)|[^\n#]+)/gm)) {
        const mod = absolute(m[1]);
        const names = m[2].replace(/[()]/g, '').split(',').map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean);
        for (const name of names) {
          const sub = mod ? modFile(`${mod}.${name}`) : modFile(name);
          const hit = sub ?? (mod ? modFile(mod) : null);
          if (hit) out.add(`import ${f} -> ${hit}`);
        }
      }
      for (const m of text.matchAll(/^\s*import\s+([\w.]+(?:\s+as\s+\w+)?(?:\s*,\s*[\w.]+(?:\s+as\s+\w+)?)*)/gm)) {
        for (const part of m[1].split(',')) {
          const hit = modFile(part.trim().split(/\s+as\s+/)[0]);
          if (hit) out.add(`import ${f} -> ${hit}`);
        }
      }
    }
  }
  return out;
}

// ── read-only proof ────────────────────────────────────────────────────────────────────────
/** Every file in the repo (including .git, except the index git itself refreshes) → sha256, plus status and HEAD. */
export function snapshot(repo: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const ent of fs.readdirSync(path.join(repo, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      if (r === '.git/index' || r === '.git/index.lock') continue;
      if (ent.isDirectory()) walk(r);
      else out[r] = crypto.createHash('sha256').update(fs.readFileSync(path.join(repo, r))).digest('hex');
    }
  };
  walk('');
  out['(status)'] = git(repo, ['status', '--porcelain']);
  out['(HEAD)'] = git(repo, ['rev-parse', 'HEAD']);
  return out;
}

// ── the server ─────────────────────────────────────────────────────────────────────────────
export async function startAtlasServer() {
  const { installStubIO } = await import('../../server/test/helpers/stub-io.ts');
  const io = installStubIO();
  const express = (await import('express')).default;
  const router = (await import('../../server/src/routes/atlas.ts')).default;
  const app = express();
  app.use(express.json({ limit: '50mb' }));
  app.use('/api/atlas', router);
  const server = await new Promise<import('node:http').Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  after(() => new Promise<void>((r) => server.close(() => r())));
  return { base, io };
}

export async function call(base: string, method: string, url: string, body?: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${base}${url}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, json };
}

/** Map through the API and wait for the result. */
export async function mapVia(base: string, body: unknown): Promise<{ status: number; map: AtlasMap }> {
  const r = await call(base, 'POST', '/api/atlas?wait=1', body);
  return { status: r.status, map: r.json };
}

/** The parts of a map that must agree whichever way the repo was reached. */
export function comparable(m: AtlasMap | AtlasData) {
  return {
    summary: { files: m.summary!.files, symbols: m.summary!.symbols, connections: m.summary!.connections },
    cycles: (m.cycles ?? []).map((c) => sorted(c).join(' ')).sort(),
    hotspots: (m.hotspots ?? []).map((h) => h.file),
    hiddenCoupling: (m.hiddenCoupling ?? []).map((p) => sorted([p.a, p.b]).join(' ')).sort(),
    singleAuthor: sorted(m.singleAuthor ?? []),
  };
}

/**
 * A server module may leave a timer running; once this file's tests have finished, do not let
 * that keep the process alive. (An unref'd timer never holds the process open by itself.)
 */
export function exitWhenDone(): void {
  after(() => { setTimeout(() => process.exit(), 2000).unref(); });
}
