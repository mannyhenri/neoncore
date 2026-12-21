/**
 * THE VERIFICATION LEDGER — per feature, one row per acceptance criterion: how it is verified, who
 * ran it (the server, an agent, a person), when, on which code, whether it ran or was reused, and
 * the output on demand.
 *
 * ── THE ONE RULE ────────────────────────────────────────────────────────────────────────
 * Only what NeonCore's server executed itself is ever `passed` or `failed`. Everything else — an
 * agent's Work Standard `verify:` line, a run report's "12/12 tests", a reviewer's verdict, a
 * person's confirmation, a tester's result — is `claimed`. The server never executes `verify:`
 * text, so it can never be more than a claim. `serverEntry` is the ONLY constructor that can emit
 * passed/failed, and it requires evidence the server holds: a `check_results` row
 * (lib/check-results.ts) or a result stored on the contract by the acceptance runner. `claimEntry`
 * hardcodes `claimed`. test/verification-ledger.test.ts drives every source below and holds this.
 *
 * ── THE SET OF SOURCES ──────────────────────────────────────────────────────────────────
 * Server-run (SERVER_SOURCES, 9): the 8 CHECK_SITES, plus `contract-record` — a baseline or
 * verification result the contract still holds whose `check_results` row is gone (that table is a
 * 90-day working record) or predates it.
 * Claims (CLAIM_SOURCES, 6): checklist-review (agent) · checklist-confirmation (human) ·
 * step-report (agent: `verify:` on a workflow step of a stage's run) · task-report (agent:
 * `verify:` on a task of the feature) · run-report (agent: tests passed/total in a run's report) ·
 * tester-report (human: an item of a test build's sheet the tester failed or passed).
 * Not recorded anywhere, so not in the ledger (UNRECORDED_CLAIM_SOURCES, 1): the Stop hook's
 * completion block — the completion check reads it and keeps only "cleared".
 */
import db from '../db.js';
import {
  getContract, type AcceptanceContract, type CheckResult, type ContractStatus, type Criterion, type VerifyMethod,
} from './acceptance-contract.js';
import { CHECK_SITES, checksOfPilot, checkOutput, type CheckDetail, type CheckSite } from './check-results.js';
import { parseCompletionBlock } from './work-standard.js';
import './tester-failures.js'; // creates tester_failures — read below, written by lib/test-builds.ts

export const SERVER_SOURCES = [...CHECK_SITES, 'contract-record'] as const;
export const CLAIM_SOURCES = ['checklist-review', 'checklist-confirmation', 'step-report', 'task-report', 'run-report', 'tester-report'] as const;
export const UNRECORDED_CLAIM_SOURCES = ['stop-report'] as const;
export type ServerSource = typeof SERVER_SOURCES[number];
export type ClaimSource = typeof CLAIM_SOURCES[number];
export type LedgerSource = ServerSource | ClaimSource;
export type LedgerWho = 'server' | 'agent' | 'human';
export type LedgerStatus = 'passed' | 'failed' | 'claimed';

/** The sites whose result decides a criterion: the checks of the work itself. The baseline ran BEFORE any work. */
const DECIDING: ReadonlySet<string> = new Set<LedgerSource>(['stage', 'retest', 'epic', 'contract-record']);

export type LedgerEvidence =
  | { kind: 'check'; id: string }
  | { kind: 'contract-record'; where: 'baseline' | 'verification'; verificationId: string; criterionId: string };

