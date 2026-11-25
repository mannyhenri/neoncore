/**
 * THE TS/JS PLUGIN.
 *   extract  tree-sitter: module-level functions and classes, class methods (incl. accessors and the
 *            constructor), exported variables (`export const x`, or `const x` named in `export { x }`);
 *            complexity and lines of code.
 *   resolve  ONE ts.Program over every TS/JS file of the repo (allowJs, no emit, no @types, tsconfig read
 *            as data, never its plugins) and the type checker:
 *              import     relative specifier → the file TS resolves it to (a package gives no edge)
 *              call/new   the callee's declaration is a recorded symbol → resolved; it is declared outside
 *                         the repo (lib, a package import, an undeclared global) → external, counted only;
 *                         anything else (element access, parameter, local, any-typed receiver) → unresolved
 *              inherit    `extends` a repo class
 *              reference  any other use of another repo symbol (value or type position)
 *            A use outside every symbol comes from the file id. Resolved edges are deduplicated;
 *            unresolved ones are kept per call site. `super(...)` and `import(...)` make no edge.
 * The last Program per repo is kept and handed back to TypeScript as oldProgram, so a refresh after a
 * small change reuses everything that did not change.
 */
import path from 'node:path';
import ts from 'typescript';
import type { Node, Tree } from '../parser.ts';
import { languageFor } from '../languages.ts';
import type { EdgeRecord, FileFacts, LanguagePlugin, ProjectView, ResolveResult, SymbolFact } from '../plugin.ts';
import { decisions, nonBlankLines } from './complexity.ts';

const BRANCHES = new Set(['if_statement', 'for_statement', 'for_in_statement', 'while_statement', 'do_statement', 'switch_case', 'catch_clause', 'ternary_expression']);
const LOGICAL = new Set(['&&', '||', '??']);
const complexity = (n: Node) => 1 + decisions(n, BRANCHES, LOGICAL);

// ── extract ─────────────────────────────────────────────────────────────────────────────────────
/**
 * A class member's name, in the form the resolver names it (declId below): an identifier or #private
 * name as written, a string name by its value. A computed or numeric name gets no symbol — an
 * expression is code, not a name, and its text must never travel in the records.
 */
function memberName(node: Node | null): string | null {
  if (!node) return null;
  if (node.type === 'property_identifier' || node.type === 'private_property_identifier') return node.text;
  if (node.type === 'string') return node.namedChildren.filter((c) => c?.type === 'string_fragment' || c?.type === 'escape_sequence').map((c) => c!.text).join('');
  return null;
}

function extract(file: string, tree: Tree, text: string): FileFacts {
  const root = tree.rootNode;
  const symbols = new Map<string, SymbolFact>();
  const add = (name: string, kind: SymbolFact['kind'], node: Node) => {
    const id = `${file}#${name}`;
    if (!symbols.has(id)) symbols.set(id, { id, file, name, kind, line: node.startPosition.row + 1, endLine: node.endPosition.row + 1, loc: nonBlankLines(node.text), complexity: complexity(node) });
  };
  const exportedNames = new Set<string>();
  for (const top of root.namedChildren) {
    if (top?.type !== 'export_statement' || top.childForFieldName('source')) continue;
    for (const clause of top.namedChildren) if (clause?.type === 'export_clause') {
      for (const spec of clause.namedChildren) { const n = spec?.childForFieldName('name'); if (n) exportedNames.add(n.text); }
    }
  }
  const declare = (node: Node, exported: boolean) => {
    switch (node.type) {
      case 'function_declaration':
      case 'generator_function_declaration': {
        const name = node.childForFieldName('name');
        if (name) add(name.text, 'function', node);
        break;
      }
      case 'class_declaration':
      case 'abstract_class_declaration': {
        const name = node.childForFieldName('name');
        if (!name) break;
        add(name.text, 'class', node);
        for (const m of node.childForFieldName('body')?.namedChildren ?? []) {
          if (m?.type !== 'method_definition') continue;
          const mName = memberName(m.childForFieldName('name'));
          if (mName !== null) add(`${name.text}.${mName}`, 'method', m);
        }
        break;
      }
      case 'lexical_declaration':
      case 'variable_declaration':
        for (const d of node.namedChildren) {
          if (d?.type !== 'variable_declarator') continue;
          const name = d.childForFieldName('name');
          if (name?.type === 'identifier' && (exported || exportedNames.has(name.text))) add(name.text, 'variable', d);
        }
        break;
    }
  };
  for (const top of root.namedChildren) {
    if (!top) continue;
    if (top.type === 'export_statement') {
      const decl = top.childForFieldName('declaration') ?? top.namedChildren.find((c) => c && /declaration$/.test(c.type)) ?? null;
      if (decl) declare(decl, true);
    } else declare(top, false);
  }
  return { file, language: 'ts', loc: nonBlankLines(text), complexity: complexity(root), symbols: [...symbols.values()] };
}

