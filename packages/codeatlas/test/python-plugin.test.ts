/**
 * A5 — the Python plugin, resolved statically. Each rule, iterated on repos with known answers:
 *   symbols   module-level functions and classes, class methods (decorated ones too); no variables
 *   import    `from M import n` → M/n.py when n is a module there, else M's own file; `import a.b`
 *             → a/b.py (or a/b/__init__.py); relative imports from the importing file's package;
 *             outside modules give no edge
 *   call      resolved through local definitions, from-imports, module aliases, Class.method and
 *             self.method (inherited too); external for builtins and outside modules; unresolved for
 *             parameters, locals, subscripts, unknown attributes and undefined names
 *   inherit   a repo base class
 *   module scope  calls outside every symbol come from the file id
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadProject } from '../src/project.ts';
import { pythonPlugin } from '../src/plugins/python.ts';
import type { EdgeRecord } from '../src/plugin.ts';

function repo(files: Record<string, string>): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-py-')));
  for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); }
  return root;
}
const key = (e: EdgeRecord) => `${e.kind} ${e.from} -> ${e.certainty === 'unresolved' ? '?' : e.to}`;
async function analyse(root: string) {
  const project = await loadProject(root);
  const facts = project.files.map((f) => project.facts(f)).filter((x) => x && x.language === 'py');
  const result = await pythonPlugin.resolve(project, new Set(project.files));
  return { symbols: Object.fromEntries(facts.flatMap((f) => f!.symbols.map((s) => [s.id, s.kind]))), facts, keys: result.edges.map(key).sort(), external: result.externalCalls };
}

const MINI = {
  'pkg/__init__.py': '',
  'pkg/util.py': 'def helper(x):\n    return x + 1\n\n\nclass Base:\n    def greet(self):\n        return "hi"\n',
  'pkg/main.py': 'from pkg.util import helper, Base\n\n\nclass Child(Base):\n    def run(self):\n        return helper(2)\n\n\ndef start(obj, fn):\n    helper(1)\n    obj.anything()\n    fn()\n',
};

describe('Python plugin', () => {
  it('the locked AC-2 repo: exact symbols', async () => {
    expect((await analyse(repo(MINI))).symbols).toEqual({
      'pkg/util.py#helper': 'function', 'pkg/util.py#Base': 'class', 'pkg/util.py#Base.greet': 'method',
      'pkg/main.py#Child': 'class', 'pkg/main.py#Child.run': 'method', 'pkg/main.py#start': 'function',
    });
  });

  it('the locked AC-2 repo: exact edges, two calls unresolved', async () => {
    expect((await analyse(repo(MINI))).keys).toEqual([
      'call pkg/main.py#Child.run -> pkg/util.py#helper',
      'call pkg/main.py#start -> ?',
      'call pkg/main.py#start -> ?',
      'call pkg/main.py#start -> pkg/util.py#helper',
      'import pkg/main.py -> pkg/util.py',
      'inheritance pkg/main.py#Child -> pkg/util.py#Base',
    ]);
  });

  it('every import form goes to the file the locked rule names; outside modules give none', async () => {
    const { keys } = await analyse(repo({
      'pkg/__init__.py': '', 'pkg/util.py': 'X = 1\n', 'pkg/sub/__init__.py': '',
      'pkg/sub/m.py': 'import os\nfrom .. import util\nfrom ..util import X\nimport pkg.util as u\nfrom pkg import (\n    util,\n    sub,\n)\nfrom collections import OrderedDict\n',
      'main.py': 'from pkg.util import X\nimport pkg\n',
    }));
    expect(keys).toEqual([
      'import main.py -> pkg/__init__.py',
      'import main.py -> pkg/util.py',
      'import pkg/sub/m.py -> pkg/sub/__init__.py',
      'import pkg/sub/m.py -> pkg/util.py',
    ]);
  });

  it('calls: module alias, Class.method, inherited self.method and a shadowed builtin resolve; builtins and outside modules are external', async () => {
    const { keys, external } = await analyse(repo({
      'pkg/__init__.py': '',
      'pkg/util.py': 'def helper():\n    return 1\n\n\ndef len(x):\n    return 0\n\n\nclass Base:\n    def greet(self):\n        return 1\n',
      'pkg/app.py': 'import os\nimport pkg.util as u\nfrom pkg import util\nfrom pkg.util import Base, len\n\n\nclass Kid(Base):\n    def go(self):\n        self.greet()\n        Base.greet(self)\n        u.helper()\n        util.helper()\n        len([])\n        print(os.path.join("a", "b"), range(3))\n',
    }));
    expect(keys).toEqual([
      'call pkg/app.py#Kid.go -> pkg/util.py#Base.greet',
      'call pkg/app.py#Kid.go -> pkg/util.py#helper',
      'call pkg/app.py#Kid.go -> pkg/util.py#len',
      'import pkg/app.py -> pkg/util.py',
      'inheritance pkg/app.py#Kid -> pkg/util.py#Base',
    ]);
    expect(external['pkg/app.py']).toBe(3); // print, os.path.join, range
  });

  it('unresolved: subscript, parameter, local, unknown attribute of a module, undefined name, super()', async () => {
    const { keys } = await analyse(repo({
      'pkg/__init__.py': '', 'pkg/util.py': 'def helper():\n    return 1\n',
      'pkg/app.py': 'from pkg import util\n\n\ndef f(table, cb):\n    table["x"]()\n    cb()\n    local = util.helper\n    local()\n    util.missing()\n    nowhere()\n    super().go()\n',
    }));
    expect(keys.filter((k) => k.startsWith('call'))).toEqual(Array(6).fill('call pkg/app.py#f -> ?'));
  });

  it('decorated definitions are symbols; module-scope calls come from the file; resolved duplicates collapse', async () => {
    const { symbols, keys } = await analyse(repo({
      'a.py': 'import functools\n\n\n@functools.lru_cache\ndef cached():\n    return 1\n\n\nclass K:\n    @staticmethod\n    def s():\n        return cached()\n\n\ncached()\ncached()\n',
    }));
    expect(symbols).toEqual({ 'a.py#cached': 'function', 'a.py#K': 'class', 'a.py#K.s': 'method' });
    expect(keys).toEqual(['call a.py -> a.py#cached', 'call a.py#K.s -> a.py#cached']);
  });

  it('complexity counts decisions; loc counts non-blank lines', async () => {
    const { facts } = await analyse(repo({ 'a.py': 'def simple():\n    return 1\n\n\ndef branchy(n):\n    if n > 1 and n < 9:\n        return 1\n    elif n:\n        n += 1\n    for i in range(n):\n        n = 1 if i else 2\n    return n\n' }));
    const byName = Object.fromEntries(facts[0]!.symbols.map((s) => [s.name, s]));
    expect(byName.simple.complexity).toBe(1);
    expect(byName.branchy.complexity).toBe(6); // 1 + if + and + elif + for + conditional
    expect(facts[0]!.loc).toBe(10);
  });
});