export interface LedgerEntry {
  id: string;
  source: LedgerSource;
  who: LedgerWho;
  /** passed | failed only for what the server ran; everything else is `claimed`. */
  status: LedgerStatus;
  /** What a claim says, in its own words ('' for a server entry). */
  claim: string;
  /** Who made a claim (a cartridge, a reviewer, a tester), or the machine a check ran on. */
  by: string;
  /** Where in the pipeline: "stage 2 (Build)", "baseline", a step or task name. */
  context: string;
  at: string;
  criterionId: string;
  command: string;
  repoPath: string;
  machine: string;
  /** The code it ran on ('' = none could be taken, or not a server entry). */
  fingerprint: string;
  head: string;
  outcome: 'ran' | 'reused' | null;
  /** When the run a reused result stands on happened. */
  reusedFromAt: string;
  durationMs: number | null;
  savedMs: number | null;
  exitCode: number | null;
  timedOut: boolean;
  /** Output (or a claim's full text) can be fetched: `ledgerOutput(pilotId, entry.id)`. */
  hasOutput: boolean;
  evidence: LedgerEvidence | null;
}

export interface LedgerRow {
  criterionId: string;
  text: string;
  expect: string;
  method: VerifyMethod;
  how: { command: string; files: string[] };
  /** `not-run`: no server run decides it and nobody claims anything about it. */
  status: LedgerStatus | 'not-run';
  waived: boolean;
  who: LedgerWho | null;
  claim: string;
  at: string;
  fingerprint: string;
  outcome: 'ran' | 'reused' | null;
  reusedFromAt: string;
  durationMs: number | null;
  /** The entry the row's status comes from (null when not-run). */
  entryId: string | null;
  /** Everything known about this criterion, newest first. */
  entries: LedgerEntry[];
}

export interface TestReview {
  reviewerAgentId: string; reviewerName: string; engine: string;
  /** The reviewer ran on the engine that wrote the tests — shown as "same engine". */
  sameEngine: boolean;
  verdict: string; note: string; at: string;
}

export interface Ledger {
  pilotId: string;
  goalId: string;
  contractStatus: ContractStatus | 'none';
  version: number;
  lockedAt: string | null;
  testReview: TestReview | null;
  criteria: LedgerRow[];
  /** Server checks of this feature that no single criterion owns (a suite step, a test build, a QA command). */
  featureChecks: LedgerEntry[];
  /** Claims about the feature as a whole (a step's `verify:` line, a run report's test count). */
  featureClaims: LedgerEntry[];
  summary: { total: number; passed: number; failed: number; claimed: number; notRun: number };
}

const BLANK = {
  claim: '', by: '', context: '', criterionId: '', command: '', repoPath: '', machine: '', fingerprint: '', head: '',
  outcome: null, reusedFromAt: '', durationMs: null, savedMs: null, exitCode: null, timedOut: false, hasOutput: false, evidence: null,
} satisfies Partial<LedgerEntry>;

/** The only constructor of a passed/failed entry. `passed` comes from the evidence, nothing else. */
function serverEntry(source: ServerSource, passed: boolean, evidence: LedgerEvidence, rest: Partial<LedgerEntry> & { id: string; at: string }): LedgerEntry {
  return { ...BLANK, ...rest, source, who: 'server', status: passed ? 'passed' : 'failed', claim: '', evidence };
}

/** Every entry the server did not run. Whatever it says, it is a claim. */
function claimEntry(source: ClaimSource, who: 'agent' | 'human', claim: string, rest: Partial<LedgerEntry> & { id: string; at: string }): LedgerEntry {
  return { ...BLANK, ...rest, source, who, status: 'claimed', claim: claim.slice(0, 600), evidence: null, hasOutput: claim.length > 0 };
}

const checkEntry = (c: CheckDetail, context: string): LedgerEntry => serverEntry(c.site as CheckSite, c.passed, { kind: 'check', id: c.id }, {
  id: `check:${c.id}`, at: c.at, context: context || c.site, by: c.machine, criterionId: c.criterionId, command: c.command, repoPath: c.repoPath,
  machine: c.machine, fingerprint: c.fingerprint, head: c.head, outcome: c.outcome, reusedFromAt: c.reusedFromAt, durationMs: c.durationMs,
  savedMs: c.savedMs, exitCode: c.exitCode, timedOut: c.timedOut, hasOutput: c.hasOutput,
});

