/**
 * A4 — the TS/JS plugin. Each rule of plugin.ts, iterated on repos with answers known in advance:
 *   symbols   functions, classes, methods, exported variables (locals and parameters are not)
 *   import    relative specifiers only, to the file TS resolves (a .js specifier reaches the .ts file)
 *   call      resolved when the target's declaration is a recorded symbol; external when it is
 *             declared outside the repo (lib, a bare-specifier import, an undeclared global);
 *             unresolved otherwise (element access, parameters, locals) — never guessed
 *   inherit   `extends` a repo class
 *   reference a non-call use of another repo symbol
 *   module scope  a use outside any symbol comes from the file id
 * plus: the same repo, the same edges every time; complexity counts decisions.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadProject } from '../src/project.ts';
import { typescriptPlugin } from '../src/plugins/typescript.ts';
import type { EdgeRecord } from '../src/plugin.ts';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-ts-')));
function repo(files: Record<string, string>): string {
  const root = tmp();
  for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); }
  return root;
}
const key = (e: EdgeRecord) => `${e.kind} ${e.from} -> ${e.certainty === 'unresolved' ? '?' : e.to}`;
async function analyse(root: string) {
  const project = await loadProject(root);
  const facts = project.files.map((f) => project.facts(f)).filter((x) => x && x.language === 'ts');
  const result = await typescriptPlugin.resolve(project, new Set(project.files));
  return { symbols: Object.fromEntries(facts.flatMap((f) => f!.symbols.map((s) => [s.id, s.kind]))), facts, edges: result.edges, keys: result.edges.map(key).sort(), external: result.externalCalls };
}

const MINI = {
  'tsconfig.json': JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', allowJs: true, strict: true } }),
  'src/util.ts': "export const LIMIT = 3;\nexport function helper(x: number): number { return x + LIMIT; }\nexport class Base {\n  greet(): string { return 'hi'; }\n}\n",
  'src/legacy.js': 'export function old() { return 1; }\n',
  'src/main.ts': "import { helper, Base } from './util';\nimport { old } from './legacy.js';\nexport class Child extends Base {\n  run(): number { this.greet(); return helper(2); }\n}\nexport function start(name: string): void {\n  helper(1);\n  old();\n  const table: Record<string, () => void> = {};\n  table[name]();\n}\n",
};

describe('TS/JS plugin', () => {
  it('records functions, classes, methods and exported variables — and nothing else', async () => {
    const { symbols } = await analyse(repo(MINI));
    expect(symbols).toEqual({
      'src/util.ts#LIMIT': 'variable', 'src/util.ts#helper': 'function', 'src/util.ts#Base': 'class', 'src/util.ts#Base.greet': 'method',
      'src/legacy.js#old': 'function', 'src/main.ts#Child': 'class', 'src/main.ts#Child.run': 'method', 'src/main.ts#start': 'function',
    });
  });

  it('edges: imports, inheritance, calls resolved through the type checker, the dynamic call unresolved', async () => {
    const { keys } = await analyse(repo(MINI));
    expect(keys).toEqual([
      'call src/main.ts#Child.run -> src/util.ts#Base.greet',
      'call src/main.ts#Child.run -> src/util.ts#helper',
      'call src/main.ts#start -> ?',
      'call src/main.ts#start -> src/legacy.js#old',
      'call src/main.ts#start -> src/util.ts#helper',
      'import src/main.ts -> src/legacy.js',
      'import src/main.ts -> src/util.ts',
      'inheritance src/main.ts#Child -> src/util.ts#Base',
      'reference src/util.ts#helper -> src/util.ts#LIMIT',
    ]);
  });

  it('external calls are counted, never edges: lib methods, bare-specifier imports, undeclared globals', async () => {
    const { keys, external } = await analyse(repo({
      'src/a.ts': "import { readFileSync } from 'fs';\nimport * as path from 'node:path';\nexport function f(s: string): number {\n  console.log(s.padStart(3));\n  readFileSync('x');\n  path.join('a', 'b');\n  process.exit(Math.max(1, 2));\n  return [1].map((n) => n).length;\n}\n",
    }));
    expect(keys).toEqual([]);
    expect(external['src/a.ts']).toBe(7); // log, padStart, readFileSync, join, exit, max, map
  });

  it('unresolved: element access, a parameter, a local, an any-typed receiver', async () => {
    const { keys } = await analyse(repo({
      'src/a.ts': "export function f(table: Record<string, () => void>, cb: () => void, thing: any): void {\n  table['x']();\n  cb();\n  const local = () => 1;\n  local();\n  thing.go();\n}\n",
    }));
    expect(keys).toEqual(['call src/a.ts#f -> ?', 'call src/a.ts#f -> ?', 'call src/a.ts#f -> ?', 'call src/a.ts#f -> ?']);
  });

  it('module-scope uses come from the file; resolved duplicates collapse, unresolved ones do not', async () => {
    const { keys } = await analyse(repo({
      'src/a.ts': "import { g } from './b';\ng();\ng();\nexport function f(): void { g(); g(); }\n",
      'src/b.ts': 'export function g(): void {}\n',
    }));
    expect(keys).toEqual(['call src/a.ts -> src/b.ts#g', 'call src/a.ts#f -> src/b.ts#g', 'import src/a.ts -> src/b.ts']);
  });

  it('import edges: relative only, to the resolved file; a missing file or a package gives none', async () => {
    const { keys } = await analyse(repo({
      'src/a.ts': "import './side';\nimport { x } from './b.js';\nexport * from './c';\nimport { y } from './missing';\nimport React from 'react';\nexport const z = x + y + React;\n",
      'src/side.ts': 'export {};\n', 'src/b.ts': 'export const x = 1;\n', 'src/c/index.ts': 'export const c = 1;\n',
    }));
    expect(keys.filter((k) => k.startsWith('import'))).toEqual(['import src/a.ts -> src/b.ts', 'import src/a.ts -> src/c/index.ts', 'import src/a.ts -> src/side.ts']);
  });

  it('complexity counts decisions; loc counts non-blank lines', async () => {
    const { facts } = await analyse(repo({
      'src/a.ts': "export function simple(): number {\n  return 1;\n}\n\nexport function branchy(n: number): number {\n  if (n > 1 && n < 9) return 1;\n  for (let i = 0; i < n; i++) { if (i) n++; }\n  return n > 3 ? 1 : 2;\n}\n",
    }));
    const byName = Object.fromEntries(facts[0]!.symbols.map((s) => [s.name, s]));
    expect(byName.simple.complexity).toBe(1);
    expect(byName.branchy.complexity).toBe(6); // 1 + if + && + for + if + ?:
    expect(facts[0]!.loc).toBe(8);
  });

  it('the same repo gives the same edges every time', async () => {
    const root = repo(MINI);
    expect((await analyse(root)).keys).toEqual((await analyse(root)).keys);
  });
});
