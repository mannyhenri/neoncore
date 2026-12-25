/**
 * THE RETIRED TEMPLATES, for the tests that still need them (Workflows that fit the map).
 *
 * Eight standard templates were retired: the goal-to-delivery flow does not use them, and every boot
 * deletes them (RETIRED_TEMPLATE_NAMES, TEMPLATE_ANSWERS in src/lib/templates/index.ts). The ENGINE
 * they exercised stays — task-list loops, coverage checks, data-counted loops, two-repo joins, the
 * progress document — and a person can still build a template of their own that uses it. The tests
 * of that engine drove these templates, so this helper seeds them, as they were, into a test's own
 * database. Nothing here ever reaches a real one.
 *
 *   import { seedRetiredTemplates } from './helpers/retired-templates.ts';
 *   seedRetiredTemplates();   // after the boot seed, before reading a template by name
 */
import { randomUUID } from 'crypto';
import db from '../../src/db.ts';
import { seedKit } from '../../src/lib/templates/index.ts';
import { progressDoc } from '../../src/lib/templates/kit.ts';

export const RETIRED_FIXTURE_NAMES = [
  'QA Testing Guide', 'Jira Tasks Validation', 'Product Strategy Session', 'CE: Phase 5 — QA', 'CE: Phase 6 — Ship',
  'Epic: Task by Task', 'CE Develop and Optimize', 'Epic: Two Repos',
] as const;

