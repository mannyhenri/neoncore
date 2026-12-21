/**
 * BRANCH AGE — a feature's own branch is flagged by how long it has been open.
 *
 * Before: lateness was judged only against a target date somebody set. A feature with no target
 * date could sit on its branch for a month and nothing said so; the workspace did not even record
 * when its branch was cut.
 *
 * Now the workspace records when the branch was opened, lib/branch-age.ts reads its age, and a
 * branch open for BRANCH_OLD_DAYS or more is flagged on every surface that shows the feature.
 *
 * THE SETS:
 *   SHAPES   — every state a feature's branch can be in (young, at the limit, old, opened before
 *              the time was recorded, merged, cleaned, every worktree removed, no branch at all);
 *   SURFACES — everything that shows a feature and so must show the flag (the lib, the Needs-you
 *              list, the feature as the panel reads it, the feature on the map);
 *   KINDS    — every Needs-you kind the server can send has a client type, a stage and a label
 *              (read from the source: `tester-failed` had none of the three).
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import { createFeature } from '../src/routes/goals.ts';
import { createPilotRow, getPilot } from '../src/lib/goal-pilot.ts';
import { pilotView } from '../src/lib/goal-pilot-runner.ts';
import { needsYou } from '../src/lib/needs-you.ts';
import { activeFeatures } from '../src/lib/active-features.ts';
import { branchAge, BRANCH_OLD_DAYS } from '../src/lib/branch-age.ts';
import { createFeatureWorkspace, setWorkspaceLauncher } from '../src/lib/feature-workspace.ts';

installStubIO();
setWorkspaceLauncher(() => null);
const DAY = 86_400_000;
const NOW = Date.now();
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
const ISO = new Date().toISOString();

const repoRow = (over: Record<string, unknown> = {}) =>
  ({ repoPath: '/tmp/ba', worktreePath: '/tmp/ba-wt', agentType: 'claude', base: 'main', pr: null, error: '', removed: false, ...over });
const ws = (over: Record<string, unknown> = {}) => ({ branch: 'feature/age', repos: [repoRow()], prsAt: null, mergedAt: null, cleanedAt: null, ...over });

interface Shape { name: string; workspace: Record<string, unknown> | null; startedAt?: string; open: boolean; old: boolean; days?: number }
const SHAPES: Shape[] = [
  { name: 'opened today', workspace: ws({ createdAt: ago(0.2) }), open: true, old: false, days: 0 },
  { name: 'one day short of the limit', workspace: ws({ createdAt: ago(BRANCH_OLD_DAYS - 0.5) }), open: true, old: false, days: BRANCH_OLD_DAYS - 1 },
  { name: 'exactly at the limit', workspace: ws({ createdAt: ago(BRANCH_OLD_DAYS + 0.01) }), open: true, old: true, days: BRANCH_OLD_DAYS },
  { name: 'open for weeks', workspace: ws({ createdAt: ago(20.5) }), open: true, old: true, days: 20 },
  { name: 'opened before the time was recorded: the feature\'s start counts', workspace: ws(), startedAt: ago(9.5), open: true, old: true, days: 9 },
  { name: 'PRs open and old', workspace: ws({ createdAt: ago(8.5), prsAt: ago(1), repos: [repoRow({ pr: { url: 'u', number: 1, state: 'open' } })] }), open: true, old: true, days: 8 },
  { name: 'one worktree of two removed', workspace: ws({ createdAt: ago(8.5), repos: [repoRow({ removed: true }), repoRow({ repoPath: '/tmp/bb' })] }), open: true, old: true, days: 8 },
  { name: 'merged', workspace: ws({ createdAt: ago(30), mergedAt: ago(1) }), open: false, old: false },
  { name: 'cleaned up', workspace: ws({ createdAt: ago(30), cleanedAt: ago(1) }), open: false, old: false },
  { name: 'every worktree removed', workspace: ws({ createdAt: ago(30), repos: [repoRow({ removed: true })] }), open: false, old: false },
  { name: 'no branch of its own', workspace: null, startedAt: ago(30), open: false, old: false },
];

let k = 0;
function feature(shape: Shape, phase = 'running') {
  const id = ++k;
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, created_at, updated_at) VALUES (?, NULL, ?, '', '/tmp/ba', '#fff', ?, ?)`).run(`bap${id}`, `P${id}`, ISO, ISO);
  const goalId = createFeature({ projectId: `bap${id}`, name: `Aged ${id}` });
  const pilot = createPilotRow({ goalId, plannerAgentId: '', intake: { goal: 'x' } });
  db.prepare('UPDATE goal_pilots SET phase = ?, workspace = ?, started_at = ? WHERE id = ?')
    .run(phase, shape.workspace ? JSON.stringify(shape.workspace) : '', shape.startedAt ?? ago(0.1), pilot.id);
  return getPilot(pilot.id)!;
}
const flagOf = (pilotId: string) => needsYou().filter((i) => i.pilotId === pilotId && i.kind === 'branch-old');

/** Each surface reads the same feature and says: is its branch open, is it old, how many days. */
const SURFACES: Record<string, (pilotId: string) => { open: boolean; old: boolean; days?: number }> = {
  'the lib': (id) => { const a = branchAge(getPilot(id)!, NOW); return a ? { open: true, old: a.old, days: a.days } : { open: false, old: false }; },
  'the feature as the panel reads it': (id) => { const a = pilotView(getPilot(id)!).branchAge; return a ? { open: true, old: a.old, days: a.days } : { open: false, old: false }; },
  'the feature on the map': (id) => { const a = activeFeatures().find((f) => f.pilotId === id)!.branchAge; return a ? { open: true, old: a.old, days: a.days } : { open: false, old: false }; },
};

