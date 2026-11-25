/**
 * AC-3 — in each practice repo the planted problems are found: the dependency cycle, the complex
 * file that changes most (top hotspot), the two unrelated files that always change together
 * (hidden coupling), and the file only one author touched. What was planted is checked against
 * git and the source first, so a README cannot simply describe whatever the indexer found.
 */
import './setup-env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { engine, exitWhenDone, fileOf, generateFixtures, git, importGraph, readExpected, sorted, tmp, trackedSources, type Expected } from './helpers.ts';

exitWhenDone();

const commitsOf = (repo: string, file: string) => git(repo, ['log', '--no-merges', '--format=%H', '--', file]).split('\n').filter(Boolean);
const authorsOf = (repo: string, file?: string) => new Set(git(repo, ['log', '--no-merges', '--format=%ae', ...(file ? ['--', file] : [])]).split('\n').filter(Boolean));

test('AC-3: the practice repos come out identical on every run', () => {
  const a = generateFixtures(tmp('gen-a'));
  const b = generateFixtures(tmp('gen-b'));
  assert.equal(git(a.ts, ['rev-parse', 'HEAD']), git(b.ts, ['rev-parse', 'HEAD']), 'TS repo differs between runs');
  assert.equal(git(a.py, ['rev-parse', 'HEAD']), git(b.py, ['rev-parse', 'HEAD']), 'Python repo differs between runs');
});

for (const lang of ['ts', 'py'] as const) {
  test(`AC-3 (${lang}): the planted cycle, hotspot, hidden coupling and single-author file are found`, async () => {
    const { indexRepo, readAtlas } = await engine();
    const repo = generateFixtures(tmp('fixtures'))[lang];
    const want: Expected = readExpected()[lang];
    const sources = trackedSources(repo, lang);
    const imports = importGraph(repo, lang);
    const imp = (a: string, b: string) => imports.has(`import ${a} -> ${b}`);

    // What was planted really is in the repo.
    assert.ok(want.cycle.length >= 2, 'the planted cycle needs at least two files');
    want.cycle.forEach((f, i) => assert.ok(imp(f, want.cycle[(i + 1) % want.cycle.length]), `${f} does not import ${want.cycle[(i + 1) % want.cycle.length]}`));
    const churn = Object.fromEntries(sources.map((f) => [f, commitsOf(repo, f).length]));
    for (const f of sources) if (f !== want.hotspot) assert.ok(churn[want.hotspot] > churn[f], `planted hotspot ${want.hotspot} (${churn[want.hotspot]} commits) does not change more than ${f} (${churn[f]})`);
    const [a, b] = want.coupledPair;
    const together = commitsOf(repo, a).filter((c) => commitsOf(repo, b).includes(c)).length;
    assert.ok(together >= 5 && together >= 0.8 * Math.max(churn[a], churn[b]), `${a} and ${b} change together in ${together} commits only`);
    assert.ok(!imp(a, b) && !imp(b, a), `${a} and ${b} import each other: not hidden`);
    assert.equal(authorsOf(repo, want.singleAuthor).size, 1, `${want.singleAuthor} has more than one author`);
    assert.ok(authorsOf(repo).size >= 2, 'the repo has a single author overall');

    // The map finds them.
    const atlasPath = path.join(tmp('atlas'), `${lang}.db`);
    assert.equal((await indexRepo(repo, atlasPath)).status, 'ready');
    const atlas = await readAtlas(atlasPath);
    assert.deepEqual(atlas.cycles.map((c) => sorted(c)), [sorted(want.cycle)], 'cycles = exactly the planted one');
    assert.equal(atlas.hotspots[0]?.file, want.hotspot, 'top hotspot');
    assert.ok(atlas.hiddenCoupling.some((p) => sorted([p.a, p.b]).join(' ') === sorted([a, b]).join(' ')), 'planted pair not flagged as hidden coupling');
    const linked = new Set(atlas.edges.filter((e) => e.certainty === 'resolved' && e.to).map((e) => sorted([fileOf(e.from), fileOf(e.to!)]).join(' ')));
    for (const p of atlas.hiddenCoupling) assert.ok(!linked.has(sorted([p.a, p.b]).join(' ')), `${p.a} + ${p.b} are linked in the code, so not hidden`);
    assert.ok(atlas.singleAuthor.includes(want.singleAuthor), 'single-author file not listed');
  });
}
