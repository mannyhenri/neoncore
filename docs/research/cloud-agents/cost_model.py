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
    hours = A("wall_minutes_per_attempt") * A("sandbox_overhead_factor") / 60
    compute = hours * (A("sandbox_vcpu") * A("fargate_arm_vcpu_hour") + A("sandbox_gb") * A("fargate_arm_gb_hour"))
    logs = A("log_gb_per_attempt") * A("cloudwatch_ingest_gb")
    nat = A("nat_gb_per_attempt") * A("nat_data_gb")
    return compute + logs + nat


def decode_equiv_tokens(input_tokens=None):
    """GPU work for one attempt, expressed in output-token equivalents."""
    tin = A("input_tokens_per_attempt") if input_tokens is None else input_tokens
    uncached = tin * (1 - A("cache_read_share"))
    return tin * A("output_to_input_ratio") + uncached / A("prefill_speedup")


def replicas_needed(attempts_month, tps, util, input_tokens=None):
    """Whole GPU replicas: enough for the load at the target utilisation, never below the floor."""
    load = attempts_month * decode_equiv_tokens(input_tokens) / (A("hours_per_month") * 3600)
    return max(A("min_gpu_replicas"), math.ceil(load / (tps * util))), load


def platform_fixed():
    """Shared AWS services the sandbox fleet needs regardless of volume, per month."""
    h = A("hours_per_month")
    return (A("nat_gateways") * A("nat_gateway_hour") * h
            + A("orchestrator_nodes") * A("m7g_large_hour") * h
            + A("ecr_gb") * A("ecr_gb_month") + A("kms_keys") * A("kms_key_month"))


def support_fee(aws_spend):
    return max(A("aws_support_min"), aws_spend * A("aws_support_pct"))


def evaluate(option, customers, tasks, util, over=None):
    """Monthly cost of one option at a given volume. `over` overrides assumptions for sensitivity."""
    o = over or {}
    tin = o.get("input_tokens", A("input_tokens_per_attempt"))
    d = o.get("p_delta", 0.0)  # shift every success rate by this many points
    p_api = min(1.0, max(0.01, A("p_success_api") + d))
    key = "p_success_self_large" if option == "self_large" else "p_success_self_small"
    p_self = o["p_self"] if "p_self" in o else min(1.0, max(0.01, A(key) + d))
    retry = 1 + A("infra_retry_rate")
    successes = customers * tasks
    sandbox = sandbox_cost()
    c_api = api_token_cost("sonnet", tin)

    api_attempts = self_attempts = 0.0
    if option in ("api_byo", "api_paid"):
        api_attempts = successes * retry / p_api
    elif option in ("self_small", "self_large"):
        self_attempts = successes * retry / p_self
    else:  # hybrid: every task starts on the self-hosted model; a failure escalates to the API
        q = p_self + (1 - p_self) * p_api
        self_attempts = successes * retry / q
        api_attempts = self_attempts * (1 - p_self)
    attempts = api_attempts + self_attempts

    tokens = api_attempts * c_api if option in ("api_paid", "hybrid") else 0.0
    gpu = replicas = load = cap = 0.0
    if self_attempts:
        size = "large" if option == "self_large" else "small"
        cap = A(f"gpu_{size}_tokens_per_second")
        replicas, load = replicas_needed(self_attempts, cap, util, tin)
        gpu = replicas * A(f"gpu_{size}_sp1y_hour" if o.get("sp1y") else f"gpu_{size}_hour") * A("hours_per_month")
    per_customer_aws = customers * (A("secret_month") + A("workspace_gb") * A("s3_gb_month"))
    aws = attempts * sandbox + gpu + platform_fixed() + per_customer_aws
    support = support_fee(aws)
    total = aws + support + tokens
    return {
        "option": option, "customers": customers, "tasks": tasks, "successes": successes,
        "attempts": attempts, "api_attempts": api_attempts, "self_attempts": self_attempts,
        "tokens": tokens, "gpu": gpu, "replicas": replicas,
        "gpu_util": (load / (replicas * cap)) if replicas else 0.0,
        "sandbox": attempts * sandbox, "platform": platform_fixed() + per_customer_aws,
        "support": support, "total": total,
        "per_task": total / successes, "per_customer": total / customers,
        "per_hour": total / A("hours_per_month"),
        "peak_sessions": attempts / A("hours_per_month") * A("wall_minutes_per_attempt") / 60 * A("peak_to_average"),
    }


