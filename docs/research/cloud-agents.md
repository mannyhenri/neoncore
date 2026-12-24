# Cloud-hosted coding agents: should NeonCore run them itself?

Research date 2026-12-24. Draft for review. Region us-east-1, currency USD, AWS list prices, 730 hours a month.
State and task table: `docs/progress/cloud-agents.md`. Inputs: `docs/research/cloud-agents/assumptions.json`.
Calculator: `docs/research/cloud-agents/cost_model.py`. Acceptance check: `docs/research/cloud-agents/verify.py`.

Every figure carries one of four tags. **SOURCED**: quoted from the source cited. **MEASURED**: measured by us.
**ASSUMED**: our guess, with the reason in `assumptions.json`. **DERIVED**: computed by `cost_model.py` from the others.
Nothing in this document was measured on cloud hardware by us; no GPU or sandbox was started.

## Summary

**Recommendation: sell cloud runs as a paid add-on where NeonCore hosts only the sandbox and the customer signs in with
their own Claude Code or Codex account. Do not host models yet, and do not resell model usage yet.**

- **What it costs us.** A sandbox for one agent run costs about $0.03 (DERIVED). At 100 customers doing 100 successful
  tasks a month, the add-on costs $8.76 per customer per month to run (DERIVED).
- **What to charge.** $29 a month on top of Solo, with 40 sandbox-hours included and $0.90 per extra sandbox-hour
  (ASSUMED prices). That earns a 66% gross margin, close to the 68% the hosted plan earns at $19 [S1].
- **When it pays.** With a quarter of an engineer assigned to it, the add-on breaks even at 187 customers (DERIVED).
- **Why not pay for the model ourselves.** Model tokens cost about $0.53 per run on Claude Sonnet 5.6 (DERIVED from
  [S3]). That is 16 times the sandbox cost, and it turns an $8.76 add-on into a $101.51 one.
- **Why not host open models.** The only open-weight model near the closed ones needs an eight-GPU machine at
  $142 an hour [S10][S41]. The models that fit one GPU score about a third of Claude Sonnet 5.6 on the one current
  same-harness benchmark [S17][S19]. On paper a one-GPU model is cheaper per successful task, but only because
  the model counts three failed runs out of four as a cost, not as a customer who leaves.
- **What blocks it.** Three things must be settled before any build: written confirmation of the model vendors'
  terms (T1, Credentials), a headless way to start an agent (T1, Sandbox execution), and token metering for Codex,
  which records zero today (T1, Metering).

Three limits on this draft: the common evaluation in T2 has not been run, the throughput of self-hosted models is
ASSUMED, and task volume per customer is ASSUMED because NeonCore has no cloud usage data.

## T1 — Baseline and plan changes

### Baseline

The baseline is the hosted-service plan prepared on 2026-12-23 [S1]. It is a private document; this section
summarises it and does not reproduce it.

- **Shape.** Each customer gets a "tenant cell": one NeonCore server process with its own SQLite database, backed
  up continuously to S3. A new control plane handles sign-up and billing [S1].
- **Where agents run.** On the customer's own computer, through an outbound connector. The plan's cloud mode
  forbids the server from running customer commands [S1].
- **Who pays for the model.** The customer, through their own Claude Code or Codex subscription. The plan states
  that AI usage is never NeonCore's cost and that customer keys never reach NeonCore [S1].
- **Prices.** Solo $19 a month ($190 a year, 30-day trial, up to 3 machines). A $9 entry option was considered.
  A Team plan at $49 per user comes later [S1].
- **Cost to serve.** $92.41, $513.92 and $4,083.85 a month at 10, 100 and 1,000 customers. At 100 customers that
  is $5.14 per customer, leaving $12.88 of the $19 after card fees (68%) [S1]. `cost_model.py --check`
  reproduces this figure.
- **Roadmap.** Four phases over 14 to 18 weeks, with 12 owner decisions open [S1].
- **Stated weakness.** No cloud execution: the plan notes that five competitors give each task its own cloud
  machine [S1]. This research addresses that gap.

The current code confirms the baseline has nothing to build on for cloud runs [S36]:

- NeonCore supports 2 engines, `claude` and `codex`. A local-model engine was removed on 2026-11-20.
- No container image, sandbox or virtual-machine launcher exists anywhere in the repository.
- The model is whatever the customer's command-line tool is configured to use. NeonCore passes no model name and
  no endpoint address.

### Three service options

| Option | NeonCore runs | Who pays the model vendor | Model |
| --- | --- | --- | --- |
| **API-backed** execution, customer credential | The sandbox | The customer, as today | Claude or OpenAI |
| **API-backed** execution, NeonCore pays | The sandbox | NeonCore, per token | Claude or OpenAI |
| **Self-hosted inference** | The sandbox and the GPU fleet | Nobody; NeonCore pays AWS | Open-weight model |
| **Hybrid** | Both | NeonCore, for runs the open model fails | Open-weight first, then API |

API-backed is split in two because who pays for tokens changes the cost by a factor of ten (T3).

### Architecture and roadmap deltas

The tenant cell does not change. Cloud runs add a separate sandbox fleet that the cell asks for work, the same
way it asks a customer's machine today. That keeps the plan's rule that the server never runs customer commands.

Two statements in the plan must be reworded if cloud runs ship:

- "Their keys never reach you" stops being true: the customer's sign-in lives inside a sandbox NeonCore operates.
- "AI usage is never your cost" stays true only for the customer-credential option.

New work, as one extra phase after the plan's Phase 2 (accounts and billing must exist first). The 6 to 8 week
estimate is ASSUMED.

| Item | What it is | Why it is needed [S36] |
| --- | --- | --- |
| C1 | Headless agent start | The runner needs a desktop terminal and stops on Linux without one |
| C2 | Sandbox image and launcher | No container exists |
| C3 | Per-customer secret storage | NeonCore has no secrets store |
| C4 | Repository access per customer | Git credentials today belong to the server process |
| C5 | Metering of sandbox time and tokens | Codex records zero tokens; no time metering |
| C6 | Limits and a stop switch per customer | No resource limits exist |
| C7 | Retention settings | Retention is fixed in code |
| C8 | Billing for the add-on and overage | Depends on the plan's Stripe work |

