/**
 * The meaning store (docs/codeatlas-meaning/plan.md D1, D2): summaries and concepts live in a sidecar
 * next to the atlas, never inside it (the atlas is rebuilt and renamed over on every map). An item's
 * current hash comes from the atlas: a function's symbol hash, a file's content hash, a folder's and
 * the repository's Merkle hash over their children. Stale is computed: a stored summary whose hash
 * differs from the item's current one.
 *   items      every function and method, every file, every folder at any depth, one repository '.'
 *   fresh      summaries written at the current hashes → nothing stale, nothing pending
 *   one edit   for EVERY multi-line function and method of the TS practice repo: exactly the
 *              functions holding the edited line, its file, every ancestor folder and the repository
 *              go stale; restoring the file makes them fresh again
 *   add/remove a new file is pending (no summary), not stale, and stales its folder chain; a removed
 *              file's summaries leave the state and stale its folder chain
 *   store      upsert replaces; concepts are replaced as a set and keep their order
 *   sidecar    `<atlas>.meaning.db` beside `<atlas>.db`; writing meaning never touches the atlas file
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { indexRepo, readAtlas } from '../src/index.ts';
import { currentItems, meaningFileOf, meaningState, openMeaning, type Item } from '../src/meaning-store.ts';

const dir = (label: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `ca-meaning-${label}-`)));
const key = (i: Item) => `${i.level} ${i.id}`;
const keys = (xs: Item[]) => xs.map(key).sort();
const body = (i: Item) => ({ purpose: `p ${i.id}`, inputsOutputs: `io ${i.id}`, sideEffects: `se ${i.id}`, surprises: `s ${i.id}` });
const folderChain = (file: string) => { const out: string[] = []; let d = file.split('/').slice(0, -1); while (d.length) { out.push(d.join('/')); d = d.slice(0, -1); } return out; };

let ts = '';
beforeAll(() => {
  const out = dir('fixtures');
  execFileSync(process.execPath, [path.resolve(import.meta.dirname, '..', 'fixtures', 'generate.mjs'), out]);
  ts = path.join(out, 'ts');
});

async function mapped() {
  const repo = dir('repo');
  fs.cpSync(ts, repo, { recursive: true });
  const atlas = path.join(dir('atlas'), 'm.db');
  await indexRepo(repo, atlas);
  return { repo, atlas, meaning: meaningFileOf(atlas) };
}
function summarizeAll(atlas: string, meaning: string, runId = 'r1') {
  const store = openMeaning(meaning);
  try { store.upsert(currentItems(atlas).map((c) => ({ ...c.item, ...body(c.item), hash: c.hash, runId }))); } finally { store.close(); }
}

describe('the meaning store', () => {
  it('lists every function and method, file, folder and the repository, each with a hash', async () => {
    const { atlas } = await mapped();
    const a = readAtlas(atlas);
    const want: Item[] = [
      ...a.symbols.filter((s) => s.kind === 'function' || s.kind === 'method').map((s) => ({ level: 'function' as const, id: s.id })),
      ...a.files.map((f) => ({ level: 'file' as const, id: f.path })),
      ...[...new Set(a.files.flatMap((f) => folderChain(f.path)))].map((d) => ({ level: 'folder' as const, id: d })),
      { level: 'repository', id: '.' },
    ];
    const items = currentItems(atlas);
    expect(keys(items.map((c) => c.item))).toEqual(keys(want));
    for (const c of items) expect(c.hash, key(c.item)).toMatch(/^[0-9a-f]{64}$/);
    const sym = Object.fromEntries(a.symbols.map((s) => [s.id, s.hash]));
    const file = Object.fromEntries(a.files.map((f) => [f.path, f.hash]));
    for (const c of items) {
      if (c.item.level === 'function') expect(c.hash).toBe(sym[c.item.id]);
      if (c.item.level === 'file') expect(c.hash).toBe(file[c.item.id]);
    }
  });

  it('summaries at the current hashes are fresh: nothing stale, nothing pending', async () => {
    const { atlas, meaning } = await mapped();
    const empty = meaningState(atlas, meaning);
    expect(empty.summaries).toEqual([]);
    expect(empty.stale).toBe(0);
    expect(keys(empty.pending)).toEqual(keys(currentItems(atlas).map((c) => c.item)));
    summarizeAll(atlas, meaning);
    const s = meaningState(atlas, meaning);
    expect(s.stale).toBe(0);
    expect(s.staleItems).toEqual([]);
    expect(s.pending).toEqual([]);
    expect(keys(s.summaries)).toEqual(keys(currentItems(atlas).map((c) => c.item)));
    for (const x of s.summaries) expect({ ...x }).toMatchObject({ ...body(x), stale: false });
  });

  it('an edit inside a function stales exactly it, its file, its folders and the repository — for every multi-line function and method', async () => {
    const { repo, atlas, meaning } = await mapped();
    summarizeAll(atlas, meaning);
    const syms = readAtlas(atlas).symbols;
    const targets = syms.filter((s) => (s.kind === 'function' || s.kind === 'method') && s.endLine > s.line);
    expect(targets.length).toBeGreaterThan(3);
    for (const t of targets) {
      const file = path.join(repo, t.file);
      const original = fs.readFileSync(file, 'utf8');
      const lines = original.split('\n');
      lines.splice(t.line, 0, '  // edited');
      fs.writeFileSync(file, lines.join('\n'));
      await indexRepo(repo, atlas);
      const want: Item[] = [
        ...syms.filter((s) => s.file === t.file && (s.kind === 'function' || s.kind === 'method') && s.line <= t.line && s.endLine > t.line).map((s) => ({ level: 'function' as const, id: s.id })),
        { level: 'file', id: t.file },
        ...folderChain(t.file).map((d) => ({ level: 'folder' as const, id: d })),
        { level: 'repository', id: '.' },
      ];
      const s = meaningState(atlas, meaning);
      expect(keys(s.staleItems), `editing inside ${t.id}`).toEqual(keys(want));
      expect(s.stale).toBe(want.length);
      expect(keys(s.pending)).toEqual(keys(want));
      expect(keys(s.summaries.filter((x) => x.stale))).toEqual(keys(want));
      fs.writeFileSync(file, original);
      await indexRepo(repo, atlas);
      expect(meaningState(atlas, meaning).stale, `restoring ${t.file}`).toBe(0);
    }
  }, 120_000);

  it('a new file is pending and stales its folders; a removed file leaves and stales its folders', async () => {
    const { repo, atlas, meaning } = await mapped();
    summarizeAll(atlas, meaning);
    const victim = readAtlas(atlas).files.map((f) => f.path).filter((f) => f.includes('/')).sort()[0];
    fs.writeFileSync(path.join(repo, path.dirname(victim), 'zz_new.ts'), 'export function brandNew(): number {\n  return 1;\n}\n');
    await indexRepo(repo, atlas);
    let s = meaningState(atlas, meaning);
    const newFile = `${path.dirname(victim)}/zz_new.ts`;
    const chain: Item[] = [...folderChain(newFile).map((d) => ({ level: 'folder' as const, id: d })), { level: 'repository', id: '.' }];
    expect(keys(s.staleItems)).toEqual(keys(chain));
    expect(keys(s.pending)).toEqual(keys([...chain, { level: 'file', id: newFile }, { level: 'function', id: `${newFile}#brandNew` }]));

    summarizeAll(atlas, meaning, 'r2');
    fs.rmSync(path.join(repo, victim));
    await indexRepo(repo, atlas);
    s = meaningState(atlas, meaning);
    expect(s.summaries.some((x) => x.id === victim || x.id.startsWith(`${victim}#`)), 'a removed file kept its summaries').toBe(false);
    expect(keys(s.staleItems)).toEqual(keys(folderChain(victim).map((d) => ({ level: 'folder' as const, id: d })).concat([{ level: 'repository', id: '.' }])));
  });

  it('upsert replaces a summary; concepts are replaced as a set and keep their order', async () => {
    const { atlas, meaning } = await mapped();
    const repoItem = currentItems(atlas).find((c) => c.item.level === 'repository')!;
    const store = openMeaning(meaning);
    try {
      store.upsert([{ ...repoItem.item, ...body(repoItem.item), hash: 'old', runId: 'r1' }]);
      store.upsert([{ ...repoItem.item, ...body(repoItem.item), purpose: 'second', hash: repoItem.hash, runId: 'r2' }]);
      store.setConcepts([{ name: 'Zeta', meaning: 'z', links: ['a.ts'] }, { name: 'Alpha', meaning: 'a', links: [] }], 'r1');
      store.setConcepts([{ name: 'Invoice', meaning: 'totals', links: ['src/a.ts', 'lib/b.ts'] }, { name: 'Billing', meaning: 'b', links: ['x'] }], 'r2');
      expect(store.concepts()).toEqual([{ name: 'Invoice', meaning: 'totals', links: ['src/a.ts', 'lib/b.ts'] }, { name: 'Billing', meaning: 'b', links: ['x'] }]);
    } finally { store.close(); }
    const s = meaningState(atlas, meaning);
    expect(s.summaries).toHaveLength(1);
    expect(s.summaries[0]).toMatchObject({ level: 'repository', id: '.', purpose: 'second', stale: false });
    expect(s.concepts.map((c) => c.name)).toEqual(['Invoice', 'Billing']);
  });

  it('the sidecar sits beside the atlas, and writing meaning never touches the atlas file', async () => {
    expect(meaningFileOf('/x/atlas/abc-123.db')).toBe('/x/atlas/abc-123.meaning.db');
    const { atlas, meaning } = await mapped();
    const sha = () => crypto.createHash('sha256').update(fs.readFileSync(atlas)).digest('hex');
    const before = { sha: sha(), mtime: fs.statSync(atlas).mtimeMs };
    summarizeAll(atlas, meaning);
    meaningState(atlas, meaning);
    expect({ sha: sha(), mtime: fs.statSync(atlas).mtimeMs }).toEqual(before);
    expect(fs.existsSync(meaning)).toBe(true);
  });
});
