/**
 * THE TESTER LOOP — two routers.
 *
 * `testerPublicRouter`, mounted at /api/t — what testers and the in-app button reach, through the
 * tunnel's gateway (lib/tester/tunnel.ts) or the LAN. Exempt from fleet auth (lib/auth.ts): every
 * path carries the project key, checked here; "my items" also carries the tester's personal token.
 * CORS here is NOT the open policy of the rest of the API: only the project's registered app
 * origins (and the tunnel's own host, for the tester page) may post.
 *
 * `testerRouter`, mounted at /api/tester — the owner's side, behind fleet auth like everything else.
 */
import { Router, type Request, type Response, type NextFunction } from 'express';
import fs from 'fs';
import db from '../db.js';
import {
  TesterError, enableTesting, getTesterProject, updateTesterProject, revokeProjectKey, projectByKey, addTester, revokeTester,
  listTesters, testerByToken, createFeedback, getFeedback, listFeedback, feedbackOfTester, messagesOf, addMessage, screenshotPath,
  normaliseOrigin, same, type Feedback, type TesterProject,
  feedbackOfGroup,
} from '../lib/tester/store.js';
import {
  getGroup, listGroups, itemStatus, groupStatus, STATUS_WORDS, planGroup, closeGroup, regroup, setGroup, feedbackOfGroupCount, plannerFor,
} from '../lib/tester/groups.js';
import { requestClassification, submitClassification } from '../lib/tester/classify.js';
import { feedbackScript } from '../lib/tester/script.js';
import { testerPage, gonePage } from '../lib/tester/page.js';
import { tunnelStatus, enableTunnel, disableTunnel, publicTesterBase, TunnelError, isPlaceholderToken } from '../lib/tester/tunnel.js';
import { getServerBaseUrl } from '../lib/server-url.js';
import { rotateFleetToken, presentsFleetToken, getFleetToken } from '../lib/auth.js';
import { asyncRoute } from '../lib/async-route.js';
import { getPilot } from '../lib/goal-pilot.js';
import { deliveryForGoal, deliveryLink } from '../lib/tester/deliveries.js';
import { checkFix } from '../lib/tester/checks.js';
import { roundsForTester, earlierForTester, answerRound, roundsView, groupReach, setBriefByOwner, rewriteBrief, submitBrief } from '../lib/tester/briefs.js';
import { getTesterRequest } from '../lib/tester/classify.js';
import { othersIssues, confirmIssue, confirmationsOf } from '../lib/tester/confirm.js';
import { roundsWithSignoff, signOff, undoSignOff, signoffOf, isFinished } from '../lib/tester/signoff.js';
import { testingNow } from '../lib/tester/presence.js';
import { previewForGoal, startPreview, stopPreview, restartPreview, listPreviews, livePreviews, getPreview, previewLink, publishKeyOf, ensureStanding, type Preview } from '../lib/tester/previews.js';
import { getHubLink, linkHub, unlinkHub, hubCode, deliveryOf, deliverPreview } from '../lib/tester/hub.js';
import { pilotsForGoal } from '../lib/goal-pilot.js';
import { heldForEpic, epicOfGoal, holdOfEpic, epicHolds, epicTests } from '../lib/tester/epic-gate.js';
import { deliverEpicIfReady, resendEpic } from '../lib/tester/epic-delivery.js';
import { gateOf } from '../lib/qa/delivery-gate-store.js';
import { updateFor, latestInstallers, releaseFilePath, listReleases, simulatable, platformLabel, type Release } from '../lib/tester/releases.js';
import { requestBuild } from '../lib/tester/builds.js';
import { buildsAnything } from '../lib/tester/build-settings.js';
import { detectBuilds, type Detected } from '../lib/tester/build-detect.js';
import { startSession, getSession, listSessions, frameOf, sendInput, endSession, simFeedback, simTools, sessionBuild, previewPhones } from '../lib/tester/sims.js';
import { simPage } from '../lib/tester/sim-page.js';

/** A path parameter as one string (Express types allow a list). */
const param = (req: Request, k: string): string => { const v = (req.params as Record<string, unknown>)[k]; return Array.isArray(v) ? String(v[0] ?? '') : String(v ?? ''); };

function fail(res: Response, err: unknown): void {
  if (err instanceof TesterError || err instanceof TunnelError) { res.status(err.status).json({ error: err.message }); return; }
  console.error('[tester]', err);
  res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
}

/** The address testers are given: the tunnel's when it runs, else this server's own (LAN). */
export function testerBase(): string { return publicTesterBase() || getServerBaseUrl(); }
const scriptUrl = (key: string) => `${testerBase()}/api/t/${key}/feedback.js`;
const personalUrl = (key: string, token: string) => `${testerBase()}/api/t/${key}/p/${token}`;

// ── rate limits (per project key and per tester token) ───────────────────────────────────

const HOUR = 3_600_000;
export const LIMITS = { keyPerHour: 120, testerPerHour: 30 };
const hits = new Map<string, number[]>();
export function rateLimited(bucket: string, max: number, now = Date.now()): boolean {
  const list = (hits.get(bucket) ?? []).filter((t) => now - t < HOUR);
  if (list.length >= max) { hits.set(bucket, list); return true; }
  list.push(now); hits.set(bucket, list);
  return false;
}
export function resetRateLimits(): void { hits.clear(); }

// ── public: /api/t ───────────────────────────────────────────────────────────────────────

export const testerPublicRouter = Router();

interface KeyedRequest extends Request { testerProject?: TesterProject }

