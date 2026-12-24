#!/usr/bin/env python3
"""Cost model for cloud-hosted coding agents (T3/T4 of docs/progress/cloud-agents.md).

Every number comes from assumptions.json next to this file; nothing is hard-coded here
except arithmetic. Standard library only.

    python3 docs/research/cloud-agents/cost_model.py           # print the tables
    python3 docs/research/cloud-agents/cost_model.py --check   # arithmetic self-check

Unit of comparison: one SUCCESSFUL task (an agent run on a repository that ends in an
accepted result). Failed attempts and infrastructure retries are paid for and are
folded into the cost of the successes.
"""
import json
import math
import sys
from pathlib import Path

RAW = json.loads((Path(__file__).resolve().parent / "assumptions.json").read_text())
ENTRIES = {k: v for k, v in RAW.items() if not k.startswith("_")}
SCENARIOS = ("low", "base", "high")
OPTIONS = ("api_byo", "api_paid", "self_small", "self_large", "hybrid")
LABEL = {
    "api_byo": "API-backed, customer's own credential",
    "api_paid": "API-backed, NeonCore pays tokens",
    "self_small": "Self-hosted inference, 1-GPU model",
    "self_large": "Self-hosted inference, 8-GPU model",
    "hybrid": "Hybrid (1-GPU model first, API on failure)",
}


def A(key):
    return ENTRIES[key]["value"]


def baseline_margin(price, cell):
    """Dollars kept per customer-month after Stripe and the tenant cell."""
    return price * (1 - A("stripe_pct")) - A("stripe_fixed") - cell


def invoice_price(cogs, gm, fixed_fee=True):
    """Price whose gross margin after Stripe is exactly gm.

    gross margin = (price*(1 - stripe_pct) - stripe_fixed - cogs) / price
    An add-on line on an existing invoice passes fixed_fee=False: the $0.30 is charged
    once per invoice, not once per line.
    """
    fee = A("stripe_fixed") if fixed_fee else 0.0
    return (cogs + fee) / (1 - A("stripe_pct") - gm)


def gross_margin(price, cogs, fixed_fee=True):
    fee = A("stripe_fixed") if fixed_fee else 0.0
    return (price * (1 - A("stripe_pct")) - fee - cogs) / price


def api_token_cost(prefix, input_tokens=None):
    """Model spend for one attempt at list price, with prompt caching."""
    tin = A("input_tokens_per_attempt") if input_tokens is None else input_tokens
    out = tin * A("output_to_input_ratio")
    read = tin * A("cache_read_share")
    write = tin * A("cache_write_share")
    fresh = tin - read - write
    return (read * A(prefix + "_cache_read") + write * A(prefix + "_cache_write")
            + fresh * A(prefix + "_input") + out * A(prefix + "_output")) / 1e6


def flat_token_cost(price_in, price_out, input_tokens=None):
    """Model spend for one attempt on a per-token endpoint with no caching discount."""
    tin = A("input_tokens_per_attempt") if input_tokens is None else input_tokens
    return (tin * price_in + tin * A("output_to_input_ratio") * price_out) / 1e6


def sandbox_cost():
    """AWS spend for one attempt's CPU sandbox, logs and NAT traffic (before support)."""
    hours = hours_per_attempt()
    compute = hours * (A("sandbox_vcpu") * A("fargate_arm_vcpu_hour") + A("sandbox_gb") * A("fargate_arm_gb_hour"))
    logs = A("log_gb_per_attempt") * A("cloudwatch_ingest_gb")
    nat = A("nat_gb_per_attempt") * A("nat_data_gb")
    return compute + logs + nat


def decode_equiv_tokens(input_tokens=None):
    """GPU work for one attempt, expressed in output-token equivalents."""
    tin = A("input_tokens_per_attempt") if input_tokens is None else input_tokens
    uncached = tin * (1 - A("cache_read_share"))
    return tin * A("output_to_input_ratio") + uncached / A("prefill_speedup")


def replicas_needed(attempts_month, tps, util, input_tokens=None, peak=False):
    """Whole GPU replicas, never below the floor.

    Average-sized (default): enough for the monthly average load at the target utilisation.
    Peak-sized: enough for the average load times peak_to_average with the replicas full.
    """
    load = attempts_month * decode_equiv_tokens(input_tokens) / (A("hours_per_month") * 3600)
    need = load * A("peak_to_average") / tps if peak else load / (tps * util)
    return max(A("min_gpu_replicas"), math.ceil(need - 1e-9)), load


def platform_fixed():
    """Shared AWS services the sandbox fleet needs regardless of volume, per month."""
    h = A("hours_per_month")
    return (A("nat_gateways") * A("nat_gateway_hour") * h
            + A("orchestrator_nodes") * A("m7g_large_hour") * h
            + A("ecr_gb") * A("ecr_gb_month") + A("kms_keys") * A("kms_key_month"))


def support_fee(aws_spend):
    """AWS Business Support+ for one account: marginal tiers, never below the minimum."""
    fee, floor = 0.0, 0.0
    for i in (1, 2, 3):
        band = A(f"aws_support_band_{i}")
        fee += max(0.0, min(aws_spend, band) - floor) * A(f"aws_support_rate_{i}")
        floor = band
    fee += max(0.0, aws_spend - floor) * A("aws_support_rate_4")
    return max(A("aws_support_min"), fee)


def hours_per_attempt():
    """Sandbox-hours one attempt occupies: the agent's wall time plus start-up and clean-up."""
    return A("wall_minutes_per_attempt") * A("sandbox_overhead_factor") / 60


