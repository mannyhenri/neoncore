/** Cyclomatic complexity from a tree-sitter subtree: 1 + the decisions in it. Shared by the plugins. */
import type { Node } from '../parser.ts';

export function decisions(node: Node, branchTypes: ReadonlySet<string>, logicalOps: ReadonlySet<string>): number {
  let n = 0;
  const stack: Node[] = [node];
  while (stack.length) {
    const cur = stack.pop()!;
    if (branchTypes.has(cur.type)) n++;
    else if (cur.type === 'binary_expression' || cur.type === 'boolean_operator') {
      const op = cur.childForFieldName('operator')?.type;
      if (op && logicalOps.has(op)) n++;
    }
    for (const c of cur.namedChildren) if (c) stack.push(c);
  }
  return n;
}

/** Lines that are not blank. */
export function nonBlankLines(text: string): number {
  return text.split('\n').filter((l) => l.trim()).length;
}
