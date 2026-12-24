/**
 * THE REQUESTS NOBODY WATCHED — a cartridge that ends its turn without answering leaves its
 * request waiting for ever. It refused in its terminal, answered in chat instead of calling the
 * tool, or gave up: NeonCore hears none of that. QA, triage, design requests, the Goal Pilot and
 * tester sorting each fail such a request (`*WentSilent`). The first seven kinds below had no watcher,
 * so a goal briefing sent to a cartridge that declined it showed "asking" until the person
 * cancelled it (test/silent-requests.test.ts).
 *
 * One sweep, one rule — the same one the other watchers use: the cartridge went offline, or its
 * turn ended after the request reached it, and nothing since for PLANNER_SILENT_MS. The failure
 * carries the cartridge's last words, because its reason is usually right there.
 */
import db from '../db.js';
import { PLANNER_SILENT_MS, TURN_END_ENGINES, waitingOnAPerson } from './goal-pilot-runner.js';
import { failObjectiveBriefing, failScout } from './objectives.js';
import { failBriefing } from './briefing.js';
import { failImport } from './project-import.js';
import { failMockup } from './mockups.js';
import { failDraft } from './goal-draft.js';
import { failDecomposition } from './goal-decomposition.js';
import { failPlan, failRelease } from './release-plan.js';

export interface WatchedRequest {
  /** What the person calls it. */
  name: string;
  table: string;
  /** The status that waits on the cartridge, and the one it moves to once answered. */
  waiting: string;
  answered: string;
  /** The column that holds when the request was last sent. */
  sent: string;
  fail: (id: string, error: string) => void;
}

export const WATCHED_REQUESTS: readonly WatchedRequest[] = [
  { name: 'goal briefing', table: 'objective_briefings', waiting: 'asking', answered: 'answering', sent: 'updated_at', fail: failObjectiveBriefing },
  { name: 'scout', table: 'objective_reports', waiting: 'researching', answered: 'ready', sent: 'updated_at', fail: failScout },
  { name: 'mission briefing', table: 'briefings', waiting: 'asking', answered: 'answering', sent: 'updated_at', fail: failBriefing },
  { name: 'project import', table: 'project_imports', waiting: 'pending', answered: 'ready', sent: 'COALESCE(dispatched_at, created_at)', fail: failImport },
  { name: 'mockup', table: 'mockups', waiting: 'pending', answered: 'ready', sent: 'created_at', fail: failMockup },
  { name: 'feature draft', table: 'goal_drafts', waiting: 'pending', answered: 'ready', sent: 'created_at', fail: failDraft },
  { name: 'feature breakdown', table: 'goal_decompositions', waiting: 'pending', answered: 'ready', sent: 'created_at', fail: failDecomposition },
  { name: 'release plan', table: 'project_release_plans', waiting: 'pending', answered: 'ready', sent: 'COALESCE(dispatched_at, created_at)', fail: failPlan },
  { name: 'release', table: 'project_releases', waiting: 'running', answered: 'done', sent: 'COALESCE(dispatched_at, created_at)', fail: failRelease },
];

/**
 * When the request reached the cartridge. Sent to a busy cartridge it sits in NeonCore's queue
 * first: `null` while it is still there, and the moment the queue handed it over after that. The
 * turn that ended in between was the earlier work's, not this request's.
 */
function reachedAt(agentId: string, sent: string): string | null {
  const item = db.prepare(`SELECT status, started_at FROM queue_items
                           WHERE kind = 'prompt' AND targets_json LIKE ? AND created_at >= ? ORDER BY created_at LIMIT 1`)
    .get(`%"${agentId}"%`, new Date(Date.parse(sent) - 5000).toISOString()) as { status?: string; started_at?: string | null } | undefined;
  if (!item) return sent;
  if (item.status === 'queued' || !item.started_at) return null;
  return item.started_at;
}

/** Has the cartridge finished, without answering, a request sent to it at `sent`? */
export function cartridgeWentSilent(agentId: string, sent: string, now = Date.now()): boolean {
  if (!agentId || !sent) return false;
  const since = reachedAt(agentId, sent);
  if (!since || now - Date.parse(since) < PLANNER_SILENT_MS) return false;
  const agent = db.prepare('SELECT status, agent_type, turn_ended_at FROM agents WHERE id = ?').get(agentId) as
    { status?: string; agent_type?: string; turn_ended_at?: string } | undefined;
  if (agent?.status === 'working' || waitingOnAPerson(agentId, agent)) return false;   // still at it, or asking something
  if (agent && agent.status !== 'offline' && TURN_END_ENGINES.has(agent.agent_type || 'claude')) {
    const ended = Date.parse(agent.turn_ended_at || '');
    if (!(ended >= Date.parse(since))) return false;   // its turn has not ended since: mid-tool, not finished
  }
  const last = (db.prepare('SELECT MAX(timestamp) AS t FROM activity WHERE agent_id = ?').get(agentId) as { t?: string | null }).t;
  if (last && now - Date.parse(last) < PLANNER_SILENT_MS) return false;
  return true;
}

/** What the cartridge last said, to go with "finished without answering". */
export function lastWordsOf(agentId: string): string {
  const said = ((db.prepare('SELECT last_message FROM agents WHERE id = ?').get(agentId) as { last_message?: string } | undefined)?.last_message ?? '')
    .replace(/\s+/g, ' ').trim();
  if (!said) return '';
  return ` — it said: "${said.length > 400 ? `${said.slice(0, 400)}…` : said}"`;
}

/** One pass over every watched kind. Returns what it failed, for the log. */
export function sweepSilentRequests(now = Date.now()): { name: string; id: string }[] {
  const failed: { name: string; id: string }[] = [];
  for (const kind of WATCHED_REQUESTS) {
    const rows = db.prepare(`SELECT id, agent_id, ${kind.sent} AS sent FROM ${kind.table} WHERE status = ?`).all(kind.waiting) as
      { id: string; agent_id: string; sent: string | null }[];
    for (const r of rows) {
      if (!cartridgeWentSilent(r.agent_id, r.sent || '', now)) continue;
      kind.fail(r.id, `the cartridge finished without answering${lastWordsOf(r.agent_id)}`);
      failed.push({ name: kind.name, id: r.id });
    }
  }
  return failed;
}

let timer: NodeJS.Timeout | null = null;
export function startSilentRequestSweep(everyMs = 20_000): void {
  if (timer || process.env.NODE_ENV === 'test') return;
  timer = setInterval(() => {
    try {
      for (const f of sweepSilentRequests()) console.log(`[silence] ${f.name} ${f.id.slice(0, 8)}: the cartridge finished without answering`);
    } catch (err) { console.error('[silence] sweep failed:', err); }
  }, everyMs);
  timer.unref?.();
}
