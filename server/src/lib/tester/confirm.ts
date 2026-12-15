/**
 * TESTERS CONFIRM EACH OTHER'S ISSUES. A tester sees the open issues OTHER testers found — the
 * issue's title, its feature, how many testers hit it and where it stands — never another tester's
 * name or words. "I see this too" counts them in (Confirmed by N testers, lib/tester/briefs.ts
 * groupReach); "Works for me" counts against. Either can be changed. Nothing here creates work: the
 * owner decides what an issue becomes (lib/tester/needs.ts).
 */
import db from '../../db.js';
import { TesterError, nowIso, feedbackOfGroup, getTester, listTesters } from './store.js';
import { listGroups, getGroup, groupStatus, FINAL_STATUSES, STATUS_WORDS } from './groups.js';
import { groupReach } from './briefs.js';

export type Verdict = 'same' | 'works';
const CONFIRMABLE = new Set(['bug', 'change']);
const NOTE_MAX = 1000;
const LIST_MAX = 25;

const reporters = (groupId: string) => new Set(feedbackOfGroup(groupId).map((f) => f.testerId).filter(Boolean));
const mineOf = (groupId: string, testerId: string) =>
  (db.prepare('SELECT verdict FROM tester_confirmations WHERE group_id = ? AND tester_id = ?').get(groupId, testerId) as { verdict?: Verdict } | undefined)?.verdict ?? '';

export interface OthersIssue { groupId: string; title: string; kind: string; feature: string; testers: number; statusWords: string; mine: Verdict | '' }

/** Open issues in the project that this tester did not report — the most confirmed first. */
export function othersIssues(projectId: string, testerId: string): OthersIssue[] {
  const out: OthersIssue[] = [];
  for (const g of listGroups(projectId)) {
    if (!CONFIRMABLE.has(g.kind) || g.status !== 'open') continue;
    const st = groupStatus(g);
    if (FINAL_STATUSES.has(st)) continue;
    if (reporters(g.id).has(testerId)) continue;
    const feature = g.sourceFeature ? (db.prepare('SELECT name FROM goals WHERE id = ?').get(g.sourceFeature) as { name?: string } | undefined)?.name ?? '' : '';
    out.push({ groupId: g.id, title: g.title, kind: g.kind, feature, testers: groupReach(g.id).testers, statusWords: STATUS_WORDS[st], mine: mineOf(g.id, testerId) });
  }
  return out.sort((a, b) => b.testers - a.testers).slice(0, LIST_MAX);
}

export function confirmIssue(groupId: string, testerId: string, verdict: unknown, note: unknown = ''): { testers: number; worksFor: number } {
  const g = getGroup(groupId);
  const t = getTester(testerId);
  if (!g || !t || t.projectId !== g.projectId) throw new TesterError('issue not found', 404);
  if (verdict !== 'same' && verdict !== 'works') throw new TesterError('say "I see it too" or "works for me"');
  if (!CONFIRMABLE.has(g.kind) || g.status !== 'open' || FINAL_STATUSES.has(groupStatus(g))) throw new TesterError('this issue is not open any more', 409);
  if (reporters(g.id).has(testerId)) throw new TesterError('you reported this one — it already counts you', 409);
  const text = String(note ?? '').trim().slice(0, NOTE_MAX);
  const at = nowIso();
  db.prepare(`INSERT INTO tester_confirmations (group_id, tester_id, verdict, note, created_at, updated_at) VALUES (?,?,?,?,?,?)
              ON CONFLICT(group_id, tester_id) DO UPDATE SET verdict = excluded.verdict, note = excluded.note, updated_at = excluded.updated_at`)
    .run(g.id, testerId, verdict, text, at, at);
  const r = groupReach(g.id);
  return { testers: r.testers, worksFor: r.worksFor };
}

/** The owner's view: who said what. */
export function confirmationsOf(groupId: string): { tester: string; verdict: Verdict; note: string; at: string }[] {
  const g = getGroup(groupId);
  if (!g) return [];
  const names = new Map(listTesters(g.projectId).map((t) => [t.id, t.name]));
  return (db.prepare('SELECT tester_id, verdict, note, updated_at FROM tester_confirmations WHERE group_id = ? ORDER BY updated_at').all(groupId) as { tester_id: string; verdict: Verdict; note: string; updated_at: string }[])
    .map((c) => ({ tester: names.get(c.tester_id) ?? 'A tester', verdict: c.verdict, note: c.note, at: c.updated_at }));
}