### Tenancy isolation

- **Today.** One shared fleet token, permissive by default. The `machines` table has no owner column. Work trees
  isolate branches, not customers [S36].
- **Needed.** One sandbox per run, never reused between customers. A machine record owned by one customer. A
  short-lived token per sandbox in place of the shared fleet token.
- **How.** One AWS Fargate task per run is the costed design (T3). AWS documents a separate kernel per Fargate
  task; that statement was not re-checked in this research. Bedrock AgentCore Runtime [S14] and Firecracker on a
  bare-metal host [S10] are the alternatives.

### Credentials

- **Today.** NeonCore never reads Claude or Codex credentials and stores no secrets [S36].
- **Customer-credential option.** The customer signs in to Claude Code or Codex inside their sandbox. The token
  is stored per customer in AWS Secrets Manager ($0.40 per secret a month [S10]) and mounted only into that
  customer's sandboxes.
- **Vendor terms are the main risk.** Anthropic forbids third parties from routing requests through consumer
  plan credentials or collecting them. It allows hosting the unmodified Claude Code program where each end user
  signs in themselves, and adds that customers may not pay for, resell or intermediate Claude usage on their end
  users' behalf [S5]. OpenAI's cloud Codex requires a ChatGPT sign-in and offers no API-key cloud mode [S9].
- **Not established.** Whether a sandbox NeonCore operates counts as the customer "signing in themselves", and
  whether OpenAI permits the Codex program to run in a third party's sandbox on a customer's sign-in. Neither is
  answered by the pages read. This needs a written answer from each vendor before any build (Gate 0 in T4).
- **NeonCore-pays option.** Uses API keys under commercial terms, or Amazon Bedrock [S13]. No consumer credential
  is involved.

### Sandbox execution

- **Today.** The relay starts the command-line tool in a pseudo-terminal and would run in a container. The
  runner that launches it needs a desktop terminal program and fails on Linux without one. A headless mode
  exists only in code that runs on the server's own machine [S36].
- **Trust mode.** Codex's trust mode switches off its own sandbox and approval prompts [S36]. In a cloud sandbox
  the container boundary must be the only boundary relied on.
- **Needed.** A container image with the two tools, the relay and the hooks. A launcher that starts one task per
  run with a time limit, a memory limit and no access to other customers' networks or storage.
- **Also breaks.** Features that assume the agent shares a disk with the server: work trees, the triage sandbox,
  attachments, tool and hook installation, and the inbox socket [S36].

### Data retention

- **Today.** Activity and commands are kept 7 days, finished workflow runs 7 days, the last 20 sessions per
  project. Messages and usage rows are never pruned by age. Nothing is encrypted at rest and there are no
  retention settings [S36].
- **Needed.** The customer's source code now sits on NeonCore's disks during a run. That needs: deletion of the
  sandbox disk when the run ends, a stated retention period for transcripts (the plan's open decision 8 [S1]),
  encryption of stored workspaces, and a customer-facing statement of all three.

### Metering

- **Today.** Tokens are recorded for Claude from its transcript. Codex records 0 tokens. Workflow step tokens are
  estimates (characters divided by 4). The price table holds 5 Claude-only rates. Nothing meters wall-clock, CPU
  or GPU time, and nothing bills per customer [S36].
- **Needed.** Sandbox-seconds per customer from the launcher (the billing unit proposed in T4). Real Codex token
  counts before NeonCore could ever pay for tokens. A monthly allowance counter and an overage record for Stripe.

### Support and operations

| Responsibility | Customer credential | NeonCore pays | Self-hosted or hybrid |
| --- | --- | --- | --- |
| Sandbox fleet uptime and security patches | NeonCore | NeonCore | NeonCore |
| Model availability and rate limits | Vendor, via the customer's plan | Vendor, via NeonCore's account | NeonCore |
| Model quality complaints | Vendor | NeonCore, as reseller | NeonCore |
| Runaway spend | Customer's plan limits | NeonCore must cap it | NeonCore's fixed GPU bill |
| GPU capacity, serving software, model upgrades | None | None | NeonCore |

Engineering time is costed in T3. AWS Business Support+ is $29 a month minimum or 9% of the first $10,000 of
monthly spend [S15].

No deployment is authorised by this research. Nothing here was built, started or changed in the server or dashboard.

## T2 — Model comparison

### Latest verified Claude and OpenAI coding models

Verified on the vendors' own pages on 2026-12-24. Prices are per million tokens, input / output.

| Model | Released | Price | Context window | Source |
| --- | --- | --- | --- | --- |
| Claude Opus 5.6 | 2026-12-21 | $4 / $20 | 1M | [S2][S3][S4] |
| Claude Sonnet 5.6 | 2026-12-21 | $2 / $10 | 1M | [S2][S3] |
| Claude Fable 5.2 | 2026-11-09 | $8 / $40 | 1M | [S2][S3] |
| Claude Haiku 5.5 | 2026-10-07 | $0.10 / $0.50 up to 100K | 1M | [S2][S3] |
| GPT-6.3 Astra | 2026-12-11 | $8 / $40 | 1.05M | [S7][S8] |
| GPT-6.2 Sol (Codex default) | 2026-11-17 | $2 / $10 | 1.05M | [S7] |

Reading cached input costs a twentieth of fresh input on both vendors' mid-tier models ($0.10 per million)
[S3][S7]. That discount drives the cost per run in T3.

### Open-weight candidates

Eight models were examined in full. All support tool calling and all have a vLLM recipe [S29].

| Model | Licence | Weights | Smallest AWS fit | Context window | Terminal-Bench 4.1 (Vals) |
| --- | --- | --- | --- | --- | --- |
| Kimi K3.1 Pro [S21] | Custom | 1.56 TB | 8 B300 GPUs, $142.42/h | 1M | 64.14% |
| DeepSeek-V4.1-Flash-1214 [S22] | MIT | 510 GB | 8 H200 GPUs, $63.30/h | 1M | 44.95% |
| GLM-5.4 [S23] | Custom | 757 GB | 8 H200 GPUs, limited context | 1M | 39.90% |
| GLM-5.3-Flash [S24] | MIT | 328 GB | 8 H100 GPUs, $55.04/h | 1M | 37.37% |
| MiniMax-M3.1-Flash [S25] | Custom | 252 GB | 8 H100 GPUs, $55.04/h | 1M | 25.76% |
| Qwen4-35B-A3B [S26] | Apache-2.0 | 60 GB | 1 GPU of 96 GB, $3.36/h | 1M | no row (21.7% on [S19]) |
| Nemotron 3.5 Super VL [S27] | OpenMDW-1.1 | 75 GB | 1 GPU of 96 GB, $3.36/h | 1M | 0.00% |
| gpt-oss-120b [S28] | Apache-2.0 | 65 GB | 1 H100 GPU, $6.88/h | 131K | no row |

For comparison, on the same board: GPT-6.3 Astra 71.72%, Claude Opus 5.6 67.17%, Claude Fable 5.2 66.16%,
Claude Sonnet 5.6 62.63%, GPT-6.2 Sol 58.08% [S17]. Instance prices are from [S10].

The cost model uses two of these: Qwen4-35B-A3B as the one-GPU model and DeepSeek-V4.1-Flash-1214 as the
eight-GPU model. Both carry licences with no commercial conditions. Kimi K3.1 Pro is the only open-weight model
in the closed models' range, and one replica costs about $104,000 a month before any customer uses it (DERIVED:
$142.416 × 730 [S10]; the instance type is documented by AWS for its predecessor, not for K3.1 Pro [S41]).

