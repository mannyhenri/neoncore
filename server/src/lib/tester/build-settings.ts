/**
 * What the HUB builds for testers, per project (tester_projects.build_settings, JSON). Nothing here is
 * a secret: signing keys, certificates and the App Store Connect key stay in files and the keychain on
 * the hub — these settings only NAME them (a path, an identity, a key id).
 *
 *   desktop   Tauri: macOS (Apple silicon, or universal), and Windows cross-compiled (optional)
 *   android   the owner's command → an .apk testers download (and the emulator runs)
 *   ios       the owner's command → an .ipa uploaded to TestFlight
 *   sims      the owner's command → a simulator .app; iPhone simulators / Android emulators that
 *             testers use from their browser
 */
import { TesterError } from './store.js';   // used only inside functions: the import cycle with store.ts is safe

export interface BuildSettings {
  /** Tester builds are <baseVersion>-tester.<n>. '' = the app's own version (lib/tester/build-detect.ts). */
  baseVersion: string;
  desktop: {
    enabled: boolean;
    /** The folder holding src-tauri ('' = found in the checkout). */
    appDir: string;
    /** 'apple-silicon' builds for M-series Macs only; 'universal' runs on Intel too. '' = no Mac build. */
    mac: '' | 'apple-silicon' | 'universal';
    /** Cross-compile a Windows installer on this Mac (Tauri: experimental; needs cargo-xwin, nsis, llvm). */
    windows: boolean;
    /** Path ON THE HUB to the Tauri updater private key (npx tauri signer generate). Its password: env TAURI_SIGNING_PRIVATE_KEY_PASSWORD. */
    signingKeyPath: string;
    /** The matching public key (its text). */
    updaterPubkey: string;
    /** Developer ID Application identity in this Mac's keychain, e.g. "Developer ID Application: Ann (TEAMID)". '' = this Mac's one Developer ID, else ad-hoc. */
    appleIdentity: string;
  };
  android: {
    enabled: boolean;
    /** Builds the app; must leave an .apk in $NEONCORE_OUT. $NEONCORE_VERSION / $NEONCORE_BUILD_NUMBER are set. */
    command: string;
    dir: string;
    /** e.g. com.acme.app — to launch it in the emulator ('' = read from the .apk). */
    packageId: string;
  };
  ios: {
    enabled: boolean;
    /** Builds and exports a signed .ipa into $NEONCORE_OUT. */
    command: string;
    dir: string;
    /** App Store Connect API key: its id and issuer. The .p8 lives in ~/.appstoreconnect/private_keys on the hub. */
    apiKeyId: string;
    apiIssuer: string;
    /** The public TestFlight link testers join with (https://testflight.apple.com/join/…). */
    testflightLink: string;
  };
  sims: {
    ios: boolean;
    /** Builds the app FOR THE SIMULATOR; must leave the .app in $NEONCORE_OUT. */
    iosCommand: string;
    iosDir: string;
    /** Simulator device type, e.g. "iPhone 16 Pro". */
    iosDevice: string;
    /** Runs the android .apk in an emulator. */
    android: boolean;
    /** The Android Virtual Device to start (emulator -list-avds). '' = the hub's first. */
    androidAvd: string;
    /** At most this many devices running at once on the hub. */
    maxSessions: number;
  };
}

