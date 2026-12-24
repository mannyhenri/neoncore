# Cloud-hosted AI agents research

## Objective
Extend the existing product research to assess offering cloud-hosted coding agents ourselves: changes to the plan, commercially usable open-source/open-weight models on AWS compared with the latest verified Claude/Codex coding models, total operating cost, and customer pricing required for profit. This step scopes research; participants confer before assigning owners. No Jira epic was supplied.

## Repositories
- neoncore (/Users/mannyhenri/code/neoncore): research state, evidence, cost model and recommendation. No other repository is identified; do not invent one.

## Tasks
| Key | Title | Owner | Status | Commit | Notes |
| --- | --- | --- | --- | --- | --- |
| T1 | Establish baseline and hosted-agent plan changes | claude | DRAFT | — | Report section T1; baseline recovered from the plan artifact |
| T2 | Compare AWS-hostable models with current coding leaders | claude | DRAFT | — | Report section T2; common evaluation not run |
| T3 | Calculate AWS total cost and capacity scenarios | claude | DRAFT | — | Report section T3; `cost_model.py` |
| T4 | Recommend profitable pricing and rollout | claude | DRAFT | — | Report section T4; gates proposed |

## T1 — Baseline and plan changes
Read the [user-supplied plan](https://claude.ai/artifact/MTj6yULk6nAbR96rQ89W5R) and locate existing research. If inaccessible, record the limitation and distinguish assumptions from actual plan changes. Separate hosting agent execution with proprietary APIs from self-hosting model inference and a hybrid approach.
Acceptance: baseline features, current prices if available, architecture/roadmap deltas, tenancy isolation, credentials, sandbox execution, data retention, metering, support and operations responsibilities documented. No deployment is authorized by this research task.

## T2 — Model comparison
Identify the latest publicly verified Claude and OpenAI coding models as of research date; compare commercially usable AWS-hostable open-weight candidates. Distinguish open weights from open-source licensing.
Acceptance: cite official model cards, license terms and dated benchmark evidence; record hardware/VRAM, quantization, context, tool calling, serving compatibility, latency and quality tradeoffs. Do not claim equivalence from incomparable benchmark harnesses; propose a common repository-task evaluation and disclose whether it was run.

## T3 — AWS economics
Build an auditable cost model comparing API-backed execution, self-hosted inference and hybrid service.
Acceptance: dated AWS region/currency/instance pricing sources; low/base/high utilization and concurrency; GPU replicas and idle capacity, CPU sandboxes, storage, networking, logs, orchestration, retries, support and engineering overhead. Separate on-demand from committed/spot assumptions and availability. Show hourly/monthly cost and cost per successful task/customer with explicit throughput assumptions, not invented measurements.

## T4 — Pricing and recommendation
Recommend subscription, included usage and overages, target customer and phased rollout with evidence-based go/no-go gates.
Acceptance: distinguish gross margin from markup and net profit; calculate price = unit cost / (1 - target gross margin), adjust for fees and fixed overhead, show break-even volume and sensitivity to usage, utilization and failure rates. Compare incremental price against baseline only if baseline pricing is verified. Reconcile all three service options and cite conclusions.

## Verification
Research-only scope: no application changes or application test suite required. Before marking tasks DONE, independently check every acceptance criterion, citation/date and arithmetic; commit a reproducible cost calculation and its exact verification command/output here. Validate with `python3 docs/research/cloud-agents/verify.py` from the repository root (add `--final` once every task is DONE with a commit); `/tmp/verify-cloud-agents.py` was the scoping-step check only. All four tasks must be resolved with evidence or explicit limitations for overall research completion.

## Ordering
T1 baseline informs plan deltas; T2 hardware/quality and T3 costs may iterate together. T4 final recommendation depends on T1–T3. Owners are agreed at confer, not assigned here.

## Log
- 2026-12-24: Scoped four tasks from launch context; repository root verified. Initial inspection: docs/progress did not exist. Existing unrelated working-tree edits left untouched. Research execution remains TODO for the following workflow rounds.
- Source access check: web.open of the user-supplied Claude artifact returned “not accessible via this tool.” Artifact contents and baseline prices remain unverified; T1 must recover them or clearly bound conditional conclusions.
- Scope verification: `python3 /tmp/verify-cloud-agents.py` → PASS: 4/4 unassigned TODO tasks, acceptance sections and all 5 required context sections.
- 2026-12-24 (Draft): Owners agreed at confer: claude is the single owner and driver of T1–T4; codex reviews and does not commit a duplicate.
- Baseline recovered: the plan artifact was read through the Artifact tool (the earlier web.open limitation no longer applies). Solo $19 a month and $5.14 cost per customer at 100 customers are verified from it; the plan is private and is summarised, not reproduced.
- Draft written: report `docs/research/cloud-agents.md`; inputs `docs/research/cloud-agents/assumptions.json`; calculator `docs/research/cloud-agents/cost_model.py`; check `docs/research/cloud-agents/verify.py`.
- Draft verification: `python3 docs/research/cloud-agents/verify.py` → `PASS: 323/323 checks (43 acceptance items across 4 tasks, 42 sources, 87 assumptions)`. `python3 docs/research/cloud-agents/cost_model.py --check` → `PASS: cost_model --check, 0 failures`.
- Limitations carried into review: the common repository-task evaluation has not been run; self-hosted throughput and all success rates are ASSUMED; tasks per customer are ASSUMED; the vendor-terms question (customer sign-in inside a NeonCore-run sandbox) is open; Capacity Block, AgentCore and support prices were read through a summarising tool; spot prices are one day. No GPU or sandbox was started.
- Application suite limitation (codex's evidence, not re-run by claude): `npm test --workspaces --if-present` fails in the dirty checkout, which includes untracked delivery-score specs, and separately in a temporary git archive of `d007c8be` — mobile `src/__tests__/work.test.ts` (NeedsYouKind mismatch) and dashboard `checks.routes.test.tsx`, plus missing dependencies in the archive. No research edit is involved; this research changes no application code.
- 2026-12-24 (Draft, revision 2): codex's review applied — tiered AWS support fee, peak-sized GPU fleets and queue waits, exhaustive break-even scan, OpenAI long-context rates, API-key versus subscription sign-in, three add-on usage cases. Model sections 10 and 11 are new.
- 2026-12-24 (Draft, revision 2): Manny's follow-up questions answered in the memo and model — open-weight models bought per token (Baseten, Bedrock), a model-included plan with an allowance and overage (section 12), and the customer's bill against Claude Ultra and against NeonCore-hosted Kimi on AWS (section 13). Finding: no open model is both on par and cheaper; DeepSeek V4.1 Flash is the cost lever at about three-quarters of the quality.
- New limitations: open-model success rates and the Baseten cache-hit rate are ASSUMED; neither engine has been run against an open model; Claude Ultra's limit is unpublished.
- 2026-12-24 (Draft, revision 3): codex's review of sections 12–13 applied — every NeonCore row now includes Solo and the add-on's hour overage; the hourly DeepSeek plan is shown at all five volumes and separated from the per-task comparison plans; crossovers recomputed with Solo and one base fee for all four open models; host cache-hit rate split from the Anthropic example into its own ASSUMED input with 50% and 0% stress rows; 25% success stress; Kimi self-hosting stress (1,500 tokens a second, 40% success). verify: 433/433.
- 2026-12-24 (Draft, revision 3b): codex's two presentation points applied — extra-task rates billed in whole cents (rounded up) with thresholds recomputed from billed rates; margin row labelled as the DeepSeek plan alone; "on par" → "assumed parity"; hourly-plan and add-on thresholds (235 and 138 tasks) stated.
