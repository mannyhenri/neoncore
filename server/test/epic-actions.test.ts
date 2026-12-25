/**
 * "Break this epic into features", "Start epic", and triaged feature requests to the backlog
 * (NeonCore 2.0 plan, §4).
 */
import './helpers/isolated-db.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import db from '../src/db.js';
import { installStubIO } from './helpers/stub-io.js';
import { createFeature } from '../src/routes/goals.ts';
import { createEpic, planFeature, chartOf } from '../src/lib/roadmap.ts';
import { breakDownEpic, epicBriefDocument, intakeForFeature, startEpic, stopEpic, advanceEpic } from '../src/lib/epic-run.ts';
import { getImport, buildImportPrompt, importDocument } from '../src/lib/project-import.ts';
import { normalizeIntake, activePilotForGoal } from '../src/lib/goal-pilot.ts';
import { stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';
import { addTriagedFeature, projectForRepo } from '../src/lib/triage/backlog.ts';
import { setProjectCartridges } from '../src/lib/resolve-agent.ts';

installStubIO();
const ISO = new Date().toISOString();
let n = 0;
// The agents below work in /tmp/x: a project's own cartridges are the only ones that may run it (lib/project-agents.ts).
function project(repo = '/tmp/x'): string {
  const id = `epicx-${++n}`;
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, created_at, updated_at, vision)
              VALUES (?,NULL,?,'',?,'#fff',?,?,'Get freelancers paid on time')`).run(id, `P${n}`, repo, ISO, ISO);
  return id;
}
function agent(): string {
  const id = `agent-${++n}`;
  db.prepare(`INSERT INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, session_id, agent_type) VALUES (?, ?, 'm', '/tmp/x', 'x', 'idle', ?, ?, 'claude')`)
    .run(id, id, ISO, `s-${id}`);
  return id;
}

test('Break this epic into features: a plan request for that epic only, carrying its outcome, gate and features', () => {
  const pid = project();
  const { id: epicId } = createEpic(pid, { name: 'Get paid', outcome: 'Invoices are paid on time' });
  db.prepare("UPDATE epics SET done_when = '90% paid within 30 days' WHERE id = ?").run(epicId);
  const g = createFeature({ projectId: pid, name: 'Send invoice', description: 'Email a PDF invoice' });
  planFeature(g, { epicId });

  const sent: string[] = [];
  const out = breakDownEpic(epicId, agent(), (_a, prompt) => { sent.push(prompt); return { ok: true, queued: false }; });
  const imp = getImport(out.importId)!;
  assert.deepEqual(imp.parts, ['plan']);
  const doc = importDocument(imp.id)!.text;
  for (const want of ['Invoices are paid on time', '90% paid within 30 days', 'Send invoice', 'Get freelancers paid on time']) assert.ok(doc.includes(want), `the epic document lacks "${want}"`);
  assert.match(sent[0], /THIS REQUEST IS FOR ONE EPIC: "Get paid"/);
  assert.equal(sent[0], buildImportPrompt(imp));
  assert.match(epicBriefDocument(epicId).text, /# Epic: Get paid/);
});

test('a feature\'s pilot intake is built from what it already says, and is complete', () => {
  const pid = project();
  const g = createFeature({ projectId: pid, name: 'Reminders', description: 'Nudge clients before the due date' });
  db.prepare("UPDATE goals SET acceptance_criteria = 'AC-1: When an invoice is 3 days from due, the system shall email the client.' WHERE id = ?").run(g);
  const intake = intakeForFeature(g);
  assert.deepEqual(normalizeIntake(intake).missing, [], 'the intake would be refused');
  assert.equal(intake.goal, 'Reminders');
  assert.match(intake.done, /AC-1/);
});

test('Start epic: the next-up feature starts, one at a time, in roadmap order; Stop stops', () => {
  const pid = project();
  const { id: epicId } = createEpic(pid, { name: 'Get paid' });
  const a = createFeature({ projectId: pid, name: 'Send invoice' });
  const b = createFeature({ projectId: pid, name: 'Reminders' });
  planFeature(a, { epicId });
  planFeature(b, { epicId, dependsOn: [a] });

  const planner = agent();
  const out = startEpic(epicId, planner);
  assert.equal(out.started, a, 'the first feature in order did not start');
  assert.ok(activePilotForGoal(a), 'no pilot for the started feature');
  assert.equal(activePilotForGoal(a)!.plannerAgentId, planner);
  assert.equal(advanceEpic(epicId), null, 'a second feature started while the first is in progress');
  assert.equal(activePilotForGoal(b), null);
  const run = chartOf(pid)!.epics.find((e) => e.id === epicId)!.run;
  assert.equal(run.running, true);
  assert.match(run.note, /Send invoice/);

  stopEpic(epicId);
  assert.equal(chartOf(pid)!.epics.find((e) => e.id === epicId)!.run.running, false);
  assert.equal(advanceEpic(epicId), null);
  stopGoalPilotRunner();
});

test('Start epic refuses an epic with no features and an unknown cartridge', () => {
  const pid = project();
  const { id: epicId } = createEpic(pid, { name: 'Empty' });
  assert.throws(() => startEpic(epicId, agent()), /no features yet/);
  assert.throws(() => startEpic(epicId, 'nope'), /no longer exists/);
});

test('a triaged feature request lands on the backlog of the project that owns its repo — once', () => {
  const pid = project('/tmp/triage-repo-a');
  setProjectCartridges(pid, ['/tmp/triage-repo-b']);
  assert.equal(projectForRepo('/tmp/triage-repo-b/')?.id, pid, 'a project repo (cartridge) was not matched');
  const issue = { issueKey: 'DEMO-9', summary: 'Export invoices as CSV', description: 'Accounting wants a CSV.', repoPath: '/tmp/triage-repo-a' };
  const first = addTriagedFeature(issue, 'https://jira.example.com/browse/DEMO-9')!;
  assert.equal(first.added, true);
  const g = db.prepare('SELECT name, description, status, project_id FROM goals WHERE id = ?').get(first.goalId) as { name: string; description: string; status: string; project_id: string };
  assert.equal(g.project_id, pid);
  assert.equal(g.name, 'Export invoices as CSV');
  assert.match(g.description, /Accounting wants a CSV/);
  assert.match(g.description, /DEMO-9.*jira\.example\.com/);
  assert.equal(addTriagedFeature(issue)!.added, false, 'the same request was added twice');
  assert.equal(addTriagedFeature({ ...issue, repoPath: '/tmp/no-such-project-repo' }), null);
});
