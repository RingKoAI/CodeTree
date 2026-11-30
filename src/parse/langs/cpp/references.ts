/**
 * C++ references: includes, base classes, and the types used by members,
 * parameters, returns and `new` expressions.
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import { LIMITS } from '../../../config.js';
import type { Reference } from '../../../model/outline.js';
import { Ast } from '../../ast.js';
import { ReferenceSet, lastSegment, literalValue } from '../../reference-set.js';
import type { ExtractContext } from '../../extract.js';

export function collectCppReferences(ast: Ast, context: ExtractContext): Reference[] {
  const set = new ReferenceSet(context.detailed);
  const language = context.language;
  visit(ast, context.tree.rootNode, set, language);
  return set.finish(context.detailed === true ? LIMITS.maxDetailedReferences : LIMITS.maxReferences);
}

function visit(ast: Ast, node: SyntaxNode, set: ReferenceSet, language: ExtractContext['language']): void {
  switch (node.type) {
    case 'preproc_include':
      collectInclude(ast, node, set);
      return;
    case 'namespace_definition':
    case 'class_specifier':
    case 'struct_specifier':
    case 'union_specifier': {
      const base = ast.child(node, 'base_class_clause');
      if (base !== undefined) {
        for (const child of ast.kids(base)) {
          if (child.type !== 'access_specifier') {
            set.addTypeNode(ast, child, 'extends', ast.lineOf(child), language);
          }
        }
      }
      break;
    }
    case 'field_declaration':
      set.addTypeNode(ast, ast.field(node, 'type'), 'field', ast.lineOf(node), language);
      break;
    case 'function_definition':
    case 'function_declarator':
      collectFunction(ast, node, set, language);
      break;
    case 'declaration': {
      if (ast.kids(node).some((child) => child.type === 'function_declarator')) {
        collectFunction(ast, node, set, language);
      } else {
        set.addTypeNode(ast, ast.field(node, 'type'), 'type', ast.lineOf(node), language);
      }
      break;
    }
    case 'new_expression': {
      const typeNode = ast.field(node, 'type');
      if (typeNode !== undefined) {
        set.addTypeNode(ast, typeNode, 'new', ast.lineOf(node), language);
      }
      break;
    }
    case 'call_expression': {
      const fn = ast.field(node, 'function');
      if (fn !== undefined) {
        const name =
          fn.type === 'identifier' || fn.type === 'field_identifier'
            ? fn.text
            : fn.type === 'field_expression'
              ? ast.field(fn, 'field')?.text
              : fn.type === 'qualified_identifier'
                ? lastSegment(fn.text)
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
      break;
    }
    case 'using_declaration':
    case 'namespace_alias_definition':
    case 'alias_declaration': {
      const target = ast.field(node, 'name') ?? ast.child(node, 'qualified_identifier');
      if (target !== undefined) {
        set.add({
          kind: 'import',
          name: lastSegment(target.text),
          source: target.text,
          line: ast.lineOf(node),
        });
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
}