Not open at the research date: MiniMax M4 (weights promised, not released) [S25].

### Licences: open weights versus open source

"Open weights" means the model files can be downloaded. It does not mean an open-source licence.

- **Open-source licence text, no commercial conditions.** DeepSeek-V4.1-Flash-1214 and GLM-5.3-Flash (MIT)
  [S22][S24]; Qwen4-35B-A3B and gpt-oss-120b (Apache-2.0) [S26][S28].
- **Custom licence with conditions on hosting.** Kimi K3.1 Pro: a model-as-a-service business above $20M revenue
  needs a separate agreement [S21]. GLM-5.4: security review above $1B revenue [S23]. MiniMax-M3.1-Flash:
  mandatory "Built with" badge, notice by email, authorisation above $20M revenue, and a ban on military use [S25].
- **Permissive but not a standard open-source licence.** Nemotron 3.5 (OpenMDW-1.1) [S27].

These are readings of the licence text, not legal advice. Whether each licence is approved by the Open Source
Initiative was not checked on its site.

### Hardware, VRAM and quantisation

VRAM is the GPU memory the weights and working memory must fit in. Quantisation stores weights at lower
precision to shrink them.

- **Most large models already ship quantised.** Kimi K3.1 Pro (1.56 TB), DeepSeek V4.1 Flash (510 GB) and
  MiniMax M3.1 Flash (252 GB) are released only in 4-bit or 8-bit formats. Community re-quantisations save little
  or nothing [S21][S22][S25].
- **One-GPU models.** Qwen4-35B-A3B needs 39.7 GB of VRAM at 8-bit (FP8) and keeps a 20 GB lookup table in
  ordinary memory [S26]. Nemotron's 4-bit build is 75 GB and fits one 96 GB card [S27]. gpt-oss-120b is 65 GB
  and fits one 80 GB card [S28].
- **Serving software is immature.** The vLLM recipes for Kimi, GLM-5.4, MiniMax and Qwen4 each require a vLLM
  version that has not been released, only nightly builds [S29].
- **Amazon Bedrock is a partial shortcut.** Bedrock sells Kimi K3.1 Pro at $4.40 / $22.00 and GLM 5.4 at
  $1.54 / $4.84 per million tokens through its US routing profile [S13]. Kimi on Bedrock costs more per token
  than Claude Sonnet 5.6 direct. Bedrock's import feature accepts only models under 200 GB with under 128K of
  context, which among these candidates means gpt-oss-120b alone [S16].

### Latency and quality trade-offs

- **Quality.** The one-GPU models score a third or less of Claude Sonnet 5.6 on Terminal-Bench 4.1 (21.7%
  against 62.63%); the MIT-licensed eight-GPU model scores about 70% of it (44.95%) [S17][S19].
- **Speed of a single request.** Qwen4-35B-A3B: 204 tokens a second on a 96 GB card [S30], 330 on an H200
  [S40]. GLM-5.3-Flash: 213 on eight H100s [S30].
- **Speed under load.** Qwen4-35B-A3B: about 2,660 tokens a second across 64 concurrent requests on one H200
  [S40]. DeepSeek V4.1 Flash: 2,222 at 16 concurrent requests on eight B200s [S40]. No figure was found for
  DeepSeek or Kimi on the H100 or H200 machines AWS sells most widely.
- **Whole-task time.** Third-party runs of a repository task took 3 to 10 minutes per test on hosted models [S20].
- **Trade-off.** A weaker model needs more attempts per accepted result. The customer waits through each failure,
  so the cost table understates the damage.

### Benchmark evidence and comparability

Only one current benchmark runs every model through one harness: Terminal-Bench 4.1 as run by Vals AI
(mini-SWE-agent, three repeats, updated 2026-12-22) [S17]. The table above uses that column alone.

Scores from different sources are not comparable, and this document does not claim equivalence from them:

- **Vendors disagree with each other.** Anthropic reports Claude Opus 5.6 at 73.0% on Terminal-Bench 4.1 [S4].
  OpenAI's table puts the earlier Opus 5.5 at 65.8% where Anthropic says 69.2% [S4][S8].
- **Independent boards disagree.** DeepSeek V4.1 Flash scores 44.95% on Vals [S17], 55.6% on Artificial Analysis
  [S19] and 57 on the official board under a different harness [S18]. The cause was not established.
