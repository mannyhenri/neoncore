# Setting up QA and the tester loop

Everything needed to go from a fresh NeonCore to:

- **QA**: every finished feature is checked against its acceptance criteria in a real browser, and every finished epic is re-checked as a whole.
- **The tester loop**: people outside your network try the app and send feedback from inside it. NeonCore sorts each piece of feedback, and **you decide what it becomes**: a bug fix, a change, a learning issue, or won't fix. Nothing becomes a feature without you.
- **Previews** (Stage 2): each finished feature that passed its QA runs as its own link that testers can open.
- **Tester builds** (Stage 3): the hub Mac builds each finished feature itself — no CI, nothing billed. Desktop apps install once and update themselves; Android testers download the .apk; iPhone testers get it through TestFlight.
- **Phones in the browser** (Stage 3B): testers use a real iPhone simulator or Android emulator running on the hub, from their browser, and send feedback from beside it. Web apps open in the phone's browser; native apps run their newest build.
- **"Fixed — please check"**: a fix is called fixed only after it reaches the testers. Each tester confirms it works, or says it's still broken, which sends it straight back to be fixed.
- **Test rounds and trends**: every version that reaches the testers tells them how to test it (plain steps) and what to answer (yes/no about each outcome, how easy it was, what was confusing). NeonCore tracks each issue as a trend across testers, or as one tester's problem, and says why.

Do the parts in order. Each one ends with a **Check** that proves it works before you move on.
The QA parts (0–2) work without the tester loop. The tester loop (3–11) needs part 0.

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
| 8 | Tester builds on the hub: desktop, Android, TestFlight | desktop and mobile apps |
| 9 | Phones in the browser: iPhone simulator, Android emulator | mobile experience (web or native) |
| 10 | "Fixed — please check": testers confirm each fix | closing the loop |
| 11 | Test rounds: what testers do and answer, and trends across testers | knowing it works for everyone |
| 12 | Test it yourself, start to finish | — |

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

- **A feature is built** (its pipeline finishes, its branch is pushed) → its acceptance criteria are its QA test, and it runs at once, off the feature's branch. **Testers get nothing until it passes.**
  - Passed → the preview and tester builds start (parts 7–8). **QA → Features under test** shows *Testers: QA passed — sent to testers*.
  - Failed → not sent. A fix stage is added to the feature's pipeline; when it finishes, QA runs again. After 2 fixes that still fail, it stops and you decide.
  - Could not run (cancelled, the app did not start) → not sent, and you are told. Press **Run** on the feature; it goes out when a run passes.
  - A project with no QA target, or a feature with no criterion a browser can check, goes to testers at once: there is nothing to prove it with.
- **An epic is done** → every feature's browser test runs again, together. The feature's QA chip shows the result per criterion, with screenshots. A failure goes to repair first, then to the fix loop.
- **An epic is done** → every feature's locked tests run together, plus the project's **QA command**. A failed epic run blocks *Passed QA*.
  - Set the QA command under **Project → settings → QA command (optional)**, e.g. `npm run sandbox:check`.
  - An epic can override the command.
- **A feature in no epic** is checked the same way, as an "epic of one", when it is done. It appears in **QA → Epic QA** marked *no epic*, with **Run checks** / **Run again**.
  - Only features finished *after* this was installed run by themselves, so an upgrade doesn't fire a burst of old runs.
  - Older ones: press **Run checks**.
  - Imported features are skipped.

**When QA fails: the fix loop.** You don't need to do anything:

1. The feature is reopened (no longer done), and a "Fix what QA found" stage is added to its pipeline with the failing checks and what QA saw. It starts at once.
2. When the fix finishes, the feature is **marked done again by itself**. That re-runs QA and starts a new preview or build for testers.
3. **Its PR is merged only after QA passes** for that finish. If QA fails again, it goes back for another fix.
4. You're asked only when:
   - QA still fails after **2** fixes ("your call");
   - QA couldn't run at all (it's held, not merged);
   - a locked acceptance test was changed (only you can accept that).

   If nothing checks the fixed feature within 30 minutes (no QA target or tests for it), it's merged, as marking it done would have done.

