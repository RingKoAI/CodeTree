/**
 * Dart symbols: classes, mixins, extensions, enums, top-level functions and
 * typedefs. Dart splits a method signature and its body into siblings, so the
 * body's end line is folded into the symbol range.
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import { LIMITS } from '../../../config.js';
import type { SymbolKind, SymbolNode } from '../../../model/outline.js';
import { Ast } from '../../ast.js';

const COMMENT_TYPES = new Set(['documentation_comment', 'comment']);

export function collectDartSymbols(ast: Ast, root: SyntaxNode): SymbolNode[] {
  const symbols: SymbolNode[] = [];
  for (const child of ast.kids(root)) {
    const built = buildTopLevel(ast, child);
    symbols.push(...built);
    if (symbols.length >= LIMITS.maxSymbolsPerFile) {
      break;
    }
  }
  return symbols.slice(0, LIMITS.maxSymbolsPerFile);
}

function buildTopLevel(ast: Ast, node: SyntaxNode): SymbolNode[] {
  switch (node.type) {
    case 'class_definition':
    case 'mixin_declaration':
    case 'extension_declaration':
      return [buildClass(ast, node)];
    case 'enum_declaration':
      return [buildEnum(ast, node)];
    case 'function_signature':
      return [buildFunction(ast, node, 'function')];
    case 'type_alias':
      return [buildTypeAlias(ast, node)];
    case 'declaration':
      return buildFields(ast, node, false);
    default:
      return [];
  }
}

function buildClass(ast: Ast, node: SyntaxNode): SymbolNode {
  const nameNode = ast.field(node, 'name') ?? ast.child(node, 'identifier');
  const name = ast.nameOf(nameNode, 'class');
  const body =
    ast.field(node, 'body') ?? ast.child(node, 'class_body', 'extension_body', 'mixin_declaration');
  const children: SymbolNode[] = [];
  if (body !== undefined) {
    children.push(...buildMembers(ast, body, name));
  }
  const keyword =
    node.type === 'mixin_declaration' ? 'mixin' : node.type === 'extension_declaration' ? 'extension' : 'class';
  return finish(ast, node, {
    kind: 'class',
    name,
    signature: ast.signature(node, { body }),
    ...ast.rangeOf(node),
    children,
    ...visibilityForName(name),
    ...(keyword === 'class' ? {} : {}),
  });
}

function buildMembers(ast: Ast, body: SyntaxNode, className: string): SymbolNode[] {
  const out: SymbolNode[] = [];
  for (const child of ast.kids(body)) {
    switch (child.type) {
      case 'method_signature':
        out.push(buildFunction(ast, child, methodKind(ast, child)));
        break;
      case 'declaration': {
        const constructor = ast.child(child, 'constructor_signature');
        if (constructor !== undefined) {
          out.push(buildConstructor(ast, constructor, className));
        } else {
          out.push(...buildFields(ast, child, true));
        }
        break;
      }
      case 'class_definition':
      case 'mixin_declaration':
      case 'extension_declaration':
        out.push(buildClass(ast, child));
        break;
      case 'enum_declaration':
        out.push(buildEnum(ast, child));
        break;
      default:
        break;
    }
    if (out.length >= LIMITS.maxSymbolsPerFile) {
      break;
    }
  }
  return out;
}

function methodKind(ast: Ast, node: SyntaxNode): SymbolKind {
  const inner = innerSignature(ast, node);
  if (inner?.type === 'getter_signature') {
    return 'getter';
  }
  if (inner?.type === 'setter_signature') {
    return 'setter';
  }
  return 'method';
}

function innerSignature(ast: Ast, node: SyntaxNode): SyntaxNode | undefined {
  return ast.childMatching(node, (type) => type === 'function_signature' || type === 'getter_signature' || type === 'setter_signature');
}

function buildFunction(ast: Ast, node: SyntaxNode, kind: SymbolKind): SymbolNode {
  const inner = innerSignature(ast, node);
  const name = ast.nameOf(ast.field(inner ?? node, 'name') ?? ast.field(node, 'name'), kind);
  const range = rangeWithBody(ast, node);
  return finish(ast, node, {
    kind,
    name,
    signature: ast.signature(node),
    ...range,
    ...visibilityForName(name),
  });
}

function buildConstructor(ast: Ast, node: SyntaxNode, className: string): SymbolNode {
  const name = ast.nameOf(ast.field(node, 'name'), className);
  return finish(ast, node, {
    kind: 'constructor',
    name,
    signature: ast.signature(node),
    ...ast.rangeOf(node),
    ...visibilityForName(name),
  });
}

function buildFields(ast: Ast, node: SyntaxNode, inClass: boolean): SymbolNode[] {
  const out: SymbolNode[] = [];
  const constant = ast.child(node, 'const_builtin') !== undefined || /\bconst\b/u.test(ast.text(node));
  const lists = ast.kids(node).filter(
    (child) => child.type === 'initialized_identifier_list' || child.type === 'static_final_declaration_list',
  );
  for (const list of lists) {
    for (const entry of ast.kids(list)) {
      const nameNode =
        entry.type === 'initialized_identifier' || entry.type === 'static_final_declaration'
          ? ast.child(entry, 'identifier')
          : entry;
      const name = ast.nameOf(nameNode, 'field');
      if (name.length === 0) {
        continue;
      }
      out.push(
        finish(ast, node, {
          kind: constant ? 'constant' : inClass ? 'field' : 'variable',
          name,
          signature: ast.signature(node),
          ...ast.rangeOf(node),
          ...visibilityForName(name),
        }),
      );
      if (out.length >= LIMITS.maxSymbolsPerFile) {
        return out;
      }
    }
  }
  return out;
}

function buildEnum(ast: Ast, node: SyntaxNode): SymbolNode {
  const name = ast.nameOf(ast.field(node, 'name'), 'enum');
  const body = ast.field(node, 'body') ?? ast.child(node, 'enum_body');
  const children: SymbolNode[] = [];
  for (const member of ast.kids(body)) {
    if (member.type !== 'enum_constant') {
      continue;
    }
    children.push(
      finish(ast, member, {
        kind: 'constant',
        name: ast.nameOf(ast.field(member, 'name'), 'constant'),
        signature: ast.signature(member),
        ...ast.rangeOf(member),
      }),
    );
  }
  return finish(ast, node, {
    kind: 'enum',
    name,
    signature: ast.signature(node, { body }).replace(/^enum\s+/u, ''),
    ...ast.rangeOf(node),
    children,
    ...visibilityForName(name),
  });
}

function buildTypeAlias(ast: Ast, node: SyntaxNode): SymbolNode {
  const name = ast.nameOf(ast.child(node, 'type_identifier'), 'type');
  return finish(ast, node, {
    kind: 'type',
    name,
    signature: ast.signature(node),
    ...ast.rangeOf(node),
    ...visibilityForName(name),
  });
}

/** Extend a signature's range over the following body sibling. */
function rangeWithBody(ast: Ast, node: SyntaxNode): Pick<SymbolNode, 'startLine' | 'endLine'> {
  const range = ast.rangeOf(node);
  const next = node.nextNamedSibling;
  if (next !== null && next.type === 'function_body') {
    return { startLine: range.startLine, endLine: next.endPosition.row + 1 };
  }
  return range;
}

function visibilityForName(name: string): Pick<SymbolNode, 'visibility' | 'exported'> {
  return name.startsWith('_') ? { visibility: 'private' } : { visibility: 'public', exported: true };
}

function finish(ast: Ast, node: SyntaxNode, symbol: SymbolNode): SymbolNode {
  const doc = ast.docBefore(node, COMMENT_TYPES, LIMITS.maxDocChars);
  return doc === undefined ? symbol : { ...symbol, doc };
}
