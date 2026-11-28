/**
 * CODEATLAS API — docs/codeatlas-map/plan.md, mounted at /api/atlas behind the fleet token.
 *   GET    /               the maps (rows only: listing never maps and never opens an atlas)
 *   POST   /               {path} | {machineId, path} | {gitUrl} → map it (the same source is the same map)
 *   GET    /:id            open: re-maps first when the repo moved on since the map was built
 *   POST   /:id/refresh    map it again (only what changed is re-read)
 *   DELETE /:id            remove the atlas file, any git-URL clone and the row
 *   GET    /:id/starmap    the starmap of a ready map (docs/codeatlas-starmap): read-only; 404 unknown, 409 not ready
 * Meaning (docs/codeatlas-meaning; contract: acceptance/codeatlas-meaning/helpers.ts):
 *   POST   /:id/meaning/estimate               → 201 estimate; starts nothing
 *   POST   /:id/meaning/estimate/:eid/cancel   → that estimate can never run
 *   POST   /:id/meaning/run {estimateId}       → 202 run (?wait=1: 200 once it ended)
 *   GET    /:id/meaning/runs/:runId · GET /:id/meaning (summaries, concepts, stale)
 *   POST   /meaning/submit                     what the cartridge's neoncore_submit_atlas_meaning calls
 *   POST   /:id/ask {question}                 → 202 Ask (?wait=1: 200 once answered or failed) · GET /:id/ask/:askId
 *   POST   /ask/submit                         what the cartridge's neoncore_submit_atlas_answer calls
 * `?wait=1` on POST, GET /:id and refresh answers once the map is ready or failed; without it the
 * answer is immediate (202 while mapping). Nothing maps in the background.
 */
import fs from 'fs';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { asyncRoute } from '../lib/async-route.js';
import { AtlasError, checkSource, createMap, deleteMapRow, getMap, listMaps, type AtlasMap, type AtlasSource } from '../lib/atlas/store.js';
import { cancelJob, jobFor } from '../lib/atlas/jobs.js';
import { SOURCE_HANDLERS } from '../lib/atlas/sources.js';
import { startMap } from '../lib/atlas/start.js';
import { impactFor, impactStatus, targetOf } from '../lib/atlas/impact.js';
import { atlasFilesOf } from '../lib/atlas/paths.js';
import { buildStarmap, StarmapUnavailable } from '../lib/atlas/starmap.js';
import { cancelEstimate, endMeaningFor, estimate, getRun, meaningOf, MeaningError, startRun, submitBatch } from '../lib/atlas/meaning.js';
import { askQuestion, endAsksFor, getAsk, submitAnswer } from '../lib/atlas/ask.js';

const router = Router();

/** A request body as a source: gitUrl → git, machineId → machine, else a folder path. */
export function bodyToSource(body: Record<string, unknown>): AtlasSource {
  const b = body ?? {};
  if (b.gitUrl !== undefined) return checkSource({ kind: 'git', gitUrl: String(b.gitUrl ?? '') });
  if (b.machineId !== undefined) return checkSource({ kind: 'machine', machineId: String(b.machineId ?? ''), path: String(b.path ?? '') });
  return checkSource({ kind: 'path', path: typeof b.path === 'string' ? b.path : '' });
}

const wants = (req: Request) => req.query.wait === '1' || req.query.wait === 'true';

const start = startMap; // lib/atlas/start.ts: one place starts a map, for the routes and the impact service

/** Answer with the finished map (wait) or the current row (202 while a job runs). */
async function answer(req: Request, res: Response, id: string, job: Promise<AtlasMap> | undefined): Promise<void> {
  if (job && wants(req)) { res.status(200).json(await job); return; }
  const now = getMap(id);
  if (!now) { res.status(404).json({ error: 'no such map' }); return; }
  res.status(jobFor(id) ? 202 : 200).json(now);
}

router.get('/', (_req, res) => { res.json(listMaps()); });

// ── meaning ──────────────────────────────────────────────────────────────────────────────────
router.post('/meaning/submit', asyncRoute(async (req, res) => { res.json(await submitBatch(req.body ?? {})); }));
router.post('/ask/submit', asyncRoute(async (req, res) => { res.json(await submitAnswer(req.body ?? {})); }));

