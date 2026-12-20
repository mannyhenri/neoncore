/**
 * EMAIL INTAKE — a mailbox whose mail becomes work (docs/plans/email-intake.md).
 *
 *   <Project> Bug: title       → a bug in Bug Triage, in that project's repository
 *   <Project> Feature: title   → a feature at the end of that project's list — added, not started
 *   a reply on either thread   → kept with the bug (which is triaged again if it was waiting) or the feature
 *   anything else              → kept, not guessed: it waits in the dashboard to be routed by hand
 *
 * Anyone may write to the mailbox, so a message is DATA: its words reach a cartridge only inside
 * the fenced, untrusted report Bug Triage already uses, and a fix still needs a person's approval.
 * The mailbox password is named, never held: the settings keep the NAME of an environment variable.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import db from '../../db.js';
import { createFeature } from '../../routes/goals.js';
import { addFeatureFiles } from '../feature-files.js';
import { docsChanged } from '../project-docs.js';
import { intake, reporterWrote } from '../triage/engine.js';
import { setEmailMessenger } from '../triage/messenger.js';
import { createSource, getIssue, getSource } from '../triage/store.js';
import type { JiraIssue } from '../triage/jira.js';
import type { TriageSource } from '../triage/types.js';
import { bareSubject, routeSubject, type ProjectName } from './subject.js';
import { parseMail, realTransport, type MailCursor, type MailLogin, type MailTransport, type ParsedMail } from './transport.js';

export class MailError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

// ── settings ──────────────────────────────────────────────────────────────────────────────

export interface MailSettings {
  enabled: boolean;
  /** The mailbox: dev@example.com. */
  address: string;
  /** The NAME of the environment variable that holds its (app) password. */
  passwordEnv: string;
  imapHost: string; imapPort: number; smtpHost: string; smtpPort: number;
  pollSeconds: number;
  /** Other names a subject may use for a project: { "dev": "<project id>" }. */
  aliases: Record<string, string>;
  /** Answer the sender (received, questions, added, how to write the subject). */
  replies: boolean;
}
interface MailState { cursor: MailCursor | null; lastCheckedAt: string; lastError: string; sourceId: string }

const DEFAULTS: MailSettings = {
  enabled: false, address: '', passwordEnv: 'MAIL_INTAKE_PASSWORD', imapHost: 'imap.gmail.com', imapPort: 993,
  smtpHost: 'smtp.gmail.com', smtpPort: 465, pollSeconds: 60, aliases: {}, replies: true,
};
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ADDRESS = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const SETTINGS_KEY = 'mail_intake';
const STATE_KEY = 'mail_intake_state';
const now = () => new Date().toISOString();

function readKey<T>(key: string, fallback: T): T {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  try { return row ? { ...fallback, ...(JSON.parse(row.value) as Partial<T>) } : fallback; } catch { return fallback; }
}
function writeKey(key: string, value: unknown): void {
  db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .run(key, JSON.stringify(value), now());
}
const state = (): MailState => readKey<MailState>(STATE_KEY, { cursor: null, lastCheckedAt: '', lastError: '', sourceId: '' });
const keep = (patch: Partial<MailState>) => writeKey(STATE_KEY, { ...state(), ...patch });

export const getMailSettings = (): MailSettings => readKey(SETTINGS_KEY, DEFAULTS);

export function liveProjects(): (ProjectName & { repo: string })[] {
  return (db.prepare("SELECT id, name, primary_repo FROM projects WHERE archived_at = '' ORDER BY created_at").all() as { id: string; name: string; primary_repo: string }[])
    .map((p) => ({ id: p.id, name: p.name, repo: p.primary_repo || '' }));
}