- **The old standard is saturated.** Vals retired SWE-bench Verified on 2026-09-01 with open models at 92% to
  96% [S20]. The same model families score 6% to 45% on Terminal-Bench 4.1. The official SWE-bench board holds no
  current model [S42].
- **Vendor harnesses flatter.** Nemotron 3.5 reports 71.1 on SWE-bench Verified in its vendor's harness [S27]
  and 0.00% on Vals Terminal-Bench 4.1 [S17]. DeepSWE is labelled "Flawed" by Epoch [S38].

### Common repository-task evaluation

Proposed, so that the success rates in T3 can be replaced by measurements:

- **Tasks.** 30 changes taken from NeonCore's own history, each with a test that failed before and passed after.
- **Harness.** One for every model. The repository's parity harness already accepts any OpenAI-compatible
  endpoint, which covers vLLM [S37].
- **Runs.** Three per task per model: Claude Sonnet 5.6, GPT-6.2 Sol, Qwen4-35B-A3B, DeepSeek-V4.1-Flash-1214.
- **Recorded.** Tests pass or fail, wall time, input, cached and output tokens, and tokens per second on the GPU.

This evaluation has not been run. It needs GPU instances, and no deployment is authorised by this research.
The only local-model measurement in the repository is from 2026-07-31 on an older 14B model; it records no
hardware and no tokens per second, and scored 0.00 on comprehension and judgement [S37].

## T3 — AWS economics

### Price sources

All AWS prices are us-east-1, USD, Linux, on-demand unless stated, read from the AWS Price List files published
2026-12-24 [S10]. Spot prices are a one-day snapshot from the same date [S11]. Capacity Block and support prices
were read from AWS web pages through a summarising tool and should be clicked through before they are relied
on [S12][S15].

| Item | Price | Source |
| --- | --- | --- |
| g7e.2xlarge, one 96 GB GPU | $3.36312 per hour | [S10] |
| p5en.48xlarge, eight H200 GPUs | $63.296 per hour | [S10] |
| p5.48xlarge, eight H100 GPUs | $55.04 per hour | [S10] |
| p6-b300.48xlarge, eight B300 GPUs | $142.416 per hour | [S10] |
| Fargate ARM | $0.03238 per vCPU-hour, $0.00356 per GB-hour | [S10] |
| NAT gateway | $0.045 per hour, $0.045 per GB | [S10] |
| CloudWatch Logs | $0.50 per GB ingested | [S10] |
| S3 Standard | $0.023 per GB-month | [S10] |

### Scenarios

| Scenario | Customers | Successful tasks per customer per month | GPU utilisation target |
| --- | --- | --- | --- |
| low | 25 | 40 | 20% |
| base | 100 | 100 | 40% |
| high | 1,000 | 250 | 65% |

All nine values are ASSUMED. Concurrency follows from them: the model prints the peak number of sandboxes
running at once (about 1, 13 and 320).

One run is modelled as 1,000,000 input tokens, 90% read from cache, 20,000 output tokens, and 8 minutes of wall
time. The token count and time are rounded from third-party runs [S20]; the cache share is Anthropic's example
[S6]. Anthropic reports about $13 per developer per active day for Claude Code [S6] and OpenAI about $100 to
$200 per developer per month for Codex [S9], which is the same order as the base scenario's $92.75 of tokens per
customer (DERIVED).

The full output of `python3 docs/research/cloud-agents/cost_model.py` follows. Every number in it is DERIVED.

