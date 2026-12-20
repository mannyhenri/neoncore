/**
 * THE EMAIL INTAKE API — docs/plans/email-intake.md.
 *
 *   GET  /api/mail                       settings, status, the projects a subject may name, what waits to be routed, recent mail
 *   PUT  /api/mail                       change the settings (the password is the NAME of an environment variable)
 *   POST /api/mail/check                 visit the mailbox now
 *   POST /api/mail/messages/:id/route    file a waiting message by hand: { projectId, kind: 'bug' | 'feature' }
 *   POST /api/mail/messages/:id/dismiss  it is not work
 */
import { Router, type Request, type Response } from 'express';
import { asyncRoute } from '../lib/async-route.js';
import { TriageError } from '../lib/triage/types.js';
import {
  MailError, dismissMail, getMailSettings, listMail, liveProjects, mailStatus, pollMailbox, routeByHand, updateMailSettings, type MailRecord,
} from '../lib/mail/intake.js';

const router = Router();

function handle(fn: (req: Request, res: Response) => unknown) {
  return asyncRoute(async (req: Request, res: Response) => {
    try {
      const out = await fn(req, res);
      if (out !== undefined && !res.headersSent) res.json(out);
    } catch (err) {
      if (err instanceof MailError || err instanceof TriageError) return res.status(err.status).json({ error: err.message });
      console.error('[mail] route failed:', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}

/** A message as the dashboard lists it: the start of its text is enough to recognise it. */
const brief = (m: MailRecord) => ({ ...m, text: m.text.slice(0, 1200), files: m.files.map((f) => ({ name: f.name, type: f.type, size: f.size })) });
const overview = () => ({
  settings: getMailSettings(), status: mailStatus(),
  projects: liveProjects().map((p) => ({ id: p.id, name: p.name })),
  waiting: listMail({ outcome: 'unrouted', limit: 100 }).map(brief),
  recent: listMail({ limit: 40 }).filter((m) => m.direction === 'in').map(brief),
});

router.get('/', handle(() => overview()));
router.put('/', handle((req) => { updateMailSettings((req.body ?? {}) as Record<string, unknown>); return overview(); }));
router.post('/check', handle(() => pollMailbox()));
router.post('/messages/:id/route', handle((req) => routeByHand(Number(req.params.id), String(req.body?.projectId ?? ''), req.body?.kind).then(brief)));
router.post('/messages/:id/dismiss', handle((req) => brief(dismissMail(Number(req.params.id)))));

export default router;
