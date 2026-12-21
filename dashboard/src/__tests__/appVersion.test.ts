import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

/**
 * "Add a version in the bottom-left menu as V2.0 … and update the package.json too" (2026-11-18).
 * The label is DERIVED from the root package.json at build time, so the two cannot disagree.
 * "Please make sure we see the full version on the app" (2026-12-16): V<major>.<minor>.<patch>.
 * 2.2.0 (2026-12-19): the Agents scene can be drawn in 3D (src/world/three/).
 * 2.2.1 (2026-12-21): a goal's research comes before its number (the scouts go out once the outcome
 * is agreed), the goal brief page for executives, the tester's sign-off, and the watcher that fails
 * a request its cartridge never answered.
 * 2.2.2 (2026-12-21): the scouts research the one-line outcome before ANY question is asked, the goal's
 * outcome shows with the vision of every project that serves it, and no cartridge is picked for the room.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT_PKG = JSON.parse(readFileSync(resolve(HERE, '../../../package.json'), 'utf8'));
const APP = readFileSync(resolve(HERE, '../App.tsx'), 'utf8');

describe('the release label', () => {
  it('the app, dashboard and server packages are on 2.2', () => {
    for (const p of ['../../../package.json', '../../package.json', '../../../server/package.json']) {
      expect(JSON.parse(readFileSync(resolve(HERE, p), 'utf8')).version, p).toMatch(/^2\.2\./);
    }
  });

  it('the build injects the root version, and the test run sees the same value', () => {
    expect(__APP_VERSION__).toBe(ROOT_PKG.version);
  });

  it('the label renders in the view bar, at its foot, as the full V<major>.<minor>.<patch>', () => {
    const nav = APP.slice(APP.indexOf('<nav'), APP.indexOf('</nav>'));
    const at = nav.indexOf('V{__APP_VERSION__}');
    expect(at, 'no full version label in the view bar').toBeGreaterThan(-1);
    expect(at, 'the label is above Settings — it belongs at the foot').toBeGreaterThan(nav.indexOf('setSettingsOpen(true)'));
    expect(nav, 'the label must not cut the version short').not.toMatch(/__APP_VERSION__\.(split|slice)/);
    expect(`V${ROOT_PKG.version}`).toBe('V2.2.2');
  });
});
