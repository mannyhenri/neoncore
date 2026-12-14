/**
 * The verification ledger, the check record and the forced runs (server routes/ledger.ts,
 * lib/verification-ledger.ts, lib/check-results.ts). Its own small client, like lib/qaApi.ts: the
 * routes are local to the server that serves this page, and in demo mode it goes through the same
 * deny-by-default transport as every other client.
 *
 * `force` is the person's "Run anyway": by default the server does not run a check again when an
 * earlier run of the same command PASSED on the identical code — it answers from that run.
 */
import { isDemoEnabled, createDemoFetch } from './demoMode';

const transport: typeof fetch = isDemoEnabled() ? createDemoFetch(fetch) : (...args) => fetch(...args);

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await transport(`/api${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } });
  if (!res.ok) {
    let why = `${res.status}`;
    try { const body = await res.json() as { error?: string }; if (body?.error) why = body.error; } catch { /* not JSON */ }
    throw new Error(why);
  }
  return res.json() as Promise<T>;
}
const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

export type LedgerWho = 'server' | 'agent' | 'human';
export type LedgerStatus = 'passed' | 'failed' | 'claimed';

export interface LedgerEntry {
  id: string; source: string; who: LedgerWho;
  /** passed | failed only for what the server ran; everything else is `claimed`. */
  status: LedgerStatus;
  claim: string; by: string; context: string; at: string; criterionId: string; command: string; repoPath: string; machine: string;
  fingerprint: string; head: string; outcome: 'ran' | 'reused' | null; reusedFromAt: string;
  durationMs: number | null; savedMs: number | null; exitCode: number | null; timedOut: boolean; hasOutput: boolean;
}

export interface LedgerRow {
  criterionId: string; text: string; expect: string; method: string; how: { command: string; files: string[] };
  status: LedgerStatus | 'not-run'; waived: boolean; who: LedgerWho | null; claim: string; at: string;
  outcome: 'ran' | 'reused' | null; reusedFromAt: string; durationMs: number | null; entryId: string | null;
  entries: LedgerEntry[];
}

export interface TestReview {
  reviewerAgentId: string; reviewerName: string; engine: string; sameEngine: boolean; verdict: string; note: string; at: string;
}

export interface Ledger {
  pilotId: string; goalId: string; contractStatus: string; version: number; lockedAt: string | null;
  testReview: TestReview | null;
  criteria: LedgerRow[];
  featureChecks: LedgerEntry[];
  featureClaims: LedgerEntry[];
  summary: { total: number; passed: number; failed: number; claimed: number; notRun: number };
}

export interface LedgerOutput { entryId: string; kind: 'server-output' | 'claim-text'; text: string; at: string }

export interface CheckStats {
  ran: number; ranMs: number; reused: number; savedMs: number;
  notReusable: { noFingerprint: number; changedTheTree: number };
}
export interface CheckRecord {
  id: string; site: string; criterionId: string; repoPath: string; command: string; passed: boolean;
  durationMs: number; outcome: 'ran' | 'reused'; savedMs: number; changedFiles: number | null; changedPaths: string[]; at: string;
}
export interface TimeTotals { wallMs: number; agentActiveMs: number; waitingMs: number; steps: number; unknownSteps: number }
export interface StageTime { stageId: string; position: number; title: string; status: string; stageWallMs: number; totals: TimeTotals }
export interface PilotStats {
  checkStats: CheckStats;
  recentChecks: CheckRecord[];
  time: { stages: StageTime[]; totals: TimeTotals };
}

const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const ZERO: TimeTotals = { wallMs: 0, agentActiveMs: 0, waitingMs: 0, steps: 0, unknownSteps: 0 };

/** A field the server leaves out becomes its empty value, so the panel renders the record it has. */
function normLedger(l: Partial<Ledger>): Ledger {
  return {
    pilotId: l.pilotId ?? '', goalId: l.goalId ?? '', contractStatus: l.contractStatus ?? 'none', version: l.version ?? 0, lockedAt: l.lockedAt ?? null,
    testReview: l.testReview ?? null,
    criteria: arr<LedgerRow>(l.criteria).map((r) => ({ ...r, entries: arr<LedgerEntry>(r.entries) })),
    featureChecks: arr<LedgerEntry>(l.featureChecks), featureClaims: arr<LedgerEntry>(l.featureClaims),
    summary: { total: 0, passed: 0, failed: 0, claimed: 0, notRun: 0, ...(l.summary ?? {}) },
  };
}
function normStats(s: Partial<PilotStats>): PilotStats {
  return {
    checkStats: { ran: 0, ranMs: 0, reused: 0, savedMs: 0, ...(s.checkStats ?? {}), notReusable: { noFingerprint: 0, changedTheTree: 0, ...(s.checkStats?.notReusable ?? {}) } },
    recentChecks: arr<CheckRecord>(s.recentChecks).map((c) => ({ ...c, changedPaths: arr<string>(c.changedPaths) })),
    time: { stages: arr<StageTime>(s.time?.stages).map((x) => ({ ...x, totals: { ...ZERO, ...(x.totals ?? {}) } })), totals: { ...ZERO, ...(s.time?.totals ?? {}) } },
  };
}

export const ledgerApi = {
  ledger: (pilotId: string) => request<Partial<Ledger>>(`/ledger/pilots/${pilotId}`).then(normLedger),
  stats: (pilotId: string) => request<Partial<PilotStats>>(`/ledger/stats/pilots/${pilotId}`).then(normStats),
  output: (pilotId: string, entryId: string) => request<LedgerOutput>(`/ledger/pilots/${pilotId}/entries/${encodeURIComponent(entryId)}/output`),
  /** Run the tests under review. */
  runTests: (pilotId: string, o: { force?: boolean } = {}) => request<unknown>(`/goal-pilots/${pilotId}/acceptance/run`, post(o)),
  /** Retest a delivered feature. */
  retest: (pilotId: string, o: { force?: boolean } = {}) => request<unknown>(`/goal-pilots/${pilotId}/acceptance/retest`, post(o)),
  /** NeonCore's check of a stage's work, again. */
  verifyStage: (pilotId: string, stageId: string, o: { force?: boolean } = {}) => request<unknown>(`/goal-pilots/${pilotId}/stages/${stageId}/verify`, post(o)),
  runEpicQa: (epicId: string, o: { force?: boolean } = {}) => request<unknown>(`/qa/epics/${epicId}/run`, post(o)),
  /** Files a check writes that are not the code (coverage, reports): left out of "did the code change". Kept per project. */
  ignorePaths: (projectId: string, paths: string[]) => request<unknown>(`/projects/${projectId}/checks`, { method: 'PUT', body: JSON.stringify({ addIgnore: paths }) }),
};

/** 4m 12s · 1h 10m · 42s — how long something took, at the precision that matters at its size. */
export function fmtMs(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return ms < 10_000 ? `${Math.max(0.1, Math.round(ms / 100) / 10)}s` : `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** HH:MM of a timestamp, as the contract's history shows it. */
export const clock = (at: string): string => at.slice(11, 16);

/**
 * The files PASSING checks modified, each once with how many checks wrote it. A check that changes
 * the tree it ran on can never be reused (its "code it ran on" is gone the moment it finishes); a
 * failing run is never reused anyway, so its files are not counted.
 */
export function modifiedPaths(checks: CheckRecord[]): { checks: number; paths: { path: string; count: number }[] } {
  const hit = checks.filter((c) => c.passed && c.outcome === 'ran' && c.changedPaths.length > 0);
  const count = new Map<string, number>();
  for (const c of hit) for (const p of new Set(c.changedPaths)) count.set(p, (count.get(p) ?? 0) + 1);
  return { checks: hit.length, paths: [...count].map(([path, n]) => ({ path, count: n })).sort((a, b) => b.count - a.count || a.path.localeCompare(b.path)) };
}
