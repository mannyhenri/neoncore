/**
 * The attention vocabulary is OWNED by lib/workflow-attention.ts, where `ATTENTION_REASONS`
 * is an ordered const array — the order encodes which blockage to send someone to first, and
 * the goal-level health rollup ranks by index into it. Importing the type (type-only, so no
 * runtime cycle) keeps one source of truth: it used to be spelled inline here AND in the
 * shared client package, so adding a reason meant remembering three places.
 */
import type { AttentionReason } from './lib/workflow-attention.js';
export type { AttentionReason };

export type AgentMode = 'manual' | 'trust' | 'plan';
export type AgentType = 'claude' | 'codex';
/** Every engine NeonCore runs. db.ts retires rows naming anything else; /register refuses it. */
export const SUPPORTED_ENGINES: readonly AgentType[] = ['claude', 'codex'];

// ── Confer (standalone multi-agent collaboration) ──────────────────────────
export type ConferStatus = 'running' | 'completed' | 'failed' | 'cancelled';

export interface ConferMilestone {
  id: string;
  sessionId: string;
  idx: number;
  key: string;
  name: string;
  /** Which build round this is (1 for every non-repeated milestone). */
  round: number;
  status: 'pending' | 'active' | 'done';
  /** Participant agentIds that have signalled this milestone complete. */
  doneIds: string[];
  dispatchedAt: string | null;
  completedAt: string | null;
}

export interface ConferSession {
  id: string;
  repoName: string;
  repoPath: string;
  task: string;
  /** Short human subject, derived from `task` — what a list row shows instead of an id. */
  taskLabel: string;
  participantIds: string[];
  status: ConferStatus;
  currentMilestone: number;
  error: string;
  createdAt: string;
  completedAt: string | null;
  /** How the panel relates to the task: split into slices vs. one shared solution. */
  mode: 'collaborate' | 'divide';
  /**
   * How many times the build/fix milestone runs before the cycle moves on (1 = the classic
   * single build). Each round is a real milestone with its own dispatch, all-hands gate and
   * commit+push, so a 20-item bug list can be worked in batches instead of one rushed pass.
   */
  buildRounds: number;
  /** Whether each agent works in its own git worktree+branch (divide mode only). */
  isolation: 'shared' | 'worktree';
  /** agentId → the worktree provisioned for it (present only when isolation = worktree). */
  worktrees?: Record<string, { path: string; branch: string }>;
  milestones?: ConferMilestone[];
}

export interface Agent {
  id: string;
  name: string;
  machine: string;
  repoPath: string;
  repoName: string;
  branch: string;
  currentTask: string;
  status: 'working' | 'idle' | 'waiting' | 'offline' | 'background';
  trustMode: boolean;
  plansIncluded: boolean;
  mode: AgentMode;
  agentType: AgentType;
  lastSeen: string;
  sessionId: string;
  lastMessage: string;
  pendingQuestion: string;
  /**
   * Ordinary cartridge recovery state. Workflow recovery lives on workflow_steps;
   * these fields support ad hoc terminal sessions that shut down mid-task.
   */
  recoveryStatus: '' | 'interrupted' | 'recovered' | 'recovery_failed' | 'dismissed';
  interruptedAt: string;
  activeObjective: string;
  /**
   * Work-standard gate (docs/WORK-STANDARD.md). 'needs_review' means the agent stopped
   * without filing a completion report and was released after the block cap — the task is
   * probably half-done and a human should look. '' is the normal state.
   */
  standardState: '' | 'needs_review';
  /**
   * Work this cartridge started that is still running after its turn ended (status 'background'):
   * a background shell, Monitor, subagent or workflow, from the Stop hook's background_tasks.
   * Optional: older servers do not send it.
   */
  background?: { taskId: string; kind: string; description: string; startedAt: string; deadlineAt: string }[];
  /**
   * The cartridge's LIVE sessions (lib/cartridge-sessions.ts). Usually one; several when more than
   * one session of this engine runs in the repo — then a message can name the one it is for.
   * Optional: older servers, and events built outside the agents route, do not send it.
   */
  sessions?: import('./lib/cartridge-sessions.js').CartridgeSession[];
  /** A terminal's own agent (lib/session-agents.ts): its cartridge ('' = a cartridge itself) and its session. */
  parentAgentId?: string;
  seatSession?: string;
  /** What a terminal's own agent is on: its last prompt, else its first ('' when none). */
  seatLabel?: string;
  /**
   * Which model this cartridge runs, as the capability router keys on it. Reported by
   * the engine in its trouble-signal payload, NOT at registration — the relay registers
   * every cartridge and does not know the model.
   */
  /** Model this cartridge runs, when known. Optional: most engines never report one. */
  model?: string;
  /**
   * When the user put this cartridge away ('' = visible). Orthogonal to `status`: a
   * dismissed agent is often still alive and working. Any activity from the session
   * clears it automatically, so it comes back the moment you use it again.
   */
  dismissedAt: string;
}

