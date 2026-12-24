/**
 * PROJECT REWARDS — what a project has earned, counted from its own records. Nothing here is
 * awarded by hand and nothing is stored: a reward is a threshold a count has passed, so it is
 * always exactly as true as the records are.
 *
 *   features   features delivered                                   1 · 5 · 10 · 25 · 50 · 75 · 100
 *   epics      epics delivered (every feature of the epic)          1 · 3 · 5 · 10 · 25 · 50
 *   releases   releases shipped (a version cut in the changelog)       1 · 5 · 10 · 25
 *   bugs       bugs fixed through Triage (merged, or released)      1 · 5 · 10 · 25 · 50 · 100
 *   qa         QA runs finished against the project's app           5 · 25 · 50 · 100
 *   clean      features delivered with EVERY acceptance criterion   1 · 5 · 10 · 25
 *              passing on NeonCore's own evidence
 *   streak     the longest run of clean deliveries in a row         3 · 5 · 10
 *   ontime     features delivered on or before their target date    5 · 10 · 25
 *   commend    COMMENDATIONS: epics delivered on or before their date  1 · 2 · 3 · 4 · 10 · 25 — named (COMMENDATION_NAMES)
 *   epicstreak the longest run of epics delivered on time in a row   2 · 3 · 5
 *   epicqa     epics whose QA passed                                  1 · 5 · 10 · 25
 *   goal       GOALS REACHED: goals the project served whose measure  1 · 2 · 3 · 4 — medals; the rank is earned by epics (RANKS)
 *              reached its target, by a check-in (lib/objectives.ts)
 *   fastfix    bugs taken from report to pull request within an     1 · 5 · 10
 *              hour
 *   briefing   Mission Briefings completed (launched to the roadmap) 1 · 3 · 10
 *   mvp        the MVP shipped: every feature above the cut line      1
 *              delivered (a project has one MVP)
 *   firsttry   epics whose FIRST epic QA run passed                   1 · 5 · 10
 *
 * Imported ("already there") features are history, not deliveries: they earn nothing.
 */
import db from '../db.js';
import { chartOf } from './roadmap.js';
import { pilotsForGoal } from './goal-pilot.js';
import { storedGoalReport } from './goal-pilot-report.js';
import { normalizeRepoPath } from './resolve-agent.js';
import { objectivesReachedForProject } from './objective-link.js';

export const REWARD_FAMILIES = [
  { id: 'features', label: 'Features delivered', one: 'feature delivered', many: 'features delivered', tiers: [1, 5, 10, 25, 50, 75, 100] },
  { id: 'epics', label: 'Epics delivered', one: 'epic delivered', many: 'epics delivered', tiers: [1, 3, 5, 10, 25, 50] },
  { id: 'releases', label: 'Releases shipped', one: 'release shipped', many: 'releases shipped', tiers: [1, 5, 10, 25] },
  { id: 'bugs', label: 'Bugs fixed', one: 'bug fixed', many: 'bugs fixed', tiers: [1, 5, 10, 25, 50, 100] },
  { id: 'qa', label: 'QA runs', one: 'QA run', many: 'QA runs', tiers: [5, 25, 50, 100] },
  { id: 'clean', label: 'Clean deliveries', one: 'clean delivery', many: 'clean deliveries', tiers: [1, 5, 10, 25] },
  { id: 'streak', label: 'Clean streak', one: 'clean delivery in a row', many: 'clean deliveries in a row', tiers: [3, 5, 10] },
  { id: 'ontime', label: 'On time', one: 'feature delivered on time', many: 'features delivered on time', tiers: [5, 10, 25] },
  { id: 'fastfix', label: 'Fast fixes', one: 'bug fixed within the hour', many: 'bugs fixed within the hour', tiers: [1, 5, 10] },
  { id: 'commend', label: 'Commendations', one: 'epic delivered on or before its date', many: 'epics delivered on or before their date', tiers: [1, 2, 3, 4, 10, 25] },
  // NeonCore 2.0, "Keep the game": a completed briefing, a shipped MVP, QA passed on the first try.
  { id: 'briefing', label: 'Mission Briefings', one: 'briefing completed', many: 'briefings completed', tiers: [1, 3, 10] },
  { id: 'mvp', label: 'MVP shipped', one: 'MVP shipped', many: 'MVPs shipped', tiers: [1] },
  { id: 'firsttry', label: 'QA first try', one: 'epic passed QA on the first try', many: 'epics passed QA on the first try', tiers: [1, 5, 10] },
  // Medals of their own for epics and for goals reached. The rank is earned by epics (RANKS).
  { id: 'epicstreak', label: 'Epic streak', one: 'epic on time in a row', many: 'epics on time in a row', tiers: [2, 3, 5] },
  { id: 'epicqa', label: 'Epics through QA', one: 'epic passed its QA', many: 'epics passed their QA', tiers: [1, 5, 10, 25] },
  { id: 'goal', label: 'Goals reached', one: 'goal reached', many: 'goals reached', tiers: [1, 2, 3, 4] },
] as const;
export type RewardFamilyId = (typeof REWARD_FAMILIES)[number]['id'];
export const FAST_FIX_MS = 60 * 60_000;
/** The commendation medals, by tier. Medals for epics on time; a promotion takes more than the date (see RANKS). */
export const COMMENDATION_NAMES = ["General's Star", "Commander's Cross", "Admiral's Anchor", 'Presidential Medal', 'Order of the Fleet', 'Legion of the Fleet'] as const;