export const DEFAULT_BUILD_SETTINGS: BuildSettings = {
  baseVersion: '',
  desktop: { enabled: false, appDir: '', mac: 'universal', windows: false, signingKeyPath: '', updaterPubkey: '', appleIdentity: '' },
  android: { enabled: false, command: '', dir: '', packageId: '' },
  ios: { enabled: false, command: '', dir: '', apiKeyId: '', apiIssuer: '', testflightLink: '' },
  sims: { ios: false, iosCommand: '', iosDir: '', iosDevice: 'iPhone 16 Pro', android: false, androidAvd: '', maxSessions: 2 },
};

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** From the stored JSON (and the PR #14 desktop columns, read once). Unknown or broken → defaults. */
export function readBuildSettings(json: unknown, legacy?: { kind?: unknown; baseVersion?: unknown; appDir?: unknown }): BuildSettings {
  const out = clone(DEFAULT_BUILD_SETTINGS);
  let raw: Record<string, unknown> = {};
  try { raw = json ? JSON.parse(String(json)) as Record<string, unknown> : {}; } catch { raw = {}; }
  if (!json && legacy?.kind === 'tauri') {
    raw = { baseVersion: legacy.baseVersion, desktop: { enabled: true, appDir: legacy.appDir } };
  }
  try { return mergeBuildSettings(out, raw); } catch { return out; }
}

const VERSION = /^\d+\.\d+\.\d+$/;
const inRepo = (v: string, what: string) => {
  const d = v.trim().replace(/^\/+|\/+$/g, '');
  if (d.split(/[\\/]/).includes('..')) throw new TesterError(`${what} must be inside the repo`);
  return d;
};

/**
 * Apply a partial patch, checking every field. Throws TesterError with the field's problem in plain
 * words; unknown fields are refused, so a typo is not silently ignored.
 */
export function mergeBuildSettings(cur: BuildSettings, patch: unknown): BuildSettings {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new TesterError('builds must be an object');
  const next = clone(cur);
  const p = patch as Record<string, unknown>;
  const section = <K extends keyof BuildSettings>(k: K): Record<string, unknown> | null => {
    if (p[k] === undefined) return null;
    if (!p[k] || typeof p[k] !== 'object' || Array.isArray(p[k])) throw new TesterError(`${k} must be an object`);
    const s = p[k] as Record<string, unknown>;
    const allowed = Object.keys(DEFAULT_BUILD_SETTINGS[k] as object);
    const bad = Object.keys(s).filter((x) => !allowed.includes(x));
    if (bad.length) throw new TesterError(`unknown ${k} setting${bad.length > 1 ? 's' : ''}: ${bad.join(', ')}`);
    return s;
  };
  const unknownTop = Object.keys(p).filter((k) => !(k in DEFAULT_BUILD_SETTINGS));
  if (unknownTop.length) throw new TesterError(`unknown build setting${unknownTop.length > 1 ? 's' : ''}: ${unknownTop.join(', ')}`);
  const text = (v: unknown, n = 2000) => String(v ?? '').trim().slice(0, n);
  const bool = (v: unknown) => v === true;

  if (p.baseVersion !== undefined) {
    const v = text(p.baseVersion, 40);
    if (v && !VERSION.test(v)) throw new TesterError('the base version must be MAJOR.MINOR.PATCH, e.g. 1.4.0 — tester builds are 1.4.0-tester.1, .2, …');
    next.baseVersion = v;
  }
  const d = section('desktop');
  if (d) {
    if ('enabled' in d) next.desktop.enabled = bool(d.enabled);
    if ('appDir' in d) next.desktop.appDir = inRepo(text(d.appDir, 300), 'the app folder');
    if ('mac' in d) {
      const m = text(d.mac, 20);
      if (!['', 'apple-silicon', 'universal'].includes(m)) throw new TesterError('mac must be "apple-silicon", "universal" or "" (no Mac build)');
      next.desktop.mac = m as BuildSettings['desktop']['mac'];
    }
    if ('windows' in d) next.desktop.windows = bool(d.windows);
    if ('signingKeyPath' in d) {
      const k = text(d.signingKeyPath, 500);
      if (k && !k.startsWith('/') && !k.startsWith('~/')) throw new TesterError('the signing key path must be a full path on the hub, e.g. ~/.tauri/testers.key');
      next.desktop.signingKeyPath = k;
    }
    if ('updaterPubkey' in d) {
      const k = text(d.updaterPubkey, 2000);
      if (/PRIVATE|SECRET/i.test(Buffer.from(k, 'base64').toString('utf8')) || /PRIVATE KEY/i.test(k)) throw new TesterError('that looks like the PRIVATE key — paste the public one (the .pub file)');
      next.desktop.updaterPubkey = k;
    }
    if ('appleIdentity' in d) next.desktop.appleIdentity = text(d.appleIdentity, 200);
  }
  const a = section('android');
  if (a) {
    if ('enabled' in a) next.android.enabled = bool(a.enabled);
    if ('command' in a) next.android.command = text(a.command);
    if ('dir' in a) next.android.dir = inRepo(text(a.dir, 300), 'the Android folder');
    if ('packageId' in a) {
      const id = text(a.packageId, 200);
      if (id && !/^[A-Za-z][\w]*(\.[A-Za-z][\w]*)+$/.test(id)) throw new TesterError('the package id looks like com.acme.app');
      next.android.packageId = id;
    }
  }
  const i = section('ios');
  if (i) {
    if ('enabled' in i) next.ios.enabled = bool(i.enabled);
    if ('command' in i) next.ios.command = text(i.command);
    if ('dir' in i) next.ios.dir = inRepo(text(i.dir, 300), 'the iOS folder');
    if ('apiKeyId' in i) {
      const k = text(i.apiKeyId, 40);
      if (k && !/^[A-Z0-9]{8,14}$/.test(k)) throw new TesterError('the App Store Connect key id is 10 letters and digits, e.g. 2X9R4HXF34');
      next.ios.apiKeyId = k;
    }
    if ('apiIssuer' in i) {
      const k = text(i.apiIssuer, 60);
      if (k && !/^[0-9a-f-]{36}$/i.test(k)) throw new TesterError('the issuer id is a UUID (App Store Connect → Users and Access → Integrations)');
      next.ios.apiIssuer = k;
    }
    if ('testflightLink' in i) {
      const l = text(i.testflightLink, 300);
      if (l && !/^https:\/\/testflight\.apple\.com\/join\/[\w-]+$/.test(l)) throw new TesterError('the TestFlight link looks like https://testflight.apple.com/join/AbCd1234');
      next.ios.testflightLink = l;
    }
  }
  const s = section('sims');
  if (s) {
    if ('ios' in s) next.sims.ios = bool(s.ios);
    if ('iosCommand' in s) next.sims.iosCommand = text(s.iosCommand);
    if ('iosDir' in s) next.sims.iosDir = inRepo(text(s.iosDir, 300), 'the iOS folder');
    if ('iosDevice' in s) next.sims.iosDevice = text(s.iosDevice, 80) || DEFAULT_BUILD_SETTINGS.sims.iosDevice;
    if ('android' in s) next.sims.android = bool(s.android);
    if ('androidAvd' in s) {
      const v = text(s.androidAvd, 100);
      if (v && !/^[\w.-]+$/.test(v)) throw new TesterError('an AVD name is letters, digits, dots, dashes and underscores');
      next.sims.androidAvd = v;
    }
    if ('maxSessions' in s) next.sims.maxSessions = Math.min(8, Math.max(1, Math.round(Number(s.maxSessions) || 2)));
  }
  return next;
}

/** Is there anything to build for this project? */
export function buildsAnything(b: BuildSettings): boolean {
  return (b.desktop.enabled && (!!b.desktop.mac || b.desktop.windows)) || (b.android.enabled && !!b.android.command)
    || (b.ios.enabled && !!b.ios.command) || (b.sims.ios && !!b.sims.iosCommand);
}