/** The request's own host as the browser saw it (the tunnel's, when it came through the gateway). */
function seenHost(req: Request): string {
  const fwd = req.headers['x-neoncore-gateway'] === '1' ? String(req.headers['x-forwarded-host'] ?? '') : '';
  return (fwd || String(req.headers.host ?? '')).toLowerCase();
}

/** May this Origin post? The project's app origins, or the page's own host (the tester page). */
export function originAllowed(project: TesterProject, origin: string, host: string): boolean {
  const o = normaliseOrigin(origin);
  if (!o) return false;
  if (project.origins.includes(o)) return true;
  try { return new URL(o).host.toLowerCase() === host; } catch { return false; }
}

testerPublicRouter.use('/:key', (req: KeyedRequest, res: Response, next: NextFunction) => {
  const project = projectByKey(param(req, 'key'));
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  if (origin && project && originAllowed(project, origin, seenHost(req))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');
  }
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  if (!project) {
    if (req.path.endsWith('.js')) { res.status(404).type('js').send('/* NeonCore testing: unknown key */'); return; }
    if (req.method === 'GET' && req.accepts(['html', 'json']) === 'html') { res.status(404).type('html').send(gonePage()); return; }
    res.status(404).json({ error: 'unknown testing key' }); return;
  }
  // A cross-origin POST from an app that is not registered is refused, not silently stored.
  if (req.method === 'POST' && origin && !originAllowed(project, origin, seenHost(req))) {
    res.status(403).json({ error: `this app (${normaliseOrigin(origin) || origin}) is not allowed to send feedback — add it in NeonCore → the project → Testers` });
    return;
  }
  req.testerProject = project;
  next();
});

testerPublicRouter.get('/:key/feedback.js', (req: KeyedRequest, res) => {
  const p = req.testerProject!;
  if (p.revokedAt) { res.status(410).type('js').send('/* NeonCore testing: this key was revoked */'); return; }
  res.type('js').send(feedbackScript());
});

/**
 * WHICH BUILD FEEDBACK IS ABOUT. The app's own button reports it (preview-gate.ts stamps each
 * preview) and that is kept. The tester's page reports none — a tester does not know what build
 * they are on — so it is worked out: the live preview they were last in, else the newest live
 * preview of a feature, else the newest thing they were given to test, else the standing app.
 * The box under a feature on the page names the feature only: its build is the version that
 * feature is tested on.
 */
function buildFor(projectId: string, testerId: string, body: { build?: unknown; feature?: unknown }): { build?: string; feature?: string } {
  const said = (v: unknown) => typeof v === 'string' && v.trim() !== '';
  if (said(body.build)) return {};
  if (said(body.feature)) {
    const round = testerId ? roundsForTester(projectId, testerId).find((r) => r.goalId === body.feature) : undefined;
    return round ? { build: round.version } : {};
  }
  const live = livePreviews(projectId);
  const lastIn = testerId ? (db.prepare('SELECT preview_id FROM tester_preview_visits WHERE tester_id = ? ORDER BY last_seen DESC').all(testerId) as { preview_id: string }[])
    .map((v) => live.find((pv) => pv.id === v.preview_id)).find(Boolean) : undefined;
  // The standing app is not a feature: feedback from it names its build and no feature.
  const about = (pv: Preview) => ({ build: pv.commitSha.slice(0, 12), feature: pv.standing ? '' : pv.featureGoalId || pv.featureName });
  const pv = lastIn ?? live.filter((x) => !x.standing).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0];
  if (pv) return about(pv);
  const round = testerId ? roundsForTester(projectId, testerId)[0] : undefined;
  if (round) return { build: round.version, feature: round.goalId };
  const app = live.find((x) => x.standing);
  return app ? about(app) : {};
}

function intake(req: KeyedRequest, res: Response, testerId: string, token: string): void {
  const p = req.testerProject!;
  if (p.revokedAt) { res.status(410).json({ error: 'testing for this app was turned off' }); return; }
  if (rateLimited(`key:${p.projectId}`, LIMITS.keyPerHour) || (testerId && rateLimited(`tester:${testerId}`, LIMITS.testerPerHour))) {
    res.status(429).json({ error: 'too much feedback in the last hour — try again later' }); return;
  }
  try {
    const f = createFeedback(p.projectId, testerId, { ...(req.body ?? {}), ...buildFor(p.projectId, testerId, req.body ?? {}) });
    res.status(201).json({ id: f.id, page: token ? personalUrl(p.key, token) : null });
  } catch (err) { fail(res, err); }
}

/** The button's intake. A personal token in the body attributes it; an unknown or revoked one is anonymous. */
testerPublicRouter.post('/:key/feedback', (req: KeyedRequest, res) => {
  const token = typeof req.body?.tester === 'string' ? req.body.tester : '';
  const t = token ? testerByToken(req.testerProject!.projectId, token) : null;
  intake(req, res, t?.id ?? '', t ? token : '');
});

function personal(req: KeyedRequest) {
  return testerByToken(req.testerProject!.projectId, String(param(req, 'token') ?? ''));
}

testerPublicRouter.get('/:key/p/:token', (req: KeyedRequest, res) => {
  const t = personal(req);
  if (!t) { res.status(404).type('html').send(gonePage()); return; }
  const p = req.testerProject!;
  const name = (db.prepare('SELECT name FROM projects WHERE id = ?').get(p.projectId) as { name?: string } | undefined)?.name ?? 'Testing';
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  res.type('html').send(testerPage({ projectName: name, testerName: t.name, appUrl: p.appUrl, token: param(req, 'token') }));
});

