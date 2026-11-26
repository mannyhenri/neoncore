/**
 * PLANNING A MEANING RUN — which pending items go in which batch, bottom-up, and the estimate shown
 * before anything runs (docs/codeatlas-meaning/plan.md).
 *
 *   phase 1  files: each file that has a pending file or function item is one unit — the file's
 *            whole source is quoted once, its pending functions ride with it. Units are packed in
 *            path order until BATCH_TOKEN_BUDGET; a file bigger than the budget goes alone.
 *   phase 2  folders, deepest first, one depth at a time (a folder's subfolders are one level
 *            deeper, so they are always done by then); packed the same way.
 *   phase 3  the repository, alone and last (it also carries the business concepts).
 *
 * Estimate (estimates, not promises — documented constants):
 *   a file unit       ceil(source chars / 4)
 *   a folder / repo   CHILD_TOKENS per child summary it quotes
 *   minutes           batches × BATCH_MINUTES
 * The prompt's real `tokens` is counted at dispatch from the quoted text (prompt.ts); the cap is
 * held to that.
 */
import { itemKey, parentOf, REPOSITORY_ID, type Item } from './meaning-types.js';

export const BATCH_TOKEN_BUDGET = 24_000;
export const CHILD_TOKENS = 120;
export const BATCH_MINUTES = 1.5;

export type PlanItem = Item;
export interface PlannedBatch {
  items: PlanItem[];
  /** Files whose source the batch quotes. */
  files: string[];
  /** Children (as item keys) whose summaries the batch quotes — every child of its folders / repository. */
  children: string[];
  estTokens: number;
}
export interface PlanInput { all: PlanItem[]; pending: PlanItem[]; fileChars: Map<string, number>; budget?: number }

export function childrenOf(all: PlanItem[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const c of all) {
    if (c.level !== 'file' && c.level !== 'folder') continue;
    const p = parentOf(c.id);
    let l = out.get(p); if (!l) out.set(p, (l = [])); l.push(itemKey(c));
  }
  return out;
}

export function planBatches({ all, pending, fileChars, budget = BATCH_TOKEN_BUDGET }: PlanInput): PlannedBatch[] {
  const batches: PlannedBatch[] = [];
  let cur: PlannedBatch | null = null;
  const flush = () => { if (cur && cur.items.length) batches.push(cur); cur = null; };
  const add = (u: PlannedBatch) => {
    if (cur && cur.estTokens + u.estTokens > budget) flush();
    if (!cur) cur = { items: [], files: [], children: [], estTokens: 0 };
    cur.items.push(...u.items); cur.files.push(...u.files); cur.children.push(...u.children); cur.estTokens += u.estTokens;
  };

  // Phase 1: files with their functions.
  const byFile = new Map<string, PlanItem[]>();
  for (const i of pending) {
    if (i.level !== 'file' && i.level !== 'function') continue;
    const f = i.level === 'file' ? i.id : i.id.split('#')[0];
    let l = byFile.get(f); if (!l) byFile.set(f, (l = [])); l.push(i);
  }
  for (const f of [...byFile.keys()].sort()) {
    const items = byFile.get(f)!.sort((a, b) => (a.level === b.level ? a.id.localeCompare(b.id) : a.level === 'file' ? -1 : 1));
    add({ items, files: [f], children: [], estTokens: Math.max(1, Math.ceil((fileChars.get(f) ?? 0) / 4)) });
  }
  flush();

  // Phase 2: folders, one depth at a time, deepest first.
  const kids = childrenOf(all);
  const folders = pending.filter((i) => i.level === 'folder');
  const depths = [...new Set(folders.map((f) => f.id.split('/').length))].sort((a, b) => b - a);
  for (const d of depths) {
    for (const f of folders.filter((x) => x.id.split('/').length === d).sort((a, b) => a.id.localeCompare(b.id))) {
      const children = kids.get(f.id) ?? [];
      add({ items: [f], files: [], children, estTokens: Math.max(1, children.length * CHILD_TOKENS) });
    }
    flush();
  }

  // Phase 3: the repository, alone.
  const repo = pending.find((i) => i.level === 'repository');
  if (repo) {
    const children = kids.get(REPOSITORY_ID) ?? [];
    batches.push({ items: [repo], files: [], children, estTokens: Math.max(1, children.length * CHILD_TOKENS) });
  }
  return batches;
}

export interface RunEstimate {
  items: { functions: number; files: number; folders: number; repository: number };
  estimatedTokens: number;
  estimatedMinutes: number;
  batches: number;
}

export function estimateRun(input: PlanInput): RunEstimate {
  const batches = planBatches(input);
  const n = (l: Item['level']) => input.pending.filter((i) => i.level === l).length;
  return {
    items: { functions: n('function'), files: n('file'), folders: n('folder'), repository: n('repository') },
    estimatedTokens: batches.reduce((s, b) => s + b.estTokens, 0),
    estimatedMinutes: Math.round(batches.length * BATCH_MINUTES * 10) / 10,
    batches: batches.length,
  };
}