export interface Activity {
  id: string;
  agentId: string;
  eventType: string;
  toolName: string;
  toolInput: string; // JSON string
  toolResult: string; // JSON string
  timestamp: string;
}

export type TranscriptEngine = 'claude' | 'codex';
export type TranscriptRole = 'user' | 'assistant' | 'tool_result' | 'system';

// A single parsed transcript entry. `content` is a JSON string of content blocks:
// [{ type: 'text'|'thinking'|'tool_use'|'tool_result', ... }]
export interface TranscriptEvent {
  id: string;
  agentId: string;
  sessionId: string;
  seq: number;
  role: TranscriptRole;
  content: string; // JSON string of content blocks
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  engine: TranscriptEngine;
  ts: string;
}

export interface TurnUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  model: string;
}

export type TaskStatus = 'queued' | 'claimed' | 'in_progress' | 'done' | 'failed' | 'cancelled';

export interface Task {
  id: string;
  title: string;
  prompt: string;
  projectId: string | null;
  status: TaskStatus;
  assignedAgentId: string | null;
  priority: number;
  result: string;
  error: string;
  createdAt: string;
  claimedAt: string | null;
  completedAt: string | null;
}

export interface PermissionRequest {
  id: string;
  agentId: string;
  toolName: string;
  toolInput: string; // JSON string
  description: string;
  // 'expired'          — the TTL sweep in index.ts gave up waiting (was already written
  //                       here and missing from this union).
  // 'answered_elsewhere' — the human answered in the terminal; the agent moved on and the
  //                       row was closed from the activity ingest.
  status: 'pending' | 'allowed' | 'denied' | 'timeout' | 'expired' | 'answered_elsewhere';
  createdAt: string;
  decidedAt: string | null;
  response: string; // JSON string — answers for AskUserQuestion, feedback for ExitPlanMode
}

/**
 * Every way a dispatch can leave this server.
 *
 * Named rather than boolean because `delivered` cannot distinguish a relay
 * websocket from an addressed inbox socket from a keystroke typed into whatever
 * window happened to be frontmost — three things with very different
 * reliability. It matters most for `inbox-socket`, which resolves
 * ASYNCHRONOUSLY: there, `delivered: false` means "handed over, answer pending"
 * rather than "nothing was listening", and without a transport name nothing can
 * tell those apart.
 */
export type DeliveryTransport =
  | 'primary-socket'
  | 'agent-room'
  | 'inbox-socket'
  | 'no-channel';

export interface Command {
  id: string;
  agentId: string;
  text: string;
  source: 'dashboard';
  status: 'pending' | 'delivered' | 'failed';
  createdAt: string;
  deliveredAt: string | null;
  /**
   * Whether the command actually reached a live channel (relay/extension socket, or a
   * terminal). NOT persisted — it is the dispatch-time answer to "did this go anywhere?".
   * `false` means it was queued into the void: nothing was listening. Callers must check
   * it, or a workflow step will sit `running` forever waiting on a command nobody received.
   */
  delivered?: boolean;
  /**
   * WHICH transport carried it. Persisted on the row, because the returned
   * object answers the question only for the caller who already knew — the
   * dashboard, a retry and an operator asking why a dispatch vanished all read
   * the row instead.
   */
  transport?: DeliveryTransport;
  /** The session of the cartridge this was addressed to ('' or absent = the cartridge). lib/cartridge-sessions.ts */
  targetSession?: string;
  /** The relay of that session, when it has one: a relay ignores a command naming another. */
  targetRelay?: string;
}