<!-- cost-model-output:start -->
```text
COST MODEL: cloud-hosted coding agents (us-east-1, USD, on-demand, 730 h/month)

1. Baseline regression (hosted plan, 100 customers)
   $19.00 x (1 - 0.036) - $0.30 - $5.14 = $12.876 per customer-month (67.8% gross margin)

2. One attempt (one agent run, successful or not)
   input tokens 1,000,000, of which cache read 90%, cache write 8%; output 20,000
   Claude Sonnet 5.6 tokens        $0.53
   Claude Opus 5.6 tokens          $1.06
   GPT-6.2 Sol tokens              $0.49
   Bedrock open-weight, no cache   $0.16   (gpt-oss-120b, in-Region us-east-1)
   CPU sandbox + logs + NAT        $0.0322   (10.0 min of 2 vCPU / 4 GB Fargate ARM)
   GPU work per attempt            30,000 output-token equivalents
   small replica: $3.3631 per hour = $2,455.08 per month; 1,000 tokens per second (ASSUMED) = 120 attempts per hour when full
   large replica: $63.2960 per hour = $46,206.08 per month; 3,000 tokens per second (ASSUMED) = 360 attempts per hour when full
   shared platform (NAT, orchestrator, registry, keys)  $0.2587 per hour = $188.84 per month

3. Scenarios: monthly cost, cost per successful task, cost per customer
   LOW: 25 customers x 40 successful tasks per month, GPU fleet sized for 20% utilisation
   option                                       attempts GPUs  util  per hour    per month  per task  per customer
   API-backed, customer's own credential           1,750    -     -     $0.39      $287.00     $0.29        $11.48
   API-backed, NeonCore pays tokens                1,750    -     -     $1.66    $1,214.50     $1.21        $48.58
   Self-hosted inference, 1-GPU model              4,200    1    5%     $4.17    $3,043.16     $3.04       $121.73
   Self-hosted inference, 8-GPU model              2,333    1    1%    $69.41   $50,666.30    $50.67     $2,026.65
   Hybrid (1-GPU model first, API on failure)      2,625    1    2%     $4.91    $3,584.19     $3.58       $143.37
   peak concurrent sandboxes (API-backed): 1.3

   BASE: 100 customers x 100 successful tasks per month, GPU fleet sized for 40% utilisation
   option                                       attempts GPUs  util  per hour    per month  per task  per customer
   API-backed, customer's own credential          17,500    -     -     $1.20      $875.55     $0.09         $8.76
   API-backed, NeonCore pays tokens               17,500    -     -    $13.90   $10,150.55     $1.02       $101.51
   Self-hosted inference, 1-GPU model             42,000    2   24%     $9.71    $7,086.63     $0.71        $70.87
   Self-hosted inference, 8-GPU model             23,333    1    9%    $70.47   $51,444.70     $5.14       $514.45
   Hybrid (1-GPU model first, API on failure)     26,250    1   17%    $13.45    $9,820.87     $0.98        $98.21
   peak concurrent sandboxes (API-backed): 12.8

   HIGH: 1,000 customers x 250 successful tasks per month, GPU fleet sized for 65% utilisation
   option                                       attempts GPUs  util  per hour    per month  per task  per customer
   API-backed, customer's own credential         437,500    -     -    $22.06   $16,106.66     $0.06        $16.11
   API-backed, NeonCore pays tokens              437,500    -     -   $339.70  $247,981.66     $0.99       $247.98
   Self-hosted inference, 1-GPU model          1,050,000   19   63%   $121.13   $88,426.59     $0.35        $88.43
   Self-hosted inference, 8-GPU model            583,333    4   55%   $305.04  $222,678.33     $0.89       $222.68
   Hybrid (1-GPU model first, API on failure)    656,250    7   61%   $262.43  $191,571.14     $0.77       $191.57
   peak concurrent sandboxes (API-backed): 319.6

4. Base scenario, where the money goes (per month)
   option                                           tokens         GPU  sandboxes  platform    support
   API-backed, customer's own credential             $0.00       $0.00    $562.92   $240.34     $72.29
   API-backed, NeonCore pays tokens              $9,275.00       $0.00    $562.92   $240.34     $72.29
   Self-hosted inference, 1-GPU model                $0.00   $4,910.16  $1,351.00   $240.34    $585.13
   Self-hosted inference, 8-GPU model                $0.00  $46,206.08    $750.56   $240.34  $4,247.73
   Hybrid (1-GPU model first, API on failure)    $5,962.50   $2,455.08    $844.38   $240.34    $318.58

5. GPU purchase options, base scenario fleet (per month)
   small x2: on-demand $4,910.16; Savings Plan 1y $3,866.75; Savings Plan 3y $2,863.60; spot $4,032.23 to $4,156.04
   large x1: on-demand $46,206.08; Savings Plan 1y $36,387.29; Savings Plan 3y $33,963.01; spot $31,207.50 to $31,543.30

6. Price for a 70% gross margin after Stripe (base scenario)
   option                                       add-on COGS  add-on price  one invoice  per extra task
   API-backed, customer's own credential              $8.76        $33.16       $53.77           $0.33
   API-backed, NeonCore pays tokens                 $101.51       $384.49      $405.10           $3.84
   Self-hosted inference, 1-GPU model                $70.87       $268.43      $289.04           $2.68
   Self-hosted inference, 8-GPU model               $514.45     $1,948.66    $1,969.27          $19.49
   Hybrid (1-GPU model first, API on failure)        $98.21       $372.00      $392.61           $3.72
   one invoice = (cell $5.14 + add-on COGS + $0.30) / (1 - 0.036 - 0.70); add-on lines do not pay the $0.30 again

7. Break-even customers at the base add-on price (COGS plus engineering overhead)
   API-backed, customer's own credential       overhead   $3,750.00 per month -> 157 customers
   API-backed, NeonCore pays tokens            overhead   $3,750.00 per month -> 15 customers
   Self-hosted inference, 1-GPU model          overhead  $11,250.00 per month -> 59 customers
   Self-hosted inference, 8-GPU model          overhead  $15,000.00 per month -> 36 customers
   Hybrid (1-GPU model first, API on failure)  overhead  $15,000.00 per month -> 62 customers

8. Sensitivity, base scenario: cost per successful task
   case                                         api_byo    api_paid  self_small  self_large      hybrid
   base                                           $0.09       $1.02       $0.71       $5.14       $0.98
   usage: half the tokens per attempt             $0.09       $0.55       $0.44       $5.14       $0.68
   usage: double the tokens per attempt           $0.09       $1.94       $0.98       $5.14       $1.58
   usage: 40 tasks per customer                   $0.13       $1.05       $0.88      $12.74       $1.42
   usage: 250 tasks per customer                  $0.07       $1.00       $0.48       $2.11       $0.91
   utilisation: 20% target                        $0.09       $1.02       $0.98       $5.14       $0.98
   utilisation: 65% target                        $0.09       $1.02       $0.44       $5.14       $0.98
   failure: success rates 10 points lower         $0.10       $1.21       $0.81       $5.17       $1.23
   failure: success rates 10 points higher        $0.08       $0.87       $0.40       $5.13       $0.82
   GPU: 1-year Savings Plan rate                  $0.09       $1.02       $0.59       $4.07       $0.93

9. Trial cost per converted customer, trial capped at 20 attempts, 1 in 10 converts
   API-backed, customer's own credential       $6.76
   API-backed, NeonCore pays tokens            $118.06

10. Proposed prices checked against the base scenario
   Cloud runs add-on $29.00 per month with 40 sandbox-hours included; the base customer uses 29.2
   add-on line alone: COGS $8.76, gross margin 66.2%
   Solo $19.00 + add-on on one invoice = $48.00: COGS $13.90, gross margin 66.8%
   overage $0.90 per sandbox-hour: COGS $0.21, gross margin 73.0%
   net profit at 100 customers after engineering overhead: $-1,829.95 per month; break-even at 187 customers
   prepaid model credit sold at list price + 25%: gross margin 16.4%; a 70% margin would need 3.79x list price
```
<!-- cost-model-output:end -->

### GPU replicas and idle capacity

- **Whole machines only.** The model rounds up to whole replicas and never goes below one.
- **Idle capacity is most of the bill at small volume.** In the base scenario the eight-GPU replica runs at 9% of
  its capacity and costs $46,206 per month regardless. In the low scenario it runs at 1%.
- **Throughput is the weakest input.** 1,000 tokens per second for the one-GPU replica and 3,000 for the
  eight-GPU replica are ASSUMED. Published figures exist only for other hardware or for a single request [S30][S40].
  Halving either figure roughly doubles the GPU count at high volume.
