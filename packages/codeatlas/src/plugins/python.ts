/**
 * THE PYTHON PLUGIN — static: no interpreter, no imports executed, nothing from the repo is run.
 *   extract  module-level functions and classes, class methods (decorated ones too); complexity and
 *            lines of code. Python has no exports, so module variables are not symbols.
 *   resolve  per file, a table of what each module-level name is bound to:
 *              from M import n   → M/n.py when n is a module there, else the symbol n of M's own file
 *              import a.b        → the module a (a.b reached through attributes); `as x` binds a.b
 *              def / class       → the local symbol;   a module outside the repo → external
 *            then each call is read against it:
 *              name              local symbol or from-import → resolved; builtin or outside module →
 *                                external; parameter, local, undefined name → unresolved
 *              a.b.c(...)        walked from the left: module → its symbol or submodule; class → its
 *                                method; self/cls inside a method → that class's method, bases included
 *              anything else     (subscript, call result, super()) → unresolved
 *            `class K(Base)` → inheritance; a non-call use of a repo symbol → reference.
 * A use at module scope comes from the file id. Resolved edges are deduplicated, unresolved kept per site.
 */
import { parse, type Node, type Tree } from '../parser.ts';
import type { EdgeRecord, FileFacts, LanguagePlugin, ProjectView, ResolveResult, SymbolFact } from '../plugin.ts';
import { decisions, nonBlankLines } from './complexity.ts';

const BRANCHES = new Set(['if_statement', 'elif_clause', 'for_statement', 'while_statement', 'except_clause', 'conditional_expression', 'for_in_clause', 'if_clause']);
const LOGICAL = new Set(['and', 'or']);
const complexity = (n: Node) => 1 + decisions(n, BRANCHES, LOGICAL);

const BUILTINS = new Set(`abs aiter all anext any ascii bin bool breakpoint bytearray bytes callable chr classmethod compile complex
copyright credits delattr dict dir divmod enumerate eval exec exit filter float format frozenset getattr globals hasattr hash help
hex id input int isinstance issubclass iter len license list locals map max memoryview min next object oct open ord pow print
property quit range repr reversed round set setattr slice sorted staticmethod str sum super tuple type vars zip __import__
BaseException Exception ArithmeticError AssertionError AttributeError EOFError ImportError IndexError KeyError KeyboardInterrupt
LookupError MemoryError NameError NotImplementedError OSError OverflowError RecursionError RuntimeError StopIteration SyntaxError
SystemExit TypeError ValueError ZeroDivisionError FileNotFoundError PermissionError TimeoutError UnicodeError Warning DeprecationWarning`.split(/\s+/));

const named = (n: Node | null | undefined): Node[] => (n ? n.namedChildren.filter((c): c is Node => !!c) : []);
/** The definition inside a decorated_definition, or the node itself. */
const undecorate = (n: Node): Node => (n.type === 'decorated_definition' ? n.childForFieldName('definition') ?? n : n);

// ── extract ─────────────────────────────────────────────────────────────────────────────────────
function extract(file: string, tree: Tree, text: string): FileFacts {
  const symbols = new Map<string, SymbolFact>();
  const add = (name: string, kind: SymbolFact['kind'], node: Node) => {
    const id = `${file}#${name}`;
    if (!symbols.has(id)) symbols.set(id, { id, file, name, kind, line: node.startPosition.row + 1, endLine: node.endPosition.row + 1, loc: nonBlankLines(node.text), complexity: complexity(node) });
  };
  for (const top of named(tree.rootNode)) {
    const def = undecorate(top);
    const name = def.childForFieldName('name')?.text;
    if (!name) continue;
    if (def.type === 'function_definition') add(name, 'function', def);
    if (def.type === 'class_definition') {
      add(name, 'class', def);
      for (const m of named(def.childForFieldName('body'))) {
        const md = undecorate(m);
        const mName = md.childForFieldName('name')?.text;
        if (md.type === 'function_definition' && mName) add(`${name}.${mName}`, 'method', md);
      }
    }
  }
  return { file, language: 'py', loc: nonBlankLines(text), complexity: complexity(tree.rootNode), symbols: [...symbols.values()] };
}

// ── resolve ─────────────────────────────────────────────────────────────────────────────────────
type Binding =
  | { kind: 'module'; module: string }   // a repo module (dotted name)
  | { kind: 'symbol'; id: string }       // a repo function / class
  | { kind: 'external' }                 // a module, or a name from a module, outside the repo
  | { kind: 'other' };                   // anything else bound at module level (variables)

type Target = { kind: 'symbol'; id: string } | { kind: 'module'; module: string } | { kind: 'external' } | { kind: 'unresolved' };