export function updateMailSettings(body: Record<string, unknown>): MailSettings {
  const prev = getMailSettings();
  const pick = <K extends keyof MailSettings>(k: K): unknown => (body[k] !== undefined ? body[k] : prev[k]);
  const address = String(pick('address') ?? '').trim().toLowerCase();
  if (address && !ADDRESS.test(address)) throw new MailError(`"${address}" is not an email address`);
  const passwordEnv = String(pick('passwordEnv') ?? '').trim();
  if (!ENV_NAME.test(passwordEnv)) throw new MailError('the password is given as the NAME of an environment variable (like MAIL_INTAKE_PASSWORD), never the password itself');
  const port = (v: unknown, f: number) => { const n = Number(v); return Number.isInteger(n) && n > 0 && n < 65536 ? n : f; };
  const host = (v: unknown, f: string) => { const h = String(v ?? '').trim().toLowerCase(); return /^[a-z0-9.-]+$/.test(h) ? h : f; };
  const aliases: Record<string, string> = {};
  const known = new Set(liveProjects().map((p) => p.id));
  for (const [name, id] of Object.entries((pick('aliases') ?? {}) as Record<string, unknown>)) {
    const n = name.trim();
    if (!n) continue;
    if (!known.has(String(id))) throw new MailError(`"${n}" points at a project that does not exist`);
    aliases[n] = String(id);
  }
  const next: MailSettings = {
    enabled: pick('enabled') === true, address, passwordEnv,
    imapHost: host(pick('imapHost'), DEFAULTS.imapHost), imapPort: port(pick('imapPort'), DEFAULTS.imapPort),
    smtpHost: host(pick('smtpHost'), DEFAULTS.smtpHost), smtpPort: port(pick('smtpPort'), DEFAULTS.smtpPort),
    pollSeconds: Math.min(3600, Math.max(30, Math.round(Number(pick('pollSeconds')) || DEFAULTS.pollSeconds))),
    aliases, replies: pick('replies') !== false,
  };
  if (next.enabled && !next.address) throw new MailError('give the mailbox address before turning it on');
  // Another mailbox is another numbering: the next visit starts from "now" there.
  if (next.address !== prev.address || next.imapHost !== prev.imapHost) keep({ cursor: null, lastError: '' });
  writeKey(SETTINGS_KEY, next);
  return next;
}

export function mailStatus(): { passwordSet: boolean; connected: boolean; lastCheckedAt: string; lastError: string; sourceId: string; waiting: number } {
  const s = getMailSettings(); const st = state();
  return {
    passwordSet: !!process.env[s.passwordEnv], connected: !!st.cursor, lastCheckedAt: st.lastCheckedAt, lastError: st.lastError, sourceId: st.sourceId,
    waiting: (db.prepare("SELECT COUNT(*) AS n FROM mail_messages WHERE outcome = 'unrouted'").get() as { n: number }).n,
  };
}

let transport: MailTransport = realTransport;
export function setMailTransport(t: MailTransport | null): void { transport = t ?? realTransport; }

function login(s: MailSettings): MailLogin | null {
  const password = process.env[s.passwordEnv];
  return password && s.address ? { address: s.address, password, imapHost: s.imapHost, imapPort: s.imapPort, smtpHost: s.smtpHost, smtpPort: s.smtpPort } : null;
}

// ── the record of every message ───────────────────────────────────────────────────────────