- **No standby.** One replica means an outage when it fails. A second one doubles the small-volume GPU bill.
- **Availability.** Large GPU instances are often unobtainable on demand. Capacity Blocks reserve them at
  $47.757 an hour for p5.48xlarge, paid upfront [S12].

### CPU sandboxes

- **Costed design.** One Fargate ARM task of 2 vCPU and 4 GB per run, for 10 minutes (8 minutes of work plus 25%
  for start-up and clean-up, ASSUMED). That is $0.0132 of compute per run [S10].
- **Market check.** Competitors sell the same size at $0.17 to $0.18 per hour [S31]; Fargate costs NeonCore
  $0.079 per hour. Sandbox-only providers charge $0.0504 per vCPU-hour [S33], above Fargate's $0.03238.
- **Cheaper later.** Sandboxes mostly wait on the model; one provider reports a CPU duty cycle near 10% [S34].
  Bedrock AgentCore Runtime does not bill CPU while waiting [S14], and packing many sandboxes onto one
  bare-metal host would cut the cost further. Neither is needed at $0.03 a run.

### Storage, networking, logs and orchestration

Per run: 20 MB of logs ($0.01) and 0.2 GB through the NAT gateway ($0.009), both ASSUMED volumes at [S10] prices.
Per customer: one secret ($0.40) and 5 GB of stored workspace ($0.115). Shared: two NAT gateways, two small
orchestrator instances, an image registry and two encryption keys, $188.84 per month in total (DERIVED).
Orchestration is costed as two m7g.large instances; a managed queue would cost less.

### Retries and failed attempts

The unit is one successful task. Failed attempts are paid for and folded into it.

- **Model failures.** Attempts per success = 1 / success rate. Success rates are ASSUMED: 60% for the API models,
  25% for the one-GPU model, 45% for the eight-GPU model. The API figure sits inside the 38% to 65% range of
  published pull-request merge rates for hosted agents [S35]. The other two scale it by benchmark score [S17].
- **Infrastructure retries.** 5% of attempts are repeated (ASSUMED).
- **Hybrid.** Every task starts on the one-GPU model; a failure is retried on the API.

### Support and engineering overhead

- **AWS support.** 9% of AWS spend, $29 minimum [S15]. The model applies 9% to all spend; above $10,000 a month
  the real rate is 7%, so large fleets are overstated by up to two points.
- **Engineering.** ASSUMED at $15,000 per engineer-month: a quarter of an engineer for the sandbox fleet,
  three-quarters for one-GPU serving, one for eight-GPU serving or hybrid. It is fixed overhead, kept out of
  gross margin and counted in break-even (T4).

### On-demand, committed and spot

The base case is on-demand. Section 5 of the output shows the alternatives for the base fleet.

- **Savings Plan.** A one-year Compute Savings Plan with nothing upfront cuts the GPU rate by 21% on both
  instance types; three years cuts 42% on the small one and 26% on the large one [S10]. It is a commitment to
  pay whether or not customers arrive.
- **Spot.** The one-day snapshot shows 15% to 18% off for the small instance and about 32% off for the large one,
  with only two zones quoting the large one [S11]. Spot instances can be reclaimed at two minutes' notice,
  which ends every run in progress. One day of prices says nothing about availability over a month.
- **Recommendation.** Nothing committed until measured demand fills a replica.

What the tables show, per successful task in the base scenario:

- Sandbox only, customer pays the model: $0.09.
- NeonCore pays for Claude Sonnet 5.6: $1.02. Tokens are 91% of it.
- One-GPU open model: $0.71, with four runs for each success.
- Eight-GPU open model: $5.14, because one machine serves 100 customers at 9% of capacity.
- Hybrid: $0.98, no better than paying for the API outright.

At the high scenario the eight-GPU model ($0.89) drops below the API ($0.99). That crossover depends entirely
on the ASSUMED 3,000 tokens per second and the ASSUMED 45% success rate.

## T4 — Pricing and recommendation

### Gross margin, markup and net profit

Three different things, using the base add-on as the example (cost $8.76, price $29):

- **Gross margin** is what is left of the price after the direct cost of serving that customer: 66% here.
- **Markup** is the price over the cost: $29 / $8.76 = 3.3 times, a 231% markup. A 70% gross margin is a 233%
  markup, not a 70% one.
- **Net profit** is what is left after fixed overhead as well. At 100 customers the add-on loses $1,830 a month
  once a quarter of an engineer is counted.

The formula: price = unit cost / (1 − target gross margin).

Adjusted for card fees, where Stripe takes 3.6% plus $0.30 per invoice [S1]:

    price = (unit cost + $0.30) / (1 − 0.036 − target gross margin)

The $0.30 is charged once per invoice. An add-on billed on the same invoice as Solo does not pay it again, so
its line uses the formula without the $0.30. Engineering is fixed overhead: it does not enter the unit price and
is recovered through volume (Break-even below).

### Plans: subscription, included usage and overages

| Plan | Price | Included | Overage |
| --- | --- | --- | --- |
| Solo (baseline, unchanged) [S1] | $19 a month | Agents on the customer's machines | None |
| Cloud runs add-on (proposed) | $29 a month | 40 sandbox-hours; customer's own model sign-in | $0.90 per sandbox-hour |
| Model credit (not recommended yet) | Prepaid | Tokens at list price plus 25% | Top-up only |

- **Bill time, not tasks.** NeonCore's cost follows sandbox time. A success-based price would make NeonCore
  carry the model's failure rate, which it does not control.
- **The allowance fits.** The base customer uses 29.2 sandbox-hours; 40 leaves room.
- **Overage margin.** $0.90 per sandbox-hour against a $0.21 cost is a 73% gross margin. Warp charges $3.00 to
  $3.50 per agent-hour including the model [S31].
- **Trial.** Cap cloud runs at 20 per trial. At one conversion in ten that costs $6.76 per converted customer
  with the customer's credential, and $118.06 if NeonCore paid for tokens.
- **Model credit.** Reselling tokens at a 70% margin needs 3.79 times list price, while a competitor advertises
  no markup on model prices [S32]. At list plus 25% the margin is 16%. It is a convenience feature at best, and it
  depends on the vendor-terms answer in T1.