A tester saying **Still broken** (part 10) goes through the same loop.

Marking a feature done (or reopening it) yourself always takes over from this.

**Merging is automatic, wherever the feature was built.** There's no PR for you to approve:
- **Built in its own worktree:** its PR is merged when the feature is done.
- **Built in the project's own folder on a branch:** NeonCore records that branch when the pipeline finishes. When the feature is done, it pushes the branch, opens a PR (or reuses one you opened) and merges it. It then moves your folder back to main and deletes the branch.
  - It never commits changes you haven't committed, and never switches a folder that has them. The committed work still merges.
- **A PR that can't merge** (a conflict, or a required review) is left open, and **Needs you** says why.
- **Want to approve it yourself?** Choose **I'll merge it myself** on the done step of a worktree feature. Its PR then stays open for you.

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

- When a feature finishes and its QA has passed (part 2), the hub checks out its branch in a worktree, seeds fresh data and starts it behind a gate.
- The gate admits only tester links, injects the build tag and the Feedback button, and lets the button reach only this project's `/api/t/<key>`.
- Testers see it under **What to test** on their page, with **Open it to test**.
- A preview lasts until the feature is built again, or 7 days.

**Previews on their own address:**

- With a named tunnel and a preview domain, each preview is `<feature>.preview.example.com`.
- With a quick tunnel, each gets its own random address.
- With neither, previews are LAN-only.

**Check:** **Preview a pushed branch now** → *live* → **Open**. From a tester link, **Try it** opens the same app with the Feedback button. Feedback sent there names the feature.

---

## 8 · Tester builds on the hub (desktop, Android, TestFlight)

When a feature finishes and its QA has passed (part 2), **the hub Mac builds its pushed branch itself**:

- There is no CI and nothing is billed.
- Builds run one at a time, in a throwaway checkout, for every platform turned on in **Testers → Builds & phones**.
- That section offers only what the project's repo holds: a Tauri app (`src-tauri`), an Android app (`gradlew`), an iOS app (`.xcodeproj` / `.xcworkspace`). **A web app is offered nothing to build** — its testers use previews (part 7) and install nothing.
- Each build is version `<base>-tester.<n>`, and `n` counts up per project, so every build is newer than the last.
- A feature finished on a linked Mac is built on the hub, from the pushed branch.

Signing never leaves the hub:

- The Tauri updater key is **read from a file path** you give.
- The Apple certificate is in this Mac's **keychain**.
- Apple notarization and the Tauri key's password come from **NeonCore's own environment**.
- The App Store Connect key (`.p8`) sits in `~/.appstoreconnect/private_keys/`.
- NeonCore stores only the names: a path, an identity, a key id.

NeonCore works these out itself, so they are not asked for:

- **the version** — the app's own: `src-tauri/tauri.conf.json`, else the `package.json` beside it, else the repo's `package.json`, else `0.1.0`. A full `1.4.0` counts as newer than every `1.4.0-tester.n`, so bump the app's version when you release publicly;
- **the app folders** — wherever the checkout holds `src-tauri`, `gradlew`, the Xcode project;
- **the Apple signing identity** — this Mac's *Developer ID Application* certificate, when the keychain has exactly one. Otherwise the app is ad-hoc signed: testers right-click → Open the first time;
- **the Android package id** (read from the .apk) and **the Android device** (asked only when the hub has more than one).

Every command you give NeonCore runs in the feature's checkout, with these variables set:

| Variable | Example | Use it for |
|---|---|---|
| `NEONCORE_VERSION` | `1.4.0-tester.3` | the version name testers see |
| `NEONCORE_BASE_VERSION` | `1.4.0` | iOS `CFBundleShortVersionString` (must be plain numbers) |
| `NEONCORE_BUILD_NUMBER` | `3` (always increasing) | Android `versionCode`, iOS `CFBundleVersion` |
| `NEONCORE_OUT` | a fresh empty folder | **put the built .apk / .ipa / .app here** |

