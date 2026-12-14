/**
 * TEST BUILDS FOR A REMOTE TESTER, and the delivery profile they are cut from — the calls behind
 * components/checks/DeliveryProfile.tsx and TestBuilds.tsx (server: routes/test-builds.ts).
 *
 * Every response is normalised: a build from an older server, or a half-written one, renders as
 * "nothing there" instead of throwing in the list.
 */
import { sideRequest, arr, num, str } from './projectChecksApi';

const BASE = '/api/test-builds';
const id = (s: string) => encodeURIComponent(s);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });
const put = (body: unknown): RequestInit => ({ method: 'PUT', body: JSON.stringify(body) });

// ── the delivery profile ─────────────────────────────────────────────────────────

export interface RunProfile { repoPath: string; startCommand: string; readinessUrl: string; readinessTimeoutMs: number; stop: 'command' | 'leave'; stopCommand: string }
export interface BuildTarget { name: string; repoPath: string; command: string; artifact: string; timeoutMs?: number }
export type Channel =
  | { kind: 'none' }
  | { kind: 'url'; url: string }
  | { kind: 'artifact'; folder: string }
  /** Testers have the app installed; it fetches a published build from `baseUrl` (server: lib/payload-channel.ts). */
  | { kind: 'payload'; folder: string; baseUrl: string; publishCommand: string };
export interface SmokeItem { id: string; text: string }
export interface DeliveryProfile { run: RunProfile | null; build: BuildTarget[]; channel: Channel; smoke: SmokeItem[] }
export interface DeliveryProfilePatch { run?: Partial<RunProfile> | null; build?: BuildTarget[]; channel?: Channel; smoke?: SmokeItem[] }

function channelOf(raw: unknown): Channel {
  const ch = obj(raw);
  if (ch.kind === 'url') return { kind: 'url', url: str(ch.url) };
  if (ch.kind === 'artifact') return { kind: 'artifact', folder: str(ch.folder) };
  if (ch.kind === 'payload') return { kind: 'payload', folder: str(ch.folder), baseUrl: str(ch.baseUrl), publishCommand: str(ch.publishCommand) };
  return { kind: 'none' };
}

function profileOf(raw: unknown): DeliveryProfile {
  const p = obj(raw);
  const run = p.run ? obj(p.run) : null;
  return {
    run: run && str(run.startCommand) ? {
      repoPath: str(run.repoPath), startCommand: str(run.startCommand), readinessUrl: str(run.readinessUrl), readinessTimeoutMs: num(run.readinessTimeoutMs),
      stop: run.stop === 'command' ? 'command' : 'leave', stopCommand: str(run.stopCommand),
    } : null,
    build: arr<Record<string, unknown>>(p.build).map((t) => ({ name: str(t.name), repoPath: str(t.repoPath), command: str(t.command), artifact: str(t.artifact), timeoutMs: num(t.timeoutMs) || undefined })),
    channel: channelOf(p.channel),
    smoke: arr<Record<string, unknown>>(p.smoke).map((s) => ({ id: str(s.id), text: str(s.text) })),
  };
}

// ── a test build ─────────────────────────────────────────────────────────────────

export const BUILD_STATUSES = ['draft', 'ready', 'sent', 'passed', 'failed'] as const;
export type BuildStatus = (typeof BUILD_STATUSES)[number];
export type BuildWork = '' | 'checking' | 'building';
export type OwnerVerdict = 'sent' | 'passed' | 'failed';

/** What the owner reads — never the stored word. */
export const BUILD_STATUS_LABEL: Record<BuildStatus, string> = {
  draft: 'Not ready', ready: 'Ready to send', sent: 'With the tester', passed: 'Passed by the tester', failed: 'Failed by the tester',
};
export const WORK_LABEL: Record<Exclude<BuildWork, ''>, string> = { checking: 'Running the checks', building: 'Building' };

