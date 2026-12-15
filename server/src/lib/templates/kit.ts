import type { Database as DatabaseType } from 'better-sqlite3';

/** What every template family's seeder is handed by ./index.ts. */
export interface SeedKit {
  db: DatabaseType;
  /** One timestamp for the whole seed. */
  now: string;
  /** The template's established id, or a new one the first time it is ever seeded. */
  stableId(name: string): string;
  insertWorkflow: { run(id: string, name: string, description: string, now: string): unknown };
  step(
    wfId: string, id: string, name: string, desc: string, x: number, y: number, type: string,
    config: Record<string, unknown>, deps: string[], auto?: boolean,
  ): void;
  /** Config for an agent step with a role (claude-code). */
  cc(role: string, extra?: Record<string, unknown>): Record<string, unknown>;
  /** Config for a quality gate of the given type. */
  gate(gateType: string): Record<string, unknown>;
}

/**
 * The progress doc every epic loop keeps: one definition, so the three loops (Epic: Task by Task,
 * CE Develop and Optimize, Epic: Two Repos) cannot drift apart. `twoRepos` adds the Repo column and
 * the WAITING status.
 */
export function progressDoc(id: 'EPIC-ID' | 'WORK-ID', where: string, twoRepos = false): string {
  return `the progress doc \`docs/progress/<${id}>.md\` ${where}: a table, one row per task — ID | Title |${twoRepos ? ' Repo |' : ''} Status | Commit | Notes — `
    + `Status TODO, DONE, BLOCKED${twoRepos ? ', SKIPPED or WAITING' : ' or SKIPPED'}; then a \`## Log\`. If it exists, keep its statuses`;
}
