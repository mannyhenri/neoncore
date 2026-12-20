/**
 * EMAIL INTAKE — a mailbox whose mail becomes work (docs/plans/email-intake.md).
 *
 * A message sent to the mailbox is filed by its subject: `<Project> Bug: title` goes into Bug Triage,
 * `<Project> Feature: title` (or Task) is added to that project's feature list, not started.
 *
 * SCOPE — five sets, each iterated here:
 *   A. subjects × 18            every shape a subject is read in, and every one that is not filed
 *   B. what a message becomes × 10   bug · feature · each with a file · a reply (bug waiting, bug not
 *                               waiting, feature) · not recognised · seen twice · not for filing
 *   C. what goes back × 10      every reporter moment of Bug Triage (7) as a reply on the thread ·
 *                               held for an outside reporter · mail cannot be sent · replies off
 *   D. the mailbox × 6          the password is a variable NAME · never returned · off · no password ·
 *                               the mailbox does not answer · where the next visit starts
 *   E. by hand × 3              a message not recognised: filed as a bug · as a feature · dismissed
 * TEST — a played mailbox handing over real RFC 822 text (parsed by the real parser); the bug
 * pipeline, the feature list and the files on disk are the real ones.
 */
import './helpers/isolated-db.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import type { Server } from 'node:http';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-mail-'));
process.env.NEONCORE_MAIL_FILES_DIR = path.join(TMP, 'mail-files');
process.env.NEONCORE_FEATURE_FILES_DIR = path.join(TMP, 'feature-files');
process.env.MAIL_TEST_PASSWORD = 'played-password-never-shown';

import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import { MOMENTS } from '../src/lib/triage/types.ts';
import { getIssue, getSource, listIssues, eventsOf } from '../src/lib/triage/store.ts';
import { applyOutcome, triageSettled } from '../src/lib/triage/engine.ts';
import { sendMoment, renderMessage } from '../src/lib/triage/messenger.ts';
import { setTriageSender } from '../src/lib/triage/dispatch.ts';
import { listFeatureFiles } from '../src/lib/feature-files.ts';
import { routeSubject } from '../src/lib/mail/subject.ts';
import { parseMail, type MailCursor, type MailTransport, type OutgoingMail, type RawMail } from '../src/lib/mail/transport.ts';
import {
  dismissMail, getMailSettings, listMail, mailStatus, pollMailbox, routeByHand, setMailTransport, updateMailSettings,
} from '../src/lib/mail/intake.ts';
import mailRouter from '../src/routes/mail.ts';
import triageRouter from '../src/routes/triage.ts';

installStubIO();
setTriageSender(() => ({ ok: true }));

// ── the played mailbox ─────────────────────────────────────────────────────────────────────
const BOX = 'dev@algofields.com';
const inbox: RawMail[] = [];
const outbox: OutgoingMail[] = [];
const visits: (MailCursor | null)[] = [];
let uid = 0; let smtpDown = false; let imapDown = false;
const played: MailTransport = {
  fetch: async (_login, cursor) => {
    visits.push(cursor);
    if (imapDown) throw new Error('the mailbox did not answer');
    const mails = inbox.splice(0);
    return { cursor: { uidValidity: '7', lastUid: uid }, mails };
  },
  send: async (_login, mail) => { if (smtpDown) throw new Error('the mail server refused it'); outbox.push(mail); },
};

let n = 0;
interface Played { from?: string; subject: string; body?: string; id?: string; inReplyTo?: string; headers?: string[]; file?: { name: string; type: string; text: string } }
/** One message, as the mailbox holds it. Returns its Message-ID. */
function arrive(m: Played): string {
  const id = m.id ?? `<played-${++n}@mail.example>`;
  const head = [
    `From: ${m.from ?? 'Ana Reporter <ana@interlag.example>'}`, `To: ${BOX}`, `Subject: ${m.subject}`, `Message-ID: ${id}`,
    `Date: ${new Date().toUTCString()}`, ...(m.inReplyTo ? [`In-Reply-To: ${m.inReplyTo}`, `References: ${m.inReplyTo}`] : []), ...(m.headers ?? []), 'MIME-Version: 1.0',
  ];
  const body = m.body ?? 'Steps: open the page, press Save. It shows an error instead of saving.';
  const raw = m.file
    ? [...head, 'Content-Type: multipart/mixed; boundary="b0"', '', '--b0', 'Content-Type: text/plain; charset=utf-8', '', body, '--b0',
      `Content-Type: ${m.file.type}; name="${m.file.name}"`, `Content-Disposition: attachment; filename="${m.file.name}"`, 'Content-Transfer-Encoding: base64', '',
      Buffer.from(m.file.text).toString('base64'), '--b0--', ''].join('\r\n')
    : [...head, 'Content-Type: text/plain; charset=utf-8', '', body, ''].join('\r\n');
  inbox.push({ uid: ++uid, raw });
  return id;
}
/** A visit to the mailbox, and everything it set going finished. */
async function visit() { const r = await pollMailbox(); await triageSettled(); return r; }
const mailOf = (messageId: string) => listMail().find((m) => m.messageId === messageId)!;
const sentFor = (messageId: string) => outbox.filter((o) => o.references.includes(messageId));
const goal = (id: string) => db.prepare('SELECT * FROM goals WHERE id = ?').get(id) as Record<string, any>;