def evaluate(option, customers, tasks, util, over=None):
    """Monthly cost of one option at a given volume. `over` overrides assumptions for sensitivity."""
    o = over or {}
    tin = o.get("input_tokens", A("input_tokens_per_attempt"))
    d = o.get("p_delta", 0.0)  # shift every success rate by this many points
    p_api = min(1.0, max(0.01, o.get("p_api", A("p_success_api")) + d))
    key = "p_success_self_large" if option == "self_large" else "p_success_self_small"
    p_self = o["p_self"] if "p_self" in o else min(1.0, max(0.01, A(key) + d))
    retry = 1 + A("infra_retry_rate")
    successes = customers * tasks
    sandbox = sandbox_cost()
    c_api = o["token_cost"] if "token_cost" in o else api_token_cost("sonnet", tin)

    api_attempts = self_attempts = 0.0
    if option in ("api_byo", "api_paid"):
        api_attempts = successes * retry / p_api
    elif option in ("self_small", "self_large"):
        self_attempts = successes * retry / p_self
    else:  # hybrid: every task starts on the self-hosted model; a failure escalates to the API
        p_api = o.get("p_fallback", p_api)  # success of the API on a task the local model failed
        q = p_self + (1 - p_self) * p_api
        self_attempts = successes * retry / q
        api_attempts = self_attempts * (1 - p_self)
    attempts = api_attempts + self_attempts

    tokens = api_attempts * c_api if option in ("api_paid", "hybrid") else 0.0
    gpu = replicas = load = cap = 0.0
    if self_attempts:
        size = "large" if option == "self_large" else "small"
        cap = o.get("gpu_tps", A(f"gpu_{size}_tokens_per_second")) * o.get("tps_factor", 1.0)
        replicas, load = replicas_needed(self_attempts, cap, util, tin, o.get("fleet") == "peak")
        hour = o["gpu_hour"] if "gpu_hour" in o else A(f"gpu_{size}_sp1y_hour" if o.get("sp1y") else f"gpu_{size}_hour")
        gpu = replicas * hour * A("hours_per_month")
    per_customer_aws = customers * (A("secret_month") + A("workspace_gb") * A("s3_gb_month"))
    aws = attempts * sandbox + gpu + platform_fixed() + per_customer_aws
    support = support_fee(aws)
    total = aws + support + tokens
    peak_ratio = (load * A("peak_to_average") / (replicas * cap)) if replicas else 0.0
    return {
        "option": option, "customers": customers, "tasks": tasks, "successes": successes,
        "attempts": attempts, "api_attempts": api_attempts, "self_attempts": self_attempts,
        "tokens": tokens, "gpu": gpu, "replicas": replicas,
        "gpu_util": (load / (replicas * cap)) if replicas else 0.0,
        "sandbox": attempts * sandbox, "platform": platform_fixed() + per_customer_aws,
        "support": support, "total": total,
        "per_task": total / successes, "per_customer": total / customers,
        "per_hour": total / A("hours_per_month"),
        "peak_sessions": attempts / A("hours_per_month") * hours_per_attempt() * A("peak_to_average"),
        # GPU load at peak over installed capacity; above 1 the fleet queues
        "peak_ratio": peak_ratio,
        # fluid queue: work arriving as the peak ends waits (ratio - 1) x the peak's length
        "peak_wait_hours": max(0.0, peak_ratio - 1) * A("peak_hours_per_day"),
    }


def scenario(name):
    return A(f"customers_{name}"), A(f"tasks_per_customer_{name}"), A(f"gpu_utilisation_{name}")


def net_profit(option, customers, tasks, util, revenue_per_customer, over=None):
    r = evaluate(option, customers, tasks, util, over)
    revenue = customers * revenue_per_customer * (1 - A("stripe_pct"))
    return revenue - r["total"] - A(f"eng_fte_{option}") * A("eng_loaded_month")


def break_even(option, tasks, util, revenue_per_customer, over=None):
    """First customer count at which revenue covers COGS and engineering overhead.

    Every count from 1 to the scan limit is tested, because whole GPU replicas make cost
    jump and profit can fall back below zero after the first break-even. Returns
    (first, dips, last_dip): the first profitable count, how many later counts lose money
    again, and the largest of those.
    """
    first, dips, last_dip = None, 0, None
    for n in range(1, int(A("break_even_scan_limit")) + 1):
        ok = net_profit(option, n, tasks, util, revenue_per_customer, over) >= 0
        if ok and first is None:
            first = n
        elif not ok and first is not None:
            dips, last_dip = dips + 1, n
    return first, dips, last_dip


def break_even_bisect(option, tasks, util, revenue_per_customer):
    """Binary search for the same number. Valid only when profit rises with every customer; --check compares it."""
    lo, hi = 1, int(A("break_even_scan_limit"))
    if net_profit(option, hi, tasks, util, revenue_per_customer) < 0:
        return None
    while lo < hi:
        mid = (lo + hi) // 2
        if net_profit(option, mid, tasks, util, revenue_per_customer) >= 0:
            hi = mid
        else:
            lo = mid + 1
    return lo


def be_text(be):
    first, dips, last_dip = be
    if first is None:
        return f"not reached below {A('break_even_scan_limit'):,} customers"
    tail = "no later loss" if not dips else f"loses money again at {dips} later counts, the last at {last_dip:,}"
    return f"{first:,} customers ({tail})"


def addon_case(sandbox_hours, customers, util):
    """The customer-credential add-on when every customer uses this many sandbox-hours a month."""
    attempts = sandbox_hours / hours_per_attempt()
    tasks = attempts * A("p_success_api") / (1 + A("infra_retry_rate"))
    revenue = A("addon_price") + max(0.0, sandbox_hours - A("addon_included_sandbox_hours")) * A("overage_sandbox_hour")
    r = evaluate("api_byo", customers, tasks, util)
    return {
        "attempts": attempts, "tasks": tasks, "revenue": revenue, "cogs": r["per_customer"],
        "gm": gross_margin(revenue, r["per_customer"], False),
        "net": net_profit("api_byo", customers, tasks, util, revenue),
        "break_even": break_even("api_byo", tasks, util, revenue),
    }


# open-weight models bought per token from a host, NeonCore paying (section 12)
MANAGED = ("deepseek", "glm", "kimi", "qwen")
MANAGED_LABEL = {
    "deepseek": "DeepSeek V4.1 Flash 1214 (Baseten)",
    "glm": "GLM-5.4 (Baseten)",
    "kimi": "Kimi K3.1 Pro (Baseten)",
    "qwen": "Qwen4-35B-A3B (Alibaba Cloud)",
}


def open_token_cost(model, cache_share=None):
    """Model spend for one run on a third-party host. Input the host does not serve from cache is billed as input."""
    c = A("open_cache_read_share") if cache_share is None else cache_share
    tin = A("input_tokens_per_attempt")
    return (tin * c * A(model + "_cache_read") + tin * (1 - c) * A(model + "_input")
            + tin * A("output_to_input_ratio") * A(model + "_output")) / 1e6


