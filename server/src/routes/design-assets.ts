/**
 * THE DESIGN STAGE, AS ONE SET — lib/design-assets.ts.
 *
 *   GET  /api/design-assets/:projectId          the app's screens, the design system and the architecture, and whether each repo holds them
 *   POST /api/design-assets/:projectId/commit   write design/ into every repo of the project, commit exactly that folder, push
 *   POST /api/design-assets/:projectId/load     a page made elsewhere: { target: app | system | architecture, name, html }
 *   DELETE /api/design-assets/:projectId/pages/:pageId   remove a loaded page
 *   GET  /api/design-assets/pages/:pageId/html  a loaded page, served under a CSP sandbox
 *
 * One feature's screen is loaded through the feature: POST /api/mockups/feature/:goalId/load.
 */
import { Router, type Request, type Response } from 'express';
import { asyncRoute } from '../lib/async-route.js';
import { DesignAssetsError, designAssets, commitDesign } from '../lib/design-assets.js';
import { DesignPageError, PAGE_PARTS, type PagePart, addDesignPage, removeDesignPage, loadArchitecturePage, designPageHtml } from '../lib/design-pages.js';

const router = Router();

function handle(fn: (req: Request, res: Response) => unknown) {
  return asyncRoute(async (req: Request, res: Response) => {
    try {
      const out = await fn(req, res);
      if (out !== undefined && !res.headersSent) res.json(out);
    } catch (err) {
      if (err instanceof DesignAssetsError || err instanceof DesignPageError) return res.status(err.status).json({ error: err.message });
      console.error('[design-assets] route failed:', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}

router.get('/:projectId', handle((req) => designAssets(String(req.params.projectId))));
router.post('/:projectId/commit', handle((req) => commitDesign(String(req.params.projectId))));

router.post('/:projectId/load', handle((req) => {
  const projectId = String(req.params.projectId);
  const target = String((req.body ?? {}).target ?? '');
  let notes: string[];
  if (target === 'architecture') notes = loadArchitecturePage(projectId, req.body).notes;
  else if ((PAGE_PARTS as readonly string[]).includes(target)) notes = addDesignPage(projectId, target as PagePart, req.body).notes;
  else if (target === 'feature') throw new DesignPageError('a feature\'s screen is loaded through the feature: POST /api/mockups/feature/<id>/load');
  else throw new DesignPageError(`"target" is one of: app, system, architecture`);
  return { notes, assets: designAssets(projectId) };
}));

router.delete('/:projectId/pages/:pageId', handle((req) => {
  removeDesignPage(String(req.params.projectId), String(req.params.pageId));
  return { assets: designAssets(String(req.params.projectId)) };
}));

router.get('/pages/:pageId/html', handle((req, res) => {
  const html = designPageHtml(String(req.params.pageId));
  if (!html) throw new DesignPageError('no such page', 404);
  res.set('Content-Security-Policy', 'sandbox').type('html').send(html);
}));

export default router;