interface ContractRecord { where: 'baseline' | 'verification'; verificationId: string; context: string; result: CheckResult }

function contractRecords(c: AcceptanceContract): ContractRecord[] {
  const out: ContractRecord[] = (c.baseline?.results ?? []).map((result) => ({ where: 'baseline' as const, verificationId: '', context: 'baseline (before any work)', result }));
  for (const v of c.verifications) {
    const context = v.stageId ? `stage ${v.stagePosition} (${v.stageTitle})` : v.stageTitle || 'retest';
    for (const result of v.results) out.push({ where: 'verification', verificationId: v.id, context, result });
  }
  return out;
}

const SLACK_MS = 120_000;

/**
 * The server entries of a feature: every `check_results` row, plus each contract-held result no row
 * accounts for. A contract result is stamped right after its command returns, so its row started at
 * most (duration + slack) before it.
 */
function serverEntries(pilotId: string, c: AcceptanceContract | null): LedgerEntry[] {
  const checks = checksOfPilot(pilotId);
  const context = new Map<string, string>();
  const orphans: LedgerEntry[] = [];
  for (const rec of c ? contractRecords(c) : []) {
    const r = rec.result;
    const end = Date.parse(r.at);
    const hit = checks.find((k) => !context.has(k.id) && k.criterionId === r.criterionId && k.command === r.command
      && k.passed === r.passed && (rec.where === 'baseline') === (k.site === 'baseline')
      && Date.parse(k.at) <= end + 1000 && Date.parse(k.at) >= end - (k.durationMs + SLACK_MS));
    if (hit) { context.set(hit.id, rec.context); continue; }
    orphans.push(serverEntry('contract-record', r.passed, { kind: 'contract-record', where: rec.where, verificationId: rec.verificationId, criterionId: r.criterionId }, {
      id: `contract:${rec.where === 'baseline' ? 'baseline' : rec.verificationId}:${r.criterionId}`, at: r.at, context: rec.context, by: 'NeonCore',
      criterionId: r.criterionId, command: r.command, repoPath: c!.repoPath, outcome: r.reused ? 'reused' : 'ran', reusedFromAt: r.reusedFrom ?? '',
      durationMs: r.durationMs, exitCode: r.exitCode, timedOut: r.timedOut, hasOutput: !!r.output,
    }));
  }
  return [...checks.map((k) => checkEntry(k, context.get(k.id) ?? '')), ...orphans];
}

// ── claims ───────────────────────────────────────────────────────────────────────

/** The `verify:` line the server stored with a reported result (routes/workflows.ts, routes/tasks.ts), or a NEONCORE-DONE block's. */
export function storedVerifyClaim(text: string): { scope: string; verify: string; deferred: string } | null {
  if (!text) return null;
  const idx = text.lastIndexOf('\n---\nscope:');
  if (idx !== -1) {
    const tail = text.slice(idx + 5);
    const field = (name: string) => tail.match(new RegExp(`^${name}:[ \\t]*(.*)$`, 'm'))?.[1].trim() ?? '';
    if (field('verify')) return { scope: field('scope'), verify: field('verify'), deferred: field('deferred') || 'none' };
  }
  return parseCompletionBlock(text);
}

const agentName = (id: string): string => (id ? (db.prepare('SELECT name FROM agents WHERE id = ?').get(id) as { name?: string } | undefined)?.name ?? '' : '');

