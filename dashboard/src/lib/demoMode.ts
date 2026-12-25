import type { ActiveFeature, Goal } from '../types';
import type { ObjectiveCard, ProjectSpec, RoadmapChart, RoadmapEpic, RoadmapFeature, RoadmapFeatureState } from '../types';
import { DEMO_TEMPLATES } from './demoTemplates';
import { DEMO_PILOT, DEMO_PILOT_META, DEMO_CANDIDATES, demoPilotsFor } from './demoGoalPilot';
/**
 * DEMO MODE — fake data in the app, nothing at all behind it.
 *
 * "It loads fake data and not the live information (everything would still run in the back as
 * if nothing happened) so I can demo the app and interact with it."
 *
 * The second half is what makes this dangerous to build naively. Reading fake data is easy;
 * INTERACTING is where a demo mode goes wrong — pressing Run Workflow in front of an audience
 * must not launch a real run on a real cartridge, and pressing Delete must not delete anything.
 *
 * ── DENY BY DEFAULT ───────────────────────────────────────────────────────────────────
 * This is built as a replacement `fetchImpl` for the API client, NOT as a set of faked
 * endpoints. The real `fetch` is never called, so a route nobody remembered to fake cannot
 * leak: it is absorbed and answered locally. An allowlist would pass every obvious test and
 * still be one forgotten route away from deleting production data mid-demo.
 *
 * ── PURELY CLIENT-SIDE ────────────────────────────────────────────────────────────────
 * The server is not involved and does not know. That is what satisfies "everything would still
 * run in the back as if nothing happened" — cartridges keep working, workflows keep advancing,
 * heartbeats keep firing. The demo is a lie told to one browser tab.
 *
 * ── FAILS CLOSED ──────────────────────────────────────────────────────────────────────
 * If storage throws (private window, blocked site data) the answer is OFF. A demo flag that
 * cannot be read is far better treated as absent than as on, because showing someone fake data
 * they believe is live is the worst outcome this file can produce.
 */

const STORAGE_KEY = 'neoncore.demoMode';

export function isDemoEnabled(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false; // fail closed — see the header
  }
}

export function setDemoEnabled(on: boolean): void {
  try {
    if (on) localStorage.setItem(STORAGE_KEY, '1');
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* Nothing to do. isDemoEnabled will keep reporting false, which is the safe answer. */
  }
}

// ── The dataset ────────────────────────────────────────────────────────────────────────

const now = Date.now();
const ago = (mins: number) => new Date(now - mins * 60_000).toISOString();

/**
 * Deliberately NOT plausible as production. Repo paths are under /demo, names are invented
 * products, and nothing here matches a real cartridge — so a screenshot taken during a demo
 * cannot later be mistaken for live state.
 */