### Break-even

Break-even volume is the number of customers at which the add-on covers its own cost and its engineering overhead.

- **Proposed add-on at $29.** 187 customers, with $3,750 a month of engineering (DERIVED).
- **At the price that yields exactly 70% ($33.16).** 157 customers.
- **Other options.** Section 7 of the output lists them at their own 70% prices. Those prices are $268 to $1,949
  a month, so the customer counts there are arithmetic, not a market.

### Sensitivity

From section 8 of the output, cost per successful task in the base scenario:

- **Usage.** Doubling the tokens per run nearly doubles the NeonCore-pays cost ($1.02 to $1.94) and leaves the
  customer-credential option unchanged at $0.09. Fewer tasks per customer hurt the GPU options most: the
  eight-GPU model goes from $5.14 to $12.74 at 40 tasks.
- **Utilisation.** Only self-hosting is exposed. The one-GPU model ranges from $0.44 at a 65% target to $0.98
  at 20%.
- **Failure.** Ten points off every success rate raises the NeonCore-pays cost from $1.02 to $1.21 and hybrid
  from $0.98 to $1.23. The customer-credential option moves by one cent.

The customer-credential option is the only one whose cost is insensitive to all three.

### Comparison with the baseline price

The baseline price is verified: Solo at $19 a month [S1].

- **Incremental price.** $29 on top, $48 in total, at a 66.8% gross margin on the combined invoice against 67.8%
  for Solo alone.
- **Against the plan's own ladder.** $48 sits one dollar under the planned Team price of $49 per user [S1]. The
  two need to be positioned together.
- **Against the market.** Hosted-agent plans that include the model cluster at $20, $100 and $200 a month [S32].
  NeonCore's $48 does not include the model, so the customer's real monthly cost is $48 plus their Claude or
  ChatGPT plan.

### Target customer

A Solo customer who already pays for Claude Code or Codex and wants runs to continue while their laptop is
closed, or more runs in parallel than one machine allows. This matches the plan's Solo buyer and needs no new
sales motion. The buyer for a self-hosted model is a different one, a team that cannot send code to a model
vendor; the plan's open decision 5 (target buyer) [S1] would have to choose that customer first.

### Phased rollout and go/no-go gates

Thresholds are proposals for the owner to set.

| Gate | Question | Go if | No-go means |
| --- | --- | --- | --- |
| Gate 0 | Do the vendors' terms allow it? | Written confirmation from Anthropic and OpenAI | Stop; offer only API-key sign-in |
| Gate 1 | Does one run work headless in a sandbox? | Measured cost per run at or under $0.05; run isolated per customer | Redesign before any customer |
| Gate 2 | Will customers pay? | 25 paying customers at $29 with median use under 40 sandbox-hours | Reprice or drop |
| Gate 3 | Is an open model good enough? | Common evaluation run; open model succeeds at 80% or more of the API rate and reaches the ASSUMED tokens per second | No self-hosting |
| Gate 4 | Is there demand for NeonCore-paid tokens? | Customers ask for it and Gate 0 covers resale | Stay customer-credential only |

Phases: Gate 0 now, at no cost. Gate 1 after the plan's Phase 2. Gate 2 as a paid beta. Gate 3 as a bounded
test on rented GPUs, stopped the moment the evaluation finishes. Gate 4 last.

### Reconciling the three options

| Option | Cost per successful task (base) | Verdict |
| --- | --- | --- |
| API-backed, customer credential | $0.09 | **Recommended.** Cheapest, insensitive to usage and failure, keeps the plan's "AI is not our cost" |
| API-backed, NeonCore pays | $1.02 | Not yet. Ten times the cost, needs metering NeonCore lacks, cannot carry a normal margin |
| Self-hosted inference | $0.71 one GPU, $5.14 eight GPUs | Not yet. Quality gap is large [S17], throughput is ASSUMED, serving software is pre-release [S29] |
| Hybrid | $0.98 | No. Pays for both and saves nothing while the open model fails three runs in four |

Self-hosting becomes worth a second look only if Gate 3 measures an open model close to the API models on
NeonCore's own tasks, and volume reaches the high scenario. Open-weight models are also sold per token by
others at $0.15 to $2.00 per million input tokens [S39], which would test demand for an open model with no GPU
fleet at all.

## Limitations

- The common evaluation has not been run; success rates for all models are ASSUMED.
- Self-hosted throughput is ASSUMED; no figure exists for the chosen models on the chosen AWS hardware.
- Tasks per customer are ASSUMED; NeonCore has no cloud usage data.
- The vendor-terms question is open and could remove the recommended option.
- Stripe's fee is taken from the plan [S1], not from Stripe's page.
- Capacity Block, AgentCore and support prices came through a summarising tool [S12][S14][S15].
- Spot prices are a single day [S11].
- The application test suite (`npm test --workspaces --if-present`) fails in this checkout and in a clean
  archive of commit `d007c8be` for reasons unrelated to this research; see the STATE document. This research
  changes no application code.

## Sources

