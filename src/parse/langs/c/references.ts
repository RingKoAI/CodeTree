/**
 * C references: includes and the types used by functions, fields and typedefs.
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import { LIMITS } from '../../../config.js';
import type { Reference } from '../../../model/outline.js';
import { Ast } from '../../ast.js';
import { ReferenceSet, literalValue } from '../../reference-set.js';
import type { ExtractContext } from '../../extract.js';

export function collectCReferences(ast: Ast, context: ExtractContext): Reference[] {
  const set = new ReferenceSet(context.detailed);
  const language = context.language;

  for (const node of ast.kids(context.tree.rootNode)) {
    switch (node.type) {
      case 'preproc_include':
        collectInclude(ast, node, set);
        break;
      case 'function_definition':
        collectFunction(ast, node, set, language);
        break;
      case 'declaration':
        collectDeclaration(ast, node, set, language);
        break;
      case 'type_definition': {
        const typeNode = ast.field(node, 'type');
        if (typeNode?.type === 'struct_specifier' || typeNode?.type === 'union_specifier') {
          collectFields(ast, typeNode, set, language);
        } else {
          set.addTypeNode(ast, typeNode, 'type', ast.lineOf(node), language);
        }
        break;
      }
      case 'struct_specifier':
      case 'union_specifier':
        collectFields(ast, node, set, language);
        break;
      case 'preproc_ifdef':
      case 'preproc_if':
      case 'preproc_else':
      case 'preproc_elif':
        for (const child of ast.kids(node)) {
          collectReferencesInto(ast, child, set, language);
        }
        break;
      case 'call_expression':
        collectCall(ast, node, set);
        break;
      default:
        break;
    }
  }
  return set.finish(context.detailed === true ? LIMITS.maxDetailedReferences : LIMITS.maxReferences);
}

function collectReferencesInto(
  ast: Ast,
  node: SyntaxNode,
  set: ReferenceSet,
  language: ExtractContext['language'],
): void {
  switch (node.type) {
    case 'preproc_include':
      collectInclude(ast, node, set);
      break;
    case 'function_definition':
      collectFunction(ast, node, set, language);
      break;
    case 'declaration':
      collectDeclaration(ast, node, set, language);
      break;
    case 'type_definition': {
      const typeNode = ast.field(node, 'type');
      if (typeNode?.type === 'struct_specifier' || typeNode?.type === 'union_specifier') {
        collectFields(ast, typeNode, set, language);
      } else {
        set.addTypeNode(ast, typeNode, 'type', ast.lineOf(node), language);
      }
      break;
    }
    default:
      break;
  }
}

function collectInclude(ast: Ast, node: SyntaxNode, set: ReferenceSet): void {
  const pathNode = ast.field(node, 'path');
  if (pathNode === undefined) {
    return;
  }
  const raw = pathNode.text.trim();
  const system = raw.startsWith('<');
  const source = raw.replace(/^[<"]/u, '').replace(/[>"]$/u, '');
  if (source.length === 0) {
    return;
  }
  set.add({
    kind: 'import',
    name: source.split('/').pop() ?? source,
    source,
    line: ast.lineOf(node),
    ...(system ? { external: true } : {}),
  });
}

function collectFunction(
  ast: Ast,
  node: SyntaxNode,
  set: ReferenceSet,
  language: ExtractContext['language'],
): void {
  const declarator = ast.field(node, 'declarator');
  const fn = declarator?.type === 'function_declarator' ? declarator : ast.child(node, 'function_declarator');
  if (fn !== undefined) {
    for (const param of ast.kids(ast.field(fn, 'parameters'))) {
      if (param.type === 'parameter_declaration') {
        set.addTypeNode(ast, ast.field(param, 'type'), 'param', ast.lineOf(param), language);
      }
    }
  }
  set.addTypeNode(ast, ast.field(node, 'type'), 'return', ast.lineOf(node), language);
  const body = ast.field(node, 'body');
  if (body !== undefined) {
    collectCalls(ast, body, set);
  }
}

/** Recursively collect call sites inside a function body. */
function collectCalls(ast: Ast, node: SyntaxNode, set: ReferenceSet): void {
  if (node.type === 'call_expression') {
    collectCall(ast, node, set);
  }
  for (const child of ast.kids(node)) {
    collectCalls(ast, child, set);
  }
}

function collectCall(ast: Ast, node: SyntaxNode, set: ReferenceSet): void {
  const fn = ast.field(node, 'function');
  if (fn === undefined) {
    return;
  }
  const name =
    fn.type === 'identifier'
      ? fn.text
      : fn.type === 'field_expression'
        ? ast.field(fn, 'field')?.text
        : undefined;
  if (name !== undefined && name.length > 0) {
    set.add({ kind: 'call', name, line: ast.lineOf(node) });
  }
  if (name === 'dlopen' || name === 'LoadLibraryA' || name === 'LoadLibraryW') {
    const args = ast.field(node, 'arguments') ?? ast.child(node, 'argument_list');
    const first = args === undefined ? undefined : ast.kids(args)[0];
    const source = literalValue(first);
    if (source !== undefined) {
      set.add({
        kind: 'import',
        name: source.split('/').pop() ?? source,
        source,
        line: ast.lineOf(node),
        external: true,
        dynamic: true,
      });
    }
  }
}

function collectDeclaration(
  ast: Ast,
  node: SyntaxNode,
  set: ReferenceSet,
  language: ExtractContext['language'],
): void {
  if (ast.kids(node).some((child) => child.type === 'function_declarator')) {
    collectFunction(ast, node, set, language);
    return;
  }
  set.addTypeNode(ast, ast.field(node, 'type'), 'type', ast.lineOf(node), language);
}

function collectFields(
  ast: Ast,
  node: SyntaxNode,
  set: ReferenceSet,
  language: ExtractContext['language'],
): void {
  const body = ast.field(node, 'body') ?? ast.child(node, 'field_declaration_list');
  for (const field of ast.kids(body)) {
    if (field.type === 'field_declaration') {
      set.addTypeNode(ast, ast.field(field, 'type'), 'field', ast.lineOf(field), language);
    }
  }
}
