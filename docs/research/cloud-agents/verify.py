#!/usr/bin/env python3
"""Acceptance check for the cloud-hosted coding agents research (T1-T4).

Set-based: every acceptance item in docs/progress/cloud-agents.md is a row in
ACCEPTANCE below, and every row is checked. Run from the repo root:

    python3 docs/research/cloud-agents/verify.py           # draft: owners + content
    python3 docs/research/cloud-agents/verify.py --final   # also DONE + commit per task
"""
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
HERE = Path(__file__).resolve().parent
REPORT = ROOT / "docs/research/cloud-agents.md"
STATE = ROOT / "docs/progress/cloud-agents.md"
ASSUMPTIONS = HERE / "assumptions.json"
MODEL = HERE / "cost_model.py"

# task -> acceptance items; each item is (label, [phrases that must ALL appear in that task's section])
ACCEPTANCE = {
    "T1": [
        ("baseline features", ["### Baseline"]),
        ("current prices", ["$19", "$49"]),
        ("three service options", ["API-backed", "Self-hosted inference", "Hybrid"]),
        ("architecture and roadmap deltas", ["### Architecture and roadmap deltas"]),
        ("tenancy isolation", ["### Tenancy isolation"]),
        ("credentials", ["### Credentials"]),
        ("sandbox execution", ["### Sandbox execution"]),
        ("data retention", ["### Data retention"]),
        ("metering", ["### Metering"]),
        ("support and operations", ["### Support and operations"]),
        ("no deployment authorised", ["No deployment is authorised"]),
    ],
    "T2": [
        ("latest Claude and OpenAI coding models", ["### Latest verified Claude and OpenAI coding models"]),
        ("open-weight candidates", ["### Open-weight candidates"]),
        ("open weights vs open source licensing", ["### Licences: open weights versus open source"]),
        ("hardware and VRAM", ["### Hardware, VRAM and quantisation", "VRAM"]),
        ("quantisation", ["quantis"]),
        ("context", ["context window"]),
        ("tool calling", ["tool calling"]),
        ("serving compatibility", ["vLLM"]),
        ("latency and quality trade-offs", ["### Latency and quality trade-offs"]),
        ("benchmark comparability", ["### Benchmark evidence and comparability", "not comparable"]),
        ("common repository-task evaluation, disclosed", ["### Common repository-task evaluation", "has not been run"]),
    ],
    "T3": [
        ("dated price sources, region, currency", ["### Price sources", "us-east-1", "USD"]),
        ("low/base/high scenarios", ["### Scenarios", "low", "base", "high"]),
        ("GPU replicas and idle capacity", ["### GPU replicas and idle capacity"]),
        ("CPU sandboxes", ["### CPU sandboxes"]),
        ("storage, networking, logs, orchestration", ["### Storage, networking, logs and orchestration"]),
        ("retries", ["### Retries and failed attempts"]),
        ("support and engineering overhead", ["### Support and engineering overhead"]),
        ("on-demand vs committed vs spot", ["### On-demand, committed and spot", "Savings Plan", "spot"]),
        ("hourly and monthly cost", ["per hour", "per month"]),
        ("cost per successful task and per customer", ["per successful task", "per customer"]),
        ("explicit throughput assumptions", ["tokens per second", "ASSUMED"]),
    ],
    "T4": [
        ("gross margin vs markup vs net profit", ["### Gross margin, markup and net profit", "markup", "net profit"]),
        ("price formula", ["unit cost / (1 − target gross margin)"]),
        ("fees and fixed overhead", ["Stripe", "fixed overhead"]),
        ("subscription, included usage, overages", ["### Plans: subscription, included usage and overages", "overage"]),
        ("break-even volume", ["### Break-even"]),
        ("sensitivity: usage, utilisation, failure", ["### Sensitivity", "usage", "utilisation", "failure"]),
        ("incremental price vs verified baseline", ["### Comparison with the baseline price"]),
        ("target customer", ["### Target customer"]),
        ("phased rollout with go/no-go gates", ["### Phased rollout and go/no-go gates", "Gate"]),
        ("three options reconciled", ["### Reconciling the three options"]),
    ],
}

TAGS = {"MEASURED", "SOURCED", "ASSUMED", "DERIVED"}
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def task_sections(text):
    """Split the report into {'T1': body, ...} on '## Tn — ' headings."""
    out = {}
    parts = re.split(r"^## ", text, flags=re.M)
    for part in parts:
        m = re.match(r"(T[1-4]) — ", part)
        if m:
            out[m.group(1)] = part
    return out


