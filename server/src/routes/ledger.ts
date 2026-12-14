/**
 * The verification ledger and the time measurements, read-only.
 *
 *   GET /api/ledger/pilots/:pilotId                          one feature's ledger (lib/verification-ledger.ts)
 *   GET /api/ledger/features/:goalId                         the same, for the feature's current pipeline
 *   GET /api/ledger/pilots/:pilotId/entries/:entryId/output  an entry's output (or a claim's full text), on demand
 *   GET /api/ledger/stats/pilots/:pilotId                    checks ran/reused + time per stage, one feature
 *   GET /api/ledger/stats/epics/:epicId                      the same over an epic
 *   GET /api/ledger/stats/projects/:projectId                the same over a project
 *   GET /api/ledger/time/workflows/:workflowId               each step's wall time: agent-active vs waiting
 */
import { Router } from 'express';
import db from '../db.js';
import { ledgerFor, ledgerOutput } from '../lib/verification-ledger.js';
import { checkStats, recentChecks } from '../lib/check-results.js';
import { pilotTime, epicTime, projectTime, workflowTime } from '../lib/step-time.js';

const router = Router();

const limitOf = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.round(n), 1000) : 200;
};
const exists = (table: 'epics' | 'projects' | 'workflows', id: string): boolean => !!db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id);

router.get('/pilots/:pilotId', (req, res) => {
  const ledger = ledgerFor(req.params.pilotId);
  if (!ledger) return res.status(404).json({ error: 'no such pipeline' });
  res.json(ledger);
});

router.get('/features/:goalId', (req, res) => {
  // The pipeline being worked, else the latest one the feature had.
  const pilot = db.prepare(`SELECT id FROM goal_pilots WHERE goal_id = ?
    ORDER BY (phase NOT IN ('completed', 'cancelled')) DESC, created_at DESC LIMIT 1`).get(req.params.goalId) as { id: string } | undefined;
  const ledger = pilot ? ledgerFor(pilot.id) : null;
  if (!ledger) return res.status(404).json({ error: 'this feature has no pipeline' });
  res.json(ledger);
});

router.get('/pilots/:pilotId/entries/:entryId/output', (req, res) => {
  const out = ledgerOutput(req.params.pilotId, req.params.entryId);
  if (!out) return res.status(404).json({ error: 'no such entry in this ledger' });
  res.json(out);
});

router.get('/stats/pilots/:pilotId', (req, res) => {
  const time = pilotTime(req.params.pilotId);
  if (!time) return res.status(404).json({ error: 'no such pipeline' });
  const scope = { pilotId: req.params.pilotId };
  res.json({ scope: { kind: 'pilot', id: req.params.pilotId }, checkStats: checkStats(scope), recentChecks: recentChecks(scope, limitOf(req.query.limit)), time });
});

router.get('/stats/epics/:epicId', (req, res) => {
  if (!exists('epics', req.params.epicId)) return res.status(404).json({ error: 'no such epic' });
  const scope = { epicId: req.params.epicId };
  res.json({ scope: { kind: 'epic', id: req.params.epicId }, checkStats: checkStats(scope), recentChecks: recentChecks(scope, limitOf(req.query.limit)), time: epicTime(req.params.epicId) });
});

router.get('/stats/projects/:projectId', (req, res) => {
  if (!exists('projects', req.params.projectId)) return res.status(404).json({ error: 'no such project' });
  const scope = { projectId: req.params.projectId };
  res.json({ scope: { kind: 'project', id: req.params.projectId }, checkStats: checkStats(scope), recentChecks: recentChecks(scope, limitOf(req.query.limit)), time: projectTime(req.params.projectId) });
});

router.get('/time/workflows/:workflowId', (req, res) => {
  if (!exists('workflows', req.params.workflowId)) return res.status(404).json({ error: 'no such workflow' });
  res.json(workflowTime(req.params.workflowId));
});

export default router;
