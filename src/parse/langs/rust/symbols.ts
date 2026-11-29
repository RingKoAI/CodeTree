/**
 * Rust symbols: items plus the methods of every `impl` block, attached to the
 * type they implement so one type reads as one container.
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import { LIMITS } from '../../../config.js';
import type { SymbolKind, SymbolNode } from '../../../model/outline.js';
import { summarizeDoc } from '../../../util/text.js';
import { Ast } from '../../ast.js';

const COMMENT_TYPES = new Set(['line_comment', 'block_comment']);

export function collectRustSymbols(ast: Ast, root: SyntaxNode): SymbolNode[] {
  const symbols: SymbolNode[] = [];
  const impls: SyntaxNode[] = [];
  for (const child of ast.kids(root)) {
    if (child.type === 'impl_item') {
      impls.push(child);
      continue;
    }
    const built = buildItem(ast, child);
    if (built !== undefined) {
      symbols.push(...built);
    }
    if (symbols.length >= LIMITS.maxSymbolsPerFile) {
      break;
    }
  }
  for (const impl of impls) {
    attachImpl(ast, impl, symbols);
    if (symbols.length >= LIMITS.maxSymbolsPerFile) {
      break;
    }
  }
  return symbols.slice(0, LIMITS.maxSymbolsPerFile);
}

function buildItem(ast: Ast, node: SyntaxNode): SymbolNode[] | undefined {
  switch (node.type) {
    case 'struct_item':
    case 'union_item':
      return [buildStruct(ast, node)];
    case 'enum_item':
      return [buildEnum(ast, node)];
    case 'trait_item':
      return [buildTrait(ast, node)];
    case 'function_item':
      return [buildFunction(ast, node, 'function')];
    case 'type_item':
      return [
        finish(ast, node, {
          kind: 'type',
          name: ast.nameOf(ast.field(node, 'name'), 'type'),
          signature: ast.signature(node),
          ...ast.rangeOf(node),
          ...visibilityOf(ast, node),
        }),
      ];
    case 'const_item':
      return [buildValue(ast, node, 'constant')];
    case 'static_item':
      return [buildValue(ast, node, 'variable')];
    case 'mod_item':
      return [buildModule(ast, node)];
    case 'macro_definition':
      return [
        finish(ast, node, {
          kind: 'function',
          name: ast.nameOf(ast.field(node, 'name'), 'macro'),
          signature: `macro_rules! ${ast.text(ast.field(node, 'name'))}`,
          ...ast.rangeOf(node),
        }),
      ];
    default:
      return undefined;
  }
}

function buildStruct(ast: Ast, node: SyntaxNode): SymbolNode {
  const body = ast.field(node, 'body') ?? ast.child(node, 'field_declaration_list', 'ordered_field_declaration_list');
  const children: SymbolNode[] = [];
  for (const field of ast.kids(body)) {
    if (field.type !== 'field_declaration') {
      continue;
    }
    const nameNode = ast.field(field, 'name');
    if (nameNode === undefined) {
      continue;
    }
    const name = ast.nameOf(nameNode, 'field');
    children.push(
      finish(ast, field, {
        kind: 'field',
        name,
        signature: ast.signature(field),
        ...ast.rangeOf(field),
        ...visibilityOf(ast, field),
      }),
    );
  }
  const keyword = node.type === 'union_item' ? 'union' : 'struct';
  return finish(ast, node, {
    kind: 'class',
    name: ast.nameOf(ast.field(node, 'name'), keyword),
    signature: ast.signature(node, { body }),
    ...ast.rangeOf(node),
    children,
    ...visibilityOf(ast, node),
  });
}

function buildEnum(ast: Ast, node: SyntaxNode): SymbolNode {
  const body = ast.field(node, 'body');
  const children: SymbolNode[] = [];
  for (const variant of ast.kids(body)) {
    if (variant.type !== 'enum_variant') {
      continue;
    }
    children.push(
      finish(ast, variant, {
        kind: 'constant',
        name: ast.nameOf(ast.field(variant, 'name'), 'variant'),
        signature: ast.signature(variant),
        ...ast.rangeOf(variant),
      }),
    );
    if (children.length >= LIMITS.maxSymbolsPerFile) {
      break;
    }
  }
  return finish(ast, node, {
    kind: 'enum',
    name: ast.nameOf(ast.field(node, 'name'), 'enum'),
    signature: ast.signature(node, { body }).replace(/^(?:pub\s+)?enum\s+/u, ''),
    ...ast.rangeOf(node),
    children,
    ...visibilityOf(ast, node),
  });
}

function buildTrait(ast: Ast, node: SyntaxNode): SymbolNode {
  const body = ast.field(node, 'body');
  const children: SymbolNode[] = [];
  for (const member of ast.kids(body)) {
    if (member.type === 'function_signature_item' || member.type === 'function_item') {
      children.push(buildFunction(ast, member, 'method'));
    } else if (member.type === 'const_item') {
      children.push(buildValue(ast, member, 'constant'));
    } else if (member.type === 'type_item') {
      children.push(
        finish(ast, member, {
          kind: 'type',
          name: ast.nameOf(ast.field(member, 'name'), 'type'),
          signature: ast.signature(member),
          ...ast.rangeOf(member),
        }),
      );
    }
    if (children.length >= LIMITS.maxSymbolsPerFile) {
      break;
    }
  }
  return finish(ast, node, {
    kind: 'trait',
    name: ast.nameOf(ast.field(node, 'name'), 'trait'),
    signature: ast.signature(node, { body }),
    ...ast.rangeOf(node),
    children,
    ...visibilityOf(ast, node),
  });
}

function buildFunction(ast: Ast, node: SyntaxNode, kind: SymbolKind): SymbolNode {
  const body = ast.field(node, 'body');
  return finish(ast, node, {
    kind,
    name: ast.nameOf(ast.field(node, 'name'), kind),
    signature: ast.signature(node, { body }),
    ...ast.rangeOf(node),
    ...visibilityOf(ast, node),
  });
}

function buildValue(ast: Ast, node: SyntaxNode, kind: 'constant' | 'variable'): SymbolNode {
  return finish(ast, node, {
    kind,
    name: ast.nameOf(ast.field(node, 'name'), kind),
    signature: ast.signature(node, { body: ast.field(node, 'value') }),
    ...ast.rangeOf(node),
    ...visibilityOf(ast, node),
  });
}

function buildModule(ast: Ast, node: SyntaxNode): SymbolNode {
  const body = ast.field(node, 'body');
  const children: SymbolNode[] = [];
  for (const child of ast.kids(body)) {
    const built = buildItem(ast, child);
    if (built !== undefined) {
      children.push(...built);
    }
    if (children.length >= LIMITS.maxSymbolsPerFile) {
      break;
    }
  }
  return finish(ast, node, {
    kind: 'module',
    name: ast.nameOf(ast.field(node, 'name'), 'module'),
    signature: ast.signature(node, { body }),
    ...ast.rangeOf(node),
    children,
    ...visibilityOf(ast, node),
  });
}

/** Attach an `impl` block's methods to the type it implements. */
function attachImpl(ast: Ast, node: SyntaxNode, symbols: SymbolNode[]): void {
  const typeNode = ast.field(node, 'type');
  if (typeNode === undefined) {
    return;
  }
  const name = ast.nameOf(typeNode, 'impl');
  const body = ast.field(node, 'body');
  const methods: SymbolNode[] = [];
  for (const member of ast.kids(body)) {
    if (member.type === 'function_item') {
      methods.push(buildFunction(ast, member, 'method'));
    } else if (member.type === 'const_item') {
      methods.push(buildValue(ast, member, 'constant'));
    } else if (member.type === 'type_item') {
      methods.push(
        finish(ast, member, {
          kind: 'type',
          name: ast.nameOf(ast.field(member, 'name'), 'type'),
          signature: ast.signature(member),
          ...ast.rangeOf(member),
        }),
      );
    }
    if (methods.length >= LIMITS.maxSymbolsPerFile) {
      break;
    }
  }
  if (methods.length === 0) {
    return;
  }
  const target = symbols.find((symbol) => symbol.name === name && symbol.kind === 'class');
  if (target !== undefined) {
    target.children = [...(target.children ?? []), ...methods];
    return;
  }
  symbols.push(
    finish(ast, node, {
      kind: 'class',
      name,
      signature: ast.signature(node, { body }),
      ...ast.rangeOf(node),
      children: methods,
      synthetic: true,
    }),
  );
}