/**
 * THE CAPTAIN'S RANK. An epic promotes the project's captain one rank, up to the last, when ALL of
 * this is true of it (2.2.3):
 *   · it was delivered on or before its date (every feature done — lib/roadmap.ts chartOf `onTime`);
 *   · its QA passed since its last feature was done (lib/project-spec.ts epicQaOf);
 *   · ONE tester signed off EVERY feature of it (lib/tester/signoff.ts), each sign-off made since
 *     that feature was last done — a successful test across the whole epic, by the same person.
 * Goals reached and epics merely on time earn medals, not rank. The rank is counted from the
 * records, never set by hand, and a project with no such epic has a Captain.
 */
export const RANKS = [
  { id: 'captain', title: 'Captain' },
  { id: 'general', title: 'General' },
  { id: 'commander', title: 'Commander' },
  { id: 'admiral', title: 'Admiral' },
  { id: 'president', title: 'President' },
] as const;
export type RankId = (typeof RANKS)[number]['id'];
/** Where one epic stands against what a promotion takes. */
export interface RankEpic {
  id: string; name: string;
  delivered: boolean; onTime: boolean; qaPassed: boolean;
  /** One tester signed off every feature; `tester` is who. */
  tested: boolean; tester: string;
  /** The most features any one tester signed off, of `features`. */
  signed: number; features: number;
  earned: boolean;
  /** What it still lacks, in words. Empty when earned. */
  missing: string[];
}
export interface ProjectRank {
  /** 0 = Captain. */
  index: number; id: RankId; title: string;
  /** Epics that earned a promotion: what the rank is counted from. */
  epics: number;
  /** Epics delivered on or before their date (medals, not rank). */
  commendations: number;
  /** The next rank and how many earning epics it takes, or null at the top. */
  next: { title: string; at: number } | null;
  /** The epic nearest to earning the next promotion, of those that still can; null when there is none. */
  closest: RankEpic | null;
}
export function rankFor(epics: number, commendations = 0, closest: RankEpic | null = null): ProjectRank {
  const index = Math.min(Math.max(0, Math.floor(epics)), RANKS.length - 1);
  return { index, id: RANKS[index].id, title: RANKS[index].title, epics, commendations, next: index < RANKS.length - 1 ? { title: RANKS[index + 1].title, at: index + 1 } : null, closest };
}

/** Slack for clocks, as for deliveries (lib/tester/deliveries.ts). */
const SAME_MOMENT_MS = 60_000;

