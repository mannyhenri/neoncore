/**
 * A DESIGN MADE ELSEWHERE — not every design is drawn by a cartridge. A page made outside NeonCore
 * (a whole app drawn in another tool, a style guide, an architecture diagram) is loaded into the
 * Design stage as an HTML file, and from then on it is kept, shown and committed like the rest.
 *
 * LOAD_TARGETS is every item a page can be loaded into:
 *   app           a page of the whole app, kept beside the screens drawn feature by feature
 *   system        a page of the design system, kept beside the one built here
 *   architecture  THE architecture page (there is one; loading replaces it)
 *   feature       one feature's screen: it becomes the feature's blueprint, waiting for review (lib/mockups.ts)
 *
 * A loaded page is shown sandboxed and kept without anything that runs (the same rule as a page a
 * cartridge submits), so a page that draws itself with JavaScript shows empty: the person is told.
 */
import { randomUUID } from 'crypto';
import db from '../db.js';
import { stripActive } from './project-import.js';
import { slugify } from './goal-pilot.js';

export const LOAD_TARGETS = ['app', 'system', 'architecture', 'feature'] as const;
export type LoadTarget = (typeof LOAD_TARGETS)[number];
/** The targets that hold several pages, each under its own name. */
export const PAGE_PARTS = ['app', 'system'] as const;
export type PagePart = (typeof PAGE_PARTS)[number];
/** A design exported from another tool carries its styles and pictures inline: far larger than a drawn mockup. */
export const MAX_LOADED_CHARS = 4_000_000;
export const MAX_PAGES_PER_PART = 40;

export class DesignPageError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

db.exec(`
  CREATE TABLE IF NOT EXISTS design_pages (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    part TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    slug TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT '',
    html TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_design_pages_project ON design_pages(project_id);
`);

/** Without the page: what lists carry. `slug` is its file name in the repo, unique within its part. */
export interface DesignPage { id: string; projectId: string; part: PagePart; name: string; slug: string; source: string; size: number; createdAt: string }
export interface LoadedPage { html: string; name: string; source: string; notes: string[] }

/** The body of a load, checked: `{ name, html }` becomes a static page, or the reason it is refused. */
export function cleanLoaded(raw: unknown): LoadedPage {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const rawHtml = typeof r.html === 'string' ? r.html.trim() : '';
  if (!rawHtml) throw new DesignPageError('"html" is required: the content of one HTML file');
  if (rawHtml.length > MAX_LOADED_CHARS) throw new DesignPageError(`the page is ${rawHtml.length} characters: keep it under ${MAX_LOADED_CHARS}`);
  if (!/<[a-z][\s\S]*>/i.test(rawHtml)) throw new DesignPageError('this is not an HTML page');
  const stripped: string[] = [];
  const html = stripActive(rawHtml, stripped).trim();
  if (!/<[a-z][\s\S]*>/i.test(html)) throw new DesignPageError('nothing left to show: the file holds only scripts, and a loaded page is kept as a static page');
  const notes = stripped.length ? ['Scripts and embeds were removed: the page is kept as a static page. A part that was drawn by JavaScript shows empty.'] : [];
  const source = (typeof r.name === 'string' ? r.name : '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 200);
  const name = source.replace(/^.*[\\/]/, '').replace(/\.html?$/i, '').trim().slice(0, 120) || 'Loaded page';
  return { html, name, source, notes };
}

function requireProject(projectId: string): void {
  if (!db.prepare('SELECT 1 FROM projects WHERE id = ?').get(projectId)) throw new DesignPageError('Project not found', 404);
}

/** The project's loaded pages, oldest first. */
export function listDesignPages(projectId: string): DesignPage[] {
  const rows = db.prepare('SELECT id, project_id, part, name, slug, source, LENGTH(html) AS size, created_at FROM design_pages WHERE project_id = ? ORDER BY created_at, rowid').all(projectId) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id as string, projectId: r.project_id as string, part: r.part as PagePart, name: r.name as string, slug: r.slug as string,
    source: r.source as string, size: Number(r.size) || 0, createdAt: r.created_at as string,
  }));
}

export function designPageHtml(id: string): string {
  const r = db.prepare('SELECT html FROM design_pages WHERE id = ?').get(id) as { html: string } | undefined;
  return r?.html ?? '';
}

export function addDesignPage(projectId: string, part: PagePart, raw: unknown): { page: DesignPage; notes: string[] } {
  requireProject(projectId);
  const loaded = cleanLoaded(raw);
  const have = (db.prepare('SELECT COUNT(*) AS c FROM design_pages WHERE project_id = ? AND part = ?').get(projectId, part) as { c: number }).c;
  if (have >= MAX_PAGES_PER_PART) throw new DesignPageError(`this part holds at most ${MAX_PAGES_PER_PART} loaded pages: remove one first`);
  // Its file name in the repo is settled once: two pages with one name get -2, -3…, and removing one renames no other.
  const taken = new Set((db.prepare('SELECT slug FROM design_pages WHERE project_id = ? AND part = ?').all(projectId, part) as { slug: string }[]).map((r) => r.slug));
  const base = slugify(loaded.name) || 'page';
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  const id = randomUUID();
  db.prepare('INSERT INTO design_pages (id, project_id, part, name, slug, source, html, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, projectId, part, loaded.name, slug, loaded.source, loaded.html, new Date().toISOString());
  return { page: listDesignPages(projectId).find((p) => p.id === id)!, notes: loaded.notes };
}

export function removeDesignPage(projectId: string, id: string): void {
  const done = db.prepare('DELETE FROM design_pages WHERE id = ? AND project_id = ?').run(id, projectId);
  if (done.changes === 0) throw new DesignPageError('That page is not in this project', 404);
}

/** The architecture page is one page: a loaded one takes the place of the generated one, and reads as current. */
export function loadArchitecturePage(projectId: string, raw: unknown): { notes: string[] } {
  requireProject(projectId);
  const loaded = cleanLoaded(raw);
  db.prepare('UPDATE projects SET architecture_html = ?, architecture_html_notes = architecture, updated_at = ? WHERE id = ?')
    .run(loaded.html, new Date().toISOString(), projectId);
  return { notes: loaded.notes };
}