export interface CommandAttachmentInput {
  name: string;
  mimeType: string;
  size: number;
  dataBase64: string;
}

export interface AgentMemory {
  id: string;
  agentId: string;
  project: string;
  category: string;
  content: string;
  source: 'auto' | 'manual';
  active: boolean;
  createdAt: string;
}

export interface Session {
  id: string;
  agentId: string;
  sessionId: string;
  project: string;
  repoPath: string;
  machine: string;
  branch: string;
  startedAt: string;
  endedAt: string | null;
  status: 'active' | 'ended' | 'summarized';
  activityCount: number;
  summary: string;
}

export interface StuckAlert {
  agentId: string;
  pattern: string;
  severity: 'high' | 'medium';
  suggestion: string;
  detectedAt: string;
}


// Workflow types
export type WorkflowPhase = 'research' | 'coding' | 'review';
export type WorkflowStatus = 'pending' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
export type PlayerRole = 'research' | 'coding' | 'review';
export type PlayerType = 'vscode-agent';

export interface WorkflowPlayer {
  id: string;
  name: string;
  playerType: PlayerType;
  modelId?: string;
  roles: PlayerRole[];
  agentId?: string;
}

export interface PhaseResult {
  playerId: string;
  playerName: string;
  phase: WorkflowPhase;
  round: number;
  output: string;
  completedAt: string;
  error?: string;
  fallbackModel?: string;
}

export interface WorkflowPhaseState {
  phase: WorkflowPhase;
  status: WorkflowStatus;
  currentRound: number;
  startedAt: string;
  completedAt: string;
  playerResults: PhaseResult[];
}

export interface Workflow {
  id: string;
  name: string;
  jiraTaskId: string;
  /** Short human subject for the run, derived from `initialContext` at write time. */
  contextLabel: string;
  description: string;
  players: WorkflowPlayer[];
  phases: WorkflowPhaseState[];
  status: WorkflowStatus;
  currentPhase: number;
  iteration: number;
  maxIterations: number;
  sharedContext: string;
  initialContext: string;
  /** Set when the run cannot advance without a person. Derived from step state on every read. */
  needsAttention?: {
    reason: AttentionReason;
    stepId: string;
    stepName: string;
    detail: string;
  } | null;
  /**
   * Where a task-list run has got to — done/total (from its latest coverage check, or estimated
   * from dispatch claims) and its progress document. Null for a run that tracks no task list.
   */
  progress?: {
    done: number;
    total: number | null;
    blocked: number;
    basis: 'coverage' | 'claims';
    docPath: string;
    updatedAt: string;
  } | null;
  createdAt: string;
  startedAt: string;
  completedAt: string | null;
  error: string;
  templateId: string | null;
  runNumber: number;
  stepSummary?: {
    total: number;
    completed: number;
    running: number;
    failed: number;
    pending: number;
    stepNames: string[];
    projects: string[];
    /** The agent running each running step right now (lib/step-summary.ts). */
    runningAgentIds: string[];
  };
}

export interface VirtualCartridge {
  id: string;
  name: string;
  directoryPath: string;
  iconIndex: number;
  color: string;
  createdAt: string;
  updatedAt: string;
}

// Command templates
export interface CommandTemplate {
  id: string;
  name: string;
  content: string;
  category: string;
  createdAt: string;
  updatedAt: string;
}

// Goal Cascade types
/** One line about a feature's pipeline, for the feature list. See server routes/goals.ts pilotSummary. */
export interface FeaturePilotSummary {
  id: string;
  phase: 'scoping' | 'clarifying' | 'planning' | 'proposed' | 'staffing' | 'running' | 'paused' | 'completed' | 'cancelled';
  attention: string;
  stagesDone: number;
  stagesTotal: number;
  /** A stage is waiting on the person (approve the acceptance tests, confirm verdicts). */
  awaitingReview: boolean;
  /** The planner did not answer its last request. */
  plannerFailed: boolean;
}