export interface SheetItem { id: string; kind: string; goalId: string; text: string; expect: string }
export interface SheetFeature { goalId: string; title: string; kind: string; changelog: string }
export interface BuildVerdict { status: 'green' | 'red'; passed: number; failed: number; reused: number }
export interface TargetResult { name: string; repoPath: string; status: 'built' | 'reused' | 'failed'; durationMs: number; artifacts: string[]; delivered: string[]; output: string }
export interface StoredResults { tester: string; overall: '' | 'pass' | 'fail'; notes: string; counts: { pass: number; fail: number; skip: number }; at: string }
export interface TestBuild {
  id: string; number: number; release: string; commit: string;
  status: BuildStatus; work: BuildWork; error: string;
  features: SheetFeature[]; verdict: BuildVerdict | null; targets: TargetResult[];
  url: string; items: SheetItem[]; hasSheet: boolean; results: StoredResults | null; ownerNote: string; createdAt: string;
  /** When it last went out on the payload channel ('' = never). */
  publishedAt: string;
}
/** One publish to the payload channel — the last one that went out is what testers' apps fetch. */
export interface Publication { id: string; buildId: string; number: number; label: string; at: string; ok: boolean; error: string; manifestUrl: string }
export interface ChannelState { channel: Channel; current: Publication | null; history: Publication[] }
export type FailureStatus = 'open' | 'fixing' | 'dismissed';
export interface TesterFailure { id: string; goalId: string; pilotId: string; itemId: string; text: string; note: string; tester: string; status: FailureStatus }
export interface RunningBuild { buildId: string; work: BuildWork }

function buildOf(raw: unknown): TestBuild {
  const b = obj(raw);
  const v = b.verdict ? obj(b.verdict) : null;
  const r = b.results ? obj(b.results) : null;
  const status = (BUILD_STATUSES as readonly string[]).includes(str(b.status)) ? (b.status as BuildStatus) : 'draft';
  return {
    id: str(b.id), number: num(b.number), release: str(b.release), commit: str(b.commit),
    status, work: b.work === 'checking' || b.work === 'building' ? b.work : '', error: str(b.error),
    features: arr<Record<string, unknown>>(b.features).map((f) => ({ goalId: str(f.goalId), title: str(f.title), kind: str(f.kind), changelog: str(f.changelog) })),
    verdict: v ? { status: v.status === 'green' ? 'green' : 'red', passed: num(v.passed), failed: num(v.failed), reused: num(v.reused) } : null,
    targets: arr<Record<string, unknown>>(b.targets).map((t) => ({
      name: str(t.name), repoPath: str(t.repoPath), status: t.status === 'built' || t.status === 'reused' ? t.status : 'failed', durationMs: num(t.durationMs),
      artifacts: arr<string>(t.artifacts), delivered: arr<string>(t.delivered), output: str(t.output),
    })),
    url: str(b.url),
    items: arr<Record<string, unknown>>(b.items).map((i) => ({ id: str(i.id), kind: str(i.kind), goalId: str(i.goalId), text: str(i.text), expect: str(i.expect) })),
    hasSheet: !!str(b.sheetPath),
    results: r ? {
      tester: str(r.tester), overall: r.overall === 'pass' || r.overall === 'fail' ? r.overall : '', notes: str(r.notes),
      counts: { pass: num(obj(r.counts).pass), fail: num(obj(r.counts).fail), skip: num(obj(r.counts).skip) }, at: str(r.at),
    } : null,
    ownerNote: str(b.ownerNote), createdAt: str(b.createdAt), publishedAt: str(b.publishedAt),
  };
}
const publicationOf = (raw: unknown): Publication => {
  const p = obj(raw);
  return { id: str(p.id), buildId: str(p.buildId), number: num(p.number), label: str(p.label), at: str(p.at), ok: p.ok === true, error: str(p.error), manifestUrl: str(p.manifestUrl) };
};
const failureOf = (raw: unknown): TesterFailure => {
  const f = obj(raw);
  return {
    id: str(f.id), goalId: str(f.goalId), pilotId: str(f.pilotId), itemId: str(f.itemId), text: str(f.text), note: str(f.note), tester: str(f.tester),
    status: f.status === 'fixing' || f.status === 'dismissed' ? f.status : 'open',
  };
};
const failuresOf = (raw: unknown): TesterFailure[] => arr<unknown>(raw).map(failureOf).filter((f) => f.id);
const started = (raw: unknown) => ({ build: buildOf(obj(raw).build), existing: obj(raw).existing === true });

