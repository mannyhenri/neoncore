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
 * 2.2.3 (2026-12-21): a promotion takes an epic on time, QA passed and one tester on every feature; testers
 * get an epic whole, on a page organised by epic; the owner sees sign-off; the Release stage explores how
 * the project ships and offers the ways as buttons; Measure counts the four numbers and looks back per release.
 * 2.2.4 (2026-12-22): the promise (who gets what) is asked at every level and carried down; the tester preview
 * servers of an unfinished epic are held; the Testers section folds by epic with a state pill per feature; every
 * feature on the build list carries its epic and how close it is.
 * 2.2.5 (2026-12-22): the Testers step of a project counts the features of the epics out with testers, and
 * Prove no longer counts them: each feature is counted at one step.
 * 2.2.6 (2026-12-24): the delivery score (days per accepted epic, over its first-time share) on every epic
 * card and in a line above them, with a baseline and a CSV; an epic can be run at Lightspeed.
 * 2.2.7 (2026-12-24): every live session of a cartridge has its own address (prompts go to its default
 * session, peer messages to the one they name); the world, bridge and kit art redrawn, a new app icon.
 * 2.2.8 (2026-12-24): a goal reads its own number from the delivery score; every accepted epic shows the tokens
 * and cost of its features beside its score; a Mission Briefing under a goal plans from the whole goal sheet and
 * the research, and every epic it proposes says what it answers.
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
    expect(`V${ROOT_PKG.version}`).toBe('V2.2.8');
  });
});
