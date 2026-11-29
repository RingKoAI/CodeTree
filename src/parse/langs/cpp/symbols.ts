/**
 * C++ symbols: namespaces, classes/structs with access sections, methods,
 * fields, enums and free functions. Templates are unwrapped so their inner
 * declaration becomes the symbol.
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import { LIMITS } from '../../../config.js';
import type { SymbolKind, SymbolNode, Visibility } from '../../../model/outline.js';
import { Ast } from '../../ast.js';

const COMMENT_TYPES = new Set(['comment']);

interface Container {
  kind: 'namespace' | 'class';
  className?: string;
  defaultAccess: Visibility;
}

export function collectCppSymbols(ast: Ast, root: SyntaxNode): SymbolNode[] {
  const symbols: SymbolNode[] = [];
  collectMembers(ast, root, { kind: 'namespace', defaultAccess: 'public' }, symbols);
  return symbols.slice(0, LIMITS.maxSymbolsPerFile);
}

function collectMembers(ast: Ast, body: SyntaxNode, container: Container, out: SymbolNode[]): void {
  let access = container.defaultAccess;
  for (const child of ast.kids(body)) {
    if (child.type === 'access_specifier') {
      const text = child.text.replace(/:$/u, '').trim();
      if (text === 'public' || text === 'protected' || text === 'private') {
        access = text;
      }
      continue;
    }
    const built = buildMember(ast, child, container, access);
    out.push(...built);
    if (out.length >= LIMITS.maxSymbolsPerFile) {
      return;
    }
  }
}

function buildMember(ast: Ast, node: SyntaxNode, container: Container, access: Visibility): SymbolNode[] {
  switch (node.type) {
    case 'namespace_definition':
      return [buildNamespace(ast, node)];
    case 'template_declaration':
      return buildTemplate(ast, node, container, access);
    case 'class_specifier':
    case 'struct_specifier':
    case 'union_specifier':
      return [buildClass(ast, node, container, access)];
    case 'enum_specifier':
      return [buildEnum(ast, node, access)];
    case 'function_definition':
      return [buildFunction(ast, node, container, access)];
    case 'field_declaration':
      if (ast.kids(node).some((child) => child.type === 'function_declarator')) {
        return [buildFunction(ast, node, container, access)];
      }
      return buildDeclaration(ast, node, container, access);
    case 'declaration':
      return buildDeclaration(ast, node, container, access);
    case 'type_definition':
      return buildTypedef(ast, node, access);
    case 'alias_declaration':
      return [
        finish(ast, node, {
          kind: 'type',
          name: ast.nameOf(ast.field(node, 'name'), 'type'),
          signature: ast.signature(node),
          ...ast.rangeOf(node),
          visibility: access,
          ...(access === 'public' ? { exported: true } : {}),
        }),
      ];
    case 'preproc_ifdef':
    case 'preproc_if':
    case 'preproc_else':
    case 'preproc_elif': {
      const out: SymbolNode[] = [];
      for (const child of ast.kids(node)) {
        out.push(...buildMember(ast, child, container, access));
      }
      return out;
    }
    default:
      return [];
  }
}

function buildTemplate(ast: Ast, node: SyntaxNode, container: Container, access: Visibility): SymbolNode[] {
  const declaration = ast.field(node, 'declaration');
  if (declaration === undefined) {
    return [];
  }
  const built = buildMember(ast, declaration, container, access);
  const params = ast.child(node, 'template_parameter_list');
  if (params === undefined) {
    return built;
  }
  return built.map((symbol) => ({
    ...symbol,
    signature: `template ${params.text} ${symbol.signature}`.trim(),
  }));
}

function buildNamespace(ast: Ast, node: SyntaxNode): SymbolNode {
  const body = ast.field(node, 'body');
  const children: SymbolNode[] = [];
  if (body !== undefined) {
    collectMembers(ast, body, { kind: 'namespace', defaultAccess: 'public' }, children);
  }
  return finish(ast, node, {
    kind: 'namespace',
    name: ast.nameOf(ast.field(node, 'name'), 'namespace'),
    signature: ast.signature(node, { body }),
    ...ast.rangeOf(node),
    children,
    visibility: 'public',
    exported: true,
  });
}

function buildClass(ast: Ast, node: SyntaxNode, container: Container, access: Visibility): SymbolNode {
  const body = ast.field(node, 'body') ?? ast.child(node, 'field_declaration_list');
  const name = ast.nameOf(ast.field(node, 'name'), 'class');
  const children: SymbolNode[] = [];
  if (body !== undefined) {
    collectMembers(
      ast,
      body,
      {
        kind: 'class',
        className: name,
        defaultAccess: node.type === 'class_specifier' ? 'private' : 'public',
      },
      children,
    );
  }
  void container;
  return finish(ast, node, {
    kind: 'class',
    name,
    signature: ast.signature(node, { body }),
    ...ast.rangeOf(node),
    children,
    visibility: access,
    ...(access === 'public' ? { exported: true } : {}),
  });
}

function buildEnum(ast: Ast, node: SyntaxNode, access: Visibility): SymbolNode {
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
        visibility: access,
      }),
    );
  }
  const name = ast.nameOf(ast.field(node, 'name'), 'enum');
  return finish(ast, node, {
    kind: 'enum',
    name,
    signature: ast.signature(node, { body }).replace(/^enum\s+/u, ''),
    ...ast.rangeOf(node),
    children,
    visibility: access,
  });
}

function buildDeclaration(ast: Ast, node: SyntaxNode, container: Container, access: Visibility): SymbolNode[] {
  if (ast.kids(node).some((child) => child.type === 'function_declarator')) {
    return [buildFunction(ast, node, container, access)];
  }
  const out: SymbolNode[] = [];
  for (const child of ast.kids(node)) {
    if (
      child.type !== 'field_identifier' &&
      child.type !== 'identifier' &&
      child.type !== 'pointer_declarator' &&
      child.type !== 'reference_declarator' &&
      child.type !== 'array_declarator' &&
      child.type !== 'init_declarator'
    ) {
      continue;
    }
    const name = declaratorName(ast, child);
    if (name.length === 0) {
      continue;
    }
    out.push(
      finish(ast, node, {
        kind: container.kind === 'class' ? 'field' : 'variable',
        name,
        signature: ast.signature(node).replace(/;\s*$/u, ''),
        ...ast.rangeOf(node),
        visibility: access,
        ...(access === 'public' ? { exported: true } : {}),
      }),
    );
  }
  return out;
}

function buildFunction(ast: Ast, node: SyntaxNode, container: Container, access: Visibility): SymbolNode {
  const declarator = ast.field(node, 'declarator');
  const fn = declarator?.type === 'function_declarator' ? declarator : ast.child(node, 'function_declarator');
  const nameNode = fn === undefined ? undefined : ast.field(fn, 'declarator');
  const name = declaratorName(ast, nameNode);
  const kind: SymbolKind =
    container.kind === 'class' && container.className !== undefined && name === container.className
      ? 'constructor'
      : container.kind === 'class'
        ? 'method'
        : 'function';
  return finish(ast, node, {
    kind,
    name: name.length > 0 ? name : 'function',
    signature: ast.signature(node, { body: ast.field(node, 'body') }).replace(/;\s*$/u, ''),
    ...ast.rangeOf(node),
    visibility: access,
    ...(access === 'public' ? { exported: true } : {}),
  });
}

function buildTypedef(ast: Ast, node: SyntaxNode, access: Visibility): SymbolNode[] {
  const alias = declaratorName(ast, ast.field(node, 'declarator'));
  if (alias.length === 0) {
    return [];
  }
  return [
    finish(ast, node, {
      kind: 'type',
      name: alias,
      signature: ast.signature(node),
      ...ast.rangeOf(node),
      visibility: access,
      ...(access === 'public' ? { exported: true } : {}),
    }),
  ];
}

function declaratorName(ast: Ast, node: SyntaxNode | undefined): string {
  if (node === undefined) {
    return '';
  }
  if (
    node.type === 'identifier' ||
    node.type === 'field_identifier' ||
    node.type === 'type_identifier' ||
    node.type === 'destructor_name' ||
    node.type === 'operator_name'
  ) {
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
