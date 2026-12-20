/**
 * The QA section's records, as the server sends them (docs/plans/qa-section.md is the contract).
 * Everything the server might omit is optional here and defaulted in lib/qaApi.ts, so a field the
 * server adds later, or leaves out, never crashes a tab.
 */

export type QaLocator = { role?: string; name?: string; label?: string; text?: string; placeholder?: string; testId?: string; css?: string };

export type QaAction =
  | { do: 'goto'; path: string }
  | { do: 'click'; target: QaLocator }
  | { do: 'fill'; target: QaLocator; value?: string; valueEnv?: string }
  | { do: 'select'; target: QaLocator; option: string }
  | { do: 'check'; target: QaLocator; checked: boolean }
  | { do: 'press'; key: string }
  | { do: 'wait'; ms: number }
  | { do: 'expect'; kind: 'visible' | 'hidden' | 'text' | 'url' | 'value' | 'count'; target?: QaLocator; equals?: string | number; contains?: string };

/** A role's login, as the NAMES of the environment variables that hold it — never the values. */
export interface QaCredentialEnv { user: string; pass: string }

/**
 * Where a project's target stands. Nobody types a target: a cartridge of the project is asked
 * where its app runs (server lib/qa/target-setup.ts). The same list as the server's SETUP_STATUSES.
 */
export const QA_SETUP_STATUSES = ['waiting', 'asking', 'done', 'none', 'failed'] as const;
export type QaSetupStatus = (typeof QA_SETUP_STATUSES)[number];
export interface QaTargetSetup {
  projectId: string; projectName: string; status: QaSetupStatus; reason: string; targetId: string;
  /** Asking, and the cartridge is still busy with its own work: the question has not reached it yet. */
  queued: boolean;
}

export interface QaTarget {
  id: string;
  projectId: string;
  name: string;
  baseUrl: string;
  allowHosts: string[];
  denyActions: string[];
  credentialsEnv: Record<string, QaCredentialEnv>;
  productionAllowed: boolean;
  budgets: { steps: number; minutes: number };
  /** The cartridge that does this target's AI work (writing actions, repairs, exploring). */
  agentId: string;
  /** The recorder's own key for this target (server lib/qa/recorder.ts) — never the fleet token. */
  recorderKey?: string;
  /** QA STARTS THE APP (server lib/qa/app-start.ts): run when the base URL does not answer; '' = never. */
  startCommand: string;
  /** Where it runs — '' = the project's main repo. */
  startDir: string;
  /** How long a run waits for the base URL to answer, 1–600 s. */
  startWaitSec: number;
  /** Every test on a fresh instance with its own data (server lib/qa/instances.ts): $PORT and $NEONCORE_QA_DATA. */
  isolate: boolean;
}

export type QaTestSource = 'manual' | 'explorer' | 'recorder' | 'feature';
export const QA_TEST_SOURCES: readonly QaTestSource[] = ['manual', 'explorer', 'recorder', 'feature'];

/** QA per feature (server lib/qa/feature-link.ts): a feature's criteria are its test, run by itself. */
// 'not-browser': nothing a page can show — marked so when scoped, or found so by the QA cartridge. Not run, not counted.
export type QaCriterionStatus = 'passed' | 'failed' | 'running' | 'not-run' | 'not-browser';
export type QaFeatureState = 'no-target' | 'no-criteria' | 'waiting-for-build' | 'not-run' | 'running' | 'passed' | 'failed' | 'error';
export interface QaFeature {
  goalId: string; name: string; phase: string; state: QaFeatureState; note: string;
  /** `onScreen`: what the contract says (null: nobody has said). For 'not-browser', `error` is the reason. `total` counts only what a browser checks. */
  criteria: { id: string; text: string; expect: string; status: QaCriterionStatus; error: string; screenshot: string; onScreen: boolean | null }[];
  passed: number; total: number; runId: string; runAt: string; repaired: boolean; reportUrl: string;
  /** Its epic and how far it is; QA runs again by itself when it is finished. Empty id: in no epic. */
  epic?: { id: string; name: string; done: number; total: number };
  /** Where it stands with the testers: they get it once its QA passed. '' or absent: nothing is held. */
  testers?: string;
}
export interface QaProjectFeatures {
  projectId: string; name: string; color: string;
  target: { id: string; name: string; baseUrl: string; hasCartridge: boolean } | null;
  features: QaFeature[]; passed: number; total: number; featuresPassing: number;
}

export interface QaTest {
  id: string;
  targetId: string;
  name: string;
  sentences: string[];
  source: QaTestSource;
  journeySig?: string;
  /** The cached actions, one list per sentence — null until a cartridge has written them. */
  cache: QaAction[][] | null;
  createdAt?: string;
}

export type QaRunKind = 'run' | 'explore' | 'generate';
// The server's run statuses (server/src/lib/qa): `waiting` = a request is with the cartridge;
// `completed` = an exploration or a generation finished (they have no pass/fail).
export type QaRunStatus = 'queued' | 'dispatched' | 'running' | 'waiting' | 'passed' | 'passed_with_repair' | 'failed' | 'completed' | 'error' | 'cancelled';
export const QA_RUN_STATUSES: readonly QaRunStatus[] = ['queued', 'dispatched', 'running', 'waiting', 'passed', 'passed_with_repair', 'failed', 'completed', 'error', 'cancelled'];

export interface QaRun {
  id: string;
  targetId: string;
  kind: QaRunKind;
  testIds: string[];
  status: QaRunStatus;
  aiCalls: number;
  startedAt?: string;
  finishedAt?: string;
  summary?: string;
  goal?: string;
}

export interface QaStep { index: number; sentence: string; status: 'passed' | 'failed' | 'skipped'; error?: string; screenshot?: string; /** Why no page can do it: not run, not a failure. */ notBrowser?: string }

export interface QaEvidence {
  screenshots: string[];
  trace?: string;
  console: string[];
  network: { url: string; status: number; method: string }[];
}

export interface QaResult {
  runId: string;
  testId: string;
  testName?: string;
  status: string;
  failedStep?: number;
  error?: string;
  repaired: boolean;
  steps: QaStep[];
  evidence: QaEvidence;
}

export type QaSeverity = 'critical' | 'high' | 'medium' | 'low';
export const QA_SEVERITIES: readonly QaSeverity[] = ['critical', 'high', 'medium', 'low'];

export interface QaFinding {
  id: string;
  runId: string;
  targetId: string;
  signature: string;
  severity: QaSeverity;
  kind: string;
  title: string;
  detail: string;
  page: string;
  steps: string[];
  screenshot?: string;
  sentences: string[];
  reproTestId?: string;
  status: 'open' | 'dismissed';
  seenCount: number;
  /** Sent to triage: the issue it became (null until then). */
  triage: { issueId: string; key: string; sourceId: string } | null;
}

export interface QaRepair {
  id: string;
  runId: string;
  testId: string;
  testName?: string;
  stepIndex: number;
  sentence: string;
  before: QaAction[];
  after: QaAction[];
  status: 'pending' | 'accepted' | 'rejected';
  createdAt?: string;
}

export interface QaRunDetail extends QaRun {
  results: QaResult[];
  repairs: QaRepair[];
  findings: QaFinding[];
}

export interface QaJourney {
  sig: string;
  steps: string[];
  count: number;
  covered: boolean;
  testId?: string;
}

export interface QaJourneys {
  journeys: QaJourney[];
  coverage: { covered: number; total: number };
  sessions: number;
}

/** Socket payloads: the record itself, or at least its id and target. */
export interface QaSocketEvent { id?: string; targetId?: string; runId?: string }