/** Seed the eight retired templates into this test's database (once; a second call is a no-op). */
export function seedRetiredTemplates(): void {
  const have = db.prepare("SELECT 1 FROM workflows WHERE name = 'Epic: Task by Task' AND template_id IS NULL").get();
  if (have) return;
  const { now, stableId, insertWorkflow, step, cc, gate } = seedKit(db);
  void progressDoc; void randomUUID; void gate;
  // ── 0d. QA Testing Guide ──────────────────────────────────────────────────
  //
  // The gap: Super QA and CE Phase 5 both produce a REPORT OF ONE RUN — findings, a health
  // score, bugs found. Neither produces a GUIDE: the reusable document that tells the next
  // person (or the next agent) how to test this thing. Searched all templates for user guides,
  // test plans, runbooks — zero. So every QA run rediscovers the flows from scratch.
  {
    const wfId = stableId('QA Testing Guide');
    const s1 = randomUUID(), s2 = randomUUID(), s3 = randomUUID(), s4 = randomUUID(),
          s5 = randomUUID(), s6 = randomUUID();
    insertWorkflow.run(wfId, 'QA Testing Guide',
      'Produces a REUSABLE testing guide for this product — every flow, its steps, its expected result and how it fails — not a report of one QA run. Writes docs/qa/testing-guide.md. Re-run it to refresh the guide as the product changes.', now);

    step(wfId, s1, 'Map What Can Be Tested', 'Enumerate every user-facing flow from the code, not from memory.', 300, 50, 'claude-code',
      { ...cc('tester'), prompt: 'Enumerate EVERY testable user-facing flow in this product, derived from the CODE — routes, screens, commands, jobs — not from what you remember about it.\n\n1. Find the entry points: HTTP routes, UI screens/views, CLI commands, scheduled jobs, webhooks.\n2. For each, identify the user-visible flow it belongs to. A flow is something a person does end to end ("launch a workflow", "approve a permission"), not a function call.\n3. Group flows by area, and mark each CRITICAL / IMPORTANT / MINOR — critical means the product is broken without it.\n4. Note which flows have automated coverage already (find the tests) and which have none.\n\nSTATE THE COUNT: "N flows across M areas — X critical, Y already covered by automated tests."\n\nThis enumeration is the spine of the guide. A flow missed here is a flow nobody tests.' }, []);

    step(wfId, s2, 'Write the Steps for Each Flow', 'Concrete, followable steps — no "verify it works".', 300, 225, 'claude-code',
      { ...cc('tester'), prompt: 'For EVERY flow enumerated above — iterate the list, skip none — write the actual test procedure.\n\nEach flow gets:\n- **Preconditions** — what must be true first (logged in? data seeded? a cartridge running?). Name them concretely.\n- **Steps** — numbered, each a single action a person can perform without interpretation. "Click Run Workflow" not "start the workflow".\n- **Expected result** — what you should SEE. A specific string, state or screen, not "it works".\n- **How it fails** — the realistic failure modes and what each looks like. This is the part that turns a script into a guide: it tells the tester what they are looking at when it goes wrong.\n\nWrite it so someone who has never used this product can follow it. Where a step needs a value (a URL, an id, a file), say where to get that value.\n\nIf a flow cannot be tested manually, say so and say why — that is a finding, not an omission.' }, [s1]);

    step(wfId, s3, 'Edge Cases and Data Setup', 'The cases that break in production, and how to create them.', 300, 400, 'claude-code',
      { ...cc('tester'), prompt: 'A guide that only covers the happy path is a demo script. For each CRITICAL flow above, add the cases that actually break:\n\n- **Empty / first-run state** — nothing created yet. The most common broken screen in any product.\n- **Boundary** — one item, many items, maximum length, zero, negative.\n- **Failure injection** — the network is down, the dependency is offline, the file is missing, permission denied. Say HOW to create each condition in this product specifically.\n- **Concurrency** — two of something at once, where that is possible here.\n- **Interrupted** — the user closes the tab / the process dies mid-operation.\n\nThen write a **Test Data** section: exactly how to get the system into each state needed above — commands, fixtures, SQL, UI steps. A guide whose setup is "have some data" is a guide nobody can follow.' }, [s2]);

    step(wfId, s4, 'Write the Guide', 'One document, on disk, for a human or an agent to follow.', 300, 575, 'claude-code',
      { ...cc('planner'), prompt: 'Assemble everything above into ONE document and WRITE it to `docs/qa/testing-guide.md`. Read the existing file first if it is there and PRESERVE any hand-written notes, marking what you changed.\n\n```\n# QA Testing Guide — [Product]\n\nLast generated: [date] · [N] flows · [X] critical\n\n## How to use this guide\n[how to run a pass: full sweep vs critical-only, roughly how long each takes]\n\n## Environment and Test Data\n[how to get a working environment, and how to create each state the flows need]\n\n## Critical Flows\n### [Flow name]\n**Preconditions** · **Steps** (numbered) · **Expected** · **How it fails**\n\n## Important Flows\n## Minor Flows\n\n## Edge Cases by Flow\n\n## Known Gaps\n[flows with no automated coverage, and anything that cannot be tested manually and why]\n\n## Regression Checklist\n[the short list — the N things to check before any release. Critical flows only.]\n```\n\nEvery flow from step 1 appears, or is listed under Known Gaps with a reason. State the count at the end.' }, [s3]);

    step(wfId, s5, 'Check It Is Followable', 'A guide nobody can follow is a document, not a guide.', 300, 750, 'quality-gate',
      { ...gate('standard'), includeDepOutput: true, criteria: 'Read docs/qa/testing-guide.md as if you had never seen this product. PASS only if: every critical flow has numbered steps with a CONCRETE expected result (not "verify it works"); every precondition says how to reach it; the Test Data section is specific enough to act on; and the flow count in the document matches the count enumerated in step 1. Name the first flow that fails any of these and quote it.', maxRetries: 1 }, [s4]);

    step(wfId, s6, 'Notify', 'The testing guide is written.', 300, 925, 'connector',
      { connectorType: 'system-notify', title: 'QA Testing Guide — Ready', message: 'docs/qa/testing-guide.md has been written or refreshed.' }, [s5]);
  }


  // ── 8. Jira Tasks Validation ──────────────────────────────────────────────
  {
    const wfId = stableId('Jira Tasks Validation');
    const s1 = randomUUID(), s2 = randomUUID(), s3 = randomUUID();
    insertWorkflow.run(wfId, 'Jira Tasks Validation',
      'Enter the Jira epic name or key in the launch prompt — each task in the epic is checked against the codebase and moved to Done if it meets its requirements, back to To Do if not.', now);

    // Step 1: Fetch all tasks and save to file — output only path + count, not the full dump
    step(wfId, s1, 'Fetch & Save Tasks',
      'Query Jira for every task in the epic, save full details to a local MD file, and output only the file path and task count.',
      300, 80, 'claude-code',
      {
        ...cc('researcher'), workflowContext: true,
        prompt: 'The Jira epic to validate is specified above.\n\n**Write task details to a file, not to this conversation — the next step reads from disk. Process tasks one at a time.**\n\n1. DISCOVER JIRA CLI — Try `jira --version`, `jira-cli --version`, or look for jira scripts in package.json / Makefile. Identify the exact command syntax for this project.\n\n2. FIND PROJECT ROOT — Run `git rev-parse --show-toplevel` to get the absolute project root path.\n\n3. DERIVE SLUG — Convert the epic name to kebab-case (e.g. "Document Generation" → "document-generation").\n\n4. CREATE OUTPUT FILE — Create the directory and initialize the file with a header only:\n   Path: `{project-root}/.neoncore/jira-validation/{epic-slug}-tasks.md`\n   Header:\n   ```\n   # Jira Tasks — [Epic Name]\n   Fetched: [today\'s date]\n   ---\n   ```\n\n5. COLLECT ALL LEAF TASKS (recursive, any depth):\n   Start with the specified epic key. Use a queue/stack approach:\n   a. Fetch the direct children of the current item (use the Jira CLI to list child issues or search by parent/epic-link).\n   b. For each child: if it is itself an epic or has its own children (sub-epic), add it to the queue to recurse into — do NOT add it as a task.\n   c. If it is a leaf task (story, task, subtask, bug — no children of its own), add it to the task list.\n   d. Continue until the queue is empty. You now have all leaf-level tasks from the entire hierarchy.\n   Do not include parent epics in the task list — only leaf issues.\n   Order the final list by creation date.\n   Note the total count.\n\n6. ITERATE THROUGH EACH LEAF KEY — For every issue key, one at a time:\n   a. Fetch the full details for that single issue: title, current status, created date, description, acceptance criteria, technical notes.\n   b. IMMEDIATELY APPEND to the tasks file in this format:\n      ```\n      ## [ISSUE-KEY] — [Title]\n      **Status:** [current status] | **Created:** [date]\n      **Requirements:**\n      [full description and acceptance criteria]\n      ---\n      ```\n   c. Fetch one, write one, move on.\n\n7. OUTPUT ONLY these two lines when done:\n   ```\n   Tasks file: {absolute path to the saved file}\n   Total tasks: N\n   ```',
      }, []);

    // Step 2: Read tasks from file, validate each, append results to a second file incrementally
    step(wfId, s2, 'Validate & Save Results',
      'Read the saved tasks file, validate each task against the codebase one by one, append results to a results file as it goes, and move it to "Done" in Jira when it meets its requirements, to "To Do" when not.',
      300, 310, 'claude-code',
      {
        ...cc('reviewer'),
        prompt: 'The previous step saved the Jira tasks to a file; read them from disk, not from this conversation.\n\n1. READ THE TASKS FILE — the "Tasks file:" path in the previous step\'s output.\n\n2. READ THE EPIC SLUG — Derive it from the tasks filename (e.g. `document-generation-tasks.md` → slug is `document-generation`).\n\n3. PREPARE RESULTS FILE (MERGE MODE) — The results file path is:\n   `{same directory}/{epic-slug}-results.md`\n   Check if it already exists:\n   - **If it does NOT exist**: create it with this header:\n     ```\n     # Jira Validation Results — [Epic Name]\n     Validated: [today\'s date]\n     ---\n     ```\n   - **If it DOES exist**: read it and extract every ISSUE-KEY that already has a `VERDICT:` line. These tasks are already validated — skip them in this run. Then append a re-run separator:\n     ```\n     --- Re-run: [today\'s date] ---\n     ```\n   Do not delete or overwrite existing results — only append new ones.\n\n4. FOR EACH TASK in the tasks file (in order) that has NOT already been validated:\n\n   a. READ its requirements from the tasks file.\n\n   b. INVESTIGATE the codebase for the relevant implementation. Check:\n      - Is the feature/fix implemented?\n      - Do all details match the requirements exactly?\n      - Are edge cases and error states handled as specified?\n      - Are tests present if required?\n\n   c. DECIDE and ACT:\n      - **MEETS ALL REQUIREMENTS** → run the Jira CLI transition to move it to "Done"\n      - **DOES NOT FULLY MEET** → run the Jira CLI transition to move it to "To Do"\n\n   d. IMMEDIATELY APPEND this result to the results file (do not wait until all tasks are done):\n      ```\n      ## [ISSUE-KEY] — [Title]\n      VERDICT: ✅ Done | ❌ To Do\n      REASON: [1-2 sentences on what was found or what is specifically missing]\n      ---\n      ```\n\n5. After all tasks are processed, OUTPUT ONLY:\n   ```\n   Results file: {absolute path to results file}\n   ✅ Marked Done: N\n   ❌ Marked To Do: N\n   ⏭️ Skipped (already validated): N\n   ```\n\nDo not output individual task verdicts to the conversation — they are saved in the results file.',
      }, [s1]);

    // Step 3: Notify, carrying the validate step's tally ({{result}} is its output). No summary
    // step of its own: the engine's Workflow Completion Report ends every run.
    step(wfId, s3, 'Notify',
      'System notification: Jira Tasks Validation workflow complete, with the task tally.',
      300, 540, 'connector',
      { connectorType: 'system-notify', title: 'Jira Validation — Done', message: '{{workflowName}} finished.\n{{result}}' },
      [s2]);
  }

  // ── 10. Product Strategy Session ─────────────────────────────────────────
  {
    const wfId = stableId('Product Strategy Session');
    const s1 = randomUUID(), s2 = randomUUID(), s4 = randomUUID(), s5 = randomUUID(), s6 = randomUUID(), s7 = randomUUID(), s8 = randomUUID(), s9 = randomUUID();
    insertWorkflow.run(wfId, 'Product Strategy Session',
      'Set the workflow description to the product/feature being reviewed. Premise challenge → alternatives → dual-voice analysis (CEO vs PM) → 10-dimension scorecard → action plan with a 3-year picture → capture learnings.', now);

    // Each question is asked ONCE: "why now" and the riskiest assumption in Context & Premise,
    // the smallest version in Alternatives. "Dream State" re-asked all three and is folded into
    // the Action Plan's 3-year picture.
    step(wfId, s1, 'Context & Premise',
      'Understand what is being built and challenge the core premise. Surface hidden assumptions before the team gets attached.',
      300, 80, 'claude-code',
      {
        ...cc('researcher'), workflowContext: true,
        prompt: 'The product or feature to review is described above. Understand it, then challenge its premise.\n\n**1 — UNDERSTAND.** Read the description (and the local codebase, if relevant). Identify what is being built or changed, who the target user is and what problem they have, and what success looks like to them.\n\n**2 — CHALLENGE.**\n1. Why does this need solving NOW? What changes if we wait 6 months?\n2. Is the proposed solution the most direct path to the user\'s underlying need, or a proxy?\n3. Which assumptions about user behavior are baked in? Are they validated?\n4. What is the riskiest assumption — the one that would invalidate the whole approach?\n5. Could something 10x simpler that already exists solve it?\n\n**OUTPUT**\n```\n## Subject\n[1-2 sentences: what this is]\n\n## Core Premise\n[The fundamental bet]\n\n## Premise Challenges\n| Assumption | Why It Could Be Wrong | Risk Level |\n|------------|----------------------|------------|\n[3-5 rows]\n\n## Riskiest Assumption\n[The one that, if wrong, kills the idea — and why]\n```',
      }, []);

    step(wfId, s2, 'Alternatives Analysis',
      'Explore all competing approaches — including doing nothing, buying vs building, and radically different framings.',
      300, 255, 'claude-code',
      {
        ...cc('architect'),
        prompt: 'Using the context and premise above, map the solution space with genuinely different approaches, not variations of one idea:\n\n1. **Do Nothing** — can users work around it? What does inaction cost?\n2. **Buy / Integrate** — does an existing product, library or API solve 80% of it? At what cost, and what do we lose?\n3. **Narrow Scope** — the smallest possible version that still delivers meaningful value. What are we overbuilding?\n4. **Reframe** — ask "what is the user\'s deeper need?" instead of "how do we build X?". What different solution appears?\n5. **The Original Proposal** — with the same rigor as the others.\n\n**OUTPUT**\n```\n## Solution Alternatives\n\n| Alternative | Core Idea | Biggest Advantage | Biggest Risk | Effort |\n|-------------|-----------|-------------------|--------------|--------|\n[one row per alternative]\n\n## Head-to-Head\n[The 2 most interesting alternatives and their key trade-off, in 2-3 sentences]\n\n## Recommendation\n[Which looks strongest and why — be direct]\n```',
      }, [s1]);

    step(wfId, s4, 'Dual Voice Analysis',
      'CEO lens vs PM lens — two distinct perspectives debate the product in a structured dialogue.',
      300, 430, 'claude-code',
      {
        ...cc('planner'),
        prompt: 'Run a debate between two opinionated voices on the recommended approach. Premise, risk and scope are settled above — do not re-argue them.\n\n**CEO** — business model, market size, competitive moat, defensibility, burn, investor narrative.\n**PM** — pain intensity, behavior change required, retention loops, what users asked for vs need, shipping velocity.\n\nEach voice responds to the other.\n\n**Topics:**\n1. What does success look like in 6 months?\n2. Where should the moat come from — and is it real?\n\n**OUTPUT**\n```\n## Dual Voice Analysis\n\n### 1. [topic]\n**CEO:** [position]\n**PM:** [pushback]\n**CEO:** [rebuttal]\n**PM:** [synthesis or escalation]\n\n[repeat per topic]\n\n### Resolution\n[Where they agree, where they still disagree, and the open question only data can answer.]\n```',
      }, [s2]);

    step(wfId, s5, 'Strategy Review',
      '10-dimension scorecard: market fit, technical feasibility, UX, competition, risk, timing, monetization, team, metrics, and moat.',
      300, 605, 'claude-code',
      {
        ...cc('reviewer'),
        prompt: 'Score the product strategy on 10 dimensions in ONE table, using the analysis above. Be direct — weaknesses as clearly as strengths.\n\nDimensions: Market Fit, Technical Feasibility, User Experience, Competitive Position, Risk Profile, Timing, Monetization, Team Readiness, Success Metrics, Moat & Defensibility.\n\n```\n## Product Strategy Review: [Name]\n\n| Dimension | Score (1-10) | Assessment (1-2 sentences) | Key action |\n|-----------|--------------|----------------------------|------------|\n[one row per dimension]\n\n## Overall Score: [average]/10\n## Verdict: [GO / GO WITH CHANGES / NO-GO]\n## Top 3 Priorities Before Moving Forward:\n1. [Highest-leverage action]\n2. [Second priority]\n3. [Third priority]\n```',
      }, [s4]);

    step(wfId, s6, 'Action Plan',
      'Concrete next steps with clear owners, deadlines, and success criteria. Requires human review before accepting.',
      300, 780, 'claude-code',
      {
        ...cc('planner'),
        prompt: 'Compile an opinionated action plan from the analysis above. Pick the best path and commit to it.\n\n```\n## Action Plan: [Name]\n\n### Strategic Decision\n[GO / NO-GO / CHANGE, and one paragraph on why]\n\n### 3-Year Picture\n[If this succeeds: the user\'s day and the product, in present tense, 3-5 sentences]\n\n### Immediate Actions (next 2 weeks)\n| Priority | Action | Owner | Done When |\n|----------|--------|-------|----------|\n\n### Phase 1 (first 6 weeks)\n| Week | Milestone | Success Criteria |\n|------|-----------|------------------|\n\n### Key Decisions Still Open\n| Decision | Who Decides | Deadline | Impact If Wrong |\n|----------|-------------|----------|-----------------|\n\n### What We Are NOT Building\n[Out of scope]\n\n### North Star Metric\n[The one number that says in 6 months whether this worked]\n```',
      }, [s5], false);

    step(wfId, s7, 'Capture Learnings',
      'Save the key strategy insights to project learnings for future workflow context.',
      300, 955, 'connector',
      { connectorType: 'capture-learnings', includeDepOutput: true }, [s6]);

    step(wfId, s8, 'Save to Project',
      'Write the full strategy session output as a Markdown file in the linked project repo.',
      300, 1130, 'connector',
      { connectorType: 'save-to-project' }, [s7]);

    step(wfId, s9, 'Notify',
      'System notification: Product Strategy Session complete.',
      300, 1305, 'connector',
      { connectorType: 'system-notify', title: 'Product Strategy Session — Done', message: '{{workflowName}} complete. Review the action plan in NeonCore.' }, [s8]);
  }


  // ── CE Phase 5 — QA ───────────────────────────────────────────────────
  {
    const wfId = stableId('CE: Phase 5 — QA');
    const s1 = randomUUID(), s2 = randomUUID(), s3 = randomUUID(), s4 = randomUUID(), s5 = randomUUID();
    insertWorkflow.run(wfId, 'CE: Phase 5 — QA',
      'Real-browser QA on staging. Walk every user flow, fix bugs with atomic commits, write regression tests. Enter [slug] and [staging URL] in launch context.', now);

    step(wfId, s1, 'QA Browser Run',
      'Run /qa [staging URL]: real Chromium, walk all flows from the plan, fix each bug atomically, write regression tests.',
      300, 80, 'claude-code',
      { ...cc('tester'), workflowContext: true, prompt: 'The feature slug and staging URL are in workflow context above.\n\nRun /qa on the staging URL:\n1. Launch a real browser and navigate to the staging environment.\n2. Read docs/[slug]/plan.md — identify every user flow defined there.\n3. Walk through EVERY flow systematically:\n   - Happy path\n   - Each edge case from the plan\n   - Error states (invalid input, network failure, empty state)\n4. For each bug found:\n   a. Document: what you did → what happened → what was expected\n   b. Fix it with one atomic commit: "fix: [slug] QA — [description]"\n   c. Write a regression test that would have caught it\n   d. Re-verify the fix in the browser before moving on\n5. Continue until all flows pass.\n\nOutput:\n```\n## QA Run — [feature name]\n\n### Flows Tested\n[list each flow with ✅ PASS or 🐛 BUG FOUND + FIXED]\n\n### Bugs Found and Fixed\n[bug description | commit | regression test written]\n\n### Flows Failing (if any)\n[description + what was tried]\n\nSTATUS: [ALL FLOWS PASSING] | [N FLOWS FAILING]\n```' }, []);

    step(wfId, s2, 'CE Three Questions',
      'Ask the 3 CE implementation quality questions. Answers expose hidden uncertainty before shipping.',
      300, 255, 'claude-code',
      { ...cc('reviewer'), prompt: 'Answer these 3 CE quality questions about this implementation honestly:\n\n**Q1 — HARDEST DECISION**: What was the hardest technical decision made in this implementation? Why was it hard? What was the alternative?\n\n**Q2 — REJECTED ALTERNATIVES**: What other approaches were considered and rejected? For each: what was it, why was it rejected, and could rejecting it turn out to be wrong?\n\n**Q3 — LEAST CONFIDENT**: What part of this implementation are you least confident about? What could go wrong with it in production that you have not fully accounted for?\n\nBe honest. The goal is to surface real uncertainty, not to look good.\n\nAppend answers to todos/[slug]/qa-report.md.' }, [s1]);

    step(wfId, s3, 'Investigate Uncertainties',
      'Run /investigate on anything flagged as uncertain. Iron Law: no fixes without root cause first. Escalate after 3 failed attempts.',
      300, 430, 'claude-code',
      { ...cc('reviewer'), prompt: 'Read the CE Three Questions output above. For each item flagged as uncertain:\n\nRun /investigate — Iron Law: never fix before understanding root cause.\n\nFor each uncertain item:\n1. Form a hypothesis: "I think X because Y"\n2. Test the hypothesis: read the relevant code, add a debug log, check the failing test\n3. If hypothesis is wrong: form a new one. Max 3 attempts per item.\n4. If confirmed: document the root cause and either fix it or escalate.\n\nEscalation rule: if after 3 attempts you cannot determine root cause → write to todos/[slug]/escalations.md and mark for human review. Do NOT attempt a fix.\n\nOutput:\n```\n## Investigation Results\n\n### [Uncertainty 1]\nHypothesis: [what you thought]\nFindings: [what you found]\nOutcome: [RESOLVED: fix applied] | [ESCALATED: see todos/[slug]/escalations.md]\n```' }, [s2]);

    step(wfId, s4, 'QA Report',
      'Write final todos/[slug]/qa-report.md. Pauses for human review if any flows are failing or escalations exist.',
      300, 605, 'claude-code',
      { ...cc('planner'), prompt: 'Compile the final QA report.\n\nWRITE todos/[slug]/qa-report.md:\n- ## QA Summary\n- ## Flows Tested (count + list with pass/fail)\n- ## Bugs Found and Fixed (count + descriptions + commits)\n- ## Regression Tests Added (count + file locations)\n- ## CE Three Questions Answers\n- ## Escalations (if any — link to todos/[slug]/escalations.md)\n- ## Status: ALL PASSING | N FAILING\n\nOutput gate summary:\n```\n## Phase 5 — QA REPORT\n\nFlows tested: [count]\nBugs found and fixed: [count]\nRegression tests added: [count]\nEscalations: [count — or "None"]\n\nSTATUS: [ALL FLOWS PASSING — advance to Phase 6] | [ESCALATIONS EXIST — human decision required]\n```', }, [s3], false);

    step(wfId, s5, 'Phase 5 Complete',
      'Phase 5 — QA complete. All flows passing.',
      300, 780, 'connector',
      { connectorType: 'system-notify', title: 'CE Phase 5 — QA Done', message: 'QA passed. Review qa-report then advance to Phase 6 — Ship.' }, [s4]);
  }

  // ── CE Phase 6 — Ship ─────────────────────────────────────────────────
  {
    const wfId = stableId('CE: Phase 6 — Ship');
    const s1 = randomUUID(), s2 = randomUUID(), s3 = randomUUID(), s4 = randomUUID(), s4b = randomUUID(), s4c = randomUUID(), s5 = randomUUID();
    insertWorkflow.run(wfId, 'CE: Phase 6 — Ship',
      'Document release → human merge approval → land & deploy → 10-min canary → decision checkpoint (all clear / rollback / hotfix).', now);

    step(wfId, s1, 'Document Release',
      'Run /document-release: cross-reference the diff against all docs, update stale content, flag gaps.',
      300, 80, 'claude-code',
      { ...cc('planner'), workflowContext: true, prompt: 'Run /document-release for the [slug] feature.\n\n1. Read the full diff: git diff main...HEAD\n2. Read every documentation file in the project: README.md, ARCHITECTURE.md, CONTRIBUTING.md, CLAUDE.md, any docs/ files.\n3. For each doc file: does the diff change anything this document describes? If yes, update it.\n4. Cross-reference the implementation against the docs. Flag any documentation that:\n   - Describes behavior that no longer exists\n   - Is missing documentation for new behavior\n   - Has stale file paths, function names, or configuration keys\n5. Update what you can automatically. Flag what requires human judgment.\n\nOutput:\n```\n## Document Release Report\n\n### Files Updated\n[file | what was updated]\n\n### Stale Docs Flagged (require human update)\n[file | what is stale | why it needs human judgment]\n\n### Coverage\n[All docs current] | [N items flagged for human review]\n```' }, []);

    step(wfId, s2, 'Merge Gate',
      'Your call: merge this PR. Read the PR, todos/[slug]/qa-report.md and the doc release report first.',
      300, 255, 'decision',
      {
        question: 'Merge this PR and deploy it?',
        eli10: 'The docs are updated (report above). Before choosing, read the PR, the QA report in todos/[slug]/qa-report.md, and any open P1 findings. Merge runs Land & Deploy, then a 10-minute canary watch.',
        stakes: 'Merging deploys to production, where real users see it.',
        options: [
          { id: 'merge', label: 'Merge and deploy', description: 'Land the PR, deploy, and watch production for 10 minutes.' },
          { id: 'stop', label: 'Not now — stop here', description: 'Leave the PR open and end this run.', skip: 'rest' },
        ],
      }, [s1]);

    step(wfId, s3, 'Land & Deploy',
      'Run /land-and-deploy: merge PR, wait for CI, deploy, verify production health endpoint.',
      300, 430, 'claude-code',
      { ...cc('backend'), prompt: 'Human has approved the merge. Run /land-and-deploy:\n\n1. MERGE the PR (do not squash unless project convention requires it).\n2. Wait for CI to complete — poll every 30 seconds. Fail loudly if CI fails.\n3. Wait for the deploy to complete — check the deploy pipeline status.\n4. VERIFY production health: hit the health endpoint and confirm 200 OK.\n5. Do a quick smoke test: navigate to the feature in production, confirm it loads.\n\nOutput:\n```\n## Deploy Status\n\nMerge: [commit SHA]\nCI: [PASSED in Nm]\nDeploy: [COMPLETED at HH:MM]\nHealth check: [200 OK]\nSmoke test: [PASS]\n\nProduction is live.\n```' }, [s2]);

    step(wfId, s4, 'Canary Watch',
      'Monitor production for 10 minutes post-deploy. Watch for console errors, performance regressions, page failures.',
      300, 605, 'claude-code',
      { ...cc('reviewer'), prompt: 'Monitor production for 10 minutes after deploy.\n\nWatch for:\n1. Console errors / JS exceptions in the browser\n2. API error rate increase (check logs or monitoring)\n3. Page load time regression (>20% slower than baseline)\n4. Any 4xx or 5xx errors from the new feature endpoints\n5. User-visible failures in the feature flows\n\nCheck every 2 minutes. After 10 minutes, report:\n\n```\n## Canary Report — [feature name]\n\nDuration: 10 minutes\nErrors found: [count]\nPerformance regression: [None | description]\nPage failures: [None | description]\n\nCANARY STATUS: [CLEAN] | [REGRESSION: description]\n```' }, [s3]);

    step(wfId, s4b, 'Canary Decision',
      'Human decision: review the 10-minute canary report and choose the recovery path.',
      300, 780, 'decision',
      {
        question: 'Canary watch complete. What is the production status?',
        eli10: 'The canary ran for 10 minutes watching production. Read the Canary Report above before choosing. When in doubt, rollback — it\'s always reversible.',
        stakes: 'A regression in production affects real users right now. Rollback is safe and reversible. Hotfix is riskier but avoids downtime.',
        recommendation: 'all-clear',
        options: [
          { id: 'all-clear', label: 'All clear — proceed to Compound', description: 'Canary is clean. No errors, no regressions. The feature is stable in production.', skip: 'next' },
          { id: 'rollback', label: 'Rollback immediately', description: 'Regression confirmed. Revert the merge and restore the previous production state.' },
          { id: 'hotfix', label: 'Ship a hotfix', description: 'Regression is minor and fixable in-place. Patch and redeploy without reverting.' },
        ],
      }, [s4]);

    step(wfId, s4c, 'Recovery Action',
      'Execute the chosen recovery: roll back the merge, or implement and deploy a hotfix. Does not run when the canary is all clear.',
      300, 955, 'claude-code',
      { ...cc('backend'), prompt: 'The canary decision above found a regression. Execute the choice:\n\n**If ROLLBACK:**\n1. Revert the merge commit: `git revert <merge-sha> --no-edit`\n2. Push the revert: `git push`\n3. Wait for CI and deploy to complete.\n4. Verify the health endpoint returns 200 OK.\n5. Output: "Rollback complete. Feature reverted. Re-plan from Phase 2 if you want to retry."\n\n**If HOTFIX:**\n1. Identify the regression from the canary report.\n2. Implement the minimal fix.\n3. Commit: "hotfix: [slug] — [description of regression fix]"\n4. Push and wait for CI + deploy.\n5. Verify the regression is gone in production.\n6. Output: "Hotfix deployed. Verify production before proceeding."' }, [s4b]);

    step(wfId, s5, 'Phase 6 Complete',
      'Phase 6 — Ship complete. Feature is live in production.',
      300, 1130, 'connector',
      { connectorType: 'system-notify', title: 'CE Phase 6 — Shipped!', message: 'Phase 6 complete. Advance to Phase 7 — Compound.' }, [s4c]);
  }


  // ── 9. Epic: Task by Task ───────────────────────────────
  //
  // Was "Jira Tasks Completion", which required the Jira CLI and asked the user after every
  // task. Repurposed rather than copied: the epic is now a markdown file OR a tracker key, and
  // the loop runs to the end unattended. The old name is in `deprecatedNames` above so its row
  // is removed from existing databases instead of lingering beside this one.
  {
    const wfId = stableId('Epic: Task by Task');
    const s1 = randomUUID(), s2 = randomUUID(), s3 = randomUUID(), s4 = randomUUID(), sSuite = randomUUID();
    insertWorkflow.run(wfId, 'Epic: Task by Task',
      'Loads an epic and works every task to the end: understand \u2192 failing tests \u2192 implement \u2192 verify \u2192 commit \u2192 next. One commit per task. Runs unattended \u2014 it never asks between tasks.', now);

    // Step 1: where the epic is, where task state lives, how to run the tests.
    step(wfId, s1, 'Load Epic',
      'Resolves the epic (markdown file or tracker key), finds where per-task status is recorded, and reports the project root and test command. Outputs paths only.',
      300, 80, 'claude-code',
      {
        ...cc('researcher'), workflowContext: true,
        prompt: "The epic above is a PATH to a markdown file or a tracker key (e.g. Jira). Output paths only — step 2 loads the tasks one at a time.\n\n1. A path or `.md` → read it. A key → a local epic doc first (`.claude/scoping/EPIC-*.md`, `docs/plans/*.md`), else a tracker CLI if configured.\n2. Find the project root and the exact test command.\n3. Write " + progressDoc('EPIC-ID', 'at the root') + " and add new tasks. Every later step reads and writes it.\n\n**OUTPUT — these lines and nothing else:**\n```\nEPIC: [path or key]\nSTATE: [the progress doc]\nPROGRESS: [its absolute path]\nROOT: [project root]\nTESTS: [the exact test command]\nTASKS: [count of tasks not DONE]\n```",
      }, []);

    // Step 2: ONE task per dispatch. The engine repeats it `TASKS: n` times — the count comes
    // from step 1's output, so coverage is guaranteed by the runner rather than by an agent
    // remembering to keep going. `loopUntil` ends it early if the work runs out first.
    step(wfId, s2, 'Work Every Task',
      'Handles ONE task per dispatch: understand \u2192 failing tests \u2192 implement \u2192 full suite \u2192 commit. The engine re-runs it once per outstanding task, using the count step 1 reported.',
      300, 310, 'claude-code',
      {
        ...cc('backend'), includeDepOutput: true,
        loopCount: 1,
        // Colon optional: a confer's participants summarise the block as "… | TASKS 14" (run 86).
        loopCountFrom: { step: 'Load Epic', pattern: 'TASKS:?\\s*(\\d+)' },
        loopUntil: 'ALL TASKS COMPLETE',
        prompt: "Step 1 gave the epic, the state doc (the progress doc), the project root and the test command.\n\n**Handle EXACTLY ONE task in this dispatch.** The engine re-runs this step once per outstanding task. Do not ask the user anything; nobody is watching.\n\n**End EVERY exit path below with `[k] remaining`**, counted by re-reading the state doc — never by decrementing step 1's estimate, since an epic can grow mid-run. The engine extends the loop from that number; omit it and the leftover tasks are silently dropped.\n\n### 1 — PICK — DEPENDENCIES FIRST\n- Take the first task in the state doc not marked DONE or SKIPPED — or, when this run came back with TASKS STILL OPEN, the first of those (BLOCKED and SKIPPED included: try again with what you know now) — then look for a prerequisite:\n  - a `Dependencies` column in the task table: bare task ids (`BC-004`), comma-separated lists (`BC-003, BC-009`), or `None` / `-` / empty for none. A bare id IS a prerequisite even without the word \"depends\".\n  - prose: depends on, blocked by, after, requires, unblocked by, a linked issue. Check the tracker issue too if one is configured.\n  Ids can point to tasks later in the table: table order is not execution order.\n- Prerequisite not done → work that prerequisite instead, following the chain down to something runnable. Do not skip past it and do not start the blocked task. Say `SWITCHED to [id] — [blocked-id] depends on it`.\n- Prerequisite not yours (another cartridge, repo or a person), or marked `BLOCKED` / `FAILED` → you cannot start it, nor anything that depends on it. Mark the dependent `WAITING ON [id]` in the state doc and take the next undone, unblocked task.\n- A dependency loop → take the first unblocked task and say `CYCLE: [a] and [b] depend on each other`.\n- Nothing left → output exactly `ALL TASKS COMPLETE` with a one-line tally and stop.\n\n### 2 — UNDERSTAND\nRead the task's section in full (description, acceptance criteria, notes; the tracker issue if a CLI is configured), then the code it touches and the patterns to follow.\n\n### 3 — TESTS FIRST\nWrite them from the requirements, not from your planned implementation: happy path, 2+ edge cases, 1+ error state per requirement. Run them and confirm they FAIL. If they pass first, they are wrong.\n\n### 4 — IMPLEMENT\nThe minimum code that meets the requirements, following existing patterns. Never edit the tests to make them pass.\n\n### 5 — VERIFY\n[[FULL_SUITE|The new tests pass (up to 3 fix attempts), then the FULL suite with step 1's command.]]\n\n### 6 — RECORD AND COMMIT\nMark its row DONE in the state doc (commit, one-line note) and append a line to its `## Log`. Commit implementation, tests and state doc as ONE commit: `[task-id] [title] — implement per epic`. Output `DONE [task-id] · commit [hash] · [k] remaining`.\n\n**If the task cannot be finished:**\n- Suite still red after 3 attempts → commit nothing, mark it `BLOCKED` in the state doc with the failure output, output `BLOCKED [task-id] · [k] remaining`.\n- Not understandable from the epic → mark it `SKIPPED` with the reason and commit only that, so the next dispatch moves past it. Output `SKIPPED [task-id] · [k] remaining`.\n\nNever work two tasks in one dispatch. Never skip step 3 or step 5.",
      }, [s1]);

    // Step 3: the sweep. The loop guarantees N dispatches; only this says what got DONE.
    step(wfId, s3, 'Verify Coverage',
      'Reports what the run actually covered: every task classified done/skipped/blocked/outstanding, the full suite re-run, and one commit confirmed per completed task. Implements nothing.',
      300, 540, 'claude-code',
      {
        ...cc('researcher'), includeDepOutput: true,
        // The engine reads this step's COVERAGE line (lib/coverage-loop.ts): tasks open → back to
        // the work; no progress → the run holds for you. The run does not end with work undone.
        coverage: { retryFrom: ['Work Every Task'] },
        prompt: "The work loop has finished. It guarantees attempts, not completions, so report what was actually covered. Implement nothing.\n\n1. Re-read the state doc (the progress doc) and classify EVERY task: done, skipped, blocked or outstanding.\n2. [[FULL_SUITE|Run the full suite once with step 1's command. A red suite is the headline.]]\n3. Check `git log --oneline` for the run: one commit per done task. A done task with no commit exists only in the working tree.\n\n**OUTPUT — exactly this shape:**\n```\nCOVERAGE: [done]/[total] done · [skipped] skipped · [blocked] blocked · [outstanding] outstanding\nSUITE: [pass/fail] — [the command you ran]\nCOMMITS: [n] commits for [done] completed tasks\n\nOUTSTANDING (if any) — one line each, with why:\n- [task-id] [title] — [blocked by X / never attempted / skipped: reason]\n```\n\nIf everything is done and green, say so in one line. Never count a skipped or blocked task as done: the engine reads COVERAGE and sends the run back to the work while tasks are open.",
      }, [s2]);

    // Step 4: Notify
    // The full suite, once, by the server (lib/suite-step.ts) — where the gate the launch would
    // otherwise append goes, and that gate exactly when the project has no test command.
    step(wfId, sSuite, 'Full Suite',
      'The server runs each repo\u0027s configured test command once, on the finished work \u2014 no agent runs it. Red goes back to the work with the output. Green, the Work Standard Check follows here on a cartridge, told the suite passed. With no test command configured, this is the Work Standard Check alone.',
      300, 685, 'suite',
      { fallbackGate: 'standard', includeDepOutput: true, routingRules: [{ id: randomUUID(), condition: 'contains', value: 'STATUS: FAIL', nextStepId: s2 }], maxCycles: 3 },
      [s3]);

    step(wfId, s4, 'Notify',
      'System notification: the epic run finished, carrying the coverage report.',
      300, 770, 'connector',
      { connectorType: 'system-notify', title: 'Epic: Task by Task \u2014 Done', message: '{{workflowName}} finished.\n{{result}}' },
      [sSuite]);
  }

  // ── 9a. CE Develop and Optimize ─────────────────────────────────────────
  //
  // A task loop for work whose implementation is not yet complete AND whose final shape is
  // chosen by a measured target. Ordinary epic execution stops at "the tests pass"; an
  // optimization-only loop assumes there is already something correct to measure. This
  // template joins the two without letting performance experiments weaken correctness.
  {
    const wfId = stableId('CE Develop and Optimize');
    const s1 = randomUUID(), s2 = randomUUID(), s3 = randomUUID(), s4 = randomUUID(), s5 = randomUUID();
    insertWorkflow.run(wfId, 'CE Develop and Optimize',
      'Works a task list one item at a time: build a correct runnable slice with TDD, optimize it against a fixed metric when needed, preserve correctness for every experiment, append durable evidence, and stop for discussion on bugs or unmet goals.', now);

    step(wfId, s1, 'Load Work and Goals',
      'Resolves the task source, success metric, target, measurement command, state file and durable running document; counts unfinished tasks without changing code.',
      300, 80, 'claude-code',
      {
        ...cc('researcher'), workflowContext: true,
        prompt: "The launch context names a Jira epic/task list or a markdown plan and the metric goal for this run.\n\nResolve the work before changing code:\n1. Load every task and its dependency/status. A local plan is preferred; use a configured tracker when the launch context supplies a tracker key.\n2. Identify the repository root and exact correctness test command.\n3. Extract the named primary metric, target comparison, measurement command, fixed workload, and constraints. A metric is usable only when its direction, units, workload and target are unambiguous.\n4. Write " + progressDoc('WORK-ID', 'at the root') + ". It is STATE. Choose RUNLOG, the experiment journal, as a separate durable document under docs/ that appends across every task and experiment.\n5. Count tasks not done or explicitly skipped. Do not count parent headings or completed tasks.\n\nIf the metric contract cannot be made reproducible from the supplied work, ask one focused question and do not report the step complete.\n\nOUTPUT — exactly these lines:\n\nWORK: [plan path or tracker key]\nSTATE: [the progress doc]\nPROGRESS: [its absolute path]\nRUNLOG: [durable running markdown document]\nROOT: [repository root]\nTESTS: [exact correctness/full-suite command]\nTASKS: [count of unfinished tasks]\nMETRIC: [name, direction and units]\nOVERALL_TARGET: [numeric/ordinal final run target and comparison]\nMEASURE: [exact repeatable measurement command and fixed workload]",
      }, []);

    step(wfId, s2, 'Develop and Optimize Every Task',
      'Handles exactly one dependency-ready task per dispatch: TDD vertical slice, correctness verification, measured optimization if needed, evidence append, commit and next task.',
      300, 310, 'claude-code',
      {
        ...cc('backend'), includeDepOutput: true,
        loopCount: 1,
        loopCountFrom: { step: 'Load Work and Goals', pattern: 'TASKS:\\s*(\\d+)' },
        loopUntil: 'ALL TASKS COMPLETE',
        prompt: "The prior step supplied WORK, STATE, RUNLOG, ROOT, TESTS, METRIC, OVERALL_TARGET and MEASURE. RUNLOG is the running document: append every command and its actual output there as you go, never only in chat.\n\nYOU HANDLE EXACTLY ONE TASK IN THIS DISPATCH.\n\n### 0 — PICK — DEPENDENCIES FIRST\n- Take the first unfinished task — or, when this run came back with TASKS STILL OPEN, the first of those. Prerequisites are declared in a Dependencies column of the task table (bare task ids, comma-separated, or None) or in prose: depends on, blocked by, after, requires.\n- If a prerequisite is unfinished, work that prerequisite first, even when it appears later; do not skip past it. Say `SWITCHED to [id] — [blocked-id] depends on it`.\n- If the prerequisite is not yours (another repo, cartridge or person), mark this task WAITING ON [id] and take the next unfinished, unblocked task.\n- Keep dependents of a BLOCKED or FAILED task waiting. If dependencies form a cycle, stop for discussion.\n- If none remain, output ALL TASKS COMPLETE with the final tally.\n\n### 1 — RECORD THE START\nAppend to RUNLOG: task id, title, starting commit, acceptance criteria, and whether it is development, optimization or both. Set TASK_TARGET only if the task declares one; OVERALL_TARGET is for the final run, not every task.\n\n### 2 — BUILD A CORRECT, RUNNABLE VERTICAL SLICE\nIf the behaviour is missing or incomplete: enumerate its requirements, write a failing test first and confirm it fails, then implement the smallest runnable vertical slice that covers them, including the integration the real workload needs. Run the focused tests, then TESTS. Never optimize code that is not yet correct.\n\n### 3 — MEASURE\nRun MEASURE on the fixed workload; record raw samples, environment and the baseline. Without a TASK_TARGET the number is a regression check only. If the measurement is invalid or too noisy to compare, stop for discussion.\n\n### 4 — OPTIMIZE (only when TASK_TARGET is missed)\n1. Locate the shortfall with the cheapest measurement that would change what you build.\n2. Rank hypotheses by expected gain, confidence, cost and correctness risk.\n3. Try one hypothesis at a time in an isolated experiment worktree, measured with the same MEASURE.\n4. Every experiment must pass the correctness gates before it can count; a faster wrong result is a failure. Keep it only if it beats the current best by more than the noise threshold, otherwise revert it completely. Log hypothesis, commit, measurements, correctness and the keep/revert decision.\n5. Integrate the winning experiment into ROOT traceably, then rerun TESTS and MEASURE in ROOT. Only that state may be committed. Remove or record abandoned worktrees.\n6. Stop at TASK_TARGET, a plateau or the launch's limit, or when no hypothesis remains.\n\n### 5 — PER-TASK GATE\nFinish only when the requirements' tests and TESTS pass, the feature runs on the real measurement path, TASK_TARGET is met (or, without one, acceptance passes with no forbidden regression), and RUNLOG holds the baseline, final value, kept and rejected experiments.\nThen update STATE, append the verdict to RUNLOG, commit only this task's files as `[task-id] [title] — develop and optimize`, re-count STATE, and output:\nDONE [task-id] · baseline [value] · final [value] · task target [MET/NOT APPLICABLE] · commit [hash] · [k] remaining\nThe engine reads [k] remaining to extend a stale task count.\n\n### STOP FOR DISCUSSION\nOn a bug outside the task, a correctness gate still red after three focused attempts, an invalid metric, an unsafe change, a missing dependency, or a plateau below target with no credible hypothesis left:\n1. Revert unproven experiments and keep the last correct measured state.\n2. Append the evidence, blocker and options to RUNLOG. Do not mark the task done or commit a failing state.\n3. Use AskUserQuestion with the evidence and 2–3 concrete choices.\n4. Do not report this step complete until it is resolved; then continue the same task.\n\nNever work two tasks in one dispatch, and never weaken correctness tests to keep a faster result.",
      }, [s1]);

    step(wfId, s3, 'Verify Coverage and Evidence',
      'Audits every task, the durable running document, commits, correctness suite and comparable metric evidence without implementing anything.',
      300, 540, 'claude-code',
      {
        ...cc('reviewer'), includeDepOutput: true,
        coverage: { retryFrom: ['Develop and Optimize Every Task'] },
        prompt: "Do not implement or optimize anything. Audit the completed run from WORK, STATE and RUNLOG. RUNLOG is the authoritative running document.\n\n1. Classify every task: done, skipped, blocked or outstanding. Confirm one scoped commit per done task.\n2. Run TESTS and record the actual result.\n3. For every metric-bearing task, verify RUNLOG has a comparable baseline and final measurement using MEASURE, environment identity, raw samples, correctness result and keep/revert decisions.\n4. Confirm the final retained tree—not an abandoned experiment—produces the reported final values.\n5. Append this audit to RUNLOG.\n\nOUTPUT:\nCOVERAGE: [done]/[total] done · [skipped] skipped · [blocked] blocked · [outstanding] outstanding\nCORRECTNESS: [PASS/FAIL] — [command and counts]\nMETRICS: [verified]/[metric-bearing tasks] comparable results · overall [metric] [baseline] → [final] · target [MET/NOT MET]\nEVIDENCE: [COMPLETE/INCOMPLETE] — [RUNLOG path]\nCOMMITS: [count] task commits\nISSUES: [none, or exact unresolved bugs/blockers/evidence gaps]\n\nOUTSTANDING — one line per task not done, with why:\n- [task-id] [title] — [blocked by X / never attempted / skipped: reason]\n\nCount only DONE tasks as done: the engine reads COVERAGE and sends the run back to the work while tasks are open.",
      }, [s1, s2]);

    step(wfId, s4, 'Goal Achievement Gate',
      'Hard final gate: continue only when coverage, correctness, evidence and declared goals are all satisfied; otherwise stop the workflow for discussion.',
      300, 770, 'quality-gate',
      {
        ...gate('custom'), maxRetries: 0, terminalOnFail: true,
        customPrompt: `You are the final evidence gate. Do not implement, edit tests, optimize, repair the running document or reinterpret the target. Evaluate only the supplied coverage report, the running document and current repository evidence.

Respond on the FIRST LINE with exactly PASS or FAIL.

PASS only when:
- every required task is done, with no blocked/outstanding task or unresolved bug;
- the full correctness suite passes;
- every metric-bearing task has comparable baseline/final evidence from the declared workload;
- every retained experiment passed its correctness gate;
- the declared target and overall workflow goal are met;
- the running document contains enough evidence to reproduce the verdict.

FAIL when any item is missing, invalid, unresolved, skipped without explicit authorization, or below target. A FAIL is terminal and intentionally stops this workflow so the operator can discuss the evidence before deciding what to do next. List the exact failed conditions and cite their RUNLOG sections.`,
      }, [s3]);

    step(wfId, s5, 'Notify',
      'System notification emitted only after the goal gate passes.',
      300, 1000, 'connector',
      { connectorType: 'system-notify', title: 'CE Develop and Optimize — Goals Met', message: '{{workflowName}} passed its correctness and metric goals.\n{{result}}' },
      [s4]);
  }

  // ── 9b. Epic: Two Repos ──────────────────────────────────────────────────
  //
  // REQUESTED: "in workflows (like in confer) to involve more than one repo/cartridge
  // (example use the epic jira task template with two repos working together owning their
  // own piece)".
  //
  // The ENGINE already did all of this — per-step cartridges (agentOverrides), parallel
  // dispatch (readySteps), join steps, and a per-branch loop count read from one shared
  // upstream step. What was missing was a template that used them together: `Epic: Task by
  // Task` is a line, and assigning its steps to different cartridges only moves where the
  // single thread runs.
  //
  // The shape is a diamond. Scope once, fan out to two cartridges that each loop over THEIR
  // OWN tasks, then join on a step that refuses to call the epic done unless both sides are.
  //
  // WHY SCOPING IS SHARED AND WORK IS NOT. One epic means one list, or the two sides disagree
  // about what "done" is. But the WORK is partitioned by repo and each side is told, in its
  // own prompt, that it owns only its half — two agents editing the same task is the failure
  // this shape exists to prevent, and it is not preventable after the fact.
  {
    const wfId = stableId('Epic: Two Repos');
    const s1 = randomUUID(), sA = randomUUID(), sB = randomUUID(), s4 = randomUUID(), s5 = randomUUID(), sSuite = randomUUID();
    insertWorkflow.run(wfId, 'Epic: Two Repos',
      'One epic, two repos, working at the same time. Scope and partition once \u2192 each cartridge works only its own repo\u0027s tasks, committing as it goes \u2192 a join step that fails if either side is short. Assign a cartridge per side at launch ("assign per step").', now);

    // Step 1: scope BOTH repos and partition the epic. Runs on either cartridge — it reads.
    step(wfId, s1, 'Scope & Partition',
      'Reads the epic once, decides which repo owns each task, and reports a per-repo count. The only step that sees the whole epic.',
      300, 80, 'claude-code',
      {
        ...cc('researcher'), workflowContext: true,
        prompt: "An epic spanning TWO repositories is specified above, as a markdown file path or a tracker key. Both cartridges read only THIS output: a task you leave unassigned nobody does, and a task assigned twice is two agents editing one thing.\n\n1. Resolve the epic: a local doc first (`.claude/scoping/EPIC-*.md`, `docs/plans/*.md`), a tracker CLI only if one is configured.\n2. Name repo A and repo B, with the project root and exact test command for EACH.\n3. Assign EVERY task to exactly one repo, by where its code must change. A task needing both goes to the repo that owns the INTERFACE, with its dependency on the other side named.\n4. Write " + progressDoc('EPIC-ID', 'in repo A — one for both repos', true) + ".\n5. Name the B tasks that cannot start until an A task lands. Do not invent ordering: both sides run at once.\n\n**OUTPUT — these lines and nothing else:**\n```\nEPIC: [path or key]\nSTATE: [the progress doc]\nPROGRESS: [its absolute path]\nREPO_A: [name]\nROOT_A: [project root]\nTESTS_A: [exact test command]\nTASKS_A: [count of A tasks not yet done]\nREPO_B: [name]\nROOT_B: [project root]\nTESTS_B: [exact test command]\nTASKS_B: [count of B tasks not yet done]\nBLOCKED_BY_A: [task ids in B that wait on A, or \"none\"]\n```",
      }, []);

    // Steps A and B: the fan-out. Same shape, opposite halves, one dispatch per task.
    // Each reads its OWN count from step 1 — `loopCountFrom` names the step and the pattern,
    // so one upstream output drives two independent loops.
    const side = (letter: 'A' | 'B') => ({
      ...cc('backend'), includeDepOutput: true,
      loopCount: 1,
      loopCountFrom: { step: 'Scope & Partition', pattern: `TASKS_${letter}:\\s*(\\d+)` },
      loopUntil: `ALL ${letter} TASKS COMPLETE`,
      prompt: `Step 1 split one epic across two repos. **YOU OWN REPO ${letter} ONLY.** Another cartridge is working the other repo right now. Handle **EXACTLY ONE TASK** in this dispatch; the engine re-runs this step once per ${letter} task. Do not ask the user anything.

**BOUNDARY:**
- Work only in ROOT_${letter}. Never edit files in the other repo, even to fix something broken there.
- If your task needs a change on the other side, do not make it: note what you need under that repo's task in the state doc and build against the interface as specified.
- The state doc is shared: update your own task's row and append to its ## Log; never rewrite or reorder it.

### 1 — PICK — DEPENDENCIES FIRST
- Take the first REPO_${letter} task not done or skipped — or, when this run came back with TASKS STILL OPEN, the first of those for REPO_${letter} (BLOCKED and SKIPPED included).
- Prerequisites are declared in a Dependencies column of the task table (bare task ids, comma-separated, or None) or in prose: depends on, blocked by, after, requires, or a BLOCKED_BY entry.
- If the prerequisite is also REPO_${letter}'s and not done, work that prerequisite first — do not skip past it. Say "SWITCHED to [id] — [blocked-id] depends on it".
- If it belongs to the other repo, it is not yours: mark your task WAITING ON [id] and take the next unblocked REPO_${letter} task.
- If a prerequisite is BLOCKED or FAILED, mark the dependent WAITING ON [id] and move on.
- If none remain, output exactly "ALL ${letter} TASKS COMPLETE" with a one-line tally and stop. That ends your loop only.

### 2 — BUILD
Read the task and the code it touches in ROOT_${letter}. Write tests from the requirements (happy path, edge cases, an error state) and confirm they fail. Implement the minimum that passes; never edit tests to pass. [[FULL_SUITE|Run the new tests, then the full suite with TESTS_${letter}: it must be green.]]

### 3 — RECORD AND COMMIT
- Mark the row DONE in the state doc (commit, a note naming REPO_${letter}) and append to ## Log.
- Commit in ROOT_${letter} only: "[task-id] [title] — implement per epic".
- Re-count what is outstanding for ${letter} from the state doc (step 1's number can be stale) and output "DONE [task-id] · commit [hash] · [k] remaining". The engine reads [k] to extend the run, so report it on every exit below.

**IF IT CANNOT BE FINISHED:**
- Suite red after 3 attempts → commit nothing, mark it BLOCKED with the failure output: "BLOCKED [task-id] · [k] remaining".
- Needs the other repo first → mark it WAITING ON ${letter === 'A' ? 'B' : 'A'} with what you need: "WAITING [task-id] · [k] remaining".
- Cannot be understood → SKIPPED with the reason, commit only that: "SKIPPED [task-id] · [k] remaining".`,
    });

    step(wfId, sA, 'Work Repo A',
      'Handles ONE task per dispatch in repo A. Runs at the same time as repo B, and touches only its own repo.',
      140, 310, 'claude-code', side('A'), [s1]);

    step(wfId, sB, 'Work Repo B',
      'Handles ONE task per dispatch in repo B. Runs at the same time as repo A, and touches only its own repo.',
      460, 310, 'claude-code', side('B'), [s1]);

    // Step 4: the JOIN. Depends on BOTH, so the executor cannot reach it until both sides end.
    step(wfId, s4, 'Verify Both Repos',
      'Waits for BOTH sides, classifies every task in the shared doc, re-runs both suites, and reports per repo. A run where one side finished and the other stalled is the failure this catches.',
      300, 540, 'claude-code',
      {
        ...cc('researcher'), includeDepOutput: true,
        coverage: { retryFrom: ['Work Repo A', 'Work Repo B'] },
        prompt: "Both repos have finished. Do not implement anything; this step reports, because a two-sided run fails asymmetrically: one side finishes while the other stalls, and the run still looks done.\n\n1. Re-read the shared state doc. Classify EVERY task — done, skipped, blocked, waiting on the other repo, or never attempted — with its owning repo.\n2. [[FULL_SUITE|Run the full suite in BOTH repos with TESTS_A and TESTS_B. A side that committed on a red suite is the top finding.]]\n3. `git log --oneline` in both roots: one commit per completed task, in the right repo. An A task committed in repo B crossed the boundary.\n4. Name any WAITING task the other side never delivered: neither cartridge owns it.\n\n**OUTPUT — exactly this shape:**\n```\nCOVERAGE: [done]/[total] across both repos\nREPO_A: [done]/[total] done · [skipped] skipped · [blocked] blocked · [outstanding] outstanding\nREPO_B: [done]/[total] done · [skipped] skipped · [blocked] blocked · [outstanding] outstanding\nSUITE_A: [pass/fail] — [command]\nSUITE_B: [pass/fail] — [command]\nCOMMITS: [n] in A for [k] tasks · [m] in B for [j] tasks\nCROSS-REPO EDITS: [none / the commits that touched the wrong repo]\n\nOUTSTANDING (if any) — one line each, with the owning repo and why:\n- [repo] [task-id] [title] — [blocked by X / waiting on other side / never attempted]\n```\n\nCount only DONE tasks as done: the engine reads COVERAGE and sends the run back to whichever side still has open tasks. If either side is short, say so plainly.",
      }, [sA, sB]);

    // Each repo's suite in its own checkout, by the server; all must pass (lib/suite-step.ts).
    step(wfId, sSuite, 'Full Suite',
      'The server runs each repo\u0027s configured test command once, on the finished work \u2014 no agent runs it. Red goes back to the work with the output. Green, the Work Standard Check follows here on a cartridge, told the suite passed. With no test command configured, this is the Work Standard Check alone.',
      300, 685, 'suite',
      { fallbackGate: 'standard', includeDepOutput: true, routingRules: [{ id: randomUUID(), condition: 'contains', value: 'STATUS: FAIL', nextStepId: sA }], maxCycles: 3 },
      [s4]);

    step(wfId, s5, 'Notify',
      'System notification: the two-repo epic run finished, carrying the per-repo coverage report.',
      300, 770, 'connector',
      { connectorType: 'system-notify', title: 'Epic: Two Repos \u2014 Done', message: '{{workflowName}} finished.\n{{result}}' },
      [sSuite]);
  }
}