// ── resolve ─────────────────────────────────────────────────────────────────────────────────────
const programs = new Map<string, ts.Program>();

/** The repo's own compiler options, read as data; then everything that could run code or emit is switched off. */
export function compilerOptions(root: string): ts.CompilerOptions {
  let base: ts.CompilerOptions = {};
  const configPath = path.join(root, 'tsconfig.json');
  if (ts.sys.fileExists(configPath)) {
    const read = ts.readConfigFile(configPath, ts.sys.readFile);
    if (!read.error) base = ts.parseJsonConfigFileContent(read.config, ts.sys, root, undefined, configPath).options;
  }
  const options: ts.CompilerOptions = {
    ...base,
    allowJs: true, checkJs: false, noEmit: true, skipLibCheck: true, types: [], noResolve: false,
    composite: false, incremental: false, declaration: false, emitDeclarationOnly: false, tsBuildInfoFile: undefined,
    plugins: undefined, jsx: base.jsx ?? ts.JsxEmit.Preserve,
    target: base.target ?? ts.ScriptTarget.ES2022,
    module: base.module ?? ts.ModuleKind.ESNext,
    moduleResolution: base.moduleResolution ?? ts.ModuleResolutionKind.Bundler,
  };
  return options;
}

function resolve(project: ProjectView, changed: Set<string>): ResolveResult {
  const root = project.root;
  const tsFiles = project.files.filter((f) => languageFor(f)?.id === 'ts');
  const inRepo = new Set(tsFiles);
  const symbolIds = new Set(tsFiles.flatMap((f) => project.facts(f)?.symbols.map((s) => s.id) ?? []));
  const options = compilerOptions(root);
  const host = ts.createCompilerHost(options, true);
  const program = ts.createProgram({ rootNames: tsFiles.map((f) => path.join(root, f)), options, host, oldProgram: programs.get(root) });
  programs.set(root, program);
  const checker = program.getTypeChecker();

  const relOf = (fileName: string): string | null => {
    const rel = path.relative(root, fileName).split(path.sep).join('/');
    return inRepo.has(rel) ? rel : null;
  };
  /** The symbol id a declaration would have (null when it is not a module-level function/class/variable or a class member). */
  const declId = (decl: ts.Declaration, rel: string): string | null => {
    const parent = decl.parent;
    if ((ts.isFunctionDeclaration(decl) || ts.isClassDeclaration(decl)) && decl.name && ts.isSourceFile(parent)) return `${rel}#${decl.name.text}`;
    if ((ts.isMethodDeclaration(decl) || ts.isGetAccessorDeclaration(decl) || ts.isSetAccessorDeclaration(decl) || ts.isConstructorDeclaration(decl))
      && ts.isClassDeclaration(parent) && parent.name && ts.isSourceFile(parent.parent)) {
      const member = ts.isConstructorDeclaration(decl) ? 'constructor' : decl.name && (ts.isIdentifier(decl.name) || ts.isPrivateIdentifier(decl.name) || ts.isStringLiteral(decl.name)) ? decl.name.text : null;
      return member ? `${rel}#${parent.name.text}.${member}` : null;
    }
    if (ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name) && ts.isVariableDeclarationList(parent) && ts.isVariableStatement(parent.parent) && ts.isSourceFile(parent.parent.parent)) return `${rel}#${decl.name.text}`;
    return null;
  };
  /** An import of a package (a bare specifier), seen from one of its local names. */
  const isPackageImport = (sym: ts.Symbol | undefined): boolean => {
    let n: ts.Node | undefined = sym?.declarations?.[0];
    while (n && !ts.isImportDeclaration(n) && !ts.isSourceFile(n)) n = n.parent;
    return !!n && ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && !n.moduleSpecifier.text.startsWith('.');
  };
  const unalias = (sym: ts.Symbol): ts.Symbol => {
    if (!(sym.flags & ts.SymbolFlags.Alias)) return sym;
    try { return checker.getAliasedSymbol(sym); } catch { return sym; }
  };
  type Target = { kind: 'symbol'; id: string } | { kind: 'external' } | { kind: 'unresolved' };
  const classify = (sym: ts.Symbol | undefined): Target | null => {
    if (!sym) return null;
    if (isPackageImport(sym)) return { kind: 'external' };
    const real = unalias(sym);
    const decl = real.valueDeclaration ?? real.declarations?.[0];
    if (!decl) return { kind: 'unresolved' };
    const rel = relOf(decl.getSourceFile().fileName);
    if (!rel) return { kind: 'external' };
    const id = declId(decl, rel);
    return id && symbolIds.has(id) ? { kind: 'symbol', id } : { kind: 'unresolved' };
  };
  const leftmost = (e: ts.Expression): ts.Expression => {
    let cur = e;
    while (ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur) || ts.isCallExpression(cur) || ts.isNonNullExpression(cur) || ts.isParenthesizedExpression(cur)) cur = cur.expression;
    return cur;
  };

  const edges: EdgeRecord[] = [];
  const seen = new Set<string>();
  const externalCalls: Record<string, number> = {};
  const resolved = (from: string, to: string, kind: EdgeRecord['kind']) => {
    const k = `${kind}|${from}|${to}`;
    if (from === to && kind === 'reference') return;
    if (!seen.has(k)) { seen.add(k); edges.push({ from, to, kind, certainty: 'resolved' }); }
  };

  for (const rel of tsFiles) {
    if (!changed.has(rel)) continue;
    const sf = program.getSourceFile(path.join(root, rel));
    if (!sf) continue;
    const skip = new Set<ts.Node>(); // identifiers already accounted for (callee names, heritage)

    const call = (node: ts.CallExpression | ts.NewExpression, from: string) => {
      const callee = node.expression;
      if (callee.kind === ts.SyntaxKind.SuperKeyword || callee.kind === ts.SyntaxKind.ImportKeyword) return;
      let nameNode: ts.Node | null = null;
      if (ts.isIdentifier(callee)) nameNode = callee;
      else if (ts.isPropertyAccessExpression(callee)) nameNode = callee.name;
      if (nameNode) skip.add(nameNode);
      let target: Target | null = nameNode ? classify(checker.getSymbolAtLocation(nameNode)) : { kind: 'unresolved' };
      if (!target) {
        const root0 = leftmost(callee);
        if (ts.isIdentifier(root0)) {
          const rootSym = checker.getSymbolAtLocation(root0);
          target = !rootSym || isPackageImport(rootSym) ? { kind: 'external' } : { kind: 'unresolved' };
        } else target = { kind: 'unresolved' };
      }
      if (target.kind === 'symbol') resolved(from, target.id, 'call');
      else if (target.kind === 'external') externalCalls[rel] = (externalCalls[rel] ?? 0) + 1;
      else edges.push({ from, to: null, kind: 'call', certainty: 'unresolved' });
    };

    const isDeclarationName = (id: ts.Identifier): boolean => {
      const p = id.parent;
      return !!p && (ts.isDeclarationStatement?.(p) || ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isPropertyDeclaration(p) || ts.isPropertyAssignment(p) || ts.isPropertySignature(p)
        || ts.isMethodDeclaration(p) || ts.isMethodSignature(p) || ts.isFunctionDeclaration(p) || ts.isClassDeclaration(p) || ts.isBindingElement(p) || ts.isImportSpecifier(p)
        || ts.isImportClause(p) || ts.isNamespaceImport(p) || ts.isExportSpecifier(p) || ts.isGetAccessor(p) || ts.isSetAccessor(p) || ts.isEnumMember(p) || ts.isTypeParameterDeclaration(p)
        || ts.isInterfaceDeclaration(p) || ts.isTypeAliasDeclaration(p) || ts.isEnumDeclaration(p) || ts.isShorthandPropertyAssignment(p) || ts.isLabeledStatement(p))
        && (p as ts.NamedDeclaration).name === id;
    };

    const visit = (node: ts.Node, container: string) => {
      let from = container;
      let declared: string | null = null;
      if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node) || ts.isConstructorDeclaration(node) || ts.isVariableDeclaration(node)) {
        declared = declId(node, rel);
        if (declared && symbolIds.has(declared)) from = declared;
      }
      if (ts.isClassDeclaration(node) && declared && symbolIds.has(declared)) {
        for (const clause of node.heritageClauses ?? []) {
          if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
          for (const t of clause.types) {
            const nameNode = ts.isPropertyAccessExpression(t.expression) ? t.expression.name : t.expression;
            skip.add(nameNode);
            const target = classify(checker.getSymbolAtLocation(nameNode));
            if (target?.kind === 'symbol') resolved(declared, target.id, 'inheritance');
          }
        }
      }
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text.startsWith('.')) {
        const hit = ts.resolveModuleName(node.moduleSpecifier.text, sf.fileName, options, host).resolvedModule?.resolvedFileName;
        const target = hit ? relOf(hit) : null;
        if (target) resolved(rel, target, 'import');
      }
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) call(node, from);
      if (ts.isIdentifier(node) && !skip.has(node) && !isDeclarationName(node)) {
        const target = classify(checker.getSymbolAtLocation(node));
        if (target?.kind === 'symbol' && target.id !== from) resolved(from, target.id, 'reference');
      }
      ts.forEachChild(node, (c) => visit(c, from));
    };
    // Calls are handled on the way down, before their callee identifiers are visited.
    visit(sf, rel);
  }
  return { edges, externalCalls };
}

export const typescriptPlugin: LanguagePlugin = { id: 'ts', extract, resolve };
