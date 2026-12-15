# Setting up QA and the tester loop

Everything needed to go from a fresh NeonCore to:

- **QA**: every finished feature is checked against its acceptance criteria in a real browser, and every finished epic is re-checked as a whole.
- **The tester loop**: people outside your network try the app and send feedback from inside it. Each piece of feedback becomes a plan you approve with one tap.
- **Previews** (Stage 2): each finished feature runs as its own link that testers can open.
- **Desktop installs** (Stage 3): a desktop app is installed once and then updates itself with each finished feature.

Do the parts in order. Each one ends with a **Check** that proves it works before you move on.
The QA parts (0–2) work without the tester loop. The tester loop (3–8) needs part 0.

| Part | What | Needed for |
|---|---|---|
| 0 | NeonCore running, the right `NEONCORE_URL` on every Mac | everything |
| 1 | A QA target (how to open and start the app) | QA |
| 2 | Feature and epic QA, including features in no epic | QA |
| 3 | Rotate the fleet token | the tunnel |
| 4 | The tunnel (quick or named) | testers outside your network |
| 5 | Turn testing on: script tag, origins, testers | the tester loop |
| 6 | The hub, and linking your other Macs | more than one Mac |
| 7 | Previews | web apps / web UIs |
| 8 | Desktop installs (GitHub Actions + signing) | desktop apps (Tauri) |
| 9 | Checking all of it end to end | — |

---

## 0 · NeonCore and the Macs

**Prerequisites on the Mac that runs NeonCore**

- Node 20+.
- `gh`, logged in to an account that can read the project repos. Check with `gh auth status`. A "Repository not found" error from `gh` is almost always the wrong account.
- `cloudflared` (part 4): `brew install cloudflared`.
- Playwright's Chromium for QA replays: `cd packages/qa-runner && npx playwright install chromium`.

**Run it**

```bash
cd server && npm install && npm run build && npm start      # http://localhost:4040
cd dashboard && npm install && npm run build                # the dashboard served by the server
```

**`NEONCORE_URL` on every Mac.** The cartridges' hooks report to `NEONCORE_URL`, which defaults to `http://localhost:4040`. On a Mac whose cartridges should report to *another* Mac's NeonCore, set it in the shell profile the cartridges start from. A wrong `NEONCORE_URL` is the first thing to check when NeonCore "goes quiet": the hooks silently post to the wrong machine.

**Check:** `curl -s localhost:4040/api/health` answers. The dashboard opens, and your cartridges show as connected.

---

## 1 · A QA target

**QA → Targets → New target.** A target is one app that QA can drive:

| Field | What to put |
|---|---|
| Project, Cartridge | the project, and the cartridge that writes the tests (it reads the code) |
| Base URL, allowed hosts | where the app is, e.g. `http://localhost:8188/studio/`; the browser never leaves these hosts |
| Logins (optional) | role → the *names* of env variables holding the user and password (never the values) |
| Start command / Start in folder / Seconds to wait | how QA starts the app when it isn't running |
| **Every test on its own data** | strongly recommended — see below |

**Every test on its own data (isolate).** With this on, QA starts a *fresh copy of the app for every test*:

- The start command must listen on **`$PORT`**.
- It must keep all its data in **`$NEONCORE_QA_DATA`**, an empty folder per test that is deleted afterwards.
- `$QA_BASE_URL` is set too.

Tests can then never trample each other's data, or yours.

