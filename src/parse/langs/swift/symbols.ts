/**
 * Swift symbols: classes, structs, enums, protocols and extensions, with
 * methods, constructors, properties and enum cases nested under their type.
 *
 * Swift's grammar uses `class_declaration` for every nominal type; the leading
 * keyword is what distinguishes class, struct, enum, actor and extension.
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import { LIMITS } from '../../../config.js';
import type { SymbolKind, SymbolNode, Visibility } from '../../../model/outline.js';
import { Ast } from '../../ast.js';

const COMMENT_TYPES = new Set(['comment']);

type SwiftTypeKind = 'class' | 'struct' | 'enum' | 'extension' | 'actor' | 'protocol';

export function collectSwiftSymbols(ast: Ast, root: SyntaxNode): SymbolNode[] {
  const symbols: SymbolNode[] = [];
  for (const child of ast.kids(root)) {
    const built = buildTopLevel(ast, child);
    if (built !== undefined) {
      symbols.push(built);
    }
    if (symbols.length >= LIMITS.maxSymbolsPerFile) {
      break;
    }
  }
  return symbols.slice(0, LIMITS.maxSymbolsPerFile);
}

function buildTopLevel(ast: Ast, node: SyntaxNode): SymbolNode | undefined {
  switch (node.type) {
    case 'class_declaration':
      return buildNominal(ast, node);
    case 'protocol_declaration':
      return buildProtocol(ast, node);
    case 'function_declaration':
      return buildFunction(ast, node, 'function');
    case 'typealias_declaration':
      return buildTypealias(ast, node);
    default:
      return undefined;
  }
}

function buildNominal(ast: Ast, node: SyntaxNode): SymbolNode {
  const keyword = nominalKeyword(node);
  const name = ast.nameOf(ast.field(node, 'name'), keyword);
  const body = ast.field(node, 'body') ?? ast.child(node, 'class_body', 'enum_class_body');
  const children: SymbolNode[] = [];
  if (body !== undefined) {
    children.push(...buildMembers(ast, body, keyword === 'enum' ? 'enum' : 'type'));
  }
  const kind: SymbolKind = keyword === 'enum' ? 'enum' : 'class';
  return finish(ast, node, {
    kind,
    name,
    signature: ast.signature(node, { body }),
    ...ast.rangeOf(node),
    children,
    ...visibilityOf(ast, node),
  });
}

function buildProtocol(ast: Ast, node: SyntaxNode): SymbolNode {
  const name = ast.nameOf(ast.field(node, 'name'), 'protocol');
  const body = ast.field(node, 'body') ?? ast.child(node, 'protocol_body');
  const children: SymbolNode[] = [];
  if (body !== undefined) {
    for (const member of ast.kids(body)) {
      if (member.type === 'protocol_function_declaration' || member.type === 'function_declaration') {
        children.push(buildFunction(ast, member, 'method'));
      } else if (member.type === 'property_declaration') {
        children.push(buildProperty(ast, member));
      } else if (member.type === 'associatedtype_declaration') {
        children.push(buildTypealias(ast, member));
      }
      if (children.length >= LIMITS.maxSymbolsPerFile) {
        break;
      }
    }
  }
  return finish(ast, node, {
    kind: 'interface',
    name,
    signature: ast.signature(node, { body }),
    ...ast.rangeOf(node),
    children,
    ...visibilityOf(ast, node),
  });
}

function buildMembers(ast: Ast, body: SyntaxNode, container: 'type' | 'enum'): SymbolNode[] {
  const out: SymbolNode[] = [];
  for (const child of ast.kids(body)) {
    switch (child.type) {
      case 'function_declaration':
        out.push(buildFunction(ast, child, 'method'));
        break;
      case 'init_declaration':
        out.push(buildFunction(ast, child, 'constructor'));
        break;
      case 'property_declaration':
        out.push(buildProperty(ast, child));
        break;
      case 'class_declaration':
        out.push(buildNominal(ast, child));
        break;
      case 'protocol_declaration':
        out.push(buildProtocol(ast, child));
        break;
      case 'typealias_declaration':
        out.push(buildTypealias(ast, child));
        break;
      case 'enum_entry':
        if (container === 'enum') {
          out.push(...buildEnumCases(ast, child));
        }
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

function buildFunction(ast: Ast, node: SyntaxNode, kind: SymbolKind): SymbolNode {
  const name =
    kind === 'constructor'
      ? 'init'
      : ast.nameOf(ast.field(node, 'name'), kind);
  return finish(ast, node, {
    kind,
    name,
    signature: ast.signature(node, { body: ast.field(node, 'body') }),
    ...ast.rangeOf(node),
    ...visibilityOf(ast, node),
  });
}

function buildProperty(ast: Ast, node: SyntaxNode): SymbolNode {
  const nameNode = ast.field(node, 'name') ?? ast.child(node, 'pattern');
  const name = ast.nameOf(nameNode === undefined ? undefined : ast.child(nameNode, 'simple_identifier'), 'property');
  return finish(ast, node, {
    kind: 'field',
    name,
    signature: ast.signature(node),
    ...ast.rangeOf(node),
    ...visibilityOf(ast, node),
  });
}

function buildEnumCases(ast: Ast, node: SyntaxNode): SymbolNode[] {
  const names = ast.kids(node).filter((child) => child.type === 'simple_identifier');
  return names.map((nameNode) =>
    finish(ast, node, {
      kind: 'constant',
      name: ast.nameOf(nameNode, 'case'),
      signature: ast.signature(node),
      ...ast.rangeOf(node),
    }),
  );
}

function buildTypealias(ast: Ast, node: SyntaxNode): SymbolNode {
  const name =
    ast.nameOf(ast.field(node, 'name'), '') ||
    ast.nameOf(ast.child(node, 'type_identifier', 'simple_identifier'), 'type');
  return finish(ast, node, {
    kind: 'type',
    name,
    signature: ast.signature(node),
    ...ast.rangeOf(node),
    ...visibilityOf(ast, node),
  });
}

function nominalKeyword(node: SyntaxNode): SwiftTypeKind {
  const first = node.text.trimStart().split(/\s+/u)[0] ?? '';
  if (first === 'struct' || first === 'enum' || first === 'extension' || first === 'actor') {
    return first;
  }
  return 'class';
}

function visibilityOf(ast: Ast, node: SyntaxNode): Pick<SymbolNode, 'visibility' | 'exported'> {
  const modifiers = ast.child(node, 'modifiers');
  if (modifiers === undefined) {
    return {};
  }
  const text = modifiers.text;
  const visibility: Visibility | undefined =
    /\bopen\b|\bpublic\b/u.test(text)
      ? 'public'
      : /\bprivate\b|\bfileprivate\b/u.test(text)
        ? 'private'
        : /\binternal\b/u.test(text)
          ? 'internal'
          : /\bpackage\b/u.test(text)
            ? 'package'
            : undefined;
  if (visibility === 'public') {
    return { visibility, exported: true };
  }
  return visibility === undefined ? {} : { visibility };
}

function finish(ast: Ast, node: SyntaxNode, symbol: SymbolNode): SymbolNode {
  const doc = ast.docBefore(node, COMMENT_TYPES, LIMITS.maxDocChars);
  return doc === undefined ? symbol : { ...symbol, doc };
}
