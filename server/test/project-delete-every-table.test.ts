/**
 * Deleting a project leaves NO row behind that points at it — in any table.
 *
 * `deleteProjectCascade` named one table (`project_cartridges`). Deleting FacetDB and Neon Pulse
 * (2026-12-15) left 141 rows across epics, epic_qa_runs, project_changelog, project_imports and
 * plan_sync_base, cleaned by hand. Those five were only the tables that happened to hold rows that
 * day: 30 tables carry a `project_id`, and 12 more hang off a project's rows by another id.
 *
 * So the set is not written here. It is read:
 *   · from the database — every table with a `project_id` column gets a row, the project is
 *     deleted, and no row may still name it;
 *   · from the source — every `project_id` column the code creates must be in that database, so a
 *     table made by a module this file does not import fails the suite instead of being skipped.
 * A new project table is covered the day it is added, or this goes red.
 */
import './helpers/isolated-db.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import db from '../src/db.js';
import { installStubIO } from './helpers/stub-io.js';
// The modules that create a project table of their own (the rest are in db.ts).
import '../src/lib/briefing.js';
import '../src/lib/check-results.js';
import '../src/lib/delivery-profile.js';
import '../src/lib/design-request.js';
import '../src/lib/design-system.js';
import '../src/lib/qa/epic-qa-store.js';
import '../src/lib/roadmap.js';
import '../src/lib/mockups.js';
import '../src/lib/qa/mockup-compare.js';
import '../src/lib/payload-channel.js';
import '../src/lib/plan-sync.js';
import '../src/lib/project-checks.js';
import '../src/lib/qa/feature-link.js';
import '../src/lib/qa/target-setup.js';
import '../src/lib/design-pages.js';
import '../src/lib/test-builds.js';
import '../src/lib/tester-failures.js';
import { deleteProjectCascade } from '../src/lib/project-delete.ts';

installStubIO();
const ISO = new Date().toISOString();
let n = 0;

/** History that outlives its project: the row stays and only stops naming it. Everything else goes. */
// mail_messages: correspondence with people outside — the message (and the bug it became, which lives by repository) outlasts the project.
const KEPT_WITHOUT_PROJECT = ['workflows', 'tasks', 'goal_pilot_stages', 'goals', 'mail_messages'];

interface Col { name: string; type: string; notnull: number; dflt_value: string | null; pk: number }

function projectTables(): string[] {
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%'").all() as { name: string }[]).map((r) => r.name);
  return tables.filter((t) => (db.prepare(`SELECT name FROM pragma_table_info('${t}')`).all() as { name: string }[]).some((c) => c.name === 'project_id')).sort();
}

/** A row in any table: the given values, and something unique in every other column that needs one. */
function seed(table: string, values: Record<string, unknown> = {}): number | bigint {
  const cols = db.prepare(`SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info('${table}')`).all() as Col[];
  const row: Record<string, unknown> = {};
  for (const c of cols) {
    if (c.name in values) row[c.name] = values[c.name];
    else if (c.pk || (c.notnull && c.dflt_value === null)) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? ++n : `seed-${++n}`;
  }
  const names = Object.keys(row);
  // The rows stand alone: what is under test is the delete, not the parents a real row would have.
  db.pragma('foreign_keys = OFF');
  try {
    return db.prepare(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...names.map((k) => row[k])).lastInsertRowid;
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

function project(): string {
  const id = `pe-${++n}`;
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, created_at, updated_at)
              VALUES (?,NULL,?,'','','#fff',?,?)`).run(id, `proj ${id}`, ISO, ISO);
  return id;
}

const count = (table: string, where: string, ...args: unknown[]): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...args) as { n: number }).n;

test('every project_id column the code creates is in the database this file checks', () => {
  const inSource = new Set<string>();
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { walk(full); continue; }
      if (!e.name.endsWith('.ts')) continue;
      const src = fs.readFileSync(full, 'utf-8');
      for (const m of src.matchAll(/CREATE TABLE(?: IF NOT EXISTS)? (\w+)\s*\(/g)) {
        const body = src.slice(m.index! + m[0].length).split(/CREATE (?:TABLE|INDEX|UNIQUE|VIRTUAL)|`/)[0];
        if (/^\s*project_id\s/m.test(body)) inSource.add(m[1]);
      }
      for (const m of src.matchAll(/ALTER TABLE (\w+) ADD COLUMN project_id\b/g)) inSource.add(m[1]);
      for (const m of src.matchAll(/\['(\w+)',\s*'project_id'/g)) inSource.add(m[1]);
    }
  };
  walk(path.join(import.meta.dirname, '..', 'src'));

  const inDb = projectTables();
  assert.ok(inDb.length >= 30, `only ${inDb.length} project tables found — the scan is not seeing the schema`);
  const unseen = [...inSource].filter((t) => !inDb.includes(t)).sort();
  assert.deepEqual(unseen, [], 'a table with a project_id is created by a module this test does not import — import it above');
  const unexplained = inDb.filter((t) => !inSource.has(t));
  assert.deepEqual(unexplained, [], 'the source scan missed a project table — it would miss the next one too');
});

