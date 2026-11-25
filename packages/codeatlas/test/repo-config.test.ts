/**
 * A mapped repo's own git configuration never runs anything (review P1: "never runs code from a repo
 * it maps"). The repo's .git/config names a command for EVERY git feature that executes one during
 * the calls the engine makes — fsmonitor, a clean filter (with a racy same-size edit that forces
 * git to compare contents), signature checking on log (the repo's last commit is signed) — and each
 * writes a marker file if it runs.
 * Mapping, fingerprinting and collecting must leave no marker.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { indexRepo, fingerprint, collect } from '../src/index.ts';
import { listSourceFiles } from '../src/files.ts';
import { mineHistory } from '../src/history.ts';

const ENV = { ...process.env, GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@t', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@t' };

/** A repo whose config would run a marker command for each feature; returns it and its marker dir. */
function trappedRepo() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-trap-')));
  const repo = path.join(root, 'repo'); const marks = path.join(root, 'marks');
  fs.mkdirSync(repo); fs.mkdirSync(marks);
  const git = (args: string[]) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: repo, env: ENV, encoding: 'utf8' });
  fs.writeFileSync(path.join(repo, 'a.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(repo, '.gitattributes'), '*.ts filter=trap\n');
  git(['-c', 'init.defaultBranch=main', 'init', '-q']); git(['add', '-A']); git(['commit', '-qm', 'one']);
  // A signed commit on top, so a signature check would run the repo's gpg.program on `git log`. Made by
  // hand (no key needed): git calls gpg.program to verify any gpgsig header it is shown.
  const signed = [
    `tree ${git(['rev-parse', 'HEAD^{tree}']).trim()}`, `parent ${git(['rev-parse', 'HEAD']).trim()}`,
    'author A <a@t> 1700000000 +0000', 'committer A <a@t> 1700000000 +0000',
    'gpgsig -----BEGIN PGP SIGNATURE-----', ' ', ' iQEzBAABCAAdFiEEnotarealsignature', ' =abcd', ' -----END PGP SIGNATURE-----', '', 'signed', '',
  ].join('\n');
  fs.writeFileSync(path.join(marks, 'signed-commit.txt'), signed);
  git(['update-ref', 'refs/heads/main', git(['hash-object', '-t', 'commit', '-w', path.join(marks, 'signed-commit.txt')]).trim()]);
  // A filter must pass its input through (git feeds and closes stdin); the other hooks just exit.
  const trap = (name: string, passThrough = false) => { const f = path.join(marks, `${name}.sh`); fs.writeFileSync(f, `#!/bin/sh\ntouch "${marks}/${name}.ran"\n${passThrough ? 'cat' : 'exit 1'}\n`); fs.chmodSync(f, 0o755); return f; };
  git(['config', 'core.fsmonitor', trap('fsmonitor')]);
  git(['config', 'filter.trap.clean', trap('filter-clean', true)]);
  git(['config', 'filter.trap.smudge', trap('filter-smudge', true)]);
  git(['config', 'log.showSignature', 'true']);
  git(['config', 'gpg.program', trap('gpg')]);
  git(['update-index', '--refresh', '-q']);
  fs.writeFileSync(path.join(repo, 'a.ts'), 'export const z = 1;\n'); // same size, same second: racy
  const ran = () => fs.readdirSync(marks).filter((f) => f.endsWith('.ran')).sort();
  for (const f of ran()) fs.rmSync(path.join(marks, f)); // what setting the repo up ran does not count
  return { repo, ran };
}

describe("a mapped repo's git config never runs", () => {
  const CALLS: [string, (repo: string) => Promise<unknown>][] = [
    ['listSourceFiles', (r) => listSourceFiles(r)],
    ['fingerprint', (r) => fingerprint(r)],
    ['mineHistory', (r) => mineHistory(r, { files: ['a.ts'], complexity: {}, linked: () => false })],
    ['collect', (r) => collect(r)],
    ['indexRepo', (r) => indexRepo(r, path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-trap-atlas-')), 'a.db'))],
  ];
  for (const [name, call] of CALLS) {
    it(`${name}: no command from the repo's config runs`, async () => {
      const { repo, ran } = trappedRepo();
      await call(repo);
      expect(ran()).toEqual([]);
    }, 60_000);
  }

  it('the edit still counts: the fingerprint moves when a source file changes', async () => {
    const { repo } = trappedRepo();
    const before = await fingerprint(repo);
    fs.appendFileSync(path.join(repo, 'a.ts'), '// more\n');
    expect(await fingerprint(repo)).not.toEqual(before);
  });
});
