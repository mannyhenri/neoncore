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
import { redactCredentials } from './clone.js';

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
/** What a job maps: given directly, or prepared inside the job (a clone, a runner call) so its time
 *  counts as 'mapping' and its failure becomes the map's reason. */
export type JobSource = JobInput | (() => Promise<JobInput>);
interface WorkerOk extends AtlasSummary { ok: true; status: string; parsed: string[]; builtFrom: { commit: string | null }; fingerprint: string }
type WorkerOut = WorkerOk | { ok: false; error: string };

function runWorker(job: Record<string, unknown>, timeoutMs: number, label: string, onKill?: (kill: () => void) => void): Promise<WorkerOut> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, workerCommand(), { cwd: REPO_ROOT, env: process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    onKill?.(() => child.kill('SIGKILL'));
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
const cancels = new Map<string, () => void>();

/** Stop a map's running job at once (Remove): its worker is killed, or it stops waiting. False if none runs. */
export function cancelJob(id: string): boolean {
  const cancel = cancels.get(id);
  if (!cancel) return false;
  cancel();
  return true;
}

// ── limits: how many workers run at once (a screen opening many maps must not start them all) ─────
const DEFAULT_LIMITS = { maps: 2, fingerprints: 4 };
/** A slot counter: take() is synchronous when a slot is free, otherwise waits its turn. */
class Slots {
  active = 0;
  private waiting: (() => void)[] = [];
  constructor(public limit: number) {}
  tryTake(): boolean { if (this.active >= this.limit) return false; this.active++; return true; }
  take(): Promise<void> { return this.tryTake() ? Promise.resolve() : new Promise((resolve) => this.waiting.push(() => { this.active++; resolve(); })); }
  give(): void { this.active--; while (this.waiting.length && this.active < this.limit) this.waiting.shift()!(); }
  get queued(): number { return this.waiting.length; }
}
const mapSlots = new Slots(DEFAULT_LIMITS.maps);
const fingerprintSlots = new Slots(DEFAULT_LIMITS.fingerprints);

/** TEST ONLY — other limits ({} restores the defaults). */
export function setJobLimits(limits: { maps?: number; fingerprints?: number }): void {
  mapSlots.limit = limits.maps ?? DEFAULT_LIMITS.maps;
  fingerprintSlots.limit = limits.fingerprints ?? DEFAULT_LIMITS.fingerprints;
}
/** Workers running now, and jobs waiting for a slot. */
export function jobLoad(): { maps: number; fingerprints: number; waiting: number } {
  return { maps: mapSlots.active, fingerprints: fingerprintSlots.active, waiting: mapSlots.queued + fingerprintSlots.queued };
}

/** The running job for a map, if any. */
export function jobFor(id: string): Promise<AtlasMap> | undefined {
  return jobs.get(id);
}

/** Build (or bring up to date) a map's atlas. Resolves with the row once it is ready or failed. */
export function startMapJob(id: string, input: JobSource, opts: { timeoutMs?: number } = {}): Promise<AtlasMap> {
  const running = jobs.get(id);
  if (running) return running;
  const map = getMap(id);
  if (!map) return Promise.reject(new Error(`no map ${id}`));
  // A free slot is taken at once (the map shows 'mapping'); otherwise it shows 'queued' until one frees.
  const free = mapSlots.tryTake();
  updateMap(id, { status: free ? 'mapping' : 'queued', error: '' });
  const label = map.source.kind === 'git' ? redactCredentials(map.source.gitUrl) : map.source.path;
  // Cancel: the job answers at once. A worker is killed; a step that cannot be stopped (a clone in
  // progress) finishes on its own and its result is dropped. The slot is given back exactly once.
  let stopped = false;
  let kill: (() => void) | null = null;
  let held = free;
  let released = false;
  const release = () => { if (held && !released) { released = true; mapSlots.give(); } };
  let stop!: () => void;
  const cancelled = new Promise<WorkerOut>((resolve) => { stop = () => { stopped = true; kill?.(); resolve({ ok: false, error: 'cancelled: the map was removed while it was being built' }); }; });
  const work = (free ? Promise.resolve() : mapSlots.take().then(() => { held = true; if (stopped) release(); else updateMap(id, { status: 'mapping' }); }))
    .then(() => { if (stopped) throw new Error('cancelled'); return typeof input === 'function' ? input() : input; })
    .then((prepared) => { if (stopped) throw new Error('cancelled'); return runWorker({ ...prepared, atlasPath: map.atlasFile, source: map.source }, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, label, (k) => { kill = k; }); })
    .catch((err): WorkerOut => ({ ok: false, error: err instanceof Error ? err.message : String(err) }));
  const job = Promise.race([work, cancelled])
    .then((out) => {
      if (!out.ok) return updateMap(id, { status: 'failed', error: out.error })!;
      return updateMap(id, {
        status: 'ready', error: '', fingerprint: out.fingerprint, builtFrom: out.builtFrom?.commit ?? '',
        summary: { summary: out.summary, cycles: out.cycles, hotspots: out.hotspots, hiddenCoupling: out.hiddenCoupling, singleAuthor: out.singleAuthor, warnings: out.warnings ?? [] },
      })!;
    })
    .finally(() => { jobs.delete(id); cancels.delete(id); release(); });
  cancels.set(id, stop);
  jobs.set(id, job);
  return job;
}

/** A folder's current state key (the worker's fingerprint job): equal to the row's → nothing to re-map. */
export async function repoFingerprint(repoPath: string, timeoutMs = 60_000): Promise<string> {
  await fingerprintSlots.take();
  let out: { ok: true; fingerprint: string } | { ok: false; error: string };
  try { out = await runWorker({ fingerprint: repoPath }, timeoutMs, repoPath) as typeof out; } finally { fingerprintSlots.give(); }
  if (!out.ok) throw new Error(out.error);
  return out.fingerprint;
}