function seed() {
  return {
    agents: [
      { id: 'demo-a1', name: 'atlas-api', repoName: 'atlas-api', repoPath: '/demo/atlas-api', machine: 'demo-host', agentType: 'claude', status: 'working', lastSeen: ago(1), sessionId: 'demo-s1', branch: 'main', dismissedAt: '', pendingQuestion: '', agentMode: 'manual' },
      { id: 'demo-a2', name: 'atlas-web', repoName: 'atlas-web', repoPath: '/demo/atlas-web', machine: 'demo-host', agentType: 'claude', status: 'idle', lastSeen: ago(4), sessionId: 'demo-s2', branch: 'main', dismissedAt: '', pendingQuestion: '', agentMode: 'trust' },
      { id: 'demo-a3', name: 'ledger-svc', repoName: 'ledger-svc', repoPath: '/demo/ledger-svc', machine: 'demo-host', agentType: 'codex', status: 'waiting', lastSeen: ago(2), sessionId: 'demo-s3', branch: 'feat/rates', dismissedAt: '', pendingQuestion: '', agentMode: 'manual' },
      { id: 'demo-a4', name: 'pulse-mobile', repoName: 'pulse-mobile', repoPath: '/demo/pulse-mobile', machine: 'demo-host', agentType: 'claude', status: 'idle', lastSeen: ago(11), sessionId: 'demo-s4', branch: 'main', dismissedAt: '', pendingQuestion: '', agentMode: 'manual' },
    ],
    workflows: [
      /**
       * THE TEMPLATE LIBRARY FIRST. `/api/workflows` returns templates and runs in one list —
       * a template is the row with `templateId: null` — so the demo has to do the same or the
       * workflow picker comes up empty, which is what it did. Real names and step sequences,
       * from demoTemplates.ts; see the note there.
       */
      ...DEMO_TEMPLATES.map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        status: 'pending',
        templateId: null as string | null,
        runNumber: 0,
        createdAt: ago(60 * 24 * 30),
        /**
         * `phases` IS REQUIRED and must be an array, even though a template has none. The
         * workflow card falls back to `w.phases.length` for any row that is not a run with a
         * step summary, so omitting it threw "Cannot read properties of undefined (reading
         * 'length')" and blanked the app the moment templates were added — the same failure
         * the autonomy fake had. Mirror normalizeWorkflow (routes/workflows.ts), not a subset.
         */
        phases: [] as unknown[],
        players: [] as unknown[],
        currentPhase: 0,
        iteration: 1,
        maxIterations: 3,
        needsAttention: false,
        jiraTaskId: '',
        sharedContext: '',
        initialContext: '',
        contextLabel: '',
        startedAt: '',
        error: '',
        stepSummary: {
          total: t.stepNames.length,
          completed: 0, running: 0, failed: 0,
          pending: t.stepNames.length,
          stepNames: t.stepNames,
          projects: [] as string[],
        },
      })),

      { phases: [], players: [], currentPhase: 0, needsAttention: false, id: 'demo-w1', name: 'New Feature', description: 'Research → architect → tests → build → verify.', status: 'running', templateId: 'demo-t1', runNumber: 7, createdAt: ago(38), startedAt: ago(38), projectId: 'demo-p1', contextLabel: 'Rate limits on the public API', stepSummary: { total: 8, completed: 5, running: 1, failed: 0, pending: 2, stepNames: ['Research', 'Architecture', 'Define Tests', 'Develop', 'Run Tests', 'Security & Lint', 'Summary', 'Workflow Completion Report'], projects: ['atlas-api'] } },
      { phases: [], players: [], currentPhase: 0, needsAttention: false, id: 'demo-w2', name: 'Super QA', description: 'Read the code → functional testing → logic & errors → security → performance & accessibility → test coverage → QA report.', status: 'completed', templateId: 'demo-t2', runNumber: 3, createdAt: ago(190), startedAt: ago(190), completedAt: ago(120), projectId: 'demo-p1', contextLabel: 'Checkout flow', stepSummary: { total: 9, completed: 9, running: 0, failed: 0, pending: 0, stepNames: ['Scope & Read the Code', 'Functional Testing', 'QA Report'], projects: ['atlas-web'] } },
      { phases: [], players: [], currentPhase: 0, needsAttention: false, id: 'demo-w3', name: 'Bug Investigation', description: 'Reproduce → root cause → fix → verify.', status: 'waiting', templateId: 'demo-t3', runNumber: 12, createdAt: ago(62), startedAt: ago(62), projectId: 'demo-p2', contextLabel: 'Duplicate ledger entries', stepSummary: { total: 8, completed: 3, running: 0, failed: 0, pending: 5, stepNames: ['Reproduce the Bug', 'Root Cause Analysis', 'Fix Plan'], projects: ['ledger-svc'] } },
    ],
    tasks: [
      { id: 'demo-k1', title: 'Add rate-limit headers to the public API', prompt: '', status: 'in_progress', priority: 2, projectId: 'demo-p1', createdAt: ago(80), dependsOn: [] },
      { id: 'demo-k2', title: 'Reconcile duplicate ledger entries', prompt: '', status: 'queued', priority: 1, projectId: 'demo-p2', createdAt: ago(55), dependsOn: [] },
      { id: 'demo-k3', title: 'Ship the pricing page redesign', prompt: '', status: 'done', priority: 3, projectId: 'demo-p1', createdAt: ago(600), dependsOn: [] },
    ],
    projects: [
      /**
       * PROJECT → FEATURES: a project names the work and the repos involved; its features are goal
       * rows filed under it (`projectId` on the goal). The counts are what the rail shows.
       */
      { id: 'demo-p1', name: 'Atlas', description: 'Customer-facing API and web app.', primaryRepo: '/demo/atlas-api', color: '#5AAEFF', goalId: null, cartridges: ['/demo/atlas-api', '/demo/atlas-web'], createdAt: ago(9000), updatedAt: ago(30), featureCount: 4, featuresDone: 1, featuresActive: 1, featuresNeedYou: 1, costUsd: 18.35, runCount: 29 },
      { id: 'demo-p2', name: 'Ledger', description: 'Billing and reconciliation.', primaryRepo: '/demo/ledger-svc', color: '#38bdf8', goalId: null, cartridges: ['/demo/ledger-svc'], createdAt: ago(9000), updatedAt: ago(60), featureCount: 2, featuresDone: 0, featuresActive: 1, featuresNeedYou: 0, costUsd: 7.31, runCount: 12 },
      { id: 'demo-p3', name: 'Pulse', description: 'Field mobile app — visits, offline capture.', primaryRepo: '/demo/pulse-mobile', color: '#34d399', goalId: null, cartridges: ['/demo/pulse-mobile'], createdAt: ago(7000), updatedAt: ago(90), featureCount: 1, featuresDone: 0, featuresActive: 1, featuresNeedYou: 1, costUsd: 2.64, runCount: 5 },
    ],
    /**
     * The features (goal rows), filed under the projects above and ordered by `position`. They
     * differ by where their pipeline stands — running, waiting on you, not started, done — because
     * a feature list where every row looks the same shows the shape but not the point.
     */
    goals: [
      {
        id: 'demo-g1', projectId: 'demo-p2', position: 0, pilot: { id: 'demo-pilot-1', phase: 'running', attention: '', stagesDone: 2, stagesTotal: 4, awaitingReview: false, plannerFailed: false }, name: 'Ship metered billing by Q3', status: 'active',
        successMetric: 'First paying customer on a metered plan',
        description: 'Usage is already metered internally; customers still pay a flat fee, so heavy accounts are subsidised by light ones.',
        acceptanceCriteria: 'WHEN a billing period closes THE SYSTEM SHALL invoice on recorded usage within 1%. WHEN usage is disputed THE SYSTEM SHALL show the per-event ledger behind the total.',
        invariants: 'No customer is billed twice for one event. Historical invoices never change after issue.',
        noGos: 'No pricing-page changes. No migration of existing flat-fee contracts in this phase.',
        rabbitHoles: 'Rebuilding the events pipeline. Proration edge cases for mid-cycle plan changes — defer.',
        createdAt: ago(20000),
        updatedAt: ago(60),
        keyResults: [], tokenBudget: null, budgetUsd: null, targetDate: '2026-09-30', owner: 'demo@neoncore.local', investmentCategory: '', autonomy: '',
        projectCount: 1, runCount: 12, reach: 1, tokensUsed: 486_000, costUsd: 7.31,
        progress: { completedSteps: 44, totalSteps: 80, fraction: 0.55, runsCounted: 12 },
        health: null,
        schedule: { targetDate: '2026-09-30', daysRemaining: 8, state: 'due-soon', detail: '8 days to target, 55% complete.' },
      },
      {
        id: 'demo-g2', projectId: 'demo-p1', position: 1, pilot: { id: 'demo-pilot-2', phase: 'running', attention: '', stagesDone: 1, stagesTotal: 3, awaitingReview: false, plannerFailed: false }, name: 'Cut p95 checkout latency below 400ms', status: 'active',
        successMetric: 'p95 under 400ms for seven consecutive days',
        description: 'Checkout p95 sits at 1.2s and cart abandonment tracks it closely.',
        acceptanceCriteria: 'WHEN a checkout request completes THE SYSTEM SHALL record server timing per stage.',
        invariants: 'No payment is captured twice. Latency work never weakens the idempotency key.',
        noGos: 'No change to the payment provider. No caching of authorisation responses.',
        rabbitHoles: 'A frontend rewrite. Micro-optimising the JSON serialiser before profiling.',
        createdAt: ago(9000),
        updatedAt: ago(60),
        keyResults: [], tokenBudget: null, budgetUsd: null, targetDate: '', owner: 'demo@neoncore.local', investmentCategory: '', autonomy: '',
        projectCount: 1, runCount: 8, reach: 2, tokensUsed: 312_400, costUsd: 4.88,
        progress: { completedSteps: 18, totalSteps: 45, fraction: 0.4, runsCounted: 8 },
        health: { reason: 'agent-waiting', runId: 'demo-w1', runName: 'Checkout latency sweep', stepName: 'Profile the hot path', detail: 'The cartridge stopped to ask which trace window to use.', blockedRuns: 1 },
        schedule: null,
      },
      {
        id: 'demo-g3', projectId: 'demo-p3', position: 0, pilot: { id: 'demo-pilot-3', phase: 'clarifying', attention: '', stagesDone: 0, stagesTotal: 0, awaitingReview: false, plannerFailed: false }, name: 'Offline-first mobile sync', status: 'active',
        successMetric: 'A flight-mode session reconciles with no lost edits',
        description: 'Field users lose connectivity mid-visit and currently lose whatever they typed.',
        acceptanceCriteria: 'WHEN the device reconnects THE SYSTEM SHALL reconcile local edits without prompting the user.',
        invariants: 'A local edit is never silently discarded. Conflicts are surfaced, not resolved by timestamp alone.',
        noGos: 'No new sync engine dependency. No schema change to the visit record.',
        rabbitHoles: 'CRDTs for a case that is last-write-wins in practice.',
        createdAt: ago(4000),
        updatedAt: ago(60),
        keyResults: [], tokenBudget: null, budgetUsd: null, targetDate: '2026-09-05', owner: 'demo@neoncore.local', investmentCategory: '', autonomy: '',
        projectCount: 1, runCount: 5, reach: 1, tokensUsed: 190_200, costUsd: 2.64,
        progress: { completedSteps: 7, totalSteps: 28, fraction: 0.25, runsCounted: 5 },
        health: null,
        schedule: { targetDate: '2026-09-05', daysRemaining: -17, state: 'overdue', detail: '17 days past target, 25% complete.' },
      },
      {
        id: 'demo-g4', projectId: 'demo-p2', position: 1, pilot: null, name: 'Retire the legacy ledger importer', status: 'paused',
        successMetric: 'No traffic on the v1 import endpoint for 30 days',
        description: 'Two importers exist and the old one has no tests; every ledger bug starts with working out which ran.',
        acceptanceCriteria: 'WHEN a v1 import is attempted THE SYSTEM SHALL redirect it to v2 and log the caller.',
        invariants: 'No historical import is re-run. Ledger balances are unchanged by the migration.',
        noGos: 'No backfill of pre-2024 records.',
        rabbitHoles: 'Chasing the two customers still on v1 before the redirect is in place.',
        createdAt: ago(30000),
        updatedAt: ago(60),
        keyResults: [], tokenBudget: null, budgetUsd: null, targetDate: '2026-08-15', owner: 'demo@neoncore.local', investmentCategory: '', autonomy: '',
        projectCount: 0, runCount: 0, reach: 0, tokensUsed: 0, costUsd: 0,
        progress: { completedSteps: 0, totalSteps: 0, fraction: null, runsCounted: 0 },
        health: null,
        schedule: { targetDate: '2026-08-15', daysRemaining: -38, state: 'overdue', detail: '38 days past target, and no work has run against this goal.' },
      },
      {
        id: 'demo-g5', projectId: 'demo-p1', position: 0, pilot: { id: 'demo-pilot-5', phase: 'completed', attention: '', stagesDone: 3, stagesTotal: 3, awaitingReview: false, plannerFailed: false }, name: 'SOC 2 evidence automation', status: 'achieved',
        successMetric: 'Quarterly evidence pack generated without manual steps',
        description: 'Evidence collection took nine engineer-days last quarter, mostly screenshots.',
        acceptanceCriteria: 'WHEN a quarter closes THE SYSTEM SHALL produce the pack with no human step.',
        invariants: 'Evidence is generated from source systems, never hand-edited.',
        noGos: 'No new vendor. No access changes to production.',
        rabbitHoles: 'Automating the policy documents, which change once a year.',
        createdAt: ago(60000),
        updatedAt: ago(60),
        keyResults: [], tokenBudget: null, budgetUsd: null, targetDate: '2026-07-01', owner: 'demo@neoncore.local', investmentCategory: '', autonomy: '',
        projectCount: 0, runCount: 21, reach: 0, tokensUsed: 902_800, costUsd: 13.47,
        progress: { completedSteps: 96, totalSteps: 96, fraction: 1, runsCounted: 21 },
        health: null,
        schedule: { targetDate: '2026-07-01', daysRemaining: 3, state: 'met', detail: 'Finished with 3 days to spare.' },
      },
      {
        id: 'demo-g6', projectId: 'demo-p1', position: 2, pilot: null, name: 'Rate-limit headers on the public API', status: 'active',
        successMetric: '', description: 'Clients cannot see how close they are to the limit until they are throttled.',
        acceptanceCriteria: '', invariants: '', noGos: '', rabbitHoles: '', createdAt: ago(3000), updatedAt: ago(3000),
        keyResults: [], tokenBudget: null, budgetUsd: null, targetDate: '', owner: '', investmentCategory: '', autonomy: '',
        projectCount: 0, runCount: 0, reach: 2, tokensUsed: 0, costUsd: 0,
        progress: { completedSteps: 0, totalSteps: 0, fraction: null, runsCounted: 0 }, health: null, schedule: null,
      },
      {
        id: 'demo-g7', projectId: 'demo-p1', position: 3, pilot: null, name: 'Dark mode for the web app', status: 'active',
        successMetric: '', description: '', acceptanceCriteria: '', invariants: '', noGos: '', rabbitHoles: '',
        createdAt: ago(2000), updatedAt: ago(2000),
        keyResults: [], tokenBudget: null, budgetUsd: null, targetDate: '', owner: '', investmentCategory: '', autonomy: '',
        projectCount: 0, runCount: 0, reach: 2, tokensUsed: 0, costUsd: 0,
        progress: { completedSteps: 0, totalSteps: 0, fraction: null, runsCounted: 0 }, health: null, schedule: null,
      },
    ],
    activity: [
      { id: 'demo-ac1', agentId: 'demo-a1', eventType: 'PostToolUse', toolName: 'Edit', toolInput: '{"file_path":"/demo/atlas-api/src/rate-limit.ts"}', toolResult: '{}', timestamp: ago(1) },
      { id: 'demo-ac2', agentId: 'demo-a3', eventType: 'ask_user', toolName: 'AskUserQuestion', toolInput: '{"questions":[{"question":"Round half-up or half-even?"}]}', toolResult: '{}', timestamp: ago(2) },
      { id: 'demo-ac3', agentId: 'demo-a2', eventType: 'Stop', toolName: '', toolInput: '', toolResult: '{}', timestamp: ago(5) },
    ],
    reports: [
      {
        id: 'demo-rep1', project: 'atlas-api', workflowId: 'demo-w2', stepId: 'demo-st1',
        workflowName: 'Super QA', runNumber: 3, status: 'SUCCESS', createdAt: ago(120),
        htmlUrl: '',
        report: {
          schema: 'neoncore.workflow-report/1',
          header: { project: 'Atlas', overallStatus: 'SUCCESS', runId: 'demo-w2' },
          executiveSummary: 'Walked every checkout flow against staging. All nine flows passed, one accessibility warning on the payment step (missing label on the CVV field) which is filed but not blocking. No regressions found.',
          outcome: { tasksCompleted: 9, tasksTotal: 9, testsPassed: 42, testsTotal: 42, issues: 1, warnings: 1, humanActionsRequired: 0 },
        },
      },
    ],
    permissions: [
      { id: 'demo-perm1', agentId: 'demo-a3', toolName: 'AskUserQuestion', toolInput: '{"questions":[{"question":"Round half-up or half-even?","options":[{"label":"half-up"},{"label":"half-even"}]}]}', description: 'Rounding rule for ledger totals', status: 'pending', createdAt: ago(2), decidedAt: null, response: '' },
    ],
  };
}