def managed_over(model, cache_share=None, p=None):
    """Overrides that turn the NeonCore-pays option into one served by this open-weight model."""
    return {"p_api": A("p_success_open_" + model) if p is None else p, "token_cost": open_token_cost(model, cache_share)}


def managed_case(model, sandbox_hours, customers, util, cache_share=None, p=None):
    """The model-included plan when every customer uses this many sandbox-hours a month."""
    over = managed_over(model, cache_share, p)
    attempts = sandbox_hours / hours_per_attempt()
    tasks = attempts * over["p_api"] / (1 + A("infra_retry_rate"))
    revenue = A("managed_price") + max(0.0, sandbox_hours - A("managed_included_sandbox_hours")) * A("managed_overage_sandbox_hour")
    r = evaluate("api_paid", customers, tasks, util, over)
    return {
        "attempts": attempts, "tasks": tasks, "revenue": revenue, "cogs": r["per_customer"],
        "gm": gross_margin(revenue, r["per_customer"], False),
        "net": net_profit("api_paid", customers, tasks, util, revenue, over),
        "break_even": break_even("api_paid", tasks, util, revenue, over),
    }


def hours_for(tasks, p):
    """Sandbox-hours a customer needs for this many successful tasks at success rate p."""
    return tasks * (1 + A("infra_retry_rate")) / p * hours_per_attempt()


def task_cogs(model):
    """Marginal cost of one more successful task on a per-token open-weight model."""
    run = open_token_cost(model) + sandbox_cost() * (1 + A("aws_support_rate_1"))
    return run * (1 + A("infra_retry_rate")) / A("p_success_open_" + model)


def plan_terms(model, gm):
    """A per-task plan at managed_price, sold as a line on the Solo invoice (no second $0.30).

    Returns the successful tasks it can include and the price of an extra task, at margin gm and at cost.
    """
    n, _, u = scenario("base")
    unit = task_cogs(model)
    fixed = evaluate("api_paid", n, 0.0001, u, managed_over(model))["per_customer"]  # platform share with no usage
    room = A("managed_price") * (1 - A("stripe_pct") - gm) - fixed
    included = max(0, math.floor(room / unit + 1e-9))
    cents = lambda x: math.ceil(x * 100 - 1e-9) / 100  # extras are billed in whole cents, rounded up
    return included, cents(unit / (1 - A("stripe_pct") - gm)), cents(unit / (1 - A("stripe_pct"))), fixed


def plan_bill(model, tasks, gm, at_cost=False):
    included, rate, cost_rate, _ = plan_terms(model, gm)
    return A("managed_price") + max(0, tasks - included) * (cost_rate if at_cost else rate)


def crossover(model, gm, ref, at_cost=False):
    """Most successful tasks a month at which Solo plus the per-task plan still costs less than ref."""
    t = 0
    while A("price_solo") + plan_bill(model, t + 1, gm, at_cost) < ref and t < 100000:
        t += 1
    return t if A("price_solo") + plan_bill(model, 0, gm, at_cost) < ref else None


def kimi_selfhost_over(tps=None, p=None):
    return {"p_self": A("p_success_open_kimi") if p is None else p, "gpu_hour": A("gpu_kimi_hour"),
            "gpu_tps": A("gpu_kimi_tokens_per_second") if tps is None else tps, "fleet": "peak"}


def money(x):
    return f"${x:,.2f}"


