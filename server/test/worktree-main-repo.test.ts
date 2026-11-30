/**
 * A FEATURE'S WORKTREE IS NEVER ONE OF ITS PROJECT'S REPOS.
 *
 * REPORTED: the Agents map labelled the Gridlight AI building with feature worktree folders
 * (gl-dev-feature-pipeline-shard-72b, license-server-feature-ravinia-prep, …). A re-planned feature
 * was handed its own worktree as a repo; goal-pilot-runner's projectRepo only knew the worktrees it
 * had just made, so the worktree path was added to project_cartridges.
 *
 * mainRepoOf(dir) answers "which real repo is this?" — SET-BASED over every kind of folder:
 *   recorded    a worktree NeonCore recorded           → its repo
 *   feature     an unrecorded <repo>-feature-* worktree → that repo (records are forgotten on cleanup)
 *   plain       a normal repo                           → itself
 *   linked      a linked worktree with its own name     → itself (a person's repo, e.g. gl-dev)
 *   missing     a path that does not exist              → itself
 */
import './helpers/isolated-db.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import db from '../src/db.js';
import { mainRepoOf } from '../src/lib/worktree.js';
import { normalizeRepoPath } from '../src/lib/resolve-agent.js';

const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });

test('mainRepoOf: every kind of folder resolves to the repo it really is', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'main-repo-')));
  const repo = path.join(root, 'app');
  fs.mkdirSync(repo);
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
  const recorded = path.join(root, 'app-feature-recorded');
  const feature = path.join(root, 'app-feature-shard-72b');
  const linked = path.join(root, 'app-dev');
  git(repo, ['worktree', 'add', '-q', '-b', 'feature/recorded', recorded]);
  git(repo, ['worktree', 'add', '-q', '-b', 'feature/shard-72b', feature]);
  git(repo, ['worktree', 'add', '-q', '-b', 'dev', linked]);
  db.prepare('INSERT INTO neoncore_worktrees (path, repo_path, branch, created_at) VALUES (?, ?, ?, ?)')
    .run(normalizeRepoPath(recorded), repo, 'feature/recorded', new Date().toISOString());

  const cases: [string, string, string][] = [
    ['recorded', recorded, repo],
    ['feature', feature, repo],
    ['plain', repo, repo],
    ['linked', linked, linked],
    ['missing', path.join(root, 'nope-feature-x'), path.join(root, 'nope-feature-x')],
  ];
  for (const [kind, dir, want] of cases) assert.equal(mainRepoOf(dir), want, kind);
  fs.rmSync(root, { recursive: true, force: true });
});
