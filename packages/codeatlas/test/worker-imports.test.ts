/**
 * The worker's fingerprint job is the cost of every map open, so the worker's STATIC imports must not
 * reach the heavy engine (review P2: it used to load typescript, web-tree-sitter and better-sqlite3 —
 * 367 ms of a ~550 ms check). Map and records jobs load the engine with a dynamic import() instead.
 * SET-BASED: walks every module statically reachable from src/worker.ts.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const SRC = path.resolve(import.meta.dirname, '..', 'src');
const HEAVY = ['typescript', 'web-tree-sitter', 'better-sqlite3'];

/** Every package a module statically imports, following the package's own relative imports. */
function staticPackages(entry: string): { packages: Set<string>; modules: string[] } {
  const seen = new Set<string>(); const packages = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return; seen.add(file);
    const text = fs.readFileSync(file, 'utf8');
    // `import … from '…'` and `export … from '…'`, not `import('…')`; type-only imports are erased.
    for (const m of text.matchAll(/^\s*(import|export)\s+(?!type\b)[^;'"]*?\bfrom\s+['"]([^'"]+)['"]/gm)) {
      const spec = m[2];
      if (spec.startsWith('.')) visit(path.resolve(path.dirname(file), spec));
      else packages.add(spec.replace(/^node:/, 'node:'));
    }
  };
  visit(path.join(SRC, 'worker.ts'));
  return { packages, modules: [...seen].map((f) => path.relative(SRC, f)).sort() };
}

describe('worker static imports', () => {
  it('reach none of the heavy engine packages', () => {
    const { packages, modules } = staticPackages(path.join(SRC, 'worker.ts'));
    for (const heavy of HEAVY) expect([...packages], `${heavy} is statically reachable via ${modules.join(', ')}`).not.toContain(heavy);
    expect(modules).toContain('fingerprint.ts');
  });
});
