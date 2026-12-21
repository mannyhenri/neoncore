/**
 * /api/mockups — Blueprint Bay (lib/mockups.ts): a mockup per feature, approved before it is built.
 *
 * The person requests, reviews, asks for changes, approves or skips; the cartridge SUBMITS the page
 * (MCP tool `neoncore_submit_mockup`, or the curl fallback to /:id/submit).
 */
import { Router, type Response } from 'express';
import { asyncRoute } from '../lib/async-route.js';
import {
  MockupError, getMockup, currentMockup, summary, requestMockup, approveMockup, skipMockup, submitMockup, loadMockup,
} from '../lib/mockups.js';
import { DesignPageError } from '../lib/design-pages.js';
import { cartridgeExists } from '../lib/cartridge-exists.js';
import { mockupComparison, compareWithMockup, comparisonShot, startMockupComparisons } from '../lib/qa/mockup-compare.js';

const router = Router();

function fail(res: Response, err: unknown): void {
  if (err instanceof MockupError || err instanceof DesignPageError) { res.status(err.status).json({ error: err.message }); return; }
  console.error('[mockups]', err);
  res.status(500).json({ error: 'the mockup could not be updated' });
}

/** The feature's current mockup (without its page) and the latest QA comparison against it. */
router.get('/feature/:goalId', (req, res) => {
  const m = currentMockup(req.params.goalId);
  res.json({ mockup: m ? summary(m) : null, comparison: mockupComparison(req.params.goalId) });
});

router.post('/feature/:goalId', (req, res) => {
  try {
    const agentId = String((req.body ?? {}).agentId ?? '').trim();
    if (agentId && !cartridgeExists(agentId)) throw new MockupError('that cartridge no longer exists');
    const out = requestMockup(req.params.goalId, agentId, (req.body ?? {}).feedback);
    res.status(202).json({ mockup: summary(out.mockup), queued: out.queued });
  } catch (err) { fail(res, err); }
});

router.post('/feature/:goalId/skip', (req, res) => {
  try { const m = skipMockup(req.params.goalId); res.json({ mockup: m ? summary(m) : null }); } catch (err) { fail(res, err); }
});

/** A screen made outside NeonCore, loaded as the feature's blueprint: { name, html }. */
router.post('/feature/:goalId/load', (req, res) => {
  try { const out = loadMockup(req.params.goalId, req.body); res.json({ mockup: summary(out.mockup), notes: out.notes }); } catch (err) { fail(res, err); }
});

/** Compare now: the built page beside the approved mockup (advisory). */
router.post('/feature/:goalId/compare', asyncRoute(async (req, res) => {
  try { res.json({ comparison: await compareWithMockup(req.params.goalId) }); }
  catch (err) { res.status(400).json({ error: err instanceof Error ? err.message : String(err) }); }
}));

/** A comparison's picture: the mockup as drawn, the built page, or where they differ. */
router.get('/comparisons/:id/:which', (req, res) => {
  const which = req.params.which === 'mockup.png' ? 'mockup' : req.params.which === 'page.png' ? 'page' : req.params.which === 'diff.png' ? 'diff' : null;
  const file = which ? comparisonShot(req.params.id, which) : '';
  if (!file) return res.status(404).json({ error: 'no such picture' });
  res.sendFile(file);
});

/** The mockup with its page — the dashboard renders it sandboxed. */
router.get('/:id', (req, res) => {
  const m = getMockup(req.params.id);
  if (!m) return res.status(404).json({ error: 'mockup not found' });
  res.json({ mockup: m });
});

/** The page itself, for a cartridge drawing the next round: served under a CSP sandbox, never as the dashboard. */
router.get('/:id/html', (req, res) => {
  const m = getMockup(req.params.id);
  if (!m?.html) return res.status(404).json({ error: 'no mockup page' });
  res.set('Content-Security-Policy', 'sandbox').type('html').send(m.html);
});

router.post('/:id/approve', (req, res) => {
  try { res.json({ mockup: summary(approveMockup(req.params.id)) }); } catch (err) { fail(res, err); }
});

/** Where the cartridge submits the page. */
router.post('/:id/submit', (req, res) => {
  const body = (req.body ?? {}) as { result?: unknown };
  try {
    const out = submitMockup(req.params.id, body.result !== undefined ? body.result : body);
    res.json({ ok: true, status: out.mockup.status, notes: out.notes });
  } catch (err) { fail(res, err); }
});

startMockupComparisons();

export default router;
