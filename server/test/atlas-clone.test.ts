/**
 * CODEATLAS GIT-URL CLONES (docs/codeatlas-map/plan.md step 16) — a scratch copy under
 * <atlas dir>/clones/<id>, made with this Mac's own git credentials, that CodeAtlas only reads.
 *   url       a leading '-' (an option in disguise) and the ext:: / fd:: transports are refused;
 *             https, ssh, scp-style and file URLs are accepted — SET-BASED over both lists
 *   hardened  protocol.ext/fd off, hooks off, no submodules, no prompt, no LFS smudge, full history
 *   clone     full history, not shallow, under the clones dir; a failed clone leaves nothing and
 *             carries git's reason with credentials stripped
 *   refresh   fetch + fast-forward picks up a new commit
 *   remove    deletes the clone, and refuses anything outside the clones dir
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkGitUrl, cloneArgs, cloneEnv, ensureClone, refreshClone, removeClone, redactCredentials } from '../src/lib/atlas/clone.ts';
import { clonesDir } from '../src/lib/atlas/paths.ts';

const ATLAS = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-clone-')));
process.env.NEONCORE_ATLAS_DIR = ATLAS;
const ENV = { ...process.env, GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@t', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@t' };
const git = (cwd: string, args: string[]) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, env: ENV, encoding: 'utf8' }).trim();
function source(commits: number): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-clone-src-')));
  git(d, ['-c', 'init.defaultBranch=main', 'init', '-q']);
  for (let i = 0; i < commits; i++) { fs.writeFileSync(path.join(d, 'a.ts'), `export const n = ${i};\n`); git(d, ['add', '-A']); git(d, ['commit', '-qm', `c${i}`]); }
  return d;
}

test('url: every refused form is refused, every accepted form is accepted', () => {
  const refused = ['', '   ', '-oProxyCommand=x', '--upload-pack=touch /tmp/x', 'ext::sh -c touch% /tmp/pwned', 'fd::17', 'EXT::sh'];
  const accepted = ['https://github.com/me/repo.git', 'ssh://git@host/me/repo.git', 'git@github.com:me/repo.git', 'file:///tmp/repo', 'http://host/repo'];
  for (const u of refused) assert.throws(() => checkGitUrl(u), `${JSON.stringify(u)} should be refused`);
  for (const u of accepted) assert.equal(checkGitUrl(u), u.trim(), u);
});

test('hardened: protocol ext/fd off, hooks off, no submodules, URL after --, no prompts, no LFS smudge', () => {
  const args = cloneArgs('https://h/r.git', '/tmp/x');
  for (const want of ['protocol.ext.allow=never', 'protocol.fd.allow=never', 'core.hooksPath=/dev/null', '--no-recurse-submodules']) assert.ok(args.includes(want), want);
  assert.ok(!args.some((a) => a.startsWith('--depth')), 'a clone must keep the full history');
  assert.deepEqual(args.slice(-3), ['--', 'https://h/r.git', '/tmp/x']);
  const env = cloneEnv();
  assert.equal(env.GIT_TERMINAL_PROMPT, '0');
  assert.equal(env.GIT_LFS_SKIP_SMUDGE, '1');
  assert.match(env.GIT_SSH_COMMAND ?? '', /BatchMode=yes/);
});

test('clone: full history, not shallow, under the clones dir; the source repo is untouched', async () => {
  const src = source(5);
  const head = git(src, ['rev-parse', 'HEAD']);
  const dir = path.join(clonesDir(), 'map-a');
  await ensureClone(`file://${src}`, dir);
  assert.equal(git(dir, ['rev-parse', '--is-shallow-repository']), 'false');
  assert.equal(git(dir, ['rev-list', '--count', 'HEAD']), '5');
  assert.equal(git(dir, ['rev-parse', 'HEAD']), head);
  assert.equal(git(src, ['status', '--porcelain']), '');
  assert.deepEqual(fs.readdirSync(clonesDir()).sort(), ['map-a'], 'no temporary folder is left beside the clone');
});

test('refresh: a new commit in the source reaches the clone (fetch + fast-forward); ensureClone on an existing clone refreshes it', async () => {
  const src = source(2);
  const dir = path.join(clonesDir(), 'map-b');
  await ensureClone(`file://${src}`, dir);
  fs.writeFileSync(path.join(src, 'b.ts'), 'export const b = 1;\n'); git(src, ['add', '-A']); git(src, ['commit', '-qm', 'more']);
  await refreshClone(dir);
  assert.equal(git(dir, ['rev-parse', 'HEAD']), git(src, ['rev-parse', 'HEAD']));
  fs.writeFileSync(path.join(src, 'c.ts'), 'export const c = 1;\n'); git(src, ['add', '-A']); git(src, ['commit', '-qm', 'again']);
  await ensureClone(`file://${src}`, dir);
  assert.equal(git(dir, ['rev-list', '--count', 'HEAD']), '4');
});

test('a failed clone leaves nothing and carries git\'s reason, credentials stripped', async () => {
  const dir = path.join(clonesDir(), 'map-c');
  await assert.rejects(ensureClone(`file:///no/such/repo-${process.pid}.git`, dir), /does not exist|not appear to be a git repository|not found/i);
  assert.equal(fs.existsSync(dir), false);
  assert.deepEqual(fs.readdirSync(clonesDir()).filter((f) => f.includes('map-c')), [], 'no partial clone left');
  await assert.rejects(ensureClone('https://user:s3cretTOKEN@127.0.0.1:1/x.git', path.join(clonesDir(), 'map-d')), (err: Error) => {
    assert.ok(!err.message.includes('s3cretTOKEN'), `the token leaked: ${err.message}`);
    return true;
  });
  assert.equal(redactCredentials('fatal: https://bob:tok123@host/r.git and ssh://al:pw@h/x'), 'fatal: https://***@host/r.git and ssh://***@h/x');
});

test('remove: deletes a clone without blocking (a promise); refuses a folder outside the clones dir', async () => {
  const src = source(1);
  const dir = path.join(clonesDir(), 'map-e');
  await ensureClone(`file://${src}`, dir);
  const pending = removeClone(dir);
  assert.ok(pending instanceof Promise, 'removeClone must not delete synchronously on the event loop');
  await pending;
  assert.equal(fs.existsSync(dir), false);
  await assert.rejects(removeClone(src), /outside/);
  await assert.rejects(removeClone(clonesDir()), /outside/);
  assert.ok(fs.existsSync(path.join(src, '.git')), 'the refused folder was touched');
  await removeClone(path.join(clonesDir(), 'never-made')); // nothing there: no error
});
