/**
 * THE GOAL'S OUTCOME IS PART OF THE VISION of every project that serves the goal.
 *
 * Asked for as: "add the goal outcome too to the vision of the projects related with the goal."
 * The vision is read in four places; each one carries the outcome, read from the goal when asked
 * (so editing the goal changes it everywhere, and the project's own words are never overwritten):
 *   · chart    the roadmap's vision panel (chartOf)
 *   · feature  "Where this fits" of a started feature (roadmapContextFor)
 *   · epic     "break this epic into features" (epicBriefDocument)
 *   · plan     "plan from a document" (buildImportPrompt)
 * And nothing is told the outcome that does not serve it: no goal, a dropped goal, a detached
 * project, an epic left out of the goal.
 */
import './helpers/isolated-db.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import db from '../src/db.js';
import { chartOf, setVision, createEpic, planFeature, roadmapContextFor } from '../src/lib/roadmap.js';
import { epicBriefDocument } from '../src/lib/epic-run.js';
import { createImportRow, buildImportPrompt } from '../src/lib/project-import.js';
import { createObjective, updateObjective, attachProject, detachProject } from '../src/lib/objectives.js';

let n = 0;
function project(name: string): string {
  const id = `vg-${++n}`;
  db.prepare(`INSERT INTO projects (id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,?,'','/code/x','#fff',?,?)`).run(id, name, '2026-01-01', '2026-01-01');
  return id;
}
function feature(projectId: string, name: string): string {
  const id = `vf-${++n}`;
  db.prepare(`INSERT INTO goals (id, name, description, status, created_at, updated_at, project_id, position, target_date, origin) VALUES (?,?,'','active',?,?,?,?,'','planned')`)
    .run(id, name, '2026-01-01', '2026-01-01', projectId, n);
  return id;
}
const OUTCOME = 'Firms trust the product with real work';
const goal = () => createObjective({ name: OUTCOME, measure: 'Share of graded tasks done right', unit: '%', startValue: 59.5, targetValue: 95, targetDate: '2027-03-31' });

/** One project with a serving epic and its feature: what each of the four readers says. */
function world(vision: string) {
  const p = project('Work');
  if (vision) setVision(p, vision);
  const e = createEpic(p, { name: 'Trust', outcome: 'Nothing leaves the building.' });
  const f = feature(p, 'audit log');
  planFeature(f, { epicId: e.id });
  const READERS: Record<string, () => string> = {
    chart: () => { const g = chartOf(p)!.goal; return g ? `${g.name} ${g.measure}` : ''; },
    feature: () => roadmapContextFor(f),
    epic: () => epicBriefDocument(e.id).text,
    plan: () => buildImportPrompt(createImportRow(p, 'a', ['plan'], { name: 'spec.md', text: '# spec' })),
  };
  return { p, e, f, READERS };
}

test('every reader of the vision carries the goal outcome and its measure, with or without a vision of its own', () => {
  for (const vision of ['Run real work on premises.', '']) {
    const w = world(vision);
    attachProject(goal().id, w.p, 'all');
    assert.equal(Object.keys(w.READERS).length, 4);
    for (const [name, read] of Object.entries(w.READERS)) {
      const said = read();
      assert.ok(said.includes(OUTCOME), `${name} (vision ${vision ? 'set' : 'empty'}): the outcome`);
      assert.match(said, /Share of graded tasks done right: from 59\.5 to 95%? ?%? by 2027-03-31/, `${name}: the measure`);
      if (vision && name !== 'chart') assert.ok(said.includes(vision), `${name}: the project's own vision is still there`);
    }
    assert.equal(chartOf(w.p)!.vision, vision, 'the stored vision is not rewritten');
  }
});

test('editing the goal changes what every project that serves it says', () => {
  const w = world('v');
  const o = goal();
  attachProject(o.id, w.p, 'all');
  updateObjective(o.id, { name: 'Firms renew because the work is right' });
  for (const [name, read] of Object.entries(w.READERS)) {
    assert.ok(read().includes('Firms renew because the work is right'), name);
    assert.ok(!read().includes(OUTCOME), `${name}: the old outcome is gone`);
  }
});

test('what does not serve the goal is not told its outcome', () => {
  const SILENT: Record<string, (w: ReturnType<typeof world>) => string[]> = {
    'no goal': () => ['chart', 'feature', 'epic', 'plan'],
    'dropped goal': (w) => { const o = goal(); attachProject(o.id, w.p, 'all'); updateObjective(o.id, { status: 'dropped' }); return ['chart', 'feature', 'epic', 'plan']; },
    'detached project': (w) => { attachProject(goal().id, w.p, 'all'); detachProject(w.p); return ['chart', 'feature', 'epic', 'plan']; },
    // The project serves the goal through another epic: the project hears it, this epic and its feature do not.
    'epic left out': (w) => { const other = createEpic(w.p, { name: 'Speed' }); attachProject(goal().id, w.p, [other.id]); return ['feature', 'epic']; },
  };
  for (const [state, arrange] of Object.entries(SILENT)) {
    const w = world('Run real work on premises.');
    const silent = arrange(w);
    for (const [name, read] of Object.entries(w.READERS)) {
      assert.equal(read().includes(OUTCOME), !silent.includes(name), `${state}: ${name}`);
    }
  }
  const bare = project('bare');
  assert.equal(roadmapContextFor(feature(bare, 'lonely')), '', 'no goal, no vision, no epic: still nothing to say');
});
