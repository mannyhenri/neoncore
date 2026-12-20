/**
 * THE BUG TRIAGE ENGINE — one state machine per issue (docs/plans/bug-triage.md).
 *
 *   intake → triage → code_check → reproduce → fix → pull_request → follow_up
 *
 * Every outcome goes through applyOutcome, which reads TRANSITIONS (types.ts): the labels, the
 * reporter message, the next stage. The server never takes a cartridge's word for the facts that
 * matter: it runs the reproduction itself (fails twice before), the reproduction and the full suite
 * after the fix, and the diff guardrails — and only then opens a PR. It merges only when a person
 * approves the fix in NeonCore (approveIssue), and then deletes the bug's branch.
 *
 * The code work happens on a branch bug/<KEY> in the repository's own folder (no worktree, no extra
 * cartridge): one bug at a time per folder, only in a folder that is on its base branch with nothing
 * uncommitted, and the folder is given back the moment the bug stops (see "the repository folder").
 *
 * One run per issue: every step on an issue goes through withLock(issue), so a poll, a webhook,
 * a submission and the sweep can never work the same issue at once. State is all in SQLite, so a
 * restart resumes (resumeIssues).
 */
import crypto from 'crypto';
import db from '../../db.js';
import {
  AGENT_STAGES, SUBMISSION_FIELDS, TRANSITIONS, TriageError,
  type AgentStage, type Stage, type TriageIssue, type TriageSource,
} from './types.js';
import {
  addFindings, createIssue, findIssue, getIssue, getSettings, getSource, listIssues, listSources,
  logEvent, markPolled, nowIso, updateIssue,
} from './store.js';
import { JiraClient, type JiraIssue } from './jira.js';
import { addLabels, closeInJira, sendMoment, transition, type MessageData } from './messenger.js';
import {
  completeRequest, dispatchBlocked, dispatchRequest, getRequest, onTriageRequestFailed, openRequest,
  supersedeOpen, sweepTriageRequests, type TriageRequest,
} from './dispatch.js';
import { codeCheckPrompt, fixPrompt, reproducePrompt, suiteOf, triagePrompt } from './prompts.js';
import { sandbox, why } from './sandbox.js';
import { repoLabels, reposOfLabels, triageCartridgeOf } from './connect.js';
import { addsInSourceTest, checkFix, inSourceTests, isTestFile, parseDiff } from './guardrails.js';
import { addTriagedFeature, projectForRepo } from './backlog.js';

// ── one run per issue ─────────────────────────────────────────────────────────────────────

const chains = new Map<string, Promise<unknown>>();
/** Run `fn` after everything already running on this issue. */
export function withLock<T>(issueId: string, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(issueId) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  const tail = next.catch(() => undefined);
  chains.set(issueId, tail);
  void tail.then(() => { if (chains.get(issueId) === tail) chains.delete(issueId); });
  return next;
}
/** Resolves when every queued step on every issue has finished (tests). */
export async function triageSettled(): Promise<void> {
  for (let i = 0; i < 50 && chains.size > 0; i++) await Promise.all([...chains.values()]);
}

/** Jira client per source — injectable for tests. */
type JiraFactory = (source: TriageSource) => Pick<JiraClient, 'search' | 'getIssue' | 'comments' | 'myself' | 'createIssue' | 'addRemoteLink'>;
let jiraFactory: JiraFactory = (s) => new JiraClient(s);
export function setEngineJira(f: JiraFactory | null): void { jiraFactory = f ?? ((s) => new JiraClient(s)); }

function sourceOf(issue: TriageIssue): TriageSource {
  const s = getSource(issue.sourceId);
  if (!s) throw new TriageError('the issue\'s source no longer exists', 404);
  return s;
}

// ── outcomes ──────────────────────────────────────────────────────────────────────────────

/**
 * Record a stage's outcome and act on it: labels, the reporter message, the next stage. The
 * outcome must be one TRANSITIONS lists for the issue's current stage.
 */
export async function applyOutcome(issueId: string, outcome: string, reason: string, message: MessageData = {}): Promise<TriageIssue> {
  let issue = getIssue(issueId)!;
  const t = TRANSITIONS[issue.stage]?.[outcome];
  if (!t) throw new TriageError(`"${outcome}" is not an outcome of the ${issue.stage} stage`);
  const source = sourceOf(issue);
  logEvent(issueId, 'decision', `${issue.stage}: ${outcome}${reason ? ` — ${reason}` : ''}`, { outcome, reason });
  issue = updateIssue(issueId, { outcome, state: t.state });
  await addLabels(source, issue, t.labels).catch((err) => logEvent(issueId, 'error', `could not label: ${String(err)}`));
  if (t.moment) await sendMoment(source, issue, t.moment, message).catch((err) => logEvent(issueId, 'error', `could not comment (${t.moment}): ${String(err)}`));
  if (outcome === 'needs_info') updateIssue(issueId, { questionsAt: nowIso() });
  if (outcome === 'merged') updateIssue(issueId, { fixedAt: nowIso() });
  if (outcome === 'released') updateIssue(issueId, { releasedAt: nowIso() });
  if (outcome === 'awaiting_review') await transition(source, getIssue(issueId)!, 'inReview').catch(() => undefined);
  if (outcome === 'released') await transition(source, getIssue(issueId)!, 'done').catch(() => undefined);
  if (t.next) {
    updateIssue(issueId, { stage: t.next });
    logEvent(issueId, 'stage', `→ ${t.next}`, {}, { stage: t.next });
    await startStage(issueId);
  }
  // Nothing more will be done in the folder for now (review, hand-over, …): give it back.
  if (holds(getIssue(issueId)!) && !IN_THE_FOLDER.includes(getIssue(issueId)!.state)) await releaseFolder(issueId);
  return getIssue(issueId)!;
}

/** Stop here and give the issue to a person, with everything learned so far. */
export async function handOver(issueId: string, reason: string): Promise<TriageIssue> {
  supersedeOpen(issueId);
  const issue = updateIssue(issueId, { state: 'handed_over', outcome: issue0(issueId).outcome || 'handed_over' });
  logEvent(issueId, 'decision', `handed over at ${issue.stage}: ${reason}`, { reason, findings: issue.findings });
  addFindings(issueId, 'handOver', reason);
  addFindings(issueId, 'needsRepo', false);
  await addLabels(sourceOf(issue), issue, ['ai-handed-over']).catch(() => undefined);
  await releaseFolder(issueId);
  return getIssue(issueId)!;
}
const issue0 = (id: string) => getIssue(id)!;

// ── which repository ──────────────────────────────────────────────────────────────────────

/** The hand-over reason of a bug that stopped before labels were read (kept so those bugs go on too). */
const NO_CARTRIDGE = 'no triage cartridge is set for this source, and none is open in its repositories';
const labelsOf = (issue: TriageIssue): string[] => (Array.isArray(issue.findings.labels) ? issue.findings.labels.map(String) : []);

/**
 * The repository a bug belongs to: the one it is already worked in; else the one its Jira
 * labels name; else the one mapped to its Jira project. Labels naming two repositories are no
 * answer, and nothing is guessed — `problem` says what to do in Jira.
 */
