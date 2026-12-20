/**
 * The email intake's API (docs/plans/email-intake.md). Its own small client, like lib/triageApi.ts,
 * and through the same deny-by-default transport in demo mode.
 */
import { isDemoEnabled, createDemoFetch } from './demoMode';

export interface MailSettings {
  enabled: boolean; address: string;
  /** The NAME of the environment variable holding the mailbox's password — never the password. */
  passwordEnv: string;
  imapHost: string; imapPort: number; smtpHost: string; smtpPort: number;
  pollSeconds: number; aliases: Record<string, string>; replies: boolean;
}
export interface MailStatus { passwordSet: boolean; connected: boolean; lastCheckedAt: string; lastError: string; sourceId: string; waiting: number }
export interface MailMessage {
  id: number; from: string; fromName: string; subject: string; text: string; outcome: string; note: string;
  projectId: string; issueId: string; issueKey: string; goalId: string; files: { name: string; type: string; size: number }[]; receivedAt: string;
}
export interface MailOverview { settings: MailSettings; status: MailStatus; projects: { id: string; name: string }[]; waiting: MailMessage[]; recent: MailMessage[] }
export interface MailVisit { seen: number; bugs: number; features: number; replies: number; unrouted: number; ignored: number; errors: number; error: string }

const BASE = '/api/mail';
const transport: typeof fetch = isDemoEnabled() ? createDemoFetch(fetch) : (...args) => fetch(...args);

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await transport(`${BASE}${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } });
  if (!res.ok) {
    let why = `${res.status}`;
    try { const body = await res.json() as { error?: string }; if (body?.error) why = body.error; } catch { /* not JSON */ }
    throw new Error(why);
  }
  return res.json() as Promise<T>;
}

const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
/** A field the server leaves out becomes its empty value, so the tab renders what it has. */
function overview(raw: Partial<MailOverview> | null | undefined): MailOverview {
  const s = (raw?.settings ?? {}) as Partial<MailSettings>;
  const st = (raw?.status ?? {}) as Partial<MailStatus>;
  return {
    settings: {
      enabled: s.enabled === true, address: s.address ?? '', passwordEnv: s.passwordEnv ?? 'MAIL_INTAKE_PASSWORD',
      imapHost: s.imapHost ?? 'imap.gmail.com', imapPort: Number(s.imapPort) || 993, smtpHost: s.smtpHost ?? 'smtp.gmail.com', smtpPort: Number(s.smtpPort) || 465,
      pollSeconds: Number(s.pollSeconds) || 60, aliases: s.aliases && typeof s.aliases === 'object' ? s.aliases : {}, replies: s.replies !== false,
    },
    status: { passwordSet: st.passwordSet === true, connected: st.connected === true, lastCheckedAt: st.lastCheckedAt ?? '', lastError: st.lastError ?? '', sourceId: st.sourceId ?? '', waiting: Number(st.waiting) || 0 },
    projects: arr(raw?.projects), waiting: arr(raw?.waiting), recent: arr(raw?.recent),
  };
}
const post = (body?: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body ?? {}) });

export const mailApi = {
  get: async () => overview(await request<MailOverview>('')),
  save: async (settings: Partial<MailSettings>) => overview(await request<MailOverview>('', { method: 'PUT', body: JSON.stringify(settings) })),
  check: () => request<MailVisit>('/check', post()),
  route: (id: number, projectId: string, kind: 'bug' | 'feature') => request<MailMessage>(`/messages/${id}/route`, post({ projectId, kind })),
  dismiss: (id: number) => request<MailMessage>(`/messages/${id}/dismiss`, post()),
};
export type MailApi = typeof mailApi;
