/**
 * EVERY QA TEST ON ITS OWN DATA. A shared app means shared data: one test's fixtures change what
 * another sees, and a run can pass or fail on what an earlier test (or a person) left behind — on
 * Studio a feature showed "passed" while its test failed against the data the sandbox held next.
 *
 * A target that ISOLATES (qa_targets.isolate, with a start command whose app listens on $PORT and
 * keeps its data in $NEONCORE_QA_DATA — given in the environment) gets a FRESH INSTANCE of the app for every test it touches:
 *
 *   start   the start command, in the target's folder — or, for a feature's test, the same folder
 *           of the checkout that holds the feature's branch (checkout.ts) — on a port NeonCore
 *           picks ($PORT), with an empty data folder of its own ($NEONCORE_QA_DATA);
 *   setup   the TEST's setup command (written with its actions, qa_tests.setup) creates exactly the
 *           data its sentences describe — run once the app answers, with $QA_BASE_URL as well;
 *   use     the runner (a replay) or the cartridge (writing, repairing, exploring) works against it;
 *   stop    the whole process group, and the data folder goes.
 *
 * Every replay starts from a fresh instance — nothing a previous attempt did carries over.
 * The base URL keeps its path: http://localhost:8188/studio → http://127.0.0.1:<port>/studio.
 */
import { spawn, type ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import fs from 'fs';
import { firstFreePort } from '../free-port.js';
import path from 'path';
import { checkEnv } from '../repo-access.js';
import { prepareCheckout, targetFolder, type Checkout } from './checkout.js';
import { qaDataDir } from './runner.js';
import { QaError } from './types.js';
import type { QaTarget } from './store.js';

/** Read when used, so a test (or new settings) can move it. */
export const portStart = () => Number(process.env.NEONCORE_QA_PORT_START) || 4600;   // 4600–5099; previews use 4100–4499
/** How long a test's setup may take. */
export const SETUP_TIMEOUT_MS = 5 * 60_000;

export interface Instance {
  id: string; port: number; url: string; dataDir: string;
  /** Where the app was started: the target's folder, or the checkout of the feature under test. */
  checkout: Checkout;
  /** The target as seen by the runner and the prompts: this instance's base URL, allowed. */
  target: QaTarget;
  stop: () => Promise<void>;
}

/** Does the target run each test on a fresh instance of its own? */
export function isolates(t: QaTarget): boolean { return t.isolate && !!t.startCommand; }


const live = new Map<string, ChildProcess>();
const usedPorts = new Set<number>();

async function freePort(): Promise<number> {
  const p = await firstFreePort(portStart(), usedPorts);
  if (p === null) throw new QaError('no free port for a QA instance', 503);
  usedPorts.add(p);
  return p;
}

async function answers(url: string): Promise<boolean> {
  try { const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(1500) }); await r.body?.cancel().catch(() => {}); return true; } catch { return false; }
}

function kill(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null) return;
  try { process.platform === 'win32' ? child.kill('SIGTERM') : process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ }
}

const tail = (s: string) => s.trim().slice(-1200);

/** The instance's base URL: the target's path on 127.0.0.1:<port>. */
export function instanceUrl(baseUrl: string, port: number): string {
  const u = new URL(baseUrl);
  return `http://127.0.0.1:${port}${u.pathname.replace(/\/+$/, '')}`;
}

/**
 * Start a fresh instance and run `setup` against it — in `at` (the checkout of the feature under
 * test), else the target's own folder. Throws a QaError saying what went wrong (with the output).
 */
export async function startInstance(t: QaTarget, setup: string, at?: Checkout): Promise<Instance> {
  const checkout = at ?? { dir: targetFolder(t), branch: '' };
  const dir = checkout.dir;
  let isDir = false;
  try { isDir = fs.statSync(dir).isDirectory(); } catch { /* missing */ }
  if (!isDir) throw new QaError(`QA could not start the app: ${dir || 'no folder'} is not a folder on this machine`);
  await prepareCheckout(t, checkout);
  const id = randomUUID();
  const port = await freePort();
  const dataDir = path.join(qaDataDir(), 'instances', id);
  fs.mkdirSync(dataDir, { recursive: true });
  const url = instanceUrl(t.baseUrl, port);
  const env = { ...checkEnv(), PORT: String(port), NEONCORE_QA_DATA: dataDir, QA_BASE_URL: url };
  let output = '';
  const keep = (b: Buffer) => { output = (output + b.toString()).slice(-6000); };

  const child = spawn(t.startCommand, { cwd: dir, shell: true, env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout?.on('data', keep); child.stderr?.on('data', keep);
  live.set(id, child);
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    live.delete(id);
    kill(child);
    if (child.exitCode === null) {
      await new Promise((res) => { const timer = setTimeout(res, 4000); child.once('exit', () => { clearTimeout(timer); res(null); }); });
      if (child.exitCode === null && child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }
    }
    usedPorts.delete(port);
    fs.rmSync(dataDir, { recursive: true, force: true });
  };

  try {
    const deadline = Date.now() + t.startWaitSec * 1000;
    while (!(await answers(url)) || child.exitCode !== null) {
      // Something answering while OUR app has exited is another program on the port — never test that.
      if (child.exitCode !== null) throw new QaError(`QA could not start the app: \`${t.startCommand}\` exited (code ${child.exitCode}) before ${url} answered.${output.trim() ? ` Last output:\n${tail(output)}` : ''}`);
      if (Date.now() > deadline) throw new QaError(`QA could not start the app: it did not answer at ${url} within ${t.startWaitSec}s — the start command must listen on $PORT (${port} here) and keep its data in $NEONCORE_QA_DATA.${output.trim() ? ` Last output:\n${tail(output)}` : ''}`);
      await new Promise((r) => setTimeout(r, 250));
    }
    if (setup.trim()) await runSetup(setup, dir, env);
  } catch (err) {
    await stop();
    throw err;
  }

  const host = `127.0.0.1:${port}`;
  return {
    id, port, url, dataDir, stop, checkout,
    target: { ...t, baseUrl: url, allowHosts: t.allowHosts.includes(host) ? t.allowHosts : [...t.allowHosts, host] },
  };
}

function runSetup(setup: string, cwd: string, env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve, reject) => {
    let out = '';
    const child = spawn(setup, { cwd, shell: true, env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => kill(child), SETUP_TIMEOUT_MS);
    child.stdout?.on('data', (b: Buffer) => { out = (out + b.toString()).slice(-4000); });
    child.stderr?.on('data', (b: Buffer) => { out = (out + b.toString()).slice(-4000); });
    child.on('error', (e) => { clearTimeout(timer); reject(new QaError(`the test's setup could not start: ${e.message}`)); });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new QaError(`the test's setup failed (exit ${code ?? 'timeout'})${out.trim() ? `:\n${tail(out)}` : ''}`));
    });
  });
}

/** Instances held while a cartridge works (writing, repairing, exploring) — released when its request ends. */
const held = new Map<string, Instance>();
export function hold(requestId: string, inst: Instance): void { held.set(requestId, inst); }
export async function release(requestId: string): Promise<void> {
  const inst = held.get(requestId);
  held.delete(requestId);
  await inst?.stop();
}
export function heldFor(requestId: string): Instance | null { return held.get(requestId) ?? null; }

/** At exit: nothing is left running. */
export function stopAllInstances(): void {
  for (const child of live.values()) kill(child);
  live.clear(); held.clear();
}