export interface Goal {
  id: string;
  /**
   * PROJECT → FEATURES. A goal row is a FEATURE of the project it is filed under; null for an
   * old-style goal that is not filed under one yet. `position` is its place in the project's list.
   */
  projectId?: string | null;
  position?: number;
  /** 'imported' = it already existed when the project was taken on (generated from the codebase — "✦ Generate with AI"). */
  origin?: 'imported' | '';
  /** When it was marked done ('' while it is not). */
  doneAt?: string;
  /** Where the person placed it on the board: '' = where its state puts it, else 'todo' | 'progress' | 'qa'. */
  roadmapLane?: '' | 'todo' | 'progress' | 'qa';
  /** Above the MVP cut line a Mission Briefing set. */
  mvp?: boolean;
  /** Its capability group on the spec: '<group> · <sub-area>', '<group>', or '' (unsorted). */
  area?: string;
  /** Where the feature's pipeline stands (its latest pilot); null when it was never started. */
  pilot?: FeaturePilotSummary | null;
  name: string;
  description: string;
  /** THE PROMISE (lib/promise.ts): who gets what, in their words. '' = not written yet. */
  promise?: string;
  successMetric: string;
  /** EARS-form statements. What "done" is judged against — the executive's `verify:` line. */
  acceptanceCriteria: string;
  /** Explicitly out of scope. The field that fights over-reach. */
  noGos: string;
  rabbitHoles: string;
  invariants: string;
  keyResults: { metric: string; baseline?: string; target?: string; measure?: string }[];
  tokenBudget: number | null;
  budgetUsd: number | null;
  status: 'active' | 'achieved' | 'paused';
  createdAt: string;
  updatedAt: string;
  projectCount?: number;
  /** Cartridges this goal actually reaches. 0 means the brief injects nothing and cost is 0. */
  reach?: number;
  runCount?: number;
  tokensUsed?: number;
  costUsd?: number;
  /**
   * Derived completion across this goal's runs. `fraction` is null when there is NOTHING TO
   * MEASURE — no projects, no runs, or only cancelled ones — which is not the same as 0.
   * See lib/goal-progress.ts.
   */
  progress?: {
    completedSteps: number;
    totalSteps: number;
    fraction: number | null;
    runsCounted: number;
  };
  /** PM surface (Phase 7). '' means UNSET in every case, never a default. */
  targetDate?: string;
  owner?: string;
  investmentCategory?: string;
  autonomy?: string;
  /**
   * What a planning document settled for it that has no column of its own (lib/plan-scope.ts):
   * in scope, assumptions, the work type, the document's own words. {} when it was not planned from one.
   */
  documentedScope?: { inScope?: string; assumptions?: string; workType?: string; size?: string; source?: string };
  /** Where the goal stands against its target date. null when no date was set. */
  schedule?: {
    targetDate: string;
    daysRemaining: number;
    state: 'overdue' | 'due-soon' | 'on-time' | 'met';
    detail: string;
  } | null;
  /** The worst blockage across this goal's runs, or null when nothing needs a human. */
  health?: {
    reason: AttentionReason;
    runId: string;
    runName: string;
    stepName: string;
    detail: string;
    blockedRuns: number;
  } | null;
}

export interface Project {
  /** The goal above projects it serves (lib/objectives.ts): '' when none. */
  objectiveId?: string;
  /** When it was archived ('' = in use): off the map and the lists until restored. */
  archivedAt?: string;
  /** The command that proves each epic as a whole (lib/qa/epic-acceptance.ts); an epic may override it. */
  qaCommand?: string;
  /** The next epic's features wait until this one passes QA (opt-in). */
  epicQaGate?: boolean;
  /** THE PLAN, IN THE REPO: kept in <repo>/neoncore/ (lib/plan-sync.ts). */
  planSync?: { enabled: boolean; dir: string; syncedAt: string; error: string };
  id: string;
  goalId: string | null;
  goalName?: string;
  name: string;
  description: string;
  primaryRepo: string;
  /** Repos this project owns. Work done in any of them is the project's work — replaces
   *  hanging a project_id on individual tasks, which only counted work someone tagged. */
  cartridges?: string[];
  color: string;
  createdAt: string;
  updatedAt: string;
  runCount?: number;
  tokensUsed?: number;
  costUsd?: number;
  lastRunStatus?: string | null;
  lastRunAt?: string | null;
  activeRunCount?: number;
  /** How the product is built (markdown) — read by the planner when it scopes each feature. */
  architecture?: string;
  /** The project has an architecture page (served at /docs/architecture?format=html, shown in the Architecture tab). */
  hasArchitecturePage?: boolean;
  /** The planner notes changed since the architecture page was drawn from them. */
  architecturePageStale?: boolean;
  /** Rewrite docs/product/ in the main repo whenever a feature changes. */
  docsAutoPublish?: boolean;
  /** When docs/product/ was last written ('' = never), and why the last attempt failed. */
  docsPublishedAt?: string;
  docsPublishError?: string;
  /** PROJECT → FEATURES: how many features the project lists, and how far along they are. */
  featureCount?: number;
  /** Features that already existed when the project was taken on (imported) — not counted above. */
  featuresExisting?: number;
  featuresDone?: number;
  featuresActive?: number;
  featuresNeedYou?: number;
}

