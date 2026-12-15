/**
 * A FEATURE BUILT IN PLACE SHIPS LIKE ONE BUILT IN A WORKTREE.
 *
 * Found live (Studio): a feature built in the project's own checkout, on a branch, passed QA after
 * its automatic fix — and nothing was merged: shipOnDone only knew features with their own worktree.
 * REQUESTED: "should this be automatic?" — yes, the same rule as worktree features.
 *
 * SCOPE:
 *   I1 the pipeline completes → the branch it was built on is recorded (none when built on the base);
 *   I2 done → branch pushed, PR opened, merged; the checkout back on the base, fast-forwarded; the
 *      branch deleted locally and on origin;
 *   I3 built straight on the base → nothing to ship, no gh call;
 *   I4 the PR cannot merge → nothing merged, the reason kept, listed in Needs you;
 *   I5 uncommitted changes in the checkout → never committed, the checkout never switched, the
 *      committed work still merges;
 *   I6 an existing PR (opened by hand) is reused; shipping twice does nothing more.
 * Real git repos with a local bare origin; a stand-in gh as in feature-ship.test.ts.
 */
import './helpers/isolated-db.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import { createPilotRow, setPhase } from '../src/lib/goal-pilot.ts';
import { shipOnDone, stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';
import { recordInPlace, inPlaceOf } from '../src/lib/in-place-ship.ts';
import { needsYou } from '../src/lib/needs-you.ts';

installStubIO();
after(() => stopGoalPilotRunner());

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nc-inplace-')));
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
let rn = 0;
function repo(): string {
  const name = `app${++rn}`;
  const dir = path.join(TMP, name);
  const origin = path.join(TMP, `${name}-origin.git`);
  fs.mkdirSync(dir);
  git(TMP, 'init', '--bare', '-b', 'main', origin);
  git(dir, 'init', '-b', 'main');
  git(dir, 'config', 'user.email', 't@t'); git(dir, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'README.md'), `# ${name}\n`);
  git(dir, 'add', '.'); git(dir, 'commit', '-m', 'init');
  git(dir, 'remote', 'add', 'origin', origin);
  git(dir, 'push', '-q', '-u', 'origin', 'main');
  git(dir, 'remote', 'set-head', 'origin', 'main');
  return dir;
}
const BIN = path.join(TMP, 'bin');
const GH_DIR = path.join(TMP, 'gh');
const GH_LOG = path.join(TMP, 'gh.log');
fs.mkdirSync(BIN); fs.mkdirSync(GH_DIR); fs.writeFileSync(GH_LOG, '');
fs.writeFileSync(path.join(BIN, 'gh'), `#!/bin/sh
R=$(basename "$(git remote get-url origin)")
S="${GH_DIR}/$R"
echo "$R $@" >> "${GH_LOG}"
if [ "$1 $2" = "pr create" ]; then echo OPEN > "$S.state"; echo "https://example.test/$R/pull/7"; exit 0; fi
if [ "$1 $2" = "pr view" ]; then
  [ -f "$S.state" ] || { echo "no pull requests found" >&2; exit 1; }
  M=MERGEABLE; [ -f "$S.mergeable" ] && M=$(cat "$S.mergeable")
  MS=CLEAN; [ "$M" = CONFLICTING ] && MS=DIRTY
  echo "{\\"url\\":\\"https://example.test/$R/pull/7\\",\\"number\\":7,\\"state\\":\\"$(cat "$S.state")\\",\\"mergeable\\":\\"$M\\",\\"mergeStateStatus\\":\\"$MS\\"}"; exit 0
fi
if [ "$1 $2" = "pr merge" ]; then git push -q origin "$3:main" || exit 1; echo MERGED > "$S.state"; exit 0; fi
exit 0
`, { mode: 0o755 });
process.env.PATH = `${BIN}:${process.env.PATH}`;
const ghCalls = (dir: string) => fs.readFileSync(GH_LOG, 'utf8').split('\n').filter((l) => l.startsWith(`${path.basename(dir)}-origin.git `));
const ghFile = (dir: string, ext: string, v: string) => fs.writeFileSync(path.join(GH_DIR, `${path.basename(dir)}-origin.git.${ext}`), `${v}\n`);

