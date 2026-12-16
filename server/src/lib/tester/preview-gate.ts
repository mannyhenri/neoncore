/**
 * THE GATE IN FRONT OF A PREVIEW. A preview is the client's app on a public address, so:
 *
 *   · only a TESTER LINK opens it. The link carries ?nc_key=<project key>; the gate checks it, sets a
 *     cookie bound to this preview and the current key (revoking the key locks everyone out), and
 *     redirects to the same page without the key. Anyone else gets a short "open it from your link".
 *   · every HTML page gets <meta name="neoncore-build|neoncore-feature"> and the Feedback button —
 *     the app's own code is not changed.
 *   · the Feedback button talks to NeonCore through THIS origin: /__neoncore/t/<key>/… is forwarded
 *     to NeonCore's /api/t/<key>/… (cookies and Authorization stripped, as the tunnel gateway does).
 *     Nothing else of NeonCore is reachable from a preview.
 *   · websockets (a dev server's hot reload) pass through once the cookie is there.
 */
import http from 'http';
import net from 'net';
import db from '../../db.js';
import { getTesterProject, testerByToken, type TesterProject } from './store.js';
import { recordVisit, visitorCookie, visitorOf } from './presence.js';
import { getPreview, gateToken, gateTokenOk, type Preview } from './previews.js';

let serverPort = Number(process.env.PORT) || 4040;
export function setPreviewServerPort(port: number): void { serverPort = port; }

export const TESTER_PREFIX = '/__neoncore/t/';
const cookieName = (p: Preview) => `nc_preview_${p.id.slice(0, 8)}`;
/** Which tester this browser is (lib/tester/presence.ts) — set when they come in by their own link. */
const visitorName = (p: Preview) => `nc_visitor_${p.id.slice(0, 8)}`;

function cookiesOf(req: http.IncomingMessage): Map<string, string> {
  const m = new Map<string, string>();
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) m.set(part.slice(0, i).trim(), decodeURIComponent(part.slice(i + 1).trim()));
  }
  return m;
}

/** The request's Cookie header without the gate's own cookies (the app never sees them). */
function withoutGateCookie(req: http.IncomingMessage, p: Preview): string {
  return String(req.headers.cookie ?? '').split(';').map((s) => s.trim())
    .filter((s) => s && !s.startsWith(`${cookieName(p)}=`) && !s.startsWith(`${visitorName(p)}=`)).join('; ');
}

const isHttps = (req: http.IncomingMessage) => String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() === 'https';

function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** What goes into every HTML page. */
export function injection(p: Preview, project: TesterProject): string {
  return `<meta name="neoncore-build" content="${escapeAttr(p.commitSha.slice(0, 12))}">`
    + `<meta name="neoncore-feature" content="${escapeAttr(p.featureName)}">`
    + `<script src="${TESTER_PREFIX}${encodeURIComponent(project.key)}/feedback.js" defer></script>`;
}

/** Put the injection right after <head …>, else after <html …>, else first. */
export function injectHtml(html: string, add: string): string {
  const head = /<head\b[^>]*>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + add + html.slice(head.index + head[0].length);
  const root = /<html\b[^>]*>/i.exec(html);
  if (root) return html.slice(0, root.index + root[0].length) + add + html.slice(root.index + root[0].length);
  return add + html;
}

