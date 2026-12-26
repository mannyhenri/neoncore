import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

/**
 * No full-screen overlay may render in place inside a `.bridge-panel`.
 *
 * `.bridge .bridge-panel` carries a `clip-path` (the chamfered corners, index.css). A
 * clip-path clips EVERY descendant, `position: fixed` included, so a `fixed inset-0`
 * modal rendered inside the panel is cut to the panel's box. With projects listed the
 * console panel is tall and the cut goes unnoticed. With none it is a short box, and
 * the New project modal showed only its title, clipped behind the empty screen.
 *
 * SET-BASED: it finds every component App mounts inside a bridge panel, walks their
 * local imports transitively, and requires every `fixed inset-0` overlay in that
 * closure to live in a file that portals out (`createPortal` or `<Overlay>`). Fixing the one modal
 * the bug was reported against would leave the Tasks dialogs clipped the same way.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC_DIR = resolve(HERE, '..');
const APP = readFileSync(resolve(SRC_DIR, 'App.tsx'), 'utf8');

/** Components App renders directly inside a `bridge-panel` div. */
function panelRoots(): string[] {
  const roots = new Set<string>();
  const re = /className="bridge-panel[^"]*"[^>]*>\s*<([A-Z]\w*)/g;
  for (const m of APP.matchAll(re)) roots.add(m[1]);
  return [...roots];
}

/** Resolve the file App imports a component from. */
function fileOfAppImport(name: string): string {
  const re = new RegExp(`import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*'(\\.[^']+)'`);
  const m = APP.match(re);
  if (!m) throw new Error(`App.tsx does not import ${name}`);
  return resolveLocal(SRC_DIR, m[1]);
}

function resolveLocal(fromDir: string, spec: string): string {
  for (const ext of ['.tsx', '.ts', '/index.tsx', '/index.ts', '']) {
    const p = resolve(fromDir, spec + ext);
    if (existsSync(p) && !p.endsWith('/')) { try { readFileSync(p); return p; } catch { /* dir */ } }
  }
  throw new Error(`cannot resolve ${spec} from ${fromDir}`);
}

/** Every local .tsx file reachable by import from the roots. */
function closure(start: string[]): string[] {
  const seen = new Set<string>();
  const stack = [...start];
  while (stack.length) {
    const f = stack.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/from\s+'(\.[^']+)'/g)) {
      try {
        const dep = resolveLocal(dirname(f), m[1]);
        if (dep.endsWith('.tsx')) stack.push(dep);
      } catch { /* non-code import (css, json) */ }
    }
  }
  return [...seen];
}

describe('overlays inside a bridge panel escape its clip-path', () => {
  const roots = panelRoots();
  const files = closure(roots.map(fileOfAppImport));
  const overlayFiles = files.filter((f) => /className="[^"]*\bfixed inset-0\b/.test(readFileSync(f, 'utf8')));

  it('finds the panels and the overlays they can open', () => {
    expect(roots).toEqual(expect.arrayContaining(['ProjectPicker', 'ProjectsWorkspace', 'TasksPage', 'WorkflowPanel', 'ReportingPage']));
    // The two files that rendered in place when this test was written. Pinned, so a matcher
    // that stops seeing them cannot quietly turn this into a pass.
    const rel = overlayFiles.map((f) => f.slice(SRC_DIR.length + 1));
    expect(rel).toEqual(expect.arrayContaining(['components/ProjectParts.tsx', 'components/TasksPage.tsx']));
  });

  it.each(overlayFiles.map((f) => [f.slice(SRC_DIR.length + 1), f]))('%s portals its overlay to <body>', (_rel, f) => {
    // Either portals directly, or wraps the overlay in <Overlay> (components/Overlay.tsx portals to body).
    expect(readFileSync(f, 'utf8')).toMatch(/createPortal\(|<Overlay>/);
  });
});
