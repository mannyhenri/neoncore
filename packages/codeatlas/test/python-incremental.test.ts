/**
 * Python resolution on an incremental run parses only what it needs (review P2: it used to re-parse
 * every Python file even when one changed). SET-BASED over every file of a small repo with inheritance:
 *   same edges  resolving with only file F changed gives exactly F's edges from a full resolve
 *   less work   it parses F, plus only the files whose classes' bases F's code reaches
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const parsedFiles: string[] = [];
vi.mock('../src/parser.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/parser.ts')>();
  return { ...real, parse: (file: string, text: string) => { parsedFiles.push(file); return real.parse(file, text); } };
});

const { loadProject } = await import('../src/project.ts');
const { pythonPlugin } = await import('../src/plugins/python.ts');
type Edge = { from: string; to: string | null; kind: string; certainty: string };
const key = (e: Edge) => `${e.kind} ${e.from} -> ${e.to ?? '?'}`;
const fileOf = (id: string) => id.split('#')[0];

const FILES: Record<string, string> = {
  'base.py': 'class Base:\n    def greet(self):\n        return 1\n',
  'child.py': 'from base import Base\n\n\nclass Child(Base):\n    def run(self):\n        return self.greet()\n',
  'user.py': 'from child import Child\n\n\ndef go(c):\n    return Child.greet(c)\n',
  ...Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`other${i}.py`, `def f${i}():\n    return ${i}\n`])),
};
/** What each file's resolution must parse: itself, plus the files of the classes whose bases it walks. */
const NEEDS: Record<string, string[]> = {
  'base.py': ['base.py'],
  'child.py': ['child.py'],
  'user.py': ['child.py', 'user.py'],
  ...Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`other${i}.py`, [`other${i}.py`]])),
};

describe('python resolution on an incremental run', () => {
  let root = '';
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-pyinc-')));
    for (const [f, t] of Object.entries(FILES)) fs.writeFileSync(path.join(root, f), t);
  });

  it('every file changed alone: the same edges as a full resolve, parsing only what it needs', async () => {
    expect(Object.keys(NEEDS).sort()).toEqual(Object.keys(FILES).sort());
    const project = await loadProject(root);
    const full = (await pythonPlugin.resolve(project, new Set(project.files))).edges as Edge[];
    expect(full.map(key)).toContain('call user.py#go -> base.py#Base.greet');
    for (const file of Object.keys(FILES)) {
      parsedFiles.length = 0;
      const one = (await pythonPlugin.resolve(project, new Set([file]))).edges as Edge[];
      expect(one.map(key).sort(), file).toEqual(full.filter((e) => fileOf(e.from) === file).map(key).sort());
      expect([...new Set(parsedFiles)].sort(), `${file}: parsed`).toEqual(NEEDS[file]);
    }
  });
});