test('no row in any table still names a deleted project', () => {
  const tables = projectTables();
  const p = project();
  const rows = new Map(tables.map((t) => [t, seed(t, { project_id: p })]));

  deleteProjectCascade(p);

  const left = tables.filter((t) => count(t, 'project_id = ?', p) > 0);
  assert.deepEqual(left, [], `${left.length} of ${tables.length} tables still hold rows of the deleted project`);
  assert.equal(count('projects', 'id = ?', p), 0);

  for (const t of KEPT_WITHOUT_PROJECT) {
    assert.equal(count(t, 'rowid = ?', rows.get(t)), 1, `${t} is history: its row must survive the project`);
  }
  const deleted = tables.filter((t) => !KEPT_WITHOUT_PROJECT.includes(t));
  const alive = deleted.filter((t) => count(t, 'rowid = ?', rows.get(t)) > 0);
  assert.deepEqual(alive, [], 'rows that only made sense inside the project were unlinked instead of deleted');
});

test('what hangs off the project by another id goes with it', () => {
  const p = project();
  const target = `t-${++n}`, run = `r-${++n}`, mockup = `m-${++n}`, feedback = `f-${++n}`, group = `g-${++n}`, epic = `e-${++n}`;
  seed('qa_targets', { id: target, project_id: p });
  seed('qa_runs', { id: run, target_id: target });
  seed('mockups', { id: mockup, project_id: p });
  seed('tester_feedback', { id: feedback, project_id: p });
  seed('tester_groups', { id: group, project_id: p });
  seed('epics', { id: epic, project_id: p });

  const children: [string, string, string][] = [
    ['qa_tests', 'target_id', target], ['qa_findings', 'target_id', target], ['qa_sessions', 'target_id', target],
    ['qa_feature_links', 'target_id', target], ['qa_runs', 'target_id', target],
    ['qa_results', 'run_id', run], ['qa_repairs', 'run_id', run], ['qa_requests', 'run_id', run],
    ['mockup_comparisons', 'mockup_id', mockup],
    ['tester_messages', 'feedback_id', feedback], ['tester_requests', 'feedback_id', feedback],
    ['tester_confirmations', 'group_id', group],
    // A check run for an epic carries the epic, not the project (lib/check-results.ts).
    ['check_results', 'epic_id', epic],
  ];
  for (const [table, col, id] of children) if (table !== 'qa_runs') seed(table, { [col]: id });

  deleteProjectCascade(p);

  const left = children.filter(([table, col, id]) => count(table, `${col} = ?`, id) > 0).map(([table]) => table);
  assert.deepEqual(left, [], `${left.length} of ${children.length} child tables kept rows of a project that is gone`);
});

test('a feature kept out of the delete (?keepFeatures=1) stays, in no project and no epic', () => {
  const p = project();
  const epic = `e-${++n}`, goal = `kept-${++n}`, mockup = `m-${++n}`;
  seed('epics', { id: epic, project_id: p });
  // What the route has done by the time the cascade runs: the feature is unfiled, its epic still named.
  seed('goals', { id: goal, project_id: '', epic_id: epic });
  seed('mockups', { id: mockup, goal_id: goal, project_id: p });

  deleteProjectCascade(p);

  const g = db.prepare('SELECT project_id, epic_id FROM goals WHERE id = ?').get(goal) as { project_id: string; epic_id: string } | undefined;
  assert.ok(g, 'the kept feature was deleted with the project');
  assert.equal(g.epic_id, '', 'the kept feature still names an epic that no longer exists');
  const m = db.prepare('SELECT project_id FROM mockups WHERE id = ?').get(mockup) as { project_id: string } | undefined;
  assert.ok(m, "a kept feature's mockup was deleted with the project");
  assert.equal(m.project_id, '', "a kept feature's mockup still names the deleted project");
});

test('another project keeps every row it has', () => {
  const tables = projectTables();
  const gone = project();
  const stays = project();
  for (const t of tables) { seed(t, { project_id: gone }); seed(t, { project_id: stays }); }
  const target = `t-${++n}`;
  seed('qa_targets', { id: target, project_id: stays });
  seed('qa_tests', { target_id: target });

  deleteProjectCascade(gone);

  const lost = tables.filter((t) => count(t, 'project_id = ?', stays) === 0);
  assert.deepEqual(lost, [], 'deleting one project took rows of another');
  assert.equal(count('qa_tests', 'target_id = ?', target), 1, "another project's QA tests were deleted");
  assert.equal(count('projects', 'id = ?', stays), 1);
});
