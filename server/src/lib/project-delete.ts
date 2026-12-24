import db from '../db.js';
import { deleteTargetRows } from './qa/store.js';

/**
 * Delete a project and everything that only makes sense while it exists.
 *
 * `DELETE /api/projects/:id` used to run a single `DELETE FROM projects`, then that plus
 * `project_cartridges`. Only two tables name `projects` in a foreign key; every other table that
 * carries a `project_id` kept its rows. Deleting FacetDB and Neon Pulse (2026-12-15) left 141 of
 * them — epics, epic QA runs, the changelog, imports, plan-sync bases — which nothing showed,
 * because every screen reaches them through `projects`.
 *
 * The set is every table with a `project_id` column, and what hangs off those rows by another id.
 * `test/project-delete-every-table.test.ts` reads that set from the schema: a new project table
 * that is not handled here fails it.
 *
 *   CHILDREN   rows that name a project's row, not the project (CHILDREN, QA targets, epics)
 *   OWNED      deleted: they describe the project, its testers, its builds, its plan
 *   UNLINKED   kept, no longer naming it: history, and what belongs to a feature that was kept
 *
 * WHAT DELIBERATELY SURVIVES:
 *  · workflow runs — `ON DELETE SET NULL`. Run history outlives the project that framed it; a
 *    completed run is evidence, and losing it to a tidy-up would be worse than a dangling link.
 *  · tasks and pilot stages — the same: work that was done. They lose the project, not the row.
 *  · a feature the caller kept (`?keepFeatures=1`), with its mockups — unfiled, and out of the
 *    project's epics, which do go.
 *  · project_knowledge — keyed by repo NAME (`project` is a repo name, not a project id), so it
 *    belongs to the repo and must not follow a project into the grave.
 *  · files on disk (test builds, published payloads) and anything still running. This is the
 *    database only.
 */

/** Rows reached through a project's row: [table, its column, the project table that id is in]. */
const CHILDREN: [string, string, string][] = [
  ['mockup_comparisons', 'mockup_id', 'mockups'],
  ['tester_messages', 'feedback_id', 'tester_feedback'],
  ['tester_requests', 'feedback_id', 'tester_feedback'],
  ['tester_confirmations', 'group_id', 'tester_groups'],
  // …and the ones said on feedback not sorted into an issue yet (`f:<feedback id>`, lib/tester/confirm.ts).
  ['tester_confirmations', 'tester_id', 'testers'],
  // A check run for an epic carries the epic, not the project (lib/check-results.ts).
  ['check_results', 'epic_id', 'epics'],
];

const OWNED = [
  'briefings', 'check_results', 'delivery_profiles', 'design_pages', 'design_requests', 'design_systems', 'epic_qa_runs', 'epics',
  'payload_publications', 'plan_sync_base', 'project_changelog', 'project_check_settings', 'project_imports',
  'test_build_artifacts', 'test_builds', 'tester_answers', 'tester_briefs', 'tester_failures', 'tester_feedback',
  'tester_groups', 'tester_hub_links', 'tester_previews', 'tester_projects', 'tester_releases', 'tester_reopens', 'tester_signoffs', 'tester_sim_sessions',
  'testers', 'project_cartridges', 'qa_target_setups',
  // Epics held back for testers, the ways the project is released, the releases run and the problems recorded on them.
  'tester_epic_deliveries', 'project_release_plans', 'project_releases', 'project_release_problems',
  // Which goals the project served: with the project gone there is no captain to hold the rank.
  'objective_service',
  // Its delivery-score baseline (lib/delivery-score.ts).
  'delivery_baselines',
];

/**
 * [table, what its project_id becomes]. `goals` is a backstop: the route has deleted or unfiled them already.
 */
const UNLINKED: [string, string | null][] = [['tasks', null], ['goal_pilot_stages', ''], ['goals', '']];

export function deleteProjectCascade(projectId: string): void {
  if (!projectId) return;
  // Most of these tables are created by the module that uses them; one that was never loaded is not there.
  const present = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name));
  const tx = db.transaction((id: string) => {
    for (const [table, column, parent] of CHILDREN) {
      if (!present.has(table) || !present.has(parent)) continue;
      db.prepare(`DELETE FROM ${table} WHERE ${column} IN (SELECT id FROM ${parent} WHERE project_id = ?)`).run(id);
    }
    if (present.has('qa_targets')) {
      for (const { id: target } of db.prepare('SELECT id FROM qa_targets WHERE project_id = ?').all(id) as { id: string }[]) {
        if (present.has('qa_feature_links')) db.prepare('DELETE FROM qa_feature_links WHERE target_id = ?').run(target);
        deleteTargetRows(target);
      }
    }
    if (present.has('epics')) {
      db.prepare("UPDATE goals SET epic_id = '' WHERE epic_id IN (SELECT id FROM epics WHERE project_id = ?)").run(id);
    }
    if (present.has('mockups')) {
      // A mockup is its feature's. It goes with the project only when the feature did.
      db.prepare('DELETE FROM mockups WHERE project_id = ? AND goal_id NOT IN (SELECT id FROM goals)').run(id);
      db.prepare("UPDATE mockups SET project_id = '' WHERE project_id = ?").run(id);
    }
    for (const table of OWNED) {
      if (present.has(table)) db.prepare(`DELETE FROM ${table} WHERE project_id = ?`).run(id);
    }
    for (const [table, value] of UNLINKED) {
      db.prepare(`UPDATE ${table} SET project_id = ? WHERE project_id = ?`).run(value, id);
    }
    // heartbeats and project_learnings go by their foreign key; workflows are set to null by theirs.
    db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  });
  tx(projectId);
}
