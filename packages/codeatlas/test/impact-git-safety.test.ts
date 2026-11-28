/**
 * T5 — impact never runs anything from the repo it maps (docs/codeatlas-impact/plan.md D3; the
 * invariant "never runs the repo's tests or code"). The repo's .git/config and .gitattributes name a
 * command for every git feature that could execute one while a diff is read — a clean filter and a
 * smudge filter, a textconv and an external diff driver, diff.external, core.fsmonitor, the
 * post-index-change and other hooks — and each writes a marker if it runs.
 * SET-BASED over every change input that reads git: the working tree (with an edit, racy same-size),
 * a branch range, and a pasted diff. No marker may appear, and the repo's files are byte-identical.
 * The config is written as text after the last git command of the setup: setting it through git (or
 * running git in the trapped repo here) would itself trip the traps.
 */
import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { resolveChange } from '../src/impact-diff.ts';
import { indexRepo } from '../src/index.ts';

const ENV = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd: string, args: string[]) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, env: ENV, encoding: 'utf8' });

function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r); else out[r] = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, r))).digest('hex');
    }
  };
  walk('');
  return out;
}

async function trapped() {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-trap-impact-')));
  const marks = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-trap-marks-')));
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src/a.ts'), 'export function a(): number {\n  return 1;\n}\n');
  git(repo, ['-c', 'init.defaultBranch=main', 'init', '-q']); git(repo, ['add', '-A']); git(repo, ['commit', '-q', '-m', 'init']);
  git(repo, ['checkout', '-q', '-b', 'feature']);
  fs.writeFileSync(path.join(repo, 'src/a.ts'), 'export function a(): number {\n  return 2;\n}\n');
  git(repo, ['commit', '-q', '-am', 'edit']);
  git(repo, ['checkout', '-q', 'main']);
  const atlas = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-trap-atlas-')), 'a.db');
  await indexRepo(repo, atlas);

  // The traps — written as text, no more git in this repo from here on.
  const trap = (name: string, passThrough = false) => {
    const f = path.join(marks, `${name}.sh`);
    fs.writeFileSync(f, `#!/bin/sh\ntouch "${marks}/${name}.ran"\n${passThrough ? 'cat' : 'exit 0'}\n`);
    fs.chmodSync(f, 0o755);
    return f;
  };
  fs.appendFileSync(path.join(repo, '.git', 'config'), [
    '[core]', `\tfsmonitor = ${trap('fsmonitor')}`,
    '[filter "trap"]', `\tclean = ${trap('filter-clean', true)}`, `\tsmudge = ${trap('filter-smudge', true)}`,
    '[diff "trap"]', `\ttextconv = ${trap('textconv', true)}`, `\tcommand = ${trap('diff-command')}`,
    '[diff]', `\texternal = ${trap('diff-external')}`,
    '[log]', '\tshowSignature = true',
    '[gpg]', `\tprogram = ${trap('gpg')}`,
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(repo, '.git', 'info', 'attributes'), '*.ts filter=trap diff=trap\n');
  for (const hook of ['post-index-change', 'post-checkout', 'pre-commit', 'reference-transaction']) {
    fs.copyFileSync(trap(`hook-${hook}`), path.join(repo, '.git', 'hooks', hook));
    fs.chmodSync(path.join(repo, '.git', 'hooks', hook), 0o755);
  }
  // An uncommitted edit, same size and same second as the indexed file: git would have to compare contents.
  fs.writeFileSync(path.join(repo, 'src/a.ts'), 'export function a(): number {\n  return 3;\n}\n');
  const ran = () => fs.readdirSync(marks).filter((f) => f.endsWith('.ran')).sort();
  return { repo, atlas, ran };
}

describe('impact never runs a command from the repo it maps', () => {
  const INPUTS: [string, (repo: string) => unknown][] = [
    ['working tree', () => ({ workingTree: true })],
    ['branch range', () => ({ range: 'main...feature' })],
    ['pasted diff', () => ({ diff: 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -2 +2 @@\n-  return 1;\n+  return 5;\n' })],
  ];
  for (const [name, input] of INPUTS) {
    it(`${name}: no marker, the repo byte-identical, and the change still found`, async () => {
      const { repo, atlas, ran } = await trapped();
      const before = snapshot(repo);
      const r = await resolveChange(atlas, repo, input(repo) as never);
      expect(ran()).toEqual([]);
      expect(snapshot(repo)).toEqual(before);
      expect(r.changed).toEqual(['src/a.ts#a']);
    }, 60_000);
  }
});