const PROJECTS = [
  { id: 'p-gai', name: 'Gridlight AI', repo: path.join(TMP, 'gridlight') },
  { id: 'p-nc', name: 'Neoncore', repo: path.join(TMP, 'neoncore') },
  { id: 'p-il', name: 'Interlag', repo: path.join(TMP, 'backend-interlag') },
  { id: 'p-gw', name: 'Gridlight Work', repo: path.join(TMP, 'gridlight-work') },
];

before(() => {
  const now = new Date().toISOString();
  for (const p of PROJECTS) db.prepare('INSERT INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(p.id, p.name, p.repo, now, now);
  db.prepare("INSERT INTO projects (id, name, primary_repo, archived_at, created_at, updated_at) VALUES ('p-old', 'Old Thing', '/tmp/old', ?, ?, ?)").run(now, now, now);
  setMailTransport(played);
  updateMailSettings({ enabled: true, address: BOX, passwordEnv: 'MAIL_TEST_PASSWORD', aliases: { dev: 'p-nc' } });
});
after(() => setMailTransport(null));

// ── A. subjects ────────────────────────────────────────────────────────────────────────────

const SUBJECTS: { subject: string; to?: [kind: 'bug' | 'feature', project: string, title: string]; not?: RegExp }[] = [
  { subject: 'Interlag Bug: login fails', to: ['bug', 'Interlag', 'login fails'] },
  { subject: 'Interlag Feature: export to PDF', to: ['feature', 'Interlag', 'export to PDF'] },
  { subject: 'interlag bug: lower case', to: ['bug', 'Interlag', 'lower case'] },
  { subject: 'Gridlight Work Bug: a project of two words', to: ['bug', 'Gridlight Work', 'a project of two words'] },
  { subject: 'gridlight work feature - a dash instead', to: ['feature', 'Gridlight Work', 'a dash instead'] },
  { subject: '[Neoncore] Bug: in brackets', to: ['bug', 'Neoncore', 'in brackets'] },
  { subject: 'Neoncore Task: a task is a feature', to: ['feature', 'Neoncore', 'a task is a feature'] },
  { subject: 'Neoncore Feature request: the longer word', to: ['feature', 'Neoncore', 'the longer word'] },
  { subject: 'Fwd: RE: Interlag Bug: forwarded on', to: ['bug', 'Interlag', 'forwarded on'] },
  { subject: 'Interlal Bug: a slip in the name', to: ['bug', 'Interlag', 'a slip in the name'] },
  { subject: 'Interal Feature: another slip', to: ['feature', 'Interlag', 'another slip'] },
  { subject: 'Dev Bug: another name for the project', to: ['bug', 'Neoncore', 'another name for the project'] },
  { subject: 'Gridlight Bug: two projects start like that', not: /more than one project/i },
  { subject: 'Bug: no project at all', not: /does not name a project/i },
  { subject: 'Zebra Bug: nobody knows it', not: /no project is called "Zebra"/i },
  { subject: 'Hello there', not: /neither "Bug:" nor "Feature:"/i },
  { subject: 'Old Thing Bug: an archived project', not: /no project is called "Old Thing"/i },
  { subject: 'Interlag Bug:', not: /nothing after/i },
];

test(`A. every subject is read the one way it should be (${SUBJECTS.length})`, () => {
  assert.equal(SUBJECTS.length, 18);
  const projects = PROJECTS.map((p) => ({ id: p.id, name: p.name }));
  const wrong: string[] = [];
  for (const s of SUBJECTS) {
    const r = routeSubject(s.subject, projects, { dev: 'p-nc' });
    const got = r.ok ? `${r.kind} | ${r.project.name} | ${r.title}` : `not filed: ${r.reason}`;
    const ok = s.to ? r.ok && got === s.to.join(' | ') : !r.ok && s.not!.test(r.reason);
    if (!ok) wrong.push(`${s.subject}  →  ${got}`);
  }
  assert.deepEqual(wrong, []);
});

// ── B. what a message becomes ──────────────────────────────────────────────────────────────

test('B1. a bug goes straight into Bug Triage, in its project\'s repository, and the sender is told', async () => {
  const id = arrive({ subject: 'Interlag Bug: Save shows an error' });
  const r = await visit();
  assert.deepEqual([r.seen, r.bugs, r.features], [1, 1, 0]);
  const m = mailOf(id);
  assert.equal(m.outcome, 'bug');
  const issue = getIssue(m.issueId)!;
  assert.deepEqual([issue.origin, issue.issueKey, issue.summary, issue.repoPath], ['email', `MAIL-${m.id}`, 'Save shows an error', PROJECTS[2].repo]);
  assert.match(issue.description, /press Save\. It shows an error/);
  assert.deepEqual([issue.reporterId, issue.reporterName], ['ana@interlag.example', 'Ana Reporter']);
  assert.equal((issue.findings.route as { project: string }).project, 'Interlag');
  assert.notEqual(issue.stage, 'intake', 'it is past intake: triage has it');
  const source = getSource(issue.sourceId)!;
  assert.deepEqual([source.jiraBaseUrl, source.reporters], ['', 'external'], 'its own source: no Jira, and the people writing are outside');
  const back = sentFor(id);
  assert.equal(back.length, 1);
  assert.deepEqual([back[0].to, back[0].inReplyTo, back[0].subject], ['ana@interlag.example', id, 'Re: Interlag Bug: Save shows an error']);
  assert.match(back[0].text, new RegExp(`MAIL-${m.id}`));
  assert.match(back[0].text, /Interlag/);
  assert.match(back[0].text, /Thanks for the report/);
});

test('B2. a feature is added to the END of its project\'s feature list, not started, and the sender is told', async () => {
  db.prepare("INSERT INTO goals (id, name, status, created_at, updated_at, project_id, position) VALUES ('g-first', 'Already there', 'active', '2026-01-01', '2026-01-01', 'p-gw', 0)").run();
  const issuesBefore = listIssues().length;
  const id = arrive({ subject: 'Gridlight Work Feature: export the report to PDF', body: 'People ask for a PDF of the monthly report.', from: 'Manny <manny@algofields.example>' });
  const r = await visit();
  assert.deepEqual([r.bugs, r.features], [0, 1]);
  const m = mailOf(id);
  assert.equal(m.outcome, 'feature');
  const g = goal(m.goalId);
  assert.deepEqual([g.name, g.project_id, g.position, g.status], ['export the report to PDF', 'p-gw', 1, 'active']);
  assert.match(g.description, /People ask for a PDF of the monthly report\./);
  assert.match(g.description, /Manny.*manny@algofields\.example/);
  assert.equal(listIssues().length, issuesBefore, 'a feature is not a bug: nothing enters triage');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM goal_pilots WHERE goal_id = ?').get(m.goalId) as { n: number }).n, 0, 'and nothing starts it');
  const back = sentFor(id);
  assert.equal(back.length, 1);
  assert.match(back[0].text, /Gridlight Work/);
  assert.match(back[0].text, /not started/i);
});

test('B3. a bug\'s attached file is kept and named in the report', async () => {
  const id = arrive({ subject: 'Neoncore Bug: the chart is blank', file: { name: 'console.log', type: 'text/plain', text: 'TypeError: x is undefined' } });
  await visit();
  const m = mailOf(id);
  assert.equal(m.files.length, 1);
  assert.equal(fs.readFileSync(m.files[0].path, 'utf8'), 'TypeError: x is undefined');
  assert.ok(m.files[0].path.startsWith(process.env.NEONCORE_MAIL_FILES_DIR!));
  assert.ok(getIssue(m.issueId)!.description.includes(m.files[0].path), 'the cartridge is told where it is');
});

test('B4. a feature\'s attached file is one of the feature\'s files', async () => {
  const id = arrive({ subject: 'Neoncore Feature: a darker theme', file: { name: 'sketch.txt', type: 'text/plain', text: 'dark, darker' } });
  await visit();
  const files = listFeatureFiles(mailOf(id).goalId);
  assert.deepEqual(files.map((f) => [f.name, f.size]), [['sketch.txt', 12]]);
});

test('B5. a reply to a bug that was waiting for its reporter: kept on the bug, and it is triaged again', async () => {
  const id = arrive({ subject: 'Interlag Bug: the total is wrong' });
  await visit();
  const m = mailOf(id);
  await applyOutcome(m.issueId, 'needs_info', 'unclear', { questions: ['Which invoice?'] });
  assert.equal(getIssue(m.issueId)!.state, 'waiting_reporter');
  const asked = sentFor(id).at(-1)!;
  assert.match(asked.text, /Which invoice\?/);

  const before = listIssues().length;
  const reply = arrive({ subject: 'Re: Interlag Bug: the total is wrong', inReplyTo: asked.messageId, body: 'Invoice 4411.\n\nOn Thu, Dec 17, 2026 at 10:00 AM NeonCore <dev@algofields.com> wrote:\n> Which invoice?' });
  const r = await visit();
  assert.equal(r.replies, 1);
  assert.equal(listIssues().length, before, 'a reply is not a new bug');
  const issue = getIssue(m.issueId)!;
  assert.match(String(issue.findings.reporterReplies), /Invoice 4411\./);
  assert.doesNotMatch(String(issue.findings.reporterReplies), /Which invoice/, 'the quoted message is left out');
  assert.notEqual(issue.state, 'waiting_reporter');
  assert.ok(eventsOf(m.issueId).some((e) => /the reporter answered/.test(e.summary)));
  assert.deepEqual([mailOf(reply).outcome, mailOf(reply).issueId], ['reply', m.issueId]);
});

test('B6. a reply to a bug that was not waiting: kept on the bug, which stays where it is', async () => {
  const id = arrive({ subject: 'Interlag Bug: slow page' });
  await visit();
  const m = mailOf(id);
  const was = getIssue(m.issueId)!;
  arrive({ subject: 'RE: Interlag Bug: slow page', inReplyTo: id, body: 'It is the Orders page.' });
  await visit();
  const issue = getIssue(m.issueId)!;
  assert.match(String(issue.findings.reporterReplies), /It is the Orders page\./);
  assert.deepEqual([issue.state, issue.stage], [was.state, was.stage]);
});

test('B7. a reply on a feature\'s thread is added to the feature', async () => {
  const id = arrive({ subject: 'Interlag Feature: bulk import' });
  await visit();
  const m = mailOf(id);
  const features = (db.prepare('SELECT COUNT(*) AS n FROM goals').get() as { n: number }).n;
  arrive({ subject: 'Re: Interlag Feature: bulk import', inReplyTo: id, body: 'CSV first, Excel later.' });
  await visit();
  assert.match(goal(m.goalId).description, /CSV first, Excel later\./);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM goals').get() as { n: number }).n, features, 'no second feature');
});

test('B8. a subject that is not recognised: nothing is guessed — it waits to be routed, and the sender is told how to write it, once a day', async () => {
  const issues = listIssues().length; const features = (db.prepare('SELECT COUNT(*) AS n FROM goals').get() as { n: number }).n;
  const id = arrive({ subject: 'Zebra Bug: nobody knows it', from: 'new@person.example' });
  const second = arrive({ subject: 'please look at this', from: 'new@person.example' });
  const r = await visit();
  assert.equal(r.unrouted, 2);
  assert.deepEqual([listIssues().length, (db.prepare('SELECT COUNT(*) AS n FROM goals').get() as { n: number }).n], [issues, features]);
  assert.deepEqual(listMail({ outcome: 'unrouted' }).map((m) => m.messageId).filter((x) => x === id || x === second).sort(), [id, second].sort());
  assert.match(mailOf(id).note, /no project is called "Zebra"/);
  const back = outbox.filter((o) => o.to === 'new@person.example');
  assert.equal(back.length, 1, 'one explanation a day to the same sender');
  assert.match(back[0].text, /Interlag Bug: /);
  assert.match(back[0].text, /Feature: /);
});

test('B9. a message the mailbox hands over twice is filed once', async () => {
  const id = arrive({ subject: 'Neoncore Bug: only once' });
  await visit();
  const issues = listIssues().length; const out = outbox.length;
  arrive({ subject: 'Neoncore Bug: only once', id });
  const r = await visit();
  assert.deepEqual([r.seen, r.bugs], [1, 0]);
  assert.deepEqual([listIssues().length, outbox.length], [issues, out]);
});

const NOT_FOR_FILING: { what: string; mail: Played; outcome: string; reply: boolean }[] = [
  { what: 'NeonCore\'s own mail', mail: { subject: 'Interlag Bug: from myself', from: `NeonCore <${BOX}>` }, outcome: 'ignored', reply: false },
  { what: 'a message NeonCore sent', mail: { subject: 'Interlag Bug: marked', headers: ['X-NeonCore: 1'] }, outcome: 'ignored', reply: false },
  { what: 'an out-of-office reply', mail: { subject: 'Automatic reply: Interlag Bug: away', headers: ['Auto-Submitted: auto-replied'] }, outcome: 'ignored', reply: false },
  { what: 'a bounce', mail: { subject: 'Interlag Bug: undeliverable', from: 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>' }, outcome: 'ignored', reply: false },
  // A tool that sends bugs by mail is feed like anyone else — but nothing is ever mailed back to a machine.
  { what: 'a monitoring tool\'s bug', mail: { subject: 'Interlag Bug: 500s on /orders', from: 'alerts <no-reply@monitor.example>', headers: ['Precedence: bulk'] }, outcome: 'bug', reply: false },
  { what: 'a newsletter', mail: { subject: 'Our December news', from: 'news@list.example', headers: ['List-Unsubscribe: <mailto:u@list.example>'] }, outcome: 'unrouted', reply: false },
];

test(`B10. mail that is not a person's report (${NOT_FOR_FILING.length}): what becomes of it, and nothing is mailed back`, async () => {
  const wrong: string[] = [];
  for (const c of NOT_FOR_FILING) {
    const out = outbox.length;
    const id = arrive(c.mail);
    await visit();
    const m = mailOf(id);
    if (m?.outcome !== c.outcome) wrong.push(`${c.what}: ${m?.outcome} (wanted ${c.outcome})`);
    if (outbox.length !== out) wrong.push(`${c.what}: a reply was sent`);
  }
  assert.deepEqual(wrong, []);
});

// ── C. what goes back ──────────────────────────────────────────────────────────────────────

test(`C1–7. every reporter moment of Bug Triage (${MOMENTS.length}) goes back as a reply on the bug's thread`, async () => {
  assert.equal(MOMENTS.length, 7);
  const id = arrive({ subject: 'Interlag Bug: every moment', from: 'Bo <bo@interlag.example>' });
  await visit();
  const issue = getIssue(mailOf(id).issueId)!;
  const source = getSource(issue.sourceId)!;
  const data = { questions: ['Which page?'], duplicateOf: 'MAIL-1', intended: 'it is by design', tried: 'the steps given', cause: 'a missing check', prUrl: 'https://github.com/acme/app/pull/7' };
  const wrong: string[] = [];
  for (const moment of MOMENTS) {
    const out = outbox.length;
    const how = await sendMoment(source, getIssue(issue.id)!, moment, data, { forceRelease: true });
    const mail = outbox[out];
    if (how !== 'sent' || outbox.length !== out + 1) { wrong.push(`${moment}: ${how}, ${outbox.length - out} mail(s)`); continue; }
    if (mail.to !== 'bo@interlag.example') wrong.push(`${moment}: to ${mail.to}`);
    if (!mail.references.includes(id) || !mail.inReplyTo) wrong.push(`${moment}: not on the thread`);
    for (const line of renderMessage(moment, data)) if (!mail.text.includes(line)) wrong.push(`${moment}: missing "${line}"`);
    if (mail.text.includes('github.com')) wrong.push(`${moment}: a link to the code went to an outside reporter`);
  }
  assert.deepEqual(wrong, []);
  const ids = outbox.map((o) => o.messageId);
  assert.equal(new Set(ids).size, ids.length, 'every message has its own id');
});

test('C8. "solution found" is held for an outside reporter until a person approves', async () => {
  const id = arrive({ subject: 'Interlag Bug: held back' });
  await visit();
  const issue = getIssue(mailOf(id).issueId)!;
  const out = outbox.length;
  assert.equal(await sendMoment(getSource(issue.sourceId)!, issue, 'solution_found', { cause: 'a missing check' }), 'held');
  assert.equal(outbox.length, out);
});

test('C9. the mail server refuses: the bug is filed all the same, and its trail says the reply was not sent', async () => {
  smtpDown = true;
  try {
    const id = arrive({ subject: 'Interlag Bug: filed anyway' });
    const r = await visit();
    assert.equal(r.bugs, 1);
    const m = mailOf(id);
    assert.ok(getIssue(m.issueId));
    assert.ok(eventsOf(m.issueId).some((e) => e.kind === 'error' && /the mail server refused it/.test(e.summary)));
  } finally { smtpDown = false; }
});

test('C10. replies turned off: mail is filed, nothing is sent back', async () => {
  updateMailSettings({ replies: false });
  try {
    const out = outbox.length;
    const bug = arrive({ subject: 'Interlag Bug: quiet' }); const feature = arrive({ subject: 'Interlag Feature: quiet too' }); arrive({ subject: 'what is this', from: 'x@quiet.example' });
    await visit();
    assert.deepEqual([mailOf(bug).outcome, mailOf(feature).outcome, outbox.length], ['bug', 'feature', out]);
  } finally { updateMailSettings({ replies: true }); }
});

// ── D. the mailbox ─────────────────────────────────────────────────────────────────────────

test('D1–2. the password is the NAME of a variable, and its value never comes back', () => {
  assert.throws(() => updateMailSettings({ passwordEnv: 'abcd efgh ijkl mnop' }), /name of an environment variable/i);
  assert.throws(() => updateMailSettings({ address: 'not an address' }), /address/i);
  assert.equal(getMailSettings().passwordEnv, 'MAIL_TEST_PASSWORD');
  const everything = JSON.stringify([getMailSettings(), mailStatus(), listMail()]);
  assert.ok(!everything.includes(process.env.MAIL_TEST_PASSWORD!));
  assert.equal(mailStatus().passwordSet, true);
});

test('D3. turned off: the mailbox is not visited', async () => {
  updateMailSettings({ enabled: false });
  try {
    const was = visits.length;
    const r = await pollMailbox();
    assert.deepEqual([r.seen, visits.length], [0, was]);
  } finally { updateMailSettings({ enabled: true }); }
});

test('D4. no password where the server runs: said, not thrown, and the mailbox is not visited', async () => {
  updateMailSettings({ passwordEnv: 'MAIL_TEST_NOT_SET' });
  try {
    const was = visits.length;
    const r = await pollMailbox();
    assert.match(r.error, /MAIL_TEST_NOT_SET is not set/);
    assert.equal(visits.length, was);
    assert.deepEqual([mailStatus().passwordSet, mailStatus().lastError], [false, r.error]);
  } finally { updateMailSettings({ passwordEnv: 'MAIL_TEST_PASSWORD' }); }
});

test('D5–6. the mailbox does not answer: said, and the next visit starts where the last good one ended', async () => {
  arrive({ subject: 'Interlag Bug: before the outage' });
  await visit();
  const at = { uidValidity: '7', lastUid: uid };
  imapDown = true;
  const r = await pollMailbox();
  assert.match(r.error, /did not answer/);
  assert.match(mailStatus().lastError, /did not answer/);
  imapDown = false;
  const id = arrive({ subject: 'Interlag Bug: after the outage' });
  const again = await visit();
  assert.deepEqual(visits.at(-1), at);
  assert.deepEqual([again.error, again.bugs, mailOf(id).outcome, mailStatus().lastError], ['', 1, 'bug', '']);
  assert.equal(visits[0], null, 'the very first visit had no place to start from');
});

// ── E. by hand, over the API ───────────────────────────────────────────────────────────────

let server: Server; let base = '';
before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/mail', mailRouter);
  app.use('/api/triage', triageRouter);
  base = await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`)); });
});
after(() => server.close());
const api = async (method: string, p: string, body?: unknown) => {
  const res = await fetch(`${base}/api/mail${p}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json() as any };
};

test('E1–3. a message that was not recognised is filed by hand — as a bug, as a feature — or dismissed', async () => {
  const ids = ['the save button', 'a new export', 'an advert'].map((s) => arrive({ subject: s, from: 'hand@person.example' }));
  await visit();
  const [bug, feature, advert] = ids.map(mailOf);
  assert.deepEqual([bug.outcome, feature.outcome, advert.outcome], ['unrouted', 'unrouted', 'unrouted']);

  const state = await api('GET', '');
  assert.equal(state.status, 200);
  assert.deepEqual(state.body.projects.map((p: { name: string }) => p.name).sort(), PROJECTS.map((p) => p.name).sort());
  assert.ok(state.body.waiting.some((m: { id: number }) => m.id === bug.id));
  assert.ok(!JSON.stringify(state.body).includes(process.env.MAIL_TEST_PASSWORD!));

  const a = await api('POST', `/messages/${bug.id}/route`, { projectId: 'p-il', kind: 'bug' });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  await triageSettled();
  const filed = mailOf(ids[0]);
  assert.equal(filed.outcome, 'bug');
  assert.deepEqual([getIssue(filed.issueId)!.summary, getIssue(filed.issueId)!.repoPath], ['the save button', PROJECTS[2].repo]);

  const b = await api('POST', `/messages/${feature.id}/route`, { projectId: 'p-nc', kind: 'feature' });
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.deepEqual([goal(mailOf(ids[1]).goalId).name, goal(mailOf(ids[1]).goalId).project_id], ['a new export', 'p-nc']);

  const c = await api('POST', `/messages/${advert.id}/dismiss`);
  assert.equal(c.status, 200);
  assert.equal(mailOf(ids[2]).outcome, 'dismissed');

  const waiting = listMail({ outcome: 'unrouted' }).map((m) => m.id);
  assert.ok(!waiting.includes(bug.id) && !waiting.includes(feature.id) && !waiting.includes(advert.id));
  assert.equal((await api('POST', `/messages/${bug.id}/route`, { projectId: 'p-il', kind: 'bug' })).status, 409, 'filed once');
  assert.equal((await api('POST', `/messages/${advert.id}/route`, { projectId: 'nope', kind: 'bug' })).status, 404);
  assert.throws(() => dismissMail(999999), /not found/);
  await assert.rejects(routeByHand(advert.id, 'p-il', 'neither' as 'bug'), /bug or feature/i);
});

test('the API: settings are saved by name, and "check now" visits the mailbox', async () => {
  const bad = await api('PUT', '', { passwordEnv: 'my secret password' });
  assert.equal(bad.status, 400);
  const ok = await api('PUT', '', { aliases: { dev: 'p-nc', gridlight: 'p-gw' }, pollSeconds: 120 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual([ok.body.settings.pollSeconds, ok.body.settings.aliases.gridlight], [120, 'p-gw']);
  const id = arrive({ subject: 'Gridlight Bug: now it has a name' });
  const check = await api('POST', '/check');
  await triageSettled();
  assert.deepEqual([check.status, check.body.bugs], [200, 1]);
  assert.equal(getIssue(mailOf(id).issueId)!.repoPath, PROJECTS[3].repo);
});

test('Bug Triage\'s "check now" on the mailbox\'s source visits the mailbox instead of a Jira it does not have', async () => {
  const id = arrive({ subject: 'Interlag Bug: asked for from the Triage page' });
  const res = await fetch(`${base}/api/triage/sources/${mailStatus().sourceId}/poll`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  await triageSettled();
  assert.deepEqual([res.status, await res.json()], [200, { seen: 1, new: 1 }]);
  assert.equal(mailOf(id).outcome, 'bug');
});

test('the real parser reads what the played mailbox hands over (names, threads, files, machine mail)', async () => {
  const m = await parseMail([
    'From: =?UTF-8?Q?Zo=C3=A9_Tremblay?= <zoe@interlag.example>', `To: ${BOX}`, 'Subject: =?UTF-8?Q?Interlag_Bug:_caf=C3=A9?=', 'Message-ID: <p1@x>',
    'In-Reply-To: <p0@x>', 'References: <a@x> <p0@x>', 'Auto-Submitted: auto-generated', 'Content-Type: text/html; charset=utf-8', '', '<p>Only <b>HTML</b> here.</p>', '',
  ].join('\r\n'));
  assert.deepEqual([m.from.name, m.from.address, m.subject, m.messageId, m.inReplyTo], ['Zoé Tremblay', 'zoe@interlag.example', 'Interlag Bug: café', '<p1@x>', '<p0@x>']);
  assert.deepEqual(m.references, ['<a@x>', '<p0@x>']);
  assert.match(m.text, /Only HTML here\./i);
  assert.equal(m.auto, 'machine');
});
