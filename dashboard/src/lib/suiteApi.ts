/**
 * What a person can do with a red suite that is waiting for them (server routes/workflows.ts,
 * POST /workflows/v2/:id/steps/:stepId/suite). Its own small client, like lib/qaApi.ts: the route is
 * local to the server that serves this page.
 *
 * In demo mode it goes through the same deny-by-default transport as every other client
 * (lib/demoMode.ts), so pressing a button during a demo never reaches a real server.
 *
 * "Fixed — run again" and "Stop the run" are not here: they are the blocked-step answers every
 * waiting step has (api.resolveBlockedStep).
 */
import { isDemoEnabled, createDemoFetch } from './demoMode';

/**
 *   run-anyway   — run the command although nothing changed since it failed
 *   back-to-work — give the trips back: the red result goes to the work step again
 *   run-on-base  — the full command on the commit the work started from (a note, no verdict)
 */
export const SUITE_ACTIONS = ['run-anyway', 'back-to-work', 'run-on-base'] as const;
export type SuiteAction = (typeof SUITE_ACTIONS)[number];

const transport: typeof fetch = isDemoEnabled() ? createDemoFetch(fetch) : (...args) => fetch(...args);

export async function suiteAction(workflowId: string, stepId: string, action: SuiteAction): Promise<{ ok: boolean }> {
  const res = await transport(`/api/workflows/v2/${encodeURIComponent(workflowId)}/steps/${encodeURIComponent(stepId)}/suite`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action }),
  });
  if (!res.ok) {
    let why = `${res.status}`;
    try { const body = await res.json() as { error?: string }; if (body?.error) why = body.error; } catch { /* not JSON */ }
    throw new Error(why);
  }
  return res.json() as Promise<{ ok: boolean }>;
}