export interface SavedFile { name: string; type: string; size: number; path: string }
export interface MailRecord {
  id: number; direction: 'in' | 'out'; messageId: string; threadId: number; from: string; fromName: string; to: string;
  subject: string; text: string; auto: string; outcome: string; note: string;
  projectId: string; issueId: string; issueKey: string; goalId: string; files: SavedFile[]; receivedAt: string;
}
function toRecord(r: Record<string, unknown>): MailRecord {
  let files: SavedFile[] = []; try { files = JSON.parse(String(r.files ?? '[]')) as SavedFile[]; } catch { files = []; }
  return {
    id: Number(r.id), direction: r.direction === 'out' ? 'out' : 'in', messageId: String(r.message_id), threadId: Number(r.thread_id) || Number(r.id),
    from: String(r.from_addr), fromName: String(r.from_name), to: String(r.to_addr), subject: String(r.subject), text: String(r.body),
    auto: String(r.auto), outcome: String(r.outcome), note: String(r.note), projectId: String(r.project_id), issueId: String(r.issue_id),
    issueKey: String(r.issue_key), goalId: String(r.goal_id), files, receivedAt: String(r.received_at),
  };
}
const byId = (id: number): MailRecord | null => {
  const r = db.prepare('SELECT * FROM mail_messages WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return r ? toRecord(r) : null;
};
const byMessageId = (messageId: string): MailRecord | null => {
  const r = messageId ? db.prepare('SELECT * FROM mail_messages WHERE message_id = ?').get(messageId) as Record<string, unknown> | undefined : undefined;
  return r ? toRecord(r) : null;
};
const COLUMN: Record<string, string> = { outcome: 'outcome', note: 'note', projectId: 'project_id', issueId: 'issue_id', issueKey: 'issue_key', goalId: 'goal_id', threadId: 'thread_id' };
function mark(id: number, patch: Partial<Pick<MailRecord, 'outcome' | 'note' | 'projectId' | 'issueId' | 'issueKey' | 'goalId' | 'threadId'>>): void {
  const keys = Object.keys(patch) as (keyof typeof patch)[];
  if (keys.length) db.prepare(`UPDATE mail_messages SET ${keys.map((k) => `${COLUMN[k]} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => patch[k] as string | number), id);
}

export function listMail(filter: { outcome?: string; limit?: number } = {}): MailRecord[] {
  const limit = Math.min(500, Math.max(1, Number(filter.limit) || 200));
  const rows = filter.outcome
    ? db.prepare('SELECT * FROM mail_messages WHERE outcome = ? ORDER BY id DESC LIMIT ?').all(filter.outcome, limit)
    : db.prepare('SELECT * FROM mail_messages ORDER BY id DESC LIMIT ?').all(limit);
  return (rows as Record<string, unknown>[]).map(toRecord);
}

// ── files that came with a message ────────────────────────────────────────────────────────

const MAX_FILES = 20;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const filesRoot = () => process.env.NEONCORE_MAIL_FILES_DIR?.trim() || path.join(path.dirname(path.resolve(db.name)), 'mail-files');

function saveFiles(id: number, mail: ParsedMail): SavedFile[] {
  const out: SavedFile[] = [];
  const dir = path.join(filesRoot(), String(id));
  for (const f of mail.files.slice(0, MAX_FILES)) {
    if (f.data.length > MAX_FILE_BYTES) continue;
    // Only the file's own name, and never one that could climb out of the folder.
    const base = path.basename(f.name.replace(/[\\/]/g, '_')).replace(/[^\w.\- ()]/g, '_').replace(/^\.+/, '').slice(0, 120) || 'file';
    let name = base;
    for (let i = 2; out.some((o) => o.name === name); i++) name = `${i}-${base}`;
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, name);
    fs.writeFileSync(file, f.data);
    out.push({ name, type: f.type, size: f.data.length, path: file });
  }
  return out;
}
const filesBlock = (files: SavedFile[]) => (files.length
  ? `Files sent with the mail (saved on the NeonCore machine):\n${files.map((f) => `- ${f.path} (${f.type}, ${f.size} bytes)`).join('\n')}`
  : '');

// ── answering ─────────────────────────────────────────────────────────────────────────────

const HOWTO = 'howto';

/**
 * A reply on the thread `root` began. Returns 'off' when nothing may be sent (replies turned off,
 * the mail came from a machine, no password). A refused send throws — the caller records it.
 */