type Dataset = ReturnType<typeof seed>;
let state: Dataset | null = null;

/** The current demo data. Mutated by demo interactions so the app behaves like an app. */
export function demoDataset(): Dataset {
  if (!state) state = seed();
  return state;
}

/** Forget everything the demo did. Called when demo mode is switched off. */
export function resetDemoData(): void {
  state = null;
}

// ── The seam ───────────────────────────────────────────────────────────────────────────

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** `/api/workflows/v2/x/start` → ['workflows','v2','x','start'] */
function segments(url: string): string[] {
  const path = url.replace(/^[a-z]+:\/\/[^/]+/i, '').split('?')[0];
  return path.replace(/^\/api\/?/, '').split('/').filter(Boolean);
}

/**
 * A `fetchImpl` that answers everything locally.
 *
 * `realFetch` is taken as an argument ONLY so a test can pass a fetch that throws, proving
 * nothing reaches it. Production passes the real one and it is still never called — which is
 * the property worth testing rather than asserting.
 */
export function createDemoFetch(_realFetch: typeof fetch = fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const seg = segments(url);
    const data = demoDataset();

    let body: Record<string, unknown> = {};
    if (typeof init?.body === 'string') {
      try { body = JSON.parse(init.body) as Record<string, unknown>; } catch { body = {}; }
    }

    // ── Reads ────────────────────────────────────────────────────────────────────────
    if (method === 'GET') {
      const shaped = objectShaped(seg, data);
      if (shaped !== undefined) return json(shaped);

      switch (seg[0]) {
        case 'agents':      return json(seg.length === 1 ? data.agents : data.agents.find((a) => a.id === seg[1]) ?? null);
        case 'workflows':   return json(demoWorkflows(seg, data));
        case 'tasks':       return json(seg.length === 1 ? data.tasks : data.tasks.find((t) => t.id === seg[1]) ?? null);
        case 'projects':
          if (seg.length === 1) return json(data.projects);
          if (seg.length >= 3) return json([]);   // /projects/:id/learnings and friends
          return json(data.projects.find((pr) => pr.id === seg[1]) ?? null);
        case 'goals':
          // Only /goals/:id is a lookup. Everything deeper — /goals/:id/decompositions,
          // /goals/drafts/... — is a collection of its own.
          if (seg.length === 1) return json(data.goals);
          if (seg.length >= 3 || seg[1] === 'drafts') return json([]);
          return json(data.goals.find((g) => g.id === seg[1]) ?? null);
        case 'goal-pilots': {
          // One pilot, mid-pipeline, on demo-g1 — see demoGoalPilot.ts.
          if (seg.length === 1) return json(demoPilotsFor(new URL(url, 'http://demo').searchParams.get('goalId')));
          if (seg[1] === 'candidates') return json(DEMO_CANDIDATES);
          // What the map's "Features in progress" lists: every demo feature with its pipeline under way.
          if (seg[1] === 'active') return json((data.goals as Goal[]).flatMap((g): ActiveFeature[] => (g.status !== 'active' || !g.pilot ? [] : [{
            pilotId: g.pilot.id, goalId: g.id, projectId: g.projectId ?? '', name: g.name, phase: g.pilot.phase, agentIds: [], worktrees: [], branch: '',
            stage: g.pilot.stagesTotal > 0 ? { position: g.pilot.stagesDone + 1, total: g.pilot.stagesTotal, title: 'Build' } : null, needsYou: g.pilot.phase === 'clarifying' ? 'The planner asked you a question' : '',
          }])));
          return json(DEMO_PILOT);
        }
        case 'activity':    return json(data.activity);
        case 'journal':
          // /journal/projects is the REPO list the journal is keyed by — repo names, not the
          // projects table. An empty answer here demos the journal as if nothing had ever run.
          if (seg[1] === 'projects' && seg.length === 2) {
            return json(data.agents.map((a) => ({
              project: a.repoName, sessionCount: 3 + (a.repoName.length % 5), lastSeen: a.lastSeen,
              lastSession: a.lastSeen,
            })));
          }
          if (seg[1] === 'projects' && seg[3] === 'reports') return json(data.reports);
          return json([]);
        case 'permissions': return json(seg[1] === 'pending' ? data.permissions : data.permissions);
        // Everything else a screen might read is a COLLECTION, and an empty one renders as
        // "nothing yet" — a correct-looking demo rather than an error dialog.
        default:            return json([]);
      }
    }

    // ── Writes ───────────────────────────────────────────────────────────────────────
    // Applied to the local dataset so the demo behaves like an app: things you create appear,
    // things you delete disappear. None of it leaves this tab.
    if (method === 'POST' && seg[0] === 'tasks' && seg.length === 1) {
      const task = {
        id: `demo-k${Date.now()}`, title: String(body.title ?? 'Untitled task'), prompt: String(body.prompt ?? ''),
        status: 'queued', priority: Number(body.priority ?? 2), projectId: String(body.projectId ?? 'demo-p1'),
        createdAt: new Date().toISOString(), dependsOn: [],
      };
      data.tasks.unshift(task as (typeof data.tasks)[number]);
      return json(task, 201);
    }

    if (method === 'POST' && seg[0] === 'workflows' && seg.includes('start')) {
      // Looks like a started run so the UI advances, and starts nothing.
      const run = {
        id: `demo-run-${Date.now()}`, name: 'Demo Run', description: '', status: 'running',
        templateId: seg[2] ?? 'demo-t1', runNumber: 1, createdAt: new Date().toISOString(),
        startedAt: new Date().toISOString(),
        stepSummary: { total: 6, completed: 0, running: 1, failed: 0, pending: 5, stepNames: [], projects: [] },
      };
      data.workflows.unshift(run as unknown as (typeof data.workflows)[number]);
      return json({ workflow: run, steps: [] }, 201);
    }

    if (method === 'DELETE') {
      const id = seg[seg.length - 1];
      for (const key of ['tasks', 'workflows', 'projects', 'goals'] as const) {
        const list = data[key] as { id: string }[];
        const i = list.findIndex((r) => r.id === id);
        if (i >= 0) { list.splice(i, 1); break; }
      }
      return json({ ok: true });
    }

    // Anything else — a route this file has never heard of. Absorbed with a plausible success
    // rather than passed through. THIS is the line that makes demo mode safe.
    return json({ ok: true, demo: true });
  }) as unknown as typeof fetch;
}


