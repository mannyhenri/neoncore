# CodeAtlas practice repos

`node packages/codeatlas/fixtures/generate.mjs <outDir>` writes two small git repos, `<outDir>/ts` and
`<outDir>/py`. Authors and dates are fixed, so both come out identical (same commit shas) on every
run. The generated repos are not committed; the generator is.

Both repos are the same small shop app, one in TypeScript/JavaScript and one in Python, with the
same problems planted on purpose. Every check of the map is measured against these known answers:
the package's own tests (`test/expected.test.ts`) and the locked acceptance tests
(`acceptance/codeatlas-map/`).

## What is planted

| Problem | TypeScript repo | Python repo | How it shows in the history or the code |
|---|---|---|---|
| Dependency cycle | `src/orders.ts` ↔ `src/customers.ts` | `pkg/orders.py` ↔ `pkg/customers.py` | each file imports the other; no other cycle exists |
| Hotspot | `src/engine.ts` | `pkg/engine.py` | the most branchy file, changed in 21 commits (no other file has more than 3) |
| Hidden coupling | `src/pricing.ts` + `src/invoice-template.ts` | `pkg/pricing.py` + `pkg/invoice_template.py` | changed together in all 7 of their commits; neither imports, calls or names the other |
| Single author | `src/legacy-export.ts` | `pkg/legacy_export.py` | only Bob ever touched it; every other file has both Alice and Bob |
| Unresolvable call | `dispatch()` → `table[name]()` | `dispatch()` → `table[name]()`, and `pad_left()` → `s.rjust(…)` | the target cannot be known without running the code |
| External calls (no edge) | `console.log`, `Math.min`/`max`, `s.padStart` | `print`, `len`, `range`, `min`/`max` | they go to the language or its libraries, not to the repo |

**History:**

| Commits | What happens |
|---|---|
| 1 | Alice adds every file except the single-author one |
| 2–21 | The hotspot changes 20 times, Alice and Bob in turn |
| 22–27 | The coupled pair changes together 6 times |
| 28–29 | Bob adds, then fixes, the single-author file |
| From 30 | Bob edits every other file once |

Each later change rewrites only a file's first line (`// revision N` or `# revision N`). The code,
and so the expected map below, is therefore the same at every commit.

## How the expected lists are written

- **Ids:**
  - File ids are repo-relative paths.
  - Symbol ids are `<file>#<Qualified.name>`.
  - Symbols are:
    - **TS/JS:** functions, classes, methods and exported variables.
    - **Python:** functions, classes and methods (Python has no exports, so module variables such as `BASE_PRICE` are not symbols).
- **Edges:**
  - Each edge is written `<kind> <from> -> <to>`.
  - An unresolved edge is written `<kind> <from> -> ?`.
  - Resolved edges appear once each; unresolved ones appear once per call site.
- **Counts:**
  - `files` counts the source files.
  - `symbols` counts the symbol ids.
  - `connections` counts every edge, resolved and unresolved.

These lists were written from the source above by hand, not copied from the indexer's output.
`test/expected.test.ts` then holds the engine to them.