const LOCKED = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Preview</title><body style="font:16px system-ui;max-width:32rem;margin:15vh auto;padding:0 16px;color:#222">
<h1 style="font-size:1.3rem">This preview opens from your tester link</h1>
<p>Open the link you were sent (or your tester page) and choose “try it”.</p></body>`;

/** Forward /__neoncore/t/<key>/… to NeonCore's tester routes, as the tunnel gateway does. */
function toNeonCore(req: http.IncomingMessage, res: http.ServerResponse, project: TesterProject, url: string): void {
  const rest = url.slice(TESTER_PREFIX.length);
  const [key] = rest.split(/[/?]/);
  let k = '';
  try { k = decodeURIComponent(key); } catch { /* bad escape */ }
  const dotted = rest.split('?')[0].split('/').some((seg) => { try { return ['.', '..'].includes(decodeURIComponent(seg)); } catch { return true; } });
  if (k !== project.key || dotted) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
  const headers = { ...req.headers };
  delete headers.authorization; delete headers.cookie; delete headers['proxy-authorization'];
  headers['x-forwarded-host'] = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '');
  headers['x-forwarded-proto'] = String(req.headers['x-forwarded-proto'] ?? 'http');
  headers['x-neoncore-gateway'] = '1';
  headers.host = `127.0.0.1:${serverPort}`;
  const up = http.request({ hostname: '127.0.0.1', port: serverPort, path: `/api/t/${rest}`, method: req.method, headers }, (r) => {
    res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res);
  });
  up.on('error', () => { if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('NeonCore is not answering'); });
  req.pipe(up);
}

/** The gate for one preview. */
export function createGate(previewId: string): http.Server {
  const server = http.createServer((req, res) => {
    const p = getPreview(previewId);
    const project = p ? getTesterProject(p.projectId) : null;
    if (!p || !project || project.revokedAt || p.status === 'stopped') { res.writeHead(410, { 'Content-Type': 'text/plain' }); res.end('This preview has ended.'); return; }
    const url = new URL(req.url || '/', 'http://preview.local');

    // On the raw path, before any dot-resolving: toNeonCore refuses '..' itself.
    if ((req.url || '').startsWith(TESTER_PREFIX) || url.pathname.startsWith(TESTER_PREFIX)) { toNeonCore(req, res, project, (req.url || '').startsWith(TESTER_PREFIX) ? req.url! : url.pathname + url.search); return; }

    // Coming in through a tester link: check the key, set the cookie, drop the key from the address.
    const linkKey = url.searchParams.get('nc_key');
    if (linkKey !== null) {
      if (linkKey !== project.key) { res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(LOCKED); return; }
      url.searchParams.delete('nc_key');
      const attrs = `; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 86400}${isHttps(req) ? '; Secure' : ''}`;
      const cookies = [`${cookieName(p)}=${gateToken(p.id, project.key)}${attrs}`];
      // Their own link names them: the owner's screen shows who is in the preview.
      const tester = testerByToken(p.projectId, url.searchParams.get('nc_tester') ?? '');
      if (tester) { cookies.push(`${visitorName(p)}=${visitorCookie(p.id, project.key, tester.id)}${attrs}`); recordVisit(p.id, tester.id); }
      res.writeHead(302, { Location: url.pathname + url.search + url.hash, 'Set-Cookie': cookies, 'Cache-Control': 'no-store' });
      res.end(); return;
    }
    const jar = cookiesOf(req);
    if (!gateTokenOk(p.id, project, jar.get(cookieName(p)) ?? '')) {
      res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(LOCKED); return;
    }
    const visitor = visitorOf(p.id, project.key, jar.get(visitorName(p)) ?? '');
    if (visitor) recordVisit(p.id, visitor);

    // Through to the app. Ask for plain bytes so HTML can be changed on the way back.
    const headers: http.OutgoingHttpHeaders = { ...req.headers, host: `127.0.0.1:${p.port}`, 'accept-encoding': 'identity' };
    const cookie = withoutGateCookie(req, p);
    if (cookie) headers.cookie = cookie; else delete headers.cookie;
    const up = http.request({ hostname: '127.0.0.1', port: p.port, path: req.url, method: req.method, headers }, (r) => {
      const type = String(r.headers['content-type'] ?? '');
      const out = { ...r.headers, 'x-robots-tag': 'noindex' };
      if (!/text\/html/i.test(type) || req.method === 'HEAD' || (r.headers['content-encoding'] && r.headers['content-encoding'] !== 'identity')) {
        res.writeHead(r.statusCode ?? 502, out); r.pipe(res); return;
      }
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => {
        const html = injectHtml(Buffer.concat(chunks).toString('utf8'), injection(p, project));
        delete out['content-length']; delete out['transfer-encoding'];
        // A strict CSP of the app's own may block the button's script; it is same-origin, so 'self' allows it.
        res.writeHead(r.statusCode ?? 200, { ...out, 'content-length': Buffer.byteLength(html) });
        res.end(html);
      });
    });
    up.on('error', () => { if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('The preview app is not answering — it may be restarting.'); });
    req.pipe(up);
  });

  // Websockets (hot reload, live data): only with the cookie.
  server.on('upgrade', (req, socket: net.Socket, head) => {
    const p = getPreview(previewId);
    const project = p ? getTesterProject(p.projectId) : null;
    if (!p || !project || !gateTokenOk(p.id, project, cookiesOf(req).get(cookieName(p)) ?? '')) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    const up = net.connect(p.port, '127.0.0.1', () => {
      const cookie = withoutGateCookie(req, p);
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (const [k, v] of Object.entries(req.headers)) {
        if (k === 'cookie') { if (cookie) lines.push(`cookie: ${cookie}`); continue; }
        if (k === 'host') { lines.push(`host: 127.0.0.1:${p.port}`); continue; }
        for (const one of Array.isArray(v) ? v : [v]) if (one !== undefined) lines.push(`${k}: ${one}`);
      }
      up.write(lines.join('\r\n') + '\r\n\r\n');
      if (head?.length) up.write(head);
      up.pipe(socket); socket.pipe(up);
    });
    up.on('error', () => socket.destroy());
    socket.on('error', () => up.destroy());
  });
  return server;
}

// ── the preview router (named tunnel with a preview domain): <slug>.<domain> → that preview's gate ──

let router: http.Server | null = null;
let routerPort = 0;

function gatePortFor(host: string, domain: string): number {
  const h = host.toLowerCase().split(':')[0];
  if (!h.endsWith(`.${domain}`)) return 0;
  const slug = h.slice(0, -(domain.length + 1));
  if (!/^[a-z0-9-]+$/.test(slug)) return 0;
  const r = db.prepare(`SELECT gateway_port FROM tester_previews WHERE slug = ? AND status = 'live' ORDER BY created_at DESC LIMIT 1`).get(slug) as { gateway_port: number } | undefined;
  return r?.gateway_port ?? 0;
}

export async function startPreviewRouter(port: number, domain: string): Promise<number> {
  if (router) return routerPort;
  const s = http.createServer((req, res) => {
    const to = gatePortFor(String(req.headers.host ?? ''), domain);
    if (!to) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('No such preview'); return; }
    const up = http.request({ hostname: '127.0.0.1', port: to, path: req.url, method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); });
    up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(up);
  });
  s.on('upgrade', (req, socket: net.Socket, head) => {
    const to = gatePortFor(String(req.headers.host ?? ''), domain);
    if (!to) { socket.end('HTTP/1.1 404 Not Found\r\n\r\n'); return; }
    const up = net.connect(to, '127.0.0.1', () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (const [k, v] of Object.entries(req.headers)) for (const one of Array.isArray(v) ? v : [v]) if (one !== undefined) lines.push(`${k}: ${one}`);
      up.write(lines.join('\r\n') + '\r\n\r\n'); if (head?.length) up.write(head);
      up.pipe(socket); socket.pipe(up);
    });
    up.on('error', () => socket.destroy()); socket.on('error', () => up.destroy());
  });
  await new Promise<void>((resolve, reject) => { s.once('error', reject); s.listen(port, '127.0.0.1', () => resolve()); });
  router = s; routerPort = port;
  return port;
}

export function stopPreviewRouter(): void { router?.close(); router = null; routerPort = 0; }