def report():
    out = []
    w = out.append
    h = A("hours_per_month")
    gm = A("target_gross_margin")

    w("COST MODEL: cloud-hosted coding agents (us-east-1, USD, on-demand, 730 h/month)")
    w("")
    w("1. Baseline regression (hosted plan, 100 customers)")
    m = baseline_margin(A("price_solo"), A("cell_cost_base"))
    w(f"   $19.00 x (1 - 0.036) - $0.30 - $5.14 = ${m:.3f} per customer-month ({m / A('price_solo'):.1%} gross margin)")
    w("")

    w("2. One attempt (one agent run, successful or not)")
    w(f"   input tokens {A('input_tokens_per_attempt'):,.0f}, of which cache read {A('cache_read_share'):.0%}, "
      f"cache write {A('cache_write_share'):.0%}; output {A('input_tokens_per_attempt') * A('output_to_input_ratio'):,.0f}")
    w(f"   Claude Sonnet 5.6 tokens        {money(api_token_cost('sonnet'))}")
    w(f"   Claude Opus 5.6 tokens          {money(api_token_cost('opus'))}")
    w(f"   GPT-6.2 Sol tokens              {money(api_token_cost('sol'))}")
    long_sol = api_token_cost("sol_long")
    w(f"   GPT-6.2 Sol, long-context rates {money(long_sol)}   (if every request exceeded {A('long_context_threshold'):,} input tokens)")
    w(f"   Bedrock open-weight, no cache   {money(flat_token_cost(A('bedrock_open_input'), A('bedrock_open_output')))}"
      f"   ({ENTRIES['bedrock_open_input']['note']})")
    w(f"   CPU sandbox + logs + NAT        ${sandbox_cost():.4f}   "
      f"({A('wall_minutes_per_attempt') * A('sandbox_overhead_factor'):.1f} min of {A('sandbox_vcpu')} vCPU / {A('sandbox_gb')} GB Fargate ARM)")
    w(f"   GPU work per attempt            {decode_equiv_tokens():,.0f} output-token equivalents")
    for size in ("small", "large"):
        cap = A(f"gpu_{size}_tokens_per_second")
        w(f"   {size} replica: ${A(f'gpu_{size}_hour'):.4f} per hour = {money(A(f'gpu_{size}_hour') * h)} per month; "
          f"{cap:,.0f} tokens per second (ASSUMED) = {cap * 3600 / decode_equiv_tokens():,.0f} attempts per hour when full")
    w(f"   shared platform (NAT, orchestrator, registry, keys)  ${platform_fixed() / h:.4f} per hour = {money(platform_fixed())} per month")
    w("")

    w("3. Scenarios: monthly cost, cost per successful task, cost per customer")
    for name in SCENARIOS:
        n, t, u = scenario(name)
        w(f"   {name.upper()}: {n:,} customers x {t} successful tasks per month, GPU fleet sized for {u:.0%} utilisation")
        w(f"   {'option':<44}{'attempts':>9}{'GPUs':>5}{'util':>6}{'per hour':>10}{'per month':>13}{'per task':>10}{'per customer':>14}")
        for opt in OPTIONS:
            r = evaluate(opt, n, t, u)
            reps = f"{r['replicas']:.0f}" if r["replicas"] else "-"
            ut = f"{r['gpu_util']:.0%}" if r["replicas"] else "-"
            w(f"   {LABEL[opt]:<44}{r['attempts']:>9,.0f}{reps:>5}{ut:>6}{money(r['per_hour']):>10}"
              f"{money(r['total']):>13}{money(r['per_task']):>10}{money(r['per_customer']):>14}")
        w(f"   peak concurrent sandboxes at {hours_per_attempt() * 60:.0f} minutes each: "
          + ", ".join(f"{o} {evaluate(o, n, t, u)['peak_sessions']:.1f}" for o in OPTIONS))
        w("")

    n, t, u = scenario("base")
    w("4. Base scenario, where the money goes (per month)")
    w(f"   {'option':<44}{'tokens':>11}{'GPU':>12}{'sandboxes':>11}{'platform':>10}{'support':>11}")
    for opt in OPTIONS:
        r = evaluate(opt, n, t, u)
        w(f"   {LABEL[opt]:<44}{money(r['tokens']):>11}{money(r['gpu']):>12}{money(r['sandbox']):>11}"
          f"{money(r['platform']):>10}{money(r['support']):>11}")
    w("")

    w("5. GPU purchase options, base scenario fleet (per month)")
    for size, opt in (("small", "self_small"), ("large", "self_large")):
        reps = evaluate(opt, n, t, u)["replicas"]
        row = [f"on-demand {money(reps * A(f'gpu_{size}_hour') * h)}",
               f"Savings Plan 1y {money(reps * A(f'gpu_{size}_sp1y_hour') * h)}",
               f"Savings Plan 3y {money(reps * A(f'gpu_{size}_sp3y_hour') * h)}",
               f"spot {money(reps * A(f'gpu_{size}_spot_low_hour') * h)} to {money(reps * A(f'gpu_{size}_spot_high_hour') * h)}"]
        w(f"   {size} x{reps:.0f}: " + "; ".join(row))
    w("")

    w(f"6. Price for a {gm:.0%} gross margin after Stripe (base scenario)")
    w(f"   {'option':<44}{'add-on COGS':>12}{'add-on price':>14}{'one invoice':>13}{'per extra task':>16}")
    prices = {}
    cell = A("cell_cost_base")
    for opt in OPTIONS:
        r = evaluate(opt, n, t, u)
        addon = invoice_price(r["per_customer"], gm, fixed_fee=False)
        prices[opt] = addon
        bundle = invoice_price(cell + r["per_customer"], gm)
        w(f"   {LABEL[opt]:<44}{money(r['per_customer']):>12}{money(addon):>14}{money(bundle):>13}"
          f"{money(invoice_price(r['per_task'], gm, fixed_fee=False)):>16}")
    w(f"   one invoice = (cell ${cell:.2f} + add-on COGS + $0.30) / (1 - 0.036 - {gm:.2f}); add-on lines do not pay the $0.30 again")
    w("")

    w("7. Break-even customers at the base add-on price (COGS plus engineering overhead)")
    for opt in OPTIONS:
        fixed = A(f"eng_fte_{opt}") * A("eng_loaded_month")
        w(f"   {LABEL[opt]:<44}overhead {money(fixed):>11} per month -> " + be_text(break_even(opt, t, u, prices[opt])))
    w("   every customer count is tested; GPU fleets here are average-sized (section 11 prices the peak-sized fleet)")
    w("")

    w("8. Sensitivity, base scenario: cost per successful task")
    w(f"   {'case':<40}" + "".join(f"{o:>12}" for o in OPTIONS))

    def line(label, n_, t_, u_, over=None):
        w(f"   {label:<40}" + "".join(f"{money(evaluate(o, n_, t_, u_, over)['per_task']):>12}" for o in OPTIONS))

    line("base", n, t, u)
    line("usage: half the tokens per attempt", n, t, u, {"input_tokens": A("input_tokens_per_attempt") / 2})
    line("usage: double the tokens per attempt", n, t, u, {"input_tokens": A("input_tokens_per_attempt") * 2})
    line(f"usage: {A('tasks_per_customer_low')} tasks per customer", n, A("tasks_per_customer_low"), u)
    line(f"usage: {A('tasks_per_customer_high')} tasks per customer", n, A("tasks_per_customer_high"), u)
    line(f"utilisation: {A('gpu_utilisation_low'):.0%} target", n, t, A("gpu_utilisation_low"))
    line(f"utilisation: {A('gpu_utilisation_high'):.0%} target", n, t, A("gpu_utilisation_high"))
    line("failure: success rates 10 points lower", n, t, u, {"p_delta": -0.10})
    line("failure: success rates 10 points higher", n, t, u, {"p_delta": 0.10})
    line("GPU: 1-year Savings Plan rate", n, t, u, {"sp1y": True})
    line(f"GPU: {A('gpu_throughput_stress_factor'):.0%} of assumed tokens per second", n, t, u, {"tps_factor": A("gpu_throughput_stress_factor")})
    line("GPU: fleet sized for the peak", n, t, u, {"fleet": "peak"})
    nested = (A("p_success_api") - A("p_success_self_small")) / (1 - A("p_success_self_small"))
    line(f"hybrid: API fallback succeeds {nested:.0%}", n, t, u, {"p_fallback": nested})
    w("")

    w("9. Trial cost per converted customer, trial capped at "
      f"{A('trial_task_cap')} attempts, 1 in {1 / A('trial_conversion'):.0f} converts")
    retry = 1 + A("infra_retry_rate")
    for opt, per_attempt in (("api_byo", sandbox_cost()), ("api_paid", sandbox_cost() + api_token_cost("sonnet"))):
        w(f"   {LABEL[opt]:<44}{money(A('trial_task_cap') * per_attempt * retry / A('trial_conversion'))}")
    w("")

    w("10. Proposed prices checked against the base scenario")
    price, incl = A("addon_price"), A("addon_included_sandbox_hours")
    base_hours = evaluate("api_byo", n, t, u)["attempts"] / n * hours_per_attempt()
    w(f"   Cloud runs add-on {money(price)} per month with {incl} sandbox-hours included, "
      f"{money(A('overage_sandbox_hour'))} per extra sandbox-hour; {n} customers")
    w(f"   {'every customer uses':<34}{'runs':>6}{'revenue':>9}{'COGS':>8}{'margin':>8}{'net per month':>15}   break-even")
    cases = (("base usage", base_hours), ("the full allowance", incl), ("allowance plus overage", A("overage_case_sandbox_hours")))
    for label, hours in cases:
        c = addon_case(hours, n, u)
        w(f"   {label + f' ({hours:.1f} h)':<34}{c['attempts']:>6.0f}{money(c['revenue']):>9}{money(c['cogs']):>8}{c['gm']:>8.1%}"
          f"{money(c['net']):>15}   {be_text(c['break_even'])}")
    r = evaluate("api_byo", n, t, u)
    both = A("price_solo") + price
    w(f"   Solo {money(A('price_solo'))} + add-on on one invoice = {money(both)} at base usage: COGS {money(cell + r['per_customer'])}, "
      f"gross margin {gross_margin(both, cell + r['per_customer']):.1%}")
    hour_cogs = sandbox_cost() / hours_per_attempt() * (1 + A("aws_support_rate_1"))
    over_p = A("overage_sandbox_hour")
    w(f"   one overage sandbox-hour: COGS {money(hour_cogs)}, gross margin {gross_margin(over_p, hour_cogs, False):.1%}")
    mk = A("token_markup")
    w(f"   prepaid model credit sold at list price + {mk:.0%}: gross margin {gross_margin(1 + mk, 1.0, False):.1%}; "
      f"a 70% margin would need {invoice_price(1.0, gm, False):.2f}x list price")
    w("")

    w(f"11. GPU fleet at the peak ({A('peak_to_average'):.0f}x the average load for {A('peak_hours_per_day'):.0f} hours a day)")
    w(f"   {'':<24}{'average-sized fleet (sections 3 to 8)':<50}{'peak-sized fleet'}")
    w(f"   {'scenario / option':<24}{'GPUs':>5}{'peak load / capacity':>22}{'longest wait':>14}{'per month':>13}"
      f"{'GPUs':>7}{'per month':>13}{'per task':>10}")
    for name in SCENARIOS:
        n_, t_, u_ = scenario(name)
        for opt in ("self_small", "self_large", "hybrid"):
            a = evaluate(opt, n_, t_, u_)
            pk = evaluate(opt, n_, t_, u_, {"fleet": "peak"})
            wait = f"{a['peak_wait_hours']:.1f} h" if a["peak_wait_hours"] else "none"
            w(f"   {name + ' / ' + opt:<24}{a['replicas']:>5.0f}{a['peak_ratio']:>21.2f}x{wait:>14}{money(a['total']):>13}"
              f"{pk['replicas']:>7.0f}{money(pk['total']):>13}{money(pk['per_task']):>10}")
    n_, t_, u_ = scenario("high")
    f = A("gpu_throughput_stress_factor")
    w(f"   high scenario, peak-sized, replicas at {f:.0%} of the assumed tokens per second:")
    for opt in ("self_small", "self_large", "hybrid"):
        pk = evaluate(opt, n_, t_, u_, {"fleet": "peak", "tps_factor": f})
        w(f"   {'high / ' + opt:<24}{pk['replicas']:>5.0f} replicas{money(pk['total']):>15} per month{money(pk['per_task']):>9} per task")
    w("")

    n, t, u = scenario("base")
    w(f"12. Open-weight models bought per token, NeonCore pays for the model ({n} customers, {t} successful tasks each)")
    w(f"   {'model':<36}{'tokens per run':>15}{'no cache hits':>15}{'success':>9}{'runs each':>11}{'per task':>10}{'per customer':>14}{'70% price':>11}")
    ref = evaluate("api_paid", n, t, u)
    rows = [("Claude Sonnet 5.6 (reference)", api_token_cost("sonnet"), None, A("p_success_api"), ref)]
    for m in MANAGED:
        rows.append((MANAGED_LABEL[m], managed_over(m)["token_cost"], managed_over(m, 0.0)["token_cost"],
                     A("p_success_open_" + m), evaluate("api_paid", n, t, u, managed_over(m))))
    for label, tok, flat, p, r in rows:
        w(f"   {label:<36}{money(tok):>15}{(money(flat) if flat is not None else '-'):>15}{p:>9.0%}{r['attempts'] / n:>11.0f}"
          f"{money(r['per_task']):>10}{money(r['per_customer']):>14}{money(invoice_price(r['per_customer'], gm, False)):>11}")
    w("   success rates are ASSUMED placeholders taken from benchmark ratios, not measured; 'no cache hits' bills every input token at the input price")
    m = "deepseek"
    mp, mi, mo = A("managed_price"), A("managed_included_sandbox_hours"), A("managed_overage_sandbox_hour")
    w(f"   Plan with {MANAGED_LABEL[m]} included: {money(mp)} per month, {mi} sandbox-hours, {money(mo)} per extra sandbox-hour")
    w(f"   {'every customer uses':<34}{'runs':>6}{'tasks':>7}{'revenue':>9}{'COGS':>8}{'margin':>8}{'net per month':>15}   break-even")
    base_hours = evaluate("api_paid", n, t, u, managed_over(m))["attempts"] / n * hours_per_attempt()
    cases = [("base usage", base_hours, None, None), ("the full allowance", mi, None, None),
             ("allowance plus overage", A("managed_overage_case_sandbox_hours"), None, None)]
    cases += [(f"allowance, {c:.0%} cache hits", mi, c, None) for c in A("open_cache_stress_shares")]
    cases += [(f"allowance, {A('open_success_stress'):.0%} success", mi, None, A("open_success_stress"))]
    for label, hours, share, p in cases:
        c = managed_case(m, hours, n, u, share, p)
        w(f"   {label + f' ({hours:.1f} h)':<34}{c['attempts']:>6.0f}{c['tasks']:>7.0f}{money(c['revenue']):>9}{money(c['cogs']):>8}{c['gm']:>8.1%}"
          f"{money(c['net']):>15}   {be_text(c['break_even'])}")
    runs_hour = 1 / hours_per_attempt()
    for share in [A("open_cache_read_share")] + A("open_cache_stress_shares"):
        hc = (sandbox_cost() * runs_hour) * (1 + A("aws_support_rate_1")) + runs_hour * open_token_cost(m, share)
        w(f"   one overage sandbox-hour at {share:.0%} cache hits: COGS {money(hc)}, gross margin {gross_margin(mo, hc, False):.1%}")
    w("")

    vols = A("bill_task_volumes")
    n, _, u = scenario("base")
    solo, ultra, cmax = A("price_solo"), A("claude_ultra_price"), A("claude_max_price")
    w(f"13. What one customer pays a month, by successful tasks ({n} customers; target gross margin {gm:.0%})")
    w(f"   every NeonCore row includes Solo at {money(solo)}; the Claude Ultra rows assume the customer stays inside Ultra's unpublished weekly limit")
    head = "".join(f"{v:>11}" for v in vols)
    w(f"   {'successful tasks a month':<58}{head}")

    def row(label, f, fmt=money):
        w(f"   {label:<58}" + "".join(f"{fmt(f(v)):>11}" for v in vols))
    pct = lambda x: f"{x:.1%}"
    row("Claude Ultra alone, no NeonCore", lambda v: ultra)
    row("  the same runs at Claude Sonnet 5.6 list price", lambda v: v * (1 + A("infra_retry_rate")) / A("p_success_api") * api_token_cost("sonnet"))
    row("Solo + cloud runs add-on + the customer's own Ultra", lambda v: solo + ultra + addon_case(hours_for(v, A("p_success_api")), n, u)["revenue"])
    dp = A("p_success_open_deepseek")
    row("Solo + DeepSeek plan as proposed (hours, $2.00 extra)", lambda v: solo + managed_case("deepseek", hours_for(v, dp), n, u)["revenue"])
    row("  gross margin on the DeepSeek plan alone, without Solo", lambda v: managed_case("deepseek", hours_for(v, dp), n, u)["gm"], pct)
    for m in ("kimi", "deepseek"):
        name = MANAGED_LABEL[m].split(" (")[0].split(" V4")[0].split(" K3")[0]
        row(f"Solo + {name} per-task plan, extras at {gm:.0%} margin", lambda v, m=m: solo + plan_bill(m, v, gm))
        row(f"Solo + {name} per-task plan, extras at cost", lambda v, m=m: solo + plan_bill(m, v, gm, True))
    hx = max(t for t in range(1, 5000) if solo + A("managed_price") + max(0.0, hours_for(t, dp) - A("managed_included_sandbox_hours")) * A("managed_overage_sandbox_hour") < ultra)
    ax = max(t for t in range(1, 5000) if hours_for(t, A("p_success_api")) <= A("addon_included_sandbox_hours"))
    w(f"   hourly DeepSeek plan with Solo is cheaper than Claude Ultra up to {hx} tasks; the cloud runs add-on bills overage from {ax + 1} tasks")
    w("   per-task plans are alternatives to the hourly plan, built to hold the target margin; lines on the Solo invoice")
    w("   extra-task rates are billed in whole cents, rounded up; bills and thresholds below use those billed rates")
    for m in ("kimi", "glm", "deepseek", "qwen"):
        inc, rate, cost_rate, fixed = plan_terms(m, gm)
        name = MANAGED_LABEL[m].split(" (")[0]
        w(f"   {name}: {money(A('managed_price'))} includes {inc} successful tasks; an extra task costs us {money(task_cogs(m))}, bills {money(rate)} at margin or {money(cost_rate)} at cost")
        for ref_label, ref in (("Claude Ultra", ultra), ("Claude Max", cmax)):
            a, b = crossover(m, gm, ref), crossover(m, gm, ref, True)
            txt = lambda x: "never" if x is None else f"up to {x} tasks"
            w(f"      with Solo, cheaper than {ref_label} ({money(ref)}): {txt(a)} at margin, {txt(b)} with extras at cost")
    w("   NeonCore hosts Kimi K3.1 Pro on AWS (eight B300 GPUs per replica, throughput ASSUMED, fleet sized for the peak)")
    for c in A("selfhost_customer_counts"):
        cells = [evaluate("self_large", c, v, u, kimi_selfhost_over()) for v in vols]
        w(f"   {f'  {c:,} customers: our cost per customer':<58}" + "".join(f"{money(r['per_customer']):>11}" for r in cells))
        w(f"   {'    replicas':<58}" + "".join(f"{r['replicas']:>11.0f}" for r in cells))
        w(f"   {'    Solo + line priced at ' + format(gm, '.0%') + ' margin':<58}" + "".join(f"{money(solo + invoice_price(r['per_customer'], gm, False)):>11}" for r in cells))
    big = max(A("selfhost_customer_counts"))
    st, sp = A("kimi_stress_tokens_per_second"), A("kimi_stress_success")
    for label, tps, p in (("as assumed", None, None), (f"{st:,} tokens a second", st, None), (f"{st:,} tokens a second, {sp:.0%} success", st, sp)):
        r = evaluate("self_large", big, 100, u, kimi_selfhost_over(tps, p))
        w(f"   stress, {big:,} customers x 100 tasks, {label}: {r['replicas']:.0f} replicas, {money(r['per_customer'])} per customer")
    one = A("gpu_kimi_hour") * A("hours_per_month")
    w(f"   one idle Kimi replica costs {money(one)} a month, the price of {one / open_token_cost('kimi'):,.0f} runs' tokens on Baseten")
    return "\n".join(out)


