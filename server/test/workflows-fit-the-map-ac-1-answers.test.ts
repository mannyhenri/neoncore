/**
 * AC-1 — When the review is done, every template shall have one answer: retired or kept.
 * Expected: the 25 templates of today → 25 answers, 0 without one: retired = Product Strategy Session,
 * Epic: Task by Task, Epic: Two Repos, CE Develop and Optimize, QA Testing Guide, Jira Tasks Validation,
 * CE: Phase 5 — QA, CE: Phase 6 — Ship (8); kept = the other 17; no name is both.
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/workflows-fit-the-map-ac-1-answers.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as templates from '../src/lib/templates/index.ts';
import { RETIRED, KEPT } from './helpers/workflows-fit-the-map.ts';

const sorted = (xs: readonly string[]) => [...xs].sort();

test('AC-1 · 25 templates, 25 answers: 8 retired, 17 kept, none both, none without', () => {
  const answers = (templates as unknown as { TEMPLATE_ANSWERS?: Record<string, string> }).TEMPLATE_ANSWERS;
  assert.ok(answers && typeof answers === 'object', 'templates/index.ts exports no TEMPLATE_ANSWERS');

  assert.deepEqual(sorted(Object.keys(answers)), sorted([...RETIRED, ...KEPT]), 'the answered templates are not exactly the 25 of today');
  assert.equal(Object.keys(answers).length, 25);
  for (const [name, a] of Object.entries(answers)) assert.ok(a === 'retired' || a === 'kept', `"${name}" has no answer (${String(a)})`);

  const retired = Object.keys(answers).filter((n) => answers[n] === 'retired');
  const kept = Object.keys(answers).filter((n) => answers[n] === 'kept');
  assert.deepEqual(sorted(retired), sorted(RETIRED));
  assert.deepEqual(sorted(kept), sorted(KEPT));
  assert.equal(retired.filter((n) => kept.includes(n)).length, 0, 'a name is both retired and kept');

  // Each answer is acted on: a retired name is deleted on boot and never seeded; a kept standard one is seeded.
  for (const n of RETIRED) {
    assert.ok(templates.RETIRED_TEMPLATE_NAMES.includes(n), `"${n}" is answered retired but not in RETIRED_TEMPLATE_NAMES`);
    assert.ok(!(templates.STANDARD_TEMPLATE_NAMES as readonly string[]).includes(n), `"${n}" is retired but still seeded`);
  }
  for (const n of KEPT) assert.ok(!templates.RETIRED_TEMPLATE_NAMES.includes(n), `"${n}" is kept but in RETIRED_TEMPLATE_NAMES`);
});
