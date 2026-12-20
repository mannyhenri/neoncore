/**
 * WHERE A BUG STANDS, in three answers: its status, the next step, and whether the owner has to do
 * something. Read from the issue's stage and state; the reason it stopped is the trail's last
 * decision, error or refusal. The issue page shows this on top — the trail itself is history.
 */
import { stageLabel } from './stages';
import type { TriageEvent, TriageIssueDetail, TriageIssueState, TriageStage } from './types';

export interface Standing { status: string; next: string; needsYou: boolean; ask: string }

/** The states in which nothing moves until a person acts. */
export const NEEDS_YOU: readonly TriageIssueState[] = ['waiting_review', 'handed_over', 'labelled', 'paused', 'error'];

/** What NeonCore is doing at each stage, and what comes after it. */
const DOING: Record<TriageStage, { now: string; then: string }> = {
  intake: { now: 'Received from Jira', then: 'Triage: is the report complete, and is it a bug?' },
  triage: { now: 'Reading the report: is it complete, a duplicate, a bug at all?', then: 'Check the code can do what the report says' },
  code_check: { now: 'Checking the code can do what the report says', then: 'Reproduce it with a failing test' },
  reproduce: { now: 'Writing a test that fails the way the report says', then: 'Fix it' },
  fix: { now: 'Fixing it — the smallest change that turns the test green', then: 'Open the pull request for your approval' },
  pull_request: { now: 'Opening the pull request', then: 'Your approval' },
  follow_up: { now: 'Following the pull request', then: 'Your approval' },
  done: { now: 'Done', then: 'Nothing — it is finished' },
};

const words = (s: string) => s.replace(/_/g, ' ');

/** "fix: too_complex — the suite fails" → "too complex — the suite fails"; anything else as it is. */
function plain(title: string): string {
  const m = title.match(/^[a-z_]+: ([a-z_]+)( — .*)?$/s);
  return m ? `${words(m[1])}${m[2] ?? ''}` : title;
}

/** The opening of a long reason — the whole of it is in the history. */
const BRIEF = 200;
const brief = (s: string) => (s.length <= BRIEF ? s : `${s.slice(0, BRIEF).replace(/\s+\S*$/, '')} …`);

const last = (events: TriageEvent[], kinds: TriageEvent['kind'][], match?: RegExp) =>
  [...events].reverse().find((e) => kinds.includes(e.kind) && (!match || match.test(e.title)));

export function standingOf(issue: TriageIssueDetail): Standing {
  const at = stageLabel(issue.stage);
  const why = last(issue.events, ['decision', 'error', 'guardrail']);
  const reason = why ? brief(plain(why.title)) : '';
  const quiet = (status: string, next: string): Standing => ({ status, next, needsYou: false, ask: '' });
  const you = (status: string, next: string, ask: string): Standing => ({ status, next, needsYou: true, ask });

  switch (issue.state) {
    case 'working': return quiet(`In progress · ${at}. ${DOING[issue.stage].now}.`, DOING[issue.stage].then);
    case 'queued': {
      const wait = last(issue.events, ['stage'], /^waiting for /)?.title.replace(/^waiting for [^:]*: /, '') ?? '';
      if (wait && !/is being worked on there/.test(wait)) {
        return you(`Waiting · ${at}. The repository folder is not free: ${wait}.`, 'Starts by itself once the folder is on its base branch with nothing uncommitted',
          `Free the folder (${wait}) — it then starts by itself.`);
      }
      return quiet(`Waiting its turn · ${at}${wait ? `. ${wait[0].toUpperCase()}${wait.slice(1)}` : ''}.`, `Starts by itself: ${DOING[issue.stage].now[0].toLowerCase()}${DOING[issue.stage].now.slice(1)}`);
    }
    case 'waiting_reporter': return quiet('Waiting on the reporter — they were asked for more information in Jira.', 'Resumes by itself when they answer');
    case 'waiting_review':
      return issue.prUrl
        ? you('Fixed — the pull request is open and waiting for you.', 'Merge the pull request and delete the branch', 'Review the pull request, then Approve & merge.')
        : you('Fixed, but no pull request is recorded.', 'Open the pull request again', 'Press Retry to open the pull request.');
    case 'handed_over':
      return you(`Stopped at ${at}${reason ? `: ${reason}` : '.'}`.replace(/([^….])$/, '$1.'), 'Nothing happens until you decide',
        'Decide: take it over yourself, or press Retry to let NeonCore try again.');
    case 'labelled':
      return you(`Labelled${issue.outcome ? ` ${words(issue.outcome)}` : ''} — NeonCore never closes a report itself.`, 'A person confirms the label in Jira',
        'Confirm it in Jira, or press Reopen if the label is wrong.');
    case 'fixed': return quiet('Fixed — the pull request is merged and the branch deleted.', 'The reporter is told when it is released');
    case 'released': return quiet('Released — the fix is live and the reporter was told.', 'Nothing — it is finished');
    case 'closed': {
      const jira = last(issue.events, ['decision'], /^closed by a person/)?.title.match(/Jira: [^{}_]*/)?.[0].trim() ?? '';
      return quiet(`Closed by a person · ${at}. NeonCore has stopped working on it.${jira ? ` ${jira}.` : ''}`, 'Nothing — press Retry if it should be worked on after all');
    }
    case 'paused': return you(`Paused at ${at}.`, 'Nothing happens while triage is paused', 'Switch triage back on (the pause switch at the top) to continue.');
    case 'error': return you(`Error at ${at}${reason ? `: ${reason}` : '.'}`.replace(/([^….])$/, '$1.'), 'Nothing happens until it is retried', 'Press Retry — or Hand over if it keeps failing.');
    default: return quiet(`${words(String(issue.state))} · ${at}.`, DOING[issue.stage]?.then ?? 'Nothing');
  }
}