```json codeatlas-expected
{
  "ts": {
    "files": 14,
    "symbols": 21,
    "connections": 31,
    "symbolIds": [
      "src/config.ts#DEFAULT_REGION",
      "src/config.ts#region",
      "src/customers.ts#customerScore",
      "src/customers.ts#findCustomer",
      "src/dynamic.ts#dispatch",
      "src/engine.ts#runEngine",
      "src/index.ts#main",
      "src/invoice-template.ts#renderInvoice",
      "src/legacy-export.ts#exportLegacy",
      "src/legacy.js#legacyTotal",
      "src/logger.ts#log",
      "src/orders.ts#ordersFor",
      "src/orders.ts#placeOrder",
      "src/pricing.ts#BASE_PRICE",
      "src/pricing.ts#priceFor",
      "src/report.ts#RegionalReport",
      "src/report.ts#RegionalReport.title",
      "src/report.ts#Report",
      "src/report.ts#Report.title",
      "src/util/math.ts#clamp",
      "src/util/strings.ts#padLeft"
    ],
    "resolvedEdges": [
      "import src/customers.ts -> src/orders.ts",
      "import src/engine.ts -> src/util/math.ts",
      "import src/index.ts -> src/engine.ts",
      "import src/index.ts -> src/invoice-template.ts",
      "import src/index.ts -> src/logger.ts",
      "import src/index.ts -> src/orders.ts",
      "import src/index.ts -> src/pricing.ts",
      "import src/invoice-template.ts -> src/util/strings.ts",
      "import src/legacy-export.ts -> src/legacy.js",
      "import src/orders.ts -> src/customers.ts",
      "import src/orders.ts -> src/logger.ts",
      "import src/pricing.ts -> src/util/math.ts",
      "import src/report.ts -> src/config.ts",
      "call src/customers.ts#customerScore -> src/orders.ts#ordersFor",
      "call src/engine.ts#runEngine -> src/util/math.ts#clamp",
      "call src/index.ts#main -> src/engine.ts#runEngine",
      "call src/index.ts#main -> src/invoice-template.ts#renderInvoice",
      "call src/index.ts#main -> src/logger.ts#log",
      "call src/index.ts#main -> src/orders.ts#placeOrder",
      "call src/index.ts#main -> src/pricing.ts#priceFor",
      "call src/invoice-template.ts#renderInvoice -> src/util/strings.ts#padLeft",
      "call src/legacy-export.ts#exportLegacy -> src/legacy.js#legacyTotal",
      "call src/orders.ts#placeOrder -> src/customers.ts#findCustomer",
      "call src/orders.ts#placeOrder -> src/logger.ts#log",
      "call src/pricing.ts#priceFor -> src/util/math.ts#clamp",
      "call src/report.ts#RegionalReport.title -> src/config.ts#region",
      "call src/report.ts#RegionalReport.title -> src/report.ts#Report.title",
      "inheritance src/report.ts#RegionalReport -> src/report.ts#Report",
      "reference src/config.ts#region -> src/config.ts#DEFAULT_REGION",
      "reference src/pricing.ts#priceFor -> src/pricing.ts#BASE_PRICE"
    ],
    "unresolvedEdges": [
      "call src/dynamic.ts#dispatch -> ?"
    ],
    "cycle": ["src/customers.ts", "src/orders.ts"],
    "hotspot": "src/engine.ts",
    "coupledPair": ["src/invoice-template.ts", "src/pricing.ts"],
    "singleAuthor": "src/legacy-export.ts"
  },
  "py": {
    "files": 15,
    "symbols": 19,
    "connections": 30,
    "symbolIds": [
      "main.py#main",
      "pkg/config.py#region",
      "pkg/customers.py#customer_score",
      "pkg/customers.py#find_customer",
      "pkg/dynamic.py#dispatch",
      "pkg/engine.py#run_engine",
      "pkg/invoice_template.py#render_invoice",
      "pkg/legacy.py#legacy_total",
      "pkg/legacy_export.py#export_legacy",
      "pkg/logger.py#log",
      "pkg/orders.py#orders_for",
      "pkg/orders.py#place_order",
      "pkg/pricing.py#price_for",
      "pkg/report.py#RegionalReport",
      "pkg/report.py#RegionalReport.title",
      "pkg/report.py#Report",
      "pkg/report.py#Report.title",
      "pkg/util_math.py#clamp",
      "pkg/util_strings.py#pad_left"
    ],
    "resolvedEdges": [
      "import main.py -> pkg/engine.py",
      "import main.py -> pkg/invoice_template.py",
      "import main.py -> pkg/logger.py",
      "import main.py -> pkg/orders.py",
      "import main.py -> pkg/pricing.py",
      "import pkg/customers.py -> pkg/orders.py",
      "import pkg/engine.py -> pkg/util_math.py",
      "import pkg/invoice_template.py -> pkg/util_strings.py",
      "import pkg/legacy_export.py -> pkg/legacy.py",
      "import pkg/orders.py -> pkg/customers.py",
      "import pkg/orders.py -> pkg/logger.py",
      "import pkg/pricing.py -> pkg/util_math.py",
      "import pkg/report.py -> pkg/config.py",
      "call main.py#main -> pkg/engine.py#run_engine",
      "call main.py#main -> pkg/invoice_template.py#render_invoice",
      "call main.py#main -> pkg/logger.py#log",
      "call main.py#main -> pkg/orders.py#place_order",
      "call main.py#main -> pkg/pricing.py#price_for",
      "call pkg/customers.py#customer_score -> pkg/orders.py#orders_for",
      "call pkg/engine.py#run_engine -> pkg/util_math.py#clamp",
      "call pkg/invoice_template.py#render_invoice -> pkg/util_strings.py#pad_left",
      "call pkg/legacy_export.py#export_legacy -> pkg/legacy.py#legacy_total",
      "call pkg/orders.py#place_order -> pkg/customers.py#find_customer",
      "call pkg/orders.py#place_order -> pkg/logger.py#log",
      "call pkg/pricing.py#price_for -> pkg/util_math.py#clamp",
      "call pkg/report.py#RegionalReport.title -> pkg/config.py#region",
      "call pkg/report.py#RegionalReport.title -> pkg/report.py#Report.title",
      "inheritance pkg/report.py#RegionalReport -> pkg/report.py#Report"
    ],
    "unresolvedEdges": [
      "call pkg/dynamic.py#dispatch -> ?",
      "call pkg/util_strings.py#pad_left -> ?"
    ],
    "cycle": ["pkg/customers.py", "pkg/orders.py"],
    "hotspot": "pkg/engine.py",
    "coupledPair": ["pkg/invoice_template.py", "pkg/pricing.py"],
    "singleAuthor": "pkg/legacy_export.py"
  }
}
```