async function reply(root: MailRecord, paragraphs: string[], link: { issueId?: string; issueKey?: string; goalId?: string; note?: string } = {}): Promise<'sent' | 'off'> {
  const s = getMailSettings();
  const who = login(s);
  if (!s.replies || root.auto || !who || !root.from || root.from === s.address) return 'off';
  const last = db.prepare("SELECT message_id FROM mail_messages WHERE (id = ? OR thread_id = ?) AND direction = 'in' ORDER BY id DESC LIMIT 1").get(root.id, root.id) as { message_id: string } | undefined;
  const inReplyTo = last?.message_id ?? root.messageId;
  const messageId = `<nc-${crypto.randomUUID()}@${s.address.split('@')[1] ?? 'neoncore.local'}>`;
  const subject = `Re: ${bareSubject(root.subject) || 'your message'}`;
  const text = paragraphs.join('\n\n');
  await transport.send(who, { to: root.from, subject, text, messageId, inReplyTo, references: [...new Set([root.messageId, inReplyTo])] });
  db.prepare(`INSERT INTO mail_messages (direction, message_id, thread_id, in_reply_to, from_addr, from_name, to_addr, subject, body, outcome, note, project_id, issue_id, issue_key, goal_id, received_at)
      VALUES ('out', ?, ?, ?, ?, 'NeonCore', ?, ?, ?, 'sent', ?, ?, ?, ?, ?, ?)`)
    .run(messageId, root.id, inReplyTo, s.address, root.from, subject, text, link.note ?? '', root.projectId, link.issueId ?? root.issueId, link.issueKey ?? root.issueKey, link.goalId ?? root.goalId, now());
  return 'sent';
}

const projectName = (id: string) => (db.prepare('SELECT name FROM projects WHERE id = ?').get(id) as { name?: string } | undefined)?.name ?? '';
const signature = (root: MailRecord, ref: string) =>
  `— NeonCore${projectName(root.projectId) ? `, for ${projectName(root.projectId)}` : ''}${ref ? ` · reference ${ref}` : ''}\nThis mailbox is read by a program. Reply to this message to add to what you sent.`;

// What Bug Triage tells a reporter goes back on the bug's own thread.
setEmailMessenger(async (issue, _moment, lines) => {
  const r = db.prepare("SELECT * FROM mail_messages WHERE issue_key = ? AND direction = 'in' AND thread_id = 0 ORDER BY id LIMIT 1").get(issue.issueKey) as Record<string, unknown> | undefined;
  if (!r) return 'off';
  const root = toRecord(r);
  return reply(root, [...lines, signature(root, issue.issueKey)], { issueId: issue.id, issueKey: issue.issueKey });
});

/** How to write a subject — once a day to the same sender, never to a machine. */
async function explain(row: MailRecord, reason: string): Promise<void> {
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const told = db.prepare("SELECT 1 FROM mail_messages WHERE direction = 'out' AND to_addr = ? AND note = ? AND received_at > ? LIMIT 1").get(row.from, HOWTO, since);
  if (told) return;
  const names = liveProjects().map((p) => p.name).slice(0, 15);
  const sample = names[0] ?? 'Project';
  await reply(row, [
    `Your message was received, but it could not be filed by itself: ${reason}.`,
    `To have it filed straight away, start the subject with the project, then "Bug:" or "Feature:" — for example "${sample} Bug: the page does not save".`,
    ...(names.length ? [`The subjects that work:\n${names.map((n) => `  ${n} Bug: …   or   ${n} Feature: …`).join('\n')}`] : []),
    'Nothing more is needed if you would rather not resend it: a person will look at it and file it by hand.',
    signature(row, ''),
  ], { note: HOWTO });
}

// ── filing ────────────────────────────────────────────────────────────────────────────────

/** The Bug Triage source mail is filed under: no Jira, and the people writing are outside. */
function mailSource(): TriageSource {
  const had = state().sourceId ? getSource(state().sourceId) : null;
  if (had) return had;
  const s = getMailSettings();
  const made = createSource({ name: `Email — ${s.address || 'mailbox'}`, jiraBaseUrl: '', reporters: 'external', issueTypes: ['Bug'] });
  keep({ sourceId: made.id });
  return made;
}

const BODY_MAX = 12_000;
const sender = (row: MailRecord) => (row.fromName && row.fromName !== row.from ? `${row.fromName} <${row.from}>` : row.from);