def scenario(name):
    return A(f"customers_{name}"), A(f"tasks_per_customer_{name}"), A(f"gpu_utilisation_{name}")


def net_profit(option, customers, tasks, util, addon_price):
    r = evaluate(option, customers, tasks, util)
    revenue = customers * addon_price * (1 - A("stripe_pct"))
    return revenue - r["total"] - A(f"eng_fte_{option}") * A("eng_loaded_month")


def break_even(option, tasks, util, addon_price, limit=200000):
    """Smallest customer count at which the add-on covers its COGS and its engineering overhead."""
    if net_profit(option, limit, tasks, util, addon_price) < 0:
        return None
    lo, hi = 1, limit
    while lo < hi:  # net profit rises with volume once the fixed fleet is covered; scan coarse then fine
        mid = (lo + hi) // 2
        if net_profit(option, mid, tasks, util, addon_price) >= 0:
            hi = mid
        else:
            lo = mid + 1
    while lo > 1 and net_profit(option, lo - 1, tasks, util, addon_price) >= 0:
        lo -= 1
    return lo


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
        w(f"   peak concurrent sandboxes (API-backed): {evaluate('api_paid', n, t, u)['peak_sessions']:.1f}")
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
        be = break_even(opt, t, u, prices[opt])
        w(f"   {LABEL[opt]:<44}overhead {money(fixed):>11} per month -> "
          + (f"{be:,} customers" if be else "not reached below 200,000 customers"))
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
    w("")

    w("9. Trial cost per converted customer, trial capped at "
      f"{A('trial_task_cap')} attempts, 1 in {1 / A('trial_conversion'):.0f} converts")
    retry = 1 + A("infra_retry_rate")
    for opt, per_attempt in (("api_byo", sandbox_cost()), ("api_paid", sandbox_cost() + api_token_cost("sonnet"))):
        w(f"   {LABEL[opt]:<44}{money(A('trial_task_cap') * per_attempt * retry / A('trial_conversion'))}")
    w("")

    w("10. Proposed prices checked against the base scenario")
    r = evaluate("api_byo", n, t, u)
    price, incl = A("addon_price"), A("addon_included_sandbox_hours")
    hours_per_attempt = A("wall_minutes_per_attempt") * A("sandbox_overhead_factor") / 60
    used = r["attempts"] / n * hours_per_attempt
    w(f"   Cloud runs add-on {money(price)} per month with {incl} sandbox-hours included; the base customer uses {used:.1f}")
    w(f"   add-on line alone: COGS {money(r['per_customer'])}, gross margin {gross_margin(price, r['per_customer'], False):.1%}")
    both = A("price_solo") + price
    w(f"   Solo {money(A('price_solo'))} + add-on on one invoice = {money(both)}: COGS {money(cell + r['per_customer'])}, "
      f"gross margin {gross_margin(both, cell + r['per_customer']):.1%}")
    hour_cogs = sandbox_cost() / hours_per_attempt * (1 + A("aws_support_pct"))
    over_p = A("overage_sandbox_hour")
    w(f"   overage {money(over_p)} per sandbox-hour: COGS {money(hour_cogs)}, gross margin {gross_margin(over_p, hour_cogs, False):.1%}")
    net = net_profit("api_byo", n, t, u, price)
    be = break_even("api_byo", t, u, price)
    w(f"   net profit at {n} customers after engineering overhead: {money(net)} per month; break-even at "
      + (f"{be:,} customers" if be else "no volume below 200,000"))
    mk = A("token_markup")
    w(f"   prepaid model credit sold at list price + {mk:.0%}: gross margin {gross_margin(1 + mk, 1.0, False):.1%}; "
      f"a 70% margin would need {invoice_price(1.0, gm, False):.2f}x list price")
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
