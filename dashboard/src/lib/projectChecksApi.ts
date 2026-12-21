/**
 * A PROJECT'S CHECK SETTINGS AND WHERE ITS TIME WENT — the calls behind components/checks/.
 *
 *   GET/PUT /api/projects/:id/checks            the test and security commands per repo, what to ignore, the timeout, the auto-lock switch
 *   GET     /api/ledger/stats/projects/:id      checks run vs reused, time saved, agents working vs waiting
 *   GET     /api/ledger/stats/epics/:id         the same for one epic
 *
 * Same transport rule as lib/qaApi.ts: in demo mode nothing reaches the server.
 */
import { isDemoEnabled, createDemoFetch } from './demoMode';

const transport: typeof fetch = isDemoEnabled() ? createDemoFetch(fetch) : (...args) => fetch(...args);

export async function sideRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await transport(url, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } });
  if (!res.ok) {
    let why = `${res.status}`;
    try { const body = await res.json() as { error?: string }; if (body?.error) why = body.error; } catch { /* not JSON */ }
    throw new Error(why);
  }
  return res.json() as Promise<T>;
}

export const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
export const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
export const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const id = (s: string) => encodeURIComponent(s);

// ── check settings ───────────────────────────────────────────────────────────────

export interface RepoCommands { testCommand: string; deltaTestCommand: string }
/** A security check a repo can be given a command for. The set is the server's (lib/project-checks.ts SECURITY_CHECKS). */
export interface SecurityCheckInfo { id: string; label: string; example: string }
export interface CheckSettings {
  repos: Record<string, RepoCommands>;
  /** Per repo, per security check id: the command the server runs with the suite ('' = none). */
  security: Record<string, Record<string, string>>;
  ignore: string[];
  suiteTimeoutMs: number;
  sameEngineAutoLock: boolean;
}
export interface CheckSettingsPayload {
  settings: CheckSettings;
  /** Offered as a one-click add; already-ignored entries are not in it. */
  suggestedIgnore: string[];
  /** Every repo of the project, with or without a command. */
  knownRepos: string[];
  securityChecks: SecurityCheckInfo[];
  suiteTimeoutDefaultMs: number;
  suiteTimeoutMaxMs: number;
}
export interface CheckSettingsPatch {
  repos?: Record<string, RepoCommands>;
  security?: Record<string, Record<string, string>>;
  ignore?: string[];
  addIgnore?: string[];
  suiteTimeoutMs?: number;
  sameEngineAutoLock?: boolean;
}

function settingsPayload(raw: unknown): CheckSettingsPayload {
  const r = obj(raw);
  const s = obj(r.settings);
  const repos: Record<string, RepoCommands> = {};
  for (const [k, v] of Object.entries(obj(s.repos))) repos[k] = { testCommand: str(obj(v).testCommand), deltaTestCommand: str(obj(v).deltaTestCommand) };
  const securityChecks = arr<Record<string, unknown>>(r.securityChecks).map((c) => ({ id: str(c.id), label: str(c.label) || str(c.id), example: str(c.example) })).filter((c) => c.id);
  const security: Record<string, Record<string, string>> = {};
  for (const [k, v] of Object.entries(obj(s.security))) security[k] = Object.fromEntries(securityChecks.map((c) => [c.id, str(obj(v)[c.id])]));
  const dflt = num(r.suiteTimeoutDefaultMs) || 5 * 60_000;
  return {
    settings: { repos, security, ignore: arr<string>(s.ignore), suiteTimeoutMs: num(s.suiteTimeoutMs) || dflt, sameEngineAutoLock: s.sameEngineAutoLock === true },
    suggestedIgnore: arr<string>(r.suggestedIgnore), knownRepos: arr<string>(r.knownRepos), securityChecks,
    suiteTimeoutDefaultMs: dflt, suiteTimeoutMaxMs: num(r.suiteTimeoutMaxMs) || 30 * 60_000,
  };
}

// ── time and reuse ───────────────────────────────────────────────────────────────

export interface TimeTotals { wallMs: number; agentActiveMs: number; waitingMs: number; steps: number; unknownSteps: number }
export interface ScopeStats {
  checks: { ran: number; ranMs: number; reused: number; savedMs: number; noFingerprint: number; changedTheTree: number };
  totals: TimeTotals;
  features: { goalId: string; name: string; totals: TimeTotals }[];
  byStage: { key: string; title: string; stages: number; totals: TimeTotals }[];
  otherRuns: TimeTotals;
}

const totalsOf = (raw: unknown): TimeTotals => {
  const t = obj(raw);
  return { wallMs: num(t.wallMs), agentActiveMs: num(t.agentActiveMs), waitingMs: num(t.waitingMs), steps: num(t.steps), unknownSteps: num(t.unknownSteps) };
};

function scopeStats(raw: unknown): ScopeStats {
  const r = obj(raw);
  const c = obj(r.checkStats);
  const time = obj(r.time);
  return {
    checks: { ran: num(c.ran), ranMs: num(c.ranMs), reused: num(c.reused), savedMs: num(c.savedMs), noFingerprint: num(obj(c.notReusable).noFingerprint), changedTheTree: num(obj(c.notReusable).changedTheTree) },
    totals: totalsOf(time.totals),
    features: arr<Record<string, unknown>>(time.features).map((f) => ({ goalId: str(f.goalId), name: str(f.name), totals: totalsOf(f.totals) })),
    byStage: arr<Record<string, unknown>>(time.byStage).map((s) => ({ key: str(s.key), title: str(s.title) || str(s.key), stages: num(s.stages), totals: totalsOf(s.totals) })),
    otherRuns: totalsOf(time.otherRuns),
  };
}

export type StatsScope = { kind: 'project' | 'epic'; id: string };

export const projectChecksApi = {
  getSettings: (projectId: string) => sideRequest<unknown>(`/api/projects/${id(projectId)}/checks`).then(settingsPayload),
  saveSettings: (projectId: string, patch: CheckSettingsPatch) =>
    sideRequest<unknown>(`/api/projects/${id(projectId)}/checks`, { method: 'PUT', body: JSON.stringify(patch) }).then(settingsPayload),
  getStats: (scope: StatsScope) =>
    sideRequest<unknown>(`/api/ledger/stats/${scope.kind === 'epic' ? 'epics' : 'projects'}/${id(scope.id)}`).then(scopeStats),
};

/** "45 s", "5 min", "1 h 20 min" — durations for a person, never milliseconds. */
export function duration(ms: number): string {
  const s = Math.round(Math.max(0, ms) / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** The last part of a repo path: what the owner calls the repo. */
export const repoName = (p: string): string => p.replace(/\/+$/, '').split('/').pop() || p || 'main repo';
