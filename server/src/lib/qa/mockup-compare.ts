/**
 * QA COMPARES THE RESULT WITH THE APPROVED MOCKUP (NeonCore 2.0 plan, §5) — advisory, never blocking.
 *
 * When a feature with an approved mockup (lib/mockups.ts) has had a browser QA run, NeonCore puts two
 * pictures side by side for the person: the mockup, rendered offline (packages/qa-runner `render`:
 * scripts off, no requests), and the built page at the project's QA target (`snapshot` of
 * baseUrl + the mockup's page path). One comparison per finished QA run; "Compare now" makes one on
 * demand. A comparison that fails records why and changes nothing else — QA's verdict is QA's.
 */
import { spawn } from 'child_process';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import db from '../../db.js';
import { approvedMockup } from '../mockups.js';
import { RUNNER_CLI, REPO_ROOT, qaDataDir } from './runner.js';
import { getRun } from './store.js';
// Also creates qa_feature_links, which the sweep reads.
import { targetForProject } from './feature-link.js';

export interface MockupComparison {
  id: string; goalId: string; mockupId: string; runId: string; pageUrl: string;
  hasMockupShot: boolean; hasPageShot: boolean; error: string; createdAt: string;
}
export type Shooter = (input: { html: string; url: string; allowHosts: string[]; outDir: string }) =>
  Promise<{ mockupShot?: string; pageShot?: string; error?: string }>;

db.exec(`
  CREATE TABLE IF NOT EXISTS mockup_comparisons (
    id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL,
    mockup_id TEXT NOT NULL,
    run_id TEXT NOT NULL DEFAULT '',
    page_url TEXT NOT NULL DEFAULT '',
    mockup_shot TEXT NOT NULL DEFAULT '',
    page_shot TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_mockup_comparisons_goal ON mockup_comparisons(goal_id);
`);

export const comparisonsDir = (id: string) => path.join(qaDataDir(), 'mockups', id);

function runCli(args: string[]): Promise<{ status?: string; screenshot?: string; error?: string }> {
  return new Promise((resolve) => {
    if (!fs.existsSync(RUNNER_CLI)) { resolve({ status: 'blocked', error: 'the QA runner is not installed' }); return; }
    const child = spawn(process.execPath, [RUNNER_CLI, ...args], { cwd: REPO_ROOT, env: process.env });
    let out = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 90_000);
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', (e) => { clearTimeout(timer); resolve({ status: 'blocked', error: e.message }); });
    child.on('close', () => {
      clearTimeout(timer);
      try { resolve(JSON.parse(out.trim())); } catch { resolve({ status: 'blocked', error: 'the runner gave no result' }); }
    });
  });
}

const spawnShooter: Shooter = async ({ html, url, allowHosts, outDir }) => {
  fs.mkdirSync(outDir, { recursive: true });
  const htmlFile = path.join(outDir, 'mockup.html');
  fs.writeFileSync(htmlFile, html);
  const [m, p] = await Promise.all([
    runCli(['render', '--html', htmlFile, '--out', outDir]),
    runCli(['snapshot', '--url', url, '--allow', allowHosts.join(','), '--out', outDir]),
  ]);
  const errors = [m.status === 'passed' ? '' : `mockup: ${m.error ?? m.status}`, p.screenshot ? '' : `page: ${p.error ?? p.status}`].filter(Boolean);
  return { mockupShot: m.screenshot, pageShot: p.screenshot, error: errors.join('; ') };
};

let shooter: Shooter = spawnShooter;
/** Tests replace the browser; returns the previous one. */
export function setMockupShooter(s: Shooter | null): Shooter { const prev = shooter; shooter = s ?? spawnShooter; return prev; }

function row(r: Record<string, unknown>): MockupComparison {
  return {
    id: r.id as string, goalId: r.goal_id as string, mockupId: r.mockup_id as string, runId: r.run_id as string,
    pageUrl: r.page_url as string, hasMockupShot: !!r.mockup_shot, hasPageShot: !!r.page_shot, error: r.error as string, createdAt: r.created_at as string,
  };
}

