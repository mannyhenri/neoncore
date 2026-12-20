/**
 * THE REMOTE IS NOT ALWAYS CALLED `origin`. GRD-4342's fix passed its guardrails, its reproduction
 * and its suite, then was handed over: "could not open the pull request: fatal: 'origin' does not
 * appear to be a git repository" — gridlight's remote is named `Github`.
 *
 * SCOPE — every git call in the sandbox that names a remote (4), in every shape of repository (3):
 *   calls   openPr's push · dropBranch's remote delete · dropBranch's prune · dropBranch's base update
 *           (the base update has two forms: the folder is on the base, or it is not)
 *   shapes  one remote named origin · one remote with another name · two remotes, the base tracks one
 * TEST — in each shape: the push lands on the base branch's remote, the branch is gone from it after
 * the merge, and the base is brought up to date in both forms, with no note.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { realSandbox, remoteOf } from '../src/lib/triage/sandbox.ts';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'triage-remote-'));
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

const SHAPES: { name: string; remote: string; other?: string }[] = [
  { name: 'one remote named origin', remote: 'origin' },
  { name: 'one remote named Github', remote: 'Github' },
  { name: 'two remotes, main tracks Github', remote: 'Github', other: 'origin' },
];

let n = 0;
function repoWith(remote: string, other?: string) {
  const name = `shop-${++n}`; const repo = path.join(ROOT, name); const bare = path.join(ROOT, `${name}.git`);
  git(ROOT, 'init', '-q', '--bare', '-b', 'main', bare);
  git(ROOT, 'init', '-q', '-b', 'main', repo);
  git(repo, 'config', 'user.email', 't@example.com'); git(repo, 'config', 'user.name', 'T');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n'); git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'first');
  if (other) {
    // A second remote that must never be pushed to: another bare repository.
    const elsewhere = path.join(ROOT, `${name}-elsewhere.git`);
    git(ROOT, 'init', '-q', '--bare', '-b', 'main', elsewhere);
    git(repo, 'remote', 'add', other, elsewhere);
  }
  git(repo, 'remote', 'add', remote, bare); git(repo, 'push', '-q', '-u', remote, 'main');
  return { repo, bare, elsewhere: other ? path.join(ROOT, `${name}-elsewhere.git`) : '' };
}
const heads = (bare: string) => git(bare, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean).sort();

/** The merge GitHub would do: on the remote, from a throw-away clone. */
function mergeOnRemote(bare: string, branch: string) {
  const tmp = fs.mkdtempSync(path.join(ROOT, 'merge-'));
  git(ROOT, 'clone', '-q', bare, tmp);
  git(tmp, 'config', 'user.email', 't@example.com'); git(tmp, 'config', 'user.name', 'T');
  git(tmp, 'merge', '-q', '--no-ff', '-m', `merge ${branch}`, `origin/${branch}`);
  git(tmp, 'push', '-q', 'origin', 'main');
}

test('the scope is 3 shapes', () => assert.equal(SHAPES.length, 3));

for (const shape of SHAPES) {
  for (const onBase of [true, false]) {
    test(`${shape.name} · folder ${onBase ? 'on the base' : 'on another branch'} after the merge`, async () => {
      const { repo, bare, elsewhere } = repoWith(shape.remote, shape.other);
      assert.equal(await remoteOf(repo, 'main'), shape.remote);

      git(repo, 'checkout', '-q', '-b', 'bug/K-1');
      fs.writeFileSync(path.join(repo, 'a.txt'), 'fixed\n');
      // `existing` — a review round: commit and push, no call to GitHub.
      const url = await realSandbox.openPr(repo, { branch: 'bug/K-1', base: 'main', title: 'K-1: fix', body: '', existing: 'https://example.test/pr/1' });
      assert.equal(url, 'https://example.test/pr/1');
      assert.deepEqual(heads(bare), ['bug/K-1', 'main'], 'the branch is pushed to the base branch\'s remote');
      if (elsewhere) assert.deepEqual(heads(elsewhere), [], 'nothing is pushed to the other remote');

      mergeOnRemote(bare, 'bug/K-1');
      git(repo, 'checkout', '-q', 'main');
      if (!onBase) git(repo, 'checkout', '-q', '-b', 'something-else');
      const notes = await realSandbox.dropBranch(repo, 'bug/K-1', 'main');
      assert.deepEqual(notes, [], 'nothing was left undone');
      assert.deepEqual(heads(bare), ['main'], 'the branch is deleted on the remote');
      assert.throws(() => git(repo, 'rev-parse', '--verify', '--quiet', 'refs/heads/bug/K-1'), 'the branch is deleted here');
      assert.equal(git(repo, 'show', 'main:a.txt'), 'fixed', 'main is up to date here');
    });
  }
}

test('a repository with no remote at all still answers origin, so git says what is missing', async () => {
  const repo = path.join(ROOT, 'lonely'); git(ROOT, 'init', '-q', '-b', 'main', repo);
  assert.equal(await remoteOf(repo, 'main'), 'origin');
});
