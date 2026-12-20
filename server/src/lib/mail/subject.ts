/**
 * READING A SUBJECT LINE — `<Project> Bug: title` or `<Project> Feature: title` (docs/plans/email-intake.md).
 *
 * The project is found by, in this order: another name given to it in the settings · its exact
 * name · the only project whose name starts that way · the only project within two slips of the
 * keyboard ("Interlal" → Interlag). Anything else is NOT filed — a wrong guess would put a bug in
 * front of the wrong repository's cartridge.
 */

export interface ProjectName { id: string; name: string }

export type Routed =
  | { ok: true; kind: 'bug' | 'feature'; project: ProjectName; title: string; typed: string }
  | { ok: false; reason: string; title: string };

const FORWARDED = /^\s*(?:re|fwd?|fw|tr|rv|aw|wg)\s*:\s*/i;
const SHAPE = /^\s*(.*?)\s*\b(bug|feature request|feature|task)\b\s*[:\-–—]\s*(.*)$/i;

const plain = (s: string) => s.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '');

/** The subject as its sender first wrote it: without the "Re:" and "Fwd:" mail programs add. */
export function bareSubject(subject: string): string {
  let s = String(subject ?? '').replace(/\s+/g, ' ').trim();
  while (FORWARDED.test(s)) s = s.replace(FORWARDED, '');
  return s;
}

/** How many single slips (a wrong, missing, extra or swapped letter) turn `a` into `b`. */
export function slips(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** The project a typed name means, or why none can be picked. */
export function findProject(typed: string, projects: ProjectName[], aliases: Record<string, string> = {}): { project: ProjectName } | { reason: string } {
  const want = plain(typed);
  const list = (ps: ProjectName[]) => ps.map((p) => p.name).join(', ');
  if (!want) return { reason: 'the subject does not name a project' };
  for (const [alias, id] of Object.entries(aliases)) {
    const p = plain(alias) === want ? projects.find((x) => x.id === id) : undefined;
    if (p) return { project: p };
  }
  const exact = projects.filter((p) => plain(p.name) === want);
  if (exact.length === 1) return { project: exact[0] };
  if (exact.length > 1) return { reason: `"${typed}" could be more than one project (${list(exact)})` };
  const starts = want.length >= 3 ? projects.filter((p) => plain(p.name).startsWith(want)) : [];
  if (starts.length === 1) return { project: starts[0] };
  if (starts.length > 1) return { reason: `"${typed}" could be more than one project (${list(starts)})` };
  const near = want.length >= 5 ? projects.filter((p) => slips(want, plain(p.name)) <= 2) : [];
  if (near.length === 1) return { project: near[0] };
  if (near.length > 1) return { reason: `"${typed}" could be more than one project (${list(near)})` };
  return { reason: `no project is called "${typed}"` };
}

export function routeSubject(subject: string, projects: ProjectName[], aliases: Record<string, string> = {}): Routed {
  const bare = bareSubject(subject);
  const m = SHAPE.exec(bare);
  if (!m) return { ok: false, reason: 'the subject has neither "Bug:" nor "Feature:"', title: bare };
  const typed = m[1].replace(/^[\[(]\s*|\s*[\])]\s*$/g, '').replace(/[\s:\-–—]+$/, '').trim();
  const kind = m[2].toLowerCase() === 'bug' ? 'bug' as const : 'feature' as const;
  const title = m[3].trim();
  const found = findProject(typed, projects, aliases);
  if ('reason' in found) return { ok: false, reason: found.reason, title: title || bare };
  if (!title) return { ok: false, reason: `there is nothing after "${m[2]}:" in the subject`, title: bare };
  return { ok: true, kind, project: found.project, title: title.slice(0, 200), typed };
}
