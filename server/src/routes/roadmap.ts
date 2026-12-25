/**
 * The roadmap of a project: vision → epics → features on a timeline (lib/roadmap.ts).
 *
 *   GET    /api/roadmap/:projectId                the chart
 *   PUT    /api/roadmap/:projectId/vision         { vision }
 *   POST   /api/roadmap/:projectId/epics          { name, outcome?, icon?, targetDate?, dependsOn? }
 *   PUT    /api/roadmap/:projectId/epics/order    { ids }
 *   PUT    /api/roadmap/epics/:epicId             { name?, outcome?, icon?, targetDate?, dependsOn?, qaPassed? }
 *   DELETE /api/roadmap/epics/:epicId             its features stay, in no epic
 *   PUT    /api/roadmap/features/:featureId       { epicId?, startDate?, targetDate?, dependsOn? }
 *   GET    /api/roadmap/features/:featureId/needs  what it needs first: chosen, still missing, and what can be chosen
 *   POST   /api/roadmap/:projectId/list/start   { agentId }  Run the list: every feature, one after another (lib/list-run.ts)
 *   POST   /api/roadmap/:projectId/list/stop    nothing more starts; the feature under way carries on
 *
 * Every write answers with the project's chart as it now is.
 */
import { Router, type Response } from 'express';
import db from '../db.js';
import {
  chartOf, setVision, createEpic, updateEpic, removeEpic, reorderEpics, planFeature, RoadmapError, setEpicQa,
  unmetNeeds, notYetMessage, needsCandidates,
} from '../lib/roadmap.js';
import { startEpic, stopEpic, breakDownEpic, startEpicRunSweep } from '../lib/epic-run.js';
import { startListRun, stopListRun, listRunOf, listRunning, startListRunSweep } from '../lib/list-run.js';
import { projectRepoSet } from '../lib/project-agents.js';
import { startLightspeed } from '../lib/epic-lightspeed.js';
import { setProjectPromise } from '../lib/promise.js';
import { deliveryReading, resetBaseline, deliveryCsv, type Period } from '../lib/delivery-score.js';

const router = Router();

function fail(res: Response, err: unknown): void {
  if (err instanceof RoadmapError) { res.status(err.status).json({ error: err.message }); return; }
  console.error('[roadmap]', err);
  res.status(500).json({ error: 'the roadmap could not be changed' });
}
function chart(res: Response, projectId: string): void {
  const c = chartOf(projectId);
  if (!c) { res.status(404).json({ error: 'Project not found' }); return; }
  // projectRepos: the repos whose cartridges may run this project's work (lib/project-agents.ts).
  // A running epic (Start epic, Lightspeed) carries each feature's place in its pipeline, so the card
  // shows how far the run has got — not only which feature it is on.
  const epics = c.epics.map((e) => (e.run?.running ? { ...e, runProgress: e.features.map((f) => featureProgress(f.id, f.name)) } : e));
  res.json({ ...c, epics, listRun: listRunOf(projectId), projectRepos: [...projectRepoSet(projectId)] });
}
/** Where a feature of a running epic stands: its pilot's phase and current stage, and what it waits on. */
function featureProgress(goalId: string, name: string): { id: string; name: string; phase: string; stage: string; attention: string } {
  const p = db.prepare('SELECT id, phase, attention FROM goal_pilots WHERE goal_id = ? ORDER BY created_at DESC LIMIT 1').get(goalId) as
    { id: string; phase: string; attention: string } | undefined;
  if (!p) return { id: goalId, name, phase: 'not started', stage: '', attention: '' };
  const st = db.prepare("SELECT title, status FROM goal_pilot_stages WHERE pilot_id = ? AND status NOT IN ('pending', 'completed', 'skipped', 'cancelled') ORDER BY position LIMIT 1").get(p.id) as
    { title: string; status: string } | undefined;
  return { id: goalId, name, phase: p.phase, stage: st ? `${st.title} (${st.status})` : '', attention: p.attention || '' };
}
const projectOfEpic = (epicId: string) =>
  (db.prepare('SELECT project_id FROM epics WHERE id = ?').get(epicId) as { project_id?: string } | undefined)?.project_id ?? '';
const projectOfFeature = (goalId: string) =>
  (db.prepare('SELECT project_id FROM goals WHERE id = ?').get(goalId) as { project_id?: string } | undefined)?.project_id ?? '';