def check():
    fails = []

    def ok(cond, label):
        if not cond:
            fails.append(label)

    near = lambda a, b, tol=1e-9: abs(a - b) <= tol

    # baseline regression, from the hosted plan
    ok(near(baseline_margin(19, 5.14), 12.876), "baseline: 19*(1-0.036)-0.30-5.14 = 12.876")
    ok(near(round(12.876 / 19, 2), 0.68), "baseline: gross margin rounds to 68%")
    # the price formula inverts to the target margin, with and without the fixed fee
    for cogs in (0.5, 7.0, 120.0):
        for gm in (0.5, 0.7):
            ok(near(gross_margin(invoice_price(cogs, gm), cogs), gm), f"price formula inverts (cogs {cogs}, gm {gm})")
            ok(near(gross_margin(invoice_price(cogs, gm, False), cogs, False), gm), f"add-on formula inverts (cogs {cogs}, gm {gm})")
    ok(invoice_price(10, 0.7) - invoice_price(10, 0.7, False) > 0, "the $0.30 is charged once, on the invoice")
    # whole replicas, never below the floor
    reps, load = replicas_needed(1, 1000, 0.5)
    ok(reps == A("min_gpu_replicas"), "replica floor applies at tiny load")
    big = 10_000_000
    reps, load = replicas_needed(big, 1000, 0.5)
    ok(reps == math.ceil(load / 500) and reps * 500 >= load, "replicas are rounded up to whole units")
    # shares and probabilities are sane
    ok(0 < A("cache_read_share") + A("cache_write_share") <= 1, "cache shares sum to at most 1")
    for k in ("p_success_api", "p_success_self_small", "p_success_self_large"):
        ok(0 < A(k) <= 1, f"{k} is a probability")
    # failed attempts are paid for
    n, t, u = scenario("base")
    for opt in OPTIONS:
        r = evaluate(opt, n, t, u)
        ok(r["attempts"] > r["successes"], f"{opt}: attempts exceed successes")
        parts = r["tokens"] + r["gpu"] + r["sandbox"] + r["platform"] + r["support"]
        ok(near(parts, r["total"], 1e-6), f"{opt}: components sum to the total")
        ok(near(r["per_hour"] * A("hours_per_month"), r["total"], 1e-6), f"{opt}: hourly x 730 = monthly")
        ok(near(r["per_task"] * r["successes"], r["total"], 1e-6), f"{opt}: per task x successes = monthly")
        worse = evaluate(opt, n, t, u, {"p_delta": -0.10})
        ok(worse["per_task"] > r["per_task"], f"{opt}: lower success rate raises cost per successful task")
    # hybrid collapses to its parts at the extremes
    hyb = evaluate("hybrid", n, t, u, {"p_self": 1.0})
    ok(hyb["api_attempts"] == 0 and hyb["tokens"] == 0, "hybrid with a perfect local model never calls the API")
    hyb0 = evaluate("hybrid", n, t, u, {"p_self": 1e-12})
    api = evaluate("api_paid", n, t, u)
    ok(near(hyb0["api_attempts"], api["attempts"], 1e-3), "hybrid with a useless local model makes every API attempt")
    # AWS support is tiered and marginal, with a per-account minimum
    ok(near(support_fee(20000), 1600.0), "support: $20,000 of spend costs $1,600")
    ok(near(support_fee(100), A("aws_support_min")), "support: the minimum applies to small spend")
    ok(near(support_fee(300000), 900 + 4900 + 8500 + 1500), "support: all four tiers add up at $300,000")
    # sandbox occupancy is the full 10 minutes, not the agent's 8
    r = evaluate("api_byo", n, t, u)
    ok(near(hours_per_attempt() * 60, A("wall_minutes_per_attempt") * A("sandbox_overhead_factor")), "occupancy includes start-up and clean-up")
    ok(near(r["peak_sessions"], r["attempts"] / A("hours_per_month") * hours_per_attempt() * A("peak_to_average")),
       "peak sandboxes use the full occupancy")
    # peak-sized fleets never queue; average-sized ones are flagged when they do
    for name in SCENARIOS:
        n_, t_, u_ = scenario(name)
        for opt in ("self_small", "self_large", "hybrid"):
            a = evaluate(opt, n_, t_, u_)
            pk = evaluate(opt, n_, t_, u_, {"fleet": "peak"})
            ok(pk["peak_ratio"] <= 1 + 1e-9 and pk["peak_wait_hours"] == 0, f"{name}/{opt}: a peak-sized fleet covers the peak")
            ok((a["peak_wait_hours"] > 0) == (a["peak_ratio"] > 1), f"{name}/{opt}: a wait is reported exactly when the peak exceeds capacity")
            slow = evaluate(opt, n_, t_, u_, {"fleet": "peak", "tps_factor": A("gpu_throughput_stress_factor")})
            ok(slow["replicas"] >= pk["replicas"] and slow["total"] >= pk["total"], f"{name}/{opt}: slower replicas never cost less")
    # a harder fallback raises the hybrid's cost
    nested = (A("p_success_api") - A("p_success_self_small")) / (1 - A("p_success_self_small"))
    ok(evaluate("hybrid", n, t, u, {"p_fallback": nested})["per_task"] > evaluate("hybrid", n, t, u)["per_task"],
       "hybrid: a lower fallback success rate raises cost per successful task")
    # add-on cases: full allowance and overage
    full = addon_case(A("addon_included_sandbox_hours"), n, u)
    ok(near(full["attempts"], A("addon_included_sandbox_hours") / hours_per_attempt()) and near(full["attempts"], 240),
       "full allowance: 40 sandbox-hours are 240 runs")
    ok(near(full["revenue"], A("addon_price")), "full allowance: no overage revenue")
    base_hours = r["attempts"] / n * hours_per_attempt()
    ok(full["gm"] < addon_case(base_hours, n, u)["gm"], "full allowance: margin is below the base-usage margin")
    extra = addon_case(A("overage_case_sandbox_hours"), n, u)
    ok(near(extra["revenue"], A("addon_price") + (A("overage_case_sandbox_hours") - A("addon_included_sandbox_hours")) * A("overage_sandbox_hour")),
       "overage case: revenue is the add-on plus the billed hours")
    # break-even: exhaustive scan is the first profitable count; binary search agrees where profit is monotonic
    for case in (full, extra):
        first, dips, last_dip = case["break_even"]
        ok(first is not None and net_profit("api_byo", first, case["tasks"], u, case["revenue"]) >= 0
           and (first == 1 or net_profit("api_byo", first - 1, case["tasks"], u, case["revenue"]) < 0),
           "break-even: the count before the first profitable one loses money")
        ok(dips == 0 and break_even_bisect("api_byo", case["tasks"], u, case["revenue"]) == first,
           "break-even: binary search matches the scan for the sandbox-only add-on")
    for opt in ("self_small", "self_large", "hybrid"):
        price = invoice_price(evaluate(opt, n, t, u)["per_customer"], A("target_gross_margin"), False)
        first, dips, last_dip = break_even(opt, t, u, price)
        ok(first is None or all(net_profit(opt, k, t, u, price) < 0 for k in range(max(1, first - 25), first)),
           f"{opt}: no profitable count just below the reported break-even")
        ok((dips == 0) == (last_dip is None), f"{opt}: later losses are reported with their last count")
    # open-weight models bought per token
    for m in MANAGED:
        ok(open_token_cost(m, 0.0) >= open_token_cost(m, 0.5) >= open_token_cost(m) - 1e-12, f"{m}: fewer cache hits never lower token cost")
        ok(near(open_token_cost(m, 0.0), flat_token_cost(A(m + "_input"), A(m + "_output"))), f"{m}: zero cache hits is the flat price")
        r = evaluate("api_paid", n, t, u, managed_over(m))
        ok(near(r["tokens"], r["attempts"] * open_token_cost(m)), f"{m}: token spend is runs times cost per run")
        ok(near(r["attempts"], n * t * (1 + A("infra_retry_rate")) / A("p_success_open_" + m)), f"{m}: runs follow the model's own success rate")
    ok(open_token_cost("deepseek") < api_token_cost("sonnet") / 5, "deepseek: tokens cost under a fifth of Claude Sonnet 5.6 per run")
    ok(open_token_cost("kimi") > api_token_cost("sonnet"), "kimi: tokens cost more than Claude Sonnet 5.6 per run")
    mi_, mp_, mo_ = A("managed_included_sandbox_hours"), A("managed_price"), A("managed_overage_sandbox_hour")
    gms = [managed_case("deepseek", mi_, n, u, c)["gm"] for c in [A("open_cache_read_share")] + A("open_cache_stress_shares")]
    ok(gms == sorted(gms, reverse=True), "managed plan: margin falls as cache hits fall")
    ok(managed_case("deepseek", mi_, n, u, None, A("open_success_stress"))["tasks"] < managed_case("deepseek", mi_, n, u)["tasks"],
       "managed plan: a lower success rate delivers fewer tasks from the same allowance")
    dp = A("p_success_open_deepseek")
    for v in A("bill_task_volumes"):
        h = hours_for(v, dp)
        c = managed_case("deepseek", h, n, u)
        ok(near(c["tasks"], v), f"managed plan at {v} tasks: the hours deliver exactly that many tasks")
        ok(near(c["revenue"], mp_ + max(0.0, h - mi_) * mo_), f"managed plan at {v} tasks: bill is the price plus billed overage hours")
        a = addon_case(hours_for(v, A("p_success_api")), n, u)
        ok(near(a["revenue"], A("addon_price") + max(0.0, hours_for(v, A("p_success_api")) - A("addon_included_sandbox_hours")) * A("overage_sandbox_hour")),
           f"add-on at {v} tasks: bill is the price plus billed overage hours")
        for m in ("kimi", "deepseek"):
            ok(plan_bill(m, v, gm) >= plan_bill(m, v, gm, True) >= mp_, f"{m} per-task plan at {v} tasks: margin bill at least the cost bill at least the price")
    for c in (managed_case("deepseek", mi_, n, u), managed_case("deepseek", A("managed_overage_case_sandbox_hours"), n, u)):
        first = c["break_even"][0]
        over = managed_over("deepseek")
        ok(first is not None and net_profit("api_paid", first, c["tasks"], u, c["revenue"], over) >= 0
           and (first == 1 or net_profit("api_paid", first - 1, c["tasks"], u, c["revenue"], over) < 0),
           "managed plan: the count before the first profitable one loses money")
    # per-task plans
    for m in MANAGED:
        inc, rate, cost_rate, fixed = plan_terms(m, gm)
        ok(rate > cost_rate > task_cogs(m), f"{m} plan: margin rate above cost rate above unit cost")
        ok(near(plan_bill(m, inc, gm), mp_), f"{m} plan: no extras inside the included tasks")
        cogs_inc = fixed + inc * task_cogs(m)
        ok(gross_margin(mp_, cogs_inc, False) >= gm - 1e-9, f"{m} plan: the included tasks keep the target margin")
        ok(gross_margin(mp_, cogs_inc + task_cogs(m), False) < gm, f"{m} plan: one more included task would break it")
        ok(gm <= gross_margin(rate, task_cogs(m), False) and gross_margin(rate - 0.01, task_cogs(m), False) < gm,
           f"{m} plan: the margin rate is the lowest whole-cent price that earns the target margin")
        ok(0 <= gross_margin(cost_rate, task_cogs(m), False) and gross_margin(cost_rate - 0.01, task_cogs(m), False) < 0,
           f"{m} plan: the cost rate is the lowest whole-cent price that loses nothing")
        ok(near(rate * 100, round(rate * 100)) and near(cost_rate * 100, round(cost_rate * 100)), f"{m} plan: rates are whole cents")
        for ref in (A("claude_ultra_price"), A("claude_max_price")):
            for at_cost in (False, True):
                x = crossover(m, gm, ref, at_cost)
                ok(x is None or (A("price_solo") + plan_bill(m, x, gm, at_cost) < ref <= A("price_solo") + plan_bill(m, x + 1, gm, at_cost)),
                   f"{m} plan: the crossover against {ref:.0f} is the last cheaper task count")
    for c in A("selfhost_customer_counts"):
        r = evaluate("self_large", c, 100, u, kimi_selfhost_over())
        ok(near(r["gpu"], r["replicas"] * A("gpu_kimi_hour") * A("hours_per_month")), "self-hosted Kimi: GPU bill is replicas times the B300 price")
        ok(r["peak_ratio"] <= 1 + 1e-9, "self-hosted Kimi: the peak-sized fleet does not queue")
    big = max(A("selfhost_customer_counts"))
    reps = [evaluate("self_large", big, 100, u, kimi_selfhost_over(tps, p))["replicas"]
            for tps, p in ((None, None), (A("kimi_stress_tokens_per_second"), None), (A("kimi_stress_tokens_per_second"), A("kimi_stress_success")))]
    ok(reps == sorted(reps) and reps[0] < reps[-1], "self-hosted Kimi: each stress case needs at least as many replicas")
    # every assumption is tagged
    for k, e in ENTRIES.items():
        ok(e.get("tag") in ("MEASURED", "SOURCED", "ASSUMED", "DERIVED"), f"assumption {k} is tagged")

    for f in fails:
        print("FAIL:", f)
    print(f"{'PASS' if not fails else 'FAIL'}: cost_model --check, {len(fails)} failures")
    return 1 if fails else 0


if __name__ == "__main__":
    if "--check" in sys.argv:
        sys.exit(check())
    print(report())
