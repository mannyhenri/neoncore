/**
 * AC-7 — Map/Refresh on an unchanged repo re-parses nothing and says it is up to date; after one
 * file changes, exactly that file is re-parsed and its symbols are updated; a new commit reaches
 * the history results.
 */
import './setup-env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { commitAll, engine, exitWhenDone, generateFixtures, git, tmp, trackedSources } from './helpers.ts';

exitWhenDone();

for (const lang of ['ts', 'py'] as const) {
  test(`AC-7 (${lang}): unchanged → nothing re-parsed; one file changed → only it; a new commit → in the history`, async () => {
    const { indexRepo, readAtlas } = await engine();
    const repo = generateFixtures(tmp('fixtures'))[lang];
    const atlasPath = path.join(tmp('atlas'), `${lang}.db`);
    const sources = trackedSources(repo, lang);

    const first = await indexRepo(repo, atlasPath);
    assert.equal(first.status, 'ready');
    assert.deepEqual([...first.parsed].sort(), sources, 'a cold map parses every source file once');

    const again = await indexRepo(repo, atlasPath);
    assert.equal(again.status, 'up-to-date');
    assert.deepEqual(again.parsed, [], 'an unchanged repo was re-parsed');

    const file = sources.filter((f) => f.endsWith(lang === 'ts' ? '.ts' : '.py')).at(-1)!;
    const added = lang === 'ts' ? 'accAddedLater' : 'acc_added_later';
    fs.appendFileSync(path.join(repo, file), lang === 'ts'
      ? `\nexport function ${added}(): number { return 7; }\n`
      : `\n\ndef ${added}():\n    return 7\n`);
    const edited = await indexRepo(repo, atlasPath);
    assert.equal(edited.status, 'ready');
    assert.deepEqual(edited.parsed, [file], 'exactly the changed file is re-parsed');
    const atlas = await readAtlas(atlasPath);
    assert.ok(atlas.symbols.some((s) => s.id === `${file}#${added}`), `the new symbol ${file}#${added} is missing`);

    const commitsBefore = atlas.files.find((f) => f.path === file)!.commits;
    const head = commitAll(repo, `add ${added}`);
    await indexRepo(repo, atlasPath);
    const after = await readAtlas(atlasPath);
    assert.equal(after.builtFrom.commit, head, 'the atlas was not rebuilt from the new commit');
    assert.equal(after.files.find((f) => f.path === file)!.commits, commitsBefore + 1, 'the new commit is not in the file\'s history');
    assert.equal(git(repo, ['rev-parse', 'HEAD']), head);
  });
}