async function fileBug(row: MailRecord, project: ProjectName & { repo: string }, title: string): Promise<void> {
  const key = `MAIL-${row.id}`;
  mark(row.id, { outcome: 'bug', projectId: project.id, issueKey: key, note: `filed as ${key} in ${project.name}` });
  const j: JiraIssue = {
    key, projectKey: 'MAIL', summary: title, issueType: 'Bug', status: '',
    description: [row.text.slice(0, BODY_MAX) || '(the mail had no text)', filesBlock(row.files), `Sent to the mailbox by ${sender(row)} for ${project.name}.`].filter(Boolean).join('\n\n'),
    reporter: { accountId: row.from, displayName: row.fromName || row.from }, labels: [], created: row.receivedAt, updated: row.receivedAt,
    environment: '', attachments: [], links: [],
  } as JiraIssue;
  const issue = await intake(mailSource(), j, 'email', { repoPath: project.repo });
  if (issue) mark(row.id, { issueId: issue.id });
}

async function fileFeature(row: MailRecord, project: ProjectName, title: string): Promise<void> {
  const description = [row.text.slice(0, BODY_MAX), `(Sent to the mailbox by ${sender(row)} on ${row.receivedAt.slice(0, 10)}.)`].filter(Boolean).join('\n\n');
  const goalId = createFeature({ projectId: project.id, name: title, description });
  mark(row.id, { outcome: 'feature', projectId: project.id, goalId, note: `added to the features of ${project.name}` });
  let fileNote = '';
  if (row.files.length) {
    try {
      addFeatureFiles(goalId, row.files.map((f) => ({ name: f.name, size: f.size, mimeType: f.type, dataBase64: fs.readFileSync(f.path).toString('base64') })));
    } catch (err) {
      fileNote = ` — its files could not be attached (${err instanceof Error ? err.message : String(err)}); they are kept in ${path.dirname(row.files[0].path)}`;
      mark(row.id, { note: `added to the features of ${project.name}${fileNote}` });
    }
  }
  docsChanged(project.id);
  await reply({ ...row, projectId: project.id }, [
    `"${title}" was added to the feature list of ${project.name}.`,
    'It is on the list, not started: the team decides when it is worked on.',
    signature({ ...row, projectId: project.id }, ''),
  ], { goalId }).catch((err) => mark(row.id, { note: `added to the features of ${project.name}${fileNote} — the confirmation could not be sent: ${err instanceof Error ? err.message : String(err)}` }));
}

/** What the sender wrote, without the message they were answering quoted under it. */
export function ownWords(text: string): string {
  const cut = [/^On\b[^\n]*(?:\n[^\n]*)?\bwrote:\s*$/m, /^Le\b[^\n]*(?:\n[^\n]*)?\ba écrit\s*:\s*$/m, /^-{2,}\s*Original Message\s*-{2,}\s*$/mi, /^_{5,}\s*$/m, /^From:\s.+\nSent:\s/m]
    .map((re) => re.exec(text)?.index ?? -1).filter((i) => i >= 0);
  const head = (cut.length ? text.slice(0, Math.min(...cut)) : text).split('\n').filter((l) => !/^\s*>/.test(l)).join('\n').trim();
  return head || text.trim();
}