/** Every epic of the project against what a promotion takes, in the roadmap's order. */
export function epicPromotions(projectId: string, now = Date.now()): RankEpic[] {
  const chart = chartOf(projectId, now);
  if (!chart) return [];
  const names = new Map((db.prepare('SELECT id, name FROM testers WHERE project_id = ?').all(projectId) as { id: string; name: string }[]).map((t) => [t.id, t.name]));
  return chart.epics.map((e) => {
    const delivered = e.progress.total > 0 && e.progress.done === e.progress.total;
    const qaPassed = e.qa === 'passed';
    // Per tester: how many of the epic's features they signed off since each was last done.
    const perTester = new Map<string, number>();
    for (const f of e.features) {
      const done = (db.prepare('SELECT done_at FROM goals WHERE id = ?').get(f.id) as { done_at?: string } | undefined)?.done_at ?? '';
      const since = done ? new Date(Date.parse(done) - SAME_MOMENT_MS).toISOString() : '';
      const who = db.prepare('SELECT DISTINCT tester_id FROM tester_signoffs WHERE goal_id = ? AND created_at >= ?').all(f.id, since) as { tester_id: string }[];
      for (const { tester_id } of who) perTester.set(tester_id, (perTester.get(tester_id) ?? 0) + 1);
    }
    const best = [...perTester.entries()].sort((a, b) => b[1] - a[1] || (names.get(a[0]) ?? '').localeCompare(names.get(b[0]) ?? ''))[0];
    const signed = best?.[1] ?? 0;
    const tested = e.features.length > 0 && signed === e.features.length;
    const bestName = best ? names.get(best[0]) || 'a tester' : '';
    const missing: string[] = [];
    if (!delivered) missing.push(e.progress.total ? `not delivered yet (${e.progress.done} of ${e.progress.total} features done)` : 'not delivered yet (it has no features)');
    else if (!e.onTime) missing.push(e.targetDate ? 'delivered after its date' : 'delivered with no date to be on time for');
    if (!qaPassed) missing.push('its QA has not passed');
    if (!tested) missing.push(signed ? `no one tester has signed off every feature (${bestName}: ${signed} of ${e.features.length})` : 'no tester has signed off its features yet');
    return {
      id: e.id, name: e.name, delivered, onTime: e.onTime, qaPassed, tested, tester: tested ? bestName : '',
      signed, features: e.features.length, earned: e.onTime && qaPassed && tested, missing,
    };
  });
}

export interface RewardFamily {
  id: RewardFamilyId; label: string; count: number;
  /** Every tier, in order: its threshold, whether the count has reached it, and what it says. */
  tiers: { threshold: number; earned: boolean; label: string; /** A medal with a name of its own (commendations). */ name?: string }[];
  /** The next threshold to reach, or null when every tier is earned. */
  next: number | null;
}
export interface ProjectRewards {
  projectId: string; name: string; color: string;
  families: RewardFamily[];
  earned: number; total: number;
  /** The captain's rank, from the epics that earned a promotion (RANKS). */
  rank: ProjectRank;
}

/** "10 features delivered", "1 epic delivered". */
export function rewardLabel(family: (typeof REWARD_FAMILIES)[number], threshold: number): string {
  return `${threshold} ${threshold === 1 ? family.one : family.many}`;
}

const hasTable = (name: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);