/**
 * The GETs that return an OBJECT rather than a collection.
 *
 * THIS LIST EXISTS BECAUSE ITS ABSENCE WAS A BLANK SCREEN. Demo mode answered every unknown GET
 * with `[]`, and `useAgents` reads `roster.self.serverId` off GET /peers — so `.self` was
 * undefined and the app died on boot with "Cannot read properties of undefined (reading
 * 'serverId')". Absorbing a request safely is only half the job; the answer has to be usable.
 *
 * Completeness is not maintained by hand: a test reads every `request<T>('/path')` out of the
 * client and fails when a demo answer disagrees with the declared shape, so an endpoint added
 * later is caught there rather than in front of an audience.
 *
 * Returns undefined when the path is not object-shaped, so the caller falls through to the
 * collection default.
 */
function objectShaped(seg: string[], data: Dataset): unknown | undefined {
  const p = seg.join('/');

  // The roadmap of a project and the goals above the projects: `[]` left both screens blank.
  if (seg[0] === 'roadmap' && seg.length === 2) return demoRoadmap(seg[1], data);
  if (p === 'objectives') return demoObjectives(data);
  // A project's own pages: its spec (the board, the spec tab), its changelog and its architecture page.
  if (seg[0] === 'projects' && seg.length === 3 && seg[2] === 'spec') return demoSpec(seg[1], data);
  if (seg[0] === 'projects' && seg.length === 3 && seg[2] === 'changelog') return { kinds: ['added', 'changed', 'fixed', 'removed', 'security'], entries: [] };
  if (seg[0] === 'projects' && seg[2] === 'architecture') return { html: '' };
  if (seg[0] === 'projects' && seg[2] === 'release-plan') return { plan: null, releases: [], detected: { version: '', desktop: false, android: false, ios: false, files: [] } };
  if (seg[0] === 'projects' && seg[2] === 'delivery-numbers') return {
    windowDays: 90, leadTime: { days: null, features: 0 }, frequency: { last30: 0, last90: 0, perWeek: null },
    changeFailure: { rate: null, failed: 0, total: 0, failedDeploys: 0 }, restore: { hours: null, restored: 0, open: 0 }, releases: [],
  };
  // Every project's rewards at once: the medals on the map's signs.
  if (p === 'rewards') return { projects: (data.projects as { id: string }[]).map((x) => objectShaped(['rewards', x.id], data)) };
  if (seg[0] === 'rewards' && seg.length === 2 && seg[1] !== 'world') {
    const f = (id: string, label: string, count: number, tiers: number[]) => ({ id, label, count, next: tiers.find((t) => count < t) ?? null, tiers: tiers.map((t) => ({ threshold: t, earned: count >= t, label: `Demo — ${t} ${label.toLowerCase()}` })) });
    const families = [
      f('features', 'Features delivered', 27, [1, 5, 10, 25, 50, 75, 100]), f('epics', 'Epics delivered', 4, [1, 3, 5, 10, 25, 50]), f('releases', 'Releases shipped', 12, [1, 5, 10, 25]), f('bugs', 'Bugs fixed', 31, [1, 5, 10, 25, 50, 100]),
      f('qa', 'QA runs', 60, [5, 25, 50, 100]), f('clean', 'Clean deliveries', 6, [1, 5, 10, 25]), f('streak', 'Clean streak', 3, [3, 5, 10]), f('ontime', 'On time', 11, [5, 10, 25]), f('fastfix', 'Fast fixes', 5, [1, 5, 10]),
      f('commend', 'Commendations', 2, [1, 2, 3, 4, 10, 25]), f('briefing', 'Mission Briefings', 1, [1, 3, 10]), f('mvp', 'MVP shipped', 1, [1]), f('firsttry', 'QA first try', 1, [1, 5, 10]), f('epicstreak', 'Epic streak', 2, [2, 3, 5]), f('epicqa', 'Epics through QA', 5, [1, 5, 10, 25]), f('goal', 'Goals reached', 1, [1, 2, 3, 4]),
    ];
    return { projectId: seg[1], name: 'Demo', color: '#5AAEFF', families, rank: null, earned: families.reduce((n, x) => n + x.tiers.filter((t) => t.earned).length, 0), total: families.reduce((n, x) => n + x.tiers.length, 0) };
  }
  if (p === 'logs') return { lines: [], hasMore: false, sources: [] };

  // Federation identity — the one that crashed the app.
  if (p === 'peers') {
    return {
      self: { serverId: 'demo-server', name: 'Demo', url: '', version: 'demo' },
      peers: [],
    };
  }
  if (p === 'health') return { status: 'ok', timestamp: new Date().toISOString() };

  // The server's desktop notifications — none in a demo: nothing reaches this machine's OS.
  if (p === 'push/desktop') return { mode: 'off', available: false, notifier: '', reason: 'demo mode', envOverride: false };

  // Goal Pilot objects: the registries the guided form renders, and "what was the planner asked".
  if (p === 'goal-pilots/meta') return DEMO_PILOT_META;
  if (seg[0] === 'goal-pilots' && seg[1] === 'requests' && seg[2]) {
    return { id: seg[2], pilotId: 'demo-pilot-1', kind: 'scope', round: 1, status: 'ready', agentId: '', notes: [], error: '', queued: false,
      createdAt: new Date().toISOString(), completedAt: null, prompt: '(demo mode — no planner was asked anything)' };
  }

  /**
   * A run's autonomy posture.
   *
   * `resolutions` IS REQUIRED and must be an array. AutonomyControl declares it non-optional
   * and reads `state.resolutions.length` three times without guarding, so omitting it threw
   * "Cannot read properties of undefined (reading 'length')" and unmounted the whole app —
   * a white screen whose only exit is the ?demo=off URL. The real route returns
   * `{ ...effectiveAutonomy(id), resolutions: listAutoResolutions(id, 10) }`
   * (routes/workflows.ts:1753); this mirrors that, not a subset of it.
   */
  if (seg[0] === 'workflows' && seg[1] === 'v2' && seg[3] === 'autonomy') {
    return { level: 'full', source: 'workflow', expiresAt: null, resolutions: [] };
  }

  // The queue is an object with lanes, not a bare list.
  if (p === 'queue') return { items: [], lanes: [], paused: false };

  if (p === 'activity/burn-rate') return { perHour: 0, perDay: 0, samples: [] };
  if (p === 'activity/usage-series') return { series: [], total: 0, byCartridge: [], byProject: [] };
  if (seg[0] === 'activity' && seg[1] === 'usage') return { totalTokens: 0, totalCostUsd: 0, sessions: [] };

  // Settings and New Repo: `[]`, or an object of another shape, blanked the app the moment either opened.
  if (p === 'repos/browse') return { current: '/demo', parent: null, dirs: ['atlas-api', 'atlas-web', 'ledger-svc', 'pulse-mobile'] };
  if (p === 'repos') return { repos: [], projectsDirs: ['/demo'] };
  if (p === 'settings') return { projects_dir: JSON.stringify(['/demo']) };
  if (p === 'github/accounts') return { accounts: [{ login: 'demo', active: true }] };
  if (p === 'tools/status') return {};
  if (p === 'themes') return { active: 'scifi', builtIn: [{ id: 'scifi', name: 'Neon Outpost', blurb: 'The drawn sci-fi outpost NeonCore ships with.' }], custom: [] };
  // Git reads are objects: a status and a diff both describe one repo.
  if (seg[0] === 'git' && (seg[2] === 'status' || seg[2] === 'diff' || seg[1] === 'status')) {
    return seg[2] === 'diff'
      ? { diff: '', files: [], additions: 0, deletions: 0 }
      : { branch: 'main', dirty: false, ahead: 0, behind: 0, files: [] };
  }
  if (seg[0] === 'epics' && seg[1] === 'scan') return { epics: [], tasks: [] };
  if (p === 'journal/search') return { sessions: [], knowledge: [] };
  if (seg[0] === 'journal' && seg[1] === 'sessions') return null;

  return undefined;
}