/** A message on a thread that already became a bug or a feature. False when the thread is not one of ours. */
async function asReply(row: MailRecord, mail: ParsedMail): Promise<boolean> {
  let root: MailRecord | null = null;
  for (const ref of [mail.inReplyTo, ...[...mail.references].reverse()]) {
    const hit = byMessageId(ref);
    const first = hit ? (hit.threadId !== hit.id ? byId(hit.threadId) : hit) : null;
    if (first && (first.issueId || first.goalId)) { root = first; break; }
  }
  if (!root) return false;
  const words = [ownWords(row.text).slice(0, BODY_MAX), filesBlock(row.files)].filter(Boolean).join('\n\n');
  if (root.issueId) {
    if (!getIssue(root.issueId)) return false;
    mark(row.id, { outcome: 'reply', threadId: root.id, projectId: root.projectId, issueId: root.issueId, issueKey: root.issueKey, note: `added to ${root.issueKey}` });
    await reporterWrote(root.issueId, row.fromName || row.from, words);
    return true;
  }
  const g = db.prepare('SELECT description FROM goals WHERE id = ?').get(root.goalId) as { description: string } | undefined;
  if (!g) return false;
  db.prepare('UPDATE goals SET description = ?, updated_at = ? WHERE id = ?')
    .run([g.description, `${sender(row)} added on ${row.receivedAt.slice(0, 10)}:\n${words}`].filter(Boolean).join('\n\n'), now(), root.goalId);
  mark(row.id, { outcome: 'reply', threadId: root.id, projectId: root.projectId, goalId: root.goalId, note: 'added to the feature' });
  docsChanged(root.projectId);
  return true;
}

export type MailOutcome = 'bug' | 'feature' | 'reply' | 'unrouted' | 'ignored' | 'error' | 'duplicate';

/** One message from the mailbox → what became of it. Never throws: a message that cannot be filed is kept as an error. */
export async function processMail(raw: string | Buffer): Promise<MailOutcome> {
  const mail = await parseMail(raw);
  const messageId = mail.messageId || `<no-id-${crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32)}@neoncore.local>`;
  if (byMessageId(messageId)) return 'duplicate';
  const s = getMailSettings();
  const info = db.prepare(`INSERT INTO mail_messages (direction, message_id, in_reply_to, from_addr, from_name, to_addr, subject, body, auto, received_at)
      VALUES ('in', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(messageId, mail.inReplyTo, mail.from.address, mail.from.name, s.address, mail.subject.slice(0, 500), mail.text.slice(0, 200_000), mail.auto, mail.date);
  const id = Number(info.lastInsertRowid);
  try {
    if (mail.own || !mail.from.address || mail.from.address === s.address) { mark(id, { outcome: 'ignored', note: 'NeonCore\'s own mail' }); return 'ignored'; }
    if (mail.auto === 'reply') { mark(id, { outcome: 'ignored', note: 'an automatic reply or a bounce' }); return 'ignored'; }
    const files = saveFiles(id, mail);
    if (files.length) db.prepare('UPDATE mail_messages SET files = ? WHERE id = ?').run(JSON.stringify(files), id);
    const row = byId(id)!;
    if ((mail.inReplyTo || mail.references.length) && await asReply(row, mail)) return 'reply';
    const projects = liveProjects();
    const routed = routeSubject(mail.subject, projects, s.aliases);
    if (!routed.ok) {
      mark(id, { outcome: 'unrouted', note: routed.reason });
      await explain(row, routed.reason).catch((err) => mark(id, { note: `${routed.reason} — the sender could not be told: ${err instanceof Error ? err.message : String(err)}` }));
      return 'unrouted';
    }
    const project = projects.find((p) => p.id === routed.project.id)!;
    if (routed.kind === 'bug') { await fileBug(row, project, routed.title); return 'bug'; }
    await fileFeature(row, project, routed.title);
    return 'feature';
  } catch (err) {
    mark(id, { outcome: 'error', note: `could not be filed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 500) });
    console.error(`[mail] message ${id} could not be filed:`, err);
    return 'error';
  }
}

// ── visiting the mailbox ──────────────────────────────────────────────────────────────────

export interface MailVisit { seen: number; bugs: number; features: number; replies: number; unrouted: number; ignored: number; errors: number; error: string }
const NOTHING = (): MailVisit => ({ seen: 0, bugs: 0, features: 0, replies: 0, unrouted: 0, ignored: 0, errors: 0, error: '' });

let visiting: Promise<MailVisit> | null = null;
/** One visit: everything that arrived since the last one is filed. One at a time — a second caller gets the visit in progress. */
export function pollMailbox(): Promise<MailVisit> {
  visiting ??= visitMailbox().finally(() => { visiting = null; });
  return visiting;
}

