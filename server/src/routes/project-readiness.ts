/**
 * PROJECT SETUP: ONE READINESS LIST — lib/project-readiness.ts.
 *
 *   GET /api/project-readiness/:projectId   every set-once setting of the project: ready or not, and the stage a missing one blocks
 */
import { Router, type Request, type Response } from 'express';
import { asyncRoute } from '../lib/async-route.js';
import { ReadinessError, projectReadiness } from '../lib/project-readiness.js';

const router = Router();

function handle(fn: (req: Request, res: Response) => unknown) {
  return asyncRoute(async (req: Request, res: Response) => {
    try {
      const out = await fn(req, res);
      if (out !== undefined && !res.headersSent) res.json(out);
    } catch (err) {
      if (err instanceof ReadinessError) return res.status(err.status).json({ error: err.message });
      console.error('[project-readiness] route failed:', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}

router.get('/:projectId', handle((req) => projectReadiness(String(req.params.projectId))));

export default router;
