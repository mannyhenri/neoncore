/**
 * A1 — the package's pinned foundation works on this Node: the parser runtime and all four grammars
 * load, the TypeScript compiler is the pinned 5.9.3 (the 7.x API is different), SQLite opens, and the
 * package exports the locked entry points.
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
/** A package's installed version, read from disk (web-tree-sitter does not export its package.json). */
function versionOf(name: string): string {
  let dir = path.dirname(require.resolve(name));
  while (!fs.existsSync(path.join(dir, 'package.json')) || JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).name !== name) {
    const up = path.dirname(dir);
    if (up === dir) throw new Error(`no package.json for ${name}`);
    dir = up;
  }
  return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
}
const GRAMMARS = ['typescript', 'tsx', 'javascript', 'python'] as const;

describe('codeatlas foundation', () => {
  it('pins web-tree-sitter 0.25.10 and tree-sitter-wasms 0.1.13', () => {
    expect(versionOf('web-tree-sitter')).toBe('0.25.10');
    expect(require('tree-sitter-wasms/package.json').version).toBe('0.1.13'); // its "main" is broken; its package.json is exported
  });

  it('loads every grammar the plugins need, at a supported ABI', async () => {
    const { Parser, Language } = await import('web-tree-sitter');
    await Parser.init();
    const dir = path.join(path.dirname(require.resolve('tree-sitter-wasms/package.json')), 'out');
    for (const g of GRAMMARS) {
      const lang = await Language.load(path.join(dir, `tree-sitter-${g}.wasm`));
      const parser = new Parser();
      parser.setLanguage(lang);
      const tree = parser.parse(g === 'python' ? 'def f():\n    return 1\n' : 'function f() { return 1; }')!;
      expect(tree.rootNode.hasError, g).toBe(false);
      tree.delete();
    }
  });

  it('a grammar file that does not exist is an error, not a silent empty parser', async () => {
    const { Parser, Language } = await import('web-tree-sitter');
    await Parser.init();
    await expect(Language.load('/no/such/grammar.wasm')).rejects.toBeTruthy();
  });

  it('pins typescript 5.9.3', async () => {
    const ts = (await import('typescript')).default;
    expect(ts.version).toBe('5.9.3');
  });

  it('opens SQLite', async () => {
    const Database = (await import('better-sqlite3')).default;
    const db = new Database(':memory:');
    expect(db.prepare('select 1 as one').get()).toEqual({ one: 1 });
    db.close();
  });

  it('exports the locked entry points', async () => {
    const mod = await import('../src/index.ts');
    expect(typeof mod.indexRepo).toBe('function');
    expect(typeof mod.readAtlas).toBe('function');
  });
});
