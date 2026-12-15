/**
 * CLASSIFY AND GROUP — one cartridge request per tester item (design §5).
 *
 * The triage engine is NOT reused as a pipeline (it fixes code straight to a PR and makes no plan);
 * only its idea is: the item is fenced as untrusted data, and the cartridge answers with a fixed
 * set of fields — bug / change / question / noise, the open group it duplicates (if any), the
 * feature it is about, a title, a summary and a size. Anything else is refused.
 *
 * Delivery follows lib/triage/dispatch.ts: a busy cartridge is not typed into (the request waits,
 * `queued`), one request is in flight per cartridge, and a request fails when the cartridge's turn
 * ended without submitting. A failed item is a Needs-you item with a retry.
 */
import { randomUUID } from 'crypto';
import db from '../../db.js';
import { sendCommandToAgent } from '../send-command.js';
import { noChannel } from '../delivery.js';
import { isCartridgeBusy } from '../queue-runner.js';
import { cartridgeExists } from '../cartridge-exists.js';
import { PLANNER_SILENT_MS, TURN_END_ENGINES } from '../goal-pilot-runner.js';
import { AUTH_CURL_HEADER, getServerBaseUrl } from '../server-url.js';
import { TesterError, nowIso, getFeedback, setFeedback, type Classification, type Feedback } from './store.js';
import {
  openGroups, createGroup, getGroup, setGroup, mayJoin, planGroup, resolveFeature, fencedFeedback, plannerFor, type TesterGroup,
} from './groups.js';
import { answersForPrompt, briefRequestFailed, groupReach } from './briefs.js';

export const KINDS = ['bug', 'change', 'question', 'noise'] as const;
export const SIZES = ['small', 'medium', 'large'] as const;
export const CAUSES = ['defect', 'usage', 'unclear'] as const;
export const RESULT_FIELDS = ['kind', 'title', 'summary', 'duplicateOf', 'sourceFeature', 'size', 'reason', 'cause', 'causeReason'] as const;

export interface TesterRequest {
  id: string; feedbackId: string; agentId: string; status: 'pending' | 'ready' | 'failed'; queued: boolean;
  /** classify (a feedback item) | brief (a feature's test brief, lib/tester/briefs.ts) */
  kind: 'classify' | 'brief'; goalId: string;
  prompt: string; result: Classification | null; error: string; createdAt: string; dispatchedAt: string | null; completedAt: string | null;
}

const toRequest = (r: Record<string, unknown>): TesterRequest => {
  let result: Classification | null = null; try { result = r.result ? JSON.parse(String(r.result)) : null; } catch { /* corrupt */ }
  return {
    id: String(r.id), feedbackId: String(r.feedback_id), agentId: String(r.agent_id ?? ''), status: String(r.status) as TesterRequest['status'],
    kind: r.kind === 'brief' ? 'brief' : 'classify', goalId: String(r.goal_id ?? ''),
    queued: Number(r.queued) === 1, prompt: String(r.prompt ?? ''), result, error: String(r.error ?? ''), createdAt: String(r.created_at),
    dispatchedAt: (r.dispatched_at as string | null) ?? null, completedAt: (r.completed_at as string | null) ?? null,
  };
};

