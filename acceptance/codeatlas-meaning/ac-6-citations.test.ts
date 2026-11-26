/**
 * AC-6 — the server keeps only citations that are a file or a symbol in the map, in the order
 * given; anything else (a missing file, a missing symbol of a real file, a folder) is dropped. An
 * answer left with no citation is 'insufficient' and carries no answer text. Each question starts
 * one dedicated Ask cartridge, which is stopped once it has answered.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askQuestion, call, exitWhenDone, makeRepo, mapRepo, startMeaningServer } from './helpers.ts';

exitWhenDone();
const { base, fake } = await startMeaningServer();

test('AC-6: only citations in the map are kept; none left means "not enough evidence"', async () => {
  const map = await mapRepo(base, makeRepo());
  const cases = [
    { q: 'Where is foo handled?', text: 'foo is handled in src/a.ts.', citations: ['src/a.ts', 'src/nope.ts', 'src/a.ts#foo', 'src/a.ts#nope'], kept: ['src/a.ts', 'src/a.ts#foo'], dropped: ['src/nope.ts', 'src/a.ts#nope'] },
    { q: 'Where is the moon handled?', text: 'The moon is handled in src/moon.ts.', citations: ['src/nope.ts', 'src', 'lib/zzz.ts#q'], kept: [], dropped: ['src/nope.ts', 'src', 'lib/zzz.ts#q'] },
    { q: 'What is the meaning of life?', text: 'Forty-two, certainly.', citations: [], kept: [], dropped: [] },
  ];
  for (const c of cases) fake.answers.set(c.q, { text: c.text, citations: c.citations });

  for (const c of cases) {
    const spawned = fake.spawned.length;
    const a = await askQuestion(base, map.id, c.q);
    assert.deepEqual(fake.errors, []);
    assert.equal(a.status, 'answered', c.q);
    assert.equal(a.question, c.q);
    assert.deepEqual(a.citations, c.kept, `${c.q}: kept citations`);
    assert.deepEqual(a.dropped, c.dropped, `${c.q}: dropped citations`);
    if (c.kept.length) {
      assert.equal(a.evidence, 'cited');
      assert.equal(a.text, c.text);
    } else {
      assert.equal(a.evidence, 'insufficient', `${c.q}: an answer with no valid citation`);
      assert.equal(a.text, null, `${c.q}: an uncited answer must not be shown as an answer`);
    }
    assert.equal(a.summariesMissing, true, 'this map has no summaries yet');
    assert.equal(fake.spawned.length, spawned + 1, `${c.q}: one dedicated cartridge per question`);
    assert.equal(fake.spawned.at(-1)!.spec.purpose, 'ask');
    assert.equal(fake.spawned.at(-1)!.spec.mapId, map.id);
    assert.equal(fake.running(), 0, `${c.q}: the Ask cartridge was not stopped`);
    const again = await call(base, 'GET', `/api/atlas/${map.id}/ask/${a.id}`);
    assert.equal(again.status, 200);
    assert.deepEqual(again.json, a, 'GET returns the same answer');
  }
});
