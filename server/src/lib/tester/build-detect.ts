/**
 * WHAT THE OWNER DOES NOT FILL IN. A build setting left unset is worked out on the hub, from the
 * checkout being built and from this Mac — so Testers → Builds asks only for what cannot be known
 * (the owner's build commands, the TestFlight account). REQUESTED (2026-12-16): "Remove what is
 * done automatically. Make it simple for me too."
 *
 *   baseVersion            the app's own version: src-tauri/tauri.conf.json, else the package.json
 *                          beside it, else the repo's package.json, else 0.1.0
 *   desktop.appDir         the folder that holds src-tauri
 *   desktop.appleIdentity  this Mac's "Developer ID Application" identity, when it has exactly one
 *                          (none, or several to choose from → ad-hoc, as before)
 *   android.dir            the folder that holds gradlew
 *   ios.dir, sims.iosDir   the folder that holds the .xcodeproj / .xcworkspace
 *   sims.androidAvd        the hub's first Android Virtual Device (lib/tester/sims.ts)
 *
 * A value the owner did set always wins. The same look at the project's repo tells the dashboard
 * what the project IS, so a web app is not offered desktop, Android or TestFlight builds.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

/** Folders inside the repo ('' = its root); null = the repo has no such app. */
export interface Detected { tauriDir: string | null; androidDir: string | null; iosDir: string | null; version: string }

export const FALLBACK_VERSION = '0.1.0';
const DEPTH = 3;
/** Never looked into: dependencies, build output, and what Tauri generates for phones. */
const SKIP = new Set(['node_modules', 'Pods', 'dist', 'build', 'target', 'vendor', 'DerivedData', 'src-tauri']);
const TAURI_CONF = ['tauri.conf.json', 'tauri.conf.json5', 'Tauri.toml'];

const versionIn = (file: string): string => {
  try { return /^\d+\.\d+\.\d+/.exec(String((JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: unknown }).version ?? ''))?.[0] ?? ''; } catch { return ''; }
};

/** What `root` (a checkout) holds. The shallowest folder of each kind wins; names decide ties. */
export function detectBuilds(root: string): Detected {
  const out: Detected = { tauriDir: null, androidDir: null, iosDir: null, version: FALLBACK_VERSION };
  if (!root) return out;   // no repo on this Mac: never the folder NeonCore happens to run in
  let level = [''];
  for (let depth = 0; depth <= DEPTH && level.length; depth++) {
    const next: string[] = [];
    for (const rel of level) {
      let entries: fs.Dirent[] = [];
      try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { continue; }
      for (const e of entries) {
        if (out.tauriDir === null && e.name === 'src-tauri' && e.isDirectory() && TAURI_CONF.some((f) => fs.existsSync(path.join(root, rel, 'src-tauri', f)))) out.tauriDir = rel;
        if (out.androidDir === null && e.name === 'gradlew' && e.isFile()) out.androidDir = rel;
        if (out.iosDir === null && /\.(xcodeproj|xcworkspace)$/.test(e.name) && e.isDirectory()) out.iosDir = rel;
        if (e.isDirectory() && !e.name.startsWith('.') && !SKIP.has(e.name) && !/\.(xcodeproj|xcworkspace|app)$/.test(e.name)) next.push(path.posix.join(rel, e.name));
      }
    }
    level = next;
  }
  const at = (...p: string[]) => path.join(root, ...p);
  out.version = (out.tauriDir !== null && (versionIn(at(out.tauriDir, 'src-tauri', 'tauri.conf.json')) || versionIn(at(out.tauriDir, 'package.json'))))
    || versionIn(at('package.json')) || FALLBACK_VERSION;
  return out;
}

// ── this Mac's signing identity ─────────────────────────────────────────────────────────

type IdentityFinder = () => string;
const realFinder: IdentityFinder = () => {
  if (process.platform !== 'darwin') return '';
  try {
    const listed = execFileSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] });
    const ids = [...new Set([...listed.matchAll(/"(Developer ID Application: [^"]+)"/g)].map((m) => m[1]))];
    return ids.length === 1 ? ids[0] : '';
  } catch { return ''; }
};
// A test run never reads the real keychain: a build's signing must not depend on whose Mac runs the suite.
const quiet: IdentityFinder = () => '';
let finder: IdentityFinder = process.env.NODE_ENV === 'test' ? quiet : realFinder;
export function setAppleIdentityFinderForTests(f: IdentityFinder | null): void { finder = f ?? (process.env.NODE_ENV === 'test' ? quiet : realFinder); }
/** The identity a Mac build is signed with when the owner named none ('' = ad-hoc). */
export const appleIdentityHere = (): string => finder();