/** What a tester sees of one item — never the console capture, the classification or other testers' words. */
export function publicItem(f: Feedback, token = '') {
  const g = f.groupId ? getGroup(f.groupId) : null;
  const status = itemStatus(f);
  return {
    id: f.id, note: f.note, url: f.url, createdAt: f.createdAt, status, statusWords: STATUS_WORDS[status],
    /** The feature it is about, by name ('' = the app in general): the page's list can be narrowed to one. */
    feature: (db.prepare('SELECT name FROM goals WHERE id IN (?, ?) ORDER BY id = ? DESC LIMIT 1').get(g?.goalId || '', f.feature || '', g?.goalId || '') as { name?: string } | undefined)?.name ?? '',
    /** Needs nothing more from anyone: the page folds it away. */
    finished: isFinished(status),
    title: g && g.kind !== 'noise' ? g.title : f.note.slice(0, 60),
    ownerNote: g && (status === 'wont_fix' || status === 'answered') ? g.note : '',
    /** "Fixed — please check": exactly the delivery that has the fix (else the live preview of its feature). */
    tryIt: g?.goalId ? (() => {
      const d = deliveryForGoal(g.projectId, g.goalId);
      const p = getTesterProject(g.projectId);
      if (d && p) return deliveryLink(d, g.projectId, token, personalUrl(p.key, token));
      const pv = previewForGoal(g.goalId); const pp = pv ? getTesterProject(pv.projectId) : null; return pv && pp ? previewLink(pv, pp, token) : '';
    })() : '',
    /** The version to check, while it waits for their answer. */
    checkVersion: status === 'to_check' && g ? deliveryForGoal(g.projectId, g.goalId)?.version ?? '' : '',
    messages: messagesOf(f.id).map((m) => ({ author: m.author, text: m.text, createdAt: m.createdAt })),
  };
}

testerPublicRouter.get('/:key/p/:token/items', (req: KeyedRequest, res) => {
  const t = personal(req);
  if (!t) { res.status(404).json({ error: 'this link is not active' }); return; }
  res.json({ items: feedbackOfTester(t.id).map((f) => publicItem(f, param(req, 'token'))) });
});

/** "Works now" / "Still broken" about the fix that reached them (lib/tester/checks.ts). */
testerPublicRouter.post('/:key/p/:token/items/:id/check', (req: KeyedRequest, res) => {
  const t = personal(req);
  if (!t) { res.status(404).json({ error: 'this link is not active' }); return; }
  if (req.testerProject!.revokedAt) { res.status(410).json({ error: 'testing for this app was turned off' }); return; }
  const f = getFeedback(param(req, 'id'));
  if (!f || f.testerId !== t.id) { res.status(404).json({ error: 'item not found' }); return; }
  if (rateLimited(`tester:${t.id}`, LIMITS.testerPerHour)) { res.status(429).json({ error: 'too many answers in the last hour' }); return; }
  try { res.json(checkFix(f.id, t.id, req.body?.verdict, req.body?.note)); } catch (err) { fail(res, err); }
});

/** TEST ROUNDS (lib/tester/briefs.ts): each feature to try now — how to test it, and what to answer. */
testerPublicRouter.get('/:key/p/:token/rounds', (req: KeyedRequest, res) => {
  const t = personal(req);
  if (!t) { res.status(404).json({ error: 'this link is not active' }); return; }
  const p = req.testerProject!;
  if (p.revokedAt) { res.json({ rounds: [], earlier: [], coming: [] }); return; }
  const token = param(req, 'token');
  res.json({
    // What they were given before and nothing runs any more — listed, without a link.
    earlier: earlierForTester(p.projectId, t.id),
    // Epics still being built: they get each one whole, when it is finished (lib/tester/epic-gate.ts).
    coming: epicHolds(p.projectId).map((h) => ({ name: h.name, ready: h.ready, total: h.total })),
    rounds: roundsWithSignoff(p.projectId, t.id).map((r) => ({
      // The epic it is part of: the page shows an epic's features as one block.
      epicId: r.epicId, epicName: r.epicName, epicOutcome: r.epicOutcome, promise: r.promise,
      goalId: r.goalId, feature: r.feature, version: r.version, deliveryKey: r.deliveryKey, kind: r.open.kind, writing: r.writing,
      // What they open is the newest version with this feature's code; `ownPreviewId` is the feature's own preview.
      link: deliveryLink(r.open, p.projectId, token, personalUrl(p.key, token)), previewId: r.open.previewId, ownPreviewId: r.delivery.previewId,
      intro: r.intro, steps: r.steps, questions: r.questions.map((q) => ({ id: q.id, text: q.text, kind: q.kind })), answered: r.answered, answers: r.answers,
      // Signed off: folded away on the page. `openItems`: their own reports that hold the sign-off back.
      signedOff: r.signedOff, openItems: r.openItems,
    })),
  });
});

testerPublicRouter.post('/:key/p/:token/rounds/:goalId/answers', (req: KeyedRequest, res) => {
  const t = personal(req);
  if (!t) { res.status(404).json({ error: 'this link is not active' }); return; }
  if (req.testerProject!.revokedAt) { res.status(410).json({ error: 'testing for this app was turned off' }); return; }
  if (rateLimited(`tester:${t.id}`, LIMITS.testerPerHour)) { res.status(429).json({ error: 'too many answers in the last hour' }); return; }
  try { res.json(answerRound(req.testerProject!.projectId, t.id, param(req, 'goalId'), req.body)); } catch (err) { fail(res, err); }
});

