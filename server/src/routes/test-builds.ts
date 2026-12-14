/**
 * /api/test-builds — a project's delivery profile, its test builds, and their test sheets
 * (lib/delivery-profile.ts, lib/test-builds.ts, lib/test-sheet.ts). The owner's routes only: a
 * tester never calls any of this — they get a file and send text back.
 *
 *   GET  /projects/:projectId/profile            the delivery profile + the project's repos
 *   PUT  /projects/:projectId/profile            {run?, build?, channel?, smoke?} — a part not named is kept
 *   GET  /projects/:projectId                    the project's test builds, newest first + the one being cut
 *   POST /projects/:projectId/cut                {commit?, release?, force?} — 202 started · 200 a build of this commit exists
 *   POST /projects/:projectId/qa                 {commit?, force?} — "Run QA now": start the app, run the checks, build nothing
 *   GET  /:id                                    one build + what the tester reported as failed
 *   PUT  /:id                                    {release?, url?, note?}
 *   PUT  /:id/items                              {items} — the sheet's items, until it is sent
 *   GET  /:id/sheet                              the test sheet (text/html) — the same bytes as the file
 *   POST /:id/verdict                            {status: sent|passed|failed, note?} — recorded by hand
 *   POST /:id/results                            {block} — the results the tester sent back, pasted
 *   POST /:id/fix-stage                          {failureIds, pilotId?} — failures → a fix stage on the feature
 *   POST /:id/failures/:failureId/dismiss        set one reported failure aside
 *   GET  /projects/:projectId/channel            the payload channel: what testers get now + what was published
 *   POST /:id/publish                            publish the build to the payload channel — 409 {reason} refused · 502 the upload failed
 */
import { Router, type Response } from 'express';
import { asyncRoute } from '../lib/async-route.js';
import db from '../db.js';
import { deliveryProfile, saveDeliveryProfile, DeliveryProfileError } from '../lib/delivery-profile.js';
import { projectRepos } from '../lib/design-system-publish.js';
import {
  cutTestBuild, getTestBuild, listTestBuilds, runningTestBuild, testSheetOf, updateTestBuild, updateTestBuildItems,
  recordTestBuildVerdict, acceptTestResults, openFixStage, dismissTesterFailure, failuresOfBuild, TestBuildError,
} from '../lib/test-builds.js';
import { publishTestBuild, channelState, PublishRefused } from '../lib/payload-channel.js';

const router = Router();

function fail(res: Response, err: unknown): void {
  if (err instanceof PublishRefused) { res.status(err.status).json({ error: err.message, reason: err.reason }); return; }
  if (err instanceof TestBuildError || err instanceof DeliveryProfileError) { res.status(err.status).json({ error: err.message }); return; }
  console.error('[test-builds]', err);
  res.status(500).json({ error: err instanceof Error ? err.message : 'test build failed' });
}

const projectExists = (id: string): boolean => !!db.prepare('SELECT 1 FROM projects WHERE id = ?').get(id);

router.get('/projects/:projectId/profile', (req, res) => {
  if (!projectExists(req.params.projectId)) { res.status(404).json({ error: 'no such project' }); return; }
  res.json({ profile: deliveryProfile(req.params.projectId), repos: projectRepos(req.params.projectId) });
});

router.put('/projects/:projectId/profile', (req, res) => {
  if (!projectExists(req.params.projectId)) { res.status(404).json({ error: 'no such project' }); return; }
  const b = (req.body ?? {}) as Record<string, unknown>;
  try { res.json({ profile: saveDeliveryProfile(req.params.projectId, { run: b.run, build: b.build, channel: b.channel, smoke: b.smoke }) }); }
  catch (err) { fail(res, err); }
});

router.get('/projects/:projectId', (req, res) => {
  if (!projectExists(req.params.projectId)) { res.status(404).json({ error: 'no such project' }); return; }
  res.json({ builds: listTestBuilds(req.params.projectId), running: runningTestBuild(req.params.projectId) });
});

router.get('/projects/:projectId/channel', (req, res) => {
  if (!projectExists(req.params.projectId)) { res.status(404).json({ error: 'no such project' }); return; }
  res.json(channelState(req.params.projectId));
});

router.post('/:id/publish', asyncRoute(async (req, res) => {
  try { res.json(await publishTestBuild(req.params.id)); } catch (err) { fail(res, err); }
}));

for (const [route, qaOnly] of [['cut', false], ['qa', true]] as const) {
  router.post(`/projects/:projectId/${route}`, asyncRoute(async (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    try {
      const r = await cutTestBuild(req.params.projectId, { commit: b.commit, release: qaOnly ? undefined : b.release, force: b.force === true, qaOnly });
      res.status(r.existing ? 200 : 202).json(r);
    } catch (err) { fail(res, err); }
  }));
}

router.get('/:id', (req, res) => {
  const build = getTestBuild(req.params.id);
  if (!build) { res.status(404).json({ error: 'no such test build' }); return; }
  res.json({ build, failures: failuresOfBuild(build.id) });
});

router.put('/:id', (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  try { res.json({ build: updateTestBuild(req.params.id, { release: b.release, url: b.url, note: b.note }) }); } catch (err) { fail(res, err); }
});

router.put('/:id/items', (req, res) => {
  try { res.json({ build: updateTestBuildItems(req.params.id, req.body?.items) }); } catch (err) { fail(res, err); }
});

router.get('/:id/sheet', (req, res) => {
  try {
    const html = testSheetOf(req.params.id);
    // The sheet is a document to hand on: it is served as a file would be, with its own policy and nothing of NeonCore's.
    res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' }).send(html);
  } catch (err) { fail(res, err); }
});

router.post('/:id/verdict', (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  try { res.json({ build: recordTestBuildVerdict(req.params.id, { status: b.status, note: b.note }) }); } catch (err) { fail(res, err); }
});

router.post('/:id/results', (req, res) => {
  try { res.json(acceptTestResults(req.params.id, req.body?.block)); } catch (err) { fail(res, err); }
});

router.post('/:id/fix-stage', (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  try { res.json(openFixStage(req.params.id, { failureIds: b.failureIds, pilotId: b.pilotId })); } catch (err) { fail(res, err); }
});

router.post('/:id/failures/:failureId/dismiss', (req, res) => {
  try { res.json({ failure: dismissTesterFailure(req.params.id, req.params.failureId) }); } catch (err) { fail(res, err); }
});

export default router;