function visibilityOf(ast: Ast, node: SyntaxNode): Pick<SymbolNode, 'visibility' | 'exported'> {
  const modifier = ast.child(node, 'visibility_modifier');
  if (modifier === undefined) {
    return {};
  }
  if (/\bpub\s*\(\s*crate\s*\)/u.test(modifier.text)) {
    return { visibility: 'package' };
  }
  if (/\bpub\s*\(\s*super\s*\)/u.test(modifier.text)) {
    return { visibility: 'protected' };
  }
  return { visibility: 'public', exported: true };
}

function finish(ast: Ast, node: SyntaxNode, symbol: SymbolNode): SymbolNode {
  void ast;
  const doc = docBefore(node);
  return doc === undefined ? symbol : { ...symbol, doc };
}

/** Doc comments may sit above attributes; skip attributes while collecting. */
function docBefore(node: SyntaxNode): string | undefined {
  const parts: string[] = [];
  let cursor = node.previousNamedSibling;
  let guard = 0;
  while (cursor !== null && guard < 16) {
    if (cursor.type === 'attribute_item') {
      cursor = cursor.previousNamedSibling;
      guard += 1;
      continue;
    }
    if (!COMMENT_TYPES.has(cursor.type)) {
      break;
    }
    parts.unshift(cursor.text);
    cursor = cursor.previousNamedSibling;
    guard += 1;
  }
  if (parts.length === 0) {
    return undefined;
  }
  return summarizeDoc(parts.join('\n'), LIMITS.maxDocChars);
}