/** "I am done with this one" (lib/tester/signoff.ts); `undo` takes it back. */
testerPublicRouter.post('/:key/p/:token/rounds/:goalId/signoff', (req: KeyedRequest, res) => {
  const t = personal(req);
  if (!t) { res.status(404).json({ error: 'this link is not active' }); return; }
  if (req.testerProject!.revokedAt) { res.status(410).json({ error: 'testing for this app was turned off' }); return; }
  if (rateLimited(`tester:${t.id}`, LIMITS.testerPerHour)) { res.status(429).json({ error: 'too many answers in the last hour' }); return; }
  try {
    const fn = (req.body as { undo?: unknown } | undefined)?.undo ? undoSignOff : signOff;
    res.json(fn(req.testerProject!.projectId, t.id, param(req, 'goalId'), req.body));
  } catch (err) { fail(res, err); }
});

/** Issues OTHER testers found (lib/tester/confirm.ts): title, feature, how many hit it — no names, no words. */
testerPublicRouter.get('/:key/p/:token/issues', (req: KeyedRequest, res) => {
  const t = personal(req);
  if (!t) { res.status(404).json({ error: 'this link is not active' }); return; }
  const p = req.testerProject!;
  res.json({ issues: p.revokedAt ? [] : othersIssues(p.projectId, t.id) });
});

testerPublicRouter.post('/:key/p/:token/issues/:groupId/confirm', (req: KeyedRequest, res) => {
  const t = personal(req);
  if (!t) { res.status(404).json({ error: 'this link is not active' }); return; }
  if (req.testerProject!.revokedAt) { res.status(410).json({ error: 'testing for this app was turned off' }); return; }
  if (rateLimited(`tester:${t.id}`, LIMITS.testerPerHour)) { res.status(429).json({ error: 'too many answers in the last hour' }); return; }
  try { res.json(confirmIssue(param(req, 'groupId'), t.id, req.body?.verdict, req.body?.note)); } catch (err) { fail(res, err); }
});

testerPublicRouter.post('/:key/p/:token/feedback', (req: KeyedRequest, res) => {
  const t = personal(req);
  if (!t) { res.status(404).json({ error: 'this link is not active' }); return; }
  intake(req, res, t.id, param(req, 'token'));
});

testerPublicRouter.post('/:key/p/:token/items/:id/reply', (req: KeyedRequest, res) => {
  const t = personal(req);
  if (!t) { res.status(404).json({ error: 'this link is not active' }); return; }
  const f = getFeedback(param(req, 'id'));
  if (!f || f.testerId !== t.id) { res.status(404).json({ error: 'item not found' }); return; }
  if (req.testerProject!.revokedAt) { res.status(410).json({ error: 'testing for this app was turned off' }); return; }
  if (rateLimited(`tester:${t.id}`, LIMITS.testerPerHour)) { res.status(429).json({ error: 'too many messages in the last hour' }); return; }
  try { addMessage(f.id, 'tester', req.body?.text); res.status(201).json({ ok: true }); } catch (err) { fail(res, err); }
});

/**
 * ANOTHER MAC SENDS A PREVIEW. It presents the hub's publish key (from the hub code it was linked
 * with); the hub fetches the pushed branch into its own clone and runs it.
 */
testerPublicRouter.post('/:key/previews', asyncRoute(async (req: KeyedRequest, res) => {
  const p = req.testerProject!;
  if (p.revokedAt) { res.status(410).json({ error: 'testing for this app was turned off on the hub' }); return; }
  const presented = String(req.headers['x-neoncore-publish'] ?? '');
  if (!p.publishKey || !same(presented, p.publishKey)) { res.status(403).json({ error: 'wrong publish key — link this Mac again with the hub code' }); return; }
  if (rateLimited(`publish:${p.projectId}`, 60)) { res.status(429).json({ error: 'too many previews in the last hour' }); return; }
  const b = (req.body ?? {}) as Record<string, unknown>;
  // Stage 3: tester builds (desktop, phones, simulators) — whether or not there is a web preview.
  let build: Release | null = null;
  if (buildsAnything(p.builds)) {
    try { build = requestBuild({ projectId: p.projectId, remote: String(b.remote ?? ''), repoName: String(b.repoName ?? ''), branch: String(b.branch ?? ''), featureName: String(b.featureName ?? ''), changes: String(b.changes ?? '') }); }
    catch (err) { fail(res, err); return; }
  }
  if (build && !p.recipe.command) { res.status(202).json({ release: { id: build.id, version: build.version, status: build.status, error: build.error } }); return; }
  try {
    const pv = await startPreview({
      projectId: p.projectId, remote: String(b.remote ?? ''), repoName: String(b.repoName ?? ''), branch: String(b.branch ?? ''),
      commit: String(b.commit ?? ''), featureName: String(b.featureName ?? ''), changes: String(b.changes ?? ''), sourceMachine: String(b.sourceMachine ?? ''),
    });
    res.status(202).json({ id: pv.id, slug: pv.slug, status: pv.status });
  } catch (err) { fail(res, err); }
}));

// ── Stage 3: tester builds, made on the hub (lib/tester/builds.ts, releases.ts, sims.ts) ──

/** The Tauri updater: 200 + JSON when there is something newer, else 204. */
testerPublicRouter.get('/:key/updates/:target/:arch/:current', (req: KeyedRequest, res) => {
  const p = req.testerProject!;
  const u = updateFor(p, `${testerBase()}/api/t/${p.key}`, param(req, 'target'), param(req, 'arch'), param(req, 'current'));
  if (!u) { res.status(204).end(); return; }
  res.json(u);
});

