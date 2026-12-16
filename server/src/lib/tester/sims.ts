/**
 * STAGE 3B — PHONES IN THE BROWSER. A tester opens "Try it on iPhone / Android" on their page: the
 * HUB boots a simulator (iPhone, `xcrun simctl`) or a headless emulator (Android, `emulator` + `adb`),
 * installs the newest tester build, launches it, and the tester's browser shows its screen and sends
 * taps, swipes, typing and Home/Back. Free: it runs on the hub Mac, nothing is hosted.
 *
 *   screen   a JPEG frame on request (simctl io screenshot / the emulator's own screenshot, resized
 *            with sips) — about 2–3 frames a second, enough to test flows; not a game stream
 *   input    Android: adb shell input · iPhone: AXe (`brew install cameroncooke/axe/axe`) or Meta's
 *            idb — simctl itself cannot tap; without either the iPhone is view-only and says so
 *   limits   at most builds.sims.maxSessions devices at once; a session ends after 10 min without a
 *            frame or input, or after 60 min; the hub restarting ends them all and deletes the devices
 *   feedback the session page has the Feedback panel: the note goes in with the device's screen, the
 *            build and the feature, through the same intake as the in-app button (→ group → plan)
 */
import { execFile, spawn, type ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import db from '../../db.js';
import { TesterError, nowIso, getTesterProject, createFeedback, type Feedback } from './store.js';
import { getRelease, simulatable, simFileOf } from './releases.js';
import type { BuildSettings } from './build-settings.js';
import { getPreview, type Preview } from './previews.js';

const pexec = promisify(execFile);

export type SimPlatform = 'ios' | 'android';
export type SimInput =
  | { type: 'tap'; x: number; y: number }
  | { type: 'swipe'; x: number; y: number; x2: number; y2: number }
  | { type: 'text'; text: string }
  | { type: 'key'; key: 'home' | 'back' | 'enter' | 'delete' };
export interface SimDevice { device: string; name: string; width: number; height: number; scale: number; port: number }
export interface SimTools { ios: { ok: boolean; input: 'axe' | 'idb' | ''; why: string }; android: { ok: boolean; avds: string[]; why: string } }

export interface SimDriver {
  tools(): Promise<SimTools>;
  /** Boot a fresh phone and open the app: install + launch `appPath`, or open `url` in the phone's browser. */
  start(platform: SimPlatform, o: { sessionId: string; appPath: string; url?: string; settings: BuildSettings; port: number }, log: (s: string) => void): Promise<SimDevice>;
  /** A JPEG of the screen, `width` pixels wide. */
  frame(platform: SimPlatform, d: SimDevice, width: number): Promise<Buffer>;
  input(platform: SimPlatform, d: SimDevice, ev: SimInput): Promise<void>;
  stop(platform: SimPlatform, d: SimDevice): Promise<void>;
  /** Devices a crashed hub left behind. */
  cleanupOrphans(ports: number[]): Promise<void>;
}

// ── the real devices ────────────────────────────────────────────────────────────────────

const sdkRoot = () => process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || path.join(os.homedir(), 'Library', 'Android', 'sdk');
const ADB = () => path.join(sdkRoot(), 'platform-tools', 'adb');
const EMULATOR = () => path.join(sdkRoot(), 'emulator', 'emulator');
const which = async (bin: string) => { try { return (await pexec('/usr/bin/which', [bin])).stdout.trim(); } catch { return ''; } };
const tmpFile = (ext: string) => path.join(os.tmpdir(), `nc-sim-${randomUUID()}.${ext}`);
const SIM_PREFIX = 'nc-sim-';

/** Resize any image to a JPEG `width` wide (sips ships with macOS). */
async function toJpeg(src: string, width: number): Promise<Buffer> {
  const out = tmpFile('jpg');
  try {
    await pexec('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '65', '--resampleWidth', String(width), src, '--out', out], { timeout: 10_000 });
    return fs.readFileSync(out);
  } finally { fs.rmSync(out, { force: true }); fs.rmSync(src, { force: true }); }
}

async function simctl(args: string[], timeout = 60_000): Promise<string> {
  return (await pexec('xcrun', ['simctl', ...args], { timeout, maxBuffer: 32 * 1024 * 1024 })).stdout.trim();
}
async function adb(serial: string, args: string[], timeout = 60_000): Promise<string> {
  return (await pexec(ADB(), ['-s', serial, ...args], { timeout, maxBuffer: 32 * 1024 * 1024 })).stdout.trim();
}

/** Android `input text` wants spaces as %s and shell characters escaped. */
export function adbText(text: string): string {
  return text.slice(0, 500).replace(/[^\w.,@:/-]/g, (c) => c === ' ' ? '%s' : `\\${c}`);
}

const emulators = new Map<string, ChildProcess>();

const realDriver: SimDriver = {
  async tools() {
    let iosOk = false; let iosWhy = '';
    try { await simctl(['list', 'runtimes'], 20_000); iosOk = true; } catch { iosWhy = 'Xcode (with an iOS simulator runtime) is not installed on the hub'; }
    const axe = await which('axe'); const idb = axe ? '' : await which('idb');
    const input = axe ? 'axe' as const : idb ? 'idb' as const : '';
    if (iosOk && !input) iosWhy = 'view-only: install AXe (brew install cameroncooke/axe/axe) or idb on the hub so testers can tap and type';
    let avds: string[] = []; let andWhy = '';
    if (!fs.existsSync(ADB()) || !fs.existsSync(EMULATOR())) andWhy = `the Android SDK (adb + emulator) is not at ${sdkRoot()} — set ANDROID_HOME`;
    else { try { avds = (await pexec(EMULATOR(), ['-list-avds'], { timeout: 20_000 })).stdout.split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('INFO')); } catch { andWhy = 'the Android emulator did not answer'; } }
    if (!andWhy && !avds.length) andWhy = 'no Android Virtual Device — make one in Android Studio → Device Manager';
    return { ios: { ok: iosOk, input, why: iosWhy }, android: { ok: !andWhy, avds, why: andWhy } };
  },

  async start(platform, o, log) {
    if (platform === 'ios') {
      const wanted = o.settings.sims.iosDevice;
      const types = JSON.parse(await simctl(['list', 'devicetypes', '-j'])) as { devicetypes: { name: string; identifier: string; bundlePath: string }[] };
      const type = types.devicetypes.find((t) => t.name === wanted);
      if (!type) throw new TesterError(`no simulator called "${wanted}" on the hub (xcrun simctl list devicetypes)`);
      const runtimes = (JSON.parse(await simctl(['list', 'runtimes', '-j'])) as { runtimes: { identifier: string; version: string; isAvailable: boolean; platform?: string; name: string; supportedDeviceTypes?: { identifier: string }[] }[] }).runtimes
        .filter((r) => r.isAvailable && (r.platform === 'iOS' || r.name.startsWith('iOS')) && (!r.supportedDeviceTypes || r.supportedDeviceTypes.some((d) => d.identifier === type.identifier)));
      const runtime = runtimes.sort((a, b) => a.version.localeCompare(b.version, undefined, { numeric: true })).pop();
      if (!runtime) throw new TesterError(`no installed iOS runtime runs a ${wanted} (Xcode → Settings → Components)`);
      const profile = JSON.parse((await pexec('plutil', ['-convert', 'json', '-o', '-', path.join(type.bundlePath, 'Contents', 'Resources', 'profile.plist')])).stdout) as Record<string, number>;
      log(`creating ${wanted} (${runtime.name})\n`);
      const udid = await simctl(['create', `${SIM_PREFIX}${o.sessionId.slice(0, 8)}`, type.identifier, runtime.identifier]);
      const dev: SimDevice = { device: udid, name: `${wanted} · ${runtime.name}`, width: profile.mainScreenWidth, height: profile.mainScreenHeight, scale: profile.mainScreenScale || 1, port: 0 };
      try {
        await simctl(['boot', udid]);
        await simctl(['bootstatus', udid, '-b'], 240_000);
        if (o.url) {
          log('booted; opening the preview in Safari\n');
          await simctl(['openurl', udid, o.url], 60_000);
          return dev;
        }
        log('booted; installing the build\n');
        await simctl(['install', udid, o.appPath], 180_000);
        const bundleId = (await pexec('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', path.join(o.appPath, 'Info.plist')])).stdout.trim();
        await simctl(['launch', udid, bundleId]);
        return dev;
      } catch (err) { await this.stop('ios', dev).catch(() => {}); throw err; }
    }
    const avd = o.settings.sims.androidAvd;
    if (!avd) throw new TesterError('choose the Android Virtual Device to run (Testers → Builds → Simulators)');
    const serial = `emulator-${o.port}`;
    log(`starting ${avd} on ${serial}\n`);
    const child = spawn(EMULATOR(), ['-avd', avd, '-read-only', '-no-window', '-no-audio', '-no-boot-anim', '-no-snapshot-save', '-port', String(o.port)], { detached: true, stdio: 'ignore' });
    child.unref();
    emulators.set(serial, child);
    const dev: SimDevice = { device: serial, name: avd, width: 0, height: 0, scale: 1, port: o.port };
    try {
      await adb(serial, ['wait-for-device'], 180_000);
      const until = Date.now() + 240_000;
      while ((await adb(serial, ['shell', 'getprop', 'sys.boot_completed']).catch(() => '')) !== '1') {
        if (child.exitCode !== null) throw new TesterError(`the emulator exited (code ${child.exitCode}) while starting`);
        if (Date.now() > until) throw new TesterError('the emulator did not finish starting within 4 minutes');
        await new Promise((r) => setTimeout(r, 2000));
      }
      const size = await adb(serial, ['shell', 'wm', 'size']);
      const m = /Override size:\s*(\d+)x(\d+)/.exec(size) ?? /Physical size:\s*(\d+)x(\d+)/.exec(size);
      if (!m) throw new TesterError(`could not read the emulator's screen size (${size})`);
      dev.width = Number(m[1]); dev.height = Number(m[2]);
      dev.name = `${avd} · Android ${await adb(serial, ['shell', 'getprop', 'ro.build.version.release']).catch(() => '?')}`;
      const url = o.url;
      if (url) {
        log('booted; opening the preview in Chrome\n');
        // A fresh emulator's Chrome shows its welcome screens first; the debug command line skips them.
        await adb(serial, ['shell', `echo "_ --disable-fre --no-default-browser-check --no-first-run" > /data/local/tmp/chrome-command-line`]).catch(() => '');
        await adb(serial, ['shell', 'am', 'set-debug-app', '--persistent', 'com.android.chrome']).catch(() => '');
        const open = () => adb(serial, ['shell', 'am', 'start', '-n', 'com.android.chrome/com.google.android.apps.chrome.Main', '-a', 'android.intent.action.VIEW', '-d', `'${url.replace(/'/g, '')}'`], 30_000);
        // Chrome's very first start opens an empty tab and drops the address it was given. So: give it
        // the address, and until its address bar shows it, give it again (restarting Chrome once).
        const host = new URL(url).host;
        const shown = async () => {
          const xml = await adb(serial, ['shell', 'uiautomator dump /sdcard/nc-ui.xml >/dev/null 2>&1; cat /sdcard/nc-ui.xml'], 20_000).catch(() => '');
          return new RegExp(`resource-id="com\\.android\\.chrome:id/url_bar"[^>]*`).exec(xml)?.[0].includes(host)
            || new RegExp(`text="[^"]*${host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^"]*"[^>]*resource-id="com\\.android\\.chrome:id/url_bar"`).test(xml);
        };
        await open();
        for (let i = 0; i < 4; i++) {
          await new Promise((r) => setTimeout(r, 4000));
          if (await shown()) break;
          if (i === 1) await adb(serial, ['shell', 'am', 'force-stop', 'com.android.chrome']).catch(() => '');
          await open();
        }
        return dev;
      }
      log('booted; installing the build\n');
      await adb(serial, ['install', '-r', '-g', o.appPath], 300_000);
      let pkg = o.settings.android.packageId;
      if (!pkg) {
        const tools = path.join(sdkRoot(), 'build-tools');
        const aapt = fs.existsSync(tools) ? fs.readdirSync(tools).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map((v) => path.join(tools, v, 'aapt')).filter((p) => fs.existsSync(p)).pop() : '';
        if (aapt) pkg = /package: name='([^']+)'/.exec((await pexec(aapt, ['dump', 'badging', o.appPath], { maxBuffer: 16 * 1024 * 1024 })).stdout)?.[1] ?? '';
      }
      if (!pkg) throw new TesterError('set the Android package id (Testers → Builds → Android) so the app can be launched');
      await adb(serial, ['shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1']);
      return dev;
    } catch (err) { await this.stop('android', dev).catch(() => {}); throw err; }
  },

  async frame(platform, d, width) {
    if (platform === 'ios') {
      const f = tmpFile('jpg');
      await simctl(['io', d.device, 'screenshot', '--type=jpeg', f], 15_000);
      return toJpeg(f, width);
    }
    const f = tmpFile('png');
    // The emulator saves its own display on the Mac (~0.2 s); `screencap` inside the phone takes
    // 1–2 s on an Intel Mac, so it is only the fallback.
    try {
      await adb(d.device, ['emu', 'screenrecord', 'screenshot', f], 15_000);
      if (fs.existsSync(f) && fs.statSync(f).size > 0) return toJpeg(f, width);
    } catch { /* an older emulator: fall back */ }
    const png = (await pexec(ADB(), ['-s', d.device, 'exec-out', 'screencap', '-p'], { encoding: 'buffer', timeout: 15_000, maxBuffer: 64 * 1024 * 1024 })).stdout as unknown as Buffer;
    fs.writeFileSync(f, png);
    return toJpeg(f, width);
  },

  async input(platform, d, ev) {
    if (platform === 'android') {
      const px = (v: number, of: number) => String(Math.round(Math.min(1, Math.max(0, v)) * of));
      const keys = { home: '3', back: '4', enter: '66', delete: '67' } as const;
      const args = ev.type === 'tap' ? ['tap', px(ev.x, d.width), px(ev.y, d.height)]
        : ev.type === 'swipe' ? ['swipe', px(ev.x, d.width), px(ev.y, d.height), px(ev.x2, d.width), px(ev.y2, d.height), '300']
          : ev.type === 'text' ? ['text', adbText(ev.text)]
            : ['keyevent', keys[ev.key]];
      await adb(d.device, ['shell', 'input', ...args], 15_000);
      return;
    }
    const tool = (await which('axe')) ? 'axe' : (await which('idb')) ? 'idb' : '';
    if (!tool) throw new TesterError('this iPhone is view-only: the hub needs AXe or idb to tap and type', 409);
    const pt = (v: number, of: number) => String(Math.round(Math.min(1, Math.max(0, v)) * of / d.scale));
    const hid = { enter: '40', delete: '42' } as const;
    let args: string[];
    if (tool === 'axe') {
      args = ev.type === 'tap' ? ['tap', '-x', pt(ev.x, d.width), '-y', pt(ev.y, d.height)]
        : ev.type === 'swipe' ? ['swipe', '--start-x', pt(ev.x, d.width), '--start-y', pt(ev.y, d.height), '--end-x', pt(ev.x2, d.width), '--end-y', pt(ev.y2, d.height)]
          : ev.type === 'text' ? ['type', ev.text.slice(0, 500)]
            : ev.key === 'home' ? ['button', 'home'] : ev.key === 'back' ? [] : ['key', hid[ev.key]];
    } else {
      args = ev.type === 'tap' ? ['ui', 'tap', pt(ev.x, d.width), pt(ev.y, d.height)]
        : ev.type === 'swipe' ? ['ui', 'swipe', pt(ev.x, d.width), pt(ev.y, d.height), pt(ev.x2, d.width), pt(ev.y2, d.height)]
          : ev.type === 'text' ? ['ui', 'text', ev.text.slice(0, 500)]
            : ev.key === 'home' ? ['ui', 'button', 'HOME'] : ev.key === 'back' ? [] : ['ui', 'key', hid[ev.key]];
    }
    if (!args.length) return;   // iPhones have no Back key
    await pexec(tool, [...args, '--udid', d.device], { timeout: 15_000 });
  },

  async stop(platform, d) {
    if (platform === 'ios') {
      await simctl(['shutdown', d.device], 60_000).catch(() => {});
      await simctl(['delete', d.device], 60_000).catch(() => {});
      return;
    }
    await adb(d.device, ['emu', 'kill'], 20_000).catch(() => {});
    const child = emulators.get(d.device);
    if (child?.pid && child.exitCode === null) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }
    emulators.delete(d.device);
  },

  async cleanupOrphans(ports) {
    try {
      const all = JSON.parse(await simctl(['list', 'devices', '-j'], 30_000)) as { devices: Record<string, { udid: string; name: string }[]> };
      for (const d of Object.values(all.devices).flat().filter((x) => x.name.startsWith(SIM_PREFIX))) {
        await simctl(['shutdown', d.udid]).catch(() => {});
        await simctl(['delete', d.udid]).catch(() => {});
      }
    } catch { /* no Xcode */ }
    if (fs.existsSync(ADB())) for (const p of ports) await adb(`emulator-${p}`, ['emu', 'kill'], 10_000).catch(() => {});
  },
};

