/**
 * THE HISTORY MINER — one read-only `git log` pass (GIT_OPTIONAL_LOCKS=0, through files.gitRead).
 *   churn       non-merge, non-bulk commits per CURRENT file, following renames back in time
 *   bulk        a commit touching more than `bulkLimit` files (lock files not counted) — a reformat or a
 *               vendored drop says nothing about how the code evolves, so it is left out of everything
 *   coupling    two current files changed together in ≥ minShared commits and in ≥ minCoupling of the
 *               busier file's commits (code-maat's idea, defaults tuned for small repos); hidden when the
 *               code does not link them (the caller says, from the resolved edges)
 *   hotspots    commits × complexity, highest first (Tornhill: change frequency × complexity)
 *   ownership   distinct authors (by email) per file, the main author's share, single-author files
 *   age         first and last commit time (unix seconds) per file
 * A shallow clone, a folder that is not a git repo and a repo with no commits all give a warning and
 * whatever history exists — never an error.
 */
import { gitRead, isGitRepo } from './files.ts';
import { rankHotspots, singleAuthorFiles } from './rank.ts';

export interface HistoryOptions {
  files: string[];                              // the repo's current source files
  complexity: Record<string, number>;           // per file
  linked: (a: string, b: string) => boolean;     // does the code link these two files?
  bulkLimit?: number;
  minShared?: number;
  minCoupling?: number;
  lockFiles?: RegExp;
}
export interface CommitRecord { sha: string; author: string; at: number; filesChanged: number; bulk: boolean }
export interface FileHistory { commits: number; authors: number; mainAuthorShare: number; firstSeen: number | null; lastChanged: number | null }
export interface CouplingRecord { a: string; b: string; together: number; support: number; hidden: boolean }
export interface History {
  isGit: boolean;
  shallow: boolean;
  warnings: string[];
  commits: CommitRecord[];
  changes: { sha: string; path: string }[];
  files: Record<string, FileHistory>;
  coupling: CouplingRecord[];
  hotspots: { file: string; score: number }[];
  singleAuthor: string[];
}

export const DEFAULT_LOCK_FILES = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb|poetry\.lock|Pipfile\.lock|Cargo\.lock|Gemfile\.lock|composer\.lock|go\.sum|uv\.lock)$/;

interface RawCommit { sha: string; author: string; at: number; paths: { path: string; renamedFrom?: string }[] }

async function readLog(root: string): Promise<RawCommit[]> {
  const out = await gitRead(root, ['-c', 'core.quotePath=false', 'log', '--no-merges', '-M', '--name-status', '--format=%x1e%H%x1f%ae%x1f%at']);
  const commits: RawCommit[] = [];
  for (const block of out.split('\x1e')) {
    if (!block.trim()) continue;
    const [head, ...rest] = block.split('\n');
    const [sha, author, at] = head.split('\x1f');
    const paths: RawCommit['paths'] = [];
    for (const line of rest) {
      if (!line.trim()) continue;
      const parts = line.split('\t');
      if (/^[RC]/.test(parts[0]) && parts.length >= 3) paths.push({ path: parts[2], renamedFrom: parts[0].startsWith('R') ? parts[1] : undefined });
      else if (parts.length >= 2) paths.push({ path: parts[1] });
    }
    commits.push({ sha, author, at: Number(at), paths });
  }
  return commits; // newest first
}

