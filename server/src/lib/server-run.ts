/**
 * A STEP THE SERVER IS RUNNING ITSELF — a suite (lib/suite-step.ts). It is `running` with a
 * cartridge named on the row (the repo it stands for), but nothing was dispatched to that cartridge
 * and nothing is owed by it. Every watcher that reads "a running step's executor went quiet" as a
 * stall or a death has to leave these alone: the cartridge is idle because it was never asked.
 *
 * No imports: the recovery core runs against any database handle.
 */

/** SQL: true for a step row the server is running itself. `col` is the executor_config column. */
export const serverRunSql = (col = 'executor_config'): string =>
  `COALESCE(CASE WHEN json_valid(${col}) THEN json_extract(${col}, '$._serverSuite') END, 0) = 1`;

export function isServerRunConfig(config: unknown): boolean {
  if (config && typeof config === 'object') return (config as Record<string, unknown>)._serverSuite === true;
  try { return (JSON.parse(String(config ?? '')) as Record<string, unknown>)._serverSuite === true; } catch { return false; }
}