/** An installer or an update file. The release id is a random UUID: only links NeonCore gave out reach one. */
testerPublicRouter.get('/:key/downloads/:release/:name', (req: KeyedRequest, res) => {
  const p = req.testerProject!;
  if (p.revokedAt) { res.status(410).json({ error: 'testing for this app was turned off' }); return; }
  const file = releaseFilePath(p.projectId, param(req, 'release'), param(req, 'name'));
  if (!file) { res.status(404).json({ error: 'no such file' }); return; }
  res.download(file, param(req, 'name'));
});

/**
 * For a tester's page: what to install per platform, what can be tried on a phone in the browser,
 * and the recent builds (so feedback sent from the page names the build and its feature).
 */
testerPublicRouter.get('/:key/p/:token/installs', (req: KeyedRequest, res) => {
  const t = personal(req);
  if (!t) { res.status(404).json({ error: 'this link is not active' }); return; }
  const p = req.testerProject!;
  res.json({
    installs: latestInstallers(p, `${testerBase()}/api/t/${p.key}`),
    phones: simulatable(p).map((x) => ({ platform: x.platform, label: x.platform === 'ios' ? 'iPhone' : 'Android', version: x.release.version, feature: x.release.featureName })),
    builds: p.revokedAt ? [] : listReleases(p.projectId, 10).filter((r) => r.status === 'ready').map((r) => ({
      version: r.version, feature: r.featureName, featureId: r.featureGoalId, platforms: [...new Set(r.files.map((f) => platformLabel(f.platform)))],
    })),
  });
});

// Phones in the browser: a session belongs to the tester whose link started it.
const sessionOf = (req: KeyedRequest) => {
  const t = personal(req);
  const s = t ? getSession(param(req, 'id')) : null;
  return t && s && s.testerId === t.id && s.projectId === req.testerProject!.projectId ? { t, s } : null;
};
const sessionBase = (p: TesterProject, token: string, id: string) => `${testerBase()}/api/t/${p.key}/p/${token}/phones/${id}`;

testerPublicRouter.post('/:key/p/:token/phones', asyncRoute(async (req: KeyedRequest, res) => {
  const t = personal(req);
  if (!t) { res.status(404).json({ error: 'this link is not active' }); return; }
  const platform = req.body?.platform === 'ios' ? 'ios' : req.body?.platform === 'android' ? 'android' : null;
  if (!platform) { res.status(400).json({ error: 'platform is ios or android' }); return; }
  if (rateLimited(`phones:${t.id}`, 20)) { res.status(429).json({ error: 'too many phones in the last hour' }); return; }
  try {
    const previewId = typeof req.body?.previewId === 'string' ? req.body.previewId : '';
    const s = await startSession(req.testerProject!.projectId, t.id, platform, previewId ? { previewId } : {});
    res.status(201).json({ id: s.id, status: s.status, page: sessionBase(req.testerProject!, param(req, 'token'), s.id) });
  } catch (err) { fail(res, err); }
}));

testerPublicRouter.get('/:key/p/:token/phones/:id', (req: KeyedRequest, res) => {
  const x = sessionOf(req);
  if (!x) { res.status(404).type('html').send(gonePage()); return; }
  const p = req.testerProject!;
  const name = (db.prepare('SELECT name FROM projects WHERE id = ?').get(p.projectId) as { name?: string } | undefined)?.name ?? 'Testing';
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  res.type('html').send(simPage({ projectName: name, base: sessionBase(p, param(req, 'token'), x.s.id), back: personalUrl(p.key, param(req, 'token')), platform: x.s.platform }));
});

testerPublicRouter.get('/:key/p/:token/phones/:id/status', (req: KeyedRequest, res) => {
  const x = sessionOf(req);
  if (!x) { res.status(404).json({ error: 'session not found' }); return; }
  const b = sessionBuild(x.s);
  res.json({ status: x.s.status, error: x.s.error, deviceName: x.s.deviceName, platform: x.s.platform, version: b.version, feature: b.feature, kind: b.kind });
});

testerPublicRouter.get('/:key/p/:token/phones/:id/frame.jpg', asyncRoute(async (req: KeyedRequest, res) => {
  const x = sessionOf(req);
  if (!x) { res.status(404).end(); return; }
  try { const jpeg = await frameOf(x.s.id, Number(req.query.w) || 420); res.setHeader('Cache-Control', 'no-store'); res.type('jpeg').send(jpeg); }
  catch (err) { fail(res, err); }
}));

testerPublicRouter.post('/:key/p/:token/phones/:id/input', asyncRoute(async (req: KeyedRequest, res) => {
  const x = sessionOf(req);
  if (!x) { res.status(404).json({ error: 'session not found' }); return; }
  try { await sendInput(x.s.id, req.body); res.json({ ok: true }); } catch (err) { fail(res, err); }
}));

testerPublicRouter.post('/:key/p/:token/phones/:id/end', asyncRoute(async (req: KeyedRequest, res) => {
  const x = sessionOf(req);
  if (!x) { res.status(404).json({ error: 'session not found' }); return; }
  await endSession(x.s.id, 'ended by the tester');
  res.json({ ok: true });
}));

/** Feedback from the phone: the note with the phone's screen, the build and the feature — then the usual loop. */
testerPublicRouter.post('/:key/p/:token/phones/:id/feedback', asyncRoute(async (req: KeyedRequest, res) => {
  const x = sessionOf(req);
  if (!x) { res.status(404).json({ error: 'session not found' }); return; }
  const p = req.testerProject!;
  if (p.revokedAt) { res.status(410).json({ error: 'testing for this app was turned off' }); return; }
  if (rateLimited(`key:${p.projectId}`, LIMITS.keyPerHour) || rateLimited(`tester:${x.t.id}`, LIMITS.testerPerHour)) { res.status(429).json({ error: 'too much feedback in the last hour — try again later' }); return; }
  try { const f = await simFeedback(x.s.id, x.t.id, req.body?.note); res.status(201).json({ id: f.id, page: personalUrl(p.key, param(req, 'token')) }); } catch (err) { fail(res, err); }
}));