/** The real devices — exported for the live check (scripts/check-phones.ts). */
export const realSimDriver = realDriver;
let driver: SimDriver = realDriver;
export function setSimDriverForTests(d: SimDriver | null): void { driver = d ?? realDriver; }
export function simTools(): Promise<SimTools> { return driver.tools(); }

// ── sessions ────────────────────────────────────────────────────────────────────────────

export type SimStatus = 'starting' | 'live' | 'ended' | 'failed';
export interface SimSession {
  id: string; projectId: string; testerId: string; releaseId: string; previewId: string; platform: SimPlatform;
  device: string; deviceName: string; port: number; width: number; height: number; scale: number;
  status: SimStatus; error: string; lastSeen: string; createdAt: string; endedAt: string | null;
}
export const SIM_IDLE_MS = 10 * 60_000;
export const SIM_MAX_MS = 60 * 60_000;
const HARD_CAP = 8;

function toSession(r: Record<string, unknown>): SimSession {
  return {
    id: String(r.id), projectId: String(r.project_id), testerId: String(r.tester_id), releaseId: String(r.release_id), previewId: String(r.preview_id ?? ''), platform: r.platform === 'ios' ? 'ios' : 'android',
    device: String(r.device ?? ''), deviceName: String(r.device_name ?? ''), port: Number(r.port) || 0, width: Number(r.width) || 0, height: Number(r.height) || 0,
    scale: Number(r.scale) || 1, status: String(r.status) as SimStatus, error: String(r.error ?? ''), lastSeen: String(r.last_seen),
    createdAt: String(r.created_at), endedAt: (r.ended_at as string | null) ?? null,
  };
}
export function getSession(id: string): SimSession | null {
  const r = db.prepare('SELECT * FROM tester_sim_sessions WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return r ? toSession(r) : null;
}
export function listSessions(projectId: string, opts: { open?: boolean } = {}): SimSession[] {
  return (db.prepare(`SELECT * FROM tester_sim_sessions WHERE project_id = ?${opts.open ? " AND status IN ('starting','live')" : ''} ORDER BY created_at DESC LIMIT 50`).all(projectId) as Record<string, unknown>[]).map(toSession);
}
function openSessions(): SimSession[] {
  return (db.prepare("SELECT * FROM tester_sim_sessions WHERE status IN ('starting','live')").all() as Record<string, unknown>[]).map(toSession);
}
function setSession(id: string, patch: Record<string, unknown>): SimSession {
  const cols = Object.keys(patch);
  if (cols.length) db.prepare(`UPDATE tester_sim_sessions SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...cols.map((c) => patch[c] as string | number | null), id);
  return getSession(id)!;
}
const deviceOf = (s: SimSession): SimDevice => ({ device: s.device, name: s.deviceName, width: s.width, height: s.height, scale: s.scale, port: s.port });

const boots = new Map<string, Promise<void>>();
export function sessionSettled(id: string): Promise<void> { return boots.get(id) ?? Promise.resolve(); }

function freeEmulatorPort(): number {
  const used = new Set(openSessions().filter((s) => s.platform === 'android').map((s) => s.port));
  for (let p = 5560; p <= 5680; p += 2) if (!used.has(p)) return p;
  throw new TesterError('no free emulator port', 503);
}

/** The phones a project offers for its web previews (each turned on under Testers → Builds & phones). */
export function previewPhones(projectId: string): SimPlatform[] {
  const p = getTesterProject(projectId);
  if (!p || p.revokedAt) return [];
  return ([['ios', p.builds.sims.ios], ['android', p.builds.sims.android]] as const).filter(([, on]) => on).map(([x]) => x);
}

/**
 * The preview's address as the PHONE reaches it: straight to its gate on this Mac (the iPhone
 * simulator shares the Mac's localhost; the Android emulator sees the Mac at 10.0.2.2), with the
 * project key and the tester's token, so the gate lets it in and in-app feedback names the tester.
 */
export function phoneUrl(pv: Preview, platform: SimPlatform, projectKey: string, testerToken: string, appPath = '/'): string {
  const u = new URL(appPath || '/', `http://${platform === 'android' ? '10.0.2.2' : '127.0.0.1'}:${pv.gatewayPort}`);
  u.searchParams.set('nc_key', projectKey);
  if (testerToken) u.searchParams.set('nc_tester', testerToken);
  return u.toString();
}

/**
 * A tester asks for a phone: with the newest native build, or — `previewId` — with a web preview
 * open in the phone's browser. Their open session on the same platform and the same build/preview is
 * reused; anything else they had open on that platform is ended. A new one boots in the background
 * (starting → live, or failed with why).
 */
export async function startSession(projectId: string, testerId: string, platform: SimPlatform, opts: { previewId?: string } = {}): Promise<SimSession> {
  const project = getTesterProject(projectId);
  if (!project || project.revokedAt) throw new TesterError('testing is not turned on for this app', 410);
  let what: { releaseId: string; previewId: string; appPath: string; url: string };
  if (opts.previewId) {
    const pv = getPreview(opts.previewId);
    if (!pv || pv.projectId !== projectId || pv.status !== 'live') throw new TesterError('that preview is not running any more', 404);
    if (!previewPhones(projectId).includes(platform)) throw new TesterError(`${platform === 'ios' ? 'iPhones are' : 'Android phones are'} not turned on for this app`, 404);
    const token = (db.prepare('SELECT token FROM testers WHERE id = ?').get(testerId) as { token?: string } | undefined)?.token ?? '';
    what = { releaseId: '', previewId: pv.id, appPath: '', url: phoneUrl(pv, platform, project.key, token, project.recipe.path) };
  } else {
    const offer = simulatable(project).find((x) => x.platform === platform);
    if (!offer) throw new TesterError(`there is no ${platform === 'ios' ? 'iPhone' : 'Android'} build to try yet`, 404);
    const appPath = simFileOf(offer.release, platform);
    if (!appPath) throw new TesterError('the build for this phone is missing on the hub', 404);
    what = { releaseId: offer.release.id, previewId: '', appPath, url: '' };
  }
  const mine = openSessions().find((s) => s.projectId === projectId && s.testerId === testerId && s.platform === platform);
  if (mine && mine.releaseId === what.releaseId && mine.previewId === what.previewId) return touch(mine.id);
  if (mine) await endSession(mine.id, what.previewId ? 'another preview replaced it' : 'a newer build replaced it');
  const tools = await driver.tools();
  if (platform === 'ios' && !tools.ios.ok) throw new TesterError(`the iPhone simulator is not available: ${tools.ios.why}`, 503);
  if (platform === 'android' && !tools.android.ok) throw new TesterError(`the Android emulator is not available: ${tools.android.why}`, 503);
  const open = openSessions();
  const cap = Math.min(HARD_CAP, project.builds.sims.maxSessions);
  if (open.filter((s) => s.projectId === projectId).length >= cap || open.length >= HARD_CAP) {
    throw new TesterError(`all ${cap} test phones are in use — try again in a few minutes`, 429);
  }
  // No Android Virtual Device chosen → the hub's first: the owner is asked only when there is a choice.
  const settings: BuildSettings = project.builds.sims.androidAvd ? project.builds : { ...project.builds, sims: { ...project.builds.sims, androidAvd: tools.android.avds[0] ?? '' } };
  const id = randomUUID(); const t = nowIso();
  const port = platform === 'android' ? freeEmulatorPort() : 0;
  db.prepare(`INSERT INTO tester_sim_sessions (id, project_id, tester_id, release_id, preview_id, platform, port, status, last_seen, created_at) VALUES (?,?,?,?,?,?,?, 'starting', ?, ?)`)
    .run(id, projectId, testerId, what.releaseId, what.previewId, platform, port, t, t);
  const job = driver.start(platform, { sessionId: id, appPath: what.appPath, url: what.url || undefined, settings, port }, () => {}).then(async (dev) => {
    const now = getSession(id);
    if (!now || now.status !== 'starting') { await driver.stop(platform, dev).catch(() => {}); return; }   // ended while it booted
    setSession(id, { device: dev.device, device_name: dev.name, width: dev.width, height: dev.height, scale: dev.scale, status: 'live', last_seen: nowIso() });
  }, (err) => {
    setSession(id, { status: 'failed', error: err instanceof Error ? err.message : String(err), ended_at: nowIso() });
  }).finally(() => boots.delete(id));
  boots.set(id, job);
  return getSession(id)!;
}

/** What a session is running, as the tester and their feedback name it. */
export function sessionBuild(s: SimSession): { version: string; feature: string; featureId: string; kind: 'build' | 'preview' } {
  if (s.previewId) {
    const pv = getPreview(s.previewId);
    return { version: pv?.commitSha.slice(0, 7) || 'preview', feature: pv?.featureName ?? '', featureId: pv?.featureGoalId ?? '', kind: 'preview' };
  }
  const rel = getRelease(s.releaseId);
  return { version: rel?.version ?? '', feature: rel?.featureName ?? '', featureId: rel?.featureGoalId ?? '', kind: 'build' };
}

function touch(id: string): SimSession { return setSession(id, { last_seen: nowIso() }); }

const frames = new Map<string, { at: number; width: number; jpeg: Promise<Buffer> }>();

/** The screen now. Frames asked for within 250 ms share one capture. */
export async function frameOf(id: string, width = 420): Promise<Buffer> {
  const s = getSession(id);
  if (!s || s.status !== 'live') throw new TesterError(s?.status === 'starting' ? 'still starting' : 'this phone is not running', s?.status === 'starting' ? 409 : 410);
  touch(id);
  const w = Math.min(1200, Math.max(160, Math.round(width)));
  const hit = frames.get(id);
  if (hit && hit.width === w && Date.now() - hit.at < 250) return hit.jpeg;
  const jpeg = driver.frame(s.platform, deviceOf(s), w);
  frames.set(id, { at: Date.now(), width: w, jpeg });
  jpeg.catch(() => frames.delete(id));
  return jpeg;
}

/** A tap, swipe, typed text or key. Coordinates are 0–1 across the screen. */
export async function sendInput(id: string, raw: unknown): Promise<void> {
  const s = getSession(id);
  if (!s || s.status !== 'live') throw new TesterError('this phone is not running', 410);
  const ev = parseInput(raw);
  touch(id);
  frames.delete(id);
  await driver.input(s.platform, deviceOf(s), ev);
}

export function parseInput(raw: unknown): SimInput {
  const b = (raw ?? {}) as Record<string, unknown>;
  const n = (v: unknown) => { const x = Number(v); if (!Number.isFinite(x) || x < 0 || x > 1) throw new TesterError('coordinates are 0 to 1'); return x; };
  if (b.type === 'tap') return { type: 'tap', x: n(b.x), y: n(b.y) };
  if (b.type === 'swipe') return { type: 'swipe', x: n(b.x), y: n(b.y), x2: n(b.x2), y2: n(b.y2) };
  if (b.type === 'text') { const t = String(b.text ?? ''); if (!t) throw new TesterError('nothing to type'); return { type: 'text', text: t.slice(0, 500) }; }
  if (b.type === 'key' && ['home', 'back', 'enter', 'delete'].includes(String(b.key))) return { type: 'key', key: b.key as 'home' };
  throw new TesterError('input is a tap, swipe, text or key');
}

export async function endSession(id: string, why = ''): Promise<SimSession | null> {
  const s = getSession(id);
  if (!s) return null;
  if (s.status === 'ended' || s.status === 'failed') return s;
  setSession(id, { status: 'ended', error: why, ended_at: nowIso() });
  frames.delete(id);
  if (s.device) await driver.stop(s.platform, deviceOf(s)).catch(() => {});
  return getSession(id);
}

/** Every minute: end sessions nobody is looking at, and any older than an hour. */
export async function sweepSims(now = Date.now()): Promise<number> {
  let n = 0;
  for (const s of openSessions()) {
    const idle = now - Date.parse(s.lastSeen);
    const age = now - Date.parse(s.createdAt);
    if (s.status === 'live' && idle > SIM_IDLE_MS) { await endSession(s.id, 'ended after 10 minutes without use'); n++; }
    else if (age > SIM_MAX_MS) { await endSession(s.id, 'ended after an hour — start a new one to keep testing'); n++; }
  }
  return n;
}

/** The hub (re)started: nothing it booted before is still ours. */
export async function cleanupSimsOnBoot(): Promise<void> {
  const open = openSessions();
  db.prepare("UPDATE tester_sim_sessions SET status = 'ended', error = 'the hub restarted', ended_at = ? WHERE status IN ('starting','live')").run(nowIso());
  await driver.cleanupOrphans(open.filter((s) => s.platform === 'android' && s.port).map((s) => s.port)).catch(() => {});
}

/**
 * Feedback from a phone session: the tester's note, with the phone's screen as the screenshot, the
 * build and the feature — the same intake as the in-app button, so it is grouped, tied to the
 * feature, and becomes a plan to approve.
 */
export async function simFeedback(id: string, testerId: string, note: unknown): Promise<Feedback> {
  const s = getSession(id);
  if (!s || s.testerId !== testerId) throw new TesterError('session not found', 404);
  const b = sessionBuild(s);
  let screenshot = '';
  if (s.status === 'live') {
    try { screenshot = `data:image/jpeg;base64,${(await driver.frame(s.platform, deviceOf(s), Math.min(900, s.scale > 1 ? Math.round(s.width / s.scale) * 2 : s.width))).toString('base64')}`; } catch { /* send without */ }
    touch(id);
  }
  return createFeedback(s.projectId, testerId, {
    note, screenshot: screenshot || undefined,
    url: b.kind === 'preview' ? `simulator://${s.platform}/preview/${b.version}` : `simulator://${s.platform}/${b.version}`,
    build: b.version,
    feature: b.featureId || b.feature,
    userAgent: `NeonCore ${s.platform === 'ios' ? 'iPhone simulator' : 'Android emulator'} · ${s.deviceName}`,
  });
}
