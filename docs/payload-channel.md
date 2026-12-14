# The payload channel

How a test build reaches testers who already have the app installed — without sending them a new
installer for every build.

It is one of the four places a build can go (`CHANNEL_KINDS` in `server/src/lib/delivery-profile.ts`):

| Channel    | What the tester does                         | Who it suits |
|------------|----------------------------------------------|--------------|
| `none`     | Whatever you tell them                       | You deliver it yourself |
| `url`      | Opens a link                                 | A website you deploy |
| `artifact` | Installs the files you send them             | Any app; one install per build |
| `payload`  | Opens the app they already have              | An app with a stable shell and a changing payload |

Use `payload` when what changes between builds can be fetched at launch: the web bundle inside a
desktop or mobile shell, a game's data, a plugin, a set of assets. When the build *is* the
installer (a native binary, a store build), use `artifact`.

The code is `server/src/lib/payload-channel.ts`; its tests are `server/test/payload-channel.test.ts`.

## What NeonCore does, and what it does not

NeonCore **does**: copy a build's files into a folder you name, write a `manifest.json` there that
says which build is current, optionally run your upload command, and keep a record of what was
published.

NeonCore **does not**: host that folder, or ship the code in your app that reads it. The folder
must be served over HTTPS by something you control (a static host, a bucket, a server), and your
app's shell must implement the contract below. Until both exist, publishing changes nothing for a
tester.

## Setting it up

Project → Checks → **What a tester gets** → *Where a build goes* → **The app they already have
installed fetches it**:

- **Folder that is published** — a full path on the machine NeonCore runs on.
- **Public address of that folder** — the `https://…` address its contents are served at. No
  query, fragment or credentials: every URL in the manifest is built on it, and all of them are
  public.
- **Command that uploads it** (optional) — run in the project's main repo after the folder is
  written, when the folder is not itself what is served: `rsync -a --delete /path/to/folder/ host:/var/www/updates/`,
  `aws s3 sync /path/to/folder s3://bucket/updates`, …

## Publishing

Cutting a test build publishes nothing. On a build that is ready (or sent, or passed), press
**Publish to testers** — `POST /api/test-builds/:id/publish`. In order (`PUBLISH_STEPS`):

1. **copy** — the build's files go to `<folder>/payloads/build-<number>-<commit>/<target>/<file>`,
   with the test sheet and a copy of the manifest beside them. The folder is assembled apart and
   moved into place whole.
2. **manifest** — `<folder>/manifest.json` is replaced in one rename, last. It never names a
   payload that is not completely there.
3. **command** — your upload command, when one is set. If it fails or times out (10 min), the
   manifest in the folder is put back to the build testers had, the attempt is recorded, and the
   request answers 502 with the command's output. What the command had already uploaded is yours
   to check: make the upload itself safe by sending `payloads/` before `manifest.json`.
4. **retain** — the last 5 payloads NeonCore published (`KEEP_PAYLOADS`) are kept; older ones it
   made are removed. Nothing else in the folder is touched.

A publish is refused, with nothing written, for the reasons in `PUBLISH_REFUSALS`: the project's
channel is not `payload`; the build is not ready, or a tester failed it; another publish for the
project is running; the build produced no files; its files are gone from where they were collected;
an upload command is set and the project's repo is on another machine.

**Going back** is publishing the older build again. Publishing the build that is already live is
allowed and makes no second copy.

`GET /api/test-builds/projects/:projectId/channel` answers `{ channel, current, history }`:
`current` is the last publish that went out — the build testers get now.

## The manifest

`<baseUrl>/manifest.json`:

```json
{
  "schema": 1,
  "project": { "id": "…", "name": "My App" },
  "build": { "id": "…", "number": 12, "label": "build 12", "release": "1.4.0", "commit": "9f2c…" },
  "publishedAt": "2026-12-09T21:00:00.000Z",
  "baseUrl": "https://updates.example.com/my-app",
  "sheet": { "path": "payloads/build-12-9f2c1a7b3d4e/test-sheet.html", "url": "https://…/test-sheet.html" },
  "files": [
    { "target": "web", "name": "app.zip", "path": "payloads/build-12-9f2c1a7b3d4e/web/app.zip",
      "url": "https://updates.example.com/my-app/payloads/build-12-9f2c1a7b3d4e/web/app.zip",
      "sha256": "…", "bytes": 1832211 }
  ],
  "previous": { "buildId": "…", "number": 11, "label": "build 11", "publishedAt": "…" }
}
```

`target` is the name of the build target in the delivery profile. Files are stored by base name;
when a target collects two with the same name, the second carries its path in its name
(`assets_data.json`).

## What the app's shell has to do

At launch (and, if you like, on a timer):

1. `GET <baseUrl>/manifest.json` with caching off (`Cache-Control: no-cache`). No answer, or one
   that does not parse, or a `schema` the shell does not know: keep running what is installed.
2. Compare `build.id` with the build it has. Same: nothing to do. Different — newer **or older** —
   it is the one to run; that is how going back works. Do not compare numbers.
3. Download every entry of `files[]` for the targets this shell uses, into a new folder.
4. Check each file's `sha256` and `bytes`. Any mismatch: discard the download, keep what is
   installed.
5. Swap to the new folder, remember `build.id`, and keep the previous payload until the new one has
   started once — so a payload that does not start can be dropped for the one before.
6. Show `build.label` somewhere a tester can read it (an About line is enough): their results come
   back against a build, and "which build were you on" is the first question.

Serve `manifest.json` with a short cache lifetime (or none); everything under `payloads/` is
immutable and can be cached forever.

## What this does not protect against

The manifest is **not signed**. The hashes prove a download is the file the manifest names; they do
not prove the manifest is yours. Its integrity is the HTTPS connection to a host only you can write
to. Anyone who can write to that host can give testers any payload. That is acceptable for test
builds going to testers you know; it is not an update system for a released product.
