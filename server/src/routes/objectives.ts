/**
 * /api/objectives — GOALS: what the executives agreed on, above projects (lib/objectives.ts).
 *
 * In the code a goal of this kind is an `objective` (the table `goals` and /api/goals are FEATURES).
 * The person creates, edits, attaches projects, checks the measure in and asks for scout reports; the
 * cartridge SUBMITS the goal sheet or its questions (MCP tool `neoncore_submit_goal_sheet`) and the
 * scout report (`neoncore_submit_scout_report`), or uses the curl fallback to the /submit routes.
 */
import { Router, type Response } from 'express';
import {
  ObjectiveError, objectiveDeck, unattachedProjects, objectivePage, createObjective, updateObjective, removeObjective,
  attachProject, detachProject, createProjectForObjective, servingOf, setEpicServes,
  checkIn, runMeasureCommand,
  getObjectiveBriefing, startObjectiveBriefing, answerObjectiveBriefing, retryObjectiveBriefing, saveObjectiveSheet,
  commitObjectiveBriefing, cancelObjectiveBriefing, submitObjectiveBriefing, continueObjectiveBriefing,
  getScout, scoutsOf, startScout, retryScout, submitScout, addRecommendation, removeRecommendation, renderScoutReportHtml, getObjective, cancelScout, renderObjectiveBriefHtml,
} from '../lib/objectives.js';
import { BriefingError } from '../lib/briefing.js';
import { cartridgeExists } from '../lib/cartridge-exists.js';
import { asyncRoute } from '../lib/async-route.js';

const router = Router();

function fail(res: Response, err: unknown): void {
  if (err instanceof ObjectiveError || err instanceof BriefingError) { res.status(err.status).json({ error: err.message }); return; }
  console.error('[objectives]', err);
  res.status(500).json({ error: 'the goal could not be updated' });
}
const agentOf = (body: unknown): string => String((body as { agentId?: unknown } | undefined)?.agentId ?? '').trim();
function checkAgent(agentId: string): void {
  if (agentId && !cartridgeExists(agentId)) throw new ObjectiveError('that cartridge no longer exists');
}
/** A page a cartridge's words are printed on: it may not run script, fetch anything, or be sniffed into another type. */
function sendPage(res: Response, html: string): void {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(html);
}
const resultOf = (body: unknown): unknown => { const b = (body ?? {}) as { result?: unknown }; return b.result !== undefined ? b.result : b; };

// ── the deck ──────────────────────────────────────────────────────────────────
router.get('/', (_req, res) => { res.json({ objectives: objectiveDeck(), unattached: unattachedProjects() }); });
router.post('/', (req, res) => {
  try { res.status(201).json({ objective: createObjective(req.body ?? {}) }); } catch (err) { fail(res, err); }
});

// ── which goal a project serves (before /:id: these are not goal ids) ─────────
router.get('/project/:projectId/serving', (req, res) => {
  try { res.json(servingOf(req.params.projectId)); } catch (err) { fail(res, err); }
});
router.put('/epics/:epicId', (req, res) => {
  try { res.json(servingOf(setEpicServes(req.params.epicId, (req.body ?? {}).serves))); } catch (err) { fail(res, err); }
});

// ── the goal briefing with the captain ────────────────────────────────────────
router.post('/briefings', (req, res) => {
  try {
    const agentId = agentOf(req.body);
    checkAgent(agentId);
    res.status(201).json(startObjectiveBriefing(agentId, (req.body ?? {}).idea, String((req.body ?? {}).objectiveId ?? '')));
  } catch (err) { fail(res, err); }
});
router.get('/briefings/:id', (req, res) => {
  const b = getObjectiveBriefing(req.params.id);
  if (!b) return res.status(404).json({ error: 'goal briefing not found' });
  res.json({ briefing: b, reports: scoutsOf({ briefingId: b.id }) });
});
router.post('/briefings/:id/answers', (req, res) => {
  try { res.json(answerObjectiveBriefing(req.params.id, (req.body ?? {}).answers, (req.body ?? {}).writeNow === true)); } catch (err) { fail(res, err); }
});
router.post('/briefings/:id/retry', (req, res) => {
  try { const a = agentOf(req.body); checkAgent(a); res.json(retryObjectiveBriefing(req.params.id, a || undefined)); } catch (err) { fail(res, err); }
});
/** "Continue without the research": stop waiting for the scouts and ask the next round. */
router.post('/briefings/:id/continue', (req, res) => {
  try { res.json(continueObjectiveBriefing(req.params.id)); } catch (err) { fail(res, err); }
});
router.put('/briefings/:id/sheet', (req, res) => {
  try { res.json({ briefing: saveObjectiveSheet(req.params.id, (req.body ?? {}).sheet) }); } catch (err) { fail(res, err); }
});
router.post('/briefings/:id/commit', (req, res) => {
  try { res.status(201).json(commitObjectiveBriefing(req.params.id)); } catch (err) { fail(res, err); }
});
router.post('/briefings/:id/cancel', (req, res) => {
  try { res.json({ briefing: cancelObjectiveBriefing(req.params.id) }); } catch (err) { fail(res, err); }
});
/** Where the cartridge submits: questions for the next round, or the goal sheet. */
router.post('/briefings/:id/submit', (req, res) => {
  try {
    const b = submitObjectiveBriefing(req.params.id, resultOf(req.body));
    res.json({ ok: true, status: b.status, questions: b.status === 'answering' ? b.rounds[b.rounds.length - 1].questions.length : 0 });
  } catch (err) { fail(res, err); }
});
/** A scout report asked for inside the briefing, before the goal exists. */
router.post('/briefings/:id/reports', (req, res) => {
  try { const a = agentOf(req.body); checkAgent(a); res.status(202).json(startScout({ briefingId: req.params.id }, (req.body ?? {}).kind, a)); } catch (err) { fail(res, err); }
});

