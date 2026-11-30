/**
 * Swift references: imports, inheritance, property/parameter/return types and
 * capitalized call expressions (initializers).
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import { LIMITS } from '../../../config.js';
import type { Reference } from '../../../model/outline.js';
import { Ast } from '../../ast.js';
import { ReferenceSet, lastSegment } from '../../reference-set.js';
import type { ExtractContext } from '../../extract.js';

const TYPE_NODES = new Set(['user_type', 'optional_type', 'array_type', 'dictionary_type', 'tuple_type', 'function_type']);

export function collectSwiftReferences(ast: Ast, context: ExtractContext): Reference[] {
  const set = new ReferenceSet(context.detailed);
  const language = context.language;
  for (const node of ast.kids(context.tree.rootNode)) {
    visit(ast, node, set, language);
  }
  return set.finish(context.detailed === true ? LIMITS.maxDetailedReferences : LIMITS.maxReferences);
}

function visit(ast: Ast, node: SyntaxNode, set: ReferenceSet, language: ExtractContext['language']): void {
  switch (node.type) {
    case 'import_declaration':
      collectImport(ast, node, set);
      return;
    case 'class_declaration':
    case 'protocol_declaration': {
      for (const spec of ast.kids(node).filter((child) => child.type === 'inheritance_specifier')) {
        const target = ast.field(spec, 'inherits_from') ?? ast.childMatching(spec, (type) => TYPE_NODES.has(type));
        set.addTypeNode(ast, target, 'extends', ast.lineOf(spec), language);
      }
      break;
    }
    case 'property_declaration': {
      const annotation = ast.child(node, 'type_annotation');
      const typeNode = annotation === undefined ? undefined : ast.field(annotation, 'name') ?? ast.childMatching(annotation, (type) => TYPE_NODES.has(type));
      set.addTypeNode(ast, typeNode, 'field', ast.lineOf(node), language);
      break;
    }
    case 'function_declaration':
    case 'protocol_function_declaration':
    case 'init_declaration': {
      collectCallable(ast, node, set, language);
      break;
    }
    case 'typealias_declaration': {
      for (const child of ast.kids(node)) {
        if (TYPE_NODES.has(child.type)) {
          set.addTypeNode(ast, child, 'type', ast.lineOf(child), language);
        }
      }
      break;
    }
    case 'call_expression': {
      const callee = ast.kids(node)[0];
      if (callee !== undefined && callee.type === 'simple_identifier' && /^[A-Z]/u.test(callee.text)) {
        set.add({ kind: 'new', name: callee.text, line: ast.lineOf(node) });
      }
      break;
    }
    case 'call_expression': {
      const callee = ast.kids(node)[0];
      if (callee !== undefined) {
        const name =
          callee.type === 'simple_identifier'
            ? callee.text
            : callee.type === 'navigation_expression'
              ? lastSimpleIdentifier(callee)
              : undefined;
        if (name !== undefined && name.length > 0) {
          set.add({ kind: 'call', name, line: ast.lineOf(node) });
        }
      }
      break;
    }
    default:
      break;
  }
  for (const child of ast.kids(node)) {
    visit(ast, child, set, language);
  }
}

function lastSimpleIdentifier(node: SyntaxNode): string {
  if (node.type === 'simple_identifier') {
    return node.text;
  }
  let last = '';
  for (const child of node.namedChildren) {
    if (child !== null) {
      const name = lastSimpleIdentifier(child);
      if (name.length > 0) {
        last = name;
      }
    }
  }
  return last;
}

function collectImport(ast: Ast, node: SyntaxNode, set: ReferenceSet): void {
  const name = ast.text(ast.child(node, 'identifier')).trim();
  if (name.length === 0) {
    return;
  }
  set.add({
    kind: 'import',
    name: lastSegment(name),
    source: name,
    line: ast.lineOf(node),
  });
}

function collectCallable(
  ast: Ast,
  node: SyntaxNode,
  set: ReferenceSet,
  language: ExtractContext['language'],
): void {
  const parameters = ast.kids(node).filter((child) => child.type === 'parameter');
  for (const param of parameters) {
    const typeNode = ast.childMatching(param, (type) => TYPE_NODES.has(type));
    set.addTypeNode(ast, typeNode, 'param', ast.lineOf(param), language);
  }
  const returnType = ast
    .kids(node)
    .filter((child) => TYPE_NODES.has(child.type))
    .pop();
  if (returnType !== undefined) {
    set.addTypeNode(ast, returnType, 'return', ast.lineOf(returnType), language);
  }
}
