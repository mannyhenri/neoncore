/**
 * /api/briefings — Mission Briefing (lib/briefing.ts): an idea → interview → vision → plan → MVP → roadmap.
 *
 * The person starts, answers, edits, plans, prioritises; the cartridge SUBMITS questions or the vision
 * (MCP tool `neoncore_submit_briefing`, or the curl fallback to /:id/submit). The plan itself is a
 * normal "plan from a document" import, applied through /api/project-imports/:id/apply.
 */
import { Router, type Response } from 'express';
import {
  BriefingError, getBriefing, latestBriefing, startBriefing, answerBriefing, retryBriefing, saveVision,
  planFromBriefing, prioritiseBriefing, cancelBriefing, submitBriefing,
} from '../lib/briefing.js';
import { cartridgeExists } from '../lib/cartridge-exists.js';

const router = Router();

function fail(res: Response, err: unknown): void {
  if (err instanceof BriefingError) { res.status(err.status).json({ error: err.message }); return; }
  console.error('[briefings]', err);
  res.status(500).json({ error: 'the briefing could not be updated' });
}
const agentOf = (body: unknown): string => String((body as { agentId?: unknown } | undefined)?.agentId ?? '').trim();
function checkAgent(agentId: string): void {
  if (agentId && !cartridgeExists(agentId)) throw new BriefingError('that cartridge no longer exists');
}

router.get('/project/:projectId', (req, res) => { res.json({ briefing: latestBriefing(req.params.projectId) }); });

router.post('/project/:projectId', (req, res) => {
  try {
    const agentId = agentOf(req.body);
    checkAgent(agentId);
    res.status(201).json(startBriefing(req.params.projectId, agentId, (req.body ?? {}).idea));
  } catch (err) { fail(res, err); }
});

router.get('/:id', (req, res) => {
  const b = getBriefing(req.params.id);
  if (!b) return res.status(404).json({ error: 'briefing not found' });
  res.json({ briefing: b });
});

router.post('/:id/answers', (req, res) => {
  try { res.json(answerBriefing(req.params.id, (req.body ?? {}).answers, (req.body ?? {}).writeNow === true)); } catch (err) { fail(res, err); }
});
router.post('/:id/retry', (req, res) => {
  try { const a = agentOf(req.body); checkAgent(a); res.json(retryBriefing(req.params.id, a || undefined)); } catch (err) { fail(res, err); }
});
router.put('/:id/vision', (req, res) => {
  try { res.json({ briefing: saveVision(req.params.id, (req.body ?? {}).doc) }); } catch (err) { fail(res, err); }
});
router.post('/:id/plan', (req, res) => {
  try { const a = agentOf(req.body); checkAgent(a); res.status(202).json(planFromBriefing(req.params.id, a || undefined)); } catch (err) { fail(res, err); }
});
router.post('/:id/prioritise', (req, res) => {
  try { res.json({ briefing: prioritiseBriefing(req.params.id, (req.body ?? {}).order, (req.body ?? {}).cut) }); } catch (err) { fail(res, err); }
});
router.post('/:id/cancel', (req, res) => {
  try { res.json({ briefing: cancelBriefing(req.params.id) }); } catch (err) { fail(res, err); }
});

/** Where the cartridge submits: questions for the next round, or the vision document. */
router.post('/:id/submit', (req, res) => {
  const body = (req.body ?? {}) as { result?: unknown };
  try {
    const b = submitBriefing(req.params.id, body.result !== undefined ? body.result : body);
    res.json({ ok: true, status: b.status, questions: b.status === 'answering' ? b.rounds[b.rounds.length - 1].questions.length : 0 });
  } catch (err) { fail(res, err); }
});

export default router;
