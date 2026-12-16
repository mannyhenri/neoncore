/**
 * TESTERS SEE EACH OTHER'S FEEDBACK. A tester's page lists everything the OTHER testers reported —
 * what was written, its feature, how many testers hit it and where it stands — never another
 * tester's name, link or what their browser recorded. That is feedback still waiting to be sorted
 * (listed as `f:<feedback id>`) and every issue it was sorted into, closed ones included (shown,
 * nothing to click). "Me too" counts them in (lib/tester/briefs.ts groupReach); "Didn't experience
 * this" counts against. Either can be changed, and an answer given before the feedback was sorted
 * follows it into its issue (store.ts reactionsOf). Nothing here creates work: the owner decides
 * what an issue becomes (lib/tester/needs.ts).
 */
import db from '../../db.js';
import { TesterError, nowIso, feedbackOfGroup, getFeedback, getTester, listFeedback, listTesters, reactionsOf, type Feedback } from './store.js';
import { listGroups, getGroup, groupStatus, FINAL_STATUSES, STATUS_WORDS } from './groups.js';
import { groupReach } from './briefs.js';

export type Verdict = 'same' | 'works';
const NOTE_MAX = 1000;
const SHOWN_MAX = 600;
const TITLE_MAX = 80;
const LIST_MAX = 50;
const LOOSE = /^f:(.+)$/;

const reporters = (groupId: string) => new Set(feedbackOfGroup(groupId).map((f) => f.testerId).filter(Boolean));
const mineOf = (groupId: string, testerId: string) => reactionsOf(groupId).find((r) => r.testerId === testerId)?.verdict ?? '';
const clipped = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const featureName = (goalId: string) => (goalId ? (db.prepare('SELECT name FROM goals WHERE id = ?').get(goalId) as { name?: string } | undefined)?.name ?? '' : '');

/** Feedback not sorted into an issue yet: its reporter, plus whoever said "me too". */
function looseReach(f: Feedback): { testers: number; worksFor: number } {
  const said = reactionsOf(`f:${f.id}`).filter((r) => r.testerId !== f.testerId);
  return { testers: 1 + said.filter((r) => r.verdict === 'same').length, worksFor: said.filter((r) => r.verdict === 'works').length };
}

export interface OthersIssue {
  /** An issue's id, or `f:<feedback id>` for feedback not sorted yet. */
  groupId: string; title: string; kind: string; feature: string; note: string; at: string;
  testers: number; statusWords: string; mine: Verdict | ''; open: boolean;
}

/** Everything in the project this tester did not report themselves — the newest first. */
export function othersIssues(projectId: string, testerId: string): OthersIssue[] {
  const out: OthersIssue[] = [];
  for (const g of listGroups(projectId)) {
    if (g.kind === 'noise') continue;
    const items = feedbackOfGroup(g.id);
    if (!items.length || items.some((f) => f.testerId === testerId)) continue;
    const st = groupStatus(g);
    out.push({
      groupId: g.id, title: g.title, kind: g.kind, feature: featureName(g.sourceFeature), note: clipped(items[0].note, SHOWN_MAX), at: items[0].createdAt,
      testers: groupReach(g.id).testers, statusWords: STATUS_WORDS[st], mine: mineOf(g.id, testerId), open: g.status === 'open' && !FINAL_STATUSES.has(st),
    });
  }
  for (const f of listFeedback(projectId)) {
    if (f.groupId || f.testerId === testerId) continue;
    out.push({
      groupId: `f:${f.id}`, title: clipped(f.note.split('\n')[0].trim(), TITLE_MAX), kind: '', feature: '', note: clipped(f.note, SHOWN_MAX), at: f.createdAt,
      testers: looseReach(f).testers, statusWords: STATUS_WORDS.received, mine: mineOf(`f:${f.id}`, testerId), open: true,
    });
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, LIST_MAX);
}

export function confirmIssue(groupId: string, testerId: string, verdict: unknown, note: unknown = ''): { testers: number; worksFor: number } {
  const t = getTester(testerId);
  const loose = LOOSE.exec(groupId);
  const f = loose ? getFeedback(loose[1]) : null;
  // Sorted since their page listed it: the answer belongs to the issue it went into.
  if (f?.groupId) return confirmIssue(f.groupId, testerId, verdict, note);
  const g = loose ? null : getGroup(groupId);
  const projectId = f?.projectId ?? g?.projectId;
  if (!t || !projectId || t.projectId !== projectId) throw new TesterError('issue not found', 404);
  if (verdict !== 'same' && verdict !== 'works') throw new TesterError('say "me too" or "didn\'t experience this"');
  if (g && (g.kind === 'noise' || g.status !== 'open' || FINAL_STATUSES.has(groupStatus(g)))) throw new TesterError('this issue is not open any more', 409);
  if (g ? reporters(g.id).has(testerId) : f!.testerId === testerId) throw new TesterError('you reported this one — it already counts you', 409);
  const text = String(note ?? '').trim().slice(0, NOTE_MAX);
  const at = nowIso();
  db.prepare(`INSERT INTO tester_confirmations (group_id, tester_id, verdict, note, created_at, updated_at) VALUES (?,?,?,?,?,?)
              ON CONFLICT(group_id, tester_id) DO UPDATE SET verdict = excluded.verdict, note = excluded.note, updated_at = excluded.updated_at`)
    .run(g ? g.id : `f:${f!.id}`, testerId, verdict, text, at, at);
  if (f) return looseReach(f);
  const r = groupReach(g!.id);
  return { testers: r.testers, worksFor: r.worksFor };
}

/** The owner's view: who said what. */
export function confirmationsOf(groupId: string): { tester: string; verdict: Verdict; note: string; at: string }[] {
  const g = getGroup(groupId);
  if (!g) return [];
  const names = new Map(listTesters(g.projectId).map((t) => [t.id, t.name]));
  return reactionsOf(groupId).map((c) => ({ tester: names.get(c.testerId) ?? 'A tester', verdict: c.verdict, note: c.note, at: c.at }));
}
