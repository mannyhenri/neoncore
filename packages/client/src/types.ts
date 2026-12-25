export type AgentMode = 'manual' | 'trust' | 'plan';
export type AgentType = 'claude' | 'codex';
/**
 * The engines a person can CHOOSE — every engine picker in the web and phone apps offers these.
 */
export const SELECTABLE_ENGINES = ['claude', 'codex'] as const satisfies readonly AgentType[];
export const ENGINE_NAME: Record<AgentType, string> = { claude: 'Claude', codex: 'Codex' };

/** A directory a machine runner is allowed to launch a cartridge in. */
export interface MachineRepo {
  path: string;
  name: string;
}

/** A machine running the runner daemon — a remote launch target. */
export interface Machine {
  id: string;
  hostname: string;
  platform: string;
  arch: string;
  repos: MachineRepo[];
  status: 'online' | 'offline';
  lastSeen: string;
}

export interface Agent {
  /**
   * Which server this agent was fetched from. '' is the server that served the app;
   * undefined means it was never stamped (a single-server code path).
   *
   * Ids are unique per DATABASE, not across the fleet, so this is what makes a write
   * addressable once more than one server is in the grid.
   */
  origin?: string;
  /** Display name of that server, for the grid badge. */
  originName?: string;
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
   * Ordinary cartridge recovery state. Workflow recovery is tracked per step;
   * these fields support ad hoc terminal sessions that shut down mid-task.
   */
  recoveryStatus: '' | 'interrupted' | 'recovered' | 'recovery_failed' | 'dismissed';
  interruptedAt: string;
  activeObjective: string;
  /**
   * Work-standard gate state (docs/WORK-STANDARD.md). 'needs_review' = the agent stopped
   * without filing a completion report, so the task is probably half-done.
   *
   * Optional on purpose: a federated peer running an older server build will not send this
   * field at all, and a missing field must read as "fine", not as a type error.
   */
  standardState?: '' | 'needs_review';
  /**
   * Work this cartridge started that is still running after its turn ended (status 'background'):
   * a background shell, Monitor, subagent or workflow, from the Stop hook's background_tasks.
   * Optional: older servers do not send it.
   */
  background?: { taskId: string; kind: string; description: string; startedAt: string; deadlineAt: string }[];
  /**
   * The cartridge's live sessions. Usually one; several when more than one session of this
   * engine runs in the repo, and then a prompt can name the one it is for (`sendCommand`'s
   * `sessionId`). Optional: older servers do not send it.
   */
  sessions?: CartridgeSession[];
  /** A terminal's own agent (a seat): the cartridge it belongs to ('' or absent = a cartridge itself), and its session. */
  parentAgentId?: string;
  seatSession?: string;
  /** What a terminal's own agent is on: its last prompt, else its first ('' when none). */
  seatLabel?: string;
  /**
   * Which model this cartridge runs, as the capability router keys on it. Reported by
   * the engine in its trouble-signal payload, NOT at registration — the relay registers
   * every cartridge and does not know the model.
   */
  model?: string;
  /**
   * When the user put this cartridge away ('' = visible). Orthogonal to `status`: a
   * dismissed agent is often still alive and working. Any activity from the session
   * clears it, so it comes back the moment it's used again.
   */
  dismissedAt: string;
}

export interface Activity {
  id: string;
  agentId: string;
  eventType: string;
  toolName: string;
  toolInput: string;
  toolResult: string;
  timestamp: string;
}

export interface PermissionRequest {
  id: string;
  agentId: string;
  toolName: string;
  toolInput: string;
  description: string;
  status: 'pending' | 'allowed' | 'denied' | 'timeout';
  createdAt: string;
  decidedAt: string | null;
  response: string; // JSON string — answers for AskUserQuestion, feedback for ExitPlanMode
}

/**
 * Every way a dispatch can leave the server. `delivered` alone cannot tell a
 * relay websocket from an addressed inbox socket from a keystroke into whatever
 * window was frontmost — and for `inbox-socket`, which resolves asynchronously,
 * `delivered: false` means "handed over, answer pending" rather than "nothing
 * was listening". Only the transport name separates those.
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
   * Whether it reached a live channel at dispatch time. Not persisted — the
   * server answers it once, in the send response. `false` alongside
   * `transport: 'inbox-socket'` means "handed over, answer pending", which is a
   * different thing from `false` alongside `'no-channel'`.
   */
  delivered?: boolean;
  /** Which transport carried it, when the server reports one. */
  transport?: DeliveryTransport;
  /** The session of the cartridge it was addressed to, when it was addressed to one. */
  targetSession?: string;
}

/**
 * One live session of a cartridge (server lib/cartridge-sessions.ts). A cartridge is one per
 * machine + repo + engine; two terminals of one engine in one repo are two sessions of it.
 */
export interface CartridgeSession {
  /** The address: pass it as `sessionId` to reach exactly this session. */
  id: string;
  agentId: string;
  engine: string;
  /** The engine's own session id, when a hook has reported it. */
  engineSessionId: string;
  /** Short form to recognise it by. */
  shortId: string;
  /** What it is working on: the confer it is in, else its first prompt. '' when unknown. */
  label: string;
  labelSource: 'confer' | 'prompt' | 'none';
  startedAt: string;
  lastSeen: string;
  /** Gets workflow steps and prompts when no session is named. */
  primary: boolean;
  /** The running confer this session is pinned to, or ''. */
  conferId: string;
  /** 'relay' / 'inbox': it can be reached on its own. 'shared': it has no channel of its own yet. */
  channel: 'relay' | 'inbox' | 'shared';
}

/** A cartridge's full final answer (server lib/final-answer.ts). `complete` is false while its turn still runs. */
export interface FinalAnswer { text: string; complete: boolean; sessionId: string; at: string }

/** A running or paused feature, as the world map draws it (server lib/active-features.ts). */
export interface ActiveFeature {
  pilotId: string;
  goalId: string;
  projectId: string;
  name: string;
  phase: string;
  stage: { position: number; total: number; title: string } | null;
  /** Why it waits on a person; '' when it does not. */
  needsYou: string;
  agentIds: string[];
  /** For a feature on its own branch: each worktree and the repo it is a worktree of. */
  worktrees: { worktreePath: string; repoPath: string }[];
  branch: string;
  /** How long its own branch has been open. Null with no open branch. */
  branchAge?: BranchAge | null;
}

/** How long a feature's own branch has been open (server lib/branch-age.ts). `old` = at or past `limitDays`. */
export interface BranchAge { branch: string; openedAt: string; days: number; old: boolean; limitDays: number }

/** A feature that runs on its own branch (server lib/feature-workspace.ts). */
export interface FeatureWorkspace {
  branch: string;
  /** When the branch was cut. Absent on one cut before this was recorded. */
  createdAt?: string;
  repos: {
    repoPath: string;
    worktreePath: string;
    agentType: string;
    base: string;
    pr: { url: string; number: number; state: string } | null;
    error: string;
    removed: boolean;
  }[];
  prsAt: string | null;
  /** Every repo's PR merged (from NeonCore or on GitHub). */
  mergedAt?: string | null;
  /** Every worktree removed. */
  cleanedAt?: string | null;
  /** "I'll merge it myself": marking the feature done opens the PRs and leaves them open. Else done merges and cleans up. */
  mergeMyself?: boolean;
}

/** A file attached to a feature (server lib/feature-files.ts). */
export interface FeatureFile { id: string; goalId: string; name: string; mimeType: string; size: number; createdAt: string }

export interface CommandAttachmentInput {
  name: string;
  mimeType: string;
  size: number;
  dataBase64: string;
}