/** What a tester sees of a preview. */
export function publicPreview(pv: Preview, p: TesterProject, token: string) {
  return { id: pv.id, feature: pv.featureName, changes: pv.changes, builtAt: pv.updatedAt, link: previewLink(pv, p, token), phones: previewPhones(p.projectId), standing: pv.standing };
}

testerPublicRouter.get('/:key/p/:token/previews', (req: KeyedRequest, res) => {
  const t = personal(req);
  if (!t) { res.status(404).json({ error: 'this link is not active' }); return; }
  const p = req.testerProject!;
  res.json({ previews: p.revokedAt ? [] : livePreviews(p.projectId).map((pv) => publicPreview(pv, p, param(req, 'token'))) });
});

// ── owner: /api/tester ───────────────────────────────────────────────────────────────────

const router = Router();

function ownerItem(f: Feedback) {
  return { ...f, status: itemStatus(f), statusWords: STATUS_WORDS[itemStatus(f)], messages: messagesOf(f.id), hasScreenshot: !!screenshotPath(f) };
}

function hubLinkView(projectId: string) {
  const l = getHubLink(projectId);
  return l ? { hubUrl: l.hubUrl, createdAt: l.createdAt } : null;
}

function detectedFor(projectId: string): Detected | null {
  const repo = (db.prepare('SELECT primary_repo FROM projects WHERE id = ?').get(projectId) as { primary_repo?: string } | undefined)?.primary_repo ?? '';
  return repo && fs.existsSync(repo) ? detectBuilds(repo) : null;
}

export function projectView(projectId: string) {
  const p = getTesterProject(projectId);
  const tunnel = tunnelStatus();
  if (!p) return { enabled: false, tunnel, base: testerBase(), hubLink: hubLinkView(projectId) };
  const items = listFeedback(projectId, 500);
  const groups = listGroups(projectId).map((g) => {
    const pilot = g.pilotId ? getPilot(g.pilotId) : null;
    const st = groupStatus(g);
    // "Please check": who said it works, who says it is still broken, who has not said.
    const its = st === 'to_check' ? feedbackOfGroup(g.id).map((f) => itemStatus(f)) : [];
    const checks = { confirmed: its.filter((x) => x === 'fixed').length, stillBroken: its.filter((x) => x === 'with_team').length, waiting: its.filter((x) => x === 'to_check').length };
    // Trend: one tester or several — and, for one, how many others did the same thing fine (lib/tester/briefs.ts).
    return { ...g, statusNow: st, statusWords: STATUS_WORDS[st], count: feedbackOfGroupCount(g.id), pilotPhase: pilot?.phase ?? '', checks, reach: groupReach(g.id), confirmations: confirmationsOf(g.id) };
  });
  return {
    enabled: !p.revokedAt, project: p, base: testerBase(), tunnel,
    snippet: `<script src="${scriptUrl(p.key)}" defer></script>`,
    planner: plannerFor(projectId),
    testers: listTesters(projectId).map((t) => ({ ...t, link: personalUrl(p.key, t.token), items: feedbackOfTester(t.id).length })),
    groups, items: items.map(ownerItem),
    rounds: roundsView(projectId).map((r) => { const e = epicOfGoal(r.goalId); return { ...r, signoff: signoffOf(projectId, r.goalId), epicId: e?.id ?? '', epicName: e?.name ?? '' }; }),
    // Per epic the testers have: has ONE tester signed off every feature of it (what a promotion asks for)?
    epicTests: epicTests(projectId),
    // Epics the testers do not have yet: nothing of them is built or asked until they are whole (lib/tester/epic-gate.ts).
    epicHolds: epicHolds(projectId),
    previews: listPreviews(projectId).map((pv) => ({ ...pv, link: previewLink(pv, p), testing: testingNow(pv.id) })),
    hubCode: p.revokedAt ? '' : hubCode(testerBase(), p.key, publishKeyOf(projectId)),
    // What the project's repo holds, so the Builds settings offer only what the project is (null = no repo on this Mac).
    detected: detectedFor(projectId),
  };
}

const route = (fn: (req: Request) => unknown) => (req: Request, res: Response) => {
  try { res.json(fn(req)); } catch (err) { fail(res, err); }
};

router.get('/projects/:projectId', route((req) => projectView(param(req, 'projectId'))));
router.post('/projects/:projectId/enable', route((req) => { enableTesting(param(req, 'projectId')); return projectView(param(req, 'projectId')); }));
router.put('/projects/:projectId', asyncRoute(async (req, res) => {
  try {
    const id = param(req, 'projectId');
    updateTesterProject(id, req.body ?? {});
    // "Use the app" turned on or off, or the recipe it is started with set for the first time.
    if (req.body?.standing !== undefined || req.body?.recipe !== undefined) await ensureStanding(id);
    res.json(projectView(id));
  } catch (err) { fail(res, err); }
}));
router.post('/projects/:projectId/revoke-key', route((req) => { revokeProjectKey(param(req, 'projectId')); return projectView(param(req, 'projectId')); }));
router.post('/projects/:projectId/testers', route((req) => { addTester(param(req, 'projectId'), req.body?.name); return projectView(param(req, 'projectId')); }));
router.post('/testers/:id/revoke', route((req) => { const t = revokeTester(param(req, 'id')); return projectView(t.projectId); }));