export const testBuildsApi = {
  getProfile: (projectId: string) => sideRequest<unknown>(`${BASE}/projects/${id(projectId)}/profile`)
    .then((r) => ({ profile: profileOf(obj(r).profile), repos: arr<string>(obj(r).repos) })),
  saveProfile: (projectId: string, patch: DeliveryProfilePatch) => sideRequest<unknown>(`${BASE}/projects/${id(projectId)}/profile`, put(patch))
    .then((r) => profileOf(obj(r).profile)),

  list: (projectId: string) => sideRequest<unknown>(`${BASE}/projects/${id(projectId)}`).then((r) => {
    const run = obj(r).running ? obj(obj(r).running) : null;
    return {
      builds: arr<unknown>(obj(r).builds).map(buildOf).filter((b) => b.id),
      running: run && str(run.buildId) ? { buildId: str(run.buildId), work: (run.work === 'building' ? 'building' : 'checking') as BuildWork } : null,
    };
  }),
  /** Checks, then the build targets, then the sheet. `existing`: nothing changed since that build — it was not cut again. */
  cut: (projectId: string, opts: { force: boolean; release?: string }) => sideRequest<unknown>(`${BASE}/projects/${id(projectId)}/cut`, post(opts)).then(started),
  /** The checks only — nothing is built, nothing is sent. */
  qaOnly: (projectId: string, opts: { force: boolean }) => sideRequest<unknown>(`${BASE}/projects/${id(projectId)}/qa`, post(opts)).then(started),

  /** Where builds go, and — for the payload channel — which build testers' apps fetch now. */
  channel: (projectId: string): Promise<ChannelState> => sideRequest<unknown>(`${BASE}/projects/${id(projectId)}/channel`).then((r) => ({
    channel: channelOf(obj(r).channel),
    current: obj(r).current ? publicationOf(obj(r).current) : null,
    history: arr<unknown>(obj(r).history).map(publicationOf).filter((p) => p.id),
  })),
  /** Make this build the one installed apps fetch. Refused (409) or failed in the owner's upload (502): the error says which. */
  publish: (buildId: string) => sideRequest<unknown>(`${BASE}/${id(buildId)}/publish`, post({})).then((r) => ({
    build: buildOf(obj(r).build), files: arr<unknown>(obj(obj(r).manifest).files).length, steps: arr<string>(obj(r).steps),
  })),

  get: (buildId: string) => sideRequest<unknown>(`${BASE}/${id(buildId)}`).then((r) => ({ build: buildOf(obj(r).build), failures: failuresOf(obj(r).failures) })),
  update: (buildId: string, patch: { release?: string; url?: string; note?: string }) => sideRequest<unknown>(`${BASE}/${id(buildId)}`, put(patch)).then((r) => buildOf(obj(r).build)),
  /** An item with a known id keeps what it is and takes the new wording; one without is the owner's own step. */
  saveItems: (buildId: string, items: { id: string; text: string; expect: string }[]) => sideRequest<unknown>(`${BASE}/${id(buildId)}/items`, put({ items })).then((r) => buildOf(obj(r).build)),
  /** The page the tester opens — served as HTML, so it is a link, not a call. */
  sheetUrl: (buildId: string) => `${BASE}/${id(buildId)}/sheet`,
  recordVerdict: (buildId: string, status: OwnerVerdict) => sideRequest<unknown>(`${BASE}/${id(buildId)}/verdict`, post({ status })).then((r) => buildOf(obj(r).build)),
  submitResults: (buildId: string, block: string) => sideRequest<unknown>(`${BASE}/${id(buildId)}/results`, post({ block })).then((r) => ({
    build: buildOf(obj(r).build), accepted: num(obj(r).accepted), ignored: arr<string>(obj(r).ignored), dropped: num(obj(r).dropped), failures: failuresOf(obj(r).failures),
  })),
  openFixStage: (buildId: string, failureIds: string[], pilotId?: string) =>
    sideRequest<unknown>(`${BASE}/${id(buildId)}/fix-stage`, post(pilotId ? { failureIds, pilotId } : { failureIds })).then((r) => ({ pilotId: str(obj(r).pilotId), failures: failuresOf(obj(r).failures) })),
  dismissFailure: (buildId: string, failureId: string) => sideRequest<unknown>(`${BASE}/${id(buildId)}/failures/${id(failureId)}/dismiss`, post({})).then((r) => failureOf(obj(r).failure)),
};