// ── scout reports ─────────────────────────────────────────────────────────────
router.get('/reports/:id', (req, res) => {
  const r = getScout(req.params.id);
  if (!r) return res.status(404).json({ error: 'report not found' });
  res.json({ report: r });
});
/** The report as one self-contained page, to open in a tab or send to someone. No script can run in it. */
router.get('/reports/:id/html', (req, res) => {
  const r = getScout(req.params.id);
  if (!r) return res.status(404).json({ error: 'report not found' });
  sendPage(res, renderScoutReportHtml(r, r.objectiveId ? getObjective(r.objectiveId) : null));
});
router.post('/reports/:id/retry', (req, res) => {
  try { const a = agentOf(req.body); checkAgent(a); res.status(202).json(retryScout(req.params.id, a || undefined)); } catch (err) { fail(res, err); }
});
/** Recall a scout that is out. A briefing waiting only for it goes on. */
router.post('/reports/:id/cancel', (req, res) => {
  try { res.json({ report: cancelScout(req.params.id) }); } catch (err) { fail(res, err); }
});
router.post('/reports/:id/submit', (req, res) => {
  try { const r = submitScout(req.params.id, resultOf(req.body)); res.json({ ok: true, status: r.status }); } catch (err) { fail(res, err); }
});
router.post('/reports/:id/recommend', (req, res) => {
  try { res.json({ objective: addRecommendation(req.params.id) }); } catch (err) { fail(res, err); }
});

// ── one goal ──────────────────────────────────────────────────────────────────
router.get('/:id', (req, res) => {
  const page = objectivePage(req.params.id);
  if (!page) return res.status(404).json({ error: 'goal not found' });
  res.json(page);
});
/** The goal brief: one self-contained page to open in a tab, or (?download=1) to save and send. */
router.get('/:id/brief', (req, res) => {
  const html = renderObjectiveBriefHtml(req.params.id);
  if (!html) return res.status(404).json({ error: 'goal not found' });
  if (req.query.download) {
    const name = (getObjective(req.params.id)?.name ?? 'goal').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'goal';
    res.setHeader('Content-Disposition', `attachment; filename="${name}-goal-brief.html"`);
  }
  sendPage(res, html);
});
router.put('/:id', (req, res) => {
  try { res.json({ objective: updateObjective(req.params.id, req.body ?? {}) }); } catch (err) { fail(res, err); }
});
router.delete('/:id', (req, res) => {
  try { removeObjective(req.params.id); res.json({ ok: true }); } catch (err) { fail(res, err); }
});
router.delete('/:id/recommendations/:rid', (req, res) => {
  try { res.json({ objective: removeRecommendation(req.params.id, req.params.rid) }); } catch (err) { fail(res, err); }
});

router.post('/:id/projects', (req, res) => {
  try {
    const body = (req.body ?? {}) as { projectId?: unknown; epicIds?: unknown };
    attachProject(req.params.id, String(body.projectId ?? ''), body.epicIds === undefined ? 'all' : body.epicIds);
    res.json(objectivePage(req.params.id));
  } catch (err) { fail(res, err); }
});
router.post('/:id/projects/new', (req, res) => {
  try {
    const agentId = agentOf(req.body);
    checkAgent(agentId);
    res.status(201).json(createProjectForObjective(req.params.id, { ...(req.body ?? {}), agentId }));
  } catch (err) { fail(res, err); }
});
router.delete('/:id/projects/:projectId', (req, res) => {
  try { detachProject(req.params.projectId); res.json(objectivePage(req.params.id)); } catch (err) { fail(res, err); }
});

router.post('/:id/checkins', (req, res) => {
  try { res.json({ objective: checkIn(req.params.id, { value: (req.body ?? {}).value, note: (req.body ?? {}).note, source: 'typed' }) }); } catch (err) { fail(res, err); }
});
/** Read the number by running the goal's measure command. */
router.post('/:id/checkins/run', asyncRoute(async (req, res) => {
  try { res.json({ objective: await runMeasureCommand(req.params.id) }); } catch (err) { fail(res, err); }
}));
router.post('/:id/reports', (req, res) => {
  try { const a = agentOf(req.body); checkAgent(a); res.status(202).json(startScout({ objectiveId: req.params.id }, (req.body ?? {}).kind, a)); } catch (err) { fail(res, err); }
});

export default router;