function checklistClaims(c: AcceptanceContract): LedgerEntry[] {
  const out: LedgerEntry[] = [];
  const cl = c.checklist;
  if (!cl) return out;
  const by = cl.reviewerName || agentName(cl.reviewerAgentId) || 'reviewer';
  for (const v of cl.verdicts) {
    out.push(claimEntry('checklist-review', 'agent', `${v.verdict}${v.evidence ? ` — ${v.evidence}` : ''}`, {
      id: `claim:checklist-review:${v.criterionId}`, at: cl.at, by, criterionId: v.criterionId,
      context: cl.independent ? 'independent checklist review' : 'checklist review by a cartridge that did the work',
    }));
  }
  for (const [criterionId, d] of Object.entries(cl.confirmations)) {
    out.push(claimEntry('checklist-confirmation', 'human', `${d.accepted ? 'met' : 'not-met'}${d.note ? ` — ${d.note}` : ''}`, {
      id: `claim:checklist-confirmation:${criterionId}`, at: d.at, by: 'you', criterionId, context: 'your decision on the checklist',
    }));
  }
  return out;
}

interface StageRef { id: string; position: number; title: string; run_id: string }

function runClaims(pilotId: string): LedgerEntry[] {
  const out: LedgerEntry[] = [];
  const stages = db.prepare("SELECT id, position, title, run_id FROM goal_pilot_stages WHERE pilot_id = ? AND run_id != '' ORDER BY position").all(pilotId) as StageRef[];
  for (const s of stages) {
    const context = `stage ${s.position} (${s.title})`;
    const steps = db.prepare("SELECT id, name, result, dispatch_agent_id, executor_id, completed_at, started_at FROM workflow_steps WHERE workflow_id = ? AND result != ''")
      .all(s.run_id) as { id: string; name: string; result: string; dispatch_agent_id: string; executor_id: string; completed_at: string | null; started_at: string | null }[];
    for (const st of steps) {
      const block = storedVerifyClaim(st.result);
      if (!block) continue;
      out.push(claimEntry('step-report', 'agent', `verify: ${block.verify}`, {
        id: `claim:step-report:${st.id}`, at: st.completed_at ?? st.started_at ?? '', by: agentName(st.dispatch_agent_id || st.executor_id) || 'agent',
        context: `${context} · ${st.name}`,
      }));
    }
    const reports = db.prepare('SELECT id, report, created_at FROM workflow_reports WHERE workflow_id = ? ORDER BY created_at').all(s.run_id) as { id: string; report: string; created_at: string }[];
    for (const r of reports) {
      let outcome: { testsPassed?: unknown; testsTotal?: unknown } = {};
      try { outcome = (JSON.parse(r.report) as { outcome?: typeof outcome }).outcome ?? {}; } catch { /* not a structured report */ }
      const total = Number(outcome.testsTotal);
      if (!Number.isFinite(total) || total <= 0) continue;
      out.push(claimEntry('run-report', 'agent', `${Number(outcome.testsPassed) || 0}/${total} tests passing, as reported by the run`, {
        id: `claim:run-report:${r.id}`, at: r.created_at, by: 'run report', context,
      }));
    }
  }
  return out;
}

function taskClaims(goalId: string): LedgerEntry[] {
  const rows = db.prepare(`SELECT t.id, t.title, t.result, t.assigned_agent_id, t.completed_at FROM tasks t
      JOIN goal_decompositions d ON d.id = t.origin_decomposition_id
     WHERE d.goal_id = ? AND t.result != ''`).all(goalId) as { id: string; title: string; result: string; assigned_agent_id: string | null; completed_at: string | null }[];
  return rows.flatMap((t) => {
    const block = storedVerifyClaim(t.result);
    return block ? [claimEntry('task-report', 'agent', `verify: ${block.verify}`, {
      id: `claim:task-report:${t.id}`, at: t.completed_at ?? '', by: agentName(t.assigned_agent_id ?? '') || 'agent', context: `task · ${t.title}`,
    })] : [];
  });
}

function testerClaims(pilotId: string, goalId: string): LedgerEntry[] {
  const rows = db.prepare('SELECT id, build_id, criterion_id, text, note, tester, created_at FROM tester_failures WHERE pilot_id = ? ORDER BY created_at')
    .all(pilotId) as { id: string; build_id: string; criterion_id: string; text: string; note: string; tester: string; created_at: string }[];
  const failed = rows.map((t) => claimEntry('tester-report', 'human', `fail${t.note ? ` — ${t.note}` : ''}`, {
    id: `claim:tester-report:${t.id}`, at: t.created_at, by: t.tester || 'tester', criterionId: t.criterion_id, context: `test build · ${t.text}`.slice(0, 200),
  }));
  return [...failed, ...testerPasses(goalId)];
}

