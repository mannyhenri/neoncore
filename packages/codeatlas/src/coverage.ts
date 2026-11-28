/**
 * COVERAGE — read, never produced (docs/codeatlas-impact/plan.md D7). A coverage file the mapped repo
 * already has is read with fs; no test command and no code of the repo is ever run.
 *   where   a fixed list, no walk: coverage/lcov.info, lcov.info, coverage/*.lcov,
 *           coverage/coverage-final.json, coverage/coverage-summary.json — the first that yields data
 *   lcov    SF / DA records (FN, BRDA ignored); LF/LH when a file has no DA lines; a missing final
 *           end_of_record is tolerated
 *   istanbul coverage-final.json: a line's hits = the most hits of the statements spanning it;
 *           coverage-summary.json: a file's line pct only (applies to every line of that file)
 *   paths   absolute paths are made repo-relative (realpath on both sides); only mapped files count
 *   unknown a missing, unreadable, symlinked, oversized or malformed file — or one whose paths match no
 *           mapped file — gives null: "coverage unknown", never 0 %, never an error.
 */
import fs from 'node:fs';
import path from 'node:path';

const MAX_BYTES = 64 * 1024 * 1024;

export interface Coverage {
  /** Share (0..1) of the instrumented lines in [from, to] (inclusive) that never ran; null when none is instrumented. */
  uncoveredShare(file: string, range?: [number, number]): number | null;
}

interface FileCov { lines: Map<number, number>; pct: number | null }

/** The coverage of a mapped repo, or null when there is none to read. */
export function readCoverage(repoPath: string, mappedFiles: Set<string>): Coverage | null {
  let root: string;
  try { root = fs.realpathSync(repoPath); } catch { return null; }
  for (const candidate of candidates(root)) {
    const text = readPlain(candidate);
    if (text === null) continue;
    let files: Map<string, FileCov> | null = null;
    try {
      const base = path.basename(candidate);
      files = base === 'coverage-final.json' ? istanbulFinal(text) : base === 'coverage-summary.json' ? istanbulSummary(text) : lcov(text);
    } catch { files = null; }
    if (!files) continue;
    const mine = new Map<string, FileCov>();
    for (const [p, cov] of files) {
      const rel = relative(root, p);
      if (rel && mappedFiles.has(rel)) mine.set(rel, cov);
    }
    if (mine.size) return coverageOf(mine);
  }
  return null;
}

function candidates(root: string): string[] {
  const out = [path.join(root, 'coverage', 'lcov.info'), path.join(root, 'lcov.info')];
  try {
    for (const f of fs.readdirSync(path.join(root, 'coverage')).sort()) if (f.endsWith('.lcov')) out.push(path.join(root, 'coverage', f));
  } catch { /* no coverage folder */ }
  out.push(path.join(root, 'coverage', 'coverage-final.json'), path.join(root, 'coverage', 'coverage-summary.json'));
  return out;
}

/** A regular file (not a symlink), within size, read as UTF-8 — or null. */
function readPlain(file: string): string | null {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > MAX_BYTES) return null;
    return fs.readFileSync(file, 'utf8');
  } catch { return null; }
}

/** The real path of p, resolving its nearest existing folder when the file itself is gone. */
function realish(p: string): string {
  let head = p, tail = '';
  for (;;) {
    try { return path.join(fs.realpathSync(head), tail); } catch { /* not there: go up */ }
    const up = path.dirname(head);
    if (up === head) return p;
    tail = tail ? path.join(path.basename(head), tail) : path.basename(head);
    head = up;
  }
}

function relative(root: string, p: string): string | null {
  const norm = p.replace(/\\/g, '/');
  if (!path.isAbsolute(norm)) return path.posix.normalize(norm).replace(/^\.\//, '');
  const abs = realish(norm);
  const rel = path.relative(root, abs).split(path.sep).join('/');
  return rel.startsWith('..') || path.isAbsolute(rel) ? null : rel;
}

function lcov(text: string): Map<string, FileCov> | null {
  const out = new Map<string, FileCov>();
  let file: string | null = null;
  let cov: FileCov = { lines: new Map(), pct: null };
  let lf = 0, lh = 0, records = 0;
  const flush = () => {
    if (file !== null) {
      if (!cov.lines.size && lf > 0) cov.pct = (lh / lf) * 100;
      out.set(file, cov);
      records++;
    }
    file = null; cov = { lines: new Map(), pct: null }; lf = 0; lh = 0;
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('SF:')) { flush(); file = line.slice(3); }
    else if (line.startsWith('DA:') && file !== null) {
      const [ln, hits] = line.slice(3).split(',');
      const n = Number(ln), h = Number(hits);
      if (Number.isInteger(n) && Number.isFinite(h)) cov.lines.set(n, Math.max(cov.lines.get(n) ?? 0, h));
    }
    else if (line.startsWith('LF:')) lf = Number(line.slice(3)) || 0;
    else if (line.startsWith('LH:')) lh = Number(line.slice(3)) || 0;
    else if (line === 'end_of_record') flush();
  }
  flush();
  return records ? out : null;
}

function istanbulFinal(text: string): Map<string, FileCov> | null {
  const data = JSON.parse(text) as Record<string, { path?: string; statementMap?: Record<string, { start: { line: number }; end: { line: number } }>; s?: Record<string, number> }>;
  if (!data || typeof data !== 'object') return null;
  const out = new Map<string, FileCov>();
  for (const [key, f] of Object.entries(data)) {
    if (!f || typeof f !== 'object' || !f.statementMap || !f.s) continue;
    const lines = new Map<number, number>();
    for (const [id, loc] of Object.entries(f.statementMap)) {
      const hits = Number(f.s[id] ?? 0);
      for (let l = loc.start.line; l <= loc.end.line; l++) lines.set(l, Math.max(lines.get(l) ?? 0, hits));
    }
    out.set(typeof f.path === 'string' ? f.path : key, { lines, pct: null });
  }
  return out.size ? out : null;
}

function istanbulSummary(text: string): Map<string, FileCov> | null {
  const data = JSON.parse(text) as Record<string, { lines?: { pct?: number } }>;
  if (!data || typeof data !== 'object') return null;
  const out = new Map<string, FileCov>();
  for (const [key, f] of Object.entries(data)) {
    if (key === 'total' || typeof f?.lines?.pct !== 'number') continue;
    out.set(key, { lines: new Map(), pct: f.lines.pct });
  }
  return out.size ? out : null;
}

function coverageOf(files: Map<string, FileCov>): Coverage {
  return {
    uncoveredShare(file, range) {
      const cov = files.get(file);
      if (!cov) return null;
      if (cov.lines.size) {
        let total = 0, missed = 0;
        for (const [l, hits] of cov.lines) {
          if (range && (l < range[0] || l > range[1])) continue;
          total++;
          if (hits <= 0) missed++;
        }
        if (total) return missed / total;
      }
      return cov.pct === null ? null : Math.min(1, Math.max(0, 1 - cov.pct / 100));
    },
  };
}