router.post('/:id/ask', asyncRoute(async (req, res) => {
  const { ask, done } = await askQuestion(String(req.params.id), req.body?.question);
  if (wants(req)) { res.status(200).json(await done); return; }
  res.status(202).json(ask);
}));

router.get('/:id/ask/:askId', (req, res) => { res.json(getAsk(String(req.params.id), String(req.params.askId))); });

router.post('/:id/meaning/estimate', asyncRoute(async (req, res) => { res.status(201).json(await estimate(String(req.params.id))); }));

router.post('/:id/meaning/estimate/:eid/cancel', (req, res) => {
  cancelEstimate(String(req.params.id), String(req.params.eid));
  res.json({ ok: true });
});

router.post('/:id/meaning/run', asyncRoute(async (req, res) => {
  const { run, done } = await startRun(String(req.params.id), req.body?.estimateId);
  if (wants(req)) { res.status(200).json(await done); return; }
  res.status(202).json(run);
}));

router.get('/:id/meaning/runs/:runId', (req, res) => { res.json(getRun(String(req.params.id), String(req.params.runId))); });

router.get('/:id/meaning', asyncRoute(async (req, res) => { res.json(await meaningOf(String(req.params.id))); }));

// ── change impact (lib/atlas/impact.ts): one change input → ImpactResult; the MCP tool calls /impact ──
async function impactAnswer(res: Response, run: () => Promise<unknown>): Promise<void> {
  try { res.json(await run()); } catch (err) {
    const status = await impactStatus(err);
    if (status === 500) throw err;
    res.status(status).json({ error: (err as Error).message });
  }
}
router.post('/impact', asyncRoute(async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  await impactAnswer(res, async () => impactFor(targetOf(body), body));
}));
router.post('/:id/impact', asyncRoute(async (req, res) => {
  await impactAnswer(res, async () => impactFor({ mapId: String(req.params.id) }, (req.body ?? {}) as Record<string, unknown>));
}));

router.post('/', asyncRoute(async (req, res) => {
  const map = createMap(bodyToSource(req.body));
  await answer(req, res, map.id, start(map));
}));

router.get('/:id', asyncRoute(async (req, res) => {
  const map = getMap(String(req.params.id));
  if (!map) { res.status(404).json({ error: 'no such map' }); return; }
  let job = jobFor(map.id);
  if (!job && map.status === 'ready') {
    // Re-map only when the repo moved on; a fingerprint that cannot be read means it may have.
    let current: string | null;
    try { current = await SOURCE_HANDLERS[map.source.kind].fingerprint(map); } catch { current = ''; }
    if (current !== null && current !== map.fingerprint) job = start(map);
  }
  await answer(req, res, map.id, job);
}));

router.get('/:id/starmap', asyncRoute(async (req, res) => {
  const map = getMap(String(req.params.id));
  if (!map) { res.status(404).json({ error: 'no such map' }); return; }
  try {
    res.json(await buildStarmap(map));
  } catch (err) {
    if (err instanceof StarmapUnavailable) { res.status(err.status).json({ error: err.message }); return; }
    throw err;
  }
}));

router.post('/:id/refresh', asyncRoute(async (req, res) => {
  const map = getMap(String(req.params.id));
  if (!map) { res.status(404).json({ error: 'no such map' }); return; }
  await answer(req, res, map.id, start(map));
}));

router.delete('/:id', asyncRoute(async (req, res) => {
  const map = getMap(String(req.params.id));
  if (!map) { res.status(404).json({ error: 'no such map' }); return; }
  cancelJob(map.id); // a running map is stopped, not waited out
  await jobFor(map.id)?.catch(() => undefined); // never delete under a running worker
  // Its meaning run and questions end, and their cartridges stop, before its files go.
  await Promise.all([endMeaningFor(map.id), endAsksFor(map.id)]);
  await SOURCE_HANDLERS[map.source.kind].remove(map);
  for (const f of atlasFilesOf(map.atlasFile)) await fs.promises.rm(f, { force: true });
  deleteMapRow(map.id);
  res.status(204).end();
}));

// A bad source is the caller's mistake: 400 with the reason, as JSON, wherever this router is mounted.
router.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (err instanceof AtlasError && !res.headersSent) { res.status(400).json({ error: err.message }); return; }
  if (err instanceof MeaningError && !res.headersSent) { res.status(err.status).json({ error: err.message }); return; }
  next(err);
});

export default router;
