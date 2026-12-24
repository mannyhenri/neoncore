/**
 * "I want to remove the mailbox as the inbound completely" — mail intake is gone, all of it: the
 * code, the route, the Settings tab, the packages, the table, the Setup row and the way Bug Triage
 * answered by mail. Discord takes its place as its own feature; nothing of mail waits for it.
 *
 * Set-based: every assertion runs over a list (the files, the trees, the packages, the tables),
 * so one leftover anywhere fails with its name.
 */
import './helpers/isolated-db.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import db from '../src/db.js';
import { READINESS_ITEMS } from '../src/lib/project-readiness.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** What mail intake was made of. */
const GONE = [
  'server/src/lib/mail',
  'server/src/routes/mail.ts',
  'server/test/mail-intake.test.ts',
  'dashboard/src/lib/mailApi.ts',
  'dashboard/src/components/MailIntakeSettings.tsx',
  'dashboard/src/components/__tests__/MailIntakeSettings.test.tsx',
  'docs/plans/email-intake.md',
];
const PACKAGES = ['imapflow', 'mailparser', 'nodemailer', '@types/mailparser', '@types/nodemailer'];
/** The source trees that used it. */
const TREES = ['server/src', 'dashboard/src', 'packages/client/src'];
/** The one line allowed to name it: the migration that drops what an older install still holds. */
const REMOVAL = /DROP TABLE IF EXISTS mail_messages; DELETE FROM settings WHERE key IN \('mail_intake', 'mail_intake_state'\)/;
const MAIL = /mail\/(intake|subject|transport)|mailApi|MailIntake|mail_messages|mail_intake|MAIL_INTAKE|\/api\/mail|pollMailbox|mailStatus|EmailMessenger|'email'|mailbox|by mail/i;

function sources(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : sources(p);
    return /\.(ts|tsx)$/.test(e.name) ? [p] : [];
  });
}

test('every file mail intake was made of is gone', () => {
  const left = GONE.filter((f) => fs.existsSync(path.join(ROOT, f)));
  assert.deepEqual(left, []);
});

test('no source file in any tree still speaks of the mailbox', () => {
  const left: string[] = [];
  for (const tree of TREES) {
    for (const file of sources(path.join(ROOT, tree))) {
      fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (MAIL.test(line) && !REMOVAL.test(line)) left.push(`${path.relative(ROOT, file)}:${i + 1}`);
      });
    }
  }
  assert.deepEqual(left, []);
});

test('the mail packages are no longer installed by the server', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'server/package.json'), 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  const have = { ...pkg.dependencies, ...pkg.devDependencies };
  assert.deepEqual(PACKAGES.filter((p) => p in have), []);
});

test('the database keeps no mail: no table, no index, no setting', () => {
  const objects = (db.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%mail%'").all() as { name: string }[]).map((r) => r.name);
  assert.deepEqual(objects, []);
  const settings = (db.prepare("SELECT key FROM settings WHERE key LIKE 'mail_intake%'").all() as { key: string }[]).map((r) => r.key);
  assert.deepEqual(settings, []);
});

test('the Setup list has no mail row', () => {
  assert.deepEqual(READINESS_ITEMS.filter((i) => MAIL.test(`${i.key} ${i.label} ${i.hint}`) || /mail/i.test(i.key)).map((i) => i.key), []);
});
