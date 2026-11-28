/**
 * A CHANGE, AS CHANGED SYMBOLS AND FILES (docs/codeatlas-impact/plan.md D3, D4).
 *   symbol / file   taken as given, when the map has it
 *   diff            a pasted unified diff, read with its OLD-side line ranges (the map is of the base)
 *   range           `A...B` or `A..B`: a tree-to-tree `git diff -U0`, old-side lines. Tree diffs never
 *                   apply clean filters; --no-ext-diff, --no-textconv and diff.external= keep every
 *                   repo-configured diff program from running (gitRead adds hooks/fsmonitor off).
 *   workingTree     NO `git diff` against the working tree — that would run the repo's clean filters.
 *                   The HEAD blob of each changed source file comes from `git cat-file blob` (raw bytes,
 *                   no filters), the new text from disk, and a JS Myers diff makes the hunks. Lines are
 *                   NEW-side when the map already holds the working tree (its fingerprint is the repo's
 *                   now), else old-side.
 * A hunk touches every symbol whose line..endLine overlaps it (a pure insertion: strictly inside); a hunk
 * touching no symbol stands for its file. Renames and deletions resolve by the old path; a new file is
 * not in the map: it is listed as changed, affects nothing, and gets a warning.
 */
import fs from 'node:fs';
import path from 'node:path';
import { gitRead } from './files.ts';
import { blobId, fingerprint, fingerprintKey } from './fingerprint.ts';
import { readImpactGraph } from './store.ts';
import type { ChangeInput } from './impact-types.ts';

export class ImpactInputError extends Error {}

export interface Hunk { oldStart: number; oldCount: number; newStart: number; newCount: number }
export interface FileDiff { oldPath: string | null; newPath: string | null; hunks: Hunk[] }

/** The largest pasted diff read (bytes). */
export const MAX_DIFF_BYTES = 5 * 1024 * 1024;
/** `rev...rev` or `rev..rev`: no spaces, no shell or option syntax, neither side starting with "-". */
const RANGE = /^([\w./@^~][\w./@^~-]*?)(\.{2,3})([\w./@^~][\w./@^~-]*)$/;