const iso = () => new Date().toISOString();
let n = 0;
/** A project on `dir`, a done feature, its pipeline completed in place on `branch` with one commit. */
function feature(dir: string, branch: string | null) {
  const p = `ip-p-${++n}`, goalId = `ip-g-${n}`;
  db.prepare(`INSERT INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`).run(p, `App ${n}`, dir, iso(), iso());
  db.prepare(`INSERT INTO goals (id, name, status, created_at, updated_at, project_id, origin, done_at) VALUES (?, ?, 'achieved', ?, ?, ?, 'planned', ?)`)
    .run(goalId, `Search is kept ${n}`, iso(), iso(), p, iso());
  if (branch) git(dir, 'checkout', '-q', '-b', branch);
  fs.writeFileSync(path.join(dir, `f${n}.txt`), 'work\n');
  git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', `feature ${n}`);
  const pilot = createPilotRow({ goalId, plannerAgentId: 'nobody', intake: { goal: 'x' } });
  setPhase(pilot.id, 'completed');
  recordInPlace(pilot.id);
  return { goalId, pilotId: pilot.id, sha: git(dir, 'rev-parse', 'HEAD') };
}
const originHas = (dir: string, sha: string) => { try { git(dir, 'fetch', '-q', 'origin'); git(dir, 'merge-base', '--is-ancestor', sha, 'origin/main'); return true; } catch { return false; } };
const branches = (dir: string) => git(dir, 'branch', '--format=%(refname:short)').split('\n');
const remoteBranches = (dir: string) => git(dir, 'ls-remote', '--heads', 'origin').split('\n').map((l) => l.split('refs/heads/')[1]).filter(Boolean);

test('I1/I2 · recorded at completion; done → pushed, PR, merged, checkout back on main, branch gone', async () => {
  const dir = repo();
  const f = feature(dir, 'search-kept');
  assert.deepEqual({ branch: inPlaceOf(f.pilotId)?.branch, base: inPlaceOf(f.pilotId)?.base }, { branch: 'search-kept', base: 'main' });
  await shipOnDone(f.goalId);
  assert.ok(originHas(dir, f.sha), 'the work is on origin/main');
  assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(git(dir, 'rev-parse', 'HEAD'), git(dir, 'rev-parse', 'origin/main'), 'fast-forwarded');
  assert.ok(!branches(dir).includes('search-kept') && !remoteBranches(dir).includes('search-kept'), 'branch deleted here and on origin');
  const ip = inPlaceOf(f.pilotId)!;
  assert.equal(ip.pr?.state, 'merged'); assert.ok(ip.mergedAt); assert.equal(ip.error, '');
  assert.ok(ghCalls(dir).some((l) => l.includes('pr create')));
});

test('I3 · built straight on main → nothing to ship', async () => {
  const dir = repo();
  const f = feature(dir, null);
  assert.equal(inPlaceOf(f.pilotId), null);
  await shipOnDone(f.goalId);
  assert.deepEqual(ghCalls(dir), []);
});

test('I4 · the PR cannot merge → nothing merged, the reason kept, in Needs you', async () => {
  const dir = repo();
  ghFile(dir, 'mergeable', 'CONFLICTING');
  const f = feature(dir, 'conflicted');
  await shipOnDone(f.goalId);
  assert.ok(!originHas(dir, f.sha));
  assert.match(inPlaceOf(f.pilotId)!.error, /conflicts/);
  assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'conflicted', 'left where it was');
  const items = needsYou().filter((i) => i.goalId === f.goalId);
  assert.ok(items.some((i) => i.kind === 'merge-blocked' && /conflicts/.test(i.what)), JSON.stringify(items));
});

test('I5 · uncommitted changes: never committed, the checkout never switched; the committed work merges', async () => {
  const dir = repo();
  const f = feature(dir, 'dirty-one');
  fs.writeFileSync(path.join(dir, 'README.md'), 'my own edit\n');
  await shipOnDone(f.goalId);
  assert.ok(originHas(dir, f.sha));
  assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'dirty-one');
  assert.match(git(dir, 'status', '--porcelain'), /README\.md/, 'their edit is untouched');
  assert.equal(git(dir, 'log', '-1', '--format=%H'), f.sha, 'nothing committed for them');
  assert.ok(branches(dir).includes('dirty-one'), 'the branch they are on is not deleted');
});

test('I6 · an existing PR is reused; shipping twice does nothing more', async () => {
  const dir = repo();
  ghFile(dir, 'state', 'OPEN');
  const f = feature(dir, 'opened-by-hand');
  await shipOnDone(f.goalId);
  assert.ok(!ghCalls(dir).some((l) => l.includes('pr create')), 'no second PR');
  assert.ok(originHas(dir, f.sha));
  const before = ghCalls(dir).length;
  await shipOnDone(f.goalId);
  assert.equal(ghCalls(dir).length, before);
});