/**
 * What a tester marked as passing on a test build's sheet, for this feature's items. A person
 * saying it worked for them: a claim like any other — it never makes a criterion `passed`.
 */
function testerPasses(goalId: string): LedgerEntry[] {
  if (!goalId) return [];
  let builds: { id: string; items: string; results: string }[];
  try {
    builds = db.prepare(`SELECT id, items, results FROM test_builds WHERE results != 'null' ORDER BY created_at`).all() as typeof builds;
  } catch { return []; } // no test build was ever cut on this database
  const out: LedgerEntry[] = [];
  for (const b of builds) {
    let items: { id: string; goalId: string; criterionId: string; text: string }[]; let res: { tester?: string; at?: string; items?: Record<string, { result: string; note: string }> } | null;
    try { items = JSON.parse(b.items); res = JSON.parse(b.results); } catch { continue; }
    if (!res?.items || !Array.isArray(items)) continue;
    for (const it of items) {
      const r = res.items[it.id];
      if (it.goalId !== goalId || r?.result !== 'pass') continue;
      out.push(claimEntry('tester-report', 'human', `pass${r.note ? ` — ${r.note}` : ''}`, {
        id: `claim:tester-report:${b.id}:${it.id}`, at: res.at ?? '', by: res.tester || 'tester', criterionId: it.criterionId, context: `test build · ${it.text}`.slice(0, 200),
      }));
    }
  }
  return out;
}

/** The record of who reviewed the tests before they locked, when the contract carries one (Phase 2 stores it). */
export function testReviewOf(c: AcceptanceContract | null): TestReview | null {
  const raw = (c as unknown as { testReview?: Record<string, unknown> | null } | null)?.testReview;
  if (!raw || typeof raw !== 'object') return null;
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  return {
    reviewerAgentId: s(raw.reviewerAgentId), reviewerName: s(raw.reviewerName) || agentName(s(raw.reviewerAgentId)), engine: s(raw.engine) || s(raw.agentType),
    sameEngine: raw.sameEngine === true, verdict: s(raw.verdict), note: s(raw.note), at: s(raw.at),
  };
}

// ── the ledger ───────────────────────────────────────────────────────────────────

const newestFirst = (a: LedgerEntry, b: LedgerEntry) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0);
const CLAIM_RANK: Record<string, number> = { 'checklist-confirmation': 0, 'tester-report': 1, 'checklist-review': 2 };

function rowFor(cr: Criterion, c: AcceptanceContract, entries: LedgerEntry[]): LedgerRow {
  const test = c.tests.find((t) => t.criterionId === cr.id);
  const mine = entries.filter((e) => e.criterionId === cr.id).sort(newestFirst);
  // A checklist criterion is judged by reading, never by a command: nothing the server ran decides it.
  const decided = cr.verify === 'checklist' ? undefined : mine.find((e) => e.who === 'server' && DECIDING.has(e.source));
  const claims = mine.filter((e) => e.status === 'claimed').sort((a, b) => (CLAIM_RANK[a.source] ?? 9) - (CLAIM_RANK[b.source] ?? 9) || newestFirst(a, b));
  const top = decided ?? claims[0] ?? null;
  const waived = cr.verify === 'test' && (c.status === 'waived' || (!test && c.amendments.some((a) => a.kind === 'waive' && a.criterionIds.includes(cr.id))));
  return {
    criterionId: cr.id, text: cr.text, expect: cr.expect, method: cr.verify,
    how: { command: test?.command ?? cr.command ?? '', files: test?.files.map((f) => f.path) ?? [] },
    status: top ? top.status : 'not-run', waived, who: top?.who ?? null, claim: top?.claim ?? '', at: top?.at ?? '',
    fingerprint: top?.fingerprint ?? '', outcome: top?.outcome ?? null, reusedFromAt: top?.reusedFromAt ?? '', durationMs: top?.durationMs ?? null,
    entryId: top?.id ?? null, entries: mine,
  };
}