### 8.1 Desktop app (Tauri)

**Once, on the hub:**

```bash
rustup target add aarch64-apple-darwin x86_64-apple-darwin    # universal Mac builds
npx tauri signer generate -w ~/.tauri/testers.key              # the updater key pair; keep the file safe
```

Then:

- Put the key's password in NeonCore's environment as `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, for example in the shell profile it starts from.
- For notarized Mac builds, also set `APPLE_ID`, `APPLE_PASSWORD` (an app-specific password) and `APPLE_TEAM_ID`. Your *Developer ID Application* certificate must be in this Mac's login keychain.

**In the app:**

- Add the updater plugin: `npm run tauri add updater`.
- On start, check for an update and install it, using `check()` / `downloadAndInstall()` from `@tauri-apps/plugin-updater`.
- Load the feedback script (part 5). Add `tauri://localhost` and `http://tauri.localhost` to the allowed origins.
- You don't need to set the update address or public key in the repo. NeonCore passes them with `tauri build --config`, and nothing in the repo is changed.

**In Testers → Builds & phones → Desktop app (Tauri):**

| Setting | Value |
|---|---|
| Updater signing key | `~/.tauri/testers.key` |
| Updater public key | the text of `~/.tauri/testers.key.pub` |
| Windows installer | optional, **experimental**. Tauri cross-compiles it on the Mac. Install `brew install nsis llvm`, `cargo install cargo-xwin` and `rustup target add x86_64-pc-windows-msvc`. The installer is unsigned, so Windows shows an "unknown publisher" warning. |

Rust's build cache is kept per project under `~/.neoncore/tester/releases/cache/`, so rebuilds take minutes, not a cold compile.

### 8.2 Android

In **Android (.apk testers download)**:

| Setting | Value |
|---|---|
| Build command | e.g. `./gradlew assembleRelease -PversionCode=$NEONCORE_BUILD_NUMBER -PversionName=$NEONCORE_VERSION && cp app/build/outputs/apk/release/*.apk $NEONCORE_OUT/`. Use whatever your project builds with (Gradle, `npx tauri android build`, `eas build --local`, `flutter build apk`); the only rule is that the `.apk` ends up in `$NEONCORE_OUT`. |

Testers download the `.apk` from their page and allow installing from that source. Each new build is installed the same way; Android has no silent updates outside the Play Store.

### 8.3 iPhone → TestFlight

TestFlight is Apple's own tester channel and free with your developer account.

**Once:**

1. In App Store Connect → Users and Access → **Integrations**, create an API key with the *App Manager* role.
2. Put the downloaded `AuthKey_<KEYID>.p8` in `~/.appstoreconnect/private_keys/` on the hub.
3. In TestFlight, create an *external* group and turn on its **public link**.

In **iPhone → TestFlight**:

| Setting | Value |
|---|---|
| Build command | it must leave a **signed .ipa** in `$NEONCORE_OUT`, e.g. `xcodebuild -scheme App -configuration Release -archivePath build/App.xcarchive archive MARKETING_VERSION=$NEONCORE_BASE_VERSION CURRENT_PROJECT_VERSION=$NEONCORE_BUILD_NUMBER && xcodebuild -exportArchive -archivePath build/App.xcarchive -exportOptionsPlist ExportOptions.plist -exportPath $NEONCORE_OUT` (`ExportOptions.plist` with `method` = `app-store-connect`) |
| TestFlight public link | `https://testflight.apple.com/join/…` |
| Key id, Issuer id | from step 1 |

NeonCore uploads the .ipa with `xcrun altool --upload-app`. Testers see **iPhone (TestFlight)** on their page. New builds appear in TestFlight after Apple processes them, usually within 5–30 minutes. The first build for an external group also waits for Apple's beta review.

**Check (all of part 8):**

