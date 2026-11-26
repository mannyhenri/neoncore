/**
 * Planning a meaning run (docs/codeatlas-meaning/plan.md): bottom-up batches and the estimate.
 * Checked over a SET of map shapes — the 3-file practice repo, 40 files in nested folders under a
 * small budget, one oversize file, only a stale chain pending (AC-4), a pending function whose file
 * is not pending, and nothing pending:
 *   every pending item exactly once · a function rides with its file · a folder comes after every
 *   batch holding its pending children · the repository comes alone and last · a batch stays within
 *   the budget unless it is one file on its own · batches hold several items
 *   estimate: exact counts per level; tokens and minutes > 0 when anything is pending, 0 when not
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BATCH_TOKEN_BUDGET, estimateRun, planBatches, type PlanItem } from '../src/lib/atlas/meaning-plan.ts';

type Shape = { name: string; files: Record<string, number>; functions: string[]; pending?: (all: PlanItem[]) => PlanItem[]; budget?: number };
const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '.');

function itemsOf(s: Shape): PlanItem[] {
  const out: PlanItem[] = s.functions.map((id) => ({ level: 'function', id }));
  const folders = new Set<string>();
  for (const f of Object.keys(s.files)) { out.push({ level: 'file', id: f }); for (let d = parentOf(f); d !== '.'; d = parentOf(d)) folders.add(d); }
  for (const d of folders) out.push({ level: 'folder', id: d });
  out.push({ level: 'repository', id: '.' });
  return out;
}
const many: Record<string, number> = {};
for (let i = 0; i < 40; i++) many[`pkg/m${i % 4}/sub${i % 2}/f${i}.ts`] = 900 + i * 13;

const SHAPES: Shape[] = [
  { name: 'practice repo', files: { 'src/a.ts': 120, 'src/deep/d.ts': 90, 'lib/b.ts': 100 }, functions: ['src/a.ts#foo', 'src/a.ts#bar', 'src/deep/d.ts#deepThing', 'lib/b.ts#invoiceTotal'] },
  { name: '40 nested files, small budget', files: many, functions: Object.keys(many).map((f) => `${f}#fn`), budget: 2000 },
  { name: 'one oversize file', files: { 'a/huge.ts': 400_000, 'a/small.ts': 100, 'b/c.ts': 100 }, functions: ['a/huge.ts#h', 'a/small.ts#s'] },
  { name: 'stale chain only', files: { 'src/a.ts': 120, 'src/deep/d.ts': 90, 'lib/b.ts': 100 }, functions: ['src/a.ts#foo', 'src/a.ts#bar'],
    pending: (all) => all.filter((i) => ['function src/a.ts#foo', 'file src/a.ts', 'folder src', 'repository .'].includes(`${i.level} ${i.id}`)) },
  { name: 'a function pending without its file', files: { 'src/a.ts': 120, 'lib/b.ts': 100 }, functions: ['src/a.ts#foo'],
    pending: (all) => all.filter((i) => i.id === 'src/a.ts#foo') },
];

test('batches are bottom-up, complete, packed and within budget — for every shape', () => {
  for (const s of SHAPES) {
    const all = itemsOf(s);
    const pending = s.pending ? s.pending(all) : all;
    const budget = s.budget ?? BATCH_TOKEN_BUDGET;
    const batches = planBatches({ all, pending, fileChars: new Map(Object.entries(s.files)), budget });
    const flat = batches.flatMap((b) => b.items.map((i) => `${i.level} ${i.id}`));
    assert.deepEqual([...flat].sort(), pending.map((i) => `${i.level} ${i.id}`).sort(), `${s.name}: every pending item once`);
    const at = new Map<string, number>();
    batches.forEach((b, n) => b.items.forEach((i) => at.set(`${i.level} ${i.id}`, n)));
    for (const b of batches) {
      for (const i of b.items) {
        if (i.level === 'function') {
          const file = i.id.split('#')[0];
          if (at.has(`file ${file}`)) assert.equal(at.get(`file ${file}`), at.get(`function ${i.id}`), `${s.name}: ${i.id} not with its file`);
          assert.ok(b.files.includes(file), `${s.name}: ${i.id}'s batch does not quote ${file}`);
        }
        if (i.level === 'folder' || i.level === 'repository') {
          const kids = all.filter((c) => (c.level === 'file' || c.level === 'folder') && parentOf(c.id) === i.id);
          for (const k of kids) if (at.has(`${k.level} ${k.id}`)) assert.ok(at.get(`${k.level} ${k.id}`)! < at.get(`${i.level} ${i.id}`)!, `${s.name}: ${i.id} before its child ${k.id}`);
          for (const k of kids) assert.ok(b.children.includes(`${k.level} ${k.id}`), `${s.name}: ${i.id}'s batch does not quote its child ${k.id}`);
        }
      }
      const parents = b.items.filter((i) => i.level === 'folder' || i.level === 'repository');
      const allKids = new Set(parents.flatMap((p) => all.filter((c) => (c.level === 'file' || c.level === 'folder') && parentOf(c.id) === p.id).map((c) => `${c.level} ${c.id}`)));
      assert.deepEqual([...b.children].sort(), [...allKids].sort(), `${s.name}: a batch quotes exactly its parents' children`);
      assert.ok(b.estTokens > 0, `${s.name}: a batch with no tokens`);
      const oneFile = b.files.length === 1 && b.items.every((i) => i.level === 'file' || i.level === 'function');
      if (!oneFile) assert.ok(b.estTokens <= budget, `${s.name}: a batch of ${b.estTokens} > ${budget}`);
    }
    if (pending.some((i) => i.level === 'repository')) {
      const last = batches[batches.length - 1];
      assert.deepEqual(last.items.map((i) => i.level), ['repository'], `${s.name}: the repository alone and last`);
    }
    if (pending.length > 3) assert.ok(batches.length < pending.length, `${s.name}: ${batches.length} batches for ${pending.length} items`);
  }
});

test('the oversize file travels alone', () => {
  const s = SHAPES[2];
  const all = itemsOf(s);
  const batches = planBatches({ all, pending: all, fileChars: new Map(Object.entries(s.files)), budget: BATCH_TOKEN_BUDGET });
  const huge = batches.find((b) => b.files.includes('a/huge.ts'))!;
  assert.deepEqual(huge.files, ['a/huge.ts']);
});

test('the estimate: exact counts per level; tokens and minutes > 0, or 0 with nothing pending', () => {
  for (const s of SHAPES) {
    const all = itemsOf(s);
    const pending = s.pending ? s.pending(all) : all;
    const e = estimateRun({ all, pending, fileChars: new Map(Object.entries(s.files)), budget: s.budget ?? BATCH_TOKEN_BUDGET });
    const n = (l: string) => pending.filter((i) => i.level === l).length;
    assert.deepEqual(e.items, { functions: n('function'), files: n('file'), folders: n('folder'), repository: n('repository') }, s.name);
    assert.ok(e.estimatedTokens > 0 && e.estimatedMinutes > 0, s.name);
    assert.ok(e.batches >= 1);
  }
  const all = itemsOf(SHAPES[0]);
  const none = estimateRun({ all, pending: [], fileChars: new Map(), budget: BATCH_TOKEN_BUDGET });
  assert.deepEqual(none, { items: { functions: 0, files: 0, folders: 0, repository: 0 }, estimatedTokens: 0, estimatedMinutes: 0, batches: 0 });
});
