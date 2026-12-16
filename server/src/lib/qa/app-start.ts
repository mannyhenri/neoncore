/**
 * QA STARTS THE APP ITSELF (NeonCore 2.0, "Make QA trustworthy").
 *
 *   a run starts ─► base URL answers? ── yes ─► run (an app somebody else started is never touched)
 *                         │ no
 *                         ▼
 *        target has a start command? ── no ─► run (and the browser says it cannot reach it)
 *                         │ yes
 *                         ▼
 *        run it in the target's folder (else the project's main repo), on THIS machine — where the
 *        browser runs — and wait until the base URL answers: up ─► run · it exits or the wait runs
 *        out ─► the run is an error that names the command and shows its last output.
 *
 *   the last unfinished run of the target ends ─► the app QA started is stopped (its process group).
 *
 * A FEATURE'S TEST runs off the feature's branch (checkout.ts): the app is started in the same
 * folder of the feature's checkout, and an app QA started from another checkout is stopped and
 * started again there. What QA cannot do, it says instead of testing the wrong code: an app it did
 * not start is already answering (whose checkout is that?), or another run is using the app.
 *
 * One app per target: two runs of the same target share it. The command gets the server's
 * environment without NeonCore's own variables (repo-access checkEnv) — never a token.
 */
import fs from 'fs';
import { spawn, type ChildProcess } from 'child_process';
import { checkEnv } from '../repo-access.js';
import { listRuns, onRunFinished, type QaTarget } from './store.js';
import { prepareCheckout, targetFolder, type Checkout } from './checkout.js';
import { QaError } from './types.js';

interface App { child: ChildProcess; dir: string; output: string; exited: boolean; exitCode: number | null }
const apps = new Map<string, App>();
const starting = new Map<string, { dir: string; job: Promise<void> }>();
const stopping = new Set<Promise<void>>();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tail = (s: string) => s.trim().slice(-800);

/** Does anything answer at `url`? Any HTTP response counts — a 404 or a redirect is an app that is up. */
export async function appAnswers(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(1500) });
    await res.body?.cancel().catch(() => {});
    return true;
  } catch { return false; }
}

const failed = (why: string) => new QaError(`QA could not start the app: ${why}`);

