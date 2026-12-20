/**
 * THE STAGES AND THE BOARD'S COLUMNS. The state machine has six working stages
 * (docs/plans/bug-triage.md); the board shows SIX COLUMNS that are not those stages (the owner,
 * 2026-12-17: "way too many columns … everything in between is overkill"):
 *
 *   Triage            received, being triaged, its code being checked
 *   Reproduce         a failing test is being written
 *   In progress       being fixed, or its pull request being opened
 *   Follow up         a person must act: handed over, an error, a label to confirm, a reporter to answer
 *   Ready to approve  its pull request is open — Approve & merge on the issue
 *   Fixed / released  merged, live, or closed by the owner
 *
 * Every issue is in exactly one column (`columnFor`). Both lists are registries: the tests iterate them.
 */
import type { TriageArtName } from './art';
import type { TriageIssue, TriageStage } from './types';

export const TRIAGE_STAGES = [
  { key: 'triage', label: 'Triage', art: 'stage-triage', hint: 'Received from Jira: complete? A duplicate? A bug at all?' },
  { key: 'code_check', label: 'Code check', art: 'stage-code-check', hint: 'Can the code do what the report says?' },
  { key: 'reproduce', label: 'Reproduce', art: 'stage-reproduce', hint: 'A failing test, failing twice in a row' },
  { key: 'fix', label: 'Fix', art: 'stage-fix', hint: 'The smallest change that turns it green' },
  { key: 'pull_request', label: 'Pull request', art: 'stage-pr', hint: 'Opened for review — merged only when you approve' },
  { key: 'follow_up', label: 'Follow-up', art: 'stage-follow-up', hint: 'Waiting for your approval — Approve & merge on the issue — then for the release' },
] as const satisfies readonly { key: Exclude<TriageStage, 'intake' | 'done'>; label: string; art: TriageArtName; hint: string }[];

export const TRIAGE_BOARD_COLUMNS = [
  { key: 'triage', label: 'Triage', art: 'stage-triage', hint: 'Received from Jira: complete? A duplicate? A bug at all? Can the code do what it says?' },
  { key: 'reproduce', label: 'Reproduce', art: 'stage-reproduce', hint: 'A failing test, failing twice in a row' },
  { key: 'in_progress', label: 'In progress', art: 'stage-fix', hint: 'Being fixed, then its pull request opened' },
  { key: 'follow_up', label: 'Follow up', art: 'stage-follow-up', hint: 'Needs a person: handed over, an error, a label to confirm, or a reporter to answer' },
  { key: 'ready_to_approve', label: 'Ready to approve', art: 'stage-pr', hint: 'The pull request is open — Approve & merge on the issue' },
  { key: 'resolved', label: 'Fixed / released', art: undefined, hint: 'Merged, live, or closed by you' },
] as const satisfies readonly { key: string; label: string; art: TriageArtName | undefined; hint: string }[];

export type TriageColumnKey = (typeof TRIAGE_BOARD_COLUMNS)[number]['key'];
export const TRIAGE_COLUMN_KEYS: readonly TriageColumnKey[] = TRIAGE_BOARD_COLUMNS.map((c) => c.key);

export const stageLabel = (stage: string) =>
  TRIAGE_STAGES.find((s) => s.key === stage)?.label ?? (stage === 'done' ? 'Done' : stage === 'intake' ? 'Intake' : stage.replace(/_/g, ' '));

/** The states in which nothing moves until a person does something. */
const NEEDS_A_PERSON = ['handed_over', 'error', 'labelled', 'waiting_reporter'];

/** The one column an issue sits in. */
export function columnFor(issue: Pick<TriageIssue, 'stage' | 'state'>): TriageColumnKey {
  if (issue.state === 'fixed' || issue.state === 'released' || issue.state === 'closed' || issue.stage === 'done') return 'resolved';
  if (issue.state === 'waiting_review') return 'ready_to_approve';
  if (NEEDS_A_PERSON.includes(issue.state)) return 'follow_up';
  if (issue.stage === 'reproduce') return 'reproduce';
  return issue.stage === 'fix' || issue.stage === 'pull_request' || issue.stage === 'follow_up' ? 'in_progress' : 'triage';
}

/** The words for a state, as a pill shows them. */
export const STATE_LABEL: Record<string, string> = {
  queued: 'Queued', working: 'Working', waiting_reporter: 'Waiting on reporter', waiting_review: 'Waiting for review',
  handed_over: 'Handed over', labelled: 'Labelled', fixed: 'Fixed', released: 'Released', paused: 'Paused', error: 'Error', closed: 'Closed',
};