/** The counts, from the records. */
export function rewardCounts(projectId: string, now = Date.now()): Record<RewardFamilyId, number> | null {
  const chart = chartOf(projectId, now);
  if (!chart) return null;
  const delivered = [...chart.epics.flatMap((e) => e.features), ...chart.unassigned].filter((f) => f.state === 'delivered');
  // Clean: the feature's newest pipeline finished with every criterion passing (its stored report says SUCCESS).
  const clean = (goalId: string): boolean => {
    const pilots = pilotsForGoal(goalId).filter((p) => p.phase === 'completed').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const last = pilots[pilots.length - 1];
    return !!last && storedGoalReport(last.id)?.status === 'SUCCESS';
  };
  const inOrder = [...delivered].sort((a, b) => (a.completedAt ?? '').localeCompare(b.completedAt ?? '') || a.id.localeCompare(b.id));
  const cleanFlags = inOrder.map((f) => clean(f.id));
  let streak = 0; let run = 0;
  for (const ok of cleanFlags) { run = ok ? run + 1 : 0; streak = Math.max(streak, run); }

  // Bugs: Triage issues whose repo is one of the project's.
  const repos = new Set([
    ...(db.prepare('SELECT primary_repo FROM projects WHERE id = ?').all(projectId) as { primary_repo: string }[]).map((r) => r.primary_repo),
    ...(db.prepare('SELECT repo_path FROM project_cartridges WHERE project_id = ?').all(projectId) as { repo_path: string }[]).map((r) => r.repo_path),
  ].filter(Boolean).map(normalizeRepoPath));
  let bugs = 0; let fastfix = 0;
  if (repos.size > 0) {
    const issues = db.prepare(`SELECT id, state, repo_path, pr_url, created_at FROM triage_issues WHERE repo_path != ''`).all() as { id: string; state: string; repo_path: string; pr_url: string; created_at: string }[];
    for (const i of issues) {
      if (!repos.has(normalizeRepoPath(i.repo_path))) continue;
      if (i.state !== 'fixed' && i.state !== 'released') continue;
      bugs++;
      const pr = (db.prepare(`SELECT MIN(at) AS at FROM triage_events WHERE issue_id = ? AND stage = 'pull_request'`).get(i.id) as { at?: string | null }).at;
      if (pr && Date.parse(pr) - Date.parse(i.created_at) <= FAST_FIX_MS) fastfix++;
    }
  }
  const qa = (db.prepare(`SELECT COUNT(*) AS n FROM qa_runs r JOIN qa_targets t ON t.id = r.target_id
                          WHERE t.project_id = ? AND r.kind = 'run' AND r.status IN ('passed', 'passed_with_repair', 'failed')`).get(projectId) as { n: number }).n;

  const releases = (db.prepare(`SELECT COUNT(DISTINCT release) AS n FROM project_changelog WHERE project_id = ? AND release != ''`).get(projectId) as { n: number }).n;

  // A Mission Briefing is completed when its plan was launched to the roadmap (lib/briefing.ts).
  const briefing = hasTable('briefings')
    ? (db.prepare(`SELECT COUNT(*) AS n FROM briefings WHERE project_id = ? AND status = 'launched'`).get(projectId) as { n: number }).n : 0;
  // The MVP shipped: the project has features above the cut line, and every one is delivered.
  const mvpRows = db.prepare(`SELECT status FROM goals WHERE project_id = ? AND mvp = 1 AND COALESCE(origin, 'planned') != 'imported'`).all(projectId) as { status: string }[];
  const mvp = mvpRows.length > 0 && mvpRows.every((g) => g.status === 'achieved') ? 1 : 0;
  // QA on the first try: the epic's first epic QA run passed (lib/qa/epic-acceptance.ts).
  const firsttry = hasTable('epic_qa_runs')
    ? (db.prepare(`SELECT COUNT(*) AS n FROM epics e WHERE e.project_id = ? AND (
         SELECT r.status FROM epic_qa_runs r WHERE r.epic_id = e.id ORDER BY r.started_at, r.rowid LIMIT 1) = 'passed'`).get(projectId) as { n: number }).n : 0;

  // Epics on time in a row, in the order they were delivered.
  let epicstreak = 0; let epicRun = 0;
  for (const e of chart.epics.filter((x) => x.deliveredAt).sort((a, b) => (a.deliveredAt ?? '').localeCompare(b.deliveredAt ?? '') || a.id.localeCompare(b.id))) {
    epicRun = e.onTime ? epicRun + 1 : 0; epicstreak = Math.max(epicstreak, epicRun);
  }

  return {
    features: delivered.length,
    releases,
    epics: chart.epics.filter((e) => e.progress.total > 0 && e.progress.done === e.progress.total).length,
    bugs, qa,
    clean: cleanFlags.filter(Boolean).length,
    streak,
    ontime: delivered.filter((f) => f.targetDate && f.completedAt && f.completedAt.slice(0, 10) <= f.targetDate).length,
    fastfix,
    commend: chart.epics.filter((e) => e.onTime).length,
    briefing, mvp, firsttry,
    epicstreak,
    epicqa: chart.epics.filter((e) => e.qa === 'passed').length,
    goal: objectivesReachedForProject(projectId),
  };
}

export function projectRewards(projectId: string, now = Date.now()): ProjectRewards | null {
  const project = db.prepare('SELECT id, name, color FROM projects WHERE id = ?').get(projectId) as { id: string; name: string; color: string } | undefined;
  const counts = project ? rewardCounts(projectId, now) : null;
  if (!project || !counts) return null;
  const families: RewardFamily[] = REWARD_FAMILIES.map((f) => {
    const count = counts[f.id];
    return {
      id: f.id, label: f.label, count,
      // A commendation's medal has a name of its own.
      tiers: f.tiers.map((threshold, i) => {
        const name = f.id === 'commend' ? COMMENDATION_NAMES[i] : undefined;
        return { threshold, earned: count >= threshold, label: `${project.name} — ${name ? `${name}: ` : ''}${rewardLabel(f, threshold)}`, ...(name ? { name } : {}) };
      }),
      next: f.tiers.find((t) => count < t) ?? null,
    };
  });
  return {
    projectId: project.id, name: project.name, color: project.color, families,
    earned: families.reduce((n, f) => n + f.tiers.filter((t) => t.earned).length, 0),
    total: families.reduce((n, f) => n + f.tiers.length, 0),
    rank: rankOf(projectId, counts.commend, now),
  };
}

