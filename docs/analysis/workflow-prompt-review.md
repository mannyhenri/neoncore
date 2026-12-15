# Workflow prompt review — what was cut, and what was not

The 22 standard templates (`server/src/lib/templates/`) and the role preambles
(`ROLE_PROMPTS` in `server/src/lib/workflow-executor-v2.ts`), reviewed for text that costs tokens
on every run without changing what an agent does. Enforced by
`server/test/workflow-prompt-lean.test.ts`, which iterates the seeded registry.

## Result

| | Before | After |
|---|---|---|
| Template text (prompts + notify messages, without the shared Completion Report step) | 128,578 chars | 110,693 chars (−14%) |
| Agent steps across all templates | 103 | 98 |
| Role preambles, all ten | 1,837 chars | 393 chars |

## Applied

1. **One report per run.** Every run already ends with the engine's Workflow Completion Report.
   Feature Validation's *Final Report* and Jira Tasks Validation's *Summary Report* are gone. Jira's
   Notify now carries the validate step's tally (`{{result}}`).
2. **Each question asked once.**
   - Product Strategy: "why now" and the riskiest assumption are asked in Context & Premise, the
     smallest version in Alternatives. *Dream State* is gone; its 3-year picture is in Action Plan.
     Dual Voice lost its three repeated topics and the "minimum 3 exchanges" rule. Strategy Review is
     a one-table scorecard.
   - CE Phase 4: *Security Sentinel* and *CSO / STRIDE Review* are one *Security Review* step.
   - Bug Investigation: *Reproduce the Bug* and *Root Cause Analysis* are one *Reproduce & Root
     Cause* step.
   - Architecture Review: the migration path is written only in the Implementation Roadmap.
   - CE Phase 7: CLAUDE.md is checked only in *Update CLAUDE.md*.
3. **Role preambles are one clause.** They contradicted their steps: "[PLAN MODE] create a plan"
   on the step that opens a PR, "up to 5 improvements" on scans asking for every finding, "write
   comprehensive tests" on steps writing a manual QA guide. *Open PR* now uses the backend role.
4. **Long loop prompts.** Epic: Two Repos *Work Repo A/B* 3,892 → 2,576 chars each side; CE
   Develop and Optimize's loop 6,273 → 4,060. Every phrase the loop engine reads survives
   (`TASKS:`, `[k] remaining`, `ALL … TASKS COMPLETE`, `SWITCHED to`, `WAITING ON`, …), checked by
   `template-tightening.test.ts` and the epic / CE template tests.
5. **Filler.** "do NOT advance" / "advance manually" (the engine already holds manual steps), lists
   of Claude tool names (meaningless to Codex), made-up parallel sub-agents and "Runs in parallel"
   descriptions (steps run in sequence), "You are running /x" openers (real skill commands such as
   `/ce-brainstorm` stay), pep lines ("The system is smarter").

## Applied later (2026-12-15) — the four held items, on the owner's answers

Enforced by `server/test/workflow-lean-gates.test.ts`.

- **No agent step only asks you something.** A decision choice can now skip what follows
  (`skip: 'next'` — the steps waiting on it; `skip: 'rest'` — the rest of the run, except the
  completion report). Reopening the decision puts them back.
  - Deep Research: *Create in Jira?* is a decision. *Skip Jira* skips the new *Create in Jira*
    agent step, so No runs no agent.
  - CE Phase 6: *Merge Gate* is a decision with no recommendation (a merge is always a person's
    call). *Not now* ends the run.
  - CE Phase 6: *All clear* at the Canary Decision skips *Recovery Action*. It runs only to roll
    back or hotfix.
- **Jira Tasks Validation moves a task that meets its requirements to "Done"** (the owner's
  answer). The descriptions no longer say "In QA".
- **Loop-back rules that changed nothing are gone.** Six gate rules sent a red suite back to the
  step the gate already retries, with the same feedback:
  - Bug Hunter, Feature Validation, Fast Lane, Resolve PR Conflicts, CE Phase 3 and Bug
    Investigation.
  - Their `maxCycles` stays: it is the server suite's retry budget.
  - The rules that loop further back stay (Confer, Epic: Task by Task, Epic: Two Repos).
- **One progress-doc format.** `progressDoc()` in `templates/kit.ts` is used by all three epic
  loops.
