/**
 * THE FIX LOOP (NeonCore 2.0, "Make QA trustworthy"): "a failed check reopens the feature and sends
 * it back to be fixed."
 *
 *   epic QA fails ─► every feature with a failing check of its own:
 *                      reopened (no longer done) + a fix stage in its pipeline, focused on exactly
 *                      those checks, in front of the review ─► the pipeline runs again
 *                    a check that is nobody's feature (the epic's QA command), or a changed locked
 *                    test (a person's call), is not sent anywhere — it stays on the epic, for the person
 *   browser QA of the epic fails ─► the same, per feature, for the criteria whose step failed
 *   a feature already sent back MAX_QA_FIXES times ─► not again: the person is told
 *
 * SET-BASED: every failing check kind × whether it is sent back; every shape of feature (shipped
 * from a removed worktree, built in place, no pipeline, at the limit).
 */
import './helpers/isolated-db.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import db from '../src/db.js';
import { installStubIO } from './helpers/stub-io.js';
import { createPilotRow, getPilot, stagesOf, setPhase } from '../src/lib/goal-pilot.js';
import { stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.js';
import { createContract, updateContract, getContract } from '../src/lib/acceptance-contract.js';
import { setRepoAccessForTests, sha256, type RepoAccess } from '../src/lib/repo-access.js';
import { createEpic, planFeature } from '../src/lib/roadmap.js';
import { startEpicQa, epicQaSettled } from '../src/lib/qa/epic-acceptance.js';
import { latestEpicRun, EPIC_CHECK_KINDS, type EpicCheckKind } from '../src/lib/qa/epic-qa-store.js';
import { MAX_QA_FIXES, sendBackFromBrowserRun } from '../src/lib/qa/fix-loop.js';
import { needsYou } from '../src/lib/needs-you.js';
import { after } from 'node:test';

installStubIO();
after(() => stopGoalPilotRunner());

const files = new Map<string, string>();
setRepoAccessForTests((): RepoAccess => ({
  where: 'local', label: 'this machine',
  async readFiles(paths) { return paths.map((p) => ({ path: p, exists: files.has(p), sha256: files.has(p) ? sha256(files.get(p)!) : '', content: files.get(p) ?? '' })); },
  async writeFile() { /* never */ },
  async run(command) { const ok = command.startsWith('ok:'); return { exitCode: ok ? 0 : 1, timedOut: false, output: `${command} said ${ok ? 'fine' : 'Expected 12.50, got nothing'}`, durationMs: 1 }; },
}) as RepoAccess);

let n = 0;
function project(qaCommand = ''): string {
  const id = `fl-p-${++n}`;
  db.prepare(`INSERT INTO projects (id, name, description, primary_repo, color, created_at, updated_at, qa_command) VALUES (?,?,'','/code/app','#fff',?,?,?)`)
    .run(id, `P${n}`, '2026-01-01', '2026-01-01', qaCommand);
  return id;
}
interface Opts { test?: string; checklist?: boolean; shipped?: boolean; pipeline?: boolean; fixesSoFar?: number }
/** A DONE feature of `epicId` whose pipeline completed: a build stage, a review stage, a locked test. */
function feature(projectId: string, epicId: string, o: Opts = {}): { goalId: string; pilotId: string } {
  const goalId = `fl-g-${++n}`;
  db.prepare(`INSERT INTO goals (id, name, description, status, created_at, updated_at, project_id, position, origin, done_at) VALUES (?,?,'','achieved',?,?,?,?,'planned',?)`)
    .run(goalId, `Feature ${n}`, '2026-01-01', '2026-01-01', projectId, n, new Date().toISOString());
  planFeature(goalId, { epicId });
  const pilot = createPilotRow({ goalId, plannerAgentId: 'nobody', intake: { goal: 'x' } });
  const worktree = `/code/app-wt-${n}`;
  const builtIn = o.shipped ? worktree : '/code/app';
  if (o.shipped) db.prepare('UPDATE goal_pilots SET workspace = ? WHERE id = ?').run(JSON.stringify({ branch: `feature/${n}`, repos: [{ repoPath: '/code/app', worktreePath: worktree, removed: true }], cleanedAt: '2026-01-02' }), pilot.id);
  if (o.pipeline !== false) {
    const add = (position: number, kind: string, key: string, template: string) => db.prepare(`INSERT INTO goal_pilot_stages (id, pilot_id, position, kind, stage_key, template_id, template_name, title, why, focus, repo_path, agent_type, project_id, status, participants, skip_steps)
        VALUES (?, ?, ?, ?, ?, '', ?, ?, '', '', ?, 'claude', ?, 'completed', '[]', '[]')`).run(randomUUID(), pilot.id, position, kind, key, template, template, builtIn, projectId);
    add(0, 'workflow', 's1', 'Feature: Build');
    for (let i = 0; i < (o.fixesSoFar ?? 0); i++) add(1 + i, 'workflow', `qa-fix-${i + 1}`, 'Feature: Build');
    add(1 + (o.fixesSoFar ?? 0), 'review', 'review', '');
    setPhase(pilot.id, 'completed');
  }
  const criteria = [
    ...(o.test ? [{ id: 'AC-1', text: 'Saving an expense of 12.50 lists it', expect: '12.50 in the list', verify: 'test' as const }] : []),
    ...(o.checklist ? [{ id: 'AC-2', text: 'The export is explained', expect: '', verify: 'checklist' as const }] : []),
  ];
  const c = createContract({ pilotId: pilot.id, goalId, criteria, repoPath: builtIn, agentType: 'claude' });
  const path = `acceptance/${goalId}.test.mjs`;
  files.set(path, '// AC-1');
  updateContract(c.id, {
    status: 'locked',
    tests: o.test ? [{ criterionId: 'AC-1', command: o.test, files: [{ path, sha256: sha256('// AC-1'), bytes: 7, content: '// AC-1' }] }] : [],
    checklist: o.checklist ? { requestId: 'r', reviewerAgentId: 'rev', reviewerName: 'Reviewer', at: '2026-01-01', independent: true, confirmedAt: '2026-01-01',
      verdicts: [{ criterionId: 'AC-2', verdict: 'not-met', evidence: 'There is no explanation on the page.' }], confirmations: { 'AC-2': { accepted: false, note: 'nothing there', at: '2026-01-01' } } } : null,
  });
  return { goalId, pilotId: pilot.id };
}
const statusOf = (goalId: string) => (db.prepare('SELECT status, done_at FROM goals WHERE id = ?').get(goalId) as { status: string; done_at: string });
const fixStages = (pilotId: string) => stagesOf(pilotId).filter((s) => s.key.startsWith('qa-fix'));
async function epicQa(epicId: string) { startEpicQa(epicId); await epicQaSettled(); return latestEpicRun(epicId)!; }

test('every failing check kind: a feature\'s own failure sends it back; the QA command and a changed locked test stay with the person', async () => {
  const SENT: Record<EpicCheckKind, boolean> = { test: true, command: true, checklist: true, 'qa-command': false, tamper: false };
  assert.deepEqual(Object.keys(SENT).sort(), [...EPIC_CHECK_KINDS].sort(), 'a case for every check kind');
  for (const kind of EPIC_CHECK_KINDS) {
    const p = project(kind === 'qa-command' ? 'bad:gate' : '');
    const e = createEpic(p, { name: kind }).id;
    const f = feature(p, e, kind === 'checklist' ? { checklist: true } : { test: kind === 'command' ? 'bad:cargo test' : kind === 'tamper' ? 'ok:unit' : kind === 'qa-command' ? 'ok:unit' : 'bad:unit' });
    if (kind === 'command') {
      const c = getContract(f.pilotId)!;
      updateContract(c.id, { criteria: c.criteria.map((x) => ({ ...x, verify: 'command' as const, command: 'bad:cargo test' })), tests: [{ criterionId: 'AC-1', command: 'bad:cargo test', files: [] }] });
    }
    if (kind === 'tamper') files.set(`acceptance/${f.goalId}.test.mjs`, 'edited');
    const run = await epicQa(e);
    assert.equal(run.status, 'failed', kind);
    assert.ok(run.checks.some((c) => c.kind === kind && !c.passed), `${kind}: the failing check is there`);
    assert.equal(statusOf(f.goalId).status === 'active', SENT[kind], `${kind}: reopened`);
    assert.equal(fixStages(f.pilotId).length, SENT[kind] ? 1 : 0, `${kind}: a fix stage`);
    assert.equal(/sent back to be fixed/i.test(run.summary), SENT[kind], `${kind}: the run says so — ${run.summary}`);
  }
});

test('sent back: reopened, the fix stage is in front of the review, focused on the failing checks with their output, in the repo the work landed in — and the pipeline runs', async () => {
  const p = project();
  const e = createEpic(p, { name: 'Expenses' }).id;
  const bad = feature(p, e, { test: 'bad:unit', shipped: true });
  const good = feature(p, e, { test: 'ok:unit' });
  const run = await epicQa(e);
  assert.equal(run.status, 'failed');

  assert.deepEqual(statusOf(bad.goalId), { status: 'active', done_at: '' }, 'no longer done');
  assert.equal(statusOf(good.goalId).status, 'achieved', 'a passing feature is left alone');
  assert.equal(fixStages(good.pilotId).length, 0);

  const stages = stagesOf(bad.pilotId);
  assert.deepEqual(stages.map((s) => s.key), ['s1', 'qa-fix-1', 'review']);
  const fix = stages[1];
  assert.equal(fix.repoPath, '/code/app', 'the worktree is gone: the repo it was cut from');
  assert.equal(fix.template, 'Feature: Build');
  assert.match(fix.focus, /Epic QA[\s\S]*AC-1[\s\S]*Saving an expense of 12\.50 lists it[\s\S]*Expected 12\.50, got nothing/);
  assert.match(fix.focus, /Do not change the locked acceptance tests/);
  assert.equal(stages[2].status, 'pending', 'the review runs again');
  assert.equal(getPilot(bad.pilotId)!.phase, 'running', 'the pipeline is back at work');
});

test('the limit: a feature sent back MAX_QA_FIXES times stays done and goes to the person; a feature with no pipeline is reopened only', async () => {
  const p = project();
  const e = createEpic(p, { name: 'Limit' }).id;
  const tired = feature(p, e, { test: 'bad:unit', fixesSoFar: MAX_QA_FIXES });
  const bare = feature(p, e, { test: 'bad:unit', pipeline: false });
  const run = await epicQa(e);
  assert.equal(statusOf(tired.goalId).status, 'achieved', 'not reopened again');
  assert.equal(fixStages(tired.pilotId).length, MAX_QA_FIXES, 'no more fix stages');
  assert.match(run.summary, new RegExp(`already sent back ${MAX_QA_FIXES} times`));
  const ask = needsYou().find((i) => i.goalId === tired.goalId);
  assert.equal(ask?.kind, 'qa-failed', 'on the needs-you list');
  assert.match(ask!.what, /QA still fails after 2 fixes/);
  db.prepare("UPDATE goals SET status = 'active' WHERE id = ?").run(tired.goalId);       // the person reopens it
  assert.equal(needsYou().some((i) => i.goalId === tired.goalId && i.kind === 'qa-failed'), false, 'off the list once reopened');
  assert.equal(statusOf(bare.goalId).status, 'active', 'reopened');
  assert.match(run.summary, /no pipeline to send it back to/);
});

test('browser QA of the epic fails: each feature with a failed criterion is sent back with that criterion and the browser\'s error', () => {
  const p = project();
  const e = createEpic(p, { name: 'Browser' }).id;
  const f = feature(p, e, { test: 'ok:unit' });
  const out = sendBackFromBrowserRun([{ goalId: f.goalId, failed: [{ criterionId: 'AC-1', text: 'Saving an expense of 12.50 lists it', error: 'The list never showed "12.50"' }] }]);
  assert.match(out, /sent back to be fixed/i);
  assert.equal(statusOf(f.goalId).status, 'active');
  assert.match(fixStages(f.pilotId)[0].focus, /Browser QA[\s\S]*AC-1[\s\S]*never showed "12\.50"/);
});
