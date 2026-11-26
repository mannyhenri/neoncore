/**
 * MAPPING A REPO ON ANOTHER MACHINE — its runner maps it there (agent/runner/repo-ops.js atlas_* ops,
 * with the bundled collector) and answers only records, in chunks. Source text never leaves that
 * machine; the runner's allowlist decides which repos it will map. Reached ONLY through the machine
 * call registered with setMachineCall (repo-access.ts), like the acceptance contract's repo ops.
 *
 * A runner that is not connected → "machine offline". Records in a schema this server does not read
 * (an older runner bundle) → "runner out of date". Any other refusal is the runner's own words.
 */
import { machineCall } from '../repo-access.js';
import type { RepoOpRequest, RepoOpResult } from '../../types.js';

/** The atlas records version this server writes — packages/codeatlas SCHEMA_VERSION (pinned by a test). */
export const ATLAS_SCHEMA_VERSION = 2;
const COLLECT_TIMEOUT_MS = 15 * 60_000;
const OP_TIMEOUT_MS = 60_000;

async function ask(machineId: string, request: RepoOpRequest, timeoutMs: number): Promise<RepoOpResult> {
  const call = machineCall();
  if (!call) throw new Error('machine offline: NeonCore has no runner connections');
  const res = await call(machineId, request, timeoutMs);
  if (res?.ok) return res;
  const error = res?.error || 'the runner did not answer';
  if (/not connected/i.test(error)) throw new Error(`machine offline: ${error}`);
  throw new Error(error);
}

/** The repo's records, collected on its machine. */
export async function collectFromMachine(machineId: string, repoPath: string): Promise<{ records: unknown }> {
  const first = await ask(machineId, { machineId, repoPath, op: 'atlas_collect' }, COLLECT_TIMEOUT_MS);
  if (first.schemaVersion !== ATLAS_SCHEMA_VERSION) {
    throw new Error(`runner out of date: it sends map records version ${first.schemaVersion ?? '?'}, this NeonCore reads version ${ATLAS_SCHEMA_VERSION} — re-run the runner's setup on that machine`);
  }
  const parts = [first.chunk ?? ''];
  for (let cursor = 1; cursor < (first.total ?? 1); cursor++) {
    const next = await ask(machineId, { machineId, repoPath, op: 'atlas_chunk', jobId: String(first.jobId), cursor }, OP_TIMEOUT_MS);
    parts.push(next.chunk ?? '');
  }
  try { return { records: JSON.parse(parts.join('')) }; } catch { throw new Error('the runner sent map records that do not parse'); }
}

/** The repo's current state key on its machine, or null when the machine cannot be asked (offline). */
export async function machineFingerprint(machineId: string, repoPath: string): Promise<string | null> {
  try {
    return (await ask(machineId, { machineId, repoPath, op: 'atlas_fingerprint' }, OP_TIMEOUT_MS)).fingerprint ?? null;
  } catch (err) {
    if (/machine offline/.test(String((err as Error).message))) return null;
    throw err;
  }
}