1. **Build a pushed branch now** → a row `1.4.0-tester.N` with one line per platform (*Mac: building*, *Android: queued*…).
2. Click a platform to see its log.
3. When it's **ready**, a tester's page shows **Install the app**: Mac / Windows / Android downloads with how-to text, and *iPhone (TestFlight)*.
4. Install the Mac app, build another branch, and reopen the app: it offers the update.
5. By hand:
   ```bash
   curl -i https://testers.example.com/api/t/<key>/updates/darwin/aarch64/0.0.1   # 200 + JSON
   curl -i https://testers.example.com/api/t/<key>/updates/darwin/aarch64/9.9.9   # 204
   ```

When a platform fails, the others still ship. The release says which one failed and why:

- the branch isn't pushed;
- the branch has no Tauri app;
- the signing key isn't at the path given;
- no `.apk` / `.ipa` / `.app` was left in `$NEONCORE_OUT`;
- the App Store Connect key isn't set.

---

## 9 · Phones in the browser (iPhone simulator, Android emulator)

A tester tests the mobile experience from their own browser, on any computer. The phone is a real iPhone simulator or Android emulator running on the hub. The hub:

- boots a fresh simulator or emulator;
- opens what is being tested:
  - **Web app:** every preview on the tester page has **Try on an iPhone** / **Try on Android**. The phone opens that preview in Safari or Chrome. No build is needed; the preview's own Feedback button works inside it too.
  - **Native app:** **Try it on an iPhone / Android** installs and launches the newest simulator build or `.apk` (part 8).
- streams its screen to their browser at about 2–4 frames a second (enough to test flows; this is not a game stream).

Testers can:

