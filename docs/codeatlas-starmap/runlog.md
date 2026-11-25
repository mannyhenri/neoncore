# CodeAtlas 2: the starmap — run log

Append-only journal of experiments and measurements across every task. Newest at the bottom.

**Metric contract.** AC-1 p95 frame time, ms, lower is better; target ≤ 33 ms with max ≤ 100 ms.
Workload: `make-payload.ts synthetic` (5,000 files, 200 folders) served by the stubbed API, fit-to-view, 1 s warm-up, 5 s scripted pan and zoom.
Measure: `npx playwright test -c acceptance/codeatlas-starmap/playwright.config.ts ac-1-smooth-5000` (prints `AC-1: … p95 frame time X ms, max Y ms`).

## Entries
- 2026-11-25 — Plan-stage prototype (discarded code, see eng-review.md): raw WebGL2 with 5,000 instanced stars and 200 overlay labels, Chromium headless shell 131, ANGLE Metal (AMD Radeon Pro Vega II). p95 16.7 / 16.8 ms, max 16.8 ms. This is the reference the real renderer is held against.

### T1 — Commit the contract and the plan (development; start e0ac49b)
Acceptance: the locked files and plan docs are committed byte-for-byte; the red baseline is recorded.
- `node --import tsx --test acceptance/codeatlas-starmap/ac-2-starmap-endpoint.test.ts` → exit 1; Cannot GET /api/atlas/96d13907-af15-4417-8d25-e7b43993b152/starmap
- `node --import tsx --test acceptance/codeatlas-starmap/ac-3-stable-layout.test.ts` → exit 1; Cannot GET /api/atlas/d0cd79d1-eac6-4b84-bc03-419bbe3fe256/starmap
- `npm test -w @neoncore/dashboard -- ac-8-atlas-nav` → exit 1; Failed to resolve import "../AtlasPanel"
- `npx --no-install playwright test … ac-1-smooth-5000` → exit 127; sh: playwright: command not found
- Locked file sha256 (prefix) at commit: 7cf5a8cffc94 acceptance/codeatlas-starmap/ac-1-smooth-5000.spec.ts; 388a269b4ff9 acceptance/codeatlas-starmap/ac-2-starmap-endpoint.test.ts; 14766ec44023 acceptance/codeatlas-starmap/ac-3-stable-layout.test.ts; ce2c5d911add acceptance/codeatlas-starmap/ac-4-drawn.spec.ts; 56b7f500e218 acceptance/codeatlas-starmap/ac-5-lenses.spec.ts; bdd2890a31ec acceptance/codeatlas-starmap/ac-6-inspector.spec.ts; 9bfdb1e6bfd5 acceptance/codeatlas-starmap/ac-7-search-cycles.spec.ts; 7ac34d526ae5 acceptance/codeatlas-starmap/ac-9-themes.spec.ts; f2a266cae4d6 acceptance/codeatlas-starmap/contract.ts; 7794a3049d8e acceptance/codeatlas-starmap/make-payload.ts; 609158e6c5fb acceptance/codeatlas-starmap/package.json; 5ca86b780974 acceptance/codeatlas-starmap/playwright.config.ts; 7c0a6a7d0b17 acceptance/codeatlas-starmap/ui.ts; 74515984428c dashboard/src/components/__tests__/ac-8-atlas-nav.test.tsx; 
- Verdict: DONE. No metric for this task (not applicable).
