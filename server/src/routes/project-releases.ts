/**
 * /api/project-releases — what the cartridge answers when a project is released to production
 * (lib/release-plan.ts).
 *
 * The cartridge SUBMITS the plan it explored (`neoncore_submit_release_plan`) — which stores
 * options and runs nothing — and, once the person clicked one, REPORTS how that release went
 * (`neoncore_report_release`). Asking for the plan and clicking an option are
 * POST /api/projects/:id/release-plan and POST /api/projects/:id/releases.
 */
import { Router } from 'express';
import { getPlan, planPrompt, submitPlan, reportRelease, ReleaseError } from '../lib/release-plan.js';
import { docsChanged } from '../lib/project-docs.js';

const router = Router();

function fail(res: import('express').Response, err: unknown) {
  if (err instanceof ReleaseError) return res.status(err.status).json({ error: err.message });
  throw err;
}

/** What the cartridge was asked, verbatim. */
router.get('/plans/:id/prompt', (req, res) => {
  if (!getPlan(req.params.id)) return res.status(404).json({ error: 'release plan request not found' });
  res.json({ prompt: planPrompt(req.params.id) });
});

/** Where the cartridge submits the options. Stores them; runs nothing. */
router.post('/plans/:id/submit', (req, res) => {
  const body = (req.body ?? {}) as { result?: unknown };
  try {
    const { plan, notes } = submitPlan(req.params.id, body.result !== undefined ? body.result : body);
    res.json({ ok: true, status: plan.status, options: plan.options.length, notes });
  } catch (err) { fail(res, err); }
});

/** How the release went. One that went out stamps the unreleased changelog entries with its version. */
router.post('/:id/report', (req, res) => {
  try {
    const release = reportRelease(req.params.id, (req.body ?? {}) as Record<string, unknown>);
    if (release.shipped > 0) docsChanged(release.projectId);
    res.json({ ok: true, status: release.status, shipped: release.shipped });
  } catch (err) { fail(res, err); }
});

export default router;