- click to tap, drag to swipe, type, and press Home or Back;
- send feedback with **Send feedback** next to the phone. **What the phone shows is attached**, along with the build (or the preview's commit) and its feature.

From there it follows the same loop as any feedback: it is grouped on that feature, and waits for your decision.

It runs on the hub, so it's free. The limits that come with that:

- Two phones at once.
- A phone nobody touches for 10 minutes is shut down, and any phone after an hour.
- Restarting NeonCore ends every session and deletes the devices it made (simulators named `nc-sim-…`).
- Phones work only while the hub is awake.

### 9.1 iPhone simulator

- Xcode, with an iOS simulator runtime (Xcode → Settings → Components).
- **For taps and typing:** install **AXe** (`brew install cameroncooke/axe/axe`) or Meta's **idb**. `simctl` can't tap. Without either, the iPhone is *view-only*: testers can look and send feedback, and the panel says so.
- In **iPhone simulator in the browser**:
  - **Simulator build command** (shown only when the repo holds an iOS app): it must leave a *simulator* `.app` in `$NEONCORE_OUT`, e.g. `xcodebuild -scheme App -sdk iphonesimulator -configuration Debug -derivedDataPath build CURRENT_PROJECT_VERSION=$NEONCORE_BUILD_NUMBER && cp -R build/Build/Products/Debug-iphonesimulator/App.app $NEONCORE_OUT/`. A simulator build needs no signing. It must be built for this Mac's chip; an Intel Mac runs `x86_64` simulator apps.
  - The simulator is an iPhone 16 Pro, on the newest iOS runtime that runs it.

### 9.2 Android emulator

- The Android SDK with the emulator, at `~/Library/Android/sdk`, or set `ANDROID_HOME`.
- One **Android Virtual Device**, made in Android Studio → Device Manager.
- Turn on **Android emulator in the browser**. With one AVD there is nothing to pick; with several, choose the device. For a web app that is all. For a native app it runs the Android `.apk` from part 8.2, so turn that on too.
- Chrome's welcome screens are skipped automatically. The phone reaches the preview on this Mac at `10.0.2.2`.
- Each session starts the AVD *read-only*, so several can run from one AVD and nothing a tester does is kept.

**Check (part 9):**

```bash
cd server && npx tsx scripts/check-phones.ts \
  --ios path/to/App.app --android path/to/app.apk --avd Pixel_9 --tap 0.5,0.5
```

For a web app, give the address this Mac sees instead:

```bash
cd server && npx tsx scripts/check-phones.ts --url http://localhost:8188/studio/ --ios-web --android-web --avd Pixel_9
```

This boots each phone with your app, saves a frame, taps and types, saves another frame, and shuts it down. It uses a throwaway database. The frames are saved to a folder it prints; open them. Then, from a tester link: **Try on Android** on a preview → the app appears in about a minute → tap something → **Send feedback** → the item shows up under Feedback with the phone's screenshot, the build and the feature.

A fresh iPhone simulator may show an Apple notice ("Ready for Apple Intelligence") over the top for a few seconds; it goes away by itself.

---

## 10 · "Fixed — please check"

A tester's item is not called *Fixed* just because the work finished. What their page shows:

| The fix… | The tester sees |
|---|---|
| is planned / being built | *Being planned* / *Being built* |
| is done, and the project gives testers nothing to try (no previews, no builds) | *Fixed* |
| is done, but no preview or build made **after** it exists yet | *Fixed — coming in the next build* |
| is in a preview or build | *Fixed — please check*, naming the version, with **Try the fix**, **Works now** and **Still broken** |

What their answer does:

- **Works now:** their item is *Fixed*. It counts only for them, so other testers of the same problem are still asked.
- **Still broken** (they must say what they see): their words go into the thread, and the feature is reopened and **sent back to be fixed at once, with no approval**. This is the same fix loop as a failed QA check. When the new fix reaches them, they're asked again.
- **No answer for 7 days:** counts as fixed.

The owner sees, on each group in **Testers → Feedback**, how many testers say it works, how many say it's still broken, and how many haven't checked.

The fix loop stops after **2** automatic fixes, for QA and testers alike. After that the item reads *Still broken — with the team*, and the feature shows "your call".

---

## 11 · Test rounds: what testers do and answer, and trends

Nothing to switch on: it follows what reaches the testers.

**A round** is a feature in a preview or build made since it was done. A newer preview or build of the same feature is a new round, and testers are asked again.

**Rounds are tested on the newest version.** You do not wait for testers before starting the next feature:

- Each round's **Open it to test** opens the newest running preview (or newest build) that has that feature's code. A change made later that broke an earlier feature shows up when that feature is tested.
- A feature on a branch the newest version does not include keeps its own preview.
- A feature built in place and never committed counts as part of every later version made from that folder.
- A round stays open after its own preview expires, as long as a newer running one has its code.
- A tester sees every round they have not answered, newest first. Rounds they answered are folded below, with **Change my answers**.
- Answering once is enough; a later feature does not ask again. The answer, and the feedback filed for a No, record the version that was open.

**The brief** (one per feature) tells testers three things:

- **What changed**, in a user's words.
- **How to test it**: plain steps, in order, with real example values.
- **What to answer**:
  - a **yes/no about each outcome** they can see (one per acceptance criterion);
  - **how easy** it was (1–5);
  - **anything confusing** or unexpected.

Where the brief comes from:

1. The moment a feature reaches the testers, a **draft from its acceptance criteria** is in place, so testers are never left without one. Machine-only checks (a command) are left out.
2. The project's cartridge is asked to **rewrite it in plain words**, naming real buttons. It changes no code.
3. You can **edit** it under **Testers → Test rounds** (steps one per line; questions as `yes/no:`, `rating:` or `text:`). Your version is never overwritten. **Write it again** goes back to the draft and asks the cartridge again.

**What the tester sees:** on their page, **What to test** lists each feature to try, with **Open it to test**, the steps, and the questions. They can change their answers until the next version.

- **Answering "No"** asks what happened. That answer becomes feedback about the feature, once, and joins the normal loop: sorted, grouped, planned.

**What you see**, under **Testers → Test rounds**, for each feature:

- the brief, and who wrote it (the criteria draft, the cartridge, or you);
- for each version: how many testers answered, each question's yes / no / not sure, the average ease, and what each tester said when it wasn't a plain yes;
- versions side by side, so you can tell whether a fix worked for everyone.

**Testers see each other's feedback.** Below the form, each tester's page lists **All feedback and bugs**: their own items and everything the other testers reported — what was written, its feature, how many testers saw it, and where it stands. Feedback shows as soon as it is sent, before it is sorted into an issue.

- They see what another tester wrote, never who wrote it ("Another tester"), and never a screenshot or what a browser recorded.
- **Me too** counts them in. **Didn't experience this** counts against. They can change their answer, and an answer given before the feedback was sorted stays with it.
- The **Feedback/Bug Form** asks for no build: NeonCore records the preview the tester was last in (else the newest one). After **Send** the form closes and thanks them.

**Trends: everyone's problem, or one person's?** Each issue in **Testers → Feedback** says one of:

- **"Confirmed by N testers."** when several testers reported it or said *Me too*. It also shows how many said *Didn't experience this*, and who said what.
- **"One tester so far."**, with how many *other* testers did the same thing without trouble, and **why**. When sorting feedback, the cartridge judges the cause using the other testers' answers:
  - **Looks like a defect:** the app is wrong.
  - **Likely how it was used:** a learning curve, or a design or wording that misleads.
  - **Unclear**, with the reason.

**You decide what each issue becomes. Nothing becomes a feature without you**, so the pipeline holds only what you chose, in your order. Every undecided bug or change:

- is a **Needs you** item that says how many testers confirmed it and why;
- sits at the top of **Testers → Feedback**, most-confirmed first.

Your answer is one of:

- **Plan a bug fix** or **Plan a change:** a feature is created and its plan is written; you approve the plan before anything is built.
- **It's a learning issue:** not a bug. Write how to use it in the box; the tester gets it as the answer, and the issue closes.
- **Won't fix**, with what testers are told.

Fixing a feature that is *already* built (QA failed, or a tester says **Still broken** about a fix) is not new work, so it still happens automatically (parts 2 and 10).

**Check:**

1. With a preview of a finished feature live, open a tester's page. **What to test** shows that feature with steps and questions.
2. In **Testers → Test rounds**, the same feature shows its brief. Within a minute or two it reads "written by the cartridge".

---

## 12 · Test it yourself, start to finish

Use Studio, or any web app with a preview recipe. You need two browsers: yours (the owner, the NeonCore dashboard) and a **private window or another device** (the tester). Allow about an hour, most of it waiting for builds.

**Before you start**

1. NeonCore is running on the hub, and the tunnel is on (part 4). Your phone off Wi-Fi can open `https://<tunnel>/api/health`.
2. Studio → **Testers**: testing is on, the preview recipe is set (part 7), and under **Builds & phones** both **iPhone simulator in the browser** and **Android emulator in the browser** are on, with an AVD picked. The line next to Save says what is ready. *iPhone: view-only* means AXe is not installed yet (part 9.1).
3. Add a tester called "Me (test)". Copy their link.

**A · QA takes over by itself**

4. Finish a feature that has acceptance criteria (or mark one done).
   - **Expect:** QA starts within a minute (QA → Runs).
   - If a check fails, the feature goes back to *active*, and a "Fix what Browser QA found" stage starts on its own.
   - When the fix finishes, the feature is done again by itself, QA re-runs, and its PR is merged once QA passes. Nothing waits for you (part 2).

**B · A tester reports a problem**

5. In the tester window, open the link.
   - **What to test** shows the finished feature: the steps and the questions (part 11).
   - Under **Previews**, it has **Try it**, **Try on an iPhone** and **Try on Android**.
6. Press **Try on Android**.
   - **Expect:** "Starting…", and then in about a minute Studio on an Android phone, in that browser tab. Tap around; type into a field.
7. Write a note in **Send feedback** next to the phone ("the gallery count is wrong on a phone"), and send it.
   - **Expect:** in your dashboard → Testers → Feedback, it arrives within a minute, sorted into a group, with the phone's screenshot, the preview's commit and the feature.
8. Back in the tester window, answer the questions under **What to test**: one **No** (say what happened), the rest Yes, and a rating. Press **Send my answers**.
   - **Expect:** "Thank you — sent." Under *All feedback and bugs*, the No appears as feedback, marked *Yours*.
   - In the dashboard, **Testers → Test rounds** shows 1 tester answered, with the No and what they said.
   - The issue says **"One tester so far."** and why. **Needs you** asks you to decide.
9. Add a second tester, "Me (2)". Open their link: **All feedback and bugs** lists the issue. Press **Me too**.
   - **Expect:** the issue now says **"Confirmed by 2 testers."**, and moves to the top. It still waits for you.
10. Decide. Press **Plan a bug fix**, then approve the plan when it is written; nothing is built before that.
    - To try the other path on another issue: write a how-to in its box and press **It's a learning issue**. The tester's item reads *Answered*, with your how-to.

**C · The fix comes back to the tester**

11. While it's being built, the tester's page says *Being built*. When the work is done: *Fixed — coming in the next build*. When the new preview is live: ***Fixed — please check*** with the version.
12. Press **Try the fix** (or **Try on Android** on the new preview) and check it.
    - **What to test** asks the questions again for the new version. Answer them: **Testers → Test rounds** now shows both versions.
    - Press **Still broken** and say what you see.
      - **Expect:** the feature reopens and a fix stage starts at once. The page says *Being built* again, and when the next preview is live it asks again.
    - Then press **Works now**.
      - **Expect:** the tester's item says *Fixed*. Your group shows "1 say it works".

**D · Off your network**

13. Repeat step 6 from your phone on mobile data. The tester page, the preview and the phone in the browser all come through the tunnel.

If any step doesn't do what it says, the place to look:

| Step | Where |
|---|---|
| 4 | QA → Runs, and the feature's pipeline |
| 6 | Testers → Builds & phones → *Phones in use* (the error is there), or the tools line next to Save |
| 5 | No *What to test*: is the preview live, and was it made after the feature was done? Testers → Test rounds shows the brief once it is |
| 7 | Testers → Feedback → *Being sorted* (the cartridge that sorts it must be running) |
| 8–9 | Testers → Test rounds (the answers), and the issue's line in Testers → Feedback |
| 11 | Testers → Previews (did a preview start after the fix finished?) |

Automated checks for all of this:

```bash
cd server && NODE_ENV=test node --import tsx --test \
  test/qa-cancel.test.ts test/epic-acceptance.test.ts test/qa-feature-link.test.ts test/qa-fix-loop.test.ts test/qa-after-fix.test.ts test/in-place-ship.test.ts \
  test/tester-loop.test.ts test/tester-previews.test.ts test/tester-builds.test.ts test/tester-phones.test.ts test/tester-checks.test.ts test/tester-briefs.test.ts test/tester-confirm.test.ts
cd dashboard && npx vitest run src/components/qa src/components/__tests__/TestersBuilds.test.tsx src/components/__tests__/TestersChecks.test.tsx src/components/__tests__/TestersRounds.test.tsx
```

## Where things live

| What | Where |
|---|---|
| QA evidence (screenshots, traces, reports) | `~/.neoncore/qa/runs/<run>/` (`NEONCORE_QA_DIR`) |
| Tester screenshots | `~/.neoncore/tester/screenshots/` (`NEONCORE_TESTER_DIR`) |
| Preview worktrees and data | `~/.neoncore/previews/` (`NEONCORE_PREVIEW_DIR`; ports from `NEONCORE_PREVIEW_PORT_START`, default 4100) |
| Tester builds, and the Rust build cache | `~/.neoncore/tester/releases/` (`NEONCORE_RELEASES_DIR`; `cache/` is safe to delete) |
| Build time limit per platform | 60 min (`NEONCORE_BUILD_TIMEOUT_MIN`) |
| Named tunnel config | `~/.neoncore/tester/cloudflared.yml` |
| Design notes | `docs/plans/qa-section.md`, `docs/plans/epic-qa-any-project.md`; code in `server/src/lib/qa/*` and `server/src/lib/tester/*` |