export function getTesterRequest(id: string): TesterRequest | null {
  const r = db.prepare('SELECT * FROM tester_requests WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return r ? toRequest(r) : null;
}
export function requestsOfFeedback(feedbackId: string): TesterRequest[] {
  return (db.prepare('SELECT * FROM tester_requests WHERE feedback_id = ? ORDER BY created_at, rowid').all(feedbackId) as Record<string, unknown>[]).map(toRequest);
}

// ── the prompt ───────────────────────────────────────────────────────────────────────────

export function classifyPrompt(requestId: string, f: Feedback, ctx: { groups: TesterGroup[]; features: { id: string; name: string }[] }): string {
  const base = getServerBaseUrl();
  const feature = resolveFeature(f.projectId, f.feature);
  const others = feature ? answersForPrompt(feature) : '';
  return [
    `[NeonCore tester feedback · classify request ${requestId}]`,
    'A tester sent this feedback from inside the app. Classify it. Change NO code and run nothing that changes the repository —',
    'you may read the code to judge it.',
    '',
    fencedFeedback([f]),
    f.screenshot ? `A screenshot came with it: ${base}/api/tester/feedback/${f.id}/screenshot (send the fleet token).` : '',
    '',
    'Decide:',
    '1. kind — "bug" (the app does something wrong), "change" (works as built, but they want it different or want something new),',
    '   "question" (they ask how something works), or "noise" (nothing to act on: a test message, empty, abusive, or not about this app).',
    '2. duplicateOf — the id of an OPEN group below that is the SAME problem, only if it is clearly the same. When unsure, leave it out:',
    ...(ctx.groups.length ? ctx.groups.map((g) => `   ${g.id} [${g.kind}] ${g.title}`) : ['   (no open groups)']),
    '3. sourceFeature — the id of the feature below that the feedback is about, if one is (leave it out when none fits):',
    ...(ctx.features.length ? ctx.features.slice(0, 60).map((x) => `   ${x.id} ${x.name}`) : ['   (no features)']),
    '4. title — a short name for the work, as a feature title (e.g. "Gallery: Oldest first sorts newest first").',
    '5. summary — one or two plain sentences: what is wrong or wanted.',
    '6. size — "small" unless the fix is clearly bigger: "medium" or "large".',
    '7. reason — one plain sentence for your verdict.',
    '8. cause — WHY this tester hit it: "defect" (the app is wrong — anyone would hit it), "usage" (the app works; this tester',
    '   used it differently or did not find how — a learning curve, or a wording/design that misleads), or "unclear".',
    '   causeReason — one plain sentence. Use what the other testers said below: if others did the same thing fine, it leans "usage".',
    ...(others ? ['', 'What the other testers said about this feature:', others] : ['', '(No other tester has answered this feature\'s test questions yet.)']),
    '',
    `Submit with the neoncore_submit_tester_feedback tool: requestId "${requestId}", result {kind, title, summary, duplicateOf?, sourceFeature?, size, reason, cause, causeReason}.`,
    `Only these fields are accepted: ${RESULT_FIELDS.join(', ')} — anything else is refused.`,
    `Without the tool: curl -s -X POST ${base}/api/tester/requests/${requestId}/submit ${AUTH_CURL_HEADER} -H 'Content-Type: application/json' -d '{"result": …}'`,
  ].filter((l) => l !== null).join('\n');
}

// ── the submission ───────────────────────────────────────────────────────────────────────

const str = (v: unknown, n = 400) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

/** Coerce a submission into a classification; refuses unknown fields and unknown kinds. */
export function normaliseClassification(raw: unknown, ctx: { groupIds: ReadonlySet<string>; featureIds: ReadonlySet<string> }): { value: Classification | null; notes: string[]; error: string } {
  const notes: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { value: null, notes, error: 'the result must be an object' };
  const r = raw as Record<string, unknown>;
  const extra = Object.keys(r).filter((k) => !(RESULT_FIELDS as readonly string[]).includes(k));
  if (extra.length) return { value: null, notes, error: `fields not accepted here: ${extra.join(', ')}` };
  const kind = str(r.kind).toLowerCase();
  if (!(KINDS as readonly string[]).includes(kind)) return { value: null, notes, error: `kind must be one of ${KINDS.join(', ')}` };
  const title = str(r.title, 120);
  if (!title && kind !== 'noise') return { value: null, notes, error: 'a title is required' };
  let duplicateOf = str(r.duplicateOf, 64);
  if (duplicateOf && !ctx.groupIds.has(duplicateOf)) { notes.push(`duplicateOf ${duplicateOf} is not an open group — ignored`); duplicateOf = ''; }
  let sourceFeature = str(r.sourceFeature, 64);
  if (sourceFeature && !ctx.featureIds.has(sourceFeature)) { notes.push(`sourceFeature ${sourceFeature} is not a feature of this project — ignored`); sourceFeature = ''; }
  let size = str(r.size).toLowerCase();
  if (!(SIZES as readonly string[]).includes(size)) { if (size) notes.push(`size "${size}" is not small/medium/large — small`); size = 'small'; }
  let cause = str(r.cause).toLowerCase();
  if (!(CAUSES as readonly string[]).includes(cause)) { if (cause) notes.push(`cause "${cause}" is not defect/usage/unclear — unclear`); cause = 'unclear'; }
  return {
    value: { kind: kind as Classification['kind'], title: title || 'Not actionable', summary: str(r.summary, 600), duplicateOf, sourceFeature, size: size as Classification['size'], reason: str(r.reason, 600),
      cause: cause as NonNullable<Classification['cause']>, causeReason: str(r.causeReason, 600) },
    notes, error: '',
  };
}

function contextFor(projectId: string) {
  const groups = openGroups(projectId);
  const features = db.prepare('SELECT id, name FROM goals WHERE project_id = ? ORDER BY updated_at DESC').all(projectId) as { id: string; name: string }[];
  return { groups, features };
}

/**
 * Apply a verdict to its item: join a group (same feature + named duplicate), or start one. A new
 * bug / change group is planned at once; a question waits for the owner's answer; noise is closed
 * as won't fix (the owner can reopen it).
 */
export function applyClassification(feedbackId: string, cls: Classification): { groupId: string; joined: boolean; planError: string | null } {
  const f = getFeedback(feedbackId);
  if (!f) throw new TesterError('feedback not found', 404);
  const itemFeature = resolveFeature(f.projectId, f.feature) || cls.sourceFeature;
  const target = cls.duplicateOf ? getGroup(cls.duplicateOf) : null;
  if (cls.kind !== 'noise' && mayJoin(target, itemFeature)) {
    setFeedback(f.id, { classification: cls, groupId: target.id, state: 'grouped', error: '' });
    if (cls.cause === 'defect' && target.cause !== 'defect') setGroup(target.id, { cause: 'defect', causeReason: cls.causeReason ?? '' });
    // A TREND: a second tester hit the same thing. One tester's usage issue waited for the owner; now it is planned.
    let planError: string | null = null;
    const g = getGroup(target.id)!;
    if ((g.kind === 'bug' || g.kind === 'change') && !g.pilotId && groupReach(g.id).spread === 'several') {
      try { planError = planGroup(g.id).error; } catch (err) { planError = err instanceof Error ? err.message : String(err); }
    }
    return { groupId: target.id, joined: true, planError };
  }
  const g = createGroup({
    projectId: f.projectId, title: cls.title, kind: cls.kind, sourceFeature: itemFeature,
    cause: cls.kind === 'noise' ? '' : cls.cause ?? '', causeReason: cls.causeReason ?? '',
    ...(cls.kind === 'noise' ? { status: 'wont_fix' as const, note: 'Nothing to change here.' } : {}),
  });
  setFeedback(f.id, { classification: cls, groupId: g.id, state: 'grouped', error: '', ...(cls.kind === 'noise' ? { closedAt: nowIso() } : {}) });
  let planError: string | null = null;
  // One tester, and it looks like how it was used (others did it fine): it waits for the owner — help them,
  // or plan a fix anyway. A second tester hitting it makes it a trend, planned then (above).
  if ((cls.kind === 'bug' || cls.kind === 'change') && cls.cause !== 'usage') {
    try { planError = planGroup(g.id).error; } catch (err) { planError = err instanceof Error ? err.message : String(err); }
    if (planError) console.warn(`[tester] plan for "${g.title}" did not start: ${planError}`);
  }
  return { groupId: g.id, joined: false, planError };
}

export function submitClassification(requestId: string, raw: unknown): { feedbackId: string; groupId: string; joined: boolean; notes: string[]; planError: string | null } {
  const req = getTesterRequest(requestId);
  if (!req || req.kind !== 'classify') throw new TesterError('request not found', 404);
  if (req.status !== 'pending') throw new TesterError(`this request is ${req.status} — it takes no answer now`, 409);
  const f = getFeedback(req.feedbackId);
  if (!f) throw new TesterError('feedback not found', 404);
  const ctx = contextFor(f.projectId);
  const out = normaliseClassification(raw, { groupIds: new Set(ctx.groups.map((g) => g.id)), featureIds: new Set(ctx.features.map((x) => x.id)) });
  if (!out.value) throw new TesterError(`submission rejected: ${out.error}`, 422);
  db.prepare(`UPDATE tester_requests SET status = 'ready', result = ?, completed_at = ? WHERE id = ?`).run(JSON.stringify(out.value), nowIso(), req.id);
  const applied = applyClassification(f.id, out.value);
  return { feedbackId: f.id, ...applied, notes: out.notes };
}

// ── delivery ─────────────────────────────────────────────────────────────────────────────

export type TesterSender = (agentId: string, prompt: string) => { ok: true } | { ok: false; error: string };
const sendToCartridge: TesterSender = (agentId, prompt) => {
  const cmd = sendCommandToAgent(agentId, prompt, false, undefined, { standard: false });
  if (!cmd) return { ok: false, error: 'the cartridge no longer exists' };
  if (noChannel(cmd)) return { ok: false, error: 'the cartridge did not receive the request — is it connected?' };
  return { ok: true };
};
let sender: TesterSender = sendToCartridge;
export function setTesterSender(s: TesterSender | null): void { sender = s ?? sendToCartridge; }

export function failTesterRequest(id: string, error: string): void {
  const req = getTesterRequest(id);
  if (!req || req.status !== 'pending') return;
  db.prepare(`UPDATE tester_requests SET status = 'failed', error = ?, completed_at = ? WHERE id = ?`).run(error, nowIso(), id);
  if (req.kind === 'brief') briefRequestFailed(id, error);
  else setFeedback(req.feedbackId, { state: 'failed', error });
}

/** Any other request to a cartridge (a test brief): queued, delivered when the cartridge is free. */
export function queueTesterRequest(o: { kind: 'brief'; goalId: string; agentId: string; prompt: (id: string) => string }): TesterRequest {
  const id = randomUUID();
  db.prepare(`INSERT INTO tester_requests (id, feedback_id, agent_id, kind, goal_id, created_at) VALUES (?, '', ?, ?, ?, ?)`).run(id, o.agentId, o.kind, o.goalId, nowIso());
  db.prepare('UPDATE tester_requests SET prompt = ? WHERE id = ?').run(o.prompt(id), id);
  tryDeliver(id);
  return getTesterRequest(id)!;
}

/** Ask for an item's classification (a new item, or the owner's retry). */
export function requestClassification(feedbackId: string, agentOverride = ''): TesterRequest {
  const f = getFeedback(feedbackId);
  if (!f) throw new TesterError('feedback not found', 404);
  for (const r of requestsOfFeedback(f.id)) if (r.status === 'pending') failTesterRequest(r.id, 'superseded by a new request');
  const agentId = agentOverride || plannerFor(f.projectId);
  const id = randomUUID();
  db.prepare('INSERT INTO tester_requests (id, feedback_id, agent_id, created_at) VALUES (?,?,?,?)').run(id, f.id, agentId, nowIso());
  db.prepare('UPDATE tester_requests SET prompt = ? WHERE id = ?').run(classifyPrompt(id, f, contextFor(f.projectId)), id);
  setFeedback(f.id, { state: 'classifying', error: '' });
  tryDeliver(id);
  return getTesterRequest(id)!;
}

function inFlightFor(agentId: string, exceptId: string): boolean {
  return !!db.prepare(`SELECT 1 FROM tester_requests WHERE agent_id = ? AND id != ? AND status = 'pending' AND queued = 0 LIMIT 1`).get(agentId, exceptId);
}

function tryDeliver(id: string): boolean {
  const req = getTesterRequest(id);
  if (!req || req.status !== 'pending' || !req.queued) return false;
  if (!req.agentId || !cartridgeExists(req.agentId)) { failTesterRequest(id, 'this project has no cartridge to classify feedback with — start one in its repo'); return false; }
  if (isCartridgeBusy(req.agentId) || inFlightFor(req.agentId, id)) return false;
  const sent = sender(req.agentId, req.prompt);
  if (!sent.ok) { failTesterRequest(id, sent.error); return false; }
  db.prepare('UPDATE tester_requests SET dispatched_at = ?, queued = 0 WHERE id = ?').run(nowIso(), id);
  return true;
}

/** Same rule as the triage and pilot requests: its turn ENDED after delivery (or it went offline), then quiet. */
export function testerRequestWentSilent(req: TesterRequest, now = Date.now()): boolean {
  if (req.status !== 'pending' || !req.dispatchedAt) return false;
  if (now - Date.parse(req.dispatchedAt) < PLANNER_SILENT_MS) return false;
  const agent = db.prepare('SELECT status, agent_type, turn_ended_at FROM agents WHERE id = ?').get(req.agentId) as
    { status?: string; agent_type?: string; turn_ended_at?: string } | undefined;
  if (agent?.status === 'working' || agent?.status === 'waiting' || agent?.status === 'background') return false;
  if (agent && agent.status !== 'offline' && TURN_END_ENGINES.has(agent.agent_type || 'claude')) {
    const ended = Date.parse(agent.turn_ended_at || '');
    if (!(ended >= Date.parse(req.dispatchedAt))) return false;
  }
  const last = (db.prepare('SELECT MAX(timestamp) AS t FROM activity WHERE agent_id = ?').get(req.agentId) as { t?: string | null }).t;
  if (last && now - Date.parse(last) < PLANNER_SILENT_MS) return false;
  return true;
}

/** One pass: new items get a request; queued requests go when they may; silent ones fail. */
export function sweepTesterRequests(now = Date.now()): void {
  const fresh = db.prepare(`SELECT f.id FROM tester_feedback f JOIN tester_projects p ON p.project_id = f.project_id WHERE f.state = 'received'`).all() as { id: string }[];
  for (const r of fresh) { try { requestClassification(r.id); } catch (err) { console.warn('[tester] classify:', err instanceof Error ? err.message : err); } }
  const pending = (db.prepare(`SELECT * FROM tester_requests WHERE status = 'pending' ORDER BY created_at`).all() as Record<string, unknown>[]).map(toRequest);
  for (const req of pending) {
    if (req.queued) { tryDeliver(req.id); continue; }
    if (testerRequestWentSilent(req, now)) failTesterRequest(req.id, 'the cartridge finished without classifying it');
    else if (req.dispatchedAt && now - Date.parse(req.dispatchedAt) > 30 * 60_000) failTesterRequest(req.id, 'no answer within 30 minutes');
  }
}
