/**
 * THE PLAN, IN THE REPO (NeonCore 2.0): "all the artifacts and planning we do inside of a project, it
 * needs to be commit-able so we can start all this planning somewhere, and then continue in another
 * computer from pulling the latest commits."
 *
 *   a project's planning ─► <repo>/neoncore/ — one file per record, written automatically
 *   a pull brings newer files ─► merged into this machine's records, record by record and field by
 *   field against what was last synced: a change on one side wins; the same field changed on both
 *   sides goes to the newer edit; a record added or removed on one side is added or removed here.
 *
 * SET-BASED: every kind of planning record × written / loaded on a new machine; every merge case.
 * The repo is a real folder, and the real file commands run in it.
 */
import './helpers/isolated-db.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import db from '../src/db.js';
import { featureFilesDir } from '../src/lib/feature-files.js';
import { PLAN_DIR, PLAN_KINDS, syncPlan, stopPlanSync, planSyncTick } from '../src/lib/plan-sync.js';
import '../src/lib/roadmap.js';
import '../src/lib/mockups.js';
import '../src/lib/briefing.js';
import '../src/lib/design-system.js';
import '../src/lib/project-changelog.js';

after(() => stopPlanSync());

let n = 0;
const T0 = '2026-01-01T00:00:00.000Z';
const later = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString();