router.get('/feedback/:id/screenshot', (req, res) => {
  const f = getFeedback(param(req, 'id'));
  const p = f ? screenshotPath(f) : null;
  if (!p) { res.status(404).json({ error: 'no screenshot' }); return; }
  res.setHeader('Content-Security-Policy', "default-src 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.type(p.endsWith('.png') ? 'png' : p.endsWith('.webp') ? 'webp' : 'jpeg');
  fs.createReadStream(p).pipe(res);
});

/** The owner writes to a tester about one item — a question makes it "needs info" until they reply. */
router.post('/feedback/:id/messages', route((req) => {
  const f = getFeedback(param(req, 'id'));
  if (!f) throw new TesterError('feedback not found', 404);
  addMessage(f.id, 'owner', req.body?.text);
  return projectView(f.projectId);
}));

router.post('/feedback/:id/retry', route((req) => {
  const f = getFeedback(param(req, 'id'));
  if (!f) throw new TesterError('feedback not found', 404);
  requestClassification(f.id, String(req.body?.agentId ?? ''));
  return projectView(f.projectId);
}));

router.post('/feedback/:id/regroup', route((req) => {
  const f = regroup(param(req, 'id'), req.body?.groupId ? String(req.body.groupId) : null);
  return projectView(f.projectId);
}));

/** Plan a group: a question or noise the owner decides IS work becomes a bug or change first. */
router.post('/groups/:id/plan', route((req) => {
  const g = getGroup(param(req, 'id'));
  if (!g) throw new TesterError('group not found', 404);
  const kind = req.body?.kind === 'change' ? 'change' : req.body?.kind === 'bug' ? 'bug' : null;
  if (kind && kind !== g.kind) db.prepare('UPDATE tester_groups SET kind = ?, status = \'open\', note = \'\' WHERE id = ?').run(kind, g.id);
  else if (g.status !== 'open') setGroup(g.id, { status: 'open', note: '' });
  const out = planGroup(g.id);
  if (out.error) throw new TesterError(`the plan was created but scoping did not start: ${out.error}`, 409);
  return projectView(g.projectId);
}));

router.post('/groups/:id/close', route((req) => {
  // A LEARNING ISSUE: not a bug — the tester did not find how to use it. Their answer is the owner's how-to.
  if (req.body?.how === 'learning') {
    const note = String(req.body?.note ?? '').trim();
    if (!note) throw new TesterError('write how to use it — that is what the tester is told');
    const lg = getGroup(param(req, 'id'));
    if (!lg) throw new TesterError('group not found', 404);
    setGroup(lg.id, { cause: 'usage', causeReason: lg.causeReason || 'the owner: a learning issue, not a bug' });
    return projectView(closeGroup(lg.id, 'closed', note).projectId);
  }
  const how = req.body?.how === 'closed' ? 'closed' : req.body?.how === 'open' ? 'open' : 'wont_fix';
  const g = closeGroup(param(req, 'id'), how, String(req.body?.note ?? ''));
  return projectView(g.projectId);
}));

/** The owner's own test brief for a feature — kept from then on. */
router.put('/briefs/:goalId', route((req) => setBriefByOwner(param(req, 'goalId'), req.body ?? {})));
/** Back to the draft from the criteria, and the cartridge asked to write it again. */
router.post('/briefs/:goalId/rewrite', route((req) => rewriteBrief(param(req, 'goalId'))));

/** A cartridge answers a classify request (neoncore_submit_tester_feedback) or a brief request (neoncore_submit_tester_brief). */
router.post('/requests/:id/submit', (req, res) => {
  const body = (req.body ?? {}) as { result?: unknown };
  if (getTesterRequest(param(req, 'id'))?.kind === 'brief') {
    try {
      const out = submitBrief(param(req, 'id'), body.result !== undefined ? body.result : body);
      res.json({ ok: true, message: out.kept === 'owner' ? 'Thanks — the owner has written this brief themselves, so theirs is kept.' : 'The test brief is in place; testers see it now.' });
    } catch (err) { fail(res, err); }
    return;
  }
  try {
    const out = submitClassification(param(req, 'id'), body.result !== undefined ? body.result : body);
    const g = getGroup(out.groupId)!;
    const message = out.joined ? `Added to the open group "${g.title}".`
      : g.kind === 'bug' || g.kind === 'change' ? `New ${g.kind} "${g.title}" — it waits for the owner to decide what it becomes.`
      : `New ${g.kind} "${g.title}".`;
    res.json({ ok: true, message, notes: out.notes, groupId: out.groupId });
  } catch (err) { fail(res, err); }
});

// ── tunnel and fleet token ───────────────────────────────────────────────────────────────

// ── previews (Stage 2) ──

router.post('/projects/:projectId/previews', asyncRoute(async (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  try {
    const pv = await startPreview({ projectId: param(req, 'projectId'), branch: String(b.branch ?? ''), commit: String(b.commit ?? ''), featureName: String(b.featureName ?? ''), changes: String(b.changes ?? '') });
    res.status(202).json(pv);
  } catch (err) { fail(res, err); }
}));
/**
 * Send a built feature to the testers again — its preview failed, or it was built in place and has
 * only now been pushed for the hub. Never ahead of QA: a feature QA holds stays held.
 */
router.post('/features/:goalId/send', asyncRoute(async (req, res) => {
  const goalId = param(req, 'goalId');
  const pilot = pilotsForGoal(goalId).find((p) => p.phase === 'completed');
  if (!pilot) { res.status(409).json({ error: 'that feature is not built yet' }); return; }
  const gate = gateOf(goalId);
  if (gate && gate.state !== 'sent') { res.status(409).json({ error: `QA has not passed this feature (${gate.state}) — it goes to testers when it does` }); return; }
  // Part of an epic the testers do not have: it goes with its epic, when that is whole (lib/tester/epic-gate.ts).
  if (heldForEpic(goalId)) {
    const epic = epicOfGoal(goalId)!;
    const hold = holdOfEpic(epic.id);
    if (hold && (hold.status === 'ready' || hold.status === 'failed')) { res.status(202).json(await resendEpic(epic.id)); return; }
    res.status(409).json({ error: `this feature is part of the epic "${epic.name}" — testers get the whole epic at once, and ${hold ? `${hold.ready} of ${hold.total}` : 'not all'} of its features are ready. ${hold?.reason ?? ''}`.trim() });
    return;
  }
  const d = deliveryOf(pilot.id);
  if (!d) { res.status(409).json({ error: 'there is no code to send: the feature has no branch and its project has no folder' }); return; }
  res.status(202).json(await deliverPreview(d));
}));
/** Send a finished epic to the testers (again): its one version failed to start, or the sweep has not reached it yet. */
router.post('/epics/:epicId/send', asyncRoute(async (req, res) => {
  const hold = holdOfEpic(param(req, 'epicId'));
  if (!hold) { res.status(409).json({ error: 'the testers already have that epic, or it has no features' }); return; }
  if (hold.status === 'building' || hold.status === 'waiting') { res.status(409).json({ error: hold.reason }); return; }
  res.status(202).json(hold.status === 'failed' ? await resendEpic(hold.id) : await deliverEpicIfReady(hold.id));
}));

router.post('/previews/:id/stop', asyncRoute(async (req, res) => {
  const pv = await stopPreview(param(req, 'id'));
  if (!pv) { res.status(404).json({ error: 'preview not found' }); return; }
  res.json(pv);
}));
router.post('/previews/:id/restart', asyncRoute(async (req, res) => {
  try { res.json(await restartPreview(param(req, 'id'), req.body?.fresh === true)); } catch (err) { fail(res, err); }
}));
router.get('/previews/:id', (req, res) => {
  const pv = getPreview(param(req, 'id'));
  if (!pv) { res.status(404).json({ error: 'preview not found' }); return; }
  res.json(pv);
});

// ── linking this Mac to the project's hub ──

router.put('/projects/:projectId/hub', (req, res) => {
  try { linkHub(param(req, 'projectId'), String(req.body?.code ?? '')); res.json(hubLinkView(param(req, 'projectId'))); } catch (err) { fail(res, err); }
});
router.delete('/projects/:projectId/hub', (req, res) => { unlinkHub(param(req, 'projectId')); res.json({ ok: true }); });

// Stage 3 — tester builds made on this Mac, and phones in the browser.
router.get('/projects/:projectId/releases', route((req) => listReleases(param(req, 'projectId'))));
router.post('/projects/:projectId/releases', route((req) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  // By hand from the dashboard: the project's own repo.
  const primary = (db.prepare('SELECT primary_repo FROM projects WHERE id = ?').get(param(req, 'projectId')) as { primary_repo?: string } | undefined)?.primary_repo ?? '';
  const rel = requestBuild({ projectId: param(req, 'projectId'), repoPath: primary || undefined, branch: String(b.branch ?? ''), featureName: String(b.featureName ?? ''), changes: String(b.changes ?? '') });
  if (!rel) throw new TesterError('nothing to build — turn on a platform under Testers → Builds', 409);
  return rel;
}));
router.get('/projects/:projectId/phones', route((req) => listSessions(param(req, 'projectId'))));
router.post('/phones/:id/end', asyncRoute(async (req, res) => { res.json(await endSession(param(req, 'id'), 'ended by the owner')); }));
router.get('/build-tools', asyncRoute(async (_req, res) => { res.json(await simTools()); }));
router.get('/tunnel', (_req, res) => { res.json(tunnelStatus()); });
router.post('/tunnel/enable', asyncRoute(async (req, res) => {
  try { res.json(await enableTunnel(req.body ?? {}, parseInt(process.env.PORT || '4040'))); } catch (err) { fail(res, err); }
}));
router.post('/tunnel/disable', (_req, res) => { res.json(disableTunnel()); });

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
/** The owner at this Mac (or a caller holding the current token) — never something that came through the gateway. */
export function mayRotate(req: Request): boolean {
  if (req.headers['x-neoncore-gateway']) return false;
  if (presentsFleetToken(req)) return true;
  return LOOPBACK.has(req.socket.remoteAddress ?? '');
}

router.get('/fleet-token', (_req, res) => { res.json({ placeholder: isPlaceholderToken(getFleetToken()) }); });

/**
 * Replace the fleet token. Shown ONCE in the answer so it can be copied to the other machines:
 * every machine and cartridge holding the old one is cut off until it gets the new one.
 */
router.post('/fleet-token/rotate', (req, res) => {
  if (!mayRotate(req)) { res.status(403).json({ error: 'rotate the fleet token from this Mac, or send the current token' }); return; }
  if (req.body?.confirm !== true) { res.status(400).json({ error: 'confirm: true is required — every other machine is cut off until it gets the new token' }); return; }
  try {
    const out = rotateFleetToken();
    res.json({ token: out.token, tokenFile: out.tokenFile, note: 'Copy this token to every other machine (NEONCORE_FLEET_TOKEN or ~/.neoncore/token). It is not shown again.' });
  } catch (err) { res.status(409).json({ error: err instanceof Error ? err.message : String(err) }); }
});

export default router;
