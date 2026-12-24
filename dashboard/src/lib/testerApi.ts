/**
 * The Testers tab's API (server routes/tester.ts, lib/tester/*). Its own small client, like
 * lib/triageApi.ts: these routes are local to the server that serves this page. In demo mode it
 * goes through the deny-by-default transport (lib/demoMode.ts).
 */
import { isDemoEnabled, createDemoFetch } from './demoMode';

const BASE = '/api/tester';
const transport: typeof fetch = isDemoEnabled() ? createDemoFetch(fetch) : (...args) => fetch(...args);

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await transport(`${BASE}${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } });
  if (!res.ok) {
    let why = `${res.status}`;
    try { const body = await res.json() as { error?: string }; if (body?.error) why = body.error; } catch { /* not JSON */ }
    throw new Error(why);
  }
  return res.json() as Promise<T>;
}
const post = (body?: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body ?? {}) });

export type TesterStatus = 'received' | 'planned' | 'building' | 'shipping' | 'to_check' | 'with_team' | 'fixed' | 'wont_fix' | 'needs_info' | 'answered';

export interface TunnelStatus {
  mode: 'quick' | 'named'; tunnelName: string; hostname: string; previewDomain: string; enabled: boolean; gatewayPort: number;
  running: boolean; publicUrl: string; cloudflaredInstalled: boolean; tokenIsPlaceholder: boolean; error: string; log: string[];
}

export interface TesterItem {
  id: string; testerId: string; note: string; url: string; build: string; feature: string;
  console: { kind: 'error' | 'request'; text: string }[]; userAgent: string; groupId: string;
  state: 'received' | 'classifying' | 'grouped' | 'failed'; error: string; createdAt: string;
  status: TesterStatus; statusWords: string; hasScreenshot: boolean;
  messages: { id: string; author: 'owner' | 'tester'; text: string; createdAt: string }[];
  classification: { kind: string; title: string; summary: string; reason: string } | null;
}

export interface TesterGroupView {
  id: string; title: string; kind: 'bug' | 'change' | 'question' | 'noise'; sourceFeature: string; goalId: string; pilotId: string;
  status: 'open' | 'wont_fix' | 'closed'; note: string; createdAt: string; statusNow: TesterStatus; statusWords: string; count: number; pilotPhase: string;
  /** While testers are asked to check the fix: who said it works, who says it is still broken, who has not said. */
  checks?: { confirmed: number; stillBroken: number; waiting: number };
  /** Why testers hit it, as the classifier judged ('' = not said). */
  cause?: '' | 'defect' | 'usage' | 'unclear'; causeReason?: string;
  /** How many testers hit it; for one, how many others did the same thing fine. */
  reach?: { testers: number; spread: 'single' | 'several'; othersFine: number; answered: number; worksFor: number };
  /** Other testers' word on it: "Me too" (same) or "Didn't experience this" (works). */
  confirmations?: { tester: string; verdict: 'same' | 'works'; note: string; at: string }[];
}

export type QuestionKind = 'yes_no' | 'rating' | 'text';
export interface BriefQuestion { id: string; text: string; kind: QuestionKind; criterionId: string }
export interface TesterBrief { goalId: string; source: 'criteria' | 'cartridge' | 'owner'; intro: string; steps: string[]; questions: BriefQuestion[]; error: string; updatedAt: string }
export interface QuestionSummary { id: string; text: string; kind: QuestionKind; yes: number; no: number; unsure: number; average: number | null; said: { tester: string; value: string; note: string }[] }
export interface RoundSummary { deliveryKey: string; version: string; current: boolean; testers: number; questions: QuestionSummary[] }
/** A feature that reached the testers: how to test it, what they are asked, and how they answered, per round. */
export interface TesterRoundView {
  goalId: string; feature: string; brief: TesterBrief; writing: boolean; rounds: RoundSummary[];
  /** The round being tested now: who signed it off (null = nothing delivered). */
  signoff?: RoundSignoff | null;
  /** The epic it is part of ('' = none). */
  epicId?: string; epicName?: string;
}
/** Sign-off of the round being tested now. A tester signs off on their own page, after sending their answers. */
export interface RoundSignoff { deliveryKey: string; version: string; signed: string[]; waiting: string[]; testers: number; openIssues: number; done: boolean }
/** An epic the testers have: has ONE tester signed off every feature of it (what a promotion asks for)? */
export interface EpicTestView { id: string; name: string; features: number; signed: number; tester: string; tested: boolean; /** The features it covers. Absent on an older server. */ featureIds?: string[] }
/** An epic the testers do not have yet: they get it whole, when all of it is finished. */
export interface EpicHoldView {
  id: string; name: string; outcome: string; ready: number; total: number;
  status: 'building' | 'waiting' | 'ready' | 'failed'; reason: string; features: { id: string; name: string; ready: boolean }[];
}
export interface BriefInput { intro: string; steps: string[]; questions: { text: string; kind: QuestionKind; criterionId?: string }[] }

export interface PreviewRecipe { command: string; setup: string; dir: string; path: string; waitSec: number; backendUrl: string }

export interface PreviewView {
  id: string; slug: string; featureName: string; featureGoalId: string; branch: string; commitSha: string; sourceMachine: string; changes: string;
  status: 'starting' | 'live' | 'failed' | 'stopped'; error: string; publicUrl: string; link: string; log: string; port: number; gatewayPort: number;
  createdAt: string; updatedAt: string; expiresAt: string;
  /** The step of its build it is on — or, failed, the one it failed at ('' = from before steps were recorded). */
  stage: PreviewStage | ''; stageAt: string;
  /** The testers who opened it by their own link, the most recently seen first. */
  testing: PreviewTester[];
  /** The standing app ("Use the app"): the main branch as it is today, rebuilt when a feature lands. */
  standing?: boolean;
}
export type PreviewStage = 'code' | 'install' | 'seed' | 'start' | 'address' | 'live';
export interface PreviewTester { testerId: string; name: string; firstSeen: string; lastSeen: string; active: boolean }

export interface BuildSettings {
  baseVersion: string;
  desktop: { enabled: boolean; appDir: string; mac: '' | 'apple-silicon' | 'universal'; windows: boolean; signingKeyPath: string; updaterPubkey: string; appleIdentity: string };
  android: { enabled: boolean; command: string; dir: string; packageId: string };
  ios: { enabled: boolean; command: string; dir: string; apiKeyId: string; apiIssuer: string; testflightLink: string };
  sims: { ios: boolean; iosCommand: string; iosDir: string; iosDevice: string; android: boolean; androidAvd: string; maxSessions: number };
}
export type BuildPatch = { baseVersion?: string } & { [K in Exclude<keyof BuildSettings, 'baseVersion'>]?: Partial<BuildSettings[K]> };
export interface TargetRunView { target: 'mac' | 'windows' | 'android' | 'ios' | 'ios-sim'; status: 'queued' | 'building' | 'done' | 'failed'; error: string; log: string; startedAt: string; finishedAt: string }
export interface ReleaseView {
  id: string; seq: number; version: string; featureName: string; featureGoalId: string; branch: string; commitSha: string; notes: string;
  status: 'queued' | 'building' | 'ready' | 'failed'; error: string; createdAt: string; updatedAt: string;
  files: { platform: string; role: 'update' | 'installer' | 'simulator' | 'testflight'; name: string; bytes: number }[];
  targets: TargetRunView[];
}
export interface PhoneSessionView {
  id: string; testerId: string; releaseId: string; platform: 'ios' | 'android'; deviceName: string;
  status: 'starting' | 'live' | 'ended' | 'failed'; error: string; lastSeen: string; createdAt: string; endedAt: string | null;
}
export interface BuildTools { ios: { ok: boolean; input: 'axe' | 'idb' | ''; why: string }; android: { ok: boolean; avds: string[]; why: string } }

export interface TesterView {
  enabled: boolean; base: string; tunnel: TunnelStatus;
  project?: { projectId: string; key: string; origins: string[]; appUrl: string; plannerAgentId: string; revokedAt: string | null; recipe: PreviewRecipe; builds?: BuildSettings; standing?: boolean };
  previews?: PreviewView[]; hubCode?: string;
  /** What the project's repo holds ('' = at its root, null = no such app); null = no repo on this Mac. */
  detected?: { tauriDir: string | null; androidDir: string | null; iosDir: string | null; version: string } | null;
  /** This Mac is not the hub: where its finished features are sent. */
  hubLink?: { hubUrl: string; createdAt: string } | null;
  snippet?: string; planner?: string;
  testers?: { id: string; name: string; link: string; revokedAt: string | null; items: number; createdAt: string }[];
  groups?: TesterGroupView[];
  items?: TesterItem[];
  rounds?: TesterRoundView[];
  epicTests?: EpicTestView[];
  epicHolds?: EpicHoldView[];
}

export const testerApi = {
  view: (projectId: string) => request<TesterView>(`/projects/${projectId}`),
  enable: (projectId: string) => request<TesterView>(`/projects/${projectId}/enable`, post()),
  update: (projectId: string, patch: { origins?: string[]; appUrl?: string; plannerAgentId?: string; recipe?: Partial<PreviewRecipe>; builds?: BuildPatch; standing?: boolean }) =>
    request<TesterView>(`/projects/${projectId}`, { method: 'PUT', body: JSON.stringify(patch) }),
  revokeKey: (projectId: string) => request<TesterView>(`/projects/${projectId}/revoke-key`, post()),
  addTester: (projectId: string, name: string) => request<TesterView>(`/projects/${projectId}/testers`, post({ name })),
  revokeTester: (id: string) => request<TesterView>(`/testers/${id}/revoke`, post()),
  message: (feedbackId: string, text: string) => request<TesterView>(`/feedback/${feedbackId}/messages`, post({ text })),
  retry: (feedbackId: string) => request<TesterView>(`/feedback/${feedbackId}/retry`, post()),
  regroup: (feedbackId: string, groupId: string | null) => request<TesterView>(`/feedback/${feedbackId}/regroup`, post({ groupId })),
  plan: (groupId: string, kind?: 'bug' | 'change') => request<TesterView>(`/groups/${groupId}/plan`, post(kind ? { kind } : {})),
  close: (groupId: string, how: 'wont_fix' | 'closed' | 'open' | 'learning', note: string) => request<TesterView>(`/groups/${groupId}/close`, post({ how, note })),
  screenshotUrl: (feedbackId: string) => `${BASE}/feedback/${feedbackId}/screenshot`,
  saveBrief: (goalId: string, brief: BriefInput) => request<TesterBrief>(`/briefs/${goalId}`, { method: 'PUT', body: JSON.stringify(brief) }),
  rewriteBrief: (goalId: string) => request<TesterBrief>(`/briefs/${goalId}/rewrite`, post()),
  sendEpic: (epicId: string) => request<unknown>(`/epics/${epicId}/send`, post()),
  tunnel: () => request<TunnelStatus>('/tunnel'),
  startPreview: (projectId: string, branch: string, featureName: string) => request<PreviewView>(`/projects/${projectId}/previews`, post({ branch, featureName })),
  stopPreview: (id: string) => request<PreviewView>(`/previews/${id}/stop`, post()),
  restartPreview: (id: string, fresh: boolean) => request<PreviewView>(`/previews/${id}/restart`, post({ fresh })),
  linkHub: (projectId: string, code: string) => request<unknown>(`/projects/${projectId}/hub`, { method: 'PUT', body: JSON.stringify({ code }) }),
  unlinkHub: (projectId: string) => request<unknown>(`/projects/${projectId}/hub`, { method: 'DELETE' }),
  enableTunnel: (body: { mode: 'quick' | 'named'; tunnelName?: string; hostname?: string; previewDomain?: string }) => request<TunnelStatus>('/tunnel/enable', post(body)),
  disableTunnel: () => request<TunnelStatus>('/tunnel/disable', post()),
  releases: (projectId: string) => request<ReleaseView[]>(`/projects/${projectId}/releases`),
  buildNow: (projectId: string, branch: string) => request<ReleaseView>(`/projects/${projectId}/releases`, post({ branch })),
  phones: (projectId: string) => request<PhoneSessionView[]>(`/projects/${projectId}/phones`),
  endPhone: (id: string) => request<PhoneSessionView>(`/phones/${id}/end`, post()),
  buildTools: () => request<BuildTools>('/build-tools'),
  rotateToken: () => request<{ token: string; tokenFile: boolean; note: string }>('/fleet-token/rotate', post({ confirm: true })),
};