const demoDay = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/** A project's roadmap: three epics, one of each state, its own demo features in the one under way. */
function demoRoadmap(projectId: string, data: Dataset): RoadmapChart {
  const project = (data.projects as { id: string; name: string }[]).find((x) => x.id === projectId) ?? { id: projectId, name: 'Demo' };
  const feature = (id: string, name: string, state: RoadmapFeatureState, epicId: string, due: number): RoadmapFeature => ({
    id, name, slug: id, state, epicId, startDate: demoDay(due - 14), targetDate: demoDay(due), completedAt: state === 'delivered' ? demoDay(due - 1) : null, dependsOn: [], blockedBy: [], summary: '',
  });
  const own = (data.goals as { id: string; name: string; projectId: string }[]).filter((g) => g.projectId === projectId);
  const lists: { id: string; name: string; outcome: string; icon: string; due: number; features: RoadmapFeature[] }[] = [
    { id: 'demo-e1', name: 'Foundations', outcome: 'The service is safe to build on.', icon: 'shield', due: -20, features: [feature('demo-f1', 'Audit trail', 'delivered', 'demo-e1', -32), feature('demo-f2', 'SOC 2 evidence', 'delivered', 'demo-e1', -20)] },
    { id: 'demo-e2', name: 'Speed and limits', outcome: 'Heavy accounts stop slowing everyone else.', icon: 'rocket', due: 18, features: [...own.map((g, i) => feature(g.id, g.name, i === 0 ? 'under-way' : 'planned', 'demo-e2', 10 + i * 8)), feature('demo-f3', 'Rate-limit headers', 'planned', 'demo-e2', 18)] },
    { id: 'demo-e3', name: 'Self-serve', outcome: 'A customer starts without talking to us.', icon: 'compass', due: 60, features: [feature('demo-f4', 'Usage page', 'planned', 'demo-e3', 45), feature('demo-f5', 'Plan changes', 'planned', 'demo-e3', 60)] },
  ];
  const epics: RoadmapEpic[] = lists.map((e, position) => {
    const done = e.features.filter((f) => f.state === 'delivered').length;
    return {
      id: e.id, name: e.name, outcome: e.outcome, icon: e.icon, position, features: e.features, progress: { done, total: e.features.length },
      nextUp: e.features.find((f) => f.state === 'planned')?.id ?? null, targetDate: demoDay(e.due), dependsOn: [], blockedBy: [], qa: done === e.features.length ? 'passed' : 'open',
      deliveredAt: done === e.features.length ? demoDay(e.due) : null, onTime: done === e.features.length,
    };
  });
  const all = epics.flatMap((e) => e.features);
  const count = (state: RoadmapFeatureState) => all.filter((f) => f.state === state).length;
  return {
    project: { id: project.id, name: project.name }, vision: 'Every customer can see, control and trust what the service does for them.', goal: null, promise: '', epics, unassigned: [],
    range: { from: demoDay(-60), to: demoDay(90) }, today: demoDay(0), totals: { planned: count('planned'), 'under-way': count('under-way'), delivered: count('delivered'), late: count('late') },
  };
}

