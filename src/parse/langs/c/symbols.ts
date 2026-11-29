/**
 * C symbols: structs/unions/enums as containers, functions and file-scope
 * variables at the top. Declarators are walked generically because C nests
 * pointers, arrays and function declarators freely.
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import { LIMITS } from '../../../config.js';
import type { SymbolKind, SymbolNode } from '../../../model/outline.js';
import { Ast } from '../../ast.js';

const COMMENT_TYPES = new Set(['comment']);

export function collectCSymbols(ast: Ast, root: SyntaxNode): SymbolNode[] {
  const symbols: SymbolNode[] = [];
  for (const child of ast.kids(root)) {
    for (const symbol of buildTopLevel(ast, child)) {
      symbols.push(symbol);
      if (symbols.length >= LIMITS.maxSymbolsPerFile) {
        break;
      }
    }
    if (symbols.length >= LIMITS.maxSymbolsPerFile) {
      break;
    }
  }
  return symbols.slice(0, LIMITS.maxSymbolsPerFile);
}

function buildTopLevel(ast: Ast, node: SyntaxNode): SymbolNode[] {
  switch (node.type) {
    case 'function_definition':
      return [buildFunction(ast, node, 'function')];
    case 'declaration':
      return buildDeclaration(ast, node);
    case 'type_definition':
      return buildTypedef(ast, node);
    case 'struct_specifier':
    case 'union_specifier':
      return [buildRecord(ast, node, ast.nameOf(ast.field(node, 'name'), 'struct'))];
    case 'enum_specifier':
      return [buildEnum(ast, node, ast.nameOf(ast.field(node, 'name'), 'enum'))];
    case 'preproc_ifdef':
    case 'preproc_if':
    case 'preproc_else':
    case 'preproc_elif':
      return ast.kids(node).flatMap((child) => buildTopLevel(ast, child));
    default:
      return [];
  }
}

function buildDeclaration(ast: Ast, node: SyntaxNode): SymbolNode[] {
  const out: SymbolNode[] = [];
  for (const child of ast.kids(node)) {
    if (child.type === 'function_declarator') {
      out.push(buildFunction(ast, node, 'function', child));
      continue;
    }
    if (child.type === 'init_declarator' || child.type === 'identifier' || child.type === 'pointer_declarator') {
      const name = declaratorName(ast, child);
      if (name.length === 0) {
        continue;
      }
      const kind: SymbolKind = /\bconst\b/u.test(ast.text(node)) ? 'constant' : 'variable';
      out.push(
        finish(ast, node, {
          kind,
          name,
          signature: ast.signature(node),
          ...ast.rangeOf(node),
          ...visibilityFromStorage(ast, node),
        }),
      );
    }
    if (out.length >= LIMITS.maxSymbolsPerFile) {
      break;
    }
  }
  return out;
}

function buildTypedef(ast: Ast, node: SyntaxNode): SymbolNode[] {
  const typeNode = ast.field(node, 'type');
  const alias = declaratorName(ast, ast.field(node, 'declarator'));
  if (typeNode === undefined) {
    return [];
  }
  if (typeNode.type === 'struct_specifier' || typeNode.type === 'union_specifier') {
    const name = ast.nameOf(ast.field(typeNode, 'name'), alias || 'struct');
    return [buildRecord(ast, typeNode, name, alias || undefined)];
  }
  if (typeNode.type === 'enum_specifier') {
    const name = ast.nameOf(ast.field(typeNode, 'name'), alias || 'enum');
    return [buildEnum(ast, typeNode, name, alias || undefined)];
  }
  if (alias.length === 0) {
    return [];
  }
  return [
    finish(ast, node, {
      kind: 'type',
      name: alias,
      signature: ast.signature(node),
      ...ast.rangeOf(node),
    }),
  ];
}

function buildRecord(ast: Ast, node: SyntaxNode, name: string, alias?: string): SymbolNode {
  const body = ast.field(node, 'body') ?? ast.child(node, 'field_declaration_list');
  const children: SymbolNode[] = [];
  for (const field of ast.kids(body)) {
    if (field.type !== 'field_declaration') {
      continue;
    }
    const fieldName = declaratorName(ast, ast.field(field, 'declarator'));
    if (fieldName.length === 0) {
      continue;
    }
    children.push(
      finish(ast, field, {
        kind: 'field',
        name: fieldName,
        signature: ast.signature(field),
        ...ast.rangeOf(field),
      }),
    );
    if (children.length >= LIMITS.maxSymbolsPerFile) {
      break;
    }
  }
  const keyword = node.type === 'union_specifier' ? 'union' : 'struct';
  return finish(ast, node, {
    kind: 'class',
    name,
    signature: `typedef ${keyword} ${name}${alias !== undefined && alias !== name ? ` ${alias}` : ''}`,
    ...ast.rangeOf(node),
    children,
  });
}

function buildEnum(ast: Ast, node: SyntaxNode, name: string, alias?: string): SymbolNode {
  const body = ast.field(node, 'body') ?? ast.child(node, 'enumerator_list');
  const children: SymbolNode[] = [];
  for (const member of ast.kids(body)) {
    if (member.type !== 'enumerator') {
      continue;
    }
    children.push(
      finish(ast, member, {
        kind: 'constant',
        name: ast.nameOf(ast.field(member, 'name'), 'member'),
        signature: ast.signature(member),
        ...ast.rangeOf(member),
      }),
    );
    if (children.length >= LIMITS.maxSymbolsPerFile) {
      break;
    }
  }
  return finish(ast, node, {
    kind: 'enum',
    name,
    signature: `enum ${name}${alias !== undefined && alias !== name ? ` ${alias}` : ''}`,
    ...ast.rangeOf(node),
    children,
  });
}

function buildFunction(ast: Ast, node: SyntaxNode, kind: SymbolKind, declarator?: SyntaxNode): SymbolNode {
  const fn = declarator ?? ast.child(node, 'function_declarator');
  const name = declaratorName(ast, fn === undefined ? undefined : ast.field(fn, 'declarator'));
  const body = ast.field(node, 'body');
  return finish(ast, node, {
    kind,
    name: name.length > 0 ? name : 'function',
    signature: ast.signature(node, { body }).replace(/;\s*$/u, ''),
    ...ast.rangeOf(node),
    ...visibilityFromStorage(ast, node),
  });
}

function visibilityFromStorage(ast: Ast, node: SyntaxNode): Pick<SymbolNode, 'visibility' | 'exported'> {
  if (/\bstatic\b/u.test(ast.text(node))) {
    return { visibility: 'private' };
  }
  return { visibility: 'public', exported: true };
}

/** Walk a declarator chain to its identifier (`*foo[3]` -> `foo`). */
function declaratorName(ast: Ast, node: SyntaxNode | undefined): string {
  if (node === undefined) {
    return '';
  }
  if (node.type === 'identifier' || node.type === 'field_identifier' || node.type === 'type_identifier') {
    return node.text;
  }
  if (node.type === 'init_declarator') {
    return declaratorName(ast, ast.field(node, 'declarator'));
  }
  const inner = ast.field(node, 'declarator');
  if (inner !== undefined) {
    return declaratorName(ast, inner);
  }
  for (const child of ast.kids(node)) {
    const name = declaratorName(ast, child);
    if (name.length > 0) {
      return name;
    }
  }
  return '';
}

function finish(ast: Ast, node: SyntaxNode, symbol: SymbolNode): SymbolNode {
  const doc = ast.docBefore(node, COMMENT_TYPES, LIMITS.maxDocChars);
  return doc === undefined ? symbol : { ...symbol, doc };
}
