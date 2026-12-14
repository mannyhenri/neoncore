/**
 * GET /api/needs-you — everything waiting on the person right now (lib/needs-you.ts). Derived from
 * state on every call, so the dashboard shows it whether or not it saw the notification.
 * POST /api/needs-you/dismiss {key} — clear one item without acting on it (while the same thing waits).
 */
import { Router } from 'express';
import { needsYou, dismissNeedsYou } from '../lib/needs-you.js';

const router = Router();
router.get('/', (_req, res) => { res.json(needsYou()); });
router.post('/dismiss', (req, res) => {
  const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
  if (!key) { res.status(400).json({ error: 'key is required' }); return; }
  if (!dismissNeedsYou(key)) { res.status(404).json({ error: 'nothing with that key is waiting' }); return; }
  res.json({ ok: true });
});
export default router;