router.put('/epics/:epicId', (req, res) => {
  try {
    const p = projectOfEpic(req.params.epicId);
    const { qaPassed, ...rest } = (req.body ?? {}) as Record<string, unknown>;
    if (qaPassed !== undefined) setEpicQa(req.params.epicId, qaPassed);
    if (Object.keys(rest).length > 0) updateEpic(req.params.epicId, rest);
    chart(res, p);
  } catch (err) { fail(res, err); }
});
/** Break this epic into features: a plan proposal for this epic, reviewed in the Roadmap's plan review. */
router.post('/epics/:epicId/breakdown', (req, res) => {
  try { res.status(202).json(breakDownEpic(req.params.epicId, String((req.body ?? {}).agentId ?? '').trim())); } catch (err) { fail(res, err); }
});
/** Start epic: its features start one after another, in roadmap order, with this planner. */
const refuseWhileListRuns = (epicId: string) => {
  if (listRunning(projectOfEpic(epicId))) throw new RoadmapError('the list is running on this project — switch it off to start one epic', 409);
};
router.post('/epics/:epicId/start', (req, res) => {
  try { refuseWhileListRuns(req.params.epicId); startEpic(req.params.epicId, String((req.body ?? {}).agentId ?? '').trim()); chart(res, projectOfEpic(req.params.epicId)); } catch (err) { fail(res, err); }
});
/** Lightspeed: the criteria of the whole epic once, then every feature without stopping (lib/epic-lightspeed.ts). */
router.post('/epics/:epicId/lightspeed', (req, res) => {
  try { refuseWhileListRuns(req.params.epicId); startLightspeed(req.params.epicId, String((req.body ?? {}).agentId ?? '').trim()); chart(res, projectOfEpic(req.params.epicId)); } catch (err) { fail(res, err); }
});
router.post('/epics/:epicId/stop', (req, res) => {
  try { stopEpic(req.params.epicId); chart(res, projectOfEpic(req.params.epicId)); } catch (err) { fail(res, err); }
});
startEpicRunSweep();

/** Run the list: the project's features one after another, in list order, with this planner. */
router.post('/:projectId/list/start', (req, res) => {
  try { startListRun(req.params.projectId, String((req.body ?? {}).agentId ?? '').trim()); chart(res, req.params.projectId); } catch (err) { fail(res, err); }
});
router.post('/:projectId/list/stop', (req, res) => {
  try { stopListRun(req.params.projectId); chart(res, req.params.projectId); } catch (err) { fail(res, err); }
});
startListRunSweep();

router.delete('/epics/:epicId', (req, res) => {
  try { const p = projectOfEpic(req.params.epicId); removeEpic(req.params.epicId); chart(res, p); } catch (err) { fail(res, err); }
});
router.get('/features/:featureId/needs', (req, res) => {
  const unmet = unmetNeeds(req.params.featureId);
  if (!unmet) { res.status(404).json({ error: 'feature not found' }); return; }
  const row = db.prepare('SELECT depends_on FROM goals WHERE id = ?').get(req.params.featureId) as { depends_on?: string } | undefined;
  let chosen: string[] = [];
  try { const v = JSON.parse(String(row?.depends_on || '[]')); chosen = Array.isArray(v) ? v.map(String) : []; } catch { chosen = []; }
  res.json({ chosen, unmet, message: notYetMessage(unmet), candidates: needsCandidates(req.params.featureId) });
});
router.put('/features/:featureId', (req, res) => {
  try { planFeature(req.params.featureId, req.body ?? {}); chart(res, projectOfFeature(req.params.featureId)); } catch (err) { fail(res, err); }
});

router.get('/:projectId', (req, res) => chart(res, req.params.projectId));

// THE DELIVERY SCORE (lib/delivery-score.ts): the reading of a period, its CSV, and a person resetting the baseline.
const periodOf = (q: Record<string, unknown>): Period => ({
  ...(typeof q.from === 'string' && q.from ? { from: q.from } : {}),
  ...(typeof q.to === 'string' && q.to ? { to: q.to } : {}),
});
router.get('/:projectId/delivery-score', (req, res) => {
  try { res.json(deliveryReading(req.params.projectId, periodOf(req.query))); } catch (err) { fail(res, err); }
});
router.get('/:projectId/delivery-score.csv', (req, res) => {
  try {
    const period = periodOf(req.query);
    const { from, to } = deliveryReading(req.params.projectId, period);
    const text = deliveryCsv(req.params.projectId, period);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="delivery-score-${from}-to-${to}.csv"`);
    res.send(text);
  } catch (err) { fail(res, err); }
});
router.post('/:projectId/delivery-score/baseline/reset', (req, res) => {
  try { resetBaseline(req.params.projectId); res.json(deliveryReading(req.params.projectId, periodOf((req.body ?? {}) as Record<string, unknown>))); } catch (err) { fail(res, err); }
});
router.put('/:projectId/vision', (req, res) => {
  try { setVision(req.params.projectId, req.body?.vision); chart(res, req.params.projectId); } catch (err) { fail(res, err); }
});
router.put('/:projectId/promise', (req, res) => {
  try {
    if (!db.prepare('SELECT 1 FROM projects WHERE id = ?').get(req.params.projectId)) return res.status(404).json({ error: 'Project not found' });
    setProjectPromise(req.params.projectId, req.body?.promise); chart(res, req.params.projectId);
  } catch (err) { fail(res, err); }
});
router.post('/:projectId/epics', (req, res) => {
  try { createEpic(req.params.projectId, req.body ?? {}); chart(res, req.params.projectId); } catch (err) { fail(res, err); }
});
router.put('/:projectId/epics/order', (req, res) => {
  try { reorderEpics(req.params.projectId, req.body?.ids); chart(res, req.params.projectId); } catch (err) { fail(res, err); }
});

export default router;