async function start(t: QaTarget, at: Checkout): Promise<void> {
  const dir = at.dir;
  if (!dir) throw failed('there is no folder to start the app in — link the target to a project, or give it a folder.');
  let isDir = false;
  try { isDir = fs.statSync(dir).isDirectory(); } catch { /* missing */ }
  if (!isDir) throw failed(`${dir} is not a folder on this machine — the browser runs here, so the app has to as well. Start it yourself, or give the target a folder on this machine.`);
  await prepareCheckout(t, at);

  const child = spawn(t.startCommand, { cwd: dir, shell: true, env: checkEnv(), detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
  const app: App = { child, dir, output: '', exited: false, exitCode: null };
  const keep = (b: Buffer) => { app.output = (app.output + b.toString()).slice(-4000); };
  child.stdout?.on('data', keep);
  child.stderr?.on('data', keep);
  child.on('exit', (code) => { app.exited = true; app.exitCode = code; if (apps.get(t.id) === app) apps.delete(t.id); });
  child.on('error', (err) => { app.exited = true; keep(Buffer.from(String(err.message))); });
  apps.set(t.id, app);

  const deadline = Date.now() + t.startWaitSec * 1000;
  for (;;) {
    if (await appAnswers(t.baseUrl)) return;
    if (app.exited) {
      throw failed(`\`${t.startCommand}\` exited with code ${app.exitCode ?? 'none'} before ${t.baseUrl} answered.${app.output.trim() ? ` Last output:\n${tail(app.output)}` : ''}`);
    }
    if (Date.now() >= deadline) {
      await stopApp(t.id);
      throw failed(`it did not answer at ${t.baseUrl} within ${t.startWaitSec}s of \`${t.startCommand}\` in ${dir}.${app.output.trim() ? ` Last output:\n${tail(app.output)}` : ''} Raise the wait, or check the command.`);
    }
    await sleep(250);
  }
}

/**
 * Make sure the target's app answers before a run drives it — started in `at` (the checkout of the
 * feature under test), else the target's own folder. Throws a QaError (the run's error) when QA
 * was asked to start it and could not, or cannot have it run from that checkout. `runId` is the
 * run asking: an app another run is still using is never restarted under it.
 */
export async function ensureApp(t: QaTarget, at?: Checkout, runId = ''): Promise<void> {
  if (!t.startCommand) return;
  const want = at ?? { dir: targetFolder(t), branch: '' };
  const pending = starting.get(t.id);
  if (pending) {
    if (pending.dir === want.dir) return pending.job;
    await pending.job.catch(() => { /* its own caller's error */ });
    return ensureApp(t, at, runId);
  }
  const live = apps.get(t.id);
  if (live && !live.exited && await appAnswers(t.baseUrl)) {
    if (live.dir === want.dir) return;
    // QA's own app, started from another checkout: this test's code is not in it.
    if (listRuns(t.id, 50).some((r) => !r.finishedAt && r.id !== runId)) {
      throw failed(`another QA run of this target is using its app from ${live.dir}, and this test needs it from ${want.dir}${want.branch ? ` (branch ${want.branch})` : ''}. A target that does not isolate runs one checkout at a time — run it again when the other has finished, or let the target give each test its own instance.`);
    }
    await stopApp(t.id);
    for (let i = 0; i < 40 && await appAnswers(t.baseUrl); i++) await sleep(250);   // its port, free again
  } else if (await appAnswers(t.baseUrl)) {
    // Somebody else's app: used, never stopped. But nobody can say which checkout it runs from.
    if (want.branch) throw failed(`something QA did not start is already answering at ${t.baseUrl}, so the app cannot be started from the branch under test (${want.branch}, in ${want.dir}). Stop it and run QA again, or let the target give each test its own instance.`);
    return;
  }
  const job = start(t, want).finally(() => starting.delete(t.id));
  starting.set(t.id, { dir: want.dir, job });
  return job;
}

/** Stop the app QA started for this target — the whole process group, then make sure. */
export function stopApp(targetId: string): Promise<void> {
  const app = apps.get(targetId);
  if (!app) return Promise.resolve();
  apps.delete(targetId);
  const pid = app.child.pid;
  const kill = (sig: NodeJS.Signals) => {
    if (!pid) return;
    try { process.platform === 'win32' ? app.child.kill(sig) : process.kill(-pid, sig); } catch { /* already gone */ }
  };
  kill('SIGTERM');
  const job = (async () => {
    for (let i = 0; i < 20 && !app.exited; i++) await sleep(100);
    if (!app.exited) kill('SIGKILL');
    for (let i = 0; i < 20 && !app.exited; i++) await sleep(50);
  })();
  stopping.add(job);
  void job.finally(() => stopping.delete(job));
  return job;
}

/** The app QA started for a target is stopped once no run of that target is still going. */
onRunFinished((run) => {
  if (!apps.has(run.targetId)) return;
  if (listRuns(run.targetId, 50).some((r) => !r.finishedAt)) return;
  void stopApp(run.targetId);
});

/** Settles when every stop under way is done (tests). */
export async function appsSettled(): Promise<void> {
  while (stopping.size > 0) await Promise.all([...stopping]);
}

/** On shutdown: nothing QA started is left behind. */
export async function stopAllApps(): Promise<void> {
  await Promise.all([...apps.keys()].map(stopApp));
}

/**
 * The server is exiting (SIGINT/SIGTERM end in process.exit): every app QA started goes with it.
 * They run detached, in their own process group, so nothing else would stop them. Synchronous —
 * 'exit' waits for nothing — so a signal to each group, which ends a dev server cleanly.
 */
process.on('exit', () => {
  for (const app of apps.values()) {
    const pid = app.child.pid;
    if (!pid || app.exited) continue;
    try { process.platform === 'win32' ? app.child.kill('SIGTERM') : process.kill(-pid, 'SIGTERM'); } catch { /* already gone */ }
  }
});