function repoOf(issue: TriageIssue, source: TriageSource): { repo: string; problem: string } {
  if (issue.repoPath) return { repo: issue.repoPath, problem: '' };
  if (issue.origin === 'email') return { repo: '', problem: 'the project this mail named has no repository in NeonCore — give the project one, then Retry' };
  const labelled = reposOfLabels(labelsOf(issue));
  const usable = repoLabels().map((l) => l.label);
  if (labelled.length === 1) return { repo: labelled[0], problem: '' };
  if (labelled.length > 1) {
    const mine = repoLabels().filter((l) => labelled.includes(l.repo)).map((l) => l.label);
    return { repo: '', problem: `its labels name ${labelled.length} repositories (${mine.join(', ')}) — keep one. The labels that work: ${usable.join(', ')}` };
  }
  const mapped = source.repoFor[issue.projectKey] ?? Object.values(source.repoFor)[0];
  if (mapped) return { repo: mapped, problem: '' };
  return { repo: '', problem: `nothing says which repository this bug belongs to — add a label naming it in Jira: ${usable.join(', ') || '(no NeonCore project has a repository yet)'}` };
}

/** Keeps which repository — and so which NeonCore project — a bug belongs to, and says so once in its trail. */
function keepRoute(issueId: string, repo: string): void {
  if (!repo) return;
  const project = projectForRepo(repo)?.name ?? '';
  const had = getIssue(issueId)?.findings.route as { repo?: string; project?: string } | undefined;
  if (had?.repo === repo && had.project === project) return;
  addFindings(issueId, 'route', { repo, project });
  logEvent(issueId, 'decision', `belongs to ${project || 'no NeonCore project'} — ${repo}`);
}

/** Stop for a repository: handed over, and it goes on by itself once a label names one (resumeWithRepo). */
async function handOverForRepo(issueId: string, problem: string): Promise<void> {
  await handOver(issueId, problem);
  addFindings(issueId, 'needsRepo', true);
}

/**
 * The labels Jira shows now. Kept on the issue; and a bug that stopped for a repository goes on
 * from the stage it stopped at when they name exactly one. A bug a person took over, or one that
 * stopped for any other reason, is left alone.
 */
async function resumeWithRepo(issue: TriageIssue, labels: string[]): Promise<boolean> {
  const waiting = issue.state === 'handed_over' && !issue.repoPath
    && (issue.findings.needsRepo === true || (issue.findings.labels === undefined && issue.findings.handOver === NO_CARTRIDGE));
  if (waiting) addFindings(issue.id, 'needsRepo', true);
  if (JSON.stringify(labelsOf(issue)) !== JSON.stringify(labels) || issue.findings.labels === undefined) addFindings(issue.id, 'labels', labels);
  if (!waiting || reposOfLabels(labels).length !== 1) return false;
  return withLock(issue.id, async () => {
    const fresh = getIssue(issue.id)!;
    if (fresh.state !== 'handed_over' || fresh.findings.needsRepo !== true) return false;
    addFindings(issue.id, 'needsRepo', false);
    updateIssue(issue.id, { state: 'working', outcome: '' });
    logEvent(issue.id, 'stage', `a Jira label names its repository (${reposOfLabels(labels)[0]}) — going on at ${fresh.stage}`, { labels });
    await startStage(issue.id);
    return true;
  });
}

// ── starting a stage ──────────────────────────────────────────────────────────────────────

/** Budget checks before anything is asked of a cartridge; a hand-over when spent. */
async function withinBudget(issue: TriageIssue, source: TriageSource): Promise<boolean> {
  if (issue.dispatches >= source.limits.dispatchesPerIssue) {
    logEvent(issue.id, 'budget', `dispatch budget spent (${issue.dispatches}/${source.limits.dispatchesPerIssue})`);
    await handOver(issue.id, `the issue used its ${source.limits.dispatchesPerIssue} cartridge requests`);
    return false;
  }
  if (issue.agentMinutes >= source.limits.minutesPerIssue) {
    logEvent(issue.id, 'budget', `time budget spent (${Math.round(issue.agentMinutes)}/${source.limits.minutesPerIssue} min)`);
    await handOver(issue.id, `the issue used its ${source.limits.minutesPerIssue} minutes`);
    return false;
  }
  return true;
}

export async function startStage(issueId: string, opts: { review?: string[] } = {}): Promise<void> {
  const issue = getIssue(issueId)!;
  const source = sourceOf(issue);
  if (!issue.startedAt) updateIssue(issueId, { startedAt: nowIso() });
  switch (issue.stage) {
    case 'intake': return;
    case 'triage': {
      if (!(await withinBudget(issue, source))) return;
      // A cartridge set on the source triages any bug; otherwise the bug's repository says who does.
      const found = repoOf(issue, source);
      if (!found.problem) keepRoute(issueId, found.repo);
      const where = source.triageAgentId ? { repo: '', problem: '' } : found;
      if (where.problem) { await handOverForRepo(issueId, where.problem); return; }
      const triageAgentId = triageCartridgeOf(source, issue.projectKey, where.repo);
      if (!triageAgentId) { await handOver(issueId, where.repo ? `no cartridge is open in ${where.repo} to triage this bug — open one there, then Retry` : NO_CARTRIDGE); return; }
      const recent = listIssues({ sourceId: source.id }).filter((x) => x.id !== issueId).slice(0, 40)
        .map((x) => ({ key: x.issueKey, summary: x.summary, status: x.state }));
      const comments = String((issue.findings.reporterReplies as string | undefined) ?? '');
      const req = dispatchRequest({ issueId, stage: 'triage', agentId: triageAgentId, prompt: (id) => triagePrompt(id, issue, { recent, comments }) });
      logEvent(issueId, 'dispatch', `asked the triage cartridge (${req.queued ? 'queued' : 'sent'})`, { requestId: req.id, status: req.status });
      return;
    }
    case 'code_check': {
      if (!(await withinBudget(issue, source))) return;
      const repo = await ensureRepo(issue, source);
      if (!repo) return;
      // Read-only: the folder stays on whatever it is on, no branch yet.
      const req = dispatchRequest({ issueId, stage: 'code_check', resolvePath: repo, resolveType: source.codeAgentType, prompt: (id) => codeCheckPrompt(id, getIssue(issueId)!, source) });
      logEvent(issueId, 'dispatch', `asked the repository's cartridge to check the code (${req.queued ? 'queued' : 'sent'})`, { requestId: req.id });
      return;
    }
    case 'reproduce': case 'fix': {
      if (!(await withinBudget(issue, source))) return;
      const repo = await ensureRepo(issue, source);
      if (!repo) return;
      if (!(await claimFolder(issueId))) return;   // it waits for the folder, and is started again when it is free
      if (issue.stage === 'reproduce') await transition(source, issue, 'inProgress').catch(() => undefined);
      const stage = issue.stage;
      const review = opts.review ?? (Array.isArray(issue.findings.reviewComments) ? issue.findings.reviewComments.map(String) : undefined);
      const prompt = (id: string) => (stage === 'reproduce' ? reproducePrompt(id, getIssue(issueId)!, source, opts.review) : fixPrompt(id, getIssue(issueId)!, source, review));
      const req = dispatchRequest({ issueId, stage, resolvePath: repo, resolveType: source.codeAgentType, prompt });
      logEvent(issueId, 'dispatch', `asked the repository's cartridge to ${stage === 'reproduce' ? 'reproduce the bug' : 'fix it'} (${req.queued ? 'queued' : 'sent'})`, { requestId: req.id });
      return;
    }
    case 'pull_request': {
      // A retry after the bug gave the folder back: its verified work is committed on its branch.
      if (!holds(issue) && !(await claimFolder(issueId))) return;
      return openPullRequest(issueId);
    }
    case 'follow_up': return;
  }
}