Example (Studio's real target):

```
Start command:  SANDBOX_RUN=$NEONCORE_QA_DATA/run SANDBOX_JOBS=$NEONCORE_QA_DATA/jobs python3 scripts/sandbox.py start --empty --port $PORT --no-open
Start in folder: (blank = the repo root)
Seconds to wait: 90
```

**Check:** in **QA → Tests**, write one sentence test ("Open the home page and check the title says Studio") and run it. The first run is *authored* by the cartridge, and later runs replay without AI. It should pass, and the report should show a screenshot per step.

A run that went wrong (wrong target, a stuck cartridge, a hanging replay) can be stopped with **Cancel run** in **QA → Runs**. A cancelled run is shown as *Cancelled* and never counts as a failure.

---

## 2 · Feature and epic QA

Nothing to switch on: it follows the roadmap.

- **A feature is done** → its acceptance criteria become a QA test, and it runs once. The feature's QA chip shows the result per criterion, with screenshots. A failure goes to repair first, then to the fix loop.
- **An epic is done** → every feature's locked tests run together, plus the project's **QA command**. A failed epic run blocks *Passed QA*.
  - Set the QA command under **Project → settings → QA command (optional)**, e.g. `npm run sandbox:check`.
  - An epic can override the command.
- **A feature in no epic** is checked the same way, as an "epic of one", when it is done. It appears in **QA → Epic QA** marked *no epic*, with **Run checks** / **Run again**.
  - Only features finished *after* this was installed run by themselves, so an upgrade doesn't fire a burst of old runs.
  - Older ones: press **Run checks**.
  - Imported features are skipped.

**Acceptance contract (goal pilots).**

- Before building, a pilot writes tests for each criterion.
- Tests for *new* behaviour must fail before the work.
- Tests for something that *already holds* are marked **guard** and must pass before the work.
- In balanced and hands-off modes, NeonCore sends wrong-colour tests back once by itself. If they are still wrong, the pilot is blocked, and **Needs you** says why.

**Check:** QA → Epic QA lists your epics and done no-epic features. Press **Run checks** on one; it ends passed or failed with its checks listed.

---

## 3 · Rotate the fleet token (once)

The tunnel refuses to start while the fleet token is a placeholder (`dev-token`, short or guessable).

**Testers → Reach → Rotate fleet token.** This writes a new random token, and also updates the token file if there is one.

> ⚠️ **This cuts off every Mac and cartridge that uses the old token** until they get the new one. Do it at a quiet moment, then update the other Macs: their `NEONCORE_FLEET_TOKEN` / token file, and the cartridges (restart them).
> If the token comes from `NEONCORE_FLEET_TOKEN` in the environment, rotation is refused; change it there instead.

**Check:** Testers → Reach no longer warns about a placeholder token. `curl -H "Authorization: Bearer <new token>" localhost:4040/api/agents` works, and the old token gets 401 in strict mode.

---

## 4 · The tunnel

Only `/api/t/*` (the tester routes) goes through the tunnel:

- A small gateway on `127.0.0.1:4041` forwards just those paths.
- It strips `Authorization` and `Cookie`.
- It answers 404 to everything else.

The dashboard and the rest of the API never leave the Mac.

**Quick (no account, for a round of testing):** **Testers → Reach → Turn on → Quick.** You get a random `https://….trycloudflare.com` that changes on every start.

**Named (stable links, recommended):** once, on the hub Mac:

```bash
cloudflared tunnel login                                  # pick your domain
cloudflared tunnel create neoncore-testers
cloudflared tunnel route dns neoncore-testers testers.example.com
cloudflared tunnel route dns neoncore-testers '*.preview.example.com'   # for previews (part 7)
```

Then **Testers → Reach → Turn on → Named**:

| Setting | Value |
|---|---|
| tunnel | `neoncore-testers` |
| hostname | `testers.example.com` |
| preview domain | `preview.example.com` |

NeonCore writes `~/.neoncore/tester/cloudflared.yml` and runs it.

**Check:** `curl -s https://testers.example.com/api/health` gives **404** (the gateway hides it), while `curl -s https://testers.example.com/api/t/x/feedback.js` gives the "unknown key" script. Both are correct.

---

## 5 · Turn testing on

On **one** Mac only, the project's hub (part 6): **Project → Testers → Turn testing on.**

1. **The script tag.** Copy it into the app's HTML, so every page gets a Feedback button:
   ```html
   <script src="https://testers.example.com/api/t/<project key>/feedback.js" defer></script>
   ```
   Builds can add `<meta name="neoncore-build" content="<commit or version>">`, so each item says which build it came from.
2. **App address and allowed origins.** The app's own origin(s), e.g. `https://studio.example.com`. Posts from any other origin are refused.
3. **Planner cartridge.** The cartridge that sorts feedback into groups and writes the fix plans. By default it is the project's own.
4. **Testers.** Add each person. They get a personal link: their page lists what they sent, what became of each item, and what is ready to try or install.

**Revoking.**

- *Revoke key* stops all intake with 410; items already in are kept and still worked.
- Revoking a tester removes only their page.

**Check:** open a tester link, send a note with a screenshot, and within a minute it appears under **Feedback**, grouped. Press **Plan**: a feature plan appears that waits for your one-tap approval. Nothing is built without it.

---

## 6 · The hub, and your other Macs

A project's testers, feedback, previews and installs live on **one** Mac, the **hub**. Pick the one that stays on; previews and downloads stop while it sleeps.

On the hub: **Testers → Previews → Hub code → Copy.** On each other Mac, in the same project's Testers tab (testing *off* there), paste the hub code and press **Link**.

When a feature finishes on a linked Mac, it tells the hub:

- The hub fetches the **pushed** branch into its own clone. It finds the clone by remote URL, since paths differ between Macs.
- The hub then makes the preview and/or the desktop build.

Push feature branches. A branch that exists only on the laptop can't be previewed or built.

**Check:** finish (or push and send) a feature on the laptop. It appears in the hub's Previews (or Desktop installs) list, "from <laptop name>".

---

## 7 · Previews (web apps and web UIs)

**Testers → Previews → recipe:**

| Field | Example |
|---|---|
| Start command — listens on `$PORT`; data in `$NEONCORE_PREVIEW_DATA` | `npm run preview -- --port $PORT --data $NEONCORE_PREVIEW_DATA` |
| Seed command (optional, once per build) | `npm ci && npm run seed -- --data $NEONCORE_PREVIEW_DATA` |
| Folder in the repo | `web` |
| Where testers land | `/studio/` |
| Hosted backend (optional) | `https://api-staging.example.com`, given as `$BACKEND_URL` |

How a preview runs:

- When a feature finishes, the hub checks out its branch in a worktree, seeds fresh data and starts it behind a gate.
- The gate admits only tester links, injects the build tag and the Feedback button, and lets the button reach only this project's `/api/t/<key>`.
- Testers see **Try it** on their page.
- A preview lasts until the feature is built again, or 7 days.

**Previews on their own address:**

- With a named tunnel and a preview domain, each preview is `<feature>.preview.example.com`.
- With a quick tunnel, each gets its own random address.
- With neither, previews are LAN-only.

**Check:** **Preview a pushed branch now** → *live* → **Open**. From a tester link, **Try it** opens the same app with the Feedback button. Feedback sent there names the feature.

---

## 8 · Desktop installs (Tauri apps)

What it does:

- When a feature finishes, the hub asks **GitHub Actions** to build its pushed branch as version `<base>-tester.<n>`. `n` counts up, so every build is an update.
- CI signs the build with **your** certificates, which live in the repo's GitHub secrets and never in NeonCore.
- CI tells the hub; the hub downloads the installers and serves them.
- Testers install once from their page. After that, the app's updater checks the hub and updates itself, and the Feedback button is inside, because the UI is the same web code.

### 8.1 The app (once)

- Add the updater plugin: `npm run tauri add updater`. This adds `tauri-plugin-updater` and its capability.
- On start, check for an update and install it. Use `check()` / `downloadAndInstall()` from `@tauri-apps/plugin-updater`, then relaunch.
- You don't need to set the endpoint or the public key in the repo; the workflow writes both into `tauri.conf.json` at build time.
- Load the feedback script in the app's HTML (part 5). Add `tauri://localhost` (macOS) and `http://tauri.localhost` (Windows) to the **allowed origins**.

### 8.2 In NeonCore

**Testers → Desktop installs → Turn on desktop installs.**

- Set the **base version** (e.g. `1.4.0`, so builds are `1.4.0-tester.1`, `.2`, …). Keep it **below** your next public release: a full `1.4.0` counts as newer than any `1.4.0-tester.n`.
- Set the **app folder** if the Tauri app isn't at the repo root. It is the folder containing `src-tauri`.

Then:

1. **Add the build workflow.** This writes `.github/workflows/neoncore-tester-build.yml` into the project's repo. **Commit and push it**; it must be on the branches you build. It never overwrites a copy you've changed unless you confirm.
2. **Add the secrets** in GitHub: repo → Settings → Secrets and variables → Actions.

| Secret | Where it comes from |
|---|---|
| `NEONCORE_HUB_URL` | Desktop installs → Copy (the hub's tester address for this project) |
| `NEONCORE_PUBLISH_KEY` | Desktop installs → Copy (shown hidden) |
| `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | `npx tauri signer generate -w ~/.tauri/neoncore-testers.key` (keep the file safe) |
| `TAURI_UPDATER_PUBKEY` | the `.pub` printed by the same command |
| `APPLE_CERTIFICATE` | your *Developer ID Application* certificate exported as `.p12`, then `base64 -i cert.p12` |
| `APPLE_CERTIFICATE_PASSWORD` | the `.p12` export password |
| `APPLE_SIGNING_IDENTITY` | `Developer ID Application: Your Name (TEAMID)` |
| `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` | notarization: your Apple ID, an **app-specific password** (appleid.apple.com), and the team id |

What happens if a secret is missing:

- **Windows signing:** the workflow builds unsigned Windows installers. Testers see a SmartScreen warning on first install, and updates still verify by the Tauri key. To sign, add your Windows certificate per Tauri's Windows signing guide.
- **No Apple secrets:** the Mac build is unsigned, and Gatekeeper blocks it on testers' Macs. Fine for your own Mac only.
- **No Tauri signing key:** updates can't be verified, and the updater refuses them.

3. **The tunnel must be on** (part 4). GitHub reports to the hub through it, and testers download through it.

The workflow builds on macOS (Apple silicon and Intel) and Windows:

- Each platform's files are one artifact named `tester-<platform>`.
- The hub picks the **update**, the file with a `.sig` beside it (`.app.tar.gz` / `-setup.exe` / `.msi` / `.AppImage`).
- It picks the **installer**, the file a person opens (`.dmg` / `-setup.exe` / `.msi` / `.AppImage`).
- Files are kept in `~/.neoncore/tester/releases/<release id>/`.

**Addresses the hub serves** (all under the tunnel, all keyed):

| Path | What |
|---|---|
| `/api/t/<key>/updates/{{target}}/{{arch}}/{{current_version}}` | the Tauri updater: JSON when newer, else 204 |
| `/api/t/<key>/downloads/<release>/<file>` | installers and updates (only files a release lists) |
| `/api/t/<key>/p/<tester>/installs` | the newest installer per platform, for the tester page |
| `POST /api/t/<key>/releases` | CI reports a finished build (publish key) |

**Check:**

1. **Desktop installs → Build a pushed branch now** → a row `1.4.0-tester.N · building`, with a link to the CI run once it reports.
2. After CI finishes (about 15–40 min): the row turns **ready**, listing `darwin-aarch64 · darwin-x86_64 · windows-x86_64`.
3. A tester's page shows **Install the app** with a Download per platform.
4. Install it, build another branch, and reopen the app: it offers the update.
5. Done by hand:
   ```bash
   curl -i https://testers.example.com/api/t/<key>/updates/darwin/aarch64/0.0.1    # 200 + JSON
   curl -i https://testers.example.com/api/t/<key>/updates/darwin/aarch64/9.9.9    # 204
   ```

If a build row says **failed**, its message says what to do:

- the workflow isn't on that branch → commit and push it;
- the repo isn't on GitHub;
- the CI build failed → see the run;
- no `tester-<platform>` artifacts → the build produced nothing to serve.

---

## 9 · End to end

| # | Do | Expect |
|---|---|---|
| 1 | Finish a feature with acceptance criteria | Its QA runs once; the chip shows each criterion with a screenshot |
| 2 | Finish an epic (or a feature in no epic) | QA → Epic QA: a run with every locked test + the QA command |
| 3 | Cancel a run in QA → Runs | *Cancelled*; nothing marked failed; no fix loop |
| 4 | Open a tester link from your phone (off Wi-Fi) | Their page loads through the tunnel |
| 5 | Send feedback with a screenshot from the app | It arrives grouped, with URL, build and screenshot; **Plan** → approve with one tap |
| 6 | Finish a feature (web) | Tester page: **Try it** → the preview |
| 7 | Finish a feature (desktop) | A build turns ready; the installed app offers the update |

Automated checks for all of this:

```bash
cd server && NODE_ENV=test node --import tsx --test \
  test/qa-cancel.test.ts test/epic-acceptance.test.ts test/qa-feature-link.test.ts \
  test/tester-loop.test.ts test/tester-previews.test.ts test/tester-releases.test.ts
cd dashboard && npx vitest run src/components/qa src/components/__tests__/TestersDesktop.test.tsx
```

## Where things live

| What | Where |
|---|---|
| QA evidence (screenshots, traces, reports) | `~/.neoncore/qa/runs/<run>/` (`NEONCORE_QA_DIR`) |
| Tester screenshots | `~/.neoncore/tester/screenshots/` (`NEONCORE_TESTER_DIR`) |
| Preview worktrees and data | `~/.neoncore/previews/` (`NEONCORE_PREVIEW_DIR`; ports from `NEONCORE_PREVIEW_PORT_START`, default 4100) |
| Desktop builds | `~/.neoncore/tester/releases/` (`NEONCORE_RELEASES_DIR`) |
| Named tunnel config | `~/.neoncore/tester/cloudflared.yml` |
| Design notes | `docs/plans/qa-section.md`, `docs/plans/epic-qa-any-project.md`; code in `server/src/lib/qa/*` and `server/src/lib/tester/*` |