function repo(): string { return fs.mkdtempSync(path.join(os.tmpdir(), 'plan-repo-')); }
function project(dir: string, name = 'Beam'): string {
  const id = `ps-p-${++n}`;
  db.prepare(`INSERT INTO projects (id, name, description, primary_repo, color, created_at, updated_at, vision) VALUES (?,?,'',?,'#fff',?,?,'')`).run(id, name, dir, T0, T0);
  return id;
}
/** One record of every kind, as a person would have planned them. */
function plan(p: string): Record<string, string> {
  db.prepare("UPDATE projects SET vision = 'Expenses in one place', description = 'A ledger', qa_command = 'npm test', epic_qa_gate = 1, architecture = '## Pieces\nAPI + web', architecture_html = '<svg>diagram</svg>', updated_at = ? WHERE id = ?").run(later(1), p);
  const epic = `ps-e-${++n}`, goal = `ps-g-${++n}`, mock = `ps-m-${++n}`, brief = `ps-b-${++n}`, log = `ps-c-${++n}`, file = `ps-f-${++n}`;
  db.prepare(`INSERT INTO epics (id, project_id, name, outcome, position, created_at, updated_at, run_agent, running, run_note) VALUES (?,?,'Expenses','Track spend',0,?,?,'agent-on-this-machine',1,'running now')`).run(epic, p, T0, T0);
  db.prepare(`INSERT INTO goals (id, name, description, status, created_at, updated_at, project_id, position, origin, epic_id, acceptance_criteria, budget_alert_state) VALUES (?,'Add an expense','Type it in','active',?,?,?,0,'planned',?,'AC-1 Saving 12.50 lists it','warn')`).run(goal, T0, T0, p, epic);
  db.prepare(`INSERT INTO mockups (id, goal_id, project_id, agent_id, status, round, html, notes, prompt, error, created_at, decided_at) VALUES (?,?,?,'designer-here','approved',2,'<main>Expense form</main>','Two fields','the prompt','',?,?)`).run(mock, goal, p, T0, later(2));
  db.prepare(`INSERT INTO briefings (id, project_id, agent_id, idea, status, vision_doc, prompt, created_at, updated_at) VALUES (?,?,'briefer-here','An expense app','planned','# Vision\nOne place for expenses.','the prompt',?,?)`).run(brief, p, T0, T0);
  db.prepare(`INSERT INTO design_systems (project_id, data, updated_at) VALUES (?, '{"colors":{"ink":"#111"}}', ?)`).run(p, T0);
  db.prepare(`INSERT INTO project_changelog (id, project_id, goal_id, kind, title, body, created_at, updated_at) VALUES (?,?,?,'added','Expenses','You can add one',?,?)`).run(log, p, goal, T0, T0);
  fs.mkdirSync(featureFilesDir(goal), { recursive: true });
  fs.writeFileSync(path.join(featureFilesDir(goal), file), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
  db.prepare(`INSERT INTO goal_files (id, goal_id, name, mime_type, size, stored_name, created_at) VALUES (?,?,'receipt.png','image/png',7,?,?)`).run(file, goal, file, T0);
  return { epic, goal, mock, brief, log, file };
}
const read = (dir: string, rel: string) => fs.readFileSync(path.join(dir, rel), 'utf-8');
const json = (dir: string, rel: string) => JSON.parse(read(dir, rel));
const exists = (dir: string, rel: string) => fs.existsSync(path.join(dir, rel));
const goalRow = (id: string) => db.prepare('SELECT * FROM goals WHERE id = ?').get(id) as Record<string, unknown> | undefined;

/** Forget this machine ever had the project: what a second computer looks like before its first sync. */
function wipe(p: string): void {
  db.prepare('DELETE FROM goal_files WHERE goal_id IN (SELECT id FROM goals WHERE project_id = ?)').run(p);
  fs.rmSync(path.dirname(featureFilesDir('x')), { recursive: true, force: true });
  for (const t of ['epics', 'goals', 'mockups', 'briefings', 'design_systems', 'project_changelog']) db.prepare(`DELETE FROM ${t} WHERE project_id = ?`).run(p);
  db.prepare('DELETE FROM plan_sync_base WHERE project_id = ?').run(p);
  db.prepare('DELETE FROM projects WHERE id = ?').run(p);
}

test('every kind of planning is written into <repo>/neoncore/, one file per record, without what only this machine knows', async () => {
  const dir = repo();
  const p = project(dir);
  const ids = plan(p);
  const r = await syncPlan(p);
  assert.deepEqual(r.errors, []);
  const FILES: Record<string, string> = {
    project: `${PLAN_DIR}/project.json`,
    epic: `${PLAN_DIR}/epics/${ids.epic}.json`,
    feature: `${PLAN_DIR}/features/${ids.goal}.json`,
    mockup: `${PLAN_DIR}/mockups/${ids.mock}.json`,
    briefing: `${PLAN_DIR}/briefings/${ids.brief}.json`,
    'design-system': `${PLAN_DIR}/design-system.json`,
    changelog: `${PLAN_DIR}/changelog/${ids.log}.json`,
    file: `${PLAN_DIR}/files/${ids.file}.json`,
  };
  assert.deepEqual(Object.keys(FILES).sort(), PLAN_KINDS.map((k) => k.kind).sort(), 'a case for every kind');
  for (const f of Object.values(FILES)) assert.ok(exists(dir, f), `${f} written`);

  assert.equal(json(dir, FILES.project).qa_command, 'npm test');
  assert.equal('vision' in json(dir, FILES.project), false, 'the vision is its own file');
  assert.equal(json(dir, FILES.project).id, p, 'the project is named, so another machine can adopt it');
  assert.equal(json(dir, FILES.epic).name, 'Expenses');
  assert.equal(json(dir, FILES.feature).acceptance_criteria, 'AC-1 Saving 12.50 lists it');
  assert.equal(json(dir, FILES.feature).epic_id, ids.epic);
  assert.equal(read(dir, `${PLAN_DIR}/mockups/${ids.mock}.html`), '<main>Expense form</main>', 'the mockup, as a page you can open');
  assert.equal(read(dir, `${PLAN_DIR}/briefings/${ids.brief}.vision.md`), '# Vision\nOne place for expenses.', 'the vision, as markdown');
  assert.deepEqual(json(dir, FILES['design-system']).data, { colors: { ink: '#111' } });
  assert.equal(read(dir, `${PLAN_DIR}/vision.md`), 'Expenses in one place');
  assert.equal(read(dir, `${PLAN_DIR}/architecture.md`), '## Pieces\nAPI + web', 'the architecture notes');
  assert.equal(read(dir, `${PLAN_DIR}/architecture.html`), '<svg>diagram</svg>', 'the architecture page');
  assert.deepEqual([...fs.readFileSync(path.join(dir, `${PLAN_DIR}/files/${ids.file}/receipt.png`))], [0x89, 0x50, 0x4e, 0x47, 0, 1, 2], 'the feature\'s file, byte for byte');
  assert.equal(json(dir, FILES.file).goal_id, ids.goal);

  const all = Object.values(FILES).map((f) => read(dir, f)).join('\n');
  for (const local of ['primary_repo', 'project_id', 'agent_id', 'run_agent', '"running"', 'run_note', 'budget_alert_state', '"prompt"', 'designer-here', 'docs_published_at']) {
    assert.ok(!all.includes(local), `${local} is this machine's, not the plan's`);
  }
  const again = await syncPlan(p);
  assert.deepEqual([again.written, again.loaded], [[], []], 'nothing changed: nothing written or loaded');
});

test('another computer: a new project on the pulled repo loads every kind of planning, with the same ids and links', async () => {
  const dir = repo();
  const first = project(dir);
  const ids = plan(first);
  await syncPlan(first);
  wipe(first);

  const second = project(dir, 'Beam (laptop)');
  const r = await syncPlan(second);
  assert.deepEqual(r.errors, []);
  const proj = db.prepare('SELECT * FROM projects WHERE id = ?').get(second) as Record<string, unknown>;
  assert.equal(proj.vision, 'Expenses in one place', 'an empty field takes the plan\'s');
  assert.equal(proj.qa_command, 'npm test');
  assert.equal(proj.epic_qa_gate, 1);
  assert.equal(proj.primary_repo, dir, 'the folder stays this machine\'s');
  assert.equal(goalRow(ids.goal)?.project_id, second, 'the feature, in this machine\'s project');
  assert.equal(goalRow(ids.goal)?.epic_id, ids.epic);
  assert.equal(goalRow(ids.goal)?.acceptance_criteria, 'AC-1 Saving 12.50 lists it');
  const epic = db.prepare('SELECT * FROM epics WHERE id = ?').get(ids.epic) as Record<string, unknown>;
  assert.deepEqual([epic.project_id, epic.running, epic.run_agent], [second, 0, ''], 'loaded, not running here');
  const mock = db.prepare('SELECT * FROM mockups WHERE id = ?').get(ids.mock) as Record<string, unknown>;
  assert.deepEqual([mock.html, mock.status, mock.project_id, mock.agent_id], ['<main>Expense form</main>', 'approved', second, '']);
  assert.equal((db.prepare('SELECT vision_doc FROM briefings WHERE id = ?').get(ids.brief) as { vision_doc: string }).vision_doc, '# Vision\nOne place for expenses.');
  assert.equal((db.prepare('SELECT data FROM design_systems WHERE project_id = ?').get(second) as { data: string }).data, '{"colors":{"ink":"#111"}}');
  assert.equal((db.prepare('SELECT project_id FROM project_changelog WHERE id = ?').get(ids.log) as { project_id: string }).project_id, second);
  assert.equal(proj.architecture, '## Pieces\nAPI + web');
  assert.equal(proj.architecture_html, '<svg>diagram</svg>');
  const f = db.prepare('SELECT * FROM goal_files WHERE id = ?').get(ids.file) as Record<string, unknown>;
  assert.deepEqual([f.goal_id, f.name, f.stored_name], [ids.goal, 'receipt.png', ids.file]);
  assert.deepEqual([...fs.readFileSync(path.join(featureFilesDir(ids.goal), ids.file))], [0x89, 0x50, 0x4e, 0x47, 0, 1, 2], 'the file, where the server keeps it');
  assert.equal(json(dir, `${PLAN_DIR}/project.json`).id, first, 'the plan keeps its first name; this project adopted it');

  const again = await syncPlan(second);
  assert.deepEqual([again.written, again.loaded], [[], []], 'and it settles');
});

test('the merge, case by case — like a commit: one side\'s change wins, the same field changed on both goes to the newer edit', async () => {
  const dir = repo();
  const p = project(dir);
  const mk = (name: string) => {
    const id = `ps-g-${++n}`;
    db.prepare(`INSERT INTO goals (id, name, description, status, created_at, updated_at, project_id, position, origin) VALUES (?,?,'d','active',?,?,?,0,'planned')`).run(id, name, T0, T0, p);
    return id;
  };
  const g = { same: mk('same'), local: mk('local'), pulled: mk('pulled'), both: mk('both'), fileNewer: mk('fileNewer'), dbNewer: mk('dbNewer'), goneHere: mk('goneHere'), gonePulled: mk('gonePulled') };
  await syncPlan(p);
  const file = (id: string) => `${PLAN_DIR}/features/${id}.json`;
  const edit = (id: string, change: Record<string, unknown>) => fs.writeFileSync(path.join(dir, file(id)), JSON.stringify({ ...json(dir, file(id)), ...change }, null, 2));
  const set = (id: string, col: string, v: unknown, at: string) => db.prepare(`UPDATE goals SET ${col} = ?, updated_at = ? WHERE id = ?`).run(v, at, id);

  set(g.local, 'description', 'changed here', later(5));
  edit(g.pulled, { description: 'changed there', updated_at: later(5) });
  set(g.both, 'description', 'here', later(5)); edit(g.both, { name: 'renamed there', updated_at: later(6) });
  set(g.fileNewer, 'description', 'here, earlier', later(5)); edit(g.fileNewer, { description: 'there, later', updated_at: later(9) });
  set(g.dbNewer, 'description', 'here, later', later(9)); edit(g.dbNewer, { description: 'there, earlier', updated_at: later(5) });
  db.prepare('DELETE FROM goals WHERE id = ?').run(g.goneHere);
  fs.rmSync(path.join(dir, file(g.gonePulled)));
  const addedHere = mk('added here');
  const addedThere = `ps-g-${++n}`;
  fs.writeFileSync(path.join(dir, file(addedThere)), JSON.stringify({ ...json(dir, file(g.same)), id: addedThere, name: 'added there' }, null, 2));

  const r = await syncPlan(p);
  assert.deepEqual(r.errors, []);
  const both = (id: string) => [goalRow(id)?.description, exists(dir, file(id)) ? json(dir, file(id)).description : undefined];
  assert.deepEqual(both(g.same), ['d', 'd'], 'unchanged');
  assert.deepEqual(both(g.local), ['changed here', 'changed here'], 'changed here → written');
  assert.deepEqual(both(g.pulled), ['changed there', 'changed there'], 'pulled → loaded');
  assert.deepEqual([goalRow(g.both)?.name, goalRow(g.both)?.description], ['renamed there', 'here'], 'different fields: both kept');
  assert.deepEqual([json(dir, file(g.both)).name, json(dir, file(g.both)).description], ['renamed there', 'here']);
  assert.deepEqual(both(g.fileNewer), ['there, later', 'there, later'], 'same field: the newer edit (pulled)');
  assert.deepEqual(both(g.dbNewer), ['here, later', 'here, later'], 'same field: the newer edit (here)');
  assert.ok(r.conflicts.some((c) => c.includes('fileNewer')) && r.conflicts.some((c) => c.includes('dbNewer')), 'the same-field cases are reported');
  assert.equal(exists(dir, file(g.goneHere)), false, 'removed here → its file removed');
  assert.equal(goalRow(g.gonePulled), undefined, 'removed there → removed here');
  assert.ok(exists(dir, file(addedHere)), 'added here → written');
  assert.equal(goalRow(addedThere)?.name, 'added there', 'added there → loaded');
  assert.equal(goalRow(addedThere)?.project_id, p);

  const again = await syncPlan(p);
  assert.deepEqual([again.written, again.loaded], [[], []], 'and it settles');
});

test('a file it cannot read (a merge conflict left in it) is left alone, and the record here is kept', async () => {
  const dir = repo();
  const p = project(dir);
  const { goal } = plan(p);
  await syncPlan(p);
  const f = `${PLAN_DIR}/features/${goal}.json`;
  const conflicted = `<<<<<<< HEAD\n${read(dir, f)}=======\n{}\n>>>>>>> origin\n`;
  fs.writeFileSync(path.join(dir, f), conflicted);
  const r = await syncPlan(p);
  assert.match(r.errors.join('\n'), new RegExp(`${goal}\\.json could not be read`));
  assert.equal(read(dir, f), conflicted, 'not overwritten');
  assert.equal(goalRow(goal)?.name, 'Add an expense', 'not removed');
});

test('a field this version does not know is ignored; a field the file lacks keeps the value here', async () => {
  const dir = repo();
  const p = project(dir);
  const { goal } = plan(p);
  await syncPlan(p);
  const f = `${PLAN_DIR}/features/${goal}.json`;
  const { owner: _o, ...rest } = json(dir, f);
  db.prepare("UPDATE goals SET owner = 'Sam' WHERE id = ?").run(goal);
  fs.writeFileSync(path.join(dir, f), JSON.stringify({ ...rest, from_a_newer_neoncore: 'x', name: 'Add an expense, fast', updated_at: later(30) }, null, 2));
  const r = await syncPlan(p);
  assert.deepEqual(r.errors, []);
  assert.deepEqual([goalRow(goal)?.name, goalRow(goal)?.owner], ['Add an expense, fast', 'Sam']);
});

test('two projects on one repo: the second does not take over the first one\'s plan', async () => {
  const dir = repo();
  const a = project(dir, 'A');
  plan(a);
  await syncPlan(a);
  const b = project(dir, 'B');
  const r = await syncPlan(b);
  assert.match(r.errors.join('\n'), /already holds the plan of "A"/);
  assert.equal(json(dir, `${PLAN_DIR}/project.json`).name, 'A');
});

test('kept in sync on its own: the tick syncs projects with the switch on and a repo, and skips the rest', async () => {
  const on = repo(), off = repo();
  const p1 = project(on), p2 = project(off);
  plan(p1); plan(p2);
  db.prepare('UPDATE projects SET plan_sync = 0 WHERE id = ?').run(p2);
  await planSyncTick();
  assert.ok(exists(on, `${PLAN_DIR}/project.json`));
  assert.equal(exists(off, PLAN_DIR), false, 'switched off: nothing written');
  const row = db.prepare('SELECT plan_synced_at, plan_sync_error FROM projects WHERE id = ?').get(p1) as { plan_synced_at: string; plan_sync_error: string };
  assert.ok(row.plan_synced_at);
  assert.equal(row.plan_sync_error, '');
});