/** The bug's repository, kept on the issue, with a cartridge open in it. Null (and handed over) when there is none. */
async function ensureRepo(issue: TriageIssue, source: TriageSource): Promise<string | null> {
  const { repo, problem } = repoOf(issue, source);
  if (problem) { await handOverForRepo(issue.id, problem); return null; }
  keepRoute(issue.id, repo);
  if (issue.repoPath !== repo) updateIssue(issue.id, { repoPath: repo });
  // The work is done by the cartridge already open in the folder: none is launched.
  if (!sandbox().agentFor(repo, source.codeAgentType)) {
    await handOver(issue.id, `no ${source.codeAgentType} cartridge is open in ${repo} — open one there, then Retry`);
    return null;
  }
  return repo;
}

// ── the repository folder ─────────────────────────────────────────────────────────────────
//
// A bug's code work is done on bug/<KEY> IN the repository's folder. The folder is the owner's
// and there is one of it, so:
//   · one bug at a time: `worktreePath === repoPath` on an issue is the claim (a row from the
//     worktree days has another path there and holds nothing);
//   · a branch is only started in a folder that is on its base branch with no uncommitted change.
//     Otherwise the bug WAITS (state `queued`, `findings.folderWait` says why, once in its trail)
//     — nothing is stashed, switched or reset under someone's work;
//   · the bug gives the folder back the moment it stops (review, hand-over): unfinished work is
//     committed on its branch, the folder goes back to the base branch, and the oldest waiting bug
//     of that folder starts.

/** The states in which a bug is still doing something in its folder. */
const IN_THE_FOLDER = ['working', 'queued', 'paused'];
const FOLDER_STAGES = ['reproduce', 'fix'];
/** The stages at which a bug may be waiting for its folder: a retried pull request waits too. */
const WAITING_STAGES = [...FOLDER_STAGES, 'pull_request'];
const holds = (i: TriageIssue): boolean => !!i.repoPath && i.worktreePath === i.repoPath;
const holderOf = (repo: string, exceptId: string) => listIssues().find((i) => i.id !== exceptId && i.repoPath === repo && i.worktreePath === repo);
const untrackedBefore = (i: TriageIssue): string[] => (Array.isArray(i.findings.untrackedBefore) ? i.findings.untrackedBefore.map(String) : []);
/** The bugs waiting for a folder, oldest first. */
const waitingFor = (repo?: string) => listIssues({ state: 'queued' })
  .filter((i) => WAITING_STAGES.includes(i.stage) && !!i.findings.folderWait && (!repo || i.repoPath === repo))
  .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

const folders = new Map<string, Promise<unknown>>();
/** One git step at a time per folder. Never call it from inside itself. */
function withFolder<T>(repo: string, fn: () => Promise<T>): Promise<T> {
  const next = (folders.get(repo) ?? Promise.resolve()).catch(() => undefined).then(fn);
  const tail = next.catch(() => undefined);
  folders.set(repo, tail);
  void tail.then(() => { if (folders.get(repo) === tail) folders.delete(repo); });
  return next;
}

/** Put the bug on its branch in its folder. False when it must wait (said once in its trail) or was handed over. */
async function claimFolder(issueId: string): Promise<boolean> {
  const repo = getIssue(issueId)!.repoPath;
  const got = await withFolder(repo, async (): Promise<true | false | string> => {
    const issue = getIssue(issueId)!;
    const wait = (reason: string): false => {
      if (issue.findings.folderWait !== reason) {
        addFindings(issueId, 'folderWait', reason);
        logEvent(issueId, 'stage', `waiting for ${repo}: ${reason}`, { reason });
      }
      if (getIssue(issueId)!.state !== 'queued') updateIssue(issueId, { state: 'queued' });
      return false;
    };
    const blocked = dispatchBlocked();
    if (blocked) return wait(blocked);
    let st;
    try { st = await sandbox().folderState(repo); } catch (err) { return `could not read ${repo}: ${why(err)}`; }
    if (holds(issue) && st.branch !== issue.branch) updateIssue(issueId, { worktreePath: '' });   // someone moved the folder: start over
    else if (holds(issue)) {
      if (issue.state === 'queued') updateIssue(issueId, { state: 'working' });
      if (issue.findings.folderWait) addFindings(issueId, 'folderWait', '');
      return true;
    }
    const other = holderOf(repo, issueId);
    if (other) return wait(`${other.issueKey} is being worked on there`);
    if (st.branch.startsWith('bug/')) return wait(`the folder is on ${st.branch}, a bug branch no bug is working on — switch it back to its main branch`);
    if (st.branch !== st.base) return wait(`the folder is on ${st.branch}, not ${st.base}`);
    if (st.changed.length) return wait(`the folder has uncommitted changes (${st.changed.slice(0, 3).join(', ')}${st.changed.length > 3 ? `, and ${st.changed.length - 3} more` : ''})`);
    const branch = `bug/${issue.issueKey}`;
    try { await sandbox().startBranch(repo, branch, st.base); } catch (err) { return wait(`could not switch to ${branch}: ${why(err)}`); }
    updateIssue(issueId, { worktreePath: repo, branch, baseBranch: st.base, state: 'working' });
    addFindings(issueId, 'untrackedBefore', st.untracked);
    addFindings(issueId, 'folderWait', '');
    logEvent(issueId, 'stage', `working in ${repo} on ${branch} (from ${st.base})`, { repo, branch, base: st.base });
    return true;
  });
  if (typeof got === 'string') { await handOver(issueId, got); return false; }
  return got;
}

/** Give the folder back: unfinished work committed on the branch, the folder on its base branch, the next bug started. */
async function releaseFolder(issueId: string): Promise<void> {
  const issue = getIssue(issueId)!;
  if (!holds(issue)) return;
  const repo = issue.repoPath;
  await withFolder(repo, async () => {
    try {
      const left = await sandbox().leaveBranch(repo, { branch: issue.branch, base: issue.baseBranch, ignore: untrackedBefore(issue), message: `${issue.issueKey}: work in progress (NeonCore Bug Triage)` });
      logEvent(issueId, 'stage', !left.moved
        ? `${repo} was no longer on ${issue.branch} — left as it is`
        : `${repo} is back on ${issue.baseBranch}; ${left.kept ? `the work${left.committed ? ' (unfinished, committed)' : ''} is on ${issue.branch}` : `${issue.branch} had no work and was deleted`}`, left);
    } catch (err) {
      logEvent(issueId, 'error', `could not put ${repo} back on ${issue.baseBranch}: ${why(err)} — switch it back by hand`);
    }
    updateIssue(issueId, { worktreePath: '' });
  });
  void startWaiting(repo);
}

/** Start the oldest bug waiting for this folder (it waits again, silently, if the folder is still not free). */
async function startWaiting(repo: string): Promise<void> {
  if (dispatchBlocked()) return;
  const next = waitingFor(repo)[0];
  if (!next) return;
  await withLock(next.id, async () => {
    const fresh = getIssue(next.id);
    if (fresh && fresh.state === 'queued' && WAITING_STAGES.includes(fresh.stage)) await startStage(next.id);
  }).catch((err) => logEvent(next.id, 'error', `could not start in ${repo}: ${err instanceof Error ? err.message : String(err)}`));
}

/** Is the bug still on its branch in its folder? The server runs and commits nothing anywhere else. */
async function offItsBranch(issue: TriageIssue): Promise<string> {
  if (!holds(issue)) return `${issue.issueKey} is not being worked on in ${issue.repoPath || 'a repository'} any more`;
  const st = await sandbox().folderState(issue.repoPath).catch(() => null);
  return st && st.branch === issue.branch ? '' : `${issue.repoPath} is no longer on ${issue.branch}`;
}