export interface StuckAlert {
  agentId: string;
  pattern: string;
  severity: 'high' | 'medium';
  suggestion: string;
  detectedAt: string;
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

// Session journal types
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

export interface ProjectKnowledge {
  id: string;
  project: string;
  filename: string;
  content: string;
  updatedAt: string;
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

export interface StepSummary {
  total: number;
  completed: number;
  running: number;
  failed: number;
  pending: number;
  /** Brief list of step names for at-a-glance identification */
  stepNames?: string[];
  /** Deduplicated list of project/repo names for assigned executor agents */
  projects?: string[];
  /** The agent running each running step right now — the run card shows its background work. */
  runningAgentIds?: string[];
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
  stepSummary?: StepSummary;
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
/**
 * Why a run (or a goal) is waiting on a person, ordered most urgent first on the server.
 * Named once here so the run badge and the goal rollup cannot describe the same state
 * with two different vocabularies.
 */
export type AttentionReason = 'failed' | 'interrupted' | 'decision' | 'tasks-outstanding' | 'agent-waiting' | 'manual-advance' | 'blocked-on-person';

/** Derived completion for a goal. See server/src/lib/goal-progress.ts. */
export interface GoalProgress {
  completedSteps: number;
  totalSteps: number;
  /**
   * null means there is NOTHING TO MEASURE — no projects, no runs, or only cancelled ones.
   * It is not 0. Rendering it as 0% claims work started and got nowhere, which is the exact
   * "empty looks identical to populated" failure the Goals epic exists to fix.
   */
  fraction: number | null;
  runsCounted: number;
}

/** The worst blockage across a goal's runs. See server/src/lib/goal-health.ts. */
export interface GoalHealth {
  reason: AttentionReason;
  runId: string;
  runName: string;
  stepName: string;
  detail: string;
  /** How many of the goal's runs need attention — one is a task, several is a stalled goal. */
  blockedRuns: number;
}

/** One field the authoring assistant can propose. Mirrors DRAFTABLE_FIELDS on the server. */
export interface DraftableField {
  key: string;
  label: string;
  guidance: string;
  kind: 'text' | 'keyResults';
}

/**
 * A PROPOSAL for a goal's intent, produced by a cartridge. Never goal state.
 *
 * `appliedAt` is null until a person accepts specific fields — which is the whole safety
 * property, since intent reaches working agents at dispatch through the goal brief.
 */
export interface GoalDraft {
  id: string;
  goalId: string | null;
  seed: string;
  status: 'pending' | 'ready' | 'failed';
  agentId: string;
  source: string;
  fields: Record<string, string | { metric: string; baseline?: string; target?: string; measure?: string }[]>;
  error: string;
  createdAt: string;
  completedAt: string | null;
  appliedAt: string | null;
  appliedFields: string[];
}

/** One task in a proposed decomposition. Not a real task until accepted. */
export interface ProposedTask {
  key: string;
  title: string;
  prompt: string;
  size: 'S' | 'M' | 'L';
  /** Keys of tasks in the same proposal that must finish first. */
  dependsOn: string[];
  /**
   * A workflow template to RUN for this item, by name, or '' for a plain task. Accepting a
   * template-backed item launches the whole workflow against the project.
   */
  template: string;
}

export interface ProposedProject {
  key: string;
  name: string;
  description: string;
  primaryRepo: string;
  tasks: ProposedTask[];
}

/**
 * A PROPOSED breakdown of a goal into projects and tasks.
 *
 * `acceptedAt` is null until a person picks items; nothing exists in `projects` or `tasks`
 * before that. `notes` records what validation dropped — a silently truncated plan presented
 * as the model's actual output would be the worst possible lie in a review surface.
 */
export interface GoalDecomposition {
  id: string;
  goalId: string;
  seed: string;
  status: 'pending' | 'ready' | 'failed';
  agentId: string;
  proposal: { projects: ProposedProject[] };
  notes: string[];
  error: string;
  createdAt: string;
  completedAt: string | null;
  acceptedAt: string | null;
  createdProjects: string[];
  createdTasks: string[];
}

/** What the server's desktop-notification channel can do on its machine (lib/channels/desktop.ts). */
export interface DesktopNotificationStatus {
  mode: 'action' | 'all' | 'off';
  available: boolean;
  /** The OS tool used: terminal-notifier, osascript, notify-send or powershell. */
  notifier: string;
  /** Why it is unavailable, when it is. */
  reason: string;
  /** NEONCORE_DESKTOP_NOTIFY is set on the server and wins over the stored mode. */
  envOverride?: boolean;
}

// ── Goal Pilot (server/src/lib/goal-pilot.ts) ────────────────────────────────────

export interface PilotChoiceOption { value: string; label: string; hint: string }

/** One of the general questions the guided goal form asks. */
export interface PilotIntakeQuestion {
  key: string;
  label: string;
  help: string;
  kind: 'text' | 'textarea' | 'choice' | 'date' | 'number';
  required: boolean;
  placeholder?: string;
  options?: PilotChoiceOption[];
}

export interface GoalPilotMeta {
  intakeQuestions: PilotIntakeQuestion[];
  involvementLevels: PilotChoiceOption[];
  workTypes: PilotChoiceOption[];
  briefFields: { key: Exclude<keyof PilotBrief, 'size'>; label: string; guidance: string; onGoal: boolean }[];
  engines: string[];
  limits: { maxScopeRounds: number; maxQuestionsPerRound: number; maxStages: number; maxCriteria: number; fastLaneScopeRounds?: number; fastLaneMaxAttempts?: number };
  /** How a feature gets built: the fast lane (criteria → locked tests → build to green) or the full pipeline. */
  lanes?: PilotChoiceOption[];
  /** The lane each work type takes when the person does not choose. */
  defaultLane?: Record<string, string>;
  fastLaneTemplate?: string;
  templates: { name: string; description: string }[];
  /** How a criterion is checked: an automated test written before the work, or a checklist item. */
  verifyMethods: { value: VerifyMethod; label: string; hint: string }[];
  /** How big a feature is → how many acceptance criteria it may have. */
  featureSizes?: { value: FeatureSize; label: string; hint: string; maxCriteria: number }[];
  /** The method each work type's criteria default to. */
  defaultVerify: Record<string, VerifyMethod>;
  /** Stage keys of the contract's own stages, assignable to a repo at staffing. */
  contractStageKeys: { acceptance: string; review: string };
  /** Workflows worked by several cartridges together (Confer): staffed with two or more repos. */
  teamTemplates?: string[];
}

// ── the acceptance contract (server/src/lib/acceptance-contract.ts) ───────────────

export type VerifyMethod = 'test' | 'checklist' | 'command';
export type FeatureSize = 'small' | 'medium' | 'large';

/** A numbered acceptance criterion — frozen when the plan is accepted. */
export interface PilotCriterion {
  id: string;
  text: string;
  /** EXACTLY what is expected: inputs → result. */
  expect: string;
  verify: VerifyMethod;
  /** verify "command" only: one command from the repo root; it passes when it exits 0. */
  command?: string;
  /** verify "test" only: describes what already works — its test must PASS before any work. */
  guard?: boolean;
  /**
   * Can a person check it on a page? Said when the feature is scoped; browser QA takes only these.
   * false: proven below the screen, never sent to a browser. Absent: nobody has said.
   */
  onScreen?: boolean;
}

export interface ContractTestFile { path: string; sha256: string; bytes: number; content: string }
export interface ContractTest { criterionId: string; command: string; files: ContractTestFile[] }

export interface ContractCheckResult {
  criterionId: string; command: string; exitCode: number | null; passed: boolean; timedOut: boolean;
  output: string; durationMs: number; at: string;
  /** Not executed: an earlier run of this command PASSED on the identical code. The output is that run's. */
  reused?: boolean;
  /** When that earlier run happened. */
  reusedFrom?: string;
}

export interface ContractVerification {
  id: string; stageId: string; stagePosition: number; stageTitle: string; at: string; version: number;
  status: 'passed' | 'partial' | 'failed' | 'tampered' | 'error';
  passing: number; total: number; filesChecked: number; results: ContractCheckResult[];
  tampered: { path: string; criterionId: string; expected: string; actual: string | null }[];
  error: string;
}

export interface ContractAmendment {
  at: string;
  kind: 'changes-requested' | 'unlock' | 'restore' | 'accept-change' | 'waive';
  /** Sent back by NeonCore itself (a baseline of the wrong colour), not by the person. */
  auto?: boolean;
  criterionIds: string[];
  reason: string;
  before?: { text: string; expect: string };
  after?: { text: string; expect: string };
  paths?: string[];
  version: number;
}

export type CriterionOutcome = 'pass' | 'fail' | 'not-run' | 'met' | 'not-met' | 'unconfirmed' | 'not-checked' | 'waived';

/** A criterion with its current evidence. */
export interface CriterionState extends PilotCriterion {
  outcome: CriterionOutcome;
  test: { command: string; files: string[] } | null;
  last: ContractCheckResult | null;
  lastStage: string;
  baseline: ContractCheckResult | null;
  verdict: { criterionId: string; verdict: 'met' | 'not-met'; evidence: string } | null;
  confirmation: { accepted: boolean; note: string; at: string } | null;
  reviewer: string;
}

/** The goal's acceptance contract as the dashboard reads it. */
export interface AcceptanceContract {
  id: string;
  pilotId: string;
  goalId: string;
  repoPath: string;
  agentType: string;
  status: 'drafting' | 'review' | 'locked' | 'waived';
  /** Who checked the tests before they locked (the fast lane's independent check), or null. */
  testReview?: { reviewerAgentId: string; reviewerName: string; engine: string; sameEngine: boolean; verdict: string; note: string; at: string } | null;
  version: number;
  criteria: PilotCriterion[];
  criteriaHash: string;
  draftTests: ContractTest[];
  tests: ContractTest[];
  testNotes: string;
  feedback: string;
  amending: { criterionIds: string[]; reason: string } | null;
  approval: { requestedAt: string; confirmPassing: boolean; blocked: string } | null;
  baseline: { testsHash: string; at: string; results: ContractCheckResult[]; error: string } | null;
  verifications: ContractVerification[];
  checklist: {
    requestId: string; reviewerAgentId: string; reviewerName: string; at: string; independent: boolean;
    verdicts: { criterionId: string; verdict: 'met' | 'not-met'; evidence: string }[];
    confirmations: Record<string, { accepted: boolean; note: string; at: string }>;
    confirmedAt: string | null;
  } | null;
  amendments: ContractAmendment[];
  tamper: { stageId: string; verificationId: string; files: { path: string; criterionId: string; expected: string; actual: string | null }[] } | null;
  requestId: string;
  waitReason: string;
  lockedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Resolved evidence per criterion, and what is running right now. */
  states: CriterionState[];
  passing: number;
  total: number;
  activity: { kind: 'baseline' | 'verify' | 'restore'; done: number; total: number; stageId: string } | null;
  /** A retest of the delivered feature is running its locked tests right now. */
  retesting?: boolean;
  baselineFresh: boolean;
  request: { status: string; error: string; agentId: string } | null;
}

/** A question the planner asked. `suggested` is what "let the agents decide" resolves to. */
export interface PilotQuestion {
  id: string;
  text: string;
  why: string;
  kind: 'choice' | 'multi' | 'text' | 'boolean';
  options: string[];
  suggested: string;
  required: boolean;
}

export interface PilotAnswer { value: string | string[]; delegated?: boolean }

export interface PilotRound {
  round: number;
  requestId: string;
  message: string;
  questions: PilotQuestion[];
  answers: Record<string, PilotAnswer>;
  askedAt: string;
  answeredAt: string | null;
}

export interface PilotBrief {
  slug: string;
  summary: string;
  successMetric: string;
  inScope: string;
  acceptanceCriteria: string;
  invariants: string;
  outOfScope: string;
  rabbitHoles: string;
  assumptions: string;
  /** How big the work is — sets its criteria budget. */
  size?: FeatureSize;
}

export interface PilotProposedStage {
  key: string;
  template: string;
  title: string;
  why: string;
  focus: string;
  optional: boolean;
  /** Steps of the workflow this stage leaves out — not its job on this feature. */
  skipSteps?: string[];
}

export interface PilotRequest {
  id: string;
  pilotId: string;
  kind: 'scope' | 'pipeline' | 'report' | 'tests' | 'review' | 'test-review';
  round: number;
  status: 'pending' | 'ready' | 'failed' | 'superseded';
  agentId: string;
  notes: string[];
  error: string;
  queued: boolean;
  createdAt: string;
  completedAt: string | null;
}

export type PilotPhase =
  | 'scoping' | 'clarifying' | 'planning' | 'proposed' | 'staffing'
  | 'running' | 'paused' | 'completed' | 'cancelled';

export interface PilotStage {
  id: string;
  position: number;
  /** workflow | acceptance (write the acceptance tests) | review (independent checklist review). */
  kind: 'workflow' | 'acceptance' | 'review';
  key: string;
  templateId: string;
  template: string;
  title: string;
  why: string;
  focus: string;
  repoPath: string;
  agentType: string;
  /** A stage worked by several cartridges together (Confer): every participant. Empty = one cartridge. */
  participants?: { repoPath: string; agentType: string }[];
  /** Steps of the workflow this stage leaves out, as planned. */
  skipSteps?: string[];
  projectId: string;
  runId: string;
  agentId: string;
  status: 'pending' | 'waiting' | 'running' | 'review' | 'verifying' | 'completed' | 'failed' | 'skipped' | 'cancelled';
  waitReason: string;
  resultSummary: string;
  /** The stage's attempt budget (3 on the fast lane's build stage); null or absent where it has none. */
  maxAttempts?: number | null;
  attempts: number;
  /** After a workflow stage: NeonCore's check of its work against the locked tests. */
  verifyState: '' | 'pending' | 'tampered' | 'error' | 'done';
  requestId: string;
  startedAt: string | null;
  completedAt: string | null;
  /** Live: the run's own status, its step progress, and whether it is waiting on a person. */
  runStatus: string;
  progress: { completed: number; total: number } | null;
  attention: { reason: string; stepId: string; stepName: string; detail: string } | null;
  agentName: string;
}

/**
 * A goal run as a managed pipeline: intake → scoping questions → brief → proposed workflows →
 * accepted plan → repos/cartridges → stages run in order.
 */
export interface GoalPilot {
  id: string;
  goalId: string;
  goalName: string;
  /** How long the feature's own branch has been open. Null with no open branch. */
  branchAge?: BranchAge | null;
  /** The process it runs: its size, the tier it runs now (raised by a failed check), and what that tier does. */
  process?: { size: string; tier: string; summary: string };
  /** 'fast' or 'pipeline' (server lib/goal-pilot.ts laneOf). On the fast lane a size's process does not run. */
  lane?: string;
  /** Each time a failed check moved it up a tier, and why. */
  tierLog?: { from: string; to: string; reason: string; at: string }[];
  /** The project the feature belongs to ('' for an old-style goal not filed under one). */
  projectId?: string;
  projectName?: string;
  phase: PilotPhase;
  plannerAgentId: string;
  plannerName: string;
  intake: Record<string, string>;
  rounds: PilotRound[];
  brief: PilotBrief | null;
  /** The planner's numbered acceptance criteria, proposed with the brief. */
  criteria: PilotCriterion[] | null;
  proposal: { message: string; stages: PilotProposedStage[]; alternatives: { template: string; why: string }[] } | null;
  plan: { brief: PilotBrief; stages: PilotProposedStage[]; criteria?: PilotCriterion[] } | null;
  staffing: { repos: { repoPath: string; agentType: string }[] } | null;
  /** The project's repos this feature involves, chosen when it started ([] = all). */
  featureRepos?: string[];
  /** Its own branch: a worktree + cartridge per repo, and the PRs (server lib/feature-workspace.ts). */
  workspace?: FeatureWorkspace | null;
  involvement: string;
  currentRequestId: string;
  currentRequest: PilotRequest | null;
  requests: PilotRequest[];
  attention: string;
  stages: PilotStage[];
  /** The acceptance contract, once the pipeline has started. */
  acceptance: AcceptanceContract | null;
  createdAt: string;
  updatedAt: string;
  planAcceptedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  /** Built when the last stage finishes (or on request for a pipeline stopped part-way). */
  report: GoalReport | null;
  reportAt: string | null;
}

/** One stage of a goal report, with its run's own completion report when it filed one. */
export interface GoalReportStage {
  position: number;
  kind?: string;
  title: string;
  template: string;
  repo: string;
  engine: string;
  status: string;
  startedAt: string | null;
  completedAt: string | null;
  minutes: number | null;
  steps: { completed: number; total: number };
  produced: string;
  runId: string;
  runReport: {
    status: string; executiveSummary: string; whatChanged: string[];
    issues: { severity: string; description: string; status: string }[]; nextSteps: string[];
    testsPassed: number | null; testsTotal: number | null;
  } | null;
}

/** What a piloted goal did — server/src/lib/goal-pilot-report.ts. */
export interface GoalReport {
  version: 1;
  generatedAt: string;
  goal: { id: string; name: string; successMetric: string };
  pilotId: string;
  /** With criteria: SUCCESS only when every criterion passes on NeonCore's own evidence. */
  status: 'SUCCESS' | 'PARTIAL' | 'FAILED' | 'INCOMPLETE';
  involvement: string;
  startedAt: string | null;
  finishedAt: string | null;
  minutes: number | null;
  costUsd: number;
  outcome: {
    stagesCompleted: number; stagesTotal: number; stagesSkipped: number;
    stepsCompleted: number; stepsTotal: number; testsPassed: number; testsTotal: number; issues: number;
  };
  summary: { text: string; highlights: string[]; followUps: string[]; source: 'planner' | 'compiled' };
  acceptance: GoalReportAcceptance | null;
  brief: PilotBrief | null;
  decisions: { question: string; answer: string; delegated: boolean }[];
  stages: GoalReportStage[];
  learnings: { workflow: string; content: string }[];
  openItems: string[];
  files: { html: string; markdown: string; json: string } | null;
}

export interface GoalReportCriterion {
  id: string; text: string; expect: string; verify: VerifyMethod; outcome: CriterionOutcome;
  command: string; files: string[]; exitCode: number | null; output: string; checkedAt: string | null; checkedAfter: string;
  baseline: { exitCode: number | null; passed: boolean } | null;
  verdict: string; evidence: string; reviewer: string; confirmed: boolean | null; note: string;
}

export interface GoalReportAcceptance {
  version: number; lockedAt: string | null; contractStatus: string; total: number; passing: number;
  criteria: GoalReportCriterion[]; checks: number; testsUnchanged: boolean;
  tamperEvents: { at: string; stage: string; paths: string[]; resolution: 'restored' | 'accepted' | 'open' }[];
  amendments: ContractAmendment[]; reviewIndependent: boolean | null; note: string;
}

/** A repo a pipeline can run in, with the engines NeonCore has seen there. */
export interface PilotCandidateRepo {
  repoPath: string;
  repoName: string;
  machine: string;
  /** Already owned by one of this goal's projects. */
  owned: boolean;
  engines: { agentType: string; agentId: string; status: string; name: string }[];
}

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
  /** THE PROMISE (server lib/promise.ts): who gets what from this feature, in their words. '' = not written yet. */
  promise?: string;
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
  successMetric: string;
  /** EARS-form statements — what "done" is judged against. Reaches the agent at dispatch. */
  acceptanceCriteria: string;
  /** Explicitly out of scope. The field that fights agent over-reach. */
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
  /** Derived from step statuses across this goal's runs. Absent on writes, present on reads. */
  progress?: GoalProgress;
  /** null when nothing under this goal is waiting on a human. */
  health?: GoalHealth | null;
  /**
   * PM surface (Phase 7). '' means UNSET in every case — an autonomy posture nobody chose must
   * not grant latitude, and a goal with no target date has no schedule rather than being "on time".
   */
  targetDate?: string;
  owner?: string;
  investmentCategory?: string;
  autonomy?: string;
  /**
   * What a planning document settled for it that has no column of its own (lib/plan-scope.ts):
   * in scope, assumptions, the work type, the document's own words. {} when it was not planned from one.
   */
  documentedScope?: { inScope?: string; assumptions?: string; workType?: string; size?: string; source?: string };
  schedule?: GoalSchedule | null;
}

/** Where a goal stands against its target date. See server/src/lib/goal-pm.ts. */
export interface GoalSchedule {
  targetDate: string;
  daysRemaining: number;
  state: 'overdue' | 'due-soon' | 'on-time' | 'met';
  detail: string;
}

export interface CategorySpend {
  category: string;
  label: string;
  costUsd: number;
  goalCount: number;
}

/** Cross-goal summary. Only rendered above more than one goal — see shouldShowPortfolio. */
export interface PortfolioSummary {
  goalCount: number;
  activeCount: number;
  totalCostUsd: number;
  needsAttentionCount: number;
  overdueCount: number;
  fraction: number | null;
  byCategory: CategorySpend[];
}

// ── Project setup: one readiness list (server lib/project-readiness.ts) ───────
export type ReadinessStage = 'goal' | 'plan' | 'design' | 'build' | 'prove' | 'testers' | 'release' | 'measure';
export interface ReadinessItem {
  key: string; label: string; ready: boolean;
  /** What is set, or what is missing. */
  detail: string;
  /** The stage that cannot be done properly while this is missing. */
  blocks: ReadinessStage;
  /** What to do about it, in one line. */
  hint: string;
}
export interface ProjectReadiness { projectId: string; items: ReadinessItem[]; ready: number; total: number }

export interface Project {
  /** When it was archived ('' = in use): off the map and the lists until restored. */
  archivedAt?: string;
  /** The command that proves each epic as a whole (the phase gate); an epic may override it. */
  qaCommand?: string;
  /** The next epic's features wait until this one passes QA (opt-in). */
  epicQaGate?: boolean;
  /** THE PLAN, IN THE REPO: kept in <repo>/neoncore/ (lib/plan-sync.ts). */
  planSync?: { enabled: boolean; dir: string; syncedAt: string; error: string };
  id: string;
  goalId: string | null;
  goalName?: string;
  /** The goal above projects it serves (server lib/objectives.ts): '' or absent when none. */
  objectiveId?: string;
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

export interface Heartbeat {
  id: string;
  projectId: string | null;
  templateId: string;
  templateName: string | null;
  agentId: string;
  agentName: string | null;
  /** A scheduled confer: every cartridge that works it. Empty for an ordinary schedule. */
  conferAgentIds?: string[];
  conferMode?: string;
  conferIsolation?: string;
  /**
   * Mirrors SCHEDULE_TYPES (server/src/lib/heartbeat-scheduler.ts), all SIX of them.
   *
   * This union used to read 'hourly' | 'daily' | 'weekly'. The server has grown `once`,
   * `monthly` and `quarterly` since, and a hand-copied union that drifts STRICTER than the
   * server does not fail the build — it quietly removes the cases, so a monthly schedule is
   * not merely unrendered, it is unrepresentable. `dayOfMonth` was missing for the same reason.
   */
  schedule: {
    type: 'once' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'quarterly';
    time?: string;
    day?: number;
    dayOfMonth?: number;
  };
  scheduleLabel: string;
  label: string;
  active: boolean;
  lastRunAt: string | null;
  nextRunAt: string;
  createdAt: string;
}

export interface ProjectLearning {
  id: string;
  projectId: string | null;
  workflowId: string;
  workflowName: string;
  content: string;
  tags: string[];
  createdAt: string;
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

// Workflow completion notification (fired by system-notify connector step)
export interface WorkflowNotification {
  id: string;
  workflowId: string;
  workflowName: string;
  title: string;
  body: string;
  projects: string[];
  timestamp: string;
  /** What kind of notice this is (server lib/notification-kind.ts). Absent from an older server. */
  kind?: 'needs-you' | 'failed' | 'finished' | 'notice';
}

// Agent task queue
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

// Confer (standalone multi-agent collaboration)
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
  doneIds: string[];
  dispatchedAt: string | null;
  completedAt: string | null;
}

export type ConferMode = 'collaborate' | 'divide';
export type ConferIsolation = 'shared' | 'worktree';

export interface ConferSession {
  id: string;
  repoName: string;
  repoPath: string;
  task: string;
  /** Short human subject for the confer, derived from `task`. Same rule as a run's label. */
  taskLabel: string;
  participantIds: string[];
  status: ConferStatus;
  currentMilestone: number;
  error: string;
  createdAt: string;
  completedAt: string | null;
  mode: ConferMode;
  /** How many times the build/fix milestone runs (1 = the classic single build). */
  buildRounds: number;
  isolation: ConferIsolation;
  worktrees?: Record<string, { path: string; branch: string }>;
  milestones?: ConferMilestone[];
  /**
   * The run whose step created this confer, or null when it was started on its own.
   *
   * A workflow's confer is already represented by its run, so every list that shows runs and
   * confers together must drop the owned ones or it counts one confer twice. Use
   * `standaloneConfers` (confer-view.ts) rather than reading this field at each surface.
   */
  workflowId?: string | null;
  /** The step that created it, for the same reason. Null when standalone. */
  stepId?: string | null;
}

// Git types
export interface Worktree {
  path: string;
  head: string;
  branch: string;
  bare: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// Federation
// ─────────────────────────────────────────────────────────────────────────────

/** A peer server as reported by GET /api/peers. */
export interface Peer {
  url: string;
  serverId: string;
  name: string;
  version: string;
  lastOkAt: string;
  lastError: string;
  consecutiveFailures: number;
  addedAt: string;
  stale: boolean;
}

/** One NeonCore server the client talks to. */
export interface ServerEntry {
  /** Origin, e.g. "http://studio.local:4040". Empty string is the server that served this app. */
  url: string;
  /** Stable id reported by the server. Empty until first contact. */
  serverId: string;
  /** Display label. Falls back to the URL host until the server tells us its name. */
  name: string;
  /**
   * Fleet token for this server. Null while the fleet is permissive.
   *
   * On web this lives in localStorage, which means any script running on the page can
   * read it. That is the accepted trade for a LAN tool with one shared secret; it is not
   * suitable for a token that grants anything beyond this fleet.
   */
  token?: string | null;
  /**
   * False for a server discovered through gossip rather than added by hand. Discovered
   * servers can be hidden without being forgotten — deleting one is pointless when the
   * next gossip tick re-learns it.
   */
  manual?: boolean;
  /** User has hidden this server from the grid without removing it. */
  hidden?: boolean;
}

/**
 * Live connection state for one server.
 *
 * `lastOkAt` is what makes a degraded fleet usable: when a server drops out we keep
 * rendering its last-known-good cartridges rather than blanking them, and mark them
 * stale. A grid that empties itself the moment a laptop sleeps is worse than one that
 * admits it is showing you something slightly old.
 */
export interface ServerStatus {
  url: string;
  serverId: string;
  name: string;
  reachable: boolean;
  /** Set when the failure needs a human — a rejected token, not a sleeping machine. */
  authFailed: boolean;
  lastOkAt: string;
  lastError: string;
  socketConnected: boolean;
}

// ---------------------------------------------------------------------------
// Queue — ordered heterogeneous work that drains unattended
// ---------------------------------------------------------------------------

/**
 * Kinds a queue item can be. Mirrors KIND_IDS in server/src/lib/queue-kinds.ts.
 *
 * This lives in the shared package rather than being copied per client for a reason this
 * repo has paid for four times: every hand-maintained copy of a contract here has drifted
 * (two AgentType copies, two WorkflowStep copies), and mobile/src/types.ts still declared
 * six engines a day after the removal landed. A comment saying "keep in sync" is not a
 * mechanism.
 */
export type QueueKind = 'prompt' | 'workflow' | 'confer';

export type QueueStatus = 'queued' | 'running' | 'done' | 'failed' | 'blocked' | 'cancelled';

export interface QueueItem {
  /** Parked by a human. Still queued, but skipped so the rest of the lane keeps draining. */
  paused?: boolean;
  id: string;
  kind: QueueKind;
  payload: Record<string, unknown>;
  /** Cartridge ids (prompt) or a single repo path (workflow/confer). */
  targets: string[];
  /** Serial execution unit — one cartridge runs one thing at a time. */
  lane: string;
  status: QueueStatus;
  position: number;
  /** Workflow run id / confer session id; '' for a prompt. */
  handle: string;
  result: string;
  /** Why it failed or halted. Surfacing this is the difference between a queue a user
   *  trusts overnight and one they switch off. */
  error: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** Consecutive dispatch failures. A blip is retried; an exhausted budget halts the lane. */
  attempts: number;
  /** Consecutive ticks a running item's target has been unreachable. */
  stallTicks: number;
  /** The persisted row could not be deserialized — quarantined, never silently skipped. */
  corrupt: boolean;
  /**
   * What this item IS, in words — "Epic: Task by Task #11 · GRD-3665", not a uuid fragment.
   * Derived by the server on every read from the kind's own describer, so it stays true when the
   * thing it points at is renamed while the item waits in the lane. Absent on the responses that
   * return a bare row (enqueue, cancel), hence optional.
   */
  description?: string;
}

/** A lane can be paused by a human or halted by the runner, and the reason must be visible. */
export interface QueueLane {
  lane: string;
  paused: boolean;
  haltedReason: string;
}

export interface QueueView {
  items: QueueItem[];
  lanes: QueueLane[];
  /**
   * Which kinds this server accepts. Sent by GET /api/queue so a client never has to
   * re-declare the registry — dropping this field from the type is how the portal ended up
   * hardcoding three <option> tags against a server that was already telling it the answer.
   */
  kinds: QueueKind[];
}

/**
 * A run's completion report, as it comes back from the cartridge that produced it.
 *
 * `report` is the verbatim `workflow-report.json` the agent wrote — the HTML it also rendered
 * is derived from this same object, which is why it is stored whole rather than summarised.
 */
export interface WorkflowReport {
  id: string;
  project: string;
  workflowId: string;
  stepId: string;
  workflowName: string;
  runNumber: number;
  status: string;
  createdAt: string;
  report: Record<string, unknown>;
  /**
   * Where the app can OPEN the rendered report, or '' when none was recorded.
   *
   * A server URL, not the file:// path on the cartridge — a browser refuses to follow one of
   * those from an http page, which is how a finished report could sit on disk unreachable.
   */
  htmlUrl?: string;
}

/** One thing the engine saw a task-list run do (server lib/run-progress.ts). */
export interface WorkflowProgressEvent {
  at: string;
  stepName: string;
  /** `task`: a loop dispatch's claim. `coverage`: a coverage check and what the engine did. */
  kind: 'task' | 'coverage';
  taskId: string;
  /** task: DONE | BLOCKED | SKIPPED · coverage: complete | loop-back | held | accepted | continued */
  verdict: string;
  remaining: number | null;
  done: number | null;
  total: number | null;
  detail: string;
}

export interface WorkflowProgress {
  summary: NonNullable<Workflow['progress']> | null;
  events: WorkflowProgressEvent[];
  /** The progress document — its text when the server can read it, else why not. */
  doc: { path: string; content: string | null; unavailable: string } | null;
}

// ── The project as the single place: spec, roadmap, changelog, import (server lib/project-*.ts) ──

export type SpecStatus = 'existing' | 'planned' | 'in-progress' | 'delivered' | 'done' | 'paused';
/** 'documented' = an existing feature whose current behaviour was written up (Generate with AI) but not verified. */
export type SpecAlignment = 'verified' | 'partial' | 'unverified' | 'intent-only' | 'pending' | 'documented';

export interface SpecCriterion {
  id: string;
  text: string;
  expect: string;
  verify: 'test' | 'checklist';
  result: 'met' | 'not-met' | 'not-checked';
  outcome: string;
  evidence: string;
}

export interface SpecFeature {
  id: string;
  name: string;
  slug: string;
  position: number;
  status: SpecStatus;
  origin: 'imported' | 'planned';
  /** '<group> · <sub-area>', '<group>', or '' (unsorted). */
  area: string;
  alignment: SpecAlignment;
  intent: { summary: string; doneWhen: string; inScope: string; outOfScope: string; invariants: string; assumptions: string };
  criteria: SpecCriterion[];
  criteriaMet: number;
  delivery: {
    reportStatus: string; startedAt: string | null; finishedAt: string | null; summary: string;
    whatChanged: string[]; followUps: string[]; openItems: string[]; workflows: string[]; costUsd: number;
  } | null;
  targetDate: string;
  /** Where the person placed it on the roadmap ('' = automatic). */
  lane: '' | 'todo' | 'progress' | 'qa';
  /** Its epic, and that epic's QA (server project-spec.ts epicQaOf): a done feature is Done on the Board once its epic passed QA. */
  epicId?: string;
  epicName?: string;
  epicQa?: 'none' | 'open' | 'waiting' | 'passed';
  /** The roadmap column it is in, decided by the server — null for an existing feature (not on the roadmap). */
  column: 'todo' | 'progress' | 'qa' | 'done' | null;
  completedAt: string | null;
  updatedAt: string;
}

/** A capability group of the spec — every feature is in exactly one (server lib/project-spec.ts). */
export interface SpecGroup {
  name: string;
  summary: string;
  sections: { name: string; featureIds: string[] }[];
  counts: { features: number; existing: number; planned: number; building: number; done: number; verified: number; gaps: number };
}

export interface ProjectSpec {
  generatedAt: string;
  project: { id: string; name: string; description: string; repos: string[]; mainRepo: string; color: string };
  architecture: string;
  features: SpecFeature[];
  /** Empty when no feature has an area — the list then reads flat. */
  groups: SpecGroup[];
  totals: {
    features: number; existing: number; planned: number; inProgress: number; delivered: number; done: number; paused: number;
    verified: number; gaps: number; intentOnly: number;
  };
}

export type ChangeKind = 'added' | 'changed' | 'fixed' | 'removed' | 'security';

export interface ChangelogEntry {
  id: string;
  projectId: string;
  goalId: string;
  kind: ChangeKind;
  title: string;
  body: string;
  release: string;
  releasedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** What "Generate with AI" can be asked to produce (server lib/project-import.ts). */
/** `plan` is read from an uploaded document ("Plan from a document"); the rest from the code. */
export type ImportPart = 'architecture' | 'features' | 'changelog' | 'backlog' | 'plan';

export interface PlanFeatureProposal {
  name: string;
  description: string;
  /** The epic it belongs to, by name ('' = none). */
  epic: string;
  area: string;
  criteria: { text: string; expect: string }[];
  startDate: string;
  targetDate: string;
  /** Names of the features it waits on — proposed ones or ones already on the project. */
  dependsOn: string[];
  /** What the document settles for it — successMetric, inScope, invariants, outOfScope, rabbitHoles, assumptions (server lib/plan-scope.ts). */
  scope?: Record<string, string>;
  workType?: string;
  /** The document's own words for it. */
  source?: string;
}
export interface PlanQuestion { id: string; text: string; why: string; options: string[]; suggested: string; features: string[] }
export interface PlanProposal {
  vision: string;
  /** The project's own fields from the document — description, architecture, constraints, invariants, outOfScope, definitionOfDone. */
  project?: Record<string, string>;
  /** `existing`: the project already has this epic — its features join it. `doneWhen`: the gate that closes it. */
  epics: { name: string; outcome: string; icon: string; existing: boolean; doneWhen?: string }[];
  features: PlanFeatureProposal[];
  /** Features already on the project the document describes — only their blanks are filled. */
  updates?: PlanFeatureProposal[];
  /** What the document leaves open across the roadmap — answered once, for every feature. */
  questions?: PlanQuestion[];
}

// ── Release to production (server lib/release-plan.ts) ──
export type ReleaseKind = 'web' | 'server' | 'desktop' | 'mobile' | 'package' | 'container' | 'other';
/** One way the project ships, as a cartridge read it from the repos. Credentials are NAMES, never values. */
export interface ReleaseOption {
  id: string; title: string; where: string; how: string; kind: ReleaseKind;
  steps: string[]; commands: string[]; needs: string[]; verify: string; undo: string;
  risk: 'low' | 'medium' | 'high'; recommended: boolean;
}
export interface ReleasePlan {
  id: string; projectId: string; agentId: string; agentName: string;
  status: 'pending' | 'ready' | 'failed' | 'superseded';
  projectType: string; summary: string; evidence: string[]; options: ReleaseOption[]; notes: string[];
  error: string; createdAt: string; completedAt: string | null;
}
export interface ProjectRelease {
  id: string; projectId: string; planId: string; optionId: string; title: string; where: string;
  agentId: string; agentName: string; version: string; status: 'running' | 'done' | 'failed';
  detail: string; url: string; error: string; shipped: number; startedAt: string; finishedAt: string | null;
}
export interface ReleaseSigns { version: string; desktop: boolean; android: boolean; ios: boolean; files: string[] }
export interface ReleasePlanView { plan: ReleasePlan | null; releases: ProjectRelease[]; detected: ReleaseSigns }

// ── The four numbers and a look back per release (server lib/delivery-numbers.ts) ──
export interface ReleaseProblem { id: string; release: string; note: string; startedAt: string; restoredAt: string | null; hours: number | null }
export interface ReleaseLookBack {
  release: string; releasedAt: string; inWindow: boolean; entries: number;
  kinds: Record<'added' | 'changed' | 'fixed' | 'removed' | 'security', number>;
  features: { id: string; name: string; leadDays: number | null }[];
  sentBack: number; testerFinds: { bugs: number; changes: number };
  deploy: { status: string; title: string; where: string; url: string } | null;
  problem: ReleaseProblem | null;
}
/** A null number means "nothing to count yet" — never zero. */
export interface DeliveryNumbers {
  windowDays: number;
  leadTime: { days: number | null; features: number };
  frequency: { last30: number; last90: number; perWeek: number | null };
  changeFailure: { rate: number | null; failed: number; total: number; failedDeploys: number };
  restore: { hours: number | null; restored: number; open: number };
  releases: ReleaseLookBack[];
}

export interface ProjectImport {
  id: string;
  projectId: string;
  agentId: string;
  parts: ImportPart[];
  status: 'pending' | 'ready' | 'failed' | 'applied' | 'superseded';
  proposal: {
    message: string;
    architecture: string;
    /** The architecture as a page (self-contained HTML) — '' on proposals written before pages existed. */
    architectureHtml?: string;
    features: { name: string; description: string; area: string; evidence: string; criteria: { text: string; expect: string }[] }[];
    /** The top-level capability groups, each with a line on what it does. */
    areas?: { name: string; summary: string }[];
    backlog: { name: string; description: string; source: string; area?: string }[];
    changelog: { id: string; kind: ChangeKind; title: string; body: string; release: string; date: string }[];
    /** The roadmap read from a document (the `plan` part). */
    plan?: PlanProposal;
  } | null;
  /** The uploaded document a plan is read from. */
  document?: { name: string; chars: number } | null;
  notes: string[];
  error: string;
  applied: {
    architecture: boolean; features: string[]; backlog: string[]; changelog?: number;
    vision?: boolean; epics?: string[]; plan?: string[]; updates?: string[]; project?: string[]; decisions?: number;
  } | null;
  createdAt: string;
  dispatchedAt: string | null;
  completedAt: string | null;
}

export interface DocsPublishResult {
  repo: string;
  dir: string;
  written: string[];
  unchanged: string[];
  retired: string[];
  at: string;
}

// ── the roadmap: vision → epics → features on a timeline (server lib/roadmap.ts) ──────────────

export type RoadmapFeatureState = 'planned' | 'under-way' | 'delivered' | 'late';

export interface RoadmapFeature {
  id: string;
  name: string;
  /** Above the MVP cut line a Mission Briefing set. */
  mvp?: boolean;
  /** Does it serve the project's goal: it does when its epic does. Absent on an older server. */
  serves?: boolean;
  slug: string;
  state: RoadmapFeatureState;
  /** '' when it is in no epic. */
  epicId: string;
  /** YYYY-MM-DD, or '' when it has none. */
  startDate: string;
  targetDate: string;
  completedAt: string | null;
  /** Features of the same project it waits on. */
  dependsOn: string[];
  /** Those of `dependsOn` not delivered yet — empty means it can start. */
  blockedBy: string[];
  /** The epics its own epic waits on that are not delivered yet (absent from an older server). */
  waitsOnEpics?: string[];
  summary: string;
  /** Its QA and tester result, read from the records (server lib/first-time.ts). Absent on an older server. */
  firstTime?: FirstTime;
}

/** A feature's QA and tester result: sent back is for good (server lib/first-time.ts). */
export type FirstTime = 'first-time' | 'sent-back' | 'no-tester-yet' | 'no-qa-run';
/** The share of an epic's features that were first-time. */
export interface FirstTimeShare {
  firstTime: number;
  /** ALL its features: sent back, no tester yet and no QA run stay in the base. */
  total: number;
  /** A whole percent; null when it has no feature. */
  percent: number | null;
}

/** What a feature needs first (server GET /api/roadmap/features/:id/needs). */
export interface FeatureNeeds {
  /** The features ticked on its Needs first panel. */
  chosen: string[];
  /** What is still missing: those features not done, and the epics its epic waits on. */
  unmet: { features: { id: string; name: string }[]; epics: { id: string; name: string }[] };
  /** 'Not yet: … must be done first.' — '' when nothing is missing. */
  message: string;
  /** What can be ticked: the project's other features, minus any that already depend on this one. */
  candidates: { id: string; name: string; state: RoadmapFeatureState }[];
}

/** The clock on an epic: from its outcome being written to its being accepted (server lib/epic-clock.ts). */
export interface EpicClock {
  /** When its outcome was first written — null when it never was. */
  outcomeAt: string | null;
  /** The outcome is older than this record: the epic's creation time stands in. */
  outcomeEstimated: boolean;
  /** When it was accepted (QA passed and a tester sign-off on every feature's latest delivery) — null while it is not. */
  acceptedAt: string | null;
  /** Days from outcome to accepted, to one decimal — null when there is no count. */
  days: number | null;
  /** '' when counted; otherwise why not. */
  reason: string;
}

/** A delivery score (server lib/delivery-score.ts): days over the first-time share. */
export interface DeliveryScore {
  /** null when none of the features was first-time. */
  value: number | null;
  /** No finite score: it reads "all sent back". */
  allSentBack: boolean;
}
/** The score of one epic. */
export interface EpicDeliveryScore extends DeliveryScore {
  /** Its outcome time is the clock's estimate. */
  estimated: boolean;
}
/** The delivery score of a period of a project, by the day its epics were accepted. */
export interface DeliveryReading {
  /** YYYY-MM-DD, both days included (UTC). */
  from: string;
  to: string;
  /** The epics accepted in the period, earliest first. */
  epics: { id: string; name: string; outcomeAt: string; acceptedAt: string; days: number; firstTime: number; total: number; score: EpicDeliveryScore }[];
  /** null when no epic was accepted in the period. */
  median: DeliveryScore | null;
  /** value null = no baseline yet; accepted = the n of "n of 3"; resets = each reset by a person. */
  baseline: { value: number | null; accepted: number; resets: { previous: number; at: string }[] };
  /** The median as a whole percent of the baseline; null without a baseline or a finite median. */
  percent: number | null;
  /** The tokens the project's cartridges spent in the period that no feature's work can be tied to. Absent on an older server. */
  untiedTokens?: number;
}
export interface RoadmapEpic {
  /** While its run is on (Start epic, Lightspeed): each feature's place in its pipeline. */
  runProgress?: { id: string; name: string; phase: string; stage: string; attention: string }[];
  /** Its delivery score: null when it is not accepted or has no feature. Absent on an older server. */
  score?: EpicDeliveryScore | null;
  /** Which finding or part of the goal it answers ('' or absent = none said). */
  answers?: string;
  /** What its features spent, beside the score and never in it: every token and the USD of them. null when it is not accepted; absent on an older server. */
  spend?: { tokens: number; costUsd: number } | null;
  /** Its clock: the days from outcome to accepted, or why it is not counted. Absent on an older server. */
  clock?: EpicClock;
  /** How many of its features were first-time, over all of them. Absent on an older server. */
  firstTimeShare?: FirstTimeShare;
  /** Its QA as a whole: none · open (a feature not done) · waiting (all done, not QA'd) · passed. */
  qa?: 'none' | 'open' | 'waiting' | 'passed';
  qaPassedAt?: string;
  /** Its epic QA run for the current finish — null when it has not run since the epic finished. */
  qaRun?: EpicQaRunSummary | null;
  /** The epic's own QA command ('' = the project's default applies). */
  qaCommand?: string;
  id: string;
  name: string;
  outcome: string;
  /** The gate that closes it (a phase's exit criterion) — '' or absent when none was given. */
  doneWhen?: string;
  icon: string;
  position: number;
  /** Does it serve the project's goal — false for all when the project serves none. Absent on an older server. */
  serves?: boolean;
  /** Along the timeline: dated features by date, then the undated ones. */
  features: RoadmapFeature[];
  progress: { done: number; total: number };
  /** The earliest feature of this epic that can start now, or null — always null while the epic is blocked. */
  nextUp: string | null;
  /** Start epic: its next-up feature starts by itself when none is in progress. */
  run?: { running: boolean; note: string };
  /** YYYY-MM-DD the epic is due; '' or absent when it has none. */
  targetDate?: string;
  /** Epics of this project it waits on. */
  dependsOn?: string[];
  /** Those of `dependsOn` not delivered yet. */
  blockedBy?: string[];
  /** When its last feature was delivered — null until every feature of it is. */
  deliveredAt?: string | null;
  /** Delivered on or before its date: a commendation. */
  onTime?: boolean;
  /** Its date has passed and it is not delivered. */
  late?: boolean;
}

/** Run the list (server lib/list-run.ts): the project's features one after another, in list order. */
export interface ListRun {
  /** The switch is on. */
  running: boolean;
  /** The cartridge that plans each feature, picked when it was switched on. */
  agentId: string;
  /** What the run is doing: Running X, Paused: why, Waiting, Finished, Stopped. */
  note: string;
  /** The feature under way ('' when none). */
  current: string;
}

export interface RoadmapChart {
  /** Run the list on this project; absent from older servers. */
  listRun?: ListRun;
  /** The repos whose cartridges may run this project's work (normalised); only they are offered. */
  projectRepos?: string[];
  project: { id: string; name: string };
  vision: string;
  /** The outcome of the goal the project serves (its name and measure): shown with the vision. null or absent when it serves none. */
  goal?: { id: string; name: string; measure: string } | null;
  /** The product's promise, and the promise of the goal it serves: every epic's outcome is written against them. '' = none yet. */
  promise?: string;
  goalPromise?: string;
  /** The MVP cut line read against the goal: the features above it, and how many of those serve the goal. */
  mvp?: { total: number; serving: number };
  epics: RoadmapEpic[];
  /** The delivery score of the last 30 days. Absent on an older server. */
  deliveryScore?: DeliveryReading;
  unassigned: RoadmapFeature[];
  /** Whole months holding today and every dated feature. */
  range: { from: string; to: string };
  today: string;
  totals: Record<RoadmapFeatureState, number>;
}

// ── The design system of a project (server lib/design-system.ts) ──────────────────────────
/** What a design direction IS, as values: enough to draw any screen in it. */
export interface DesignTokens {
  dark: boolean;
  colors: { bg: string; surface: string; text: string; muted: string; primary: string; onPrimary: string; accent: string; border: string };
  /** Display names; the CSS stacks are the dashboard's (lib/design/designer.ts FONTS). */
  fontHeading: string;
  fontBody: string;
  /** Corner radius of controls and cards, in px. */
  radius: number;
  density: 'compact' | 'cozy' | 'roomy';
  /** How surfaces are told apart: flat fills, soft shadows, translucent glass, or hard outlines. */
  surface: 'flat' | 'soft' | 'glass' | 'outline';
}
export interface DesignComment { id: string; text: string; at: string }
export interface DesignVariation {
  id: string;
  name: string;
  /** Why it looks the way it does, in a sentence or two. */
  rationale: string;
  tokens: DesignTokens;
  comments: DesignComment[];
}
/** One pass of the designer: four directions, and what it was asked. */
export interface DesignRound {
  id: string;
  at: string;
  /** What the designer was told for this round: the note and the comments that led to it. '' for the first. */
  brief: string;
  /** The direction of an earlier round this one explores further, if any. */
  basedOn: { roundId: string; variationId: string } | null;
  variations: DesignVariation[];
  /** The canvas /design published for this round: the artboards themselves. */
  canvasUrl?: string;
  /** Who designed it: the cartridge that ran /design. */
  by?: string;
}
/** Who designs for the project: the Claude cartridge on its main repo — or why there is none. */
export interface DesignDesigner { ok: boolean; agentId: string; agentName: string; repoPath: string; error: string }
/** The round being designed (or the last one asked for): how it is going. */
export interface DesignRequestState { id: string; status: 'pending' | 'ready' | 'failed'; queued: boolean; error: string; agentName: string; createdAt: string; dispatchedAt: string | null }
/** A picture of a UI the person likes, with the colours read off it. */
export interface DesignInspiration { id: string; name: string; dataUrl: string; colors: string[] }
/** Step 1 of a project's design system: its direction. */
export interface DesignExploration {
  inspirations: DesignInspiration[];
  rounds: DesignRound[];
  selected: { roundId: string; variationId: string } | null;
  updatedAt: string;
  /** Step 2, made by the server: the selected direction finalized into a whole system. */
  system?: DesignFinalSystem | null;
  /** Step 2: the last time that system was put into the project's repos, repo by repo. */
  published?: DesignPublished | null;
  /** The project's repos: where the system goes. */
  repos?: string[];
  designer?: DesignDesigner;
  designing?: DesignRequestState | null;
}
export interface DesignFinalSystem {
  version: number; finalizedAt: string; from: { roundId: string; variationId: string }; name: string;
  spec: unknown; files: { path: string; bytes: number }[];
  /** The reference page, whole: what `design-system/index.html` is in each repo. */
  html: string;
}
export interface DesignRepoResult { repoPath: string; status: 'pushed' | 'committed' | 'unchanged' | 'failed'; detail: string; branch: string; commit: string }
export interface DesignPublished { version: number; at: string; repos: DesignRepoResult[] }


/** Project rewards (server lib/project-rewards.ts): thresholds a project's own counts have passed. */
export type RewardFamilyId = 'features' | 'epics' | 'releases' | 'bugs' | 'qa' | 'clean' | 'streak' | 'ontime' | 'fastfix' | 'commend' | 'briefing' | 'mvp' | 'firsttry' | 'epicstreak' | 'epicqa' | 'goal';
export interface RewardFamily {
  id: RewardFamilyId; label: string; count: number;
  tiers: { threshold: number; earned: boolean; label: string; /** A medal with a name of its own (commendations). */ name?: string }[];
  /** The next threshold to reach, or null when every tier is earned. */
  next: number | null;
}
/** Where one epic stands against what a promotion takes (server lib/project-rewards.ts epicPromotions). */
export interface RankEpic {
  id: string; name: string; delivered: boolean; onTime: boolean; qaPassed: boolean;
  /** One tester signed off every feature; `tester` is who. */
  tested: boolean; tester: string;
  /** The most features any one tester signed off, of `features`. */
  signed: number; features: number; earned: boolean; missing: string[];
}
/**
 * The captain's rank: one promotion per EPIC delivered on time, with its QA passed and one tester
 * signing off every feature in it (server RANKS). Goals reached and epics merely on time earn medals.
 */
export interface ProjectRank {
  index: number; id: string; title: string; /** Epics that earned a promotion. */ epics: number; commendations: number;
  next: { title: string; at: number } | null;
  /** The epic nearest to the next promotion, of those that still can earn it. */
  closest: RankEpic | null;
}
export interface ProjectRewards { projectId: string; name: string; color: string; families: RewardFamily[]; earned: number; total: number; rank?: ProjectRank }
/** A new map the whole outfit can unlock (server lib/project-rewards.ts worldProgress). */
export interface MapRequirement { family: RewardFamilyId; label: string; count: number; target: number; met: boolean }
export interface MapProgress { id: string; name: string; requirements: MapRequirement[]; met: number; total: number; unlocked: boolean; unlockedAt: string | null }

/** The Logs section (server lib/log-stream.ts). */
export type LogKind = 'event' | 'terminal' | 'neoncore';
export interface LogLine { cursor: string; at: string; kind: LogKind; source: string; engine: string; machine: string; level: 'info' | 'problem'; text: string }
export interface LogSource { source: string; kind: LogKind; engine: string; machine: string; count: number }
export interface LogPage { lines: LogLine[]; hasMore: boolean; sources: LogSource[] }

/** Themes (server lib/custom-themes.ts). */
export interface CustomThemeInfo { id: string; name: string; base: string; createdAt: string; updatedAt: string; overrides: Record<string, { file: string; bytes: number; at: string }> }
export interface ThemesList { active: string; activeBase: string; builtIn: { id: string; name: string; blurb: string }[]; custom: CustomThemeInfo[] }

/** Something waiting on the person right now (server lib/needs-you.ts). Gone when its state changes. */
export type NeedsYouKind =
  | 'questions' | 'plan' | 'start' | 'tests' | 'checklist' | 'cartridge' | 'stopped'
  | 'run' | 'mark-done' | 'merge-blocked' | 'merge-yourself' | 'tester-failed' | 'qa-failed'
  /** The feature's own branch has been open too long (server lib/branch-age.ts). */
  | 'branch-old'
  /** The tester loop: feedback that could not be sorted, a tester's question, a tester's reply. */
  | 'feedback'
  /** A goal: a release shipped and its measure was not read since, or it was read and had not moved. */
  | 'measure-checkin' | 'measure-flat';
export interface NeedsYouItem {
  key: string;
  kind: NeedsYouKind;
  title: string;
  what: string;
  since: string;
  projectId: string;
  goalId: string;
  pilotId: string;
  workflowId: string;
  /** The goal (an objective) a measure item is about. */
  objectiveId?: string;
}

// ── Goals above projects (server lib/objectives.ts; a goal of this kind is an `objective` in the code) ──
export type ObjectiveStatus = 'active' | 'reached' | 'dropped';
export type ObjectiveMoving = 'up' | 'flat' | 'down' | 'unknown';
export type ScoutKind = 'market' | 'competition';
export interface ObjectiveRecommendation { id: string; text: string; reportId: string; kind: ScoutKind; addedAt: string }
export interface Objective {
  /** Who gets what when this is reached, in their words: the customer's side of the outcome. */
  promise?: string;
  id: string; name: string; why: string; measure: string; unit: string;
  startValue: number | null; targetValue: number | null; currentValue: number | null;
  targetDate: string; owner: string; status: ObjectiveStatus; doc: string;
  recommendations: ObjectiveRecommendation[]; measureCommand: string; createdAt: string; updatedAt: string;
  /** Where the number comes from (server lib/objectives.ts syncDeliveryGoal). Older servers omit it: typed. */
  measureSource?: ObjectiveMeasureSource;
}
export type ObjectiveMeasureSource = 'typed' | 'command' | 'delivery-score';
export interface ObjectiveCard extends Objective {
  moving: ObjectiveMoving; progressPct: number | null; projects: number; daysLeft: number | null; late: boolean;
  lastCheckinAt: string; needs: number; reports: number;
  projectList: { id: string; name: string; color: string }[];
  features: { total: number; delivered: number; underWay: number };
  costUsd: number;
}
export interface ObjectiveCheckIn {
  id: string; objectiveId: string; value: number; note: string; source: 'typed' | 'command' | 'delivery-score'; release: string; at: string;
  /** Read from the delivery score: the epics it was computed from. */
  epics?: string[];
}
/** A goal reading the delivery score: the epics its start 100 came from, and why there is no number when there is none. */
export interface ObjectiveDeliveryReading { baselineEpics: string[]; why: string }
export interface ObjectiveSheet {
  promise?: string;
  name: string; why: string; measure: string; unit: string;
  startValue: number | null; targetValue: number | null; targetDate: string; owner: string; doc: string;
}
/** `researching`: round 1 (the outcome) is answered and the scouts are out; the next round waits for them. */
export type ObjectiveBriefingStatus = 'asking' | 'researching' | 'answering' | 'sheet' | 'committed' | 'failed' | 'cancelled';
export interface ObjectiveQuestion { id: string; topic: string; text: string; why: string; suggested: string }
export interface ObjectiveBriefing {
  id: string; objectiveId: string; agentId: string; idea: string; status: ObjectiveBriefingStatus;
  rounds: { questions: ObjectiveQuestion[]; answers: Record<string, { value: string; delegated: boolean }> }[];
  sheet: ObjectiveSheet | null; message: string; writeNow: boolean; error: string; createdAt: string; updatedAt: string;
}
export interface ScoutFinding { value: string; text: string; source: string; readOn: string; verified: boolean }
export interface ScoutContact { name: string; class: 'direct' | 'adjacent' | 'substitute' | 'other'; strongAt: string; gap: string; price: string; source: string; readOn: string; verified: boolean }
export interface ScoutBody {
  summary: string; sectorSize: ScoutFinding | null; growth: ScoutFinding | null;
  signals: ScoutFinding[]; hazards: ScoutFinding[]; openLanes: ScoutFinding[];
  contacts: ScoutContact[]; openLane: string; recommendation: string; sourced: { with: number; total: number };
}
export interface ScoutReport {
  id: string; objectiveId: string; briefingId: string; kind: ScoutKind; agentId: string; status: 'researching' | 'ready' | 'failed';
  message: string; report: ScoutBody | null; error: string; createdAt: string; updatedAt: string;
}
export interface ObjectivePageProject {
  id: string; name: string; color: string; scope: 'all' | 'chosen';
  epics: { id: string; name: string; serves: boolean; done: number; total: number }[];
  features: { total: number; planned: number; underWay: number; delivered: number; late: number };
  costUsd: number;
}
export interface ObjectivePage {
  objective: Objective;
  projects: ObjectivePageProject[];
  totals: { features: number; planned: number; underWay: number; delivered: number; late: number; costUsd: number };
  date: { targetDate: string; daysLeft: number | null; late: boolean };
  measure: {
    name: string; unit: string; start: number | null; target: number | null; now: number | null; progressPct: number | null; moving: ObjectiveMoving; checkins: ObjectiveCheckIn[];
    reading?: ObjectiveDeliveryReading | null;
    /** '' until the target date has passed; then the reading on that date against the target. */
    verdict?: string;
  };
  reports: ScoutReport[];
  briefing: ObjectiveBriefing | null;
  needs: NeedsYouItem[];
}
/** Which goal a project serves, epic by epic and feature by feature. */
export interface ObjectiveServing {
  objective: Pick<Objective, 'id' | 'name' | 'measure' | 'unit' | 'startValue' | 'targetValue' | 'currentValue' | 'targetDate' | 'status'> | null;
  scope: 'all' | 'chosen';
  epics: Record<string, boolean>;
  features: Record<string, boolean>;
  mvp: { total: number; serving: number };
}

// ── Epic QA for any project (server lib/qa/epic-acceptance.ts, epic-qa-store.ts) ──

/** `unverified` (and the older `no-tests`): nothing checked a feature of the epic — it never passes QA. */
export type EpicQaRunStatus = 'running' | 'passed' | 'failed' | 'error' | 'unverified' | 'no-tests';
export type EpicQaCheckKind = 'test' | 'command' | 'qa-command' | 'tamper' | 'checklist';

/** What a roadmap epic carries: its QA run for the current finish, short. */
export interface EpicQaRunSummary {
  id: string;
  status: EpicQaRunStatus;
  passing: number;
  total: number;
  /** When it started. */
  at: string;
  finishedAt: string;
  failing: { feature: string; criterionId: string; kind: EpicQaCheckKind; text: string }[];
  /** Why Passed QA is not allowed — null when it is. */
  blockedReason: string | null;
  /** The run in a sentence — when it failed, which features were sent back to be fixed. */
  summary?: string;
}

export interface EpicQaCheck {
  kind: EpicQaCheckKind;
  goalId: string;
  feature: string;
  criterionId: string;
  text: string;
  command: string;
  passed: boolean;
  exitCode: number | null;
  timedOut: boolean;
  output: string;
  durationMs: number;
}

export interface EpicQaRun {
  id: string;
  epicId: string;
  projectId: string;
  forFinishedAt: string;
  status: EpicQaRunStatus;
  checks: EpicQaCheck[];
  passing: number;
  total: number;
  summary: string;
  error: string;
  startedAt: string;
  finishedAt: string;
}

/**
 * A workflow step blocked on a person — `step.executorConfig._blockedHold`, set when the agent
 * reported `blocked` (server holdStepBlocked). The step shows as completed with a result starting
 * "BLOCKED: "; nothing after it runs until `resolveBlockedStep(…, 'continue' | 'stop')`.
 */
export interface BlockedHold {
  /** What the person must do, in the agent's words. */
  ask: string;
  /** The agent that reported it. */
  by: string;
  at: string;
}

// ── Mission Briefing (idea → feature list) ────────────────────────────────────
export type BriefingStatus = 'asking' | 'answering' | 'vision' | 'planned' | 'launched' | 'failed' | 'cancelled';
export interface BriefingQuestion { id: string; topic: string; text: string; why: string; suggested: string }
export interface BriefingAnswer { value: string; delegated: boolean }
export interface BriefingRound { questions: BriefingQuestion[]; answers: Record<string, BriefingAnswer> }
export interface Briefing {
  id: string; projectId: string; agentId: string; idea: string; status: BriefingStatus;
  rounds: BriefingRound[]; visionDoc: string; message: string; writeNow: boolean;
  importId: string; mvp: string[]; error: string; createdAt: string; updatedAt: string;
}

// ── Blueprint Bay (mockups) ───────────────────────────────────────────────────
export type MockupStatus = 'pending' | 'ready' | 'approved' | 'skipped' | 'failed' | 'superseded';
export interface MockupSummary {
  id: string; goalId: string; projectId: string; agentId: string; status: MockupStatus; round: number;
  feedback: string; pagePath: string; canvasUrl: string; notes: string; error: string;
  createdAt: string; completedAt: string; decidedAt: string; hasHtml: boolean;
}
export interface Mockup extends Omit<MockupSummary, 'hasHtml'> { html: string }

// ── The Design stage as one set: the app's screens, the design system, the architecture ──
export interface DesignFeature { goalId: string; name: string; slug: string; area: string; imported: boolean; mockup: MockupSummary | null }
export interface DesignRepo { repoPath: string; state: 'current' | 'behind' | 'none' | 'unavailable'; detail: string }
/** The items of the Design stage a page made elsewhere can be loaded into. */
export type DesignLoadTarget = 'app' | 'system' | 'architecture' | 'feature';
/** A page made outside NeonCore and loaded into the app or the design system (without its content). */
export interface DesignPage { id: string; projectId: string; part: 'app' | 'system'; name: string; slug: string; source: string; size: number; createdAt: string }
export interface DesignAssets {
  projectId: string;
  features: DesignFeature[];
  /** Features with a drawing a person can open (ready or approved). */
  drawn: number;
  designSystem: { finalized: boolean; name: string; version: number; publishedVersion: number };
  architecture: { notes: boolean; page: boolean };
  /** Pages made elsewhere and loaded into the app or the design system. */
  pages: DesignPage[];
  /** The paths of the `design/` folder, as they would be written now. */
  files: string[];
  repos: DesignRepo[];
}
export interface DesignCommit { repos: DesignRepoResult[]; assets: DesignAssets }
export interface MockupComparison {
  id: string; goalId: string; mockupId: string; runId: string; pageUrl: string;
  hasMockupShot: boolean; hasPageShot: boolean; error: string; createdAt: string;
  /** How alike the built page is to the blueprint, 0–1 (-1 = not measured), and the verdict for it. */
  similarity: number; verdict: 'matches' | 'partly' | 'different' | ''; hasDiffShot: boolean;
}