test('the limit is a number of days somebody can read and change in one place', () => {
  assert.ok(Number.isInteger(BRANCH_OLD_DAYS) && BRANCH_OLD_DAYS >= 1);
});

for (const shape of SHAPES) {
  for (const [surface, read] of Object.entries(SURFACES)) {
    test(`${shape.name} — ${surface}: ${shape.open ? (shape.old ? 'flagged as old' : 'open, not flagged') : 'no open branch'}`, () => {
      const p = feature(shape);
      const got = read(p.id);
      assert.equal(got.open, shape.open);
      assert.equal(got.old, shape.old);
      if (shape.open) assert.equal(got.days, shape.days);
    });
  }
  test(`${shape.name} — the Needs-you list: ${shape.old ? 'one item that names the branch, the day it was opened and the limit' : 'nothing'}`, () => {
    const p = feature(shape);
    const items = flagOf(p.id);
    assert.equal(items.length, shape.old ? 1 : 0);
    if (!shape.old) return;
    const it = items[0];
    assert.ok(it.what.includes('feature/age'), it.what);
    assert.ok(it.what.includes(`${BRANCH_OLD_DAYS} days`), it.what);
    assert.ok(it.goalId && it.projectId, 'the item cannot be opened');
    // Dismissed is matched on the text: it must not change as the days go by.
    assert.ok(!new RegExp(`\\b${shape.days} days?\\b`).test(it.what) || shape.days === BRANCH_OLD_DAYS, `the text carries a running day count: ${it.what}`);
    const later = needsYou().find((i) => i.key === it.key)!;
    assert.equal(later.what, it.what);
    assert.equal(later.since, it.since);
  });
}

for (const phase of ['running', 'paused', 'completed'] as const) {
  test(`an old branch is flagged while the feature is ${phase} — it is the branch that is open, whatever the feature waits on`, () => {
    const p = feature(SHAPES.find((s) => s.name === 'open for weeks')!, phase);
    assert.equal(flagOf(p.id).length, 1);
  });
}

test('a new branch records when it was opened', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nc-age-')));
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
  git('add', '-A'); git('commit', '-q', '-m', 'init');
  const p = feature({ name: 'new', workspace: null, open: false, old: false });
  const before = Date.now();
  const made = createFeatureWorkspace(p, [{ repoPath: dir, agentType: 'claude' }]);
  assert.ok(made.createdAt, 'the workspace has no createdAt');
  const at = Date.parse(made.createdAt!);
  assert.ok(at >= before - 1000 && at <= Date.now() + 1000);
});

// ── every kind the server can send is known to the dashboard ────────────────────────────

const ROOT = path.resolve(import.meta.dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
/** The string literals of `export type <name> = 'a' | 'b' …;` */
function unionOf(src: string, name: string): string[] {
  const m = src.match(new RegExp(`export type ${name} =([\\s\\S]*?);\\s*\\n(?:export|/\\*\\*|\\n)`));
  assert.ok(m, `type ${name} not found`);
  return [...m![1].replace(/\/\*\*[\s\S]*?\*\//g, '').matchAll(/'([^']+)'/g)].map((x) => x[1]);
}
/** The keys of `const <name>: Record<…> = { … };` */
function keysOf(src: string, name: string): string[] {
  const m = src.match(new RegExp(`const ${name}: Record<[^=]+= \\{([\\s\\S]*?)\\n\\};`));
  assert.ok(m, `${name} not found`);
  return [...m![1].matchAll(/(?:^|[\s,{])'?([a-z][a-z-]*)'?\s*:/g)].map((x) => x[1]);
}

test('every Needs-you kind the server sends has a client type, a stage and a label — and branch-old is one of them', () => {
  const kinds = unionOf(read('server/src/lib/needs-you.ts'), 'NeedsYouKind');
  assert.ok(kinds.length >= 16, `read only ${kinds.length} kinds: the source scan is broken`);
  assert.ok(kinds.includes('branch-old'));
  const sets: Record<string, string[]> = {
    'the client type (packages/client/src/types.ts NeedsYouKind)': unionOf(read('packages/client/src/types.ts'), 'NeedsYouKind'),
    'a stage (dashboard/src/lib/projectStages.ts NEED_STAGE)': keysOf(read('dashboard/src/lib/projectStages.ts'), 'NEED_STAGE'),
    'a label (dashboard/src/components/NotificationCenter.tsx NEEDS_YOU_LABEL)': keysOf(read('dashboard/src/components/NotificationCenter.tsx'), 'NEEDS_YOU_LABEL'),
  };
  for (const [where, have] of Object.entries(sets)) {
    for (const kind of kinds) assert.ok(have.includes(kind), `"${kind}" is missing from ${where}`);
  }
});
