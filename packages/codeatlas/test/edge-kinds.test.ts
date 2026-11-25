/**
 * A13 — every edge kind, in every language plugin (quality-gate finding: Python 'reference' edges
 * were produced but nothing checked them). Iterates PLUGINS × EDGE_KINDS, so a new language or a new
 * edge kind without a case here fails. Each plugin reads the same small program:
 *   import       main → lib
 *   inheritance  Child extends/subclasses Base
 *   call         Child.run calls register
 *   reference    Child.run passes helper as a value; a module-scope table holds helper (from = the file)
 *   not an edge  a function naming itself (loop → loop) is no reference
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadProject } from '../src/project.ts';
import { PLUGINS } from '../src/plugins/index.ts';
import { EDGE_KINDS, type EdgeKind, type EdgeRecord } from '../src/plugin.ts';
import type { LanguageId } from '../src/languages.ts';

function repo(files: Record<string, string>): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-kinds-')));
  for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); }
  return root;
}
const key = (e: EdgeRecord) => `${e.from} -> ${e.to ?? '?'}`;

const CASES: Record<LanguageId, { files: Record<string, string>; expected: Record<EdgeKind, string[]>; selfRef: string }> = {
  ts: {
    files: {
      'lib.ts': 'export class Base {\n  greet(): number { return 1; }\n}\nexport function helper(): number { return 2; }\nexport function register(fn: () => number): () => number { return fn; }\n',
      'main.ts': "import { Base, helper, register } from './lib';\nexport class Child extends Base {\n  run(): () => number { return register(helper); }\n}\nexport function loop(): unknown { return loop; }\nconst handlers = { a: helper };\nconsole.log(handlers);\n",
    },
    expected: {
      import: ['main.ts -> lib.ts'],
      inheritance: ['main.ts#Child -> lib.ts#Base'],
      call: ['main.ts#Child.run -> lib.ts#register'],
      reference: ['main.ts -> lib.ts#helper', 'main.ts#Child.run -> lib.ts#helper'],
    },
    selfRef: 'main.ts#loop -> main.ts#loop',
  },
  py: {
    files: {
      'lib.py': 'class Base:\n    def greet(self):\n        return 1\n\n\ndef helper():\n    return 2\n\n\ndef register(fn):\n    return fn\n',
      'main.py': "from lib import Base, helper, register\n\n\nclass Child(Base):\n    def run(self):\n        return register(helper)\n\n\ndef loop():\n    return loop\n\n\nhandlers = {'a': helper}\n",
    },
    expected: {
      import: ['main.py -> lib.py'],
      inheritance: ['main.py#Child -> lib.py#Base'],
      call: ['main.py#Child.run -> lib.py#register'],
      reference: ['main.py -> lib.py#helper', 'main.py#Child.run -> lib.py#helper'],
    },
    selfRef: 'main.py#loop -> main.py#loop',
  },
};

describe('every edge kind in every plugin', () => {
  it('has a case for every plugin and every edge kind', () => {
    expect(Object.keys(CASES).sort()).toEqual(Object.keys(PLUGINS).sort());
    for (const c of Object.values(CASES)) expect(Object.keys(c.expected).sort()).toEqual([...EDGE_KINDS].sort());
  });

  for (const [lang, plugin] of Object.entries(PLUGINS) as [LanguageId, NonNullable<(typeof PLUGINS)[LanguageId]>][]) {
    it(`${lang}: exactly the expected resolved edges of each kind, and no self-reference`, async () => {
      const c = CASES[lang];
      const project = await loadProject(repo(c.files));
      const { edges } = await plugin.resolve(project, new Set(project.files));
      for (const kind of EDGE_KINDS) {
        const got = edges.filter((e) => e.kind === kind && e.certainty === 'resolved').map(key).sort();
        expect(got, `${lang} ${kind}`).toEqual([...c.expected[kind]].sort());
      }
      expect(edges.filter((e) => e.certainty === 'unresolved'), `${lang}: nothing here is unresolvable`).toEqual([]);
      expect(edges.map(key)).not.toContain(c.selfRef);
    });
  }
});