export async function mineHistory(root: string, opts: HistoryOptions): Promise<History> {
  const bulkLimit = opts.bulkLimit ?? 30;
  const minShared = opts.minShared ?? 3;
  const minCoupling = opts.minCoupling ?? 0.5;
  const lockFiles = opts.lockFiles ?? DEFAULT_LOCK_FILES;
  const current = new Set(opts.files);
  const warnings: string[] = [];
  const blankFile = (): FileHistory => ({ commits: 0, authors: 0, mainAuthorShare: 0, firstSeen: null, lastChanged: null });
  const empty = (isGit: boolean, shallow = false): History => ({
    isGit, shallow, warnings, commits: [], changes: [], coupling: [], singleAuthor: [],
    files: Object.fromEntries(opts.files.map((f) => [f, blankFile()])),
    hotspots: [],
  });

  if (!(await isGitRepo(root))) { warnings.push('not a git repository: there is no history (churn, coupling, ownership and age are empty)'); return empty(false); }
  const shallow = (await gitRead(root, ['rev-parse', '--is-shallow-repository'])).trim() === 'true';
  if (shallow) warnings.push('shallow clone: history is incomplete — churn, coupling, ownership and age only cover the commits that were fetched');
  let raw: RawCommit[];
  try { raw = await readLog(root); } catch (err) {
    if (/does not have any commits|bad default revision|unknown revision/i.test(String((err as { stderr?: string }).stderr ?? err))) { warnings.push('the repository has no commits yet: there is no history'); return empty(true, shallow); }
    throw err;
  }
  if (!raw.length) { warnings.push('the repository has no commits yet: there is no history'); return empty(true, shallow); }

  // Walk newest → oldest; a rename maps every older name onto the file's current name.
  const aliasOf = new Map<string, string>();
  const canonical = (p: string) => aliasOf.get(p) ?? p;
  const commits: CommitRecord[] = [];
  const changes: History['changes'] = [];
  const perFile = new Map<string, { commits: number; byAuthor: Map<string, number>; first: number; last: number }>();
  // Pairs counted by number (file index i < j → i * n + j): no string per pair on long histories.
  const indexOf = new Map(opts.files.map((f, i) => [f, i]));
  const n = opts.files.length;
  const pairCount = new Map<number, number>();

  for (const c of raw) {
    const touched = new Set<string>();
    let counted = 0;
    for (const p of c.paths) {
      const now = canonical(p.path);
      if (p.renamedFrom) aliasOf.set(p.renamedFrom, now);
      if (!lockFiles.test(p.path)) counted++;
      if (current.has(now)) touched.add(now);
    }
    const bulk = counted > bulkLimit;
    commits.push({ sha: c.sha, author: c.author, at: c.at, filesChanged: counted, bulk });
    for (const f of touched) changes.push({ sha: c.sha, path: f });
    if (bulk) continue;
    for (const f of touched) {
      let s = perFile.get(f);
      if (!s) perFile.set(f, (s = { commits: 0, byAuthor: new Map(), first: c.at, last: c.at }));
      s.commits++;
      s.byAuthor.set(c.author, (s.byAuthor.get(c.author) ?? 0) + 1);
      s.first = Math.min(s.first, c.at); s.last = Math.max(s.last, c.at);
    }
    const list = [...touched].map((f) => indexOf.get(f)!).sort((x, y) => x - y);
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const k = list[i] * n + list[j];
      pairCount.set(k, (pairCount.get(k) ?? 0) + 1);
    }
  }

  const files: Record<string, FileHistory> = {};
  for (const f of opts.files) {
    const s = perFile.get(f);
    files[f] = s
      ? { commits: s.commits, authors: s.byAuthor.size, mainAuthorShare: Math.max(...s.byAuthor.values()) / s.commits, firstSeen: s.first, lastChanged: s.last }
      : blankFile();
  }
  const coupling: CouplingRecord[] = [];
  for (const [k, together] of pairCount) {
    if (together < minShared) continue;
    const x = opts.files[Math.floor(k / n)]; const y = opts.files[k % n];
    const [a, b] = x < y ? [x, y] : [y, x];
    const support = together / Math.max(files[a].commits, files[b].commits);
    if (support < minCoupling) continue;
    coupling.push({ a, b, together, support, hidden: !opts.linked(a, b) });
  }
  coupling.sort((x, y) => y.support - x.support || y.together - x.together || `${x.a} ${x.b}`.localeCompare(`${y.a} ${y.b}`));

  return {
    isGit: true, shallow, warnings, commits, changes, files, coupling,
    hotspots: rankHotspots(opts.files.map((f) => ({ file: f, commits: files[f].commits, complexity: opts.complexity[f] ?? 1 }))),
    singleAuthor: singleAuthorFiles(opts.files.map((f) => ({ file: f, authors: files[f].authors }))),
  };
}