/** The project's rank from its epics, with the one nearest to the next promotion. */
function rankOf(projectId: string, commendations: number, now: number): ProjectRank {
  const epics = epicPromotions(projectId, now);
  // An epic delivered late (or with no date) cannot earn any more: it is not what to work on next.
  const closest = epics.filter((e) => !e.earned && !(e.delivered && !e.onTime)).sort((a, b) => a.missing.length - b.missing.length)[0] ?? null;
  return rankFor(epics.filter((e) => e.earned).length, commendations, closest);
}

/** Every project's rewards, oldest project first. */
export function allRewards(now = Date.now()): ProjectRewards[] {
  const ids = db.prepare('SELECT id FROM projects ORDER BY created_at, id').all() as { id: string }[];
  return ids.map((p) => projectRewards(p.id, now)).filter((r): r is ProjectRewards => r !== null);
}

// ── new maps ─────────────────────────────────────────────────────────────────────

/**
 * THE MAPS OPEN ONE AT A TIME, each at so many epics delivered by the whole outfit — every project
 * together. A map is unlocked the first time that is true, and stays unlocked (an epic reopened
 * later does not close a place that was discovered).
 */
export const NEW_MAPS = [
  { id: 'city', name: 'Night City', requires: { epics: 3 } },
  { id: 'ruin', name: 'The Buried Ruin', requires: { epics: 8 } },
  { id: 'ice', name: 'Frozen Base', requires: { epics: 15 } },
] as const satisfies readonly { id: string; name: string; requires: Partial<Record<RewardFamilyId, number>> }[];

export interface MapRequirement { family: RewardFamilyId; label: string; count: number; target: number; met: boolean }
export interface MapProgress {
  id: string; name: string; requirements: MapRequirement[];
  met: number; total: number; unlocked: boolean; unlockedAt: string | null;
}

const unlockKey = (id: string) => `world.map.${id}.unlockedAt`;

/** The totals over every project, and where each new map stands. Records the moment a map is first unlocked. */
export function worldProgress(now = Date.now()): { totals: Record<RewardFamilyId, number>; maps: MapProgress[] } {
  const totals = Object.fromEntries(REWARD_FAMILIES.map((f) => [f.id, 0])) as Record<RewardFamilyId, number>;
  for (const p of db.prepare('SELECT id FROM projects').all() as { id: string }[]) {
    const c = rewardCounts(p.id, now);
    if (!c) continue;
    // Across projects a count adds up — except the streaks, which are the best any one project has.
    for (const f of REWARD_FAMILIES) totals[f.id] = f.id === 'streak' || f.id === 'epicstreak' ? Math.max(totals[f.id], c[f.id]) : totals[f.id] + c[f.id];
  }
  const maps = NEW_MAPS.map((m) => {
    const requirements: MapRequirement[] = (Object.entries(m.requires) as [RewardFamilyId, number][]).map(([family, target]) => {
      const fam = REWARD_FAMILIES.find((f) => f.id === family)!;
      return { family, label: rewardLabel(fam, target), count: totals[family], target, met: totals[family] >= target };
    });
    const all = requirements.every((r) => r.met);
    let unlockedAt = (db.prepare('SELECT value FROM settings WHERE key = ?').get(unlockKey(m.id)) as { value?: string } | undefined)?.value ?? null;
    if (all && !unlockedAt) {
      unlockedAt = new Date(now).toISOString();
      db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING`).run(unlockKey(m.id), unlockedAt, unlockedAt);
    }
    return { id: m.id, name: m.name, requirements, met: requirements.filter((r) => r.met).length, total: requirements.length, unlocked: !!unlockedAt, unlockedAt };
  });
  return { totals, maps };
}