/** The dotted module name of a repo file: pkg/a.py → pkg.a, pkg/__init__.py → pkg, main.py → main. */
const moduleOf = (file: string) => file.replace(/\.py$/, '').replace(/\/__init__$/, '').split('/').join('.');

async function resolve(project: ProjectView, changed: Set<string>): Promise<ResolveResult> {
  const pyFiles = project.files.filter((f) => f.endsWith('.py'));
  const fileOfModule = new Map(pyFiles.map((f) => [moduleOf(f), f]));
  const symbolIds = new Set(pyFiles.flatMap((f) => project.facts(f)?.symbols.map((s) => s.id) ?? []));
  const edges: EdgeRecord[] = [];
  const seen = new Set<string>();
  const externalCalls: Record<string, number> = {};
  const resolved = (from: string, to: string, kind: EdgeRecord['kind']) => {
    if (kind === 'reference' && from === to) return;
    const k = `${kind}|${from}|${to}`;
    if (!seen.has(k)) { seen.add(k); edges.push({ from, to, kind, certainty: 'resolved' }); }
  };

  let basesFor: (classId: string) => string[] = () => [];
  // Import edges come from loading a file (its name table), once; the walk's edges are redone per pass.
  const importEdges: EdgeRecord[] = [];
  const importSeen = new Set<string>();

  /** What `attr` of a repo module is: one of its symbols, a submodule, or nothing known. */
  const memberOf = (module: string, attr: string): Target => {
    const sub = `${module}.${attr}`;
    if (fileOfModule.has(sub)) return { kind: 'module', module: sub };
    const file = fileOfModule.get(module);
    if (file && symbolIds.has(`${file}#${attr}`)) return { kind: 'symbol', id: `${file}#${attr}` };
    return { kind: 'unresolved' };
  };

  // Inheritance is needed to resolve self.method / Class.method through a base class. A file is parsed
  // only when needed: the changed files first; a class's bases are read from its own file, so when a
  // walk reaches a class whose file is not loaded yet, that file is noted, loaded, and the changed
  // files are walked again — until nothing new is needed. (A first map changes every file: one pass.)
  const basesOf = new Map<string, string[]>();
  const tables = new Map<string, Map<string, Binding>>();
  const roots = new Map<string, Node>();
  const pySet = new Set(pyFiles);
  const missing = new Set<string>();
  const parsed: Tree[] = [];
  const load = async (file: string) => {
    if (roots.has(file)) return;
    const tree = await parse(file, project.text(file));
    parsed.push(tree);
    roots.set(file, tree.rootNode);
    tables.set(file, bindings(file, tree.rootNode));
    for (const top of named(tree.rootNode)) {
      const def = undecorate(top);
      if (def.type !== 'class_definition') continue;
      const id = `${file}#${def.childForFieldName('name')?.text}`;
      const bases = named(def.childForFieldName('superclasses')).map((b) => expressionTarget(file, b, null)).filter((t): t is { kind: 'symbol'; id: string } => t.kind === 'symbol').map((t) => t.id);
      basesOf.set(id, bases);
    }
  };
  basesFor = (classId) => {
    const file = classId.split('#')[0];
    if (!roots.has(file)) { if (pySet.has(file)) missing.add(file); return []; }
    return basesOf.get(classId) ?? [];
  };
  try {
    for (const file of pyFiles) if (changed.has(file)) await load(file);
    for (;;) {
      edges.length = 0; seen.clear(); for (const k of Object.keys(externalCalls)) delete externalCalls[k];
      missing.clear();
      for (const file of pyFiles) if (changed.has(file)) walkFile(file, roots.get(file)!);
      if (!missing.size) break;
      for (const file of missing) await load(file);
    }
  } finally {
    for (const tree of parsed) tree.delete();
  }
  return { edges: [...importEdges, ...edges], externalCalls };

  /** The module-level name table of a file. */
  function bindings(file: string, root: Node): Map<string, Binding> {
    const table = new Map<string, Binding>();
    const pkg = file.endsWith('/__init__.py') ? moduleOf(file) : moduleOf(file).split('.').slice(0, -1).join('.');
    const absolute = (mod: string): string => {
      const dots = mod.match(/^\.*/)![0].length;
      if (!dots) return mod;
      let base = pkg.split('.').filter(Boolean);
      base = base.slice(0, Math.max(0, base.length - (dots - 1)));
      return [...base, mod.slice(dots)].filter(Boolean).join('.');
    };
    const importEdge = (target: string | undefined) => {
      const k = `${file}|${target}`;
      if (target && changed.has(file) && !importSeen.has(k)) { importSeen.add(k); importEdges.push({ from: file, to: target, kind: 'import', certainty: 'resolved' }); }
    };
    for (const top of named(root)) {
      if (top.type === 'import_statement') {
        for (const n of top.childrenForFieldName('name').filter((c): c is Node => !!c)) {
          const dotted = n.type === 'aliased_import' ? n.childForFieldName('name')!.text : n.text;
          const alias = n.type === 'aliased_import' ? n.childForFieldName('alias')?.text : undefined;
          const file0 = fileOfModule.get(dotted);
          importEdge(file0);
          const head = dotted.split('.')[0];
          if (alias) table.set(alias, file0 ? { kind: 'module', module: dotted } : { kind: 'external' });
          else table.set(head, fileOfModule.has(head) || file0 ? { kind: 'module', module: head } : { kind: 'external' });
        }
      } else if (top.type === 'import_from_statement') {
        const mod = absolute(top.childForFieldName('module_name')?.text ?? '');
        const modFile = mod ? fileOfModule.get(mod) : undefined;
        const names = top.childrenForFieldName('name').filter((c): c is Node => !!c);
        if (named(top).some((c) => c.type === 'wildcard_import')) {
          importEdge(modFile);
          for (const s of project.facts(modFile ?? '')?.symbols ?? []) if (s.kind !== 'method') table.set(s.name, { kind: 'symbol', id: s.id });
        }
        for (const n of names) {
          const name = n.type === 'aliased_import' ? n.childForFieldName('name')!.text : n.text;
          const local = n.type === 'aliased_import' ? n.childForFieldName('alias')!.text : name;
          const subModule = mod ? `${mod}.${name}` : name;
          if (fileOfModule.has(subModule)) { importEdge(fileOfModule.get(subModule)); table.set(local, { kind: 'module', module: subModule }); continue; }
          importEdge(modFile);
          if (!modFile) table.set(local, { kind: 'external' });
          else if (symbolIds.has(`${modFile}#${name}`)) table.set(local, { kind: 'symbol', id: `${modFile}#${name}` });
          else table.set(local, { kind: 'other' });
        }
      } else {
        const def = undecorate(top);
        const name = def.childForFieldName('name')?.text;
        if ((def.type === 'function_definition' || def.type === 'class_definition') && name) table.set(name, { kind: 'symbol', id: `${file}#${name}` });
        if (top.type === 'expression_statement') for (const a of named(top)) if (a.type === 'assignment') for (const t of targets(a.childForFieldName('left'))) table.set(t, { kind: 'other' });
      }
    }
    return table;
  }

  /** Names bound by an assignment target (x, (a, b), [a, *b]). */
  function targets(n: Node | null): string[] {
    if (!n) return [];
    if (n.type === 'identifier') return [n.text];
    if (['pattern_list', 'tuple_pattern', 'list_pattern', 'list_splat_pattern', 'expression_list', 'tuple', 'list'].includes(n.type)) return named(n).flatMap(targets);
    return [];
  }

  /** Names local to a function: its parameters and everything it assigns, loops over, catches or imports. */
  function localsOf(fn: Node): Set<string> {
    const out = new Set<string>();
    for (const p of named(fn.childForFieldName('parameters'))) {
      const id = p.type === 'identifier' ? p : p.childForFieldName('name') ?? named(p).find((c) => c.type === 'identifier');
      if (id) out.add(id.text);
    }
    const stack = named(fn.childForFieldName('body'));
    while (stack.length) {
      const n = stack.pop()!;
      if (n.type === 'function_definition' || n.type === 'class_definition') { const nm = n.childForFieldName('name'); if (nm) out.add(nm.text); continue; }
      if (n.type === 'assignment' || n.type === 'augmented_assignment') targets(n.childForFieldName('left')).forEach((t) => out.add(t));
      if (n.type === 'for_statement' || n.type === 'for_in_clause') targets(n.childForFieldName('left')).forEach((t) => out.add(t));
      if (n.type === 'as_pattern' || n.type === 'with_item') { const a = n.childForFieldName('alias'); targets(a?.type === 'as_pattern_target' ? named(a)[0] : a).forEach((t) => out.add(t)); }
      if (n.type === 'except_clause') named(n).filter((c) => c.type === 'identifier').slice(1).forEach((c) => out.add(c.text));
      if (n.type === 'named_expression') { const nm = n.childForFieldName('name'); if (nm) out.add(nm.text); }
      stack.push(...named(n));
    }
    return out;
  }

  /** What a name or attribute chain refers to, from inside `scope` (its locals and class), or module level when null. */
  function expressionTarget(file: string, expr: Node, scope: { locals: Set<string>; cls: string | null; selfName: string | null } | null): Target {
    if (expr.type === 'identifier') {
      const name = expr.text;
      if (scope && scope.selfName === name && scope.cls) return { kind: 'unresolved' }; // self on its own
      if (scope?.locals.has(name)) return { kind: 'unresolved' };
      const b = tables.get(file)?.get(name);
      if (b?.kind === 'symbol') return { kind: 'symbol', id: b.id };
      if (b?.kind === 'module') return { kind: 'module', module: b.module };
      if (b?.kind === 'external') return { kind: 'external' };
      if (b?.kind === 'other') return { kind: 'unresolved' };
      return BUILTINS.has(name) ? { kind: 'external' } : { kind: 'unresolved' };
    }
    if (expr.type === 'attribute') {
      const object = expr.childForFieldName('object')!;
      const attr = expr.childForFieldName('attribute')!.text;
      if (object.type === 'identifier' && scope?.cls && object.text === scope.selfName) return methodOf(scope.cls, attr);
      const left = expressionTarget(file, object, scope);
      if (left.kind === 'external') return left;
      if (left.kind === 'module') return memberOf(left.module, attr);
      if (left.kind === 'symbol' && symbolIds.has(`${left.id}.${attr}`)) return { kind: 'symbol', id: `${left.id}.${attr}` };
      if (left.kind === 'symbol') return methodOf(left.id, attr);
      return { kind: 'unresolved' };
    }
    return { kind: 'unresolved' };
  }

  /** A method of a repo class, looking through its repo base classes. */
  function methodOf(classId: string, name: string, seenCls = new Set<string>()): Target {
    if (seenCls.has(classId)) return { kind: 'unresolved' };
    seenCls.add(classId);
    if (symbolIds.has(`${classId}.${name}`)) return { kind: 'symbol', id: `${classId}.${name}` };
    for (const base of basesFor(classId)) { const t = methodOf(base, name, seenCls); if (t.kind === 'symbol') return t; }
    return { kind: 'unresolved' };
  }

  function walkFile(file: string, root: Node): void {
    const visit = (node: Node, from: string, scope: { locals: Set<string>; cls: string | null; selfName: string | null } | null, cls: string | null) => {
      let nextFrom = from; let nextScope = scope; let nextCls = cls;
      const def = node.type === 'decorated_definition' ? undecorate(node) : node;
      if (def.type === 'class_definition' && !scope && !cls) {
        const id = `${file}#${def.childForFieldName('name')?.text}`;
        if (symbolIds.has(id)) {
          for (const b of basesFor(id)) resolved(id, b, 'inheritance');
          for (const child of named(def.childForFieldName('body'))) visit(child, id, null, id);
          return;
        }
      }
      if (def.type === 'function_definition') {
        const name = def.childForFieldName('name')?.text;
        const id = cls ? `${cls}.${name}` : `${file}#${name}`;
        if (!scope && symbolIds.has(id)) nextFrom = id;
        const params = named(def.childForFieldName('parameters'));
        const first = params[0]?.type === 'identifier' ? params[0].text : null;
        nextScope = { locals: new Set([...(scope?.locals ?? []), ...localsOf(def)]), cls: cls ?? scope?.cls ?? null, selfName: cls ? first : scope?.selfName ?? null };
        nextCls = null;
        for (const d of named(node.type === 'decorated_definition' ? node : null)) if (d.type === 'decorator') visit(d, from, scope, null);
        visit(def.childForFieldName('body')!, nextFrom, nextScope, null);
        return;
      }
      if (node.type === 'call') {
        const fn = node.childForFieldName('function')!;
        const target = expressionTarget(file, fn, scope);
        if (target.kind === 'symbol') resolved(from, target.id, 'call');
        else if (target.kind === 'external') externalCalls[file] = (externalCalls[file] ?? 0) + 1;
        else edges.push({ from, to: null, kind: 'call', certainty: 'unresolved' });
        // The callee's dotted name is the call itself; only an inner expression at its head is visited (f(x).y(), a[b]()).
        let head = fn;
        while (head.type === 'attribute') head = head.childForFieldName('object')!;
        if (head.type !== 'identifier') visit(head, from, scope, null);
        visit(node.childForFieldName('arguments')!, from, scope, null);
        return;
      }
      if (node.type === 'import_statement' || node.type === 'import_from_statement') return;
      if (node.type === 'identifier' || node.type === 'attribute') {
        const target = expressionTarget(file, node, scope);
        if (target.kind === 'symbol') resolved(from, target.id, 'reference');
        if (node.type === 'attribute') visit(node.childForFieldName('object')!, from, scope, null);
        return;
      }
      if (node.type === 'keyword_argument') { const v = node.childForFieldName('value'); if (v) visit(v, from, scope, null); return; }
      if (node.type === 'assignment' || node.type === 'augmented_assignment') { const r = node.childForFieldName('right'); if (r) visit(r, from, scope, null); return; }
      for (const c of named(node)) visit(c, nextFrom, nextScope, nextCls);
    };
    visit(root, file, null, null);
  }
}

export const pythonPlugin: LanguagePlugin = { id: 'py', extract, resolve };
