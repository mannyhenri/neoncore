# Section 1 — Studio baseline (NeonCore 2.0 as it is)

Run on 2026-12-14 against `~/Documents/Git/studio`, on branch `neoncore-baseline` (not pushed). It used one
Studio cartridge, with balanced involvement and every feature sized Small. Times are UTC.

## Features

| | 1. Gallery sort (Newest/Oldest, remembered) | 2. "N of M items" + Clear filters | 3. Characters "find a character" |
|---|---|---|---|
| Studio commit | de212f7 (+4fb9df9 sandbox fix) | fd5894e | 1e5bba1 |
| Build time | 64 min (16:29–17:33) | 157 min on the clock, about 40 min of work[^stall] | 25 min (20:11–20:36) |
| Size | Small → **Medium** (AC-3 failed on Small) | Small | Small |
| Locked tests | 3/3 | 3/3 | 3/3 |
| Agent runs | 8 (2 scope, 1 tests, Small 2, Medium 3) | 4 (1 scope, 1 tests, 2 build) | 4 (1 scope, 1 tests, 2 build) |
| Owner touchpoints to build | 4 (1 answer, accept, start, mark done) | 3 (accept, start, mark done) | 3 (accept, start, mark done) |
| Browser QA | passed 2/2 | passed 2/2 (after a repair: a 2 s wait) | passed 3/3 |
| Output tokens | 89,167 | 60,977 (includes authoring feature 1's QA) | 52,695 |
| Cache-read tokens | 28.1 M | 17.7 M | 11.0 M |

[^stall]: The cartridge sat blocked from 17:48 to 19:44 on a feature-1 QA question. That question was
answered through NeonCore, but the answer was apparently lost when the server restarted.

The project import took 11 minutes (16:17–16:28) and used 138k output tokens and 3.1 M cache-read tokens.

**Compared with the old process (17 agent runs per feature):** 2.0 used 4 runs for a clean Small feature
and 8 for one that had to step up to Medium. That is 53–76% fewer runs, and the step up needed no
action from the owner.

## QA proves it fails when it should

- Broke Gallery's page on purpose: `app.js` ignored "Oldest first". The API was left correct.
- Replay of feature 1's QA: **AC-1 (API) passed and AC-2 (page) failed.** The diagnosis was exact:
  "picking 'Oldest first' … leaves the tiles c, b, a … the choice itself reads 'Newest first' again."
- Reverted. Replay passed 1/1 with **0 AI calls**.
- The failure also made NeonCore add a stage of its own, "Fix what Browser QA found: AC-2". Its plan saw
  the break was already gone ("no product change expected"), it ran 3 agent runs and finished without
  touching code.

## Findings

NeonCore:
1. **Command criteria were sent to browser QA.** "`npm run sandbox:check` exits 0" became a browser
   sentence. **Fixed:** `server/src/lib/qa/feature-link.ts` plus a test. Not committed yet.
2. **QA tests share one sandbox's data.** Feature 1 needs exactly a/b/c.png and feature 2 needs its
   flux/zimage pictures. Whichever set is in place, the other test fails. Needed: per-test setup data,
   or a sandbox per test. *As of now the sandbox holds feature 2's pictures, so feature 1's next
   replay will fail.*
3. **QA questions block the cartridge.** The same cartridge builds and runs QA. Its AskUserQuestion
   holds up everything else (a 2 h stall), and a server restart can lose the answer.
4. **Changing a feature's criteria resets its QA to "not-run",** and nothing runs it again until the
   epic finishes. It had to be started by hand.
5. **A QA run can't be cancelled.** There is no route for it. A run that fails on a data clash goes to
   "repair" and asks the cartridge another question.
6. **There are many small owner taps.** Accept and start are separate calls, and "mark done" is
   manual for every feature.

Studio:
7. **Real race in the Gallery:** a search typed within about 2 s of opening the page is dropped. The
   box keeps the text, but the list ignores it. Found by QA, which was flaky without a wait.
8. `sandbox:check` didn't pass on a Mac before this work. ffprobe was missing, a Chrome test failed and
   the run took 14 minutes. Feature 1's Medium build fixed all three (4fb9df9).
9. The running sandbox doesn't reload its Python code, so QA of a server change needs a restart.

Also, operator error: feature 3 was created twice. I cancelled the duplicate and deleted it with its goal.

## Touchpoints outside the build (QA)

- Feature 1 QA: 3 cartridge questions (a stale sandbox, test data, and the command criterion, finding 1).
- Break test: 3 questions and 1 message, all caused by findings 2 and 7.
