/**
 * THE MAILBOX ITSELF — reading it over IMAP, answering over SMTP, and turning a raw message into
 * the few things the intake needs (docs/plans/email-intake.md). Everything that touches the network
 * is behind `MailTransport`, so the intake is tested against a played mailbox.
 *
 * Where a visit starts: the first one files NOTHING — it only notes the newest message there, so an
 * inbox that already holds years of mail is not turned into bugs. Every later visit takes what
 * arrived after the last one, at most BATCH messages at a time.
 */
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import { simpleParser } from 'mailparser';

export interface MailLogin { address: string; password: string; imapHost: string; imapPort: number; smtpHost: string; smtpPort: number }
/** Where the last visit ended. `uidValidity` changes when the server renumbers the mailbox. */
export interface MailCursor { uidValidity: string; lastUid: number }
export interface RawMail { uid: number; raw: string | Buffer }
export interface OutgoingMail { to: string; subject: string; text: string; messageId: string; inReplyTo: string; references: string[] }

export interface MailTransport {
  fetch(login: MailLogin, cursor: MailCursor | null): Promise<{ cursor: MailCursor; mails: RawMail[] }>;
  send(login: MailLogin, mail: OutgoingMail): Promise<void>;
}

export interface MailFile { name: string; type: string; data: Buffer }
export interface ParsedMail {
  messageId: string; inReplyTo: string; references: string[];
  from: { name: string; address: string }; subject: string; text: string; date: string;
  /** '' a person · 'machine' (processed, never mailed back) · 'reply' (an automatic reply or a bounce: left alone). */
  auto: '' | 'machine' | 'reply';
  /** Carries NeonCore's own mark: a message NeonCore sent. */
  own: boolean;
  files: MailFile[];
}

/** The header every message NeonCore sends carries, so its own mail is never filed. */
export const OWN_MARK = 'X-NeonCore';
export const BATCH = 50;
const MAX_MESSAGE_BYTES = 30 * 1024 * 1024;
const TIMEOUT_MS = 30_000;

const ids = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : String(v ?? '').split(/\s+/)).map((s) => s.trim()).filter(Boolean);
const untagged = (html: string) => html.replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>|<\/p>|<\/div>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');

export async function parseMail(raw: string | Buffer): Promise<ParsedMail> {
  const p = await simpleParser(raw, { skipHtmlToText: false, skipTextToHtml: true, skipImageLinks: true });
  const header = (name: string): string => {
    const v = p.headers.get(name.toLowerCase());
    return typeof v === 'string' ? v : v === undefined ? '' : JSON.stringify(v);
  };
  const from = p.from?.value?.[0];
  const address = String(from?.address ?? '').trim().toLowerCase();
  const autoSubmitted = header('auto-submitted').toLowerCase();
  const bounce = /^(mailer-daemon|postmaster)@/.test(address) || /multipart\/report/i.test(header('content-type'));
  const machine = (!!autoSubmitted && !/^"?no\b/.test(autoSubmitted)) || /bulk|list|junk/i.test(header('precedence'))
    || !!header('list') || !!header('list-unsubscribe') || !!header('list-id') || !!header('x-autoreply') || !!header('x-autorespond')
    || /^(no-?reply|do-?not-?reply|noreply|notifications?|bounces?)([+.\-][^@]*)?@/.test(address);
  const text = (p.text ?? '').trim() || (typeof p.html === 'string' ? untagged(p.html).trim() : '');
  return {
    messageId: String(p.messageId ?? '').trim(),
    inReplyTo: String(p.inReplyTo ?? '').trim(),
    references: ids(p.references),
    from: { name: String(from?.name ?? '').trim(), address },
    subject: String(p.subject ?? '').replace(/\s+/g, ' ').trim(),
    text: text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n'),
    date: (p.date instanceof Date && !Number.isNaN(p.date.getTime()) ? p.date : new Date()).toISOString(),
    auto: bounce || /auto-replied/.test(autoSubmitted) ? 'reply' : machine ? 'machine' : '',
    own: !!header(OWN_MARK),
    files: (p.attachments ?? []).filter((a) => a.content?.length && !(a.related && a.contentDisposition !== 'attachment'))
      .map((a, i) => ({ name: String(a.filename ?? `attachment-${i + 1}`), type: String(a.contentType ?? 'application/octet-stream'), data: a.content })),
  };
}

/** Gmail / Google Workspace (or any IMAP + SMTP server) with an app password. */
export const realTransport: MailTransport = {
  async fetch(login, cursor) {
    const client = new ImapFlow({
      host: login.imapHost, port: login.imapPort, secure: true, auth: { user: login.address, pass: login.password },
      logger: false, socketTimeout: TIMEOUT_MS, greetingTimeout: TIMEOUT_MS, connectionTimeout: TIMEOUT_MS,
    });
    // A dropped connection is reported on the client as an event; with nobody listening it would take the server down.
    client.on('error', () => undefined);
    await client.connect();
    try {
      const lock = await client.getMailboxLock('INBOX');
      try {
        const box = client.mailbox;
        if (!box) throw new Error('the inbox could not be opened');
        const uidValidity = String(box.uidValidity);
        const newest = Math.max(0, Number(box.uidNext) - 1);
        if (!cursor || cursor.uidValidity !== uidValidity) return { cursor: { uidValidity, lastUid: newest }, mails: [] };
        const found = await client.search({ uid: `${cursor.lastUid + 1}:*` }, { uid: true });
        const uids = (found || []).filter((u) => u > cursor.lastUid).sort((a, b) => a - b).slice(0, BATCH);
        const mails: RawMail[] = [];
        for (const u of uids) {
          const msg = await client.fetchOne(String(u), { uid: true, source: { maxLength: MAX_MESSAGE_BYTES } }, { uid: true });
          if (msg && msg.source) mails.push({ uid: u, raw: msg.source });
        }
        if (uids.length) await client.messageFlagsAdd(uids.join(','), ['\\Seen'], { uid: true });
        return { cursor: { uidValidity, lastUid: uids.length ? uids[uids.length - 1] : cursor.lastUid }, mails };
      } finally { lock.release(); }
    } finally { await client.logout().catch(() => undefined); }
  },

  async send(login, mail) {
    const smtp = nodemailer.createTransport({
      host: login.smtpHost, port: login.smtpPort, secure: login.smtpPort === 465, auth: { user: login.address, pass: login.password },
      connectionTimeout: TIMEOUT_MS, greetingTimeout: TIMEOUT_MS, socketTimeout: TIMEOUT_MS,
    });
    try {
      await smtp.sendMail({
        from: { name: 'NeonCore', address: login.address }, to: mail.to, subject: mail.subject, text: mail.text,
        messageId: mail.messageId, inReplyTo: mail.inReplyTo || undefined, references: mail.references.length ? mail.references : undefined,
        // Marked as automatic, so no out-of-office answers it; and as NeonCore's, so it is never filed.
        headers: { 'Auto-Submitted': 'auto-replied', 'X-Auto-Response-Suppress': 'All', [OWN_MARK]: '1' },
      });
    } finally { smtp.close(); }
  },
};
