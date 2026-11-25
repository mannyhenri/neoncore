/**
 * CODEATLAS JOBS — building a map, in a child process (packages/codeatlas worker), so a huge or hostile
 * repo can be timed out and killed without taking the server with it. ONE job per map id: a second
 * start while one runs gets the same promise. Jobs live in memory; a server that stops mid-job leaves
 * the row 'mapping', and the boot sweep (store.sweepInterruptedMaps) fails it.
 *
 * The worker reads one JSON job on stdin ({repoPath | records, atlasPath}) and prints one JSON line:
 * the row summary, or {ok:false, error}. Nothing from the mapped repo is executed or followed.
 */
import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import { terminalSink } from '../log-stream.js';
import { getMap, updateMap, type AtlasMap, type AtlasSummary } from './store.js';

const here = path.dirname(fileURLToPath(import.meta.url));
/** server/src/lib/atlas or server/dist/lib/atlas → the repo root. */
export const REPO_ROOT = path.resolve(here, '..', '..', '..', '..');

/** 'src' when the server itself runs under tsx (this file is .ts), else 'dist'. */
export const WORKER_MODES = ['src', 'dist'] as const;
export type WorkerMode = (typeof WORKER_MODES)[number];
const CURRENT_MODE: WorkerMode = fileURLToPath(import.meta.url).endsWith('.ts') ? 'src' : 'dist';

/** The node arguments that start the worker. */
export function workerCommand(mode: WorkerMode = CURRENT_MODE): string[] {
  const pkg = path.join(REPO_ROOT, 'packages', 'codeatlas');
  return mode === 'src' ? ['--import', 'tsx', path.join(pkg, 'src', 'worker.ts')] : [path.join(pkg, 'dist', 'worker.js')];
}

export const DEFAULT_TIMEOUT_MS = 10 * 60_000;
export type JobInput = { repoPath: string } | { records: unknown };
interface WorkerOk extends AtlasSummary { ok: true; status: string; parsed: string[]; builtFrom: { commit: string | null }; fingerprint: string }
type WorkerOut = WorkerOk | { ok: false; error: string };

function runWorker(job: Record<string, unknown>, timeoutMs: number, label: string): Promise<WorkerOut> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, workerCommand(), { cwd: REPO_ROOT, env: process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; let err = ''; let killed = false;
    const sink = terminalSink(`atlas · ${label}`);
    const timer = setTimeout(() => { killed = true; child.kill('SIGKILL'); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; sink.write(d); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: `the mapper could not start: ${e.message}` }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      sink.flush();
      if (killed) return resolve({ ok: false, error: `timed out after ${Math.round(timeoutMs / 1000)} s: the mapper was stopped` });
      const line = out.trim().split('\n').filter(Boolean).at(-1) ?? '';
      try { resolve(JSON.parse(line) as WorkerOut); } catch {
        resolve({ ok: false, error: `the mapper exited ${code} without a result${err ? `: ${err.trim().slice(-500)}` : ''}` });
      }
    });
    child.stdin.on('error', () => { /* the child died before reading; 'close' reports it */ });
    child.stdin.end(JSON.stringify(job));
  });
}

const jobs = new Map<string, Promise<AtlasMap>>();

/** The running job for a map, if any. */
export function jobFor(id: string): Promise<AtlasMap> | undefined {
  return jobs.get(id);
}

/** Build (or bring up to date) a map's atlas. Resolves with the row once it is ready or failed. */
export function startMapJob(id: string, input: JobInput, opts: { timeoutMs?: number } = {}): Promise<AtlasMap> {
  const running = jobs.get(id);
  if (running) return running;
  const map = getMap(id);
  if (!map) return Promise.reject(new Error(`no map ${id}`));
  updateMap(id, { status: 'mapping', error: '' });
  const label = map.source.kind === 'git' ? map.source.gitUrl : map.source.path;
  const job = runWorker({ ...input, atlasPath: map.atlasFile }, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, label)
    .then((out) => {
      if (!out.ok) return updateMap(id, { status: 'failed', error: out.error })!;
      return updateMap(id, {
        status: 'ready', error: '', fingerprint: out.fingerprint, builtFrom: out.builtFrom?.commit ?? '',
        summary: { summary: out.summary, cycles: out.cycles, hotspots: out.hotspots, hiddenCoupling: out.hiddenCoupling, singleAuthor: out.singleAuthor },
      })!;
    })
    .finally(() => { jobs.delete(id); });
  jobs.set(id, job);
  return job;
}