function demoSpec(projectId: string, data: Dataset): ProjectSpec {
  const project = (data.projects as { id: string; name: string; color?: string }[]).find((x) => x.id === projectId);
  return {
    generatedAt: new Date().toISOString(), project: { id: projectId, name: project?.name ?? 'Demo', description: '', repos: [], mainRepo: '', color: project?.color ?? '' },
    architecture: '', features: [], groups: [], totals: { features: 0, existing: 0, planned: 0, inProgress: 0, delivered: 0, done: 0, paused: 0, verified: 0, gaps: 0, intentOnly: 0 },
  };
}

/** No goal above the projects in the demo: the screen says so and lists the projects that serve none. */
function demoObjectives(data: Dataset): { objectives: ObjectiveCard[]; unattached: { id: string; name: string; color: string }[] } {
  return { objectives: [], unattached: (data.projects as { id: string; name: string; color: string }[]).map((x) => ({ id: x.id, name: x.name, color: x.color })) };
}

function demoWorkflows(seg: string[], data: Dataset): unknown {
  if (seg.length === 1) return data.workflows;
  // /workflows/v2/:id/runs is the run history — a list, not the run itself.
  if (seg[1] === 'v2' && seg[3] === 'runs') return data.workflows.filter((w) => w.templateId);
  // GET /workflows/v2/:id returns { workflow, steps } — the canvas reads both.
  if (seg[1] === 'v2' && seg[2]) {
    const wf = data.workflows.find((w) => w.id === seg[2]) ?? data.workflows[0] ?? null;
    return { workflow: wf, steps: [] };
  }
  return data.workflows.find((w) => w.id === seg[1]) ?? null;
}