// Workflow Step types (V2 canvas workflows)
export type StepExecutorType = 'claude-code' | 'review-gate' | 'deliberation' | 'confer' | 'quality-gate' | 'command' | 'connector' | 'decision' | 'suite';
export type StepStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped';

export interface WorkflowStep {
  id: string;
  workflowId: string;
  name: string;
  description: string;
  positionX: number;
  positionY: number;
  executorType: StepExecutorType;
  executorId: string;
  executorConfig: Record<string, unknown>;
  autoAdvance: boolean;
  status: StepStatus;
  result: string;
  error: string;
  dispatchedPrompt: string;
  dependsOn: string[];
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  recoveryStatus: string; // '' | 'interrupted' | 'recovering' | 'recovered' | 'recovery_failed'
  interruptedAt: string | null;
  recoveryAttempts: number;
  /**
   * Why this step ran somewhere other than where it was pinned — a capability-routing
   * substitution, or a missing cartridge. Deliberately NOT `error`: the step ran correctly,
   * and the UI paints `error` red, so recording it there makes working behaviour look
   * broken and erodes trust in the routing we want left enabled.
   */
  routingNote: string;
}

// Workflow step execution log
export type StepLogType = 'info' | 'success' | 'error' | 'warn' | 'llm';

export interface WorkflowStepLog {
  workflowId: string;
  stepId: string;
  stepName: string;
  message: string;
  type: StepLogType;
  timestamp: string;
}