// ── parsing ───────────────────────────────────────────────────────────────────────────────────
function unquote(p: string): string {
  if (!p.startsWith('"')) return p;
  try { return JSON.parse(p.replace(/\\([0-7]{3})/g, (_, o) => `\\u${parseInt(o, 8).toString(16).padStart(4, '0')}`)); } catch { return p.slice(1, -1); }
}
function diffPath(raw: string): string | null {
  const p = unquote(raw.trim().replace(/\t.*$/, ''));
  if (p === '/dev/null') return null;
  return p.replace(/^[ab]\//, '');
}

/**
 * The file entries of a unified diff. Hunks are rebuilt from each hunk's BODY, so context lines (a
 * pasted diff usually has three around each change) never count: the result is numbered as
 * `git diff -U0` numbers it — a side with no lines names the line before.
 */
export function parseUnifiedDiff(text: string): FileDiff[] {
  const out: FileDiff[] = [];
  let cur: FileDiff | null = null;
  let sawMinus = false;
  // The hunk being read: next old/new line numbers and the lines it still holds.
  let oldLine = 0, newLine = 0, oldLeft = 0, newLeft = 0;
  let run: { oldStart: number; oldCount: number; newStart: number; newCount: number } | null = null;
  const start = () => { cur = { oldPath: null, newPath: null, hunks: [] }; out.push(cur); sawMinus = false; return cur; };
  const endRun = () => { if (run && cur) (cur as FileDiff).hunks.push(run); run = null; };
  const inBody = () => oldLeft > 0 || newLeft > 0;
  for (const line of text.split(/\r?\n/)) {
    if (inBody()) {
      const c = line[0];
      if (c === '\\') continue; // "\ No newline at end of file"
      if (c === '-' && oldLeft > 0) {
        if (!run) run = { oldStart: oldLine, oldCount: 0, newStart: newLine - 1, newCount: 0 };
        if (run.oldCount === 0) run.oldStart = oldLine;
        run.oldCount++; oldLine++; oldLeft--;
        continue;
      }
      if (c === '+' && newLeft > 0) {
        if (!run) run = { oldStart: oldLine - 1, oldCount: 0, newStart: newLine, newCount: 0 };
        if (run.newCount === 0) run.newStart = newLine;
        run.newCount++; newLine++; newLeft--;
        continue;
      }
      if ((c === ' ' || line === '') && oldLeft > 0 && newLeft > 0) { endRun(); oldLine++; newLine++; oldLeft--; newLeft--; continue; }
      endRun(); oldLeft = 0; newLeft = 0; // a malformed body: stop reading this hunk
    }
    endRun();
    if (line.startsWith('diff --git ')) { start(); continue; }
    if (line.startsWith('--- ')) {
      const f: FileDiff = cur && !(cur as FileDiff).hunks.length && !sawMinus ? cur : start();
      f.oldPath = diffPath(line.slice(4));
      sawMinus = true;
      continue;
    }
    if (line.startsWith('+++ ') && cur) { (cur as FileDiff).newPath = diffPath(line.slice(4)); continue; }
    if (line.startsWith('rename from ') && cur) { (cur as FileDiff).oldPath = line.slice(12); continue; }
    if (line.startsWith('rename to ') && cur) { (cur as FileDiff).newPath = line.slice(10); continue; }
    const h = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (h && cur) {
      oldLeft = h[2] === undefined ? 1 : +h[2];
      newLeft = h[4] === undefined ? 1 : +h[4];
      oldLine = oldLeft ? +h[1] : +h[1] + 1;
      newLine = newLeft ? +h[3] : +h[3] + 1;
    }
  }
  endRun();
  return out.filter((f) => f.oldPath !== null || f.newPath !== null);
}

// ── the line diff (Myers, O((N+M)·D)) ─────────────────────────────────────────────────────────
/** Hunks turning `a` into `b`, numbered as `git diff -U0` numbers them (a count-0 side: the line before). */
export function lineHunks(a: string[], b: string[]): Hunk[] {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const A = a.slice(pre, a.length - suf), B = b.slice(pre, b.length - suf);
  const n = A.length, m = B.length;
  if (!n && !m) return [];
  // ops over A/B: 'e' equal, 'd' delete from A, 'i' insert from B.
  const ops: ('e' | 'd' | 'i')[] = [];
  if (!n) ops.push(...Array<'i'>(m).fill('i'));
  else if (!m) ops.push(...Array<'d'>(n).fill('d'));
  else {
    const max = n + m, off = max;
    const v = new Int32Array(2 * max + 2);
    const trace: Int32Array[] = [];
    let found = false;
    for (let d = 0; d <= max && !found; d++) {
      trace.push(v.slice());
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
        let y = x - k;
        while (x < n && y < m && A[x] === B[y]) { x++; y++; }
        v[off + k] = x;
        if (x >= n && y >= m) { found = true; break; }
      }
    }
    trace.push(v.slice());
    let x = n, y = m;
    for (let d = trace.length - 2; d >= 0 && (x > 0 || y > 0); d--) {
      const vd = trace[d];
      const k = x - y;
      const prevK = k === -d || (k !== d && vd[off + k - 1] < vd[off + k + 1]) ? k + 1 : k - 1;
      const prevX = vd[off + prevK], prevY = prevX - prevK;
      while (x > prevX && y > prevY) { ops.push('e'); x--; y--; }
      if (d > 0) { if (x === prevX) { ops.push('i'); y--; } else { ops.push('d'); x--; } }
    }
    while (x > 0 && y > 0) { ops.push('e'); x--; y--; }
    ops.reverse();
  }
  const hunks: Hunk[] = [];
  let i = pre, j = pre; // 0-based positions in a, b
  for (let p = 0; p < ops.length;) {
    if (ops[p] === 'e') { i++; j++; p++; continue; }
    const oi = i, oj = j;
    while (p < ops.length && ops[p] !== 'e') { if (ops[p] === 'd') i++; else j++; p++; }
    const oldCount = i - oi, newCount = j - oj;
    hunks.push({ oldStart: oldCount ? oi + 1 : oi, oldCount, newStart: newCount ? oj + 1 : oj, newCount });
  }
  return hunks;
}

// ── resolving ─────────────────────────────────────────────────────────────────────────────────
type Side = 'old' | 'new';
interface SideRange { path: string; from: number; to: number; insertion: boolean }

function ranges(diffs: FileDiff[], side: Side): { ranges: SideRange[]; files: string[] } {
  const out: SideRange[] = [];
  const files: string[] = [];
  for (const f of diffs) {
    const p = side === 'old' ? (f.oldPath ?? f.newPath) : (f.newPath ?? f.oldPath);
    if (!p) continue;
    files.push(p);
    // A file absent on this side (new on the old side, deleted on the new side): the whole file.
    const absent = side === 'old' ? f.oldPath === null : f.newPath === null;
    if (absent) { out.push({ path: p, from: 1, to: Number.MAX_SAFE_INTEGER, insertion: false }); continue; }
    for (const h of f.hunks) {
      const start = side === 'old' ? h.oldStart : h.newStart, count = side === 'old' ? h.oldCount : h.newCount;
      out.push(count ? { path: p, from: start, to: start + count - 1, insertion: false } : { path: p, from: start, to: start + 1, insertion: true });
    }
  }
  return { ranges: out, files };
}

