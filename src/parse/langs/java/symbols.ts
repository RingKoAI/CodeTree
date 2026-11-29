/**
 * Java symbols.
 *
 * One recursive pass over type bodies produces the symbol tree. Java semantics
 * depend on modifiers, so they stay verbatim in the signature and normalised in
 * `visibility`.
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import { LIMITS } from '../../../config.js';
import type { SymbolKind, SymbolNode } from '../../../model/outline.js';
import { Ast } from '../../ast.js';

const COMMENT_TYPES = new Set(['block_comment', 'line_comment']);

const TYPE_KINDS: Record<string, SymbolKind> = {
  class_declaration: 'class',
  interface_declaration: 'interface',
  enum_declaration: 'enum',
  record_declaration: 'record',
  annotation_type_declaration: 'annotation',
};

const BODY_TYPES = ['class_body', 'interface_body', 'enum_body', 'annotation_type_body', 'record_body'];

export function collectJavaSymbols(ast: Ast, root: SyntaxNode): SymbolNode[] {
  const symbols: SymbolNode[] = [];
  for (const child of ast.kids(root)) {
    const symbol = buildType(ast, child);
    if (symbol !== undefined) {
      symbols.push(symbol);
    }
    if (symbols.length >= LIMITS.maxSymbolsPerFile) {
      break;
    }
  }
  return symbols;
}

function buildType(ast: Ast, node: SyntaxNode): SymbolNode | undefined {
  const kind = TYPE_KINDS[node.type];
  if (kind === undefined) {
    return undefined;
  }
  const body = ast.field(node, 'body') ?? ast.child(node, ...BODY_TYPES);
  const children = body === undefined ? [] : buildMembers(ast, body);
  const modifiers = ast.modifierText(node);
  const visibility = ast.visibilityFrom(modifiers);
  const symbol: SymbolNode = {
    kind,
    name: ast.nameOf(ast.field(node, 'name'), kind),
    signature:
      kind === 'enum'
        ? ast.signature(node, { body }).replace(/\benum\s+/u, '')
        : ast.signature(node, { body }),
    ...ast.rangeOf(node),
    children,
    ...(visibility === undefined ? {} : { visibility }),
    ...(ast.isPublic(modifiers) ? { exported: true } : {}),
  };
  return withDoc(ast, node, symbol);
}

function buildMembers(ast: Ast, body: SyntaxNode): SymbolNode[] {
  const out: SymbolNode[] = [];
  for (const child of ast.kids(body)) {
    for (const symbol of buildMember(ast, child)) {
      if (out.length >= LIMITS.maxSymbolsPerFile) {
        return out;
      }
      out.push(symbol);
    }
  }
  return out;
}

function buildMember(ast: Ast, node: SyntaxNode): SymbolNode[] {
  const type = buildType(ast, node);
  if (type !== undefined) {
    return [type];
  }
  switch (node.type) {
    case 'field_declaration':
      return buildFields(ast, node, false);
    case 'constant_declaration':
      return buildFields(ast, node, true);
    case 'method_declaration':
    case 'annotation_type_element_declaration':
      return [buildCallable(ast, node, 'method')];
    case 'constructor_declaration':
      return [buildCallable(ast, node, 'constructor')];
    case 'enum_constant':
      return [buildEnumConstant(ast, node)];
    case 'enum_body_declarations':
      return buildMembers(ast, node);
    default:
      return [];
  }
}

function buildFields(ast: Ast, node: SyntaxNode, forceConstant: boolean): SymbolNode[] {
  const modifiers = ast.modifierText(node);
  const visibility = ast.visibilityFrom(modifiers);
  const type = ast.text(ast.field(node, 'type')).replace(/\s+/gu, ' ').trim();
  const isConstant = forceConstant || (/\bfinal\b/u.test(modifiers) && /\bstatic\b/u.test(modifiers));
  const out: SymbolNode[] = [];
  for (const declarator of ast.kids(node)) {
    if (declarator.type !== 'variable_declarator') {
      continue;
    }
    const name = ast.nameOf(ast.field(declarator, 'name'), 'field');
    const signature = [modifiers, type, name].filter((part) => part.length > 0).join(' ');
    const symbol: SymbolNode = {
      kind: isConstant ? 'constant' : 'field',
      name,
      signature,
      ...ast.rangeOf(node),
      ...(visibility === undefined ? {} : { visibility }),
      ...(ast.isPublic(modifiers) ? { exported: true } : {}),
    };
    out.push(withDoc(ast, node, symbol));
  }
  return out;
}

function buildCallable(ast: Ast, node: SyntaxNode, kind: 'method' | 'constructor'): SymbolNode {
  const body = ast.field(node, 'body') ?? ast.child(node, 'block', 'constructor_body');
  const modifiers = ast.modifierText(node);
  const visibility = ast.visibilityFrom(modifiers);
  const symbol: SymbolNode = {
    kind,
    name: ast.nameOf(ast.field(node, 'name'), kind),
    signature: ast.signature(node, { body }),
    ...ast.rangeOf(node),
    ...(visibility === undefined ? {} : { visibility }),
    ...(ast.isPublic(modifiers) ? { exported: true } : {}),
  };
  return withDoc(ast, node, symbol);
}

function buildEnumConstant(ast: Ast, node: SyntaxNode): SymbolNode {
  const symbol: SymbolNode = {
    kind: 'constant',
    name: ast.nameOf(ast.field(node, 'name'), 'constant'),
    signature: ast.signature(node),
    ...ast.rangeOf(node),
  };
  return withDoc(ast, node, symbol);
}

function withDoc(ast: Ast, node: SyntaxNode, symbol: SymbolNode): SymbolNode {
  const doc = ast.docBefore(node, COMMENT_TYPES, LIMITS.maxDocChars);
  return doc === undefined ? symbol : { ...symbol, doc };
}
