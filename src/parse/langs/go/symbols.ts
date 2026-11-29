/**
 * Go symbols: package-level functions, types, constants and variables, with
 * struct fields and interface methods nested under their type.
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import { LIMITS } from '../../../config.js';
import type { SymbolNode } from '../../../model/outline.js';
import { Ast } from '../../ast.js';

const COMMENT_TYPES = new Set(['comment']);

export function collectGoSymbols(ast: Ast, root: SyntaxNode): SymbolNode[] {
  const symbols: SymbolNode[] = [];
  for (const child of ast.kids(root)) {
    if (child.type === 'type_declaration') {
      const doc = ast.docBefore(child, COMMENT_TYPES, LIMITS.maxDocChars);
      for (const spec of ast.kids(child)) {
        if (spec.type !== 'type_spec') {
          continue;
        }
        symbols.push(buildTypeSpec(ast, spec, doc));
        if (symbols.length >= LIMITS.maxSymbolsPerFile) {
          break;
        }
      }
      continue;
    }
    const built = buildDeclaration(ast, child);
    if (built !== undefined) {
      symbols.push(...built);
    }
    if (symbols.length >= LIMITS.maxSymbolsPerFile) {
      break;
    }
  }
  return symbols.slice(0, LIMITS.maxSymbolsPerFile);
}

function buildDeclaration(ast: Ast, node: SyntaxNode): SymbolNode[] | undefined {
  switch (node.type) {
    case 'function_declaration':
      return [buildFunction(ast, node, false)];
    case 'method_declaration':
      return [buildFunction(ast, node, true)];
    case 'const_declaration':
      return buildValues(ast, node, 'constant');
    case 'var_declaration':
      return buildValues(ast, node, 'variable');
    default:
      return undefined;
  }
}

function buildTypeSpec(ast: Ast, node: SyntaxNode, docOverride: string | undefined): SymbolNode {
  const name = ast.nameOf(ast.field(node, 'name'), 'type');
  const typeNode = ast.field(node, 'type');
  const doc = docOverride ?? ast.docBefore(node, COMMENT_TYPES, LIMITS.maxDocChars);
  if (typeNode?.type === 'struct_type') {
    return finish(ast, node, buildStruct(ast, node, name, typeNode), doc);
  }
  if (typeNode?.type === 'interface_type') {
    return finish(ast, node, buildInterface(ast, node, name, typeNode), doc);
  }
  const symbol: SymbolNode = {
    kind: 'type',
    name,
    signature: ast.signature(node),
    ...ast.rangeOf(node),
    ...visibilityForName(name),
  };
  return finish(ast, node, symbol, doc);
}

function buildStruct(ast: Ast, node: SyntaxNode, name: string, typeNode: SyntaxNode): SymbolNode {
  const body = ast.field(typeNode, 'body') ?? ast.child(typeNode, 'field_declaration_list');
  const children: SymbolNode[] = [];
  for (const field of ast.kids(body)) {
    if (field.type !== 'field_declaration') {
      continue;
    }
    children.push(...buildFields(ast, field));
    if (children.length >= LIMITS.maxSymbolsPerFile) {
      break;
    }
  }
  return {
    kind: 'class',
    name,
    signature: ast.signature(node, { body: typeNode }),
    ...ast.rangeOf(node),
    children,
    ...visibilityForName(name),
  };
}

function buildFields(ast: Ast, node: SyntaxNode): SymbolNode[] {
  const typeNode = ast.field(node, 'type');
  const leaf = typeNode === undefined ? '' : lastTypeName(ast, typeNode);
  const names = ast.kids(node).filter((child) => child.type === 'field_identifier');
  const doc = ast.docBefore(node, COMMENT_TYPES, LIMITS.maxDocChars);
  if (names.length === 0) {
    if (leaf.length === 0) {
      return [];
    }
    return [
      finish(
        ast,
        node,
        {
          kind: 'field',
          name: leaf,
          signature: ast.signature(node),
          ...ast.rangeOf(node),
          ...visibilityForName(leaf),
        },
        doc,
      ),
    ];
  }
  return names.map((nameNode) => {
    const name = ast.nameOf(nameNode, 'field');
    return finish(
      ast,
      nameNode,
      {
        kind: 'field',
        name,
        signature: ast.signature(node),
        ...ast.rangeOf(node),
        ...visibilityForName(name),
      },
      doc,
    );
  });
}

function buildInterface(ast: Ast, node: SyntaxNode, name: string, typeNode: SyntaxNode): SymbolNode {
  const body = ast.field(typeNode, 'body') ?? ast.child(typeNode, 'method_spec_list');
  const children: SymbolNode[] = [];
  for (const member of ast.kids(body)) {
    if (member.type === 'method_spec') {
      children.push(buildInterfaceMethod(ast, member));
    } else {
      children.push({
        kind: 'type',
        name: ast.nameOf(member, 'type'),
        signature: ast.signature(member),
        ...ast.rangeOf(member),
      });
    }
    if (children.length >= LIMITS.maxSymbolsPerFile) {
      break;
    }
  }
  return {
    kind: 'interface',
    name,
    signature: ast.signature(node, { body: typeNode }),
    ...ast.rangeOf(node),
    children,
    ...visibilityForName(name),
  };
}

function buildInterfaceMethod(ast: Ast, node: SyntaxNode): SymbolNode {
  const name = ast.nameOf(ast.field(node, 'name'), 'method');
  return finish(
    ast,
    node,
    {
      kind: 'method',
      name,
      signature: ast.signature(node),
      ...ast.rangeOf(node),
      ...visibilityForName(name),
    },
    ast.docBefore(node, COMMENT_TYPES, LIMITS.maxDocChars),
  );
}

function buildFunction(ast: Ast, node: SyntaxNode, method: boolean): SymbolNode {
  const body = ast.field(node, 'body');
  const name = ast.nameOf(ast.field(node, 'name'), method ? 'method' : 'function');
  const symbol: SymbolNode = {
    kind: method ? 'method' : 'function',
    name,
    signature: ast.signature(node, { body }),
    ...ast.rangeOf(node),
    ...visibilityForName(name),
  };
  return finish(ast, node, symbol, ast.docBefore(node, COMMENT_TYPES, LIMITS.maxDocChars));
}

function buildValues(ast: Ast, node: SyntaxNode, kind: 'constant' | 'variable'): SymbolNode[] {
  const doc = ast.docBefore(node, COMMENT_TYPES, LIMITS.maxDocChars);
  const out: SymbolNode[] = [];
  for (const spec of ast.kids(node)) {
    if (spec.type !== 'const_spec' && spec.type !== 'var_spec') {
      continue;
    }
    const names = ast.kids(spec).filter((child) => child.type === 'identifier');
    for (const nameNode of names) {
      const name = ast.nameOf(nameNode, kind);
      out.push(
        finish(
          ast,
          spec,
          {
            kind,
            name,
            signature: ast.signature(spec),
            ...ast.rangeOf(spec),
            ...visibilityForName(name),
          },
          doc,
        ),
      );
      if (out.length >= LIMITS.maxSymbolsPerFile) {
        return out;
      }
    }
  }
  return out;
}

function visibilityForName(name: string): Pick<SymbolNode, 'visibility' | 'exported'> {
  const first = name.codePointAt(0);
  const exported = first !== undefined && /[A-Z]/u.test(String.fromCodePoint(first));
  return exported ? { visibility: 'public', exported: true } : { visibility: 'package' };
}

function finish(ast: Ast, node: SyntaxNode, symbol: SymbolNode, doc: string | undefined): SymbolNode {
  void ast;
  void node;
  return doc === undefined ? symbol : { ...symbol, doc };
}

/** Last identifier of a (possibly qualified or pointer) type. */
function lastTypeName(ast: Ast, node: SyntaxNode): string {
  if (node.type === 'qualified_type') {
    return ast.nameOf(ast.field(node, 'name'), '');
  }
  if (node.type === 'type_identifier' || node.type === 'package_identifier') {
    return node.text;
  }
  const child = ast.child(node, 'type_identifier', 'qualified_type');
  return child === undefined ? node.text : lastTypeName(ast, child);
}