/** The feature's newest comparison against its current approved mockup, or null. */
export function mockupComparison(goalId: string): MockupComparison | null {
  const m = approvedMockup(goalId);
  if (!m) return null;
  const r = db.prepare('SELECT * FROM mockup_comparisons WHERE goal_id = ? AND mockup_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(goalId, m.id) as Record<string, unknown> | undefined;
  return r ? row(r) : null;
}

/** A comparison's picture file ('' when it has none). */
export function comparisonShot(id: string, which: 'mockup' | 'page'): string {
  const r = db.prepare('SELECT mockup_shot, page_shot FROM mockup_comparisons WHERE id = ?').get(id) as { mockup_shot: string; page_shot: string } | undefined;
  const file = which === 'mockup' ? r?.mockup_shot : r?.page_shot;
  if (!file) return '';
  const root = path.resolve(comparisonsDir(id));
  const abs = path.resolve(file);
  return abs.startsWith(root + path.sep) && fs.existsSync(abs) ? abs : '';
}

const projectOf = (goalId: string) => (db.prepare('SELECT project_id FROM goals WHERE id = ?').get(goalId) as { project_id?: string } | undefined)?.project_id ?? '';

/** Put the built page beside the approved mockup. Throws only for the person's mistakes (no mockup, no target). */
export async function compareWithMockup(goalId: string, runId = ''): Promise<MockupComparison> {
  const m = approvedMockup(goalId);
  if (!m) throw new Error('this feature has no approved mockup');
  const target = targetForProject(projectOf(goalId));
  if (!target) throw new Error('this feature\'s project has no QA target — QA needs to know where the app runs');
  const id = randomUUID();
  const url = new URL(m.pagePath || '/', target.baseUrl).toString();
  let shots: Awaited<ReturnType<Shooter>>;
  try { shots = await shooter({ html: m.html, url, allowHosts: target.allowHosts, outDir: comparisonsDir(id) }); }
  catch (err) { shots = { error: err instanceof Error ? err.message : String(err) }; }
  db.prepare('INSERT INTO mockup_comparisons (id, goal_id, mockup_id, run_id, page_url, mockup_shot, page_shot, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, goalId, m.id, runId, url, shots.mockupShot ?? '', shots.pageShot ?? '', shots.error ?? '', new Date().toISOString());
  return row(db.prepare('SELECT * FROM mockup_comparisons WHERE id = ?').get(id) as Record<string, unknown>);
}

const ACTIVE = new Set(['running', 'waiting']);
const inFlight = new Set<string>();

/**
 * After QA: every feature whose browser QA run has finished, that has an approved mockup and no
 * comparison for that run yet, gets one. Answers the goal ids it compared.
 */
export async function sweepMockupComparisons(): Promise<string[]> {
  const links = db.prepare("SELECT goal_id, last_run_id FROM qa_feature_links WHERE last_run_id != ''").all() as { goal_id: string; last_run_id: string }[];
  const done: string[] = [];
  for (const l of links) {
    if (inFlight.has(l.goal_id)) continue;
    const m = approvedMockup(l.goal_id);
    if (!m) continue;
    const run = getRun(l.last_run_id);
    if (!run || ACTIVE.has(run.status)) continue;
    if (db.prepare('SELECT 1 FROM mockup_comparisons WHERE goal_id = ? AND mockup_id = ? AND run_id = ?').get(l.goal_id, m.id, l.last_run_id)) continue;
    inFlight.add(l.goal_id);
    try { await compareWithMockup(l.goal_id, l.last_run_id); done.push(l.goal_id); }
    catch (err) { console.warn('[mockup-compare]', l.goal_id.slice(0, 8), err instanceof Error ? err.message : err); }
    finally { inFlight.delete(l.goal_id); }
  }
  return done;
}

let timer: NodeJS.Timeout | null = null;
export function startMockupComparisons(everyMs = 30_000): void {
  if (timer || process.env.NODE_ENV === 'test') return;
  timer = setInterval(() => { void sweepMockupComparisons(); }, everyMs);
  timer.unref?.();
}