/** After the merge: the branch deleted here and on its remote, the base branch brought up to date. */
async function tidyBranch(issueId: string): Promise<void> {
  const issue = getIssue(issueId)!;
  if (!issue.repoPath || !issue.branch || !issue.baseBranch) return;
  await withFolder(issue.repoPath, async () => {
    const notes = await sandbox().dropBranch(issue.repoPath, issue.branch, issue.baseBranch).catch((err) => [why(err)]);
    logEvent(issueId, 'pr', notes.length ? `merged — but ${notes.join('; ')}` : `${issue.branch} deleted; ${issue.baseBranch} is up to date in ${issue.repoPath}`, { notes });
  });
}

// ── submissions ───────────────────────────────────────────────────────────────────────────

/** Refuse fields another stage owns, and anything unknown: a ticket cannot widen what a stage may do. */
export function validateFields(stage: AgentStage, result: unknown): Record<string, unknown> {
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new TriageError('result must be an object');
  const allowed = new Set(SUBMISSION_FIELDS[stage]);
  const extra = Object.keys(result).filter((k) => !allowed.has(k));
  if (extra.length) throw new TriageError(`a ${stage} submission may only contain ${[...allowed].join(', ')} — refused: ${extra.join(', ')}`);
  return result as Record<string, unknown>;
}

