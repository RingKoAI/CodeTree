/**
 * TypeScript / TSX / JavaScript symbols.
 *
 * The three grammars share declaration shapes, so one collector serves all of
 * them; constructs the JavaScript grammar cannot produce simply never appear.
 * An outline describes the public shape of a file, so statements and
 * expressions are never traversed for symbols.
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import { LIMITS } from '../../../config.js';
import type { SymbolKind, SymbolNode } from '../../../model/outline.js';
import { normalizeSignature, truncate } from '../../../util/text.js';
import { Ast } from '../../ast.js';

interface WalkContext {
  container: 'module' | 'class' | 'interface' | 'namespace';
  exported: boolean;
}

const COMMENT_TYPES = new Set(['comment', 'line_comment', 'block_comment']);

export function collectTypescriptSymbols(ast: Ast, root: SyntaxNode): SymbolNode[] {
  const symbols: SymbolNode[] = [];
  collect(ast, root, { container: 'module', exported: false }, symbols);
  return truncateSymbols(symbols);
}

function collect(ast: Ast, parent: SyntaxNode, walk: WalkContext, out: SymbolNode[]): void {
  for (const child of ast.kids(parent)) {
    if (child.type === 'comment') {
      continue;
    }
    if (child.type === 'export_statement') {
      const declaration = ast.field(child, 'declaration');
      if (declaration === undefined) {
        continue;
      }
      const doc =
        ast.docBefore(child, COMMENT_TYPES, LIMITS.maxDocChars) ??
        ast.docBefore(declaration, COMMENT_TYPES, LIMITS.maxDocChars);
      declare(ast, declaration, { ...walk, exported: true }, out, doc);
      continue;
    }
    declare(ast, child, walk, out, undefined);
  }
}

function declare(
  ast: Ast,
  node: SyntaxNode,
  walk: WalkContext,
  out: SymbolNode[],
  docOverride: string | undefined,
): void {
  switch (node.type) {
    case 'class_declaration':
    case 'abstract_class_declaration':
      out.push(buildClass(ast, node, walk, docOverride));
      return;
    case 'interface_declaration':
      out.push(buildInterface(ast, node, walk, docOverride));
      return;
    case 'type_alias_declaration':
      out.push(buildTypeAlias(ast, node, walk, docOverride));
      return;
    case 'enum_declaration':
      out.push(buildEnum(ast, node, walk, docOverride));
      return;
    case 'function_declaration':
    case 'generator_function_declaration':
      out.push(buildFunction(ast, node, walk, docOverride));
      return;
    case 'lexical_declaration':
    case 'variable_declaration':
      out.push(...buildVariables(ast, node, walk, docOverride));
      return;
    case 'method_definition':
      out.push(buildMethod(ast, node, walk, docOverride));
      return;
    case 'public_field_definition':
    case 'field_definition':
      out.push(buildField(ast, node, walk, docOverride));
      return;
    case 'property_signature':
      out.push(buildSignatureMember(ast, node, walk, docOverride, 'property'));
      return;
    case 'method_signature':
      out.push(buildSignatureMember(ast, node, walk, docOverride, 'method'));
      return;
    case 'internal_module':
    case 'module':
    case 'ambient_declaration':
      out.push(buildNamespace(ast, node, walk, docOverride));
      return;
    default:
      return;
  }
}

function buildClass(ast: Ast, node: SyntaxNode, walk: WalkContext, docOverride: string | undefined): SymbolNode {
  const body = ast.field(node, 'body') ?? ast.child(node, 'class_body');
  const children: SymbolNode[] = [];
  if (body !== undefined) {
    collect(ast, body, { container: 'class', exported: false }, children);
  }
  const symbol: SymbolNode = {
    kind: 'class',
    name: ast.nameOf(ast.field(node, 'name'), 'class'),
    signature: ast.signature(node, { body }),
    ...ast.rangeOf(node),
    children,
  };
  return finish(ast, node, symbol, walk, docOverride);
}

function buildInterface(ast: Ast, node: SyntaxNode, walk: WalkContext, docOverride: string | undefined): SymbolNode {
  const body =
    ast.field(node, 'body') ?? ast.child(node, 'object_type') ?? ast.child(node, 'interface_body');
  const children: SymbolNode[] = [];
  if (body !== undefined) {
    collect(ast, body, { container: 'interface', exported: false }, children);
  }
  const symbol: SymbolNode = {
    kind: 'interface',
    name: ast.nameOf(ast.field(node, 'name'), 'interface'),
    signature: ast.signature(node, { body }),
    ...ast.rangeOf(node),
    children,
  };
  return finish(ast, node, symbol, walk, docOverride);
}

function buildMethod(ast: Ast, node: SyntaxNode, walk: WalkContext, docOverride: string | undefined): SymbolNode {
  const body = ast.field(node, 'body');
  const name = ast.nameOf(ast.field(node, 'name'), 'method');
  const signature = ast.signature(node, { body });
  const modifiers = ast.modifierText(node);
  const visibility = ast.visibilityFrom(modifiers);
  const symbol: SymbolNode = {
    kind: methodKind(name, signature),
    name,
    signature,
    ...ast.rangeOf(node),
    ...(visibility === undefined ? {} : { visibility }),
    ...(visibility === 'public' ? { exported: true } : {}),
  };
  return finish(ast, node, symbol, walk, docOverride);
}

function methodKind(name: string, signature: string): SymbolKind {
  if (name === 'constructor') {
    return 'constructor';
  }
  if (/(?:^|\s)get\s+[\w$#[]/u.test(` ${signature}`)) {
    return 'getter';
  }
  if (/(?:^|\s)set\s+[\w$#[]/u.test(` ${signature}`)) {
    return 'setter';
  }
  return 'method';
}

function buildField(ast: Ast, node: SyntaxNode, walk: WalkContext, docOverride: string | undefined): SymbolNode {
  const name = ast.nameOf(ast.field(node, 'name'), 'field');
  const modifiers = ast.modifierText(node);
  const visibility = ast.visibilityFrom(modifiers);
  const symbol: SymbolNode = {
    kind: 'field',
    name,
    signature: ast.signature(node),
    ...ast.rangeOf(node),
    ...(visibility === undefined ? {} : { visibility }),
  };
  return finish(ast, node, symbol, walk, docOverride);
}

function buildSignatureMember(
  ast: Ast,
  node: SyntaxNode,
  walk: WalkContext,
  docOverride: string | undefined,
  kind: 'property' | 'method',
): SymbolNode {
  const symbol: SymbolNode = {
    kind,
    name: ast.nameOf(ast.field(node, 'name'), kind),
    signature: ast.signature(node),
    ...ast.rangeOf(node),
  };
  return finish(ast, node, symbol, walk, docOverride);
}

function buildFunction(ast: Ast, node: SyntaxNode, walk: WalkContext, docOverride: string | undefined): SymbolNode {
  const body = ast.field(node, 'body');
  const symbol: SymbolNode = {
    kind: 'function',
    name: ast.nameOf(ast.field(node, 'name'), 'function'),
    signature: ast.signature(node, { body }),
    ...ast.rangeOf(node),
  };
  return finish(ast, node, symbol, walk, docOverride);
}

function buildEnum(ast: Ast, node: SyntaxNode, walk: WalkContext, docOverride: string | undefined): SymbolNode {
  const body = ast.field(node, 'body') ?? ast.child(node, 'enum_body');
  const children: SymbolNode[] = [];
  if (body !== undefined) {
    for (const member of ast.kids(body)) {
      if (member.type !== 'enum_assignment' && member.type !== 'property_identifier') {
        continue;
      }
      const nameNode = member.type === 'enum_assignment' ? ast.field(member, 'name') : member;
      children.push({
        kind: 'constant',
        name: ast.nameOf(nameNode, 'member'),
        signature: ast.signature(member),
        ...ast.rangeOf(member),
      });
      if (children.length >= LIMITS.maxSymbolsPerFile) {
        break;
      }
    }
  }
  const symbol: SymbolNode = {
    kind: 'enum',
    name: ast.nameOf(ast.field(node, 'name'), 'enum'),
    signature: ast.signature(node, { body }).replace(/^enum\s+/u, ''),
    ...ast.rangeOf(node),
    children,
  };
  return finish(ast, node, symbol, walk, docOverride);
}

function buildNamespace(ast: Ast, node: SyntaxNode, walk: WalkContext, docOverride: string | undefined): SymbolNode {
  const body = ast.field(node, 'body') ?? ast.child(node, 'statement_block');
  const children: SymbolNode[] = [];
  if (body !== undefined) {
    collect(ast, body, { container: 'namespace', exported: false }, children);
  }
  const symbol: SymbolNode = {
    kind: node.type === 'ambient_declaration' ? 'module' : 'namespace',
    name: ast.nameOf(ast.field(node, 'name') ?? ast.field(node, 'source'), 'namespace'),
    signature: ast.signature(node, { body }),
    ...ast.rangeOf(node),
    children,
  };
  return finish(ast, node, symbol, walk, docOverride);
}

function buildTypeAlias(
  ast: Ast,
  node: SyntaxNode,
  walk: WalkContext,
  docOverride: string | undefined,
): SymbolNode {
  const symbol: SymbolNode = {
    kind: 'type',
    name: ast.nameOf(ast.field(node, 'name'), 'type'),
    signature: ast.signature(node).replace(/^type\s+/u, ''),
    ...ast.rangeOf(node),
  };
  return finish(ast, node, symbol, walk, docOverride);
}

function buildVariables(
  ast: Ast,
  node: SyntaxNode,
  walk: WalkContext,
  docOverride: string | undefined,
): SymbolNode[] {
  const keyword = /^\s*(const|let|var)\b/u.exec(ast.text(node))?.[1] ?? 'var';
  const out: SymbolNode[] = [];
  for (const declarator of ast.kids(node)) {
    if (declarator.type !== 'variable_declarator') {
      continue;
    }
    const name = ast.nameOf(ast.field(declarator, 'name'), 'variable');
    const value = ast.field(declarator, 'value');
    if (value !== undefined && (value.type === 'arrow_function' || value.type === 'function_expression')) {
      out.push(buildAssignedFunction(ast, declarator, value, name, walk, docOverride));
      if (out.length >= LIMITS.maxSymbolsPerFile) {
        break;
      }
      continue;
    }
    const symbol: SymbolNode = {
      kind: keyword === 'const' ? (walk.container === 'class' ? 'field' : 'constant') : 'variable',
      name,
      signature: normalizeSignature(truncate(ast.text(declarator), LIMITS.maxSignatures), LIMITS.maxSignatures),
      ...ast.rangeOf(declarator),
    };
    out.push(finish(ast, node, symbol, walk, docOverride));
    if (out.length >= LIMITS.maxSymbolsPerFile) {
      break;
    }
  }
  return out;
}

function buildAssignedFunction(
  ast: Ast,
  declarator: SyntaxNode,
  value: SyntaxNode,
  name: string,
  walk: WalkContext,
  docOverride: string | undefined,
): SymbolNode {
  let signature = name;
  const typeParameters = ast.field(value, 'type_parameters');
  const parameters = ast.field(value, 'parameters');
  const returnType = ast.field(value, 'return_type');
  if (typeParameters !== undefined) {
    signature += ast.text(typeParameters);
  }
  if (parameters !== undefined) {
    signature += ast.text(parameters);
  }
  if (returnType !== undefined) {
    signature += ast.text(returnType);
  }
  if (value.type === 'arrow_function') {
    signature += ' =>';
  }
  const symbol: SymbolNode = {
    kind: 'function',
    name,
    signature: normalizeSignature(signature, LIMITS.maxSignatures),
    ...ast.rangeOf(declarator),
  };
  const doc = docOverride ?? ast.docBefore(declarator, COMMENT_TYPES, LIMITS.maxDocChars);
  return finish(ast, declarator, symbol, walk, doc);
}

/** Attach export flag and documentation to a completed symbol. */
function finish(
  ast: Ast,
  node: SyntaxNode,
  symbol: SymbolNode,
  walk: WalkContext,
  docOverride: string | undefined,
): SymbolNode {
  const exported = walk.exported ? { ...symbol, exported: true as const } : symbol;
  const doc = docOverride ?? ast.docBefore(node, COMMENT_TYPES, LIMITS.maxDocChars);
  return doc === undefined ? exported : { ...exported, doc };
}

function truncateSymbols(symbols: SymbolNode[]): SymbolNode[] {
  let budget = LIMITS.maxSymbolsPerFile;
  const visit = (nodes: SymbolNode[]): SymbolNode[] => {
    const kept: SymbolNode[] = [];
    for (const node of nodes) {
      if (budget <= 0) {
        break;
      }
      budget -= 1;
      kept.push(node.children === undefined ? node : { ...node, children: visit(node.children) });
    }
    return kept;
  };
  return visit(symbols);
}