def main():
    final = "--final" in sys.argv
    fails = []
    total = 0

    def check(ok, label):
        nonlocal total
        total += 1
        if not ok:
            fails.append(label)

    report = REPORT.read_text() if REPORT.exists() else ""
    check(bool(report), f"report exists: {REPORT.relative_to(ROOT)}")
    sections = task_sections(report)

    # 1. every acceptance item of every task
    for task, items in ACCEPTANCE.items():
        body = sections.get(task, "")
        check(bool(body), f"{task}: section '## {task} — ' present")
        for label, phrases in items:
            missing = [p for p in phrases if p.lower() not in body.lower()]
            check(not missing, f"{task}: {label} (missing: {missing})")

    # 2. citations: every [Sn] used is defined with a URL/file and an access date; every definition is used
    src_block = report.split("## Sources", 1)[1] if "## Sources" in report else ""
    body_block = report.split("## Sources", 1)[0]
    defined = {}
    for line in src_block.splitlines():
        m = re.match(r"- \[(S\d+)\] (.*)", line)
        if m:
            defined[m.group(1)] = m.group(2)
    used = set(re.findall(r"\[(S\d+)\]", body_block))
    check(len(defined) >= 10, f"sources: at least 10 defined (found {len(defined)})")
    for key in sorted(used - set(defined), key=lambda k: int(k[1:])):
        check(False, f"sources: [{key}] cited but not defined")
    for key, text in sorted(defined.items(), key=lambda kv: int(kv[0][1:])):
        check(key in used, f"sources: [{key}] defined but never cited")
        check(bool(re.search(r"https?://|`[^`]+`", text)), f"sources: [{key}] has a URL or file path")
        check(bool(re.search(r"accessed \d{4}-\d{2}-\d{2}", text)), f"sources: [{key}] has 'accessed YYYY-MM-DD'")

    # 3. assumptions: every entry is tagged, dated and sourced; cited source keys exist
    entries = {}
    if ASSUMPTIONS.exists():
        entries = {k: v for k, v in json.loads(ASSUMPTIONS.read_text()).items() if not k.startswith("_")}
    check(len(entries) >= 20, f"assumptions.json: at least 20 entries (found {len(entries)})")
    for key, e in entries.items():
        ok = (
            isinstance(e, dict)
            and "value" in e
            and isinstance(e.get("unit"), str)
            and e.get("tag") in TAGS
            and DATE.match(str(e.get("date", "")))
            and (e.get("tag") == "ASSUMED" or e.get("source"))
            and (e.get("tag") != "ASSUMED" or e.get("note"))
        )
        check(bool(ok), f"assumptions.json: '{key}' has value, unit, tag, date, source (or note if ASSUMED)")
        for s in re.findall(r"S\d+", str(e.get("source", "")) if isinstance(e, dict) else ""):
            check(s in defined, f"assumptions.json: '{key}' cites [{s}] which the report does not define")

    # 4. cost model: arithmetic self-check passes and the report embeds its exact output
    if MODEL.exists():
        chk = subprocess.run([sys.executable, str(MODEL), "--check"], capture_output=True, text=True)
        check(chk.returncode == 0, f"cost_model.py --check exits 0 ({(chk.stdout + chk.stderr).strip()[-200:]})")
        run = subprocess.run([sys.executable, str(MODEL)], capture_output=True, text=True)
        m = re.search(r"<!-- cost-model-output:start -->\n```text\n(.*?)\n```\n<!-- cost-model-output:end -->", report, re.S)
        check(bool(m) and m.group(1).strip() == run.stdout.strip(), "report embeds the exact current output of cost_model.py")
    else:
        check(False, "cost_model.py exists")

    # 5. STATE doc: every task has exactly one owner and a status
    state = STATE.read_text() if STATE.exists() else ""
    for task in ACCEPTANCE:
        rows = re.findall(rf"^\| {task} \|([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)\|", state, flags=re.M)
        check(len(rows) == 1, f"STATE: exactly one row for {task}")
        if len(rows) != 1:
            continue
        _title, owner, status, commit = (c.strip() for c in rows[0])
        check(owner not in ("", "Unassigned"), f"STATE: {task} has an owner")
        if final:
            check(status == "DONE", f"STATE: {task} is DONE (is {status})")
            check(bool(re.match(r"^[0-9a-f]{7,40}$", commit)), f"STATE: {task} records a commit")
        else:
            check(status in ("DRAFT", "DONE"), f"STATE: {task} is DRAFT or DONE (is {status})")
    check("docs/research/cloud-agents.md" in state, "STATE: links the report")

    for f in fails:
        print("FAIL:", f)
    n_items = sum(len(v) for v in ACCEPTANCE.values())
    print(f"{'PASS' if not fails else 'FAIL'}: {total - len(fails)}/{total} checks "
          f"({n_items} acceptance items across {len(ACCEPTANCE)} tasks, {len(defined)} sources, {len(entries)} assumptions)")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