const str = (v: unknown, max = 2000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** The shape each stage's answer must have, before the engine acts on it. */
function validateStage(stage: AgentStage, r: Record<string, unknown>): void {
  switch (stage) {
    case 'triage':
      if (!['bug', 'question', 'feature'].includes(String(r.classification))) throw new TriageError('classification must be bug, question or feature');
      if (typeof r.complete !== 'boolean') throw new TriageError('complete must be true or false');
      if (r.questions !== undefined && (!Array.isArray(r.questions) || r.questions.some((q) => typeof q !== 'string'))) throw new TriageError('questions must be a list of strings');
      if (r.duplicateOf !== undefined && r.duplicateOf !== '' && !/^[A-Z][A-Z0-9_]*-\d+$/.test(String(r.duplicateOf))) throw new TriageError('duplicateOf must be an issue key like ABC-12');
      return;
    case 'code_check':
      if (!['plausible', 'works_as_designed', 'already_fixed'].includes(String(r.verdict))) throw new TriageError('verdict must be plausible, works_as_designed or already_fixed');
      if (r.files !== undefined && (!Array.isArray(r.files) || r.files.some((f) => typeof f !== 'string'))) throw new TriageError('files must be a list of paths');
      return;
    case 'reproduce':
      if (typeof r.reproduced !== 'boolean') throw new TriageError('reproduced must be true or false');
      if (r.reproduced && (!str(r.testFile) || !str(r.command))) throw new TriageError('a reproduction needs testFile and command');
      if (r.reproduced && (str(r.testFile).startsWith('/') || str(r.testFile).includes('..'))) throw new TriageError('testFile must be repo-relative');
      // Refused here, where the cartridge reads the reason and submits again — not told to the reporter as "not reproduced".
      if (r.reproduced && !isTestFile(str(r.testFile)) && !inSourceTests(str(r.testFile))) {
        throw new TriageError(`${str(r.testFile)} is not a test file — submit the file that holds the new test (a test file by its name or folder, or the source file itself in a language whose tests live there)`);
      }
      return;
    case 'fix':
      if (typeof r.fixed !== 'boolean') throw new TriageError('fixed must be true or false');
      if (r.fixed && (!str(r.cause) || !str(r.summary))) throw new TriageError('a fix needs cause and summary');
      return;
  }
}

/**
 * A cartridge's answer. Validated now (a bad answer is refused with the reason and the request
 * stays open for another try); acted on under the issue's lock, after the reply.
 */
export function submitTriageResult(requestId: string, result: unknown): { ok: true; message: string } {
  const req = getRequest(requestId);
  if (!req) throw new TriageError('request not found', 404);
  if (req.status !== 'pending') throw new TriageError(`this request is ${req.status}, not open`, 409);
  if (!(AGENT_STAGES as readonly string[]).includes(req.stage)) throw new TriageError('unknown request stage');
  const issue = getIssue(req.issueId);
  if (!issue) throw new TriageError('the issue no longer exists', 404);
  if (issue.stage !== req.stage) throw new TriageError(`the issue is at ${issue.stage}, not ${req.stage}`, 409);
  const r = validateFields(req.stage, result);
  validateStage(req.stage, r);
  completeRequest(requestId, r);
  const minutes = req.dispatchedAt ? Math.max(0, (Date.now() - Date.parse(req.dispatchedAt)) / 60_000) : 0;
  db.prepare('UPDATE triage_issues SET agent_minutes = agent_minutes + ? WHERE id = ?').run(minutes, issue.id);
  logEvent(issue.id, 'submission', `${req.stage} answer received`, r, { costMinutes: Math.round(minutes * 10) / 10 });
  void withLock(issue.id, () => actOn(issue.id, req, r)).catch((err) => {
    logEvent(issue.id, 'error', `acting on the ${req.stage} answer failed: ${err instanceof Error ? err.message : String(err)}`);
    void handOver(issue.id, `an internal error at ${req.stage}`).catch(() => undefined);
  });
  return { ok: true, message: req.stage === 'reproduce' || req.stage === 'fix' ? 'NeonCore is now checking it itself.' : 'Recorded.' };
}

async function actOn(issueId: string, req: TriageRequest, r: Record<string, unknown>): Promise<void> {
  const issue = getIssue(issueId)!;
  const source = sourceOf(issue);
  addFindings(issueId, req.stage, r);
  if (FOLDER_STAGES.includes(req.stage)) {
    const off = await offItsBranch(issue);
    if (off) { await handOver(issueId, `${off} — the ${req.stage} answer was not checked`); return; }
  }
  switch (req.stage) {
    case 'triage': {
      const reason = str(r.reason);
      if (r.classification !== 'bug') {
        let intended = 'this reads as a question rather than a fault';
        if (r.classification === 'feature') {
          // A feature request lands on its project's backlog (lib/triage/backlog.ts) instead of only being closed.
          const link = issue.origin === 'jira' && source.jiraBaseUrl ? `${source.jiraBaseUrl}/browse/${issue.issueKey}` : '';
          const added = addTriagedFeature(issue, link);
          intended = !added
            ? 'this asks for something new rather than reporting something broken, so it goes to the team as a request'
            : added.added
              ? `this asks for something new rather than reporting something broken, so it was added to the ${added.projectName} backlog as a planned feature`
              : `this asks for something new rather than reporting something broken; the ${added.projectName} backlog already has it`;
          if (added) logEvent(issueId, 'decision', added.added ? `added to the ${added.projectName} backlog (feature ${added.goalId})` : `already on the ${added.projectName} backlog (feature ${added.goalId})`);
        }
        await applyOutcome(issueId, 'not_a_bug', `${r.classification}: ${reason}`, { intended, how: reason });
        return;
      }
      const dup = str(r.duplicateOf);
      if (dup && dup !== issue.issueKey) {
        const other = findIssue(source.id, dup);
        await applyOutcome(issueId, 'duplicate', reason, { duplicateOf: dup, duplicateStatus: other?.state ?? '' });
        return;
      }
      if (!r.complete) {
        const questions = (r.questions as string[] | undefined)?.map((q) => q.trim()).filter(Boolean).slice(0, 4) ?? [];
        await applyOutcome(issueId, 'needs_info', reason, { questions });
        return;
      }
      await applyOutcome(issueId, 'continue', reason);
      return;
    }
    case 'code_check': {
      const verdict = String(r.verdict);
      await applyOutcome(issueId, verdict, str(r.reason), { intended: str(r.intended) || str(r.reason) });
      return;
    }
    case 'reproduce': {
      if (!r.reproduced) { await applyOutcome(issueId, 'not_reproduced', 'the cartridge could not reproduce it', { tried: str(r.tried) }); return; }
      const testFile = str(r.testFile); const command = str(r.command); const suite = str(r.suite, 500);
      // A test inside a source file (Rust, …): the name cannot tell, the branch's diff can.
      let lines = 0;
      if (!isTestFile(testFile)) {
        const added = addsInSourceTest(parseDiff(await sandbox().diff(issue.repoPath, issue.baseBranch, untrackedBefore(issue))), testFile);
        if (!added.ok) {
          // The FORM of the answer is wrong, not the bug: ask once more with the reason, then a person. Never the reporter.
          const problem = `${testFile} is a source file, and the branch adds no test to it — add the failing test there (or name the file it is in)`;
          const attempts = Number((issue.findings.reproAttempts as number | undefined) ?? 0) + 1;
          addFindings(issueId, 'reproAttempts', attempts);
          if (attempts >= 2) { await handOver(issueId, `the reproduction could not be accepted: ${problem}`); return; }
          logEvent(issueId, 'decision', `reproduction not accepted (${problem}) — asking once more`);
          await startStage(issueId, { review: [problem] });
          return;
        }
        lines = added.lines;
      }
      // The SERVER's own run: it must fail twice in a row before anything is fixed.
      const runs = [];
      for (let i = 0; i < 2; i++) runs.push(await sandbox().runCommand(issue.repoPath, command, 10 * 60_000));
      logEvent(issueId, 'check', `ran the reproduction twice: exit ${runs.map((x) => x.code).join(', ')}`, { command, outputs: runs.map((x) => x.output.slice(-1500)) });
      if (runs.some((x) => x.code === 0)) {
        await applyOutcome(issueId, 'not_reproduced', 'NeonCore ran the reproduction and it PASSED — the cartridge\'s claim was not confirmed', { tried: str(r.tried) || 'an automated test of the reported steps' });
        return;
      }
      updateIssue(issueId, { repro: { testFile, command, ...(suite ? { suite } : {}), ...(lines ? { lines } : {}) } });
      await applyOutcome(issueId, 'reproduced', `${testFile} fails twice, as reported`);
      return;
    }
    case 'fix': {
      if (!r.fixed) { await applyOutcome(issueId, 'too_complex', str(r.handOver) || 'the cartridge handed it over'); return; }
      // A bug that was already past reproduce when suites could be named: the fix may name it.
      if (str(r.suite, 500)) { updateIssue(issueId, { repro: { ...issue.repro, suite: str(r.suite, 500) } }); }
      const verdict = await verifyFix(getIssue(issueId)!, source);
      if (!verdict.ok) {
        const attempts = Number((issue.findings.fixAttempts as number | undefined) ?? 0) + 1;
        addFindings(issueId, 'fixAttempts', attempts);
        addFindings(issueId, 'fixProblems', verdict.problems);
        // Guardrail breaches are never retried; a failing run gets one more try within budget.
        if (verdict.guardrail || attempts >= 2) { await applyOutcome(issueId, 'too_complex', verdict.problems.join('; ')); return; }
        logEvent(issueId, 'decision', `fix not confirmed (${verdict.problems.join('; ')}) — asking once more`);
        await startStage(issueId, { review: verdict.problems });
        return;
      }
      addFindings(issueId, 'cause', str(r.cause));
      addFindings(issueId, 'summary', str(r.summary));
      await applyOutcome(issueId, 'fix_ready', 'reproduction green, suite green, guardrails passed');
      return;
    }
  }
}

/** The server's own check of a fix: repro green, full suite green, diff inside the guardrails. */
export async function verifyFix(issue: TriageIssue, source: TriageSource): Promise<{ ok: boolean; guardrail: boolean; problems: string[] }> {
  const sb = sandbox();
  const diff = await sb.diff(issue.repoPath, issue.baseBranch, untrackedBefore(issue));
  const guard = checkFix(diff, { protectedPaths: source.protectedPaths, maxFiles: source.limits.maxFiles, maxLines: source.limits.maxLines, reproTestFile: issue.repro.testFile, reproLines: issue.repro.lines });
  logEvent(issue.id, 'check', guard.ok ? `diff within the guardrails (${guard.files.length} files)` : `diff refused: ${guard.problems.join('; ')}`, { problems: guard.problems, files: guard.files.map((f) => f.path) });
  if (!guard.ok) return { ok: false, guardrail: true, problems: guard.problems };
  const repro = await sb.runCommand(issue.repoPath, issue.repro.command ?? '', 10 * 60_000);
  logEvent(issue.id, 'check', `reproduction after the fix: exit ${repro.code}`, { output: repro.output.slice(-1500) });
  if (repro.code !== 0) return { ok: false, guardrail: false, problems: ['NeonCore ran the reproduction test after the fix and it still FAILS'] };
  const suiteCommand = suiteOf(issue, source);
  const suite = await sb.runCommand(issue.repoPath, suiteCommand, 30 * 60_000);
  logEvent(issue.id, 'check', `full suite after the fix (${suiteCommand}): exit ${suite.code}`, { command: suiteCommand, output: suite.output.slice(-2000) });
  if (suite.code !== 0) return { ok: false, guardrail: false, problems: [`the full suite (${suiteCommand}) fails after the fix`] };
  return { ok: true, guardrail: false, problems: [] };
}

async function openPullRequest(issueId: string): Promise<void> {
  const issue = getIssue(issueId)!;
  const source = sourceOf(issue);
  const cause = String(issue.findings.cause ?? '');
  const summary = String(issue.findings.summary ?? '');
  const jiraUrl = issue.origin === 'jira' && source.jiraBaseUrl ? `${source.jiraBaseUrl}/browse/${issue.issueKey}` : '';
  const body = [
    `Fixes ${jiraUrl ? `[${issue.issueKey}](${jiraUrl})` : issue.issueKey}: ${issue.summary}`,
    '', '## Cause', cause, '', '## Change', summary,
    '', '## Test', `Reproduction: \`${issue.repro.testFile ?? ''}\` — failed twice before the fix, passes after (\`${issue.repro.command ?? ''}\`).`,
    `Full suite: \`${suiteOf(issue, source)}\` passes.`,
    '', '_Opened by NeonCore Bug Triage for human review. It is merged only when a person approves it — in NeonCore, or here._',
  ].join('\n');
  try {
    const off = await offItsBranch(issue);
    if (off) throw new Error(off);
    // A review round keeps its pull request: the new commit is pushed to the same branch.
    const url = await sandbox().openPr(issue.repoPath, { base: issue.baseBranch, branch: issue.branch, title: `${issue.issueKey}: ${issue.summary}`.slice(0, 200), body, ignore: untrackedBefore(issue), existing: issue.prUrl || undefined });
    updateIssue(issueId, { prUrl: url });
    addFindings(issueId, 'reviewComments', []);
    logEvent(issueId, 'pr', issue.prUrl ? `pushed the changes to ${url}` : `opened ${url}`, { url });
    if (issue.origin === 'jira' && !issue.prUrl) await jiraFactory(source).addRemoteLink(issue.issueKey, url, `Fix: ${url}`).catch((err) => logEvent(issueId, 'error', `could not link the PR in Jira: ${String(err)}`));
    await applyOutcome(issueId, 'awaiting_review', 'pull request opened', { cause, prUrl: url });
  } catch (err) {
    await handOver(issueId, `could not open the pull request: ${why(err)}`);
  }
}

// ── intake ────────────────────────────────────────────────────────────────────────────────

/** A Jira issue NeonCore has not seen → a new state machine, and its first comment. */
export async function intake(source: TriageSource, j: JiraIssue, origin: 'jira' | 'qa' | 'email' = 'jira', known: { repoPath?: string } = {}): Promise<TriageIssue | null> {
  if (findIssue(source.id, j.key)) return null;
  // Closed in Jira before NeonCore ever saw it: not ours to start on (a board clean-up updates hundreds).
  if (origin === 'jira' && j.done) return null;
  if (origin === 'jira' && source.issueTypes.length && !source.issueTypes.some((t) => t.toLowerCase() === j.issueType.toLowerCase())) return null;
  if (origin === 'jira' && source.projects.length && !source.projects.includes(j.projectKey)) return null;
  const issue = createIssue({
    sourceId: source.id, origin, issueKey: j.key, projectKey: j.projectKey, summary: j.summary,
    description: [j.description, j.environment ? `Environment: ${j.environment}` : '', j.attachments.length ? `Attachments: ${j.attachments.map((a) => a.filename).join(', ')}` : ''].filter(Boolean).join('\n\n'),
    reporterId: j.reporter.accountId, reporterName: j.reporter.displayName, jiraCreatedAt: j.created || null,
  });
  addFindings(issue.id, 'labels', (j.labels ?? []).map(String));
  // Mail names its project in the subject: the repository is known before triage starts.
  if (known.repoPath) updateIssue(issue.id, { repoPath: known.repoPath });
  logEvent(issue.id, 'stage', `intake: ${j.key} from ${origin === 'jira' ? source.name : origin === 'email' ? 'the mailbox' : 'the QA section'}`, { key: j.key, reporter: j.reporter.displayName }, { stage: 'intake' });
  await withLock(issue.id, () => applyOutcome(issue.id, 'queued', 'new bug'));
  return getIssue(issue.id);
}

/** The reporter answered our questions → triage again with what they said. */
async function resumeFromReporter(source: TriageSource, issue: TriageIssue): Promise<void> {
  if (issue.state !== 'waiting_reporter' || issue.origin !== 'jira') return;
  const comments = await jiraFactory(source).comments(issue.issueKey);
  const since = Date.parse(issue.questionsAt ?? issue.createdAt);
  const replies = comments.filter((c) => c.author.accountId === issue.reporterId && Date.parse(c.created) > since && c.author.accountId !== source.serviceAccountId);
  if (replies.length === 0) return;
  await withLock(issue.id, async () => {
    const fresh = getIssue(issue.id)!;
    if (fresh.state !== 'waiting_reporter') return;
    const text = replies.map((c) => `${c.author.displayName}: ${c.body}`).join('\n');
    addFindings(issue.id, 'reporterReplies', [String(fresh.findings.reporterReplies ?? ''), text].filter(Boolean).join('\n'));
    logEvent(issue.id, 'stage', 'the reporter answered — triaging again', { replies: replies.length });
    updateIssue(issue.id, { state: 'working', stage: 'triage' });
    await startStage(issue.id);
  });
}

/**
 * The reporter wrote again, somewhere other than Jira (a reply to NeonCore's mail). What they said
 * is kept on the bug either way; a bug that was waiting for them is triaged again with it.
 */
export async function reporterWrote(issueId: string, who: string, text: string): Promise<TriageIssue | null> {
  if (!getIssue(issueId)) return null;
  return withLock(issueId, async () => {
    const fresh = getIssue(issueId)!;
    addFindings(issueId, 'reporterReplies', [String(fresh.findings.reporterReplies ?? ''), `${who}: ${text}`].filter(Boolean).join('\n'));
    if (fresh.state !== 'waiting_reporter') {
      logEvent(issueId, 'message', 'the reporter wrote again — kept with the report', { who, text: text.slice(0, 2000) });
      return getIssue(issueId);
    }
    logEvent(issueId, 'stage', 'the reporter answered — triaging again', { replies: 1 });
    updateIssue(issueId, { state: 'working', stage: 'triage' });
    await startStage(issueId);
    return getIssue(issueId);
  });
}

/** One poll of a source: new bugs → intake; replies to our questions → resume; a repository label added → go on. */
export async function pollSource(sourceId: string): Promise<{ seen: number; new: number }> {
  const source = getSource(sourceId);
  if (!source) throw new TriageError('source not found', 404);
  if (!source.jiraBaseUrl) throw new TriageError('this source has no Jira site');
  if (getSettings().paused) return { seen: 0, new: 0 };
  const jira = jiraFactory(source);
  const startedAt = nowIso();
  let serviceAccountId = source.serviceAccountId;
  if (!serviceAccountId) serviceAccountId = (await jira.myself().catch(() => ({ accountId: '' }))).accountId;
  const minutes = source.lastPolledAt ? Math.min(7 * 24 * 60, Math.ceil((Date.now() - Date.parse(source.lastPolledAt)) / 60_000) + 2) : 7 * 24 * 60;
  const projects = source.projects.map((p) => `"${p}"`).join(', ');
  const types = source.issueTypes.map((t) => `"${t}"`).join(', ');
  const jql = [projects ? `project in (${projects})` : '', types ? `issuetype in (${types})` : '', `updated >= "-${minutes}m"`].filter(Boolean).join(' AND ') + ' ORDER BY created ASC';
  const found = await jira.search(jql);
  let created = 0;
  for (const j of found) {
    const known = findIssue(source.id, j.key);
    if (!known) { if (await intake(getSource(sourceId)!, j)) created++; continue; }
    await resumeWithRepo(known, (j.labels ?? []).map(String)).catch((err) => logEvent(known.id, 'error', `could not read labels: ${String(err)}`));
    await resumeFromReporter(source, getIssue(known.id)!).catch((err) => logEvent(known.id, 'error', `could not read replies: ${String(err)}`));
  }
  markPolled(sourceId, startedAt, serviceAccountId || undefined);
  return { seen: found.length, new: created };
}

/** Jira webhook signature: `X-Hub-Signature: sha256=<hex HMAC of the raw body>` with the source's secret. */
export function verifyWebhook(source: TriageSource, rawBody: Buffer, header: string | undefined): boolean {
  const secret = source.webhookSecretEnv ? process.env[source.webhookSecretEnv] ?? '' : '';
  if (!secret || !header) return false;
  const want = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const a = Buffer.from(want); const b = Buffer.from(header.trim());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** A verified webhook event: an issue created, a comment added, or an issue changed (its labels). */
export async function handleWebhook(sourceId: string, event: Record<string, any>): Promise<{ handled: string }> {
  const source = getSource(sourceId);
  if (!source) throw new TriageError('source not found', 404);
  if (getSettings().paused) return { handled: 'paused' };
  const key = String(event.issue?.key ?? '');
  if (!key) return { handled: 'ignored' };
  const jira = jiraFactory(source);
  const known = findIssue(source.id, key);
  if (event.webhookEvent === 'jira:issue_created' && !known) {
    const made = await intake(source, await jira.getIssue(key));
    return { handled: made ? 'intake' : 'ignored' };
  }
  if (event.webhookEvent === 'comment_created' && known) { await resumeFromReporter(source, known); return { handled: 'comment' }; }
  if (event.webhookEvent === 'jira:issue_updated' && known && known.state === 'handed_over') {
    const went = await resumeWithRepo(known, ((await jira.getIssue(key)).labels ?? []).map(String));
    return { handled: went ? 'label' : 'ignored' };
  }
  return { handled: 'ignored' };
}

// ── follow-up ─────────────────────────────────────────────────────────────────────────────

export const FOLLOW_UP_EVERY_MS = 2 * 60_000;

/** Watch one PR: approved → send a held message; changes requested → back to fix; merged by a person → fixed, branch deleted; in a tag → released. */
export async function followUp(issueId: string): Promise<void> {
  const issue = getIssue(issueId)!;
  if (issue.stage !== 'follow_up' || !issue.prUrl || !['waiting_review', 'fixed'].includes(issue.state)) return;
  const source = sourceOf(issue);
  updateIssue(issueId, { lastCheckedAt: nowIso() });
  const pr = await sandbox().prState(issue.repoPath || issue.worktreePath, issue.prUrl);
  if (issue.heldMessage && (pr.reviewDecision === 'APPROVED' || pr.state === 'MERGED')) {
    let d: MessageData = {}; try { d = JSON.parse(issue.heldMessage) as MessageData; } catch { /* keep empty */ }
    await sendMoment(source, getIssue(issueId)!, 'solution_found', d, { forceRelease: true });
  }
  if (pr.state === 'CLOSED') { await handOver(issueId, 'the pull request was closed without merging'); return; }
  if (pr.state === 'OPEN' && pr.reviewDecision === 'CHANGES_REQUESTED' && issue.state === 'waiting_review') {
    if (issue.reviewRounds >= source.limits.reviewRounds) { await handOver(issueId, `changes requested after ${issue.reviewRounds} review round(s) — over the limit`); return; }
    updateIssue(issueId, { reviewRounds: issue.reviewRounds + 1 });
    logEvent(issueId, 'pr', 'changes requested on the PR', { comments: pr.reviewComments });
    // Back to fix with the review: applyOutcome moves the stage; the fix request carries the comments.
    const t = TRANSITIONS.follow_up.changes_requested;
    updateIssue(issueId, { outcome: 'changes_requested', state: t.state, stage: 'fix' });
    logEvent(issueId, 'stage', '→ fix (review round)', {}, { stage: 'fix' });
    // Kept on the issue: the fix may have to wait for its folder before the request is written.
    addFindings(issueId, 'reviewComments', pr.reviewComments);
    await startStage(issueId);
    return;
  }
  if (pr.state === 'MERGED' && issue.state === 'waiting_review') {
    updateIssue(issueId, { prMergeCommit: pr.mergeCommit });
    await applyOutcome(issueId, 'merged', 'the pull request was merged by a person');
    await tidyBranch(issueId);
  }
  const now = getIssue(issueId)!;
  if (now.state === 'fixed' && (await sandbox().isReleased(now.repoPath || now.worktreePath, now.prMergeCommit))) {
    await applyOutcome(issueId, 'released', 'the merge is in a release tag');
  }
}

// ── people ────────────────────────────────────────────────────────────────────────────────

export async function retryIssue(issueId: string): Promise<TriageIssue> {
  const issue = getIssue(issueId);
  if (!issue) throw new TriageError('issue not found', 404);
  if (!['handed_over', 'error', 'queued', 'closed'].includes(issue.state)) throw new TriageError(`a ${issue.state} issue cannot be retried`, 409);
  return withLock(issueId, async () => {
    supersedeOpen(issueId);
    updateIssue(issueId, { state: 'working', outcome: '', dispatches: 0, agentMinutes: 0 });
    for (const tries of ['reproAttempts', 'fixAttempts']) if (issue.findings[tries]) addFindings(issueId, tries, 0);   // a retry is a fresh go
    logEvent(issueId, 'human', `retried at ${issue.stage}`);
    await startStage(issueId);
    return getIssue(issueId)!;
  });
}
export async function manualHandOver(issueId: string, reason: string): Promise<TriageIssue> {
  if (!getIssue(issueId)) throw new TriageError('issue not found', 404);
  return withLock(issueId, async () => { logEvent(issueId, 'human', 'a person took it over'); return handOver(issueId, reason || 'taken over by a person'); });
}
/**
 * A person closes the bug in NeonCore — fixed elsewhere, obsolete, not worth doing. From any state:
 * what was asked is dropped, the folder is given back (unfinished work stays on the bug's branch)
 * and nothing more happens. Its ticket is closed in Jira too (one move, no comment); an open pull
 * request is left as it is. Retry brings it back at the stage it was closed at — Jira is not reopened.
 */
export async function closeIssue(issueId: string, reason = ''): Promise<TriageIssue> {
  if (!getIssue(issueId)) throw new TriageError('issue not found', 404);
  return withLock(issueId, async () => {
    if (getIssue(issueId)!.state === 'closed') throw new TriageError('this issue is already closed', 409);
    supersedeOpen(issueId);
    const issue = updateIssue(issueId, { state: 'closed' });
    addFindings(issueId, 'folderWait', '');
    const source = getSource(issue.sourceId);
    const jira = source ? await closeInJira(source, issue) : '';
    logEvent(issueId, 'human', `closed by a person${reason.trim() ? `: ${reason.trim()}` : ''} at ${issue.stage}${jira ? ` · ${jira}` : ''}`);
    await releaseFolder(issueId);
    return getIssue(issueId)!;
  });
}
/** A person says a labelled issue IS a bug (a false "not a bug"): it goes on to the code check. */
export async function reopenIssue(issueId: string): Promise<TriageIssue> {
  const issue = getIssue(issueId);
  if (!issue) throw new TriageError('issue not found', 404);
  if (issue.state !== 'labelled') throw new TriageError('only a labelled issue (duplicate / not a bug / works as designed) can be reopened', 409);
  return withLock(issueId, async () => {
    updateIssue(issueId, { reopened: true, state: 'working', stage: 'code_check', outcome: '' });
    logEvent(issueId, 'human', 'reopened by a person — continuing to the code check');
    await startStage(issueId);
    return getIssue(issueId)!;
  });
}
/**
 * The owner approves the fix IN NEONCORE: the pull request is merged, the bug's branch is deleted
 * (here and on origin) and the base branch is brought up to date in the folder. A merge GitHub
 * refuses changes nothing — the fix stays waiting for review, with GitHub's reason.
 */
export async function approveIssue(issueId: string): Promise<TriageIssue> {
  if (!getIssue(issueId)) throw new TriageError('issue not found', 404);
  const ready = (i: TriageIssue) => i.stage === 'follow_up' && i.state === 'waiting_review' && !!i.prUrl;
  const refuse = () => new TriageError('only a fix waiting for review can be approved', 409);
  if (!ready(getIssue(issueId)!)) throw refuse();
  return withLock(issueId, async () => {
    const issue = getIssue(issueId)!;
    if (!ready(issue)) throw refuse();
    logEvent(issueId, 'human', 'approved in NeonCore — merging the pull request');
    let commit = '';
    try { commit = await sandbox().mergePr(issue.repoPath || issue.worktreePath, issue.prUrl); }
    catch (err) {
      const problem = `could not merge the pull request: ${why(err)}`;
      logEvent(issueId, 'error', problem);
      throw new TriageError(problem, 409);
    }
    updateIssue(issueId, { prMergeCommit: commit });
    if (issue.heldMessage) {
      let d: MessageData = {}; try { d = JSON.parse(issue.heldMessage) as MessageData; } catch { /* keep empty */ }
      await sendMoment(sourceOf(issue), getIssue(issueId)!, 'solution_found', d, { forceRelease: true }).catch((err) => logEvent(issueId, 'error', `could not comment (solution_found): ${String(err)}`));
    }
    await applyOutcome(issueId, 'merged', 'approved in NeonCore — the pull request was merged');
    await tidyBranch(issueId);
    return getIssue(issueId)!;
  });
}
/** The operator says the fix is live (no release tags in this repo). */
export async function markReleased(issueId: string): Promise<TriageIssue> {
  const issue = getIssue(issueId);
  if (!issue) throw new TriageError('issue not found', 404);
  if (issue.state !== 'fixed') throw new TriageError('only a merged fix can be marked released', 409);
  return withLock(issueId, async () => { logEvent(issueId, 'human', 'marked released by a person'); return applyOutcome(issueId, 'released', 'marked released by a person'); });
}

// ── QA link ───────────────────────────────────────────────────────────────────────────────

/** An Explorer finding from the QA section → a Jira bug (when the source may create issues) or straight into the pipeline. */
export async function fromQaFinding(findingId: string, sourceId: string): Promise<TriageIssue> {
  const source = getSource(sourceId);
  if (!source) throw new TriageError('source not found', 404);
  let f: Record<string, unknown> | undefined;
  try { f = db.prepare('SELECT * FROM qa_findings WHERE id = ?').get(findingId) as Record<string, unknown> | undefined; }
  catch { throw new TriageError('the QA section is not installed', 404); }
  if (!f) throw new TriageError('finding not found', 404);
  // Once: a finding already sent says where it went.
  let sent: { key?: string } | null = null;
  try { sent = f.triage ? JSON.parse(String(f.triage)) as { key?: string } : null; } catch { sent = null; }
  if (sent?.key) throw new TriageError(`this finding is already in triage as ${sent.key}`, 409);
  const record = (issue: TriageIssue): TriageIssue => {
    db.prepare('UPDATE qa_findings SET triage = ? WHERE id = ?').run(JSON.stringify({ issueId: issue.id, key: issue.issueKey, sourceId }), findingId);
    return issue;
  };
  let steps: string[] = []; try { steps = JSON.parse(String(f.steps ?? '[]')) as string[]; } catch { /* none */ }
  const summary = String(f.title ?? 'QA finding');
  const description = [String(f.detail ?? ''), f.page ? `Page: ${f.page}` : '', steps.length ? `Steps:\n${steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}` : '', `Found by the QA Explorer (severity ${f.severity ?? 'unknown'}).`].filter(Boolean).join('\n\n');
  const project = source.projects[0] ?? '';
  if (source.createIssues && source.jiraBaseUrl && project) {
    const jira = jiraFactory(source);
    const { key } = await jira.createIssue(project, summary, description);
    const made = await intake(source, await jira.getIssue(key));
    if (!made) throw new TriageError('the new Jira issue was not taken in (issue type or project filter)');
    return record(made);
  }
  const key = `QA-${String(findingId).replace(/[^0-9a-z]/gi, '').slice(0, 8).toUpperCase()}`;
  const made = await intake(source, {
    key, projectKey: project, summary, description, issueType: 'Bug', status: '', reporter: { accountId: '', displayName: 'QA Explorer' },
    labels: [], created: nowIso(), updated: nowIso(), environment: '', attachments: [], links: [],
  }, 'qa');
  if (!made) throw new TriageError('this finding is already in the pipeline', 409);
  return record(made);
}

// ── the sweep ─────────────────────────────────────────────────────────────────────────────

onTriageRequestFailed((req) => {
  void withLock(req.issueId, async () => {
    const issue = getIssue(req.issueId);
    if (!issue || issue.stage !== req.stage) return;
    logEvent(req.issueId, 'error', `the ${req.stage} request failed: ${req.error}`);
    await handOver(req.issueId, `the ${req.stage} request failed: ${req.error}`);
  });
});

let timer: NodeJS.Timeout | null = null;
let sweeping = false;

/** One pass: poll due sources, move requests on, start bugs whose folder became free, watch PRs. Skipped entirely while paused. */
export async function sweepTriage(now = Date.now()): Promise<void> {
  if (sweeping) return;
  sweeping = true;
  try {
    const budgetOf = (req: TriageRequest) => {
      const issue = getIssue(req.issueId); const source = issue ? getSource(issue.sourceId) : null;
      return Math.max(5, (source?.limits.minutesPerIssue ?? 90) - (issue?.agentMinutes ?? 0));
    };
    sweepTriageRequests(now, budgetOf);
    if (getSettings().paused) return;
    for (const s of listSources()) {
      if (!s.enabled || !s.jiraBaseUrl) continue;
      if (s.lastPolledAt && now - Date.parse(s.lastPolledAt) < s.pollSeconds * 1000) continue;
      await pollSource(s.id).catch((err) => console.warn(`[triage] poll of ${s.name} failed: ${err instanceof Error ? err.message : err}`));
    }
    for (const repo of new Set(waitingFor().map((i) => i.repoPath))) await startWaiting(repo);
    for (const i of listIssues()) {
      if (i.stage !== 'follow_up' || !['waiting_review', 'fixed'].includes(i.state)) continue;
      if (i.lastCheckedAt && now - Date.parse(i.lastCheckedAt) < FOLLOW_UP_EVERY_MS) continue;
      await withLock(i.id, () => followUp(i.id)).catch((err) => logEvent(i.id, 'error', `follow-up failed: ${String(err)}`));
    }
  } finally { sweeping = false; }
}

/** After a restart: an issue mid-stage with no open request and nothing running gets its stage started again. */
export async function resumeIssues(): Promise<void> {
  // A row from the worktree days (before 2026-12-17): its own folder and cartridge are gone. It
  // holds nothing, and a request still waiting for that cartridge is dropped — the loop below
  // asks again, in the repository. A bug with a pull request keeps its branch (it is the PR's).
  for (const i of listIssues()) {
    if (!i.worktreePath || i.worktreePath === i.repoPath || i.prUrl) continue;
    const req = openRequest(i.id);
    if (req && req.resolvePath === i.worktreePath) supersedeOpen(i.id);
    updateIssue(i.id, { worktreePath: '', branch: '', baseBranch: '' });
    logEvent(i.id, 'stage', `its worktree ${i.worktreePath} is no longer used — the bug is worked in ${i.repoPath || 'its repository'}, on a branch`);
  }
  for (const i of listIssues({ state: 'working' })) {
    if (openRequest(i.id)) continue;
    if (!(AGENT_STAGES as readonly string[]).includes(i.stage) && i.stage !== 'pull_request') continue;
    if (i.stage === 'pull_request' && i.prUrl) continue;
    await withLock(i.id, async () => { logEvent(i.id, 'stage', `resumed ${i.stage} after a restart`); await startStage(i.id); })
      .catch((err) => logEvent(i.id, 'error', `resume failed: ${String(err)}`));
  }
}

export function startTriageEngine(intervalMs = 15_000): void {
  if (timer) return;
  timer = setInterval(() => { void sweepTriage().catch((err) => console.error('[triage] sweep failed:', err)); }, intervalMs);
  timer.unref?.();
  void resumeIssues().catch((err) => console.error('[triage] resume failed:', err));
}

/** For a paused system: nothing is dispatched (dispatch.ts), nothing is polled (sweepTriage). */
export const isBlocked = dispatchBlocked;
export type { Stage };