- [S1] NeonCore SaaS Plan, prepared 2026-12-23, private. https://claude.ai/artifact/MTj6yULk6nAbR96rQ89W5R (accessed 2026-12-24)
- [S2] Anthropic, models overview. https://platform.claude.com/docs/en/about-claude/models/overview (accessed 2026-12-24)
- [S3] Anthropic, pricing. https://platform.claude.com/docs/en/about-claude/pricing (accessed 2026-12-24)
- [S4] Anthropic, Claude Opus 5.6 announcement. https://www.anthropic.com/news/claude-opus-5-6 (accessed 2026-12-24)
- [S5] Anthropic, Claude Code legal and compliance. https://code.claude.com/docs/en/legal-and-compliance (accessed 2026-12-24)
- [S6] Anthropic, Claude Code costs. https://code.claude.com/docs/en/costs (accessed 2026-12-24)
- [S7] OpenAI, API pricing. https://developers.openai.com/api/docs/pricing (accessed 2026-12-24)
- [S8] OpenAI, GPT-6.3 Astra announcement. https://openai.com/index/introducing-gpt-6-3-astra/ (accessed 2026-12-24)
- [S9] OpenAI, Codex rate card. https://help.openai.com/en/articles/20001106-codex-rate-card (accessed 2026-12-24)
- [S10] AWS Price List bulk files, us-east-1, EC2 version 20261224013942 (EC2, Savings Plans, Fargate, S3, NAT, CloudWatch, Secrets Manager, KMS, ECR, Bedrock). https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/us-east-1/index.csv (accessed 2026-12-24)
- [S11] AWS EC2 spot price history, us-east-1, read with `aws ec2 describe-spot-price-history`. https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_DescribeSpotPriceHistory.html (accessed 2026-12-24)
- [S12] AWS, EC2 Capacity Blocks pricing. https://aws.amazon.com/ec2/capacityblocks/pricing/ (accessed 2026-12-24)
- [S13] AWS, Amazon Bedrock pricing. https://aws.amazon.com/bedrock/pricing/ (accessed 2026-12-24)
- [S14] AWS, Bedrock AgentCore pricing. https://aws.amazon.com/bedrock/agentcore/pricing/ (accessed 2026-12-24)
- [S15] AWS, Support plan pricing. https://aws.amazon.com/premiumsupport/pricing/ (accessed 2026-12-24)
- [S16] AWS, Bedrock Custom Model Import. https://docs.aws.amazon.com/bedrock/latest/userguide/model-customization-import-model.html (accessed 2026-12-24)
- [S17] Vals AI, Terminal-Bench 4.1, updated 2026-12-22. https://www.vals.ai/benchmarks/terminal-bench-4-1 (accessed 2026-12-24)
- [S18] Terminal-Bench 4.1 official leaderboard. https://www.tbench.ai/leaderboard/terminal-bench/4.1 (accessed 2026-12-24)
- [S19] Artificial Analysis, open-source models. https://artificialanalysis.ai/models/open-source (accessed 2026-12-24)
- [S20] Vals AI, SWE-bench Verified, archived 2026-09-01. https://www.vals.ai/benchmarks/swebench (accessed 2026-12-24)
- [S21] Moonshot AI, Kimi K3.1 Pro model card and licence. https://huggingface.co/moonshotai/Kimi-K3.1-Pro (accessed 2026-12-24)
- [S22] DeepSeek, DeepSeek-V4.1-Flash-1214 model card and licence. https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1214 (accessed 2026-12-24)
- [S23] Z.ai, GLM-5.4 licence and guide. https://huggingface.co/zai-org/GLM-5.4/blob/main/LICENSE and https://docs.z.ai/guides/llm/GLM-5.4 (accessed 2026-12-24)
- [S24] Z.ai, GLM-5.3-Flash model card and licence. https://huggingface.co/zai-org/GLM-5.3-Flash (accessed 2026-12-24)
- [S25] MiniMax, MiniMax-M3.1-Flash model card and licence; M4 repository. https://huggingface.co/MiniMaxAI/MiniMax-M3.1-Flash and https://github.com/MiniMax-AI/MiniMax-M4 (accessed 2026-12-24)
- [S26] Alibaba, Qwen4-35B-A3B model card and licence. https://huggingface.co/Qwen/Qwen4-35B-A3B (accessed 2026-12-24)
- [S27] NVIDIA, Nemotron 3.5 Super VL model cards; OpenMDW-1.1. https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Super-VL-120B-A12B-NVFP4 and https://openmdw.ai/license/1-1/ (accessed 2026-12-24)
- [S28] OpenAI, gpt-oss-120b model card. https://huggingface.co/openai/gpt-oss-120b (accessed 2026-12-24)
- [S29] vLLM recipes. https://recipes.vllm.ai/ (accessed 2026-12-24)
- [S30] SGLang cookbook. https://docs.sglang.io/cookbook/autoregressive/Qwen/Qwen4-35B-A3B and https://docs.sglang.io/cookbook/autoregressive/GLM/GLM-5.3-Flash (accessed 2026-12-24)
- [S31] Warp pricing; Amp pricing. https://www.warp.dev/pricing (accessed 2026-12-24)
- [S32] Hosted-agent plans: Devin, Factory, Kiro. https://devin.ai/pricing https://factory.com/pricing https://kiro.dev/pricing/ (accessed 2026-12-24)
- [S33] E2B pricing. https://e2b.dev/pricing (accessed 2026-12-24)
- [S34] Vercel Sandbox pricing. https://vercel.com/docs/sandbox/pricing (accessed 2026-12-24)
- [S35] AIDev: pull-request merge rates of coding agents. https://arxiv.org/html/2507.15003v1 (accessed 2026-12-24)
- [S36] NeonCore repository, read-only: `server/src/types.ts`, `agent/relay/index.js`, `agent/runner/index.js`, `server/src/lib/auth.ts`, `server/src/db.ts`, `agent/hooks/reporter.py`, `server/src/lib/cleanup-scheduler.ts` (accessed 2026-12-24)
- [S37] NeonCore repository: `docs/measured-profile-qwen2.5-coder-14b.json`, `eval/README.md` (accessed 2026-12-24)
- [S38] DeepSWE leaderboard and Epoch's note. https://deepswe.datacurve.ai and https://epoch.ai/benchmarks/deepswe (accessed 2026-12-24)
- [S39] Open-weight models sold per token. https://fireworks.ai/pricing and https://deepinfra.com/pricing (accessed 2026-12-24)
- [S40] Self-hosted throughput reports. https://huggingface.co/blog/qwen4 and https://docs.vultr.com/models/deepseek-v41/deepseek-v4.1-flash-1214.md (accessed 2026-12-24)
- [S41] AWS, deploying Kimi K3 on SageMaker HyperPod and EKS. https://aws.amazon.com/blogs/machine-learning/deploying-kimi-k3-on-amazon-sagemaker-hyperpod-and-amazon-eks/ (accessed 2026-12-24)
- [S42] SWE-bench official leaderboard data. https://raw.githubusercontent.com/SWE-bench/swe-bench.github.io/master/data/leaderboards.json (accessed 2026-12-24)
