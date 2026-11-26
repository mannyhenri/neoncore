# CodeAtlas 3: every cartridge spawn and stop path

Hand-off to the review stage (Phase 4), as asked for by the build stage's brief. Each path below
names the code and the test that proves it. All model work goes through `atlasCartridges()`
(`server/src/lib/atlas/cartridges.ts`); nothing else in CodeAtlas starts a cartridge.

## The one lifetime

`withCartridge(spec, body)` (cartridges.ts):
- `start(spec)`, then `body(send)`, then `stop(id)` in a `finally`, exactly once.
- A failed `start` is never stopped, because there is no cartridge.
- A failing `stop` is logged and never hides the body's outcome.
- Proved by `server/test/atlas-cartridges.test.ts` › "withCartridge stops exactly once on every exit…", over six cases:
  - returns
  - throws
  - send fails
  - stop fails after a result
  - stop fails after an error
  - start fails

## Meaning runs (`server/src/lib/atlas/meaning.ts` startRun)

| Situation | Started? | Stopped by | Test |
|---|---|---|---|
| Nothing pending | no | — | acceptance ac-3-cache; atlas-meaning-run (cap ∞ re-run) |
| Even batch 1 exceeds the cap (cap 0, cap < batch 1) | no | — | atlas-meaning-run › cap set {0, t1−1} → 0 started |
| All batches answered → `done` | yes, once | withCartridge finally | acceptance ac-2-run (0 running after); atlas-meaning-run › done |
| Cap reached before a later batch → `stopped`/`cap` | yes | finally (Stop thrown before the next send) | acceptance ac-5-cap; atlas-meaning-run › cap = t1 |
| A batch not answered in BATCH_TIMEOUT (10 min) → `failed`/`timeout` | yes | finally (the timer rejects the batch) | atlas-meaning-run › silent |
| A prompt cannot be sent → `failed`/`failed` | yes | finally | atlas-meaning-run › send-fails |
| The cartridge cannot start → `failed`/`failed` | start threw | never (none exists) | atlas-meaning-run › start-fails |
| The map is deleted mid-run → `failed` ("the map was removed") | yes | `endMeaningFor` rejects the waiting batch → finally; DELETE awaits it before deleting files | atlas-meaning-submit › map removed mid-run |

## Ask (`server/src/lib/atlas/ask.ts` askQuestion)

| Situation | Started? | Stopped by | Test |
|---|---|---|---|
| Answered | yes, once | withCartridge finally, BEFORE the Ask is returned | acceptance ac-6-citations (0 running after); atlas-ask › citations |
| No answer in ASK_TIMEOUT (5 min) → `failed` | yes | finally | atlas-ask › never answers |
| Cannot start → `failed` | start threw | never | atlas-ask › cannot start |
| The map is deleted mid-Ask → `failed` | yes | `endAsksFor` rejects → finally; DELETE awaits it | atlas-meaning-submit › map removed mid-Ask |

## The real launcher (`relayLauncher`, cartridges.ts)

- **Start.**
  - Pre-trusts the folder (otherwise Claude's trust prompt defaults to "No, exit").
  - Writes a NeonCore-only MCP config (mode 0600).
  - Spawns the installed relay headless: `node ~/.neoncore/relay/index.js -- --restricted --tools Read,Grep,Glob,LS --permission-mode dontAsk --strict-mcp-config --mcp-config <file> --allowedTools … --disallowedTools …`, with cwd = the repo.
  - Waits for registration (session `relay-<pid>`) and for the inbox.
- **A start that fails** kills the relay, removes the config and marks the agent offline. A failed start is a relay that exits, never registers or never opens its inbox within 90 s.
  - Test: atlas-cartridges › "a relay that dies, never registers or never gets an inbox…".
- **Stop.**
  - SIGTERM, then SIGKILL after 5 s.
  - Removes the MCP config and marks the agent offline. Stopping twice is harmless.
  - Tests: atlas-cartridges › "the relay launcher: spawn, register, send, stop" and "a real spawned relay process is gone after stop".
- **Read-only.** The flags were checked live with Claude Code 2.1.296 in a throwaway repo (runlog T4).
  - Only Glob, Grep and Read are available.
  - No file is written, no worktree is created, and no other session is reached.
  - Without `--tools`, SendMessage and EnterWorktree were loadable. That is why `--tools` is set.

## Not yet exercised

A full launch registered with a running NeonCore server (a real relay plus an interactive claude
session doing a real meaning run) has not been run. It registers a real cartridge with the person's
server, so it waits for the person's OK. Everything up to that point is covered by the tests above.