// WebSocket events
export type ServerToClientEvents = {
  agent_registered: (agent: Agent) => void;
  agent_updated: (agent: Agent) => void;
  /** A cartridge's live sessions changed (one started, ended, was labelled, or became primary). */
  agent_sessions_updated: (data: { agentId: string; sessions: import('./lib/cartridge-sessions.js').CartridgeSession[] }) => void;
  activity_logged: (activity: Activity) => void;
  transcript_event: (event: TranscriptEvent) => void;
  turn_complete: (data: { agentId: string; sessionId: string; engine: TranscriptEngine; usage: TurnUsage }) => void;
  task_created: (task: Task) => void;
  task_updated: (task: Task) => void;
  permission_requested: (request: PermissionRequest) => void;
  permission_decided: (request: PermissionRequest) => void;
  command_send: (command: Command) => void;
  agent_mode_changed: (data: { agentId: string; mode: AgentMode; sessionId: string }) => void;
  /** The queue changed — an item enqueued, started, finished, or a lane halted. */
  queue_updated: (items: unknown[]) => void;
  agent_stuck: (alert: StuckAlert) => void;
  agent_unstuck: (data: { agentId: string }) => void;
  memory_updated: (data: { agentId: string }) => void;
  permissions_expired: (data: { count: number }) => void;
  // A completion report came back from a cartridge and is now readable in that repo's journal.
  workflow_report_stored: (data: { id: string; project: string; workflowId: string }) => void;
  workflow_updated: (workflow: Workflow) => void;
  workflow_deleted: (data: { id: string }) => void;
  workflow_step_updated: (step: WorkflowStep) => void;
  workflow_step_log: (log: WorkflowStepLog) => void;
  workflow_step_recovery: (data: {
    stepId: string;
    workflowId: string;
    name: string;
    status: string;
    recoveryStatus: string;
    interruptedAt: string | null;
    recoveryAttempts: number;
  }) => void;
  virtual_cartridge_updated: (vc: VirtualCartridge) => void;
  confer_updated: (session: ConferSession) => void;
  auto_approve_plan: (data: { agentId: string }) => void;
  plan_executed: (data: { agentId: string }) => void;
  session_started: (data: { agentId: string; project: string; sessionId: string }) => void;
  session_ended: (data: { agentId: string; project: string; sessionId: string }) => void;
  heartbeat_fired: (data: { heartbeatId: string; runId: string; projectId: string | null; templateId: string; label: unknown; firedAt: string; nextRunAt: string }) => void;
  machine_updated: (machine: Machine) => void;
  // Server → runner: launch a cartridge on this machine (delivered to the machine's room).
  launch_cartridge: (data: { machineId: string; repoPath: string; agentType: AgentType; sessionId: string; context: string; resumeSessionId?: string }) => void;
  // Server → runner: replace this machine's exposed-folder allowlist (portal-managed).
  machine_set_repos: (data: { machineId: string; repos: MachineRepo[] }) => void;
  // Server → runner: scan a directory ON that machine and add the git repos under it.
  machine_scan: (data: { machineId: string; root: string }) => void;
  // Server → runner: read files / write one file / run one command in a repo ON that machine, for
  // the acceptance contract (lib/repo-access.ts ↔ agent/runner/repo-ops.js). Answered by ack.
  repo_op: (data: RepoOpRequest, ack: (result: RepoOpResult) => void) => void;
  /** A Goal Pilot changed — phase, a planner answer, a stage starting or finishing. Refetch it. */
  goal_pilot_updated: (data: { id: string }) => void;
  /** The in-app bell (and the dashboard's browser notification). workflowId is '' for a notice about no one run. */
  workflow_notification: (data: { id: string; workflowId: string; workflowName: string; title: string; body: string; projects: string[]; timestamp: string; kind: 'needs-you' | 'failed' | 'finished' | 'notice' }) => void;
  // The QA section (lib/qa/): a run moved, a finding was recorded, a repair waits for review.
  qa_run_updated: (data: unknown) => void;
  qa_finding_added: (data: unknown) => void;
  qa_repair_added: (data: unknown) => void;
  // Bug Triage (lib/triage/): an issue moved; a step went into its audit log.
  triage_issue_updated: (data: unknown) => void;
  triage_event_added: (data: unknown) => void;
};

export type ClientToServerEvents = {
  subscribe: () => void;
  // relayId (`relay-<pid>`) says WHICH session of the cartridge this socket is — lib/cartridge-sessions.ts.
  register_extension: (data: { machine: string; repoPath: string; agentType?: AgentType; relayId?: string }) => void;
  join_agent_room: (data: { agentId: string; relayId?: string }) => void;
  // Runner → server: this socket belongs to a registered machine (mirrors join_agent_room).
  join_machine_room: (data: { machineId: string }) => void;
  machine_heartbeat: (data: { machineId: string }) => void;
};

/** An instruction to a machine runner to touch one of its repos (see agent/runner/repo-ops.js). */
export type RepoOpRequest =
  | { machineId: string; repoPath: string; op: 'read'; paths: string[] }
  | { machineId: string; repoPath: string; op: 'write'; path: string; content: string }
  | { machineId: string; repoPath: string; op: 'run'; command: string; timeoutMs: number }
  | { machineId: string; repoPath: string; op: 'fingerprint'; ignore: string[]; since: string };

export interface RepoOpResult {
  ok: boolean;
  error?: string;
  files?: { path: string; exists: boolean; content: string; sha256: string; bytes: number; error?: string }[];
  run?: { exitCode: number | null; timedOut: boolean; output: string; durationMs: number };
  fingerprint?: { tree: string; head: string; changed: number | null };
}

/** A directory the runner is allowed to launch a cartridge in. */
export interface MachineRepo {
  path: string;
  name: string;
}

/** A machine running the runner daemon, addressable for remote cartridge launches. */
export interface Machine {
  id: string;
  hostname: string;
  platform: string; // 'win32' | 'darwin' | 'linux'
  arch: string;
  repos: MachineRepo[];
  status: 'online' | 'offline';
  lastSeen: string;
}