/** The ledger of one feature's pipeline, or null when there is no such pipeline. */
export function ledgerFor(pilotId: string): Ledger | null {
  const pilot = db.prepare('SELECT id, goal_id FROM goal_pilots WHERE id = ?').get(pilotId) as { id: string; goal_id: string } | undefined;
  if (!pilot) return null;
  const c = getContract(pilotId);
  const ids = new Set((c?.criteria ?? []).map((x) => x.id));
  const all = [...serverEntries(pilotId, c), ...(c ? checklistClaims(c) : []), ...runClaims(pilotId), ...taskClaims(pilot.goal_id), ...testerClaims(pilotId, pilot.goal_id)];
  const loose = all.filter((e) => !ids.has(e.criterionId)).sort(newestFirst);
  const criteria = (c?.criteria ?? []).map((cr) => rowFor(cr, c!, all));
  const count = (s: LedgerRow['status']) => criteria.filter((r) => r.status === s).length;
  return {
    pilotId, goalId: pilot.goal_id, contractStatus: c?.status ?? 'none', version: c?.version ?? 0, lockedAt: c?.lockedAt ?? null,
    testReview: testReviewOf(c), criteria,
    featureChecks: loose.filter((e) => e.who === 'server'), featureClaims: loose.filter((e) => e.who !== 'server'),
    summary: { total: criteria.length, passed: count('passed'), failed: count('failed'), claimed: count('claimed'), notRun: count('not-run') },
  };
}

export interface LedgerOutput { entryId: string; kind: 'server-output' | 'claim-text'; text: string; at: string }

/** The output behind one entry of a feature's ledger — a server run's output, or a claim's full text (never executed). */
export function ledgerOutput(pilotId: string, entryId: string): LedgerOutput | null {
  const entry = allEntries(pilotId).find((e) => e.id === entryId);
  if (!entry) return null;
  if (entry.evidence?.kind === 'check') {
    const o = checkOutput(entry.evidence.id);
    return o ? { entryId, kind: 'server-output', text: o.output, at: o.at } : null;
  }
  if (entry.evidence?.kind === 'contract-record') {
    const ev = entry.evidence;
    const rec = contractRecords(getContract(pilotId)!).find((r) => r.where === ev.where && r.verificationId === ev.verificationId && r.result.criterionId === ev.criterionId);
    return rec ? { entryId, kind: 'server-output', text: rec.result.output, at: rec.result.at } : null;
  }
  return { entryId, kind: 'claim-text', text: claimText(entry), at: entry.at };
}

function allEntries(pilotId: string): LedgerEntry[] {
  const l = ledgerFor(pilotId);
  return l ? [...l.criteria.flatMap((r) => r.entries), ...l.featureChecks, ...l.featureClaims] : [];
}

/** A claim in full: the reported block for a step or task, the entry's own text otherwise. */
function claimText(e: LedgerEntry): string {
  const key = e.id.split(':').slice(2).join(':');
  const result = e.source === 'step-report' ? (db.prepare('SELECT result FROM workflow_steps WHERE id = ?').get(key) as { result?: string } | undefined)?.result
    : e.source === 'task-report' ? (db.prepare('SELECT result FROM tasks WHERE id = ?').get(key) as { result?: string } | undefined)?.result
      : undefined;
  const block = result ? storedVerifyClaim(result) : null;
  return block ? `scope: ${block.scope}\nverify: ${block.verify}\ndeferred: ${block.deferred}` : e.claim;
}