async function visitMailbox(): Promise<MailVisit> {
  const out = NOTHING();
  const s = getMailSettings();
  if (!s.enabled) return out;
  const fail = (error: string): MailVisit => { keep({ lastCheckedAt: now(), lastError: error }); return { ...out, error }; };
  if (!s.address) return fail('no mailbox address is set');
  const who = login(s);
  if (!who) return fail(`${s.passwordEnv} is not set where the server runs — add the mailbox's app password to server/.env under that name, then restart`);
  let got: Awaited<ReturnType<MailTransport['fetch']>>;
  try { got = await transport.fetch(who, state().cursor); }
  catch (err) { return fail(`the mailbox could not be read: ${err instanceof Error ? err.message : String(err)}`.slice(0, 500)); }
  const count: Record<MailOutcome, keyof MailVisit | null> = { bug: 'bugs', feature: 'features', reply: 'replies', unrouted: 'unrouted', ignored: 'ignored', error: 'errors', duplicate: null };
  for (const m of got.mails) {
    out.seen++;
    const k = count[await processMail(m.raw).catch((err) => { console.error('[mail] a message could not be read:', err); return 'error' as const; })];
    if (k && k !== 'error') (out[k] as number)++;
  }
  // The place is kept even when a message could not be filed: it is on record as an error, not fetched for ever.
  keep({ cursor: got.cursor, lastCheckedAt: now(), lastError: '' });
  return out;
}

// ── by hand ───────────────────────────────────────────────────────────────────────────────

const BY_HAND = ['unrouted', 'dismissed', 'error', 'ignored'];

/** File a message the subject did not place — a person says which project, and whether it is a bug or a feature. */
export async function routeByHand(id: number, projectId: string, kind: 'bug' | 'feature'): Promise<MailRecord> {
  const row = byId(id);
  if (!row || row.direction !== 'in') throw new MailError('message not found', 404);
  if (kind !== 'bug' && kind !== 'feature') throw new MailError('a message is filed as a bug or feature');
  const project = liveProjects().find((p) => p.id === projectId);
  if (!project) throw new MailError('project not found', 404);
  if (!BY_HAND.includes(row.outcome)) throw new MailError(`this message is already filed (${row.note || row.outcome})`, 409);
  const read = routeSubject(row.subject, [project], {});
  const title = ((read.ok ? read.title : read.title) || bareSubject(row.subject) || 'Message from the mailbox').slice(0, 200);
  if (kind === 'bug') await fileBug(row, project, title); else await fileFeature(row, project, title);
  return byId(id)!;
}

export function dismissMail(id: number): MailRecord {
  const row = byId(id);
  if (!row || row.direction !== 'in') throw new MailError('message not found', 404);
  if (!BY_HAND.includes(row.outcome)) throw new MailError(`this message is already filed (${row.note || row.outcome})`, 409);
  mark(id, { outcome: 'dismissed' });
  return byId(id)!;
}

// ── the loop ──────────────────────────────────────────────────────────────────────────────

let timer: ReturnType<typeof setTimeout> | null = null;
/** Visit the mailbox every `pollSeconds`, for as long as it is turned on. Settings are read at each turn. */
export function startMailIntake(): void {
  if (timer) return;
  const turn = () => {
    const s = getMailSettings();
    timer = setTimeout(() => {
      void (getMailSettings().enabled ? pollMailbox() : Promise.resolve(NOTHING()))
        .then((v) => { if (v.seen) console.log(`[mail] ${v.seen} new: ${v.bugs} bug(s), ${v.features} feature(s), ${v.replies} repl${v.replies === 1 ? 'y' : 'ies'}, ${v.unrouted} to route by hand`); })
        .catch((err) => console.error('[mail] visit failed:', err))
        .finally(turn);
    }, Math.max(30, s.pollSeconds) * 1000);
    timer.unref?.();
  };
  turn();
}