function changedFrom(atlasPath: string, diffs: FileDiff[], side: Side): { changed: string[]; warnings: string[] } {
  const graph = readImpactGraph(atlasPath);
  const mapped = new Set(graph.files.map((f) => f.path));
  const { ranges: rs, files } = ranges(diffs, side);
  const changed = new Set<string>();
  const warnings: string[] = [];
  for (const file of new Set(files)) {
    if (!mapped.has(file)) { changed.add(file); warnings.push(`${file} is not in the map (a new file, or not a source file): it is listed as changed and affects nothing.`); }
  }
  for (const r of rs) {
    if (!mapped.has(r.path)) continue;
    const hit = graph.symbols.filter((s) => s.file === r.path && (r.insertion ? s.line <= r.from && r.to <= s.endLine : s.line <= r.to && r.from <= s.endLine));
    if (hit.length) for (const s of hit) changed.add(s.id); else changed.add(r.path);
  }
  return { changed: [...changed].sort(), warnings };
}

/** The changed items of one change input, against a map. Throws ImpactInputError for a bad input. */
export async function resolveChange(atlasPath: string, repoPath: string, input: ChangeInput): Promise<{ changed: string[]; warnings: string[] }> {
  const keys = input && typeof input === 'object' ? Object.keys(input).filter((k) => ['symbol', 'file', 'workingTree', 'range', 'diff'].includes(k)) : [];
  if (keys.length !== 1) throw new ImpactInputError('give exactly one of: symbol, file, workingTree, range, diff');
  const graph = () => readImpactGraph(atlasPath);
  const i = input as Record<string, unknown>;

  if ('symbol' in i) {
    if (typeof i.symbol !== 'string' || !graph().symbols.some((s) => s.id === i.symbol)) throw new ImpactInputError(`${String(i.symbol)} is not a symbol in the map`);
    return { changed: [i.symbol], warnings: [] };
  }
  if ('file' in i) {
    if (typeof i.file !== 'string' || !graph().files.some((f) => f.path === i.file)) throw new ImpactInputError(`${String(i.file)} is not a file in the map`);
    return { changed: [i.file], warnings: [] };
  }
  if ('diff' in i) {
    if (typeof i.diff !== 'string' || !i.diff.trim()) throw new ImpactInputError('the diff is empty');
    if (Buffer.byteLength(i.diff) > MAX_DIFF_BYTES) throw new ImpactInputError(`the diff is over ${MAX_DIFF_BYTES} bytes`);
    const diffs = parseUnifiedDiff(i.diff);
    if (!diffs.length) throw new ImpactInputError('no file changes found in the diff');
    return changedFrom(atlasPath, diffs, 'old');
  }
  if ('range' in i) {
    const range = typeof i.range === 'string' ? i.range.trim() : '';
    if (!RANGE.test(range)) throw new ImpactInputError('the range must be <rev>...<rev> or <rev>..<rev>');
    let out: string;
    try {
      out = await gitRead(repoPath, ['-c', 'diff.external=', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '-U0', '-M', range, '--']);
    } catch (err) {
      throw new ImpactInputError(`git could not read ${range}: ${(err as Error).message.split('\n')[0]}`);
    }
    return changedFrom(atlasPath, parseUnifiedDiff(out), 'old');
  }
  if (i.workingTree !== true) throw new ImpactInputError('workingTree must be true');
  const diffs = await workingTreeDiffs(repoPath);
  const holds = graph().fingerprint === fingerprintKey(await fingerprint(repoPath));
  return changedFrom(atlasPath, diffs, holds ? 'new' : 'old');
}

/** The working tree against HEAD, without letting git compare contents (no filters run). */
async function workingTreeDiffs(repoPath: string): Promise<FileDiff[]> {
  const root = fs.realpathSync(repoPath);
  const head = new Map<string, string>();
  try {
    const listed = await gitRead(root, ['ls-tree', '-r', '-z', '--full-tree', 'HEAD']);
    for (const rec of listed.split('\0')) {
      const m = rec.match(/^\d+ blob ([0-9a-f]+)\t(.+)$/);
      if (m) head.set(m[2], m[1]);
    }
  } catch { /* no commit yet: everything is new */ }
  const onDisk = new Set((await gitRead(root, ['ls-files', '-co', '--exclude-standard', '-z'])).split('\0').filter(Boolean));
  const out: FileDiff[] = [];
  const split = (t: string) => (t === '' ? [] : t.replace(/\n$/, '').split('\n'));
  for (const file of [...new Set([...head.keys(), ...onDisk])].sort()) {
    const oid = head.get(file);
    const abs = path.join(root, file);
    let bytes: Buffer | null = null;
    try { const st = fs.lstatSync(abs); if (st.isFile()) bytes = fs.readFileSync(abs); } catch { bytes = null; }
    if (oid && bytes && blobId(bytes, oid.length) === oid) continue;
    if (!oid && !bytes) continue;
    const before = oid ? split(await gitRead(root, ['cat-file', 'blob', oid])) : [];
    const after = bytes ? split(bytes.toString('utf8')) : [];
    const hunks = lineHunks(before, after);
    if (!hunks.length && oid && bytes) continue;
    out.push({ oldPath: oid ? file : null, newPath: bytes ? file : null, hunks });
  }
  return out;
}
