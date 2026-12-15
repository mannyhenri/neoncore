/**
 * What the tester loop asks of the OWNER, as Needs-you items (lib/needs-you.ts). Derived from the
 * rows on every call, like the rest of Needs-you:
 *   · an item NeonCore could not classify (its cartridge failed or there is none) — retry it;
 *   · a tester's question nobody has answered yet;
 *   · a tester's reply in a "needs info" thread, waiting on the owner.
 *   · a bug or change nobody has decided on: the owner decides what it becomes — plan a fix, a
 *     learning issue (a how-to for the tester), or won't fix. Nothing becomes a feature without them.
 *     The line says how many testers it is confirmed by, so the trends are decided first.
 */
import db from '../../db.js';
import type { NeedsYouItem } from '../needs-you.js';
import { listFeedback, messagesOf } from './store.js';
import { listGroups, groupStatus, FINAL_STATUSES, feedbackOfGroupCount } from './groups.js';
import { groupReach } from './briefs.js';

export function testerNeedsYou(): NeedsYouItem[] {
  const projects = db.prepare('SELECT p.project_id, COALESCE(pr.name, \'\') AS name FROM tester_projects p LEFT JOIN projects pr ON pr.id = p.project_id').all() as { project_id: string; name: string }[];
  const out: NeedsYouItem[] = [];
  for (const p of projects) {
    const base = { projectId: p.project_id, goalId: '', pilotId: '', workflowId: '' };
    const groups = new Map(listGroups(p.project_id).map((g) => [g.id, g]));
    for (const f of listFeedback(p.project_id, 500)) {
      const g = f.groupId ? groups.get(f.groupId) : undefined;
      if (g && FINAL_STATUSES.has(groupStatus(g))) continue;
      if (f.state === 'failed') {
        out.push({ ...base, key: `tester:${f.id}:failed`, kind: 'feedback', title: `Tester feedback · ${p.name}`,
          what: `Could not sort this feedback (${f.error || 'no answer'}): "${f.note.slice(0, 120)}" — retry it from the project's Testers tab.`, since: f.updatedAt });
        continue;
      }
      const thread = messagesOf(f.id);
      const last = thread[thread.length - 1];
      if (last?.author === 'tester') {
        out.push({ ...base, key: `tester:${f.id}:reply:${last.id}`, kind: 'feedback', title: `Tester reply · ${p.name}`,
          what: `A tester answered your question: "${last.text.slice(0, 160)}"`, since: last.createdAt });
      }
    }
    for (const g of groups.values()) {
      if ((g.kind === 'bug' || g.kind === 'change') && g.status === 'open' && !g.pilotId) {
        const r = groupReach(g.id);
        const who = r.spread === 'several' ? `Confirmed by ${r.testers} testers` : 'One tester';
        const against = r.worksFor ? `, ${r.worksFor} say it works for them` : '';
        const why = g.cause === 'usage' ? ' — looks like how it was used' : g.cause === 'defect' ? ' — looks like a defect' : '';
        out.push({ ...base, key: `tester:group:${g.id}:decide`, kind: 'feedback', title: `Tester ${g.kind} · ${p.name}`,
          what: `${who}${against}${why}: ${g.title} — decide in the project's Testers tab: plan a fix, a learning issue, or won't fix.`, since: g.createdAt });
        continue;
      }
      if (g.kind !== 'question' || g.status !== 'open') continue;
      const answered = db.prepare(`SELECT 1 FROM tester_messages m JOIN tester_feedback f ON f.id = m.feedback_id WHERE f.group_id = ? AND m.author = 'owner' LIMIT 1`).get(g.id);
      if (answered) continue;
      out.push({ ...base, key: `tester:group:${g.id}:question`, kind: 'feedback', title: `Tester question · ${p.name}`,
        what: `${feedbackOfGroupCount(g.id) > 1 ? `${feedbackOfGroupCount(g.id)} testers ask` : 'A tester asks'}: ${g.title} — answer it from the project's Testers tab.`, since: g.createdAt });
    }
  }
  return out;
}
